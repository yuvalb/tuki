//! Only this listener can accept device credentials. It never mounts local
//! browser, adapter, MCP, webhook, credential, or health routes.
use super::connection::viewer;
use super::push;
use crate::runtime::{
    Arc, Duration, HashMap, HeaderMap, Hub, IntoResponse, PHONE_PROTOCOL_VERSION, Response, Result,
    Router, State, StatusCode, Value, Viewer, ViewerHandshake, WebSocketUpgrade, get, json, now,
    post, uuid, watch,
};
use axum::{body::Bytes, extract::DefaultBodyLimit, http::header};
use std::net::Ipv4Addr;
use tokio::net::TcpListener;
use tuki_protocol::{
    GitAction, PhoneAction, PhoneFailure, PhonePairing, PreferencePatch, TerminalCommand,
    ThreadAction, ViewerSelection, WorkspaceCommand as Cmd, WorkspaceQuery,
};

mod devices;
#[cfg(test)]
mod tests;
pub(in crate::runtime) use devices::{
    Grant, OneUse, Registry, manage_saved, open_private, secret, valid_name,
};

const COOKIE: &str = "__Host-tuki";
const LIFETIME: u64 = 30 * 24 * 60 * 60;

pub struct PhoneEndpoint {
    listener: TcpListener,
    pub(in crate::runtime) registry: Registry,
}

impl Registry {
    pub(in crate::runtime) fn origin(&self) -> &str {
        &self.origin
    }
}

pub(in crate::runtime) fn valid_origin(origin: &str) -> bool {
    reqwest::Url::parse(origin).is_ok_and(|url| {
        url.scheme() == "https"
            && url.origin().ascii_serialization() == origin
            && origin != "https://localhost"
    })
}

impl PhoneEndpoint {
    pub async fn configured(
        profile: Option<&std::path::Path>,
    ) -> std::result::Result<Option<Self>, PhoneFailure> {
        let origin = std::env::var_os("TUKI_REMOTE_ORIGIN");
        let port = std::env::var_os("TUKI_REMOTE_PORT");
        if origin.is_none() && port.is_none() {
            return Ok(None);
        }
        let origin = origin
            .and_then(|o| o.into_string().ok())
            .filter(|o| valid_origin(o))
            .ok_or(PhoneFailure::InvalidOrigin)?;
        let port = port
            .and_then(|p| match p.to_str()? {
                "auto" => Some(0),
                value => value.parse::<u16>().ok().filter(|p| *p != 0),
            })
            .ok_or(PhoneFailure::InvalidPort)?;
        let path = profile
            .ok_or(PhoneFailure::Unavailable)?
            .join("phones.sqlite3");
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port))
            .await
            .map_err(|error| match error.kind() {
                std::io::ErrorKind::AddrInUse => PhoneFailure::PortBusy,
                _ => PhoneFailure::Unavailable,
            })?;
        let registry = Registry::open(origin, &path).map_err(|_| PhoneFailure::Unavailable)?;
        Ok(Some(Self { listener, registry }))
    }

    pub(in crate::runtime) fn routes(self, hub: Arc<Hub>) -> (TcpListener, Router) {
        let router = Router::new().route("/client", get(upgrade)).route(
            "/pair",
            post(pair).delete(forget).layer(DefaultBodyLimit::max(4096)),
        );
        let router = if hub.hosts.is_some() {
            router.route("/host", get(super::hosts::upgrade))
        } else {
            router
        };
        (self.listener, router.with_state(hub))
    }
}

