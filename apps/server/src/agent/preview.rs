//! ACP v2 preview. A prompt acknowledgement does not end foreground work.
mod account;
mod directions;
use account::account;
mod management;
use super::submission::{self, Receipt};
use super::{Command, Event, Launch, Suggestions, config_options};
use crate::updates::PermissionReply;
use agent_client_protocol::{
    Agent, Client, Error, JsonRpcMessage,
    schema::ProtocolVersion,
    v1::schema as stable,
    v2::{ConnectionTo, Dispatch, InitializeOutcome, Responder, schema as v},
};
use futures_util::{StreamExt, stream::FuturesUnordered};
use management::Management;
use std::collections::HashSet;
use tokio::sync::{mpsc, oneshot};
use tuki_protocol::{AdvertisedSkill, ServerMessage as Msg, SlashCommand};

type ChildStops = mpsc::Receiver<(String, std::time::Instant)>;

pub(crate) fn convert<T: serde::Serialize, U: serde::de::DeserializeOwned>(
    v: T,
) -> Result<U, Error> {
    serde_json::to_value(v)
        .and_then(serde_json::from_value)
        .map_err(|_| Error::invalid_params())
}

// Only root settings govern approval. Child and inspection reports are read-only.
fn root_options(
    input: Vec<v::SessionConfigOption>,
) -> Result<Vec<tuki_protocol::ConfigOption>, Error> {
    if input.iter().any(|o| {
        o.config_id.0.as_ref() == "mode" && !matches!(o.kind, v::SessionConfigKind::Select(_))
    }) {
        return Err(super::unsafe_mode());
    }
    options(input)
}

async fn set_config(
    cx: &Connection,
    id: &v::SessionId,
    key: String,
    value: String,
    boolean: bool,
) -> Result<Option<Vec<tuki_protocol::ConfigOption>>, Error> {
    let model = key == "model";
    let expected_mode = (key == "mode").then(|| value.clone());
    let value = reopen::setting_value(value, boolean)?;
    let request = v::SetSessionConfigOptionRequest::new(id.clone(), key, value);
    super::setup::confirmed_settings(expected_mode, model, async {
        let response = cx.request(request.to_untyped_message()?).await;
        super::setup::config_response::<v::SetSessionConfigOptionResponse>(model, response)?
            .map(|response| root_options(response.config_options))
            .transpose()
    })
    .await
}

pub(super) fn options(
    mut input: Vec<v::SessionConfigOption>,
) -> Result<Vec<tuki_protocol::ConfigOption>, Error> {
    input.retain(|o| {
        matches!(
            o.kind,
            v::SessionConfigKind::Select(_) | v::SessionConfigKind::Boolean(_)
        )
    });
    // V2 uses configId and groupId where v1 uses id and group.
    let mut rows = serde_json::to_value(input).map_err(|_| Error::invalid_params())?;
    for row in rows.as_array_mut().ok_or_else(Error::invalid_params)? {
        row["id"] = row["configId"].take();
        if let Some(groups) = row["options"].as_array_mut() {
            for group in groups.iter_mut().filter(|g| g.get("groupId").is_some()) {
                group["group"] = group["groupId"].take();
            }
        }
    }
    Ok(config_options(convert(rows)?))
}

mod messages;
mod pending;
mod reopen;
pub(super) use messages::display_block;

fn state_summary(state: &v::StateUpdate) -> (&'static str, Vec<String>) {
    let foreground = match state {
        v::StateUpdate::Idle(_) => "idle",
        v::StateUpdate::Running(_) => "running",
        v::StateUpdate::RequiresAction(_) => "requires_action",
        _ => "unknown",
    };
    let background = state
        .background()
        .unwrap_or_default()
        .iter()
        .map(|item| match item {
            v::BackgroundWork::Terminal(t) => format!("Terminal {}", t.terminal_id),
            v::BackgroundWork::ToolCall(t) => format!("Tool {}", t.tool_call_id),
            v::BackgroundWork::Subagent(t) => format!("Agent {}", t.session_id),
            _ => "Other work".into(),
        })
        .collect();
    (foreground, background)
}

async fn forward(
    mut n: v::UpdateSessionNotification,
    root: &v::SessionId,
    events: &mpsc::Sender<Event>,
    work: &mut super::work::Work,
    live: bool,
) -> Result<(), Error> {
    use super::ChildReport;
    use tuki_protocol::MessageRole;
    use v::SessionUpdate as U;
    let owner = n.session_id.to_string();
    let child = || (n.session_id != *root).then(|| owner.clone());
    if let U::PlanUpdate(update) = &n.update
        && let v::PlanUpdateContent::Items(p) = &update.plan
        && child().is_none()
    {
        let entries = p
            .entries
            .iter()
            .map(|e| tuki_protocol::PlanEntry {
                priority: crate::updates::wire_name(&e.priority),
                status: crate::updates::wire_name(&e.status),
                content: e.content.clone(),
            })
            .collect();
        return events
            .send(Event::Message(Msg::Activity {
                owner: None,
                id: format!("plan:{}", p.plan_id),
                title: "Plan".into(),
                text: crate::updates::checklist(
                    p.entries
                        .iter()
                        .map(|e| (&e.priority, &e.status, e.content.clone())),
                ),
                plan_entries: Some(entries),
                append: false,
                attachments: None,
                compaction_status: None,
                metadata: update.meta.clone().map(tuki_protocol::MetadataPatch::Set),
            }))
            .await
            .map_err(Error::into_internal_error);
    }
    messages::normalize_content(&mut n.update);
    let reported = std::time::Instant::now();
    if live {
        work.observe_child(&owner, &n.update, reported);
    }
    if live && work.buffer(&owner, &n.update)? {
        return Ok(());
    }
    let event = match n.update {
        U::ToolCallUpdate(_)
        | U::ToolCallContentChunk(_)
        | U::TerminalUpdate(_)
        | U::TerminalOutputChunk(_) => Event::Work(
            work.update(owner, n.update, live)?,
            std::time::Instant::now(),
        ),
        U::AgentMessage(m) => {
            messages::snapshot(child(), MessageRole::Agent, m.message_id, m.content, m.meta)?
        }
        U::AgentThought(m) => messages::snapshot(
            child(),
            MessageRole::Thought,
            m.message_id,
            m.content,
            m.meta,
        )?,
        U::UserMessage(m) => {
            messages::snapshot(child(), MessageRole::User, m.message_id, m.content, m.meta)?
        }
        U::SessionInfoUpdate(info) if n.session_id == *root => Event::Message(Msg::SessionInfo {
            title_changed: !info.title.is_undefined(),
            time_changed: !info.updated_at.is_undefined(),
            title: info.title.take(),
            updated_at: info.updated_at.take(),
            metadata: crate::updates::metadata(info.meta),
        }),
        U::SubagentUpdate(update) => Event::Child(ChildReport::State {
            parent: Some(owner),
            reported,
            background: update
                .state
                .value()
                .map(|state| state_summary(state).1)
                .unwrap_or_default(),
            update: Box::new(convert(update)?),
        }),
        U::StateUpdate(state) if n.session_id != *root => Event::Child(ChildReport::State {
            parent: None,
            reported,
            background: state_summary(&state).1,
            update: Box::new(
                stable::SubagentUpdate::new(owner).state(convert::<_, stable::StateUpdate>(state)?),
            ),
        }),
        U::ConfigOptionUpdate(config) if n.session_id != *root => {
            Event::Child(ChildReport::Options(owner, options(config.config_options)?))
        }
        U::AvailableCommandsUpdate(list) if n.session_id != *root => Event::Child(
            ChildReport::Commands(owner, command_list(list.available_commands, None, true)),
        ),
        U::CompactionUpdate(update) => Event::Compaction(owner, Box::new(update)),
        // Only v2 defines rewind, so converting these to v1 would lose it.
        U::CursorUpdate(update) => Event::Cursor(owner, Box::new(update)),
        U::SessionRewound(update) => Event::Rewound(owner, update.cursor_id.to_string()),
        U::Other(other) => Event::Message(Msg::Extension {
            owner,
            name: other.session_update,
            fields: other.fields.into_iter().collect(),
        }),
        _ => Event::Update(Box::new(convert(serde_json::json!({
            "sessionId": n.session_id, "update": n.update
        }))?)),
    };
    events.send(event).await.map_err(Error::into_internal_error)
}

