//! Typed ACP transport. Each session owns one adapter process.

use std::path::PathBuf;
use std::time::Duration;

use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::v1::{ConnectionTo, Responder, schema as acp};
use agent_client_protocol::{AcpAgentConfig, Agent, Client, Error, ErrorCode};
use tokio::sync::{mpsc, oneshot};
use tokio::time::timeout;
use tuki_protocol::{ConfigOption, ServerMessage, Usage};

use crate::updates::{config_options, wire_name};
pub(crate) mod failure;
mod isolated;
mod management;
pub(crate) mod predict;
mod prompt;
pub(crate) mod review;
mod setup;
pub(crate) const NO_PREVIEW: &str = "This agent does not offer a settings preview.";
pub(crate) mod steering;
pub(crate) use preview::convert;
use prompt::prompt;
pub(crate) use setup::{duplicate_modes, initial_settings, is_review_mode, mcp_servers};
use setup::{initialize, open, review_mode, session_settings, set_config, set_mode, unsafe_mode};
mod preview;
pub(crate) mod submission;
mod tokens;
mod work;

// Commands are serialized per adapter. Publish the reserved request ID before
// sending so an immediate, request-scoped elicitation can be authenticated.
type RequestScope = std::sync::Arc<std::sync::Mutex<Option<acp::RequestId>>>;
// The request handler is installed before initialize. Publish the endpoint
// only when session setup actually declares the ACP relay.
type McpRelay = std::sync::Arc<std::sync::OnceLock<(String, String)>>;
struct Connection {
    peer: ConnectionTo<Agent>,
    scope: RequestScope,
    relay: McpRelay,
}
struct ClearScope<'a>(&'a RequestScope);
impl Drop for ClearScope<'_> {
    fn drop(&mut self) {
        self.0.lock().expect("request scope").take();
    }
}

pub(crate) const EMPTY_CODEX_SESSION: &str =
    "The empty session was lost when the Codex app-server restarted. Start a new session.";

// Codex has no separate error code for this condition. Only recognize the
// exact diagnostic for the submitted session, never a quotation or another ID.
fn lost_codex_session(message: &str, id: &str) -> bool {
    !id.is_empty()
        && message
            .strip_suffix(" Start a new session.")
            .unwrap_or(message)
            .strip_prefix("Session ")
            .and_then(|s| s.strip_prefix(id))
            == Some(" had no messages yet and was lost when the Codex app-server restarted.")
}

// Only a validated timestamp crosses the boundary, never provider error text or IDs.
fn reset_time(data: Option<&serde_json::Value>) -> Option<u64> {
    data?
        .get("resetsAt")?
        .as_str()?
        .parse::<jiff::Timestamp>()
        .ok()?
        .as_millisecond()
        .try_into()
        .ok()
}

// An adapter may echo credentials in either field. Keep the SDK's private
// transport markers: v2 uses them to distinguish a lost receipt from rejection.
fn request_error(mut error: Error, prompt_session: Option<&str>) -> Error {
    error.data = if prompt_session.is_some() && error.code == ErrorCode::QUOTA_EXCEEDED {
        reset_time(error.data.as_ref()).map(serde_json::Value::from)
    } else {
        None
    };
    error.message = match error.code {
        ErrorCode::INTERNAL_ERROR
            if prompt_session.is_some_and(|id| lost_codex_session(&error.message, id)) =>
        {
            EMPTY_CODEX_SESSION.into()
        }
        code => code.to_string(),
    };
    error
}

fn resume_failed(error: Error) -> Error {
    // An agent that closed has its own explanation.
    if agent_client_protocol::is_connection_terminated(&error)
        || agent_client_protocol::is_incoming_transport_closed(&error)
    {
        return error;
    }
    Error::new(
        error.code,
        format!(
            "Could not reopen this session (error {}). Try again or start a new thread.",
            i32::from(error.code)
        ),
    )
}

impl Connection {
    async fn request<R: agent_client_protocol::JsonRpcRequest>(
        &self,
        r: R,
    ) -> Result<R::Response, Error> {
        self.scoped_request(r, None, false).await
    }