impl Hub {
    // Verify the listener before replacing a live invitation. A stopped web
    // process can leave a descriptor pointing at a reused port.
    async fn local_pairing_origin(&self) -> Option<String> {
        use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
        let path = crate::paths::get().data.as_ref()?.join("web.json");
        let web: tuki_protocol::RunningWebHost =
            serde_json::from_slice(&tokio::fs::read(path).await.ok()?).ok()?;
        let port = reqwest::Url::parse(&self.origin)
            .ok()?
            .port_or_known_default()?;
        let launcher = std::env::var("TUKI_LAUNCHER_PID")
            .ok()
            .and_then(|pid| pid.parse().ok());
        if !web.belongs_to(std::process::id(), port, launcher) || web.instance_id.is_none() {
            return None;
        }
        let pid = web.pid;
        tokio::task::spawn_blocking(move || {
            let mut system = System::new().ok()?;
            let ids = [
                Pid::from_u32(pid),
                Pid::from_u32(launcher.unwrap_or(std::process::id())),
            ];
            system.refresh_processes_specifics(
                ProcessesToUpdate::Some(&ids),
                false,
                ProcessRefreshKind::nothing().without_tasks(),
            );
            ids.iter()
                .all(|id| system.process(*id).is_some())
                .then_some(())
        })
        .await
        .ok()??;
        let origin = format!("http://127.0.0.1:{}", web.ready.port);
        let response = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_millis(1500))
            .build()
            .ok()?
            .head(&origin)
            .send()
            .await
            .ok()?;
        let headers = response.headers();
        (response.status().is_success()
            && web.matches_listener(
                headers.get_all("x-tuki-host").iter().map(|h| h.as_bytes()),
                headers
                    .get_all("x-tuki-instance")
                    .iter()
                    .map(|h| h.as_bytes()),
            ))
        .then_some(origin)
    }

    pub(in crate::runtime) async fn manage_clients(
        &self,
        action: PhoneAction,
    ) -> Result<tuki_protocol::PhoneSettings> {
        if matches!(action, PhoneAction::PairLocal) {
            let origin = self
                .local_pairing_origin()
                .await
                .ok_or("Start the web client first.")?;
            let mut reply = self.browser_registry().await?.manage(action).await?;
            reply.origin = Some(origin);
            return Ok(reply);
        }
        if let Some(registry) = &self.phones {
            return registry.manage(action).await;
        }
        if matches!(action, PhoneAction::List | PhoneAction::Revoke { .. })
            && let Some(registry) = self.loopback_clients.get()
        {
            return registry.manage(action).await;
        }
        manage_saved(action).await
    }

    pub(in crate::runtime) async fn browser_registry(&self) -> Result<&Registry> {
        if let Some(registry) = &self.phones {
            return Ok(registry);
        }
        self.loopback_clients
            .get_or_try_init(|| async {
                let path = crate::paths::get()
                    .data
                    .as_ref()
                    .ok_or("Missing profile.")?
                    .join("phones.sqlite3");
                tokio::task::spawn_blocking(move || Registry::open(String::new(), &path)).await?
            })
            .await
    }

    pub(in crate::runtime) fn phone_registry(&self) -> Result<&Registry> {
        self.phones
            .as_ref()
            .ok_or_else(|| "Enable phone access on the host first.".into())
    }
}