struct Connection {
    incoming: mpsc::UnboundedSender<Incoming>,
    peer: ConnectionTo<Agent>,
    scope: super::RequestScope,
    relay: super::McpRelay,
}
impl Connection {
    async fn request<R: agent_client_protocol::JsonRpcRequest>(
        &self,
        r: R,
    ) -> Result<R::Response, Error> {
        self.scoped_request(r, None).await
    }

    async fn scoped_request<R: agent_client_protocol::JsonRpcRequest>(
        &self,
        r: R,
        prompt_session: Option<&str>,
    ) -> Result<R::Response, Error> {
        let prepared = self.peer.prepare_request(r);
        *self.scope.lock().expect("request scope") = Some(convert(prepared.id())?);
        let _guard = super::ClearScope(&self.scope);
        prepared
            .block_task()
            .await
            .map_err(|error| super::request_error(error, prompt_session))
    }
}

fn commands(list: Vec<v::AvailableCommand>, skills: &mut HashSet<String>, enabled: bool) -> Msg {
    let mut advertised = enabled.then(Vec::new);
    let commands = command_list(list, advertised.as_mut(), enabled);
    skills.clear();
    if let Some(entries) = &advertised {
        skills.extend(entries.iter().map(|s| s.name.clone()));
    }
    Msg::Commands {
        commands,
        skills: advertised,
    }
}

fn command_list(
    list: Vec<v::AvailableCommand>,
    mut skills: Option<&mut Vec<AdvertisedSkill>>,
    enabled: bool,
) -> Vec<SlashCommand> {
    list.into_iter()
        .filter_map(|c| {
            let (name, description, hint) = match c {
                v::AvailableCommand::Skill(s) if enabled => {
                    if let Some(skills) = skills.as_deref_mut() {
                        skills.push(AdvertisedSkill {
                            name: s.name.clone(),
                            description: s.description.clone(),
                            path: s.path.and_then(|path| {
                                path.into_inner().into_os_string().into_string().ok()
                            }),
                        });
                    }
                    (s.name, s.description, Some("Skill".into()))
                }
                v::AvailableCommand::Command(c) => {
                    let hint = match c.input {
                        Some(v::AvailableCommandInput::Text(input)) => Some(input.hint),
                        _ => None,
                    };
                    (c.name, c.description, hint)
                }
                _ => return None,
            };
            Some(SlashCommand {
                name,
                description,
                hint,
            })
        })
        .collect()
}
mod skills;

fn visible_command(command: &str) -> bool {
    // Exclude invisible formatting characters even when the description or cwd is visible.
    command.chars().any(|c| {
        !c.is_whitespace() && !c.is_control() && !c.escape_debug().to_string().starts_with("\\u{")
    })
}