    async fn scoped_request<R: agent_client_protocol::JsonRpcRequest>(
        &self,
        r: R,
        prompt_session: Option<&str>,
        steering: bool,
    ) -> Result<R::Response, Error> {
        let prepared = self.peer.prepare_request(r);
        *self.scope.lock().expect("request scope") = Some(prepared.id().clone());
        let _guard = ClearScope(&self.scope);
        let result = if steering {
            steering::ordered(prepared).await.map(|(reply, _)| reply)
        } else {
            prepared.block_task().await
        };
        result.map_err(|error| request_error(error, prompt_session))
    }
}

#[derive(Default)]
pub(super) struct Setup {
    pub instructions: String,
    pub replace: bool,
    pub directories: Vec<PathBuf>,
    pub servers: Option<String>,
    pub initial: Option<String>,
}

pub(super) enum Purpose {
    Session,
    Account(Option<String>, bool),
    Options {
        directories: Vec<PathBuf>,
        reply: oneshot::Sender<Result<tuki_protocol::SessionPreview, &'static str>>,
    },
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Suggestions {
    Off,
    On,
    AfterSchedule,
}

pub(super) struct Launch {
    pub checkpoints: crate::runtime::Checkpoints,
    pub processes: crate::host::Processes,
    pub claude: bool,
    // Asking for suggestions can cost the agent another request after each turn.
    pub suggestions: Suggestions,
    pub setup: Option<Setup>,
    pub context_guide: Option<String>,
    pub project_instructions: Option<String>,
    pub command: Vec<String>,
    pub proxies: Vec<AcpAgentConfig>,
    pub env: std::collections::HashMap<String, String>,
    pub cwd: PathBuf,
    pub purpose: Purpose,
    pub fork: Option<String>,
    pub cursor: Option<String>,
    pub import: bool,
    pub idle_settings: Option<Vec<tuki_protocol::ConfigOption>>,
    pub resume: Option<String>,
    pub mcp: Option<(String, String)>,
}

impl Setup {
    // Optional library guidance must never turn an otherwise supported launch
    // into a request for an unsupported system prompt.
    fn with_library(mut self, guide: Option<String>, supported: bool) -> Self {
        if supported && let Some(guide) = guide {
            if self.instructions.trim().is_empty() {
                self.instructions = guide;
                self.replace = false;
            } else {
                self.instructions = format!("{guide}\n\n{}", self.instructions);
            }
        }
        self
    }
}

pub(super) const NO_INSTRUCTIONS: &str = "This agent does not support custom instructions. Check project instructions and Session setup.";

pub(super) enum Command {
    CancelWork(String, String, String, std::time::Instant),
    Prompt {
        blocks: Vec<acp::ContentBlock>,
        verbatim: bool,
        history: Option<String>,
        cancelled: oneshot::Receiver<()>,
        submission: Option<submission::Submission>,
    },
    Configure {
        id: String,
        value: String,
        boolean: bool,
    },
    /// Whether Claude should predict the next message after this turn.
    Suggest(bool),
    Archive(String, bool),
    Inspect(String),
    Rewind(String),
    Delete(String),
    List {
        cursor: Option<String>,
        request_id: Option<String>,
    },
    Title(String),
    Providers(String, Option<String>, Option<String>),
}

pub(super) enum ChildReport {
    State {
        // Parent announcements establish ownership. Direct reports require a known child.
        parent: Option<String>,
        update: Box<acp::SubagentUpdate>,
        reported: std::time::Instant,
        background: Vec<String>,
    },
    Options(String, Vec<ConfigOption>),
    Commands(String, Vec<tuki_protocol::SlashCommand>),
}

pub(super) enum Event {
    /// The connected agent is working without a locally submitted prompt.
    Foreground {
        stop: oneshot::Sender<()>,
        state: String,
        background: Vec<String>,
    },
    Child(ChildReport),
    Work(ServerMessage, std::time::Instant),
    Message(ServerMessage),
    LegacyConfig(Vec<ConfigOption>),
    ModeChanged(String),
    Complete(String),
    Tokens(tokens::Report),
    SessionUsage(String, Usage),
    Compaction(
        String,
        Box<agent_client_protocol::v2::schema::CompactionUpdate>,
    ),
    Cursor(String, Box<agent_client_protocol::v2::schema::CursorUpdate>),
    Rewound(String, String),
    Loaded,
    Host(Box<crate::host::Request>),
    Question(
        Box<acp::CreateElicitationRequest>,
        crate::updates::QuestionReply,
    ),
    Update(Box<acp::SessionNotification>),
    Permission(
        Box<acp::RequestPermissionRequest>,
        crate::updates::PermissionReply,
    ),
}

// The project can move while the adapter is negotiating capabilities.
async fn require_workspace(cwd: &std::path::Path) -> Result<(), Error> {
    if !crate::project::available(cwd).await {
        return Err(Error::new(
            ErrorCode::INVALID_PARAMS,
            crate::project::UNAVAILABLE,
        ));
    }
    Ok(())
}

pub(super) async fn run(
    mut launch: Launch,
    commands: mpsc::Receiver<Command>,
    children: mpsc::Receiver<(String, std::time::Instant)>,
    events: mpsc::Sender<Event>,
) -> Result<(), Error> {
    if let Some(project) = launch.project_instructions.take() {
        let setup = launch.setup.get_or_insert_default();
        if setup.instructions.trim().is_empty() {
            setup.instructions = project;
            setup.replace = false;
        } else {
            setup.instructions = format!("{project}\n\n{}", setup.instructions);
        }
    }
    let mut args = std::mem::take(&mut launch.command).into_iter();
    let executable = args.next().ok_or_else(Error::invalid_params)?;
    let config = AcpAgentConfig::new(executable)
        .args(args)
        .envs(std::mem::take(&mut launch.env));
    let proxies = std::mem::take(&mut launch.proxies);
    // A v1 selection needs a fresh initialize with v1 client capabilities.
    // Only the handshake can return the untouched launch and command queues.
    let Some((launch, mut commands, mut children)) = preview::run(
        crate::proxy::endpoint(config.clone(), &proxies),
        launch,
        commands,
        children,
        events.clone(),
    )
    .await?
    else {
        return Ok(());
    };
    if launch.idle_settings.is_some() {
        return Err(unsafe_mode());
    }
    let adapter = crate::proxy::endpoint(config, &proxies);
    let relay_endpoint = McpRelay::default();
    let bridge = relay_endpoint.clone();
    let updates = events.clone();
    let mut importing = launch.import;
    let permissions = events.clone();
    let questions = events.clone();
    let scope = RequestScope::default();
    let current = scope.clone();
    let completions = events.clone();
    let account_updates = events.clone();
    let quota_updates = events.clone();
    macro_rules! host_handler {
        ($request:ident,$variant:ident) => {{
            let tx = events.clone();
            async move |request: acp::$request, responder, _cx| {
                let _ = tx
                    .send(Event::Host(Box::new(crate::host::Request::$variant(
                        request, responder,
                    ))))
                    .await;
                Ok(())
            }
        }};
    }
    Client
        .v1()
        .on_receive_request(async move |request:acp::MessageMcpRequest, reply:Responder<acp::MessageMcpResponse>,_cx|{
            let response=relay(bridge.get(),request).await;
            reply.respond(response)
        },agent_client_protocol::on_receive_request!())
        .on_receive_notification(async move |_message:acp::MessageMcpNotification,_cx|{
            // The built-in stateless MCP endpoint has no notification subscriptions.
            Ok(())
        },agent_client_protocol::on_receive_notification!())
        .on_receive_notification(
            async move |r: acp::AuthStatusUpdateNotification, _cx| {
                let _ = account_updates
                    .send(Event::Message(ServerMessage::AccountState {
                        limit_owner: management::limit_owner(&r.state,&r.accounts),
                        state: management::account_label(r.state,r.accounts),
                    }))
                    .await;
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .on_receive_notification(
            async move |r: acp::QuotaStatusUpdateNotification, _cx| {
                let (lines, meters) = management::quota_report(r.pools);
                let _ = quota_updates
                    .send(Event::Message(ServerMessage::Quota {
                        lines, meters: Some(meters),
                    }))
                    .await;
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .on_receive_request(
            async move |r: acp::CreateElicitationRequest, reply:Responder<acp::CreateElicitationResponse>, _cx| {
                if let acp::ElicitationScope::Request(req)=r.scope() && current.lock().expect("request scope").as_ref()!=Some(&req.request_id) {
                    return reply.respond(acp::CreateElicitationResponse::new(acp::ElicitationAction::Cancel));
                }
                let _ = questions.send(Event::Question(Box::new(r), crate::updates::QuestionReply::Stable(reply))).await;
                Ok(())
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_notification(
            async move |r: acp::CompleteElicitationNotification, _cx| {
                let _ = completions.send(Event::Complete(r.elicitation_id.to_string())).await;
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .on_receive_request(
            host_handler!(ReadTextFileRequest, Read),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            host_handler!(WriteTextFileRequest, Write),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            host_handler!(CreateTerminalRequest, Create),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            host_handler!(TerminalOutputRequest, Output),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            host_handler!(KillTerminalRequest, Kill),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            host_handler!(WaitForTerminalExitRequest, Wait),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            host_handler!(ReleaseTerminalRequest, Release),
            agent_client_protocol::on_receive_request!(),
        )
        // A load response is the replay boundary. The SDK can dispatch the next
        // child event before the task awaiting the response gets CPU time.
        .on_receive_dispatch(
            async move |dispatch:agent_client_protocol::v1::Dispatch<acp::LoadSessionRequest,tokens::Notification>,_cx| {
                use agent_client_protocol::v1::Dispatch;
                match dispatch {
                    Dispatch::Notification(n)=>{
                        // V1 has no rewind. Its cursor type drops the capability, but an
                        // unexpected notification would end the session as invalid.
                        match n.0["update"]["sessionUpdate"].as_str() {
                            Some("session_rewound") => return Ok(()),
                            Some("cursor_update") if importing => return Ok(()),
                            _ => {}
                        }
                        updates.send(n.event()?).await.map_err(Error::into_internal_error)
                    },
                    Dispatch::Response(result,router)=>{
                        if result.is_ok(){
                            importing = false;
                            updates.send(Event::Loaded).await.map_err(Error::into_internal_error)?;
                        }
                        router.route_with_result(result)
                    }
                    Dispatch::Request(_,responder)=>responder.respond_with_error(Error::method_not_found()),
                }
            },
            agent_client_protocol::on_receive_dispatch!(),
        )
        .on_receive_request(
            async move |request: acp::RequestPermissionRequest, responder, _cx| {
                // Moving the responder out of the callback leaves ACP free to dispatch other calls.
                let _ = permissions
                    .send(Event::Permission(Box::new(request), crate::updates::PermissionReply::Stable(responder)))
                    .await;
                Ok(())
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_with(adapter, async move |cx: ConnectionTo<Agent>| {
            let cx=Connection{peer:cx,scope,relay:relay_endpoint};
            let start = std::time::Instant::now();
            let init = initialize(&cx, launch.suggestions == Suggestions::On).await?;
            tracing::debug!(elapsed_ms = start.elapsed().as_millis(), "ACP v1 initialized");
            let steering = steering::supported(&init);
            let capabilities = init.agent_capabilities;
            if let Purpose::Options { directories, reply } = launch.purpose {
                let caps = &capabilities.session_capabilities;
                let result = match setup::check_preview(caps.options.is_some(), caps.additional_directories.is_some(), &directories) {
                    Ok(()) => {
                        let report = cx.request(acp::SessionOptionsRequest::new(launch.cwd)
                            .additional_directories(directories)).await?;
                        Ok(setup::preview(config_options(report.config_options.unwrap_or_default()), vec![], report.modes.map(|m| m.current_mode_id.to_string())))
                    }
                    Err(message) => Err(message),
                };
                let _ = reply.send(result);
                return Ok(());
            }
            if let Purpose::Account(method, logout) = launch.purpose {
                let account =
                    management::account(&cx, &capabilities, &init.auth_methods, method, logout)
                        .await?;
                let _ = events.send(Event::Message(account)).await;
                return Ok(());
            }
            let cwd = launch.cwd.clone();
            let mut listed = std::collections::HashMap::new();
            let session = timeout(
                Duration::from_secs(90),
                open(&cx, &capabilities, launch, &events),
            )
            .await
            .map_err(|_| {
                Error::new(
                    ErrorCode::INTERNAL_ERROR,
                    "The agent took too long to open the session. Try again. If it keeps happening, update the agent in Settings > Agent Providers.",
                )
            })??;
            loop {
                let command=tokio::select! {
                    // The provider can exit after replying while its background work is still live.
                    ()=cx.peer.incoming_closed()=>return Err(Error::new(ErrorCode::INTERNAL_ERROR, failure::DISCONNECTED)),
                    Some((child,_))=children.recv()=>{cx.peer.send_notification(acp::CancelNotification::new(child))?;continue}
                    item=commands.recv()=>match item { Some(c)=>c,None=>break }
                };
                let message = match command {
                    Command::Prompt { mut blocks, history, cancelled, submission, verbatim } => {
                        if let Some(s) = submission.as_ref().filter(|s| s.retry.is_some()) {
                            s.record(submission::Receipt::NotSent).await?;
                            return Err(Error::new(ErrorCode::INVALID_PARAMS, "This prompt can only be retried with ACP v2."));
                        }
                        if let Some(s) = &submission && !verbatim {
                            crate::runtime::attachments::media_paths(
                                &s.thread, &mut blocks, session.images, session.audio, session.resources,
                            ).await;
                        }
                        let unsupported = if blocks.iter().any(|b| {
                            matches!(b, acp::ContentBlock::Audio(_)) && !session.audio
                                || matches!(b, acp::ContentBlock::Resource(_)) && !session.resources
                        }) {
                            Some("The agent does not support this audio or embedded document.")
                        } else if !session.images
                            && blocks
                                .iter()
                                .any(|b| matches!(b, acp::ContentBlock::Image(_)))
                        {
                            Some("This agent does not support images.")
                        } else {
                            None
                        };
                        if let Some(message) = unsupported {
                            if let Some(s) = submission {
                                s.record(submission::Receipt::NotSent).await?;
                            }
                            ServerMessage::error(message)
                        } else {
                            if let Some(history) = history {
                                blocks.insert(0, acp::ContentBlock::Text(acp::TextContent::new(history)));
                            }
                            prompt(&cx, &session.id, blocks, cancelled, &mut children, submission.as_ref().filter(|_| steering)).await?
                        }
                    }
                    Command::Rewind(_) => return Err(Error::method_not_found()),
                    // Older adapters keep the choice they connected with. Tuki hides
                    // what they send.
                    Command::Suggest(_) => continue,
                    Command::Configure { id, value, boolean } => {
                        if id == "mode" && session.legacy_mode {
                            set_mode(&cx, &session.id, &value).await?;
                            if events.send(Event::ModeChanged(value)).await.is_err() {
                                break;
                            }
                            continue;
                        }
                        let confirmed_mode = (id == "mode").then(|| value.clone());
                        let options = set_config(&cx, &session.id, id.clone(), value, boolean).await?;
                        setup::setting_reply(id, confirmed_mode, options)
                    }
                    other => {
                        let change = other.session_change();
                        let operation = management::manage(&cx, &capabilities, &cwd, &session, &mut listed, other);
                        let msg = management::outcome(change, operation).await;
                        management::revoke_uncertain(&mut listed, &msg);
                        msg
                    }
                };
                if events.send(Event::Message(message)).await.is_err() {
                    break;
                }
            }
            if session.can_close {
                let _ = cx
                    .request(acp::CloseSessionRequest::new(session.id))
                    .await;
            }
            Ok(())
        })
        .await
}

struct OpenSession {
    id: acp::SessionId,
    images: bool,
    audio: bool,
    resources: bool,
    can_close: bool,
    legacy_mode: bool,
    can_list: bool,
    can_title: bool,
}

async fn relay(
    bridge: Option<&(String, String)>,
    r: acp::MessageMcpRequest,
) -> acp::MessageMcpResponse {
    use acp::{McpError, MessageMcpResponse as Response};
    let unavailable = || Response::error(McpError::new(-32603, "Tuki MCP unavailable"));
    let Some((url, token)) = bridge.filter(|_| r.server_id.to_string() == "tuki") else {
        return unavailable();
    };
    let Ok(client) = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(Duration::from_secs(60))
        .build()
    else {
        return unavailable();
    };
    let payload = serde_json::json!({"jsonrpc":"2.0","id":r.request_id.to_string(),"method":r.method,"params":r.params});
    let Ok(result) = client
        .post(url)
        .bearer_auth(token)
        .header("content-type", "application/json")
        .body(payload.to_string())
        .send()
        .await
    else {
        return unavailable();
    };
    let Ok(bytes) = result.bytes().await else {
        return unavailable();
    };
    let Ok(mut value) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return unavailable();
    };
    if let Some(result) = value.get_mut("result") {
        return Response::success(result.take());
    }
    serde_json::from_value(value["error"].take())
        .map(Response::error)
        .unwrap_or_else(|_| unavailable())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_prompt_quota_errors_retain_a_validated_reset_time() {
        let raw = || {
            Error::new(ErrorCode::QUOTA_EXCEEDED, "private").data(json!({
                "resetsAt": "2030-01-01T01:00:00+01:00", "detail": "private"
            }))
        };
        assert_eq!(request_error(raw(), None).data, None);
        let safe = request_error(raw(), Some("session"));
        assert_eq!(safe.data, Some(json!(1_893_456_000_000_u64)));
        assert_eq!(safe.message, "Quota exceeded");
        assert_eq!(reset_time(Some(&json!({"resetsAt":"tomorrow"}))), None);
    }

    #[test]
    fn request_errors_keep_codes_but_discard_untrusted_messages_and_data() {
        for code in [ErrorCode::REQUEST_CANCELLED, ErrorCode::new(-32025)] {
            let error = Error::new(code, "private message").data(json!({"detail":"private data"}));
            let safe = request_error(error, None);
            assert_eq!(safe.code, code);
            assert_eq!(safe.message, code.to_string());
            assert_eq!(safe.data, None);
        }
    }

    #[test]
    fn unsupported_mcp_and_untrusted_initial_modes_fail_closed() {
        let caps = acp::AgentCapabilities::new();
        assert!(
            session_settings(
                Some(r#"[{"name":"x","type":"http","url":"https://example.org"}]"#),
                None,
                &caps
            )
            .is_err()
        );
        assert!(
            session_settings(
                Some(r#"[{"name":"tuki","command":"example"}]"#),
                None,
                &caps
            )
            .is_err()
        );
        let caps = serde_json::from_value(json!({"sessionCapabilities":{"options":{}}})).unwrap();
        assert!(
            session_settings(
                None,
                Some(r#"[{"configId":"mode","value":"bypassPermissions"}]"#),
                &caps
            )
            .is_err()
        );
    }
    #[tokio::test]
    async fn mcp_relay_is_bound_to_tuki_and_preserves_result() {
        use axum::{Json, Router, routing::post};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let bridge = (
            format!("http://{}/mcp", listener.local_addr().unwrap()),
            "scoped".to_string(),
        );
        let app = Router::new().route(
            "/mcp",
            post(
                |headers: axum::http::HeaderMap, Json(body): Json<serde_json::Value>| async move {
                    assert_eq!(headers["Authorization"], "Bearer scoped");
                    assert_eq!(body["method"], "tools/list");
                    Json(json!({"result":{"tools":[{"name":"example"}]}}))
                },
            ),
        );
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let message = |server: &str| {
            serde_json::from_value(json!({"serverId":server,"requestId":"1","method":"tools/list"}))
                .unwrap()
        };
        let success = json!(relay(Some(&bridge), message("tuki")).await);
        assert_eq!(success["result"]["tools"][0]["name"], "example");
        let unknown = json!(relay(Some(&bridge), message("other")).await);
        assert!(unknown.get("error").is_some());
        task.abort();
    }
}