fn origin(headers: &HeaderMap) -> Option<&str> {
    let mut values = headers.get_all(header::ORIGIN).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

fn cookie(headers: &HeaderMap) -> Option<String> {
    let mut result = None;
    for header in headers.get_all(header::COOKIE) {
        for field in header.to_str().ok()?.split(';') {
            if let Some((COOKIE, value)) = field.trim().split_once('=') {
                if result.is_some() {
                    return None;
                }
                result = Some(value.to_owned());
            }
        }
    }
    result
}

fn set_cookie(value: &str, seconds: u64) -> Response {
    let cookie =
        format!("{COOKIE}={value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age={seconds}");
    (
        StatusCode::NO_CONTENT,
        [
            (header::SET_COOKIE, cookie),
            (header::CACHE_CONTROL, "no-store".into()),
        ],
    )
        .into_response()
}

async fn pair(State(h): State<Arc<Hub>>, headers: HeaderMap, body: Bytes) -> Response {
    let Ok(registry) = h.phone_registry() else {
        return StatusCode::FORBIDDEN.into_response();
    };
    if origin(&headers) != Some(&registry.origin) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_none_or(|ty| !ty.trim().eq_ignore_ascii_case("application/json"))
    {
        return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
    }
    let Ok(req) = serde_json::from_slice::<PhonePairing>(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    if req.version != PHONE_PROTOCOL_VERSION {
        return StatusCode::NOT_ACCEPTABLE.into_response();
    }
    if let Some(current) = cookie(&headers).filter(|device| devices::valid_device(device))
        && registry.login(current, true).await.is_ok()
    {
        return StatusCode::CONFLICT.into_response();
    }
    match registry.pair(req.pair, req.name, true).await {
        Ok(device) => set_cookie(&device, LIFETIME),
        Err(_) => StatusCode::UNAUTHORIZED.into_response(),
    }
}

async fn forget(State(h): State<Arc<Hub>>, headers: HeaderMap) -> Response {
    let Ok(registry) = h.phone_registry() else {
        return StatusCode::FORBIDDEN.into_response();
    };
    if origin(&headers) != Some(&registry.origin) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if let Some(device) = cookie(&headers).filter(|device| devices::valid_device(device))
        && registry.forget_cookie(device).await.is_err()
    {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    set_cookie("", 0)
}

pub(in crate::runtime) enum Client {
    Loopback,
    Native,
    Browser(Option<String>),
}

pub(in crate::runtime) enum Login {
    Device(Grant, Box<ViewerSelection>),
    Paired(String),
}

pub(in crate::runtime) async fn local_upgrade(
    State(h): State<Arc<Hub>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if origin(&headers) != Some(&h.origin) {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.max_message_size(64 * 1024 * 1024)
        .on_upgrade(move |socket| viewer(socket, h, Some(Client::Loopback)))
}

async fn upgrade(State(h): State<Arc<Hub>>, headers: HeaderMap, ws: WebSocketUpgrade) -> Response {
    let client = match origin(&headers) {
        Some("https://localhost" | "capacitor://localhost") => Client::Native,
        Some(site) if h.phones.as_ref().is_some_and(|p| site == p.origin) => {
            Client::Browser(cookie(&headers))
        }
        _ => return StatusCode::FORBIDDEN.into_response(),
    };
    ws.max_message_size(64 * 1024 * 1024)
        .on_upgrade(move |socket| viewer(socket, h, Some(client)))
}

impl Registry {
    pub(in crate::runtime) async fn authenticate(
        &self,
        client: Client,
        auth: ViewerHandshake,
    ) -> Result<Login> {
        match (client, auth) {
            (
                Client::Browser(Some(device)),
                ViewerHandshake::Browser {
                    cookie: true,
                    selection,
                    ..
                },
            ) if devices::valid_device(&device) => Ok(Login::Device(
                self.login(device, true).await?,
                Box::new(selection),
            )),
            (Client::Loopback, ViewerHandshake::Pair(pair)) => Ok(Login::Paired(
                self.redeem(pair.pair, pair.name, true, true).await?,
            )),
            (
                Client::Loopback,
                ViewerHandshake::Device {
                    device, selection, ..
                },
            ) if devices::valid_device(&device) => Ok(Login::Device(
                self.login(format!("local:{device}"), true).await?,
                Box::new(selection),
            )),
            (Client::Native, ViewerHandshake::Pair(pair)) => {
                Ok(Login::Paired(self.pair(pair.pair, pair.name, false).await?))
            }
            (
                Client::Native,
                ViewerHandshake::Device {
                    device, selection, ..
                },
            ) => Ok(Login::Device(
                self.login(device, false).await?,
                Box::new(selection),
            )),
            _ => Err("Invalid device.".into()),
        }
    }
}

impl Viewer {
    pub(in crate::runtime) fn check_connected(&self) -> Result<()> {
        if let Some(grant) = self.role.phone() {
            grant.check()?;
        }
        Ok(())
    }
}

pub(in crate::runtime) async fn revoked(phone: &mut Option<Grant>) {
    match phone {
        Some(grant) => grant.revoked().await,
        None => std::future::pending().await,
    }
}

impl Grant {
    pub(in crate::runtime) fn authorize(&self, viewer: &Viewer, command: &Cmd) -> Result<()> {
        self.check()?;
        if self.host.is_some() && matches!(command, Cmd::Preferences { .. }) {
            return Err("Changing settings is unavailable through a linked host.".into());
        }
        if self.host.is_some()
            && matches!(
                command,
                Cmd::RegisterPush { .. }
                    | Cmd::WebPush { .. }
                    | Cmd::Phones { .. }
                    | Cmd::Board { .. }
            )
        {
            return Err("Device management is unavailable through a linked host.".into());
        }
        let watched = viewer.watching.each_ref().map(Option::as_deref);
        // Only a directly paired companion may settle. The state transition and
        // viewer-owned Undo receipt are checked under the data lock.
        if self.host.is_none() && !self.workspace() && phone_settlement(command) {
            return Ok(());
        }
        if allowed(&viewer.selected, watched, command) {
            return Ok(());
        }
        let Some(terminal) = self.workspace_terminal else {
            return Err("This action is unavailable on a paired phone.".into());
        };
        if workspace_allowed(&viewer.selected, watched, terminal, command) {
            return Ok(());
        }
        Err("This action is unavailable in a paired workspace.".into())
    }
}

fn phone_settlement(command: &Cmd) -> bool {
    use ThreadAction::*;
    use tuki_protocol::ThreadOrganization::{Active, Settled};
    matches!(
        command,
        Cmd::ThreadImpact {
            settle: Some(true),
            archive: None,
            ..
        } | Cmd::Thread {
            action: SetOrganization {
                state: Settled,
                review: Some(_),
                ..
            } | SetOrganization { state: Active, .. }
                | UndoThreadAction { .. }
                | ForgetThreadAction { .. },
            ..
        }
    )
}

// A workspace inherits companion commands. Agent setup, device management,
// credentials, browser control and automation remain on the host.
fn workspace_allowed(
    selected: &str,
    watching: [Option<&str>; 2],
    terminal: bool,
    command: &Cmd,
) -> bool {
    use ThreadAction::*;
    match command {
        Cmd::Board {
            thread_id,
            action:
                tuki_protocol::BoardAction::Read { .. } | tuki_protocol::BoardAction::Save { .. },
        } => thread_id == selected || watching.contains(&Some(thread_id.as_str())),
        Cmd::ThreadImpact {
            settle: Some(true), ..
        }
        | Cmd::ThreadImpact {
            archive: Some(true),
            ..
        }
        | Cmd::SaveDocument { .. }
        | Cmd::DiscardUnusedSideChat { .. } => true,
        Cmd::NewThread {
            parent_id: Some(parent),
            ..
        }
        | Cmd::ContinueThread {
            parent_id: parent, ..
        }
        | Cmd::NewSideChat {
            parent_id: parent, ..
        } => parent == selected,
        Cmd::Query { query, .. } => matches!(
            query,
            WorkspaceQuery::Paths { .. }
                | WorkspaceQuery::Files { .. }
                | WorkspaceQuery::Part { .. }
                | WorkspaceQuery::Archive { .. }
                | WorkspaceQuery::Locate { .. }
                | WorkspaceQuery::Document { .. }
                | WorkspaceQuery::DiffVersion {
                    revision: tuki_protocol::FileRevision::Untracked,
                    ..
                }
        ),
        Cmd::Git { action, .. } => matches!(
            action,
            GitAction::Stage { .. } | GitAction::Unstage { .. } | GitAction::Commit { .. }
        ),
        Cmd::Terminal { command } => {
            terminal
                && matches!(
                    command,
                    TerminalCommand::Open { login: None, .. }
                        | TerminalCommand::Resume { .. }
                        | TerminalCommand::Resize { .. }
                        | TerminalCommand::Write { .. }
                        | TerminalCommand::Close { .. }
                )
        }
        Cmd::Thread {
            thread_id,
            action: SetNextModel { selection, .. },
            ..
        } => thread_id == selected && selection.effort.is_none(),
        Cmd::Thread { action, .. } => matches!(
            action,
            SetOrganization { .. }
                | UndoThreadAction { .. }
                | ForgetThreadAction { .. }
                | DiscardDraft { .. }
                | SetNeverSettle { .. }
                | Pin { .. }
                | RenameThread { .. }
                | SetArchived { .. }
                | ReturnToParent { .. }
        ),
        _ => false,
    }
}

// A new local feature must remain local until its phone authority is reviewed.
pub(in crate::runtime) fn allowed(
    selected: &str,
    watched: [Option<&str>; 2],
    command: &Cmd,
) -> bool {
    use ThreadAction::*;
    match command {
        Cmd::ChangeLabels {
            change: tuki_protocol::LabelChange::Assign { thread_ids, .. },
        } => thread_ids.len() == 1 && thread_ids[0] == selected,
        Cmd::PrepareDraftWorktree {
            thread_id,
            branch: None,
            review: None,
            ..
        } => thread_id == selected,
        Cmd::LaunchSuggestion {
            thread_id,
            suggestion,
        } => thread_id == selected && !suggestion.isolated,
        Cmd::LoadProfile { thread_id, .. } => {
            thread_id == selected || watched.contains(&Some(thread_id.as_str()))
        }
        Cmd::Ping
        | Cmd::Projects
        | Cmd::Agents
        | Cmd::MarkAllRead { .. }
        | Cmd::VisibleThreads { .. }
        | Cmd::WatchThread { .. }
        | Cmd::LoadHistory { .. }
        | Cmd::SearchThreads { .. }
        | Cmd::RegisterPush { .. }
        | Cmd::WebPush { .. }
        | Cmd::Phones {
            action: PhoneAction::Forget,
        }
        | Cmd::OpenHomeDraft { .. }
        | Cmd::NewScratch { .. }
        | Cmd::NewThread {
            parent_id: None, ..
        } => true,
        Cmd::Preferences { changes } => arranges_home(changes),
        Cmd::Query { query, .. } => query.is_diff(),
        // An edit can arrive after its viewer has opened another thread.
        Cmd::Thread {
            action:
                SelectThread
                | SelectMessage { .. }
                | SetDraft { .. }
                | CancelUpload { .. }
                | SetUnread { .. },
            ..
        } => true,
        Cmd::Thread {
            thread_id,
            action:
                AppendDiffComments {
                    tracked_id: None, ..
                }
                | AppendPlanComments { .. },
            ..
        } => thread_id == selected,
        Cmd::Thread {
            thread_id, action, ..
        } if thread_id == selected || watched.contains(&Some(thread_id.as_str())) => matches!(
            action,
            Submit { .. }
                | Steer { .. }
                | SteerQueued { .. }
                | ResolveSteering { .. }
                | ClearQueue { .. }
                | SendIndependent { .. }
                | AttachImages { .. }
                | UploadChunk { .. }
                | AnswerWithFiles { .. }
                | DenyWithNote { .. }
                | RemoveImage { .. }
                | InsertTextFile { .. }
                | Stop
                | Connect
                | Respond { .. }
                | Answer { .. }
                | ScheduleQuotaResume { .. }
                | CancelQuotaResume { .. }
                | ResumeQuota { .. }
                | DismissQuota { .. }
                | ResumeQueue { .. }
                | EditQueued { .. }
                | MoveQueued { .. }
                | RemoveQueued { .. }
                | UseSuggestion { .. }
                | StashPrompt { .. }
                | RestoreStashedPrompt { .. }
                | DeleteStashedPrompt { .. }
        ),
        _ => false,
    }
}

// A layout holds only section names and whether each is hidden. Listing every
// field makes a new setting fail to compile here until its access is decided.
fn arranges_home(changes: &PreferencePatch) -> bool {
    matches!(
        changes,
        PreferencePatch {
            home_layout: Some(_),
            expected_home_layout: Some(_),
            lab_home: None,
            lab_workflows: None,
            lab_scheduled_tasks: None,
            lab_contexts: None,
            lab_thread_profiler: None,
            lab_pinned_phrases: None,
            auto_resume: None,
            settle_idle_days: None,
            settle_closed_pulls: None,
            open_links_externally: None,
            default_browser_access: None,
            default_workspace_tools: None,
            agent_messages: None,
            theme: None,
            font_size: None,
            send_key: None,
            steer_while_busy: None,
            provider: None,
            default_model: None,
            prompt_suggestions: None,
            git_suggestions: None,
        }
    )
}

// Legacy imports may carry additional fields. Explicitly select only the
// phone layout's inputs so setup instructions and server definitions stay local.
pub(in crate::runtime) fn filter_preferences(preferences: &mut Value) {
    let phrases = preferences["labPinnedPhrases"] == true;
    let home = preferences["labHome"] == true;
    preferences.as_object_mut().unwrap().retain(|key, _| {
        matches!(
            key.as_str(),
            "theme"
                | "customThemes"
                | "threadLabels"
                | "projectTitles"
                | "projectIcons"
                | "labThreadProfiler"
                | "fontSize"
                | "sendKey"
                | "steerWhileBusy"
                | "provider"
                | "overrides"
                | "labPinnedPhrases"
                | "labHome"
        ) || (phrases && key == "pinnedPhrases")
            || (home && key == "homeLayout")
    });
}

pub(in crate::runtime) fn filter_thread(summary: &mut Value) {
    summary.as_object_mut().unwrap().retain(|key, _| {
        matches!(
            key.as_str(),
            "id" | "workspace"
                | "labelIds"
                | "organization"
                | "wokeAt"
                | "pinned"
                | "provider"
                | "title"
                | "draft"
                | "newWorktree"
                | "checkingDefaults"
                | "draftGeneration"
                | "draftRevision"
                | "draftFiles"
                | "planRevision"
                | "diffRevision"
                | "updated"
                | "handoffPosition"
                | "restoredThrough"
                | "quotaPause"
                | "agentFailure"
                | "turnFailed"
                | "parentId"
                | "forkOrigin"
                | "sideChat"
                | "sessionId"
                | "unread"
                | "archived"
                | "running"
        )
    });
}

pub(in crate::runtime) fn filter_chat(chat: &mut Value, workspace: bool) {
    // An agent may propose a replacement without ever reading the file.
    // A chat-only device must not gain the old contents through the approval.
    if !workspace && let Some(requests) = chat["permissions"].as_array_mut() {
        for request in requests {
            if request["presentation"] == "patch"
                && request["requestId"]
                    .as_str()
                    .is_some_and(|id| id.starts_with("host-"))
                && let Some(detail) = request["detail"].as_str()
            {
                // The diff writer also ends rows on bare CR. An addition
                // must never carry the next context or deletion row with it.
                let mut lines = detail.split(['\r', '\n']);
                let path = lines.next().unwrap_or_default();
                let additions = lines
                    .filter(|line| line.starts_with('+'))
                    .collect::<Vec<_>>()
                    .join("\n");
                request["detail"] = json!(format!(
                    "{path}\nOnly additions shown. Review the full change on the host.\n{additions}"
                ));
                // A watch may approve only when the full input is available.
                request["hasInput"] = json!(false);
            }
        }
    }
    chat.as_object_mut().unwrap().retain(|key, _| {
        matches!(
            key.as_str(),
            "status"
                | "permissions"
                | "options"
                | "nextModel"
                | "defaultError"
                | "modelError"
                | "pendingModel"
                | "applyingModel"
                | "commands"
                | "paused"
                | "resumeHistoryRecipient"
                | "preparing"
                | "importing"
                | "startingAt"
                | "streamingFrom"
                | "browserAccess"
                | "steeringTurn"
                | "steeringReview"
                | "steerableQueue"
                | "workState"
                | "suggestedDraftId"
                | "suggestions"
                | "uncertainPrompt"
        )
    });
}