fn presentation(
    request: &v::RequestPermissionRequest,
) -> Option<(tuki_protocol::PermissionPresentation, String)> {
    use tuki_protocol::PermissionPresentation as Format;
    use v::{RequestPermissionSubject as Subject, ToolCallContent as Part, ToolKind};
    let (format, text) = match request.subject.as_ref()? {
        Subject::Command(c) if visible_command(&c.command) => (
            Format::Command,
            format!("Working directory: {}\n{}", c.cwd.0.display(), c.command),
        ),
        Subject::ToolCall(subject) => {
            let call = &subject.tool_call;
            let parts = call.content.value().map(Vec::as_slice).unwrap_or_default();
            // A named tool can itself accept a command argument. Keep its identity and
            // every argument together, and never grant watch approval for that shape.
            let named_tool = call.name.value().is_some_and(|name| {
                !name.trim().is_empty()
                    && (call.kind.value().is_none() || name.starts_with("mcp__"))
            });
            match call.kind.value() {
                Some(ToolKind::Execute) | None
                    if !named_tool
                        && call
                            .raw_input
                            .value()
                            .is_some_and(|input| input.get("command").is_some()) =>
                {
                    let input = call.raw_input.value()?;
                    let command = input.get("command")?.as_str()?;
                    if !visible_command(command) {
                        return None;
                    }
                    let mut lines = vec![command.to_owned()];
                    for (key, value) in input.as_object()? {
                        if key != "command" && !value.is_null() {
                            lines.push(format!("{key}: {value}"));
                        }
                    }
                    (Format::Command, lines.join("\n"))
                }
                Some(ToolKind::SwitchMode) => {
                    let lines = parts
                        .iter()
                        .map(|part| match part {
                            Part::Content(c) => match &c.content {
                                v::ContentBlock::Text(t) => Some(t.text.clone()),
                                _ => None,
                            },
                            _ => None,
                        })
                        .collect::<Option<Vec<_>>>()?;
                    (Format::Markdown, lines.join("\n\n"))
                }
                _ if parts.is_empty()
                    && call.locations.value().is_none_or(Vec::is_empty)
                    && call.raw_output.value().is_none()
                    && (call
                        .name
                        .value()
                        .is_some_and(|name| !name.trim().is_empty())
                        && call
                            .raw_input
                            .value()
                            .is_some_and(serde_json::Value::is_object)
                        || (call.kind.value() == Some(&ToolKind::Execute)
                            && call.raw_input.value().is_none()
                            && request
                                .description
                                .as_ref()
                                .is_some_and(|d| !d.trim().is_empty()))) =>
                {
                    // The provider can omit both the name and arguments. Never
                    // recover either from prose or a previous tool update.
                    let workspace = call.name.value().is_some_and(|name| {
                        crate::runtime::agent_tools::requires_workspace_tools(
                            name,
                            call.raw_input.value(),
                        )
                    });
                    return Some((
                        if workspace {
                            Format::WorkspaceTool
                        } else {
                            Format::Tool
                        },
                        permission_input(request).to_string(),
                    ));
                }
                _ if named_tool
                    && call
                        .raw_input
                        .value()
                        .is_some_and(|input| input.get("command").is_some()) =>
                {
                    return None;
                }
                _ => {
                    let patches = parts
                        .iter()
                        .map(|part| match part {
                            Part::Diff(d) if d.patch.is_some() => Some(super::work::diff_text(d)),
                            _ => None,
                        })
                        .collect::<Option<Vec<_>>>()?;
                    (Format::Patch, patches.join("\n"))
                }
            }
        }
        _ => return None,
    };
    if text.trim().is_empty() {
        return None;
    }
    let detail = match &request.description {
        Some(description) if !description.is_empty() => format!("{description}\n\n{text}"),
        _ => text,
    };
    Some((format, detail))
}

fn permission_input(request: &v::RequestPermissionRequest) -> serde_json::Value {
    serde_json::json!({"description": request.description, "subject": request.subject})
}

fn permission_request(
    mut request: v::RequestPermissionRequest,
) -> Result<Option<stable::RequestPermissionRequest>, Error> {
    use v::PermissionOptionKind as Kind;
    use v::RequestPermissionSubject as Subject;
    // An ID must identify exactly one choice before any unknown choices are hidden.
    if !matches!(
        request.subject,
        None | Some(Subject::Command(_) | Subject::ToolCall(_))
    ) || !crate::updates::unique_option_ids(
        request.options.iter().map(|o| o.option_id.0.as_ref()),
    ) {
        return Ok(None);
    }
    let blank_command = match &request.subject {
        Some(Subject::Command(c)) => !visible_command(&c.command),
        Some(Subject::ToolCall(c)) => c
            .tool_call
            .raw_input
            .value()
            .and_then(|input| input.get("command"))
            .and_then(|command| command.as_str())
            .is_some_and(|command| !visible_command(command)),
        _ => false,
    };
    request.options.retain(|o| {
        if blank_command && matches!(o.kind, Kind::AllowOnce | Kind::AllowAlways) {
            return false;
        }
        matches!(
            o.kind,
            Kind::AllowOnce | Kind::AllowAlways | Kind::RejectOnce | Kind::RejectAlways
        )
    });
    if request.options.is_empty() {
        return Ok(None);
    }
    let tool_id = match &request.subject {
        Some(Subject::ToolCall(subject)) => subject.tool_call.tool_call_id.to_string(),
        _ => uuid::Uuid::new_v4().to_string(),
    };
    convert(serde_json::json!({
        "sessionId": request.session_id,
        "toolCall": {
            "toolCallId": tool_id,
            "title": request.title,
            "rawInput": permission_input(&request)
        },
        "options": request.options
    }))
    .map(Some)
}

// Keep schema extensions in the same ordered queue as typed updates and idle.
enum Incoming {
    Update(Box<v::UpdateSessionNotification>),
    Usage(Box<Event>),
    RewindResponse,
    Direction(String, Result<super::steering::Outcome, Error>),
}

fn rewind_error() -> Error {
    Error::new(
        agent_client_protocol::ErrorCode::INTERNAL_ERROR,
        "Could not confirm the rewind. Check the agent history before continuing.",
    )
}

pub(super) async fn run(
    adapter: crate::proxy::Endpoint,
    launch: Launch,
    requests: mpsc::Receiver<Command>,
    children: ChildStops,
    events: mpsc::Sender<Event>,
) -> Result<Option<(Launch, mpsc::Receiver<Command>, ChildStops)>, Error> {
    let (tx, rx) = mpsc::unbounded_channel();
    let incoming = tx.clone();
    let approvals = events.clone();
    let relay_endpoint = super::McpRelay::default();
    let bridge = relay_endpoint.clone();
    let scope = super::RequestScope::default();
    let current = scope.clone();
    let questions = events.clone();
    let completions = events.clone();
    let auth = events.clone();
    let quota = events.clone();
    Client
        .v2()
        .on_receive_request(
            async move |r: v::CreateElicitationRequest,
                        reply: Responder<v::CreateElicitationResponse>,
                        _cx: ConnectionTo<Agent>| {
                let request: stable::CreateElicitationRequest = convert(r)?;
                if let stable::ElicitationScope::Request(req) = request.scope()
                    && current.lock().expect("request scope").as_ref() != Some(&req.request_id)
                {
                    return reply.respond(v::CreateElicitationResponse::new(
                        v::ElicitationAction::Cancel,
                    ));
                }
                questions
                    .send(Event::Question(
                        Box::new(request),
                        crate::updates::QuestionReply::Preview(reply),
                    ))
                    .await
                    .map_err(Error::into_internal_error)
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_notification(
            async move |n: v::CompleteElicitationNotification, _cx: ConnectionTo<Agent>| {
                completions
                    .send(Event::Complete(n.elicitation_id.to_string()))
                    .await
                    .map_err(Error::into_internal_error)
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .on_receive_notification(
            async move |n: v::AuthStatusUpdateNotification, _cx: ConnectionTo<Agent>| {
                let state=convert(n.state)?;
                let accounts:Vec<_>=convert(n.accounts)?;
                let limit_owner=super::management::limit_owner(&state,&accounts);
                let state=super::management::account_label(state,accounts);
                auth.send(Event::Message(Msg::AccountState { state, limit_owner }))
                    .await
                    .map_err(Error::into_internal_error)
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .on_receive_notification(
            async move |n: v::QuotaStatusUpdateNotification, _cx: ConnectionTo<Agent>| {
                let (lines, meters) = super::management::quota_report(convert(n.pools)?);
                quota
                    .send(Event::Message(Msg::Quota { lines, meters: Some(meters) }))
                    .await
                    .map_err(Error::into_internal_error)
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .on_receive_request(
            async move |request: v::MessageMcpRequest,
                        reply: Responder<v::MessageMcpResponse>,
                        _cx: ConnectionTo<Agent>| {
                let result = super::relay(bridge.get(), convert(request)?).await;
                reply.respond(convert(result)?)
            },
            agent_client_protocol::on_receive_request!(),
        )
        // ACP sends session_rewound before a successful reply. Route the reply
        // through the same queue so a missing confirmation cannot leave us waiting.
        .on_receive_dispatch(
            async move |message: Dispatch<v::RewindSessionRequest, super::tokens::Notification>,
                        _cx| {
                let n = match message {
                    Dispatch::Notification(n) => n,
                    Dispatch::Response(result, router) => {
                        tx.send(Incoming::RewindResponse)
                            .map_err(Error::into_internal_error)?;
                        return router.route_with_result(result);
                    }
                    Dispatch::Request(_, reply) => {
                        return reply.respond_with_error(Error::method_not_found());
                    }
                };
                let data = match n.0["update"]["sessionUpdate"].as_str() {
                    Some("usage_update" | "token_usage") => Incoming::Usage(Box::new(n.event()?)),
                    _ => Incoming::Update(convert(n.0)?),
                };
                tx.send(data).map_err(Error::into_internal_error)
            },
            agent_client_protocol::on_receive_dispatch!(),
        )
        .on_receive_request(
            async move |r: v::RequestPermissionRequest,
                        reply: Responder<v::RequestPermissionResponse>,
                        _cx: ConnectionTo<Agent>| {
                let display = presentation(&r);
                let Some(req) = permission_request(r)? else {
                    return reply.respond(v::RequestPermissionResponse::new(
                        v::CancelledPermissionOutcome::new().into(),
                    ));
                };
                approvals
                    .send(Event::Permission(
                        Box::new(req),
                        PermissionReply::Preview(reply, display),
                    ))
                    .await
                    .map_err(Error::into_internal_error)
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_with(adapter, async move |cx: ConnectionTo<Agent>| {
            // Claude can disable predictions per session while keeping the capability
            // for a manual follow-up on the same connection.
            let offer = match launch.suggestions {
                Suggestions::On => true,
                Suggestions::Off => false,
                Suggestions::AfterSchedule => launch.claude,
            };
            let outcome = tokio::time::timeout(
                std::time::Duration::from_secs(45),
                cx.send_initialize(initialize(offer)).block_task(),
            )
            .await
            .map_err(|_| {
                Error::new(
                    agent_client_protocol::ErrorCode::INTERNAL_ERROR,
                    "The agent took too long to start. Try again. If it keeps happening, update the agent in Settings > Agent Providers.",
                )
            })?
            .map_err(super::failure::initialize)?;
            match outcome {
                InitializeOutcome::Initialized(agent) => {
                    drive(
                        Connection {
                            peer: cx,
                            incoming,
                            scope,
                            relay: relay_endpoint,
                        },
                        *agent,
                        launch,
                        requests,
                        children,
                        events,
                        rx,
                    )
                    .await?;
                    Ok(None)
                }
                InitializeOutcome::LowerVersion(lower)
                    if lower.selected() == ProtocolVersion::V1 =>
                {
                    Ok(Some((launch, requests, children)))
                }
                _ => Err(super::failure::incompatible()),
            }
        })
        .await
}

fn initialize(suggestions: bool) -> v::InitializeRequest {
    let suggestions = suggestions.then(|| {
        v::PromptSuggestionsCapabilities::new()
            .audio(v::PromptSuggestionsAudioCapabilities::new())
            .image(v::PromptSuggestionsImageCapabilities::new())
            .embedded_context(v::PromptSuggestionsEmbeddedContextCapabilities::new())
    });
    v::InitializeRequest::new(
        ProtocolVersion::V2,
        v::Implementation::new("tuki", env!("CARGO_PKG_VERSION")),
    )
    .capabilities(
        v::ClientCapabilities::new()
            .auth(v::ClientAuthCapabilities::new().terminal(v::TerminalAuthCapabilities::new()))
            .elicitation(
                v::ElicitationCapabilities::new()
                    .form(v::ElicitationFormCapabilities::new())
                    .url(v::ElicitationUrlCapabilities::new()),
            )
            .session(
                v::ClientSessionCapabilities::new()
                    .rewind(v::SessionRewindCapabilities::new())
                    .prompt_suggestions(suggestions)
                    .commands(
                        v::CommandsCapabilities::new().skill(v::CommandsSkillCapabilities::new()),
                    ),
            ),
    )
}

async fn drive(
    cx: Connection,
    agent: v::InitializeResponse,
    launch: Launch,
    mut requests: mpsc::Receiver<Command>,
    mut children: ChildStops,
    events: mpsc::Sender<Event>,
    mut rx: mpsc::UnboundedReceiver<Incoming>,
) -> Result<(), Error> {
    if let super::Purpose::Options { directories, reply } = launch.purpose {
        let caps = agent.capabilities.session.as_ref();
        let result = match super::setup::check_preview(
            caps.is_some_and(|c| c.options.is_some()),
            caps.is_some_and(|c| c.additional_directories.is_some()),
            &directories,
        ) {
            Ok(()) => {
                let report = cx
                    .request(
                        v::SessionOptionsRequest::new(v::AbsolutePath::new(launch.cwd))
                            .additional_directories(
                                directories
                                    .into_iter()
                                    .map(v::AbsolutePath::new)
                                    .collect::<Vec<_>>(),
                            ),
                    )
                    .await?;
                Ok(super::setup::preview(
                    options(report.config_options)?,
                    command_list(report.available_commands, None, true),
                    None,
                ))
            }
            Err(message) => Err(message),
        };
        let _ = reply.send(result);
        return Ok(());
    }
    if let super::Purpose::Account(method, logout) = launch.purpose {
        let msg = account(&cx, agent, method, logout).await?;
        return events
            .send(Event::Message(msg))
            .await
            .map_err(Error::into_internal_error);
    }
    let steering = super::steering::supported_v2(&agent);
    let agent = agent.capabilities;
    let providers = agent.providers.is_some();
    let caps = agent.session.ok_or_else(Error::invalid_params)?;
    let skill = caps.prompt.as_ref().and_then(|p| p.skill.as_ref());
    let enabled = skill.is_some();
    let inline = skill.is_some_and(|s| s.inline.is_some());
    let setup = launch
        .setup
        .unwrap_or_default()
        .with_library(launch.context_guide, caps.system_prompt.is_some());
    if !setup.instructions.is_empty() && caps.system_prompt.is_none() {
        return Err(Error::new(
            super::ErrorCode::INVALID_PARAMS,
            super::NO_INSTRUCTIONS,
        ));
    }
    if (!setup.directories.is_empty()
        && (caps.additional_directories.is_none()
            || setup.directories.iter().any(|d| !d.is_absolute())))
        || (!setup.instructions.is_empty()
            && setup.replace
            && caps
                .system_prompt
                .as_ref()
                .and_then(|s| s.mode.as_ref())
                .and_then(|s| s.override_.as_ref())
                .is_none())
    {
        return Err(Error::new(
            super::ErrorCode::INVALID_PARAMS,
            "This agent does not support the folders or system prompt in Session setup.",
        ));
    }
    super::require_workspace(&launch.cwd).await?;
    let cwd = v::AbsolutePath::new(launch.cwd);
    // Only an agent that was offered suggestions can turn them on again. It must
    // also take the thread's settings with the request that reopens the session.
    let suggesting =
        (launch.claude && launch.suggestions != Suggestions::Off && caps.options.is_some())
            .then_some(launch.suggestions == Suggestions::On);
    let mcp = caps.mcp.as_ref();
    let gates: stable::AgentCapabilities = convert(serde_json::json!({
      "mcpCapabilities":{"http":mcp.is_some_and(|m|m.http.is_some())},
      "sessionCapabilities":{"options":caps.options.as_ref().map(|_|serde_json::json!({}))}
    }))?;
    let (servers, settings) =
        super::session_settings(setup.servers.as_deref(), setup.initial.as_deref(), &gates)?;
    let mut servers = servers
        .into_iter()
        .enumerate()
        .map(|(index, server)| match server {
            // v1 serializes stdio without a transport tag. v2 requires it.
            stable::McpServer::Stdio(s) => {
                if !mcp.is_some_and(|m| m.stdio.is_some()) {
                    return Err(super::failure::mcp(
                        index,
                        "This agent does not support MCP stdio. Review Session setup.",
                    ));
                }
                if !s.command.is_absolute() {
                    return Err(super::failure::mcp(
                        index,
                        "Use an absolute path for the MCP stdio command in Session setup.",
                    ));
                }
                Ok(v::McpServer::Stdio(convert(s)?))
            }
            other => convert(other),
        })
        .collect::<Result<Vec<_>, Error>>()?;
    // v1 omits the tag on choice IDs, while v2 requires type "id".
    let settings = settings
        .into_iter()
        .map(|item| {
            let value = match item.value {
                stable::SessionConfigOptionValue::ValueId { value } => {
                    v::SessionConfigOptionValue::id(value.0)
                }
                stable::SessionConfigOptionValue::Boolean { value } => {
                    v::SessionConfigOptionValue::boolean(value)
                }
                _ => return Err(Error::invalid_params()),
            };
            Ok(v::InitialSessionConfigOption::new(item.config_id.0, value).meta(item.meta))
        })
        .collect::<Result<Vec<_>, Error>>()?;
    if let Some((url, token)) = launch.mcp {
        if mcp.is_some_and(|m| m.acp.is_some()) {
            let _ = cx.relay.set((url, token));
            servers.push(v::McpServer::Acp(v::McpServerAcp::new("tuki", "tuki")));
        } else if mcp.is_some_and(|m| m.http.is_some()) {
            servers.push(v::McpServer::Http(
                v::McpServerHttp::new("tuki", url).headers(vec![v::HttpHeader::new(
                    "Authorization",
                    format!("Bearer {token}"),
                )]),
            ));
        }
    }
    let system = if setup.instructions.is_empty() {
        None
    } else {
        let mut s = v::SystemPrompt::new(vec![v::ContentBlock::Text(v::TextContent::new(
            setup.instructions,
        ))]);
        if setup.replace {
            s = s.mode(v::SystemPromptMode::Override)
        }
        Some(s)
    };
    let resumed = launch.resume.is_some();
    let mut request = v::ResumeSessionRequest::new("", cwd.clone())
        .additional_directories(setup.directories.clone())
        .mcp_servers(servers.clone())
        .system_prompt(system.clone());
    let suppress = launch.claude && launch.suggestions == Suggestions::AfterSchedule;
    let (id, raw, available) = if let Some(id) = launch.resume {
        let id = v::SessionId::new(id);
        let mut r = v::ResumeSessionRequest::new(id.clone(), cwd.clone())
            .additional_directories(setup.directories)
            .mcp_servers(servers)
            .config_options(settings)
            .system_prompt(system);
        if let Some(expected) = &launch.idle_settings
            && caps.options.is_some()
        {
            r.config_options = reopen::initial(expected)?;
        }
        if suppress {
            r.meta = Some(reopen::suggestions_off());
        }
        if launch.import {
            r = r.replay_from(v::ReplayFrom::Start(v::ReplayFromStart::new()))
        }
        let o = cx.request(r).await.map_err(super::resume_failed)?;
        (id, o.config_options, o.available_commands)
    } else if let Some(parent) = launch.fork {
        if caps.fork.is_none() {
            return Err(Error::method_not_found());
        }
        let r = v::ForkSessionRequest::new(parent.clone(), cwd.clone())
            .cursor_id(launch.cursor.map(v::CursorId::new))
            .additional_directories(setup.directories)
            .mcp_servers(servers)
            .config_options(settings)
            .system_prompt(system);
        let o = cx.request(r).await?;
        if o.session_id.to_string() == parent {
            return Err(Error::invalid_params());
        }
        (o.session_id, o.config_options, o.available_commands)
    } else {
        let mut r = v::NewSessionRequest::new(cwd.clone())
            .additional_directories(setup.directories)
            .mcp_servers(servers)
            .config_options(settings)
            .system_prompt(system);
        if suppress {
            r.meta = Some(reopen::suggestions_off());
        }
        let o = cx.request(r).await?;
        (o.session_id, o.config_options, o.available_commands)
    };
    let mode_count = raw
        .iter()
        .filter(|o| o.config_id.0.as_ref() == "mode")
        .count();
    let mut initial = root_options(raw)?;
    if let Some(review) = super::review_mode(&initial, mode_count)? {
        initial = set_config(&cx, &id, "mode".into(), review.to_owned(), false)
            .await?
            .ok_or_else(super::unsafe_mode)?;
    }
    if let Some(expected) = &launch.idle_settings {
        if !resumed {
            return Err(super::unsafe_mode());
        }
        reopen::confirm_idle(&cx, &id, expected, &mut initial).await?;
    }
    request.session_id = id.clone();
    let mut reopen = reopen::Reopen {
        request,
        suggesting,
        saved: resumed,
    };
    let mut expected_settings = launch.idle_settings;
    let mut changed_on_resume = false;
    let mut settings = initial.clone();
    let mut skills = HashSet::new();
    let emit = async |msg| {
        events
            .send(Event::Message(msg))
            .await
            .map_err(Error::into_internal_error)
    };
    let mut work = super::work::Work::default();
    if launch.import && resumed {
        tokio::time::timeout(std::time::Duration::from_secs(45), async {
            while let Some(n) = rx.recv().await {
                let n = match n {
                    Incoming::Update(n) => *n,
                    Incoming::RewindResponse | Incoming::Direction(..) => {
                        return Err(rewind_error());
                    }
                    Incoming::Usage(e) => {
                        events.send(*e).await.map_err(Error::into_internal_error)?;
                        continue;
                    }
                };
                if n.session_id == id && matches!(n.update, v::SessionUpdate::ReplayComplete(_)) {
                    return Ok(());
                }
                if n.session_id == id
                    && matches!(
                        n.update,
                        v::SessionUpdate::StateUpdate(_)
                            | v::SessionUpdate::SessionRewound(_)
                            | v::SessionUpdate::AvailableCommandsUpdate(_)
                            | v::SessionUpdate::ConfigOptionUpdate(_)
                    )
                {
                    continue;
                }
                forward(n, &id, &events, &mut work, false).await?;
            }
            Err(Error::invalid_params())
        })
        .await
        .map_err(|_| {
            Error::new(
                agent_client_protocol::ErrorCode::INTERNAL_ERROR,
                "The agent did not finish history replay.",
            )
        })??;
    }
    emit(Msg::Session {
        session_id: id.to_string(),
        resumed,
        can_fork: caps.fork.is_some(),
        can_title: caps.title.is_some(),
        can_list: true,
    })
    .await?;
    emit(Msg::Config {
        options: initial,
        confirmed_config: None,
        confirmed_mode: None,
    })
    .await?;
    emit(commands(available, &mut skills, enabled)).await?;
    let mut cancelled: Option<oneshot::Receiver<()>> = None;
    let mut active = false;
    let mut directions = directions::Directions::default();
    let mut retry_deadline = None;
    let mut rewind = None;
    let mut rewind_request = None;
    let mut receipt = None;
    let mut deferred = pending::Deferred::default();
    let mut stops = FuturesUnordered::new();
    let mut refresh = tokio::time::interval(crate::session::PREVIEW_INTERVAL);
    refresh.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut show_state = false;
    let mut stopping = false;
    let mut stop_deadline = tokio::time::Instant::now();
    let mut management = Management {
        cx: &cx,
        caps: &caps,
        providers,
        id: &id,
        cwd: &cwd,
        listed: std::collections::HashMap::new(),
    };
    loop {
        let waiting = receipt.is_some();
        directions.offer().await?;
        tokio::select! {
            biased;
            _ = tokio::time::sleep_until(stop_deadline), if stopping => {
                return Err(Error::new(agent_client_protocol::ErrorCode::INTERNAL_ERROR,
                    super::failure::UNRESPONSIVE));
            }
            _ = async { if let Some(deadline) = retry_deadline { tokio::time::sleep_until(deadline).await; } }, if retry_deadline.is_some() => {
                return Err(Error::new(agent_client_protocol::ErrorCode::INTERNAL_ERROR,
                    "Receipt confirmed. No turn status was reported. Check session history before continuing."));
            }
            Some(ok) = stops.next(), if !stops.is_empty() => {
                let ok: bool = ok;
                if !ok { emit(crate::session::notice("Unable to stop this item.")).await?; }
            }
            _ = refresh.tick(), if work.pending() => emit(work.previews()).await?,
            result = pending::response(&mut receipt), if waiting => {
                let (_, submission) = receipt.take().expect("pending prompt");
                let result: Result<serde_json::Value, Error> = result;
                // Keep the pending key durable until the terminal event saves both
                // the rejection and the pause. A crash must not trigger startup recovery.
                if let Err(error) = &result && error.code == agent_client_protocol::ErrorCode::QUOTA_EXCEEDED {
                    cancelled = None;
                    active = false;
                    emit(Msg::QuotaExceeded {
                        reset_at: error.data.as_ref().and_then(|value| value.as_u64()),
                        rejected: true,
                    }).await?;
                    continue;
                }
                submission::acknowledge(result, submission.as_ref()).await?;
                // An agent may replay only the receipt for a duplicate. Do not
                // release queued work until it also reports foreground idle.
                if !active && submission.as_ref().is_some_and(|s| s.retry.is_some()) {
                    retry_deadline = Some(tokio::time::Instant::now() + std::time::Duration::from_secs(5));
                }
                // The receipt may precede or follow running. Never grant steering
                // for agent-initiated work, replay, or an unresolved retry.
                if steering && cancelled.is_some() && let Some(s) = submission.filter(|s| s.retry.is_none()) {
                    directions.owner = Some(s);
                }
            }
            stopped = async { cancelled.as_mut().expect("live signal").await }, if cancelled.is_some() => {
                directions = Default::default();
                cancelled = None;
                if stopped.is_ok() {
                    if let Some((_, Some(s))) = receipt.take() {
                        s.record(Receipt::Cancelled).await?;
                    }
                    stopping = true;
                    stop_deadline = cancel_session(&cx, &id)?;
                }
            }
            Some(incoming) = deferred.next(&mut rx, waiting) => {
                let n = match incoming {
                    Incoming::Update(n) => *n,
                    Incoming::Direction(key, result) => {
                        directions.confirm(key, result).await?;
                        continue;
                    }
                    Incoming::RewindResponse => {
                        if rewind.is_some() {
                            return Err(rewind_error());
                        }
                        if let Some(request) = rewind_request.take() {
                            pending::confirm_rewind(request).await?;
                        }
                        emit(Msg::RewindComplete).await?;
                        continue;
                    }
                    Incoming::Usage(e) => {
                        events.send(*e).await.map_err(Error::into_internal_error)?;
                        continue;
                    }
                };
                let root = n.session_id == id;
                if root && waiting && pending::needs_receipt(&n.update) {
                    deferred.push(n)?;
                    continue;
                }
                match n.update {
                    v::SessionUpdate::SessionRewound(ref result) => {
                        if !root {
                            continue;
                        }
                        if let Some(cursor) = rewind.take()
                            && cursor != result.cursor_id.0.as_ref()
                        {
                            return Err(rewind_error());
                        }
                        forward(n, &id, &events, &mut work, true).await?;
                    }
                    v::SessionUpdate::StateUpdate(state) if root => {
                        retry_deadline = None;
                        directions.state(&state);
                        if !active && !stopping && cancelled.is_none() && !matches!(state, v::StateUpdate::Idle(_)) {
                            let (stop, signal) = oneshot::channel();
                            cancelled = Some(signal);
                            let (name, background) = state_summary(&state);
                            events.send(Event::Foreground { stop, state: name.into(), background }).await.map_err(Error::into_internal_error)?;
                            show_state = true;
                        } else if let Some(message) = work_state(&state, &mut show_state) {
                            emit(message).await?;
                        }
                        let v::StateUpdate::Idle(idle) = state else {
                            active = true;
                            reopen.saved = true;
                            continue;
                        };
                        if active || stopping || cancelled.is_some() {
                            active = false;
                            stopping = false;
                            cancelled = None;
                            if let Some(v::StopReason::Error(reason)) = &idle.stop_reason
                                && let Some(error) = &reason.error
                                && error.code == v::ErrorCode::QuotaExceeded
                            {
                                emit(Msg::QuotaExceeded {
                                    reset_at: super::reset_time(error.data.as_ref()),
                                    rejected: false,
                                }).await?;
                                continue;
                            }
                            if let Some(v::StopReason::Error(reason)) = &idle.stop_reason
                                && let Some(error) = &reason.error
                                && error.code == v::ErrorCode::AuthRequired
                            {
                                return Err(Error::new(agent_client_protocol::ErrorCode::AUTH_REQUIRED, "Sign in required."));
                            }
                            let stop_reason = idle.stop_reason.map_or_else(
                                || "end_turn".into(),
                                |r| serde_json::json!(r)["stopReason"].as_str().unwrap_or("unknown").to_owned(),
                            );
                            emit(Msg::TurnEnded { stop_reason }).await?;
                        }
                    }
                    v::SessionUpdate::AvailableCommandsUpdate(c) if root => {
                        emit(commands(c.available_commands, &mut skills, enabled)).await?;
                    }
                    v::SessionUpdate::ReplayComplete(_) => {}
                    v::SessionUpdate::ConfigOptionUpdate(c) if root => {
                        settings = root_options(c.config_options)?;
                        // Reapplying a mode may send a second update restoring it.
                        // Keep the earlier mismatch until the prompt is held.
                        if let Some(expected) = &expected_settings {
                            changed_on_resume |= reopen::verify(expected, &settings).is_err();
                        }
                        emit(Msg::Config { options: settings.clone(), confirmed_config: None, confirmed_mode: None }).await?;
                    }
                    _ => forward(n, &id, &events, &mut work, true).await?,
                }
            }
            input = directions.next(), if directions.waiting() => {
                directions.send(&cx, &id, input)?;
            }
            // Drive the request alongside notifications. Only the ordered
            // response above can release work after the history change.
            result = async { pending::confirm_rewind(rewind_request.as_mut().expect("pending rewind")).await }, if rewind_request.is_some() => {
                result?;
                rewind_request = None;
            }
            () = cx.peer.incoming_closed() => return Err(if rewind_request.is_some() { rewind_error() } else {
                Error::new(agent_client_protocol::ErrorCode::INTERNAL_ERROR,
                    super::failure::DISCONNECTED)
            }),
            Some((child, at)) = children.recv() => {
                if work.can_stop_child(&child, at) {
                    cx.peer.send_notification(v::CancelSessionNotification::new(child))?;
                } else {
                    emit(crate::session::notice("Subagent changed. Check its status before stopping.")).await?;
                }
            }
            // Session::prompt already enforces one active turn. An outstanding
            // receipt must not block commands such as stopping a live tool.
            cmd = requests.recv(), if rewind_request.is_none() && rewind.is_none() => match cmd {
                None => break,
                Some(Command::Prompt { mut blocks, verbatim, history, cancelled: signal, submission }) => {
                    // The user can stop a message that waits for the session to reopen.
                    if !signal.is_empty() {
                        if let Some(s) = submission {
                            s.record(Receipt::NotSent).await?;
                        }
                        emit(Msg::TurnEnded { stop_reason: "cancelled".into() }).await?;
                        continue;
                    }
                    // Notifications can change settings between the resume reply
                    // and the first queued prompt. Never send under a different mode.
                    if let Some(expected) = expected_settings.take()
                        && (changed_on_resume || reopen::verify(&expected, &settings).is_err())
                    {
                        if let Some(s) = submission {
                            s.record(Receipt::ChangedSettings(s.position)).await?;
                        }
                        return Err(super::unsafe_mode());
                    }
                    if let Some(s) = &submission && !verbatim {
                        let prompt = caps.prompt.as_ref();
                        crate::runtime::attachments::media_paths(
                            &s.thread, &mut blocks,
                            prompt.is_some_and(|p| p.image.is_some()),
                            prompt.is_some_and(|p| p.audio.is_some()),
                            prompt.is_some_and(|p| p.embedded_context.is_some()),
                        ).await;
                    }
                    if !supports_prompt(caps.prompt.as_ref(), &blocks) {
                        if let Some(s) = submission {
                            s.record(Receipt::NotSent).await?;
                        }
                        emit(crate::session::notice("The agent does not support this attachment. Remove it and retry.")).await?;
                        emit(Msg::TurnEnded { stop_reason: "unsupported_attachment".into() }).await?;
                        continue;
                    }
                    // Never turn skill references from earlier messages into invocations.
                    let converted = if verbatim {
                        convert(blocks)
                    } else {
                        skills::prompt(blocks, &skills, inline)
                    };
                    let mut prompt = match converted {
                        Ok(prompt) => prompt,
                        Err(error) => {
                            if let Some(s) = submission {
                                s.record(Receipt::NotSent).await?;
                            }
                            return Err(error);
                        }
                    };
                    if let Some(history) = history {
                        prompt.insert(0, v::ContentBlock::Text(v::TextContent::new(history)));
                    }
                    let request = v::PromptRequest::new(id.clone(), prompt);
                    let request = submission::prepare(request, submission.as_ref()).await?;
                    directions = Default::default();
                    cancelled = Some(signal);
                    receipt = Some((Box::pin(cx.scoped_request(request, Some(&id.0))), submission));
                }
                Some(Command::CancelWork(owner, kind, key, at)) => {
                    let item = (owner, kind, key);
                    if !work.can_cancel(&item, at) || stops.len() >= 32 {
                        emit(crate::session::notice("This item cannot be stopped.")).await?;
                    } else {
                        stops.push(cancel_work(&cx, item));
                    }
                }
                Some(Command::Configure { id: key, value, boolean }) => {
                    let confirmed_mode = (key == "mode").then(|| value.clone());
                    let options = set_config(&cx, &id, key.clone(), value, boolean).await?;
                    if let Some(options) = &options {
                        settings.clone_from(options);
                        if let Some(expected) = &mut expected_settings
                            && matches!(key.as_str(), "mode" | "model")
                            && let Some(old) = expected.iter_mut().find(|o| o.id == key)
                            && let Some(new) = options.iter().find(|o| o.id == key)
                        {
                            old.value.clone_from(&new.value);
                        }
                    }
                    emit(super::setup::setting_reply(key, confirmed_mode, options)).await?;
                }
                // Reopening ends whatever the agent is doing. Ask again before the next message.
                Some(Command::Suggest(wanted)) if active || waiting || !reopen.due(wanted) => {}
                Some(Command::Suggest(wanted)) => {
                    let (options, available) = match reopen.run(&cx, wanted, &settings).await {
                        Ok(reopened) => reopened,
                        Err(error) => {
                            if let Ok(Command::Prompt { submission: Some(s), .. }) = requests.try_recv() {
                                s.record(Receipt::NotSent).await?;
                            }
                            return Err(error);
                        }
                    };
                    settings = options;
                    emit(Msg::Config { options: settings.clone(), confirmed_config: None, confirmed_mode: None }).await?;
                    emit(commands(available, &mut skills, enabled)).await?;
                }
                Some(Command::Rewind(cursor)) => {
                    let request = v::RewindSessionRequest::new(id.clone(), cursor.clone());
                    rewind_request = Some(Box::pin(tokio::time::timeout(
                        std::time::Duration::from_secs(20), cx.request(request)
                    )));
                    rewind = Some(cursor);
                }
                Some(command) => {
                    let msg = super::management::outcome(command.session_change(), management.execute(command)).await;
                    super::management::revoke_uncertain(&mut management.listed, &msg);
                    emit(msg).await?;
                }
            }
        }
    }
    let _ = cx.request(v::CloseSessionRequest::new(id.clone())).await;
    Ok(())
}

fn supports_prompt(caps: Option<&v::PromptCapabilities>, blocks: &[stable::ContentBlock]) -> bool {
    blocks.iter().all(|b| match b {
        stable::ContentBlock::Image(_) => caps.is_some_and(|p| p.image.is_some()),
        stable::ContentBlock::Audio(_) => caps.is_some_and(|p| p.audio.is_some()),
        stable::ContentBlock::Resource(_) => caps.is_some_and(|p| p.embedded_context.is_some()),
        _ => true,
    })
}

fn work_state(state: &v::StateUpdate, visible: &mut bool) -> Option<Msg> {
    let (foreground, background) = state_summary(state);
    let needs = matches!(foreground, "requires_action" | "unknown") || !background.is_empty();
    let was_visible = std::mem::replace(visible, needs);
    if !needs && !was_visible {
        return None;
    }
    Some(Msg::WorkState {
        state: foreground.into(),
        background,
    })
}

fn cancel_session(cx: &Connection, id: &v::SessionId) -> Result<tokio::time::Instant, Error> {
    cx.peer
        .send_notification(v::CancelSessionNotification::new(id.clone()))?;
    Ok(tokio::time::Instant::now() + std::time::Duration::from_secs(5))
}
async fn cancel_work(cx: &Connection, (owner, kind, key): (String, String, String)) -> bool {
    // Cancellation must not replace the current prompt's elicitation scope.
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        if kind == "tool" {
            cx.peer
                .prepare_request(v::CancelToolCallRequest::new(owner, key))
                .block_task()
                .await
                .is_ok()
        } else {
            cx.peer
                .prepare_request(v::CancelTerminalRequest::new(owner, key))
                .block_task()
                .await
                .is_ok()
        }
    })
    .await
    .unwrap_or(false)
}
