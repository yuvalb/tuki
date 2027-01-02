//! Wire protocol shared by the tuki server and its clients.
//!
//! These Rust types are the single source of truth. `cargo test` exports them to
//! `bindings/protocol.ts`, which the TypeScript clients import as `@tuki/protocol`.
//! Change a message only by adding to it; renaming or retyping a field breaks
//! clients that have not updated yet.

use serde::{Deserialize, Serialize};
use ts_rs::TS;
mod workspace;
pub use workspace::*;

/// Bumped on every breaking change to the messages below.
pub const PROTOCOL_VERSION: u32 = 1;
/// Phone apps update independently of the local launcher.
pub const PHONE_PROTOCOL_VERSION: u32 = 1;
/// Hosts update independently of the phones paired with them.
pub const HOST_PROTOCOL_VERSION: u32 = 1;
/// Existing profiles use these two components below the OS configuration directory.
pub const PROFILE_VENDOR: &str = "@tuki";
pub const PROFILE_NAME: &str = "desktop";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum PermissionPresentation {
    Command,
    Patch,
    Markdown,
    Tool,
    WorkspaceTool,
}

/// A message a client sends to the server over the WebSocket.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ClientMessage {
    /// Allow or revoke this thread's agent control of browser tabs.
    BrowserAccess {
        enabled: bool,
    },
    /// Prepare the agent before the first prompt to discover session settings.
    Start,
    #[ts(optional_fields)]
    StartConfigured {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        servers: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        initial: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        protocol: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        operation: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cursor_id: Option<String>,
        instructions: String,
        replace: bool,
        directories: Vec<String>,
    },
    Answer {
        request_id: String,
        action: String,
        content: Option<String>,
    },
    CancelChild {
        session_id: String,
    },
    CancelWork {
        owner: String,
        kind: String,
        id: String,
    },
    Account {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        protocol: Option<String>,
        method: Option<String>,
        logout: bool,
    },
    ArchiveSession {
        session_id: String,
        archived: bool,
    },
    InspectSession {
        session_id: String,
    },
    DeleteSession {
        session_id: String,
    },
    PromptWithContext {
        text: String,
        images: Vec<PromptImage>,
        links: Vec<String>,
    },
    ForkAt {
        session_id: String,
        cursor_id: String,
    },
    Rewind {
        cursor_id: String,
    },
    Fork {
        session_id: String,
    },
    Import {
        session_id: String,
    },
    ListSessions {
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        request_id: Option<String>,
        cursor: Option<String>,
    },
    Providers {
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        request_id: Option<String>,
        action: String,
        data: Option<String>,
    },
    SetTitle {
        title: String,
    },
    /// Sends the user's text to the agent. The reply streams back as
    /// [`ServerMessage::AgentText`] chunks, then [`ServerMessage::TurnEnded`] or [`ServerMessage::QuotaExceeded`].
    Prompt {
        text: String,
    },
    /// Image data is base64 without a data URL prefix.
    PromptWithImages {
        text: String,
        images: Vec<PromptImage>,
    },
    /// Stop the current turn and decline unresolved permission requests.
    Cancel,
    /// A null option cancels this request. Other IDs must match a displayed option.
    PermissionResponse {
        request_id: String,
        option_id: Option<String>,
    },
    /// Select a value from the agent's latest configuration.
    SetConfig {
        config_id: String,
        value: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub directories: Vec<String>,
    pub archived: bool,
    pub session_id: String,
    pub title: Option<String>,
    pub updated_at: Option<String>,
}

/// Files on the host use an opaque id. Only the server resolves a path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StoredFile {
    pub id: String,
    pub size: u32,
}

/// Inline content. A display name is optional, including on old drafts and screenshots.
#[serde_with::skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields)]
pub struct PromptImage {
    pub stored: Option<StoredFile>,
    pub mime_type: String,
    pub data: String,
    pub name: Option<String>,
}

/// A rejected session change, or one whose acknowledgement was lost.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionChangeFailure {
    pub session_id: String,
    pub uncertain: bool,
}

/// One explicit choice offered by the provider.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct PermissionOption {
    pub id: String,
    pub name: String,
    pub kind: String,
}

/// One task in the agent's current plan.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct PlanEntry {
    pub content: String,
    pub status: String,
    pub priority: String,
}

/// One selectable value for a session setting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(optional_fields)]
pub struct ConfigChoice {
    #[serde(
        default,
        rename = "resolvedModel",
        skip_serializing_if = "Option::is_none"
    )]
    pub resolved_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    pub id: String,
    pub name: String,
}

/// Agent-supplied additions to the approved ACP invocation for interactive login.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct TerminalLogin {
    pub name: String,
    pub args: Vec<String>,
    pub env: std::collections::HashMap<String, String>,
}

/// A setting and its currently supported values.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ConfigOption {
    pub boolean: bool,
    pub id: String,
    pub name: String,
    pub value: String,
    pub choices: Vec<ConfigChoice>,
}

/// A provider command, shown by the composer after a slash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SlashCommand {
    pub name: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub hint: Option<String>,
}

/// A user-invocable ACP v2 skill. A built-in or MCP skill can have no local file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct AdvertisedSkill {
    pub name: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
}

/// Cumulative session cost, denominated in the currency reported by the provider.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct Cost {
    pub amount: f64,
    pub currency: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionTotals {
    #[serde(flatten)]
    pub counts: Usage,
    #[serde(default)]
    pub models: Option<Vec<ModelTokens>>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModelTokens {
    pub model: String,
    pub usage: Usage,
}

/// ACP metadata patches replace individual top-level values. Nested nulls
/// remain data. A missing patch leaves the previous metadata untouched.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MetadataPatch {
    Clear,
    Set(#[ts(type = "Record<string, unknown>")] serde_json::Map<String, serde_json::Value>),
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum UsageField {
    Used,
    Size,
    Cost,
}

/// A partial update. Context and cost are snapshots, token counts are per turn.
#[serde_with::skip_serializing_none]
#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields)]
pub struct Usage {
    pub metadata: Option<MetadataPatch>,
    pub cleared: Option<Vec<UsageField>>,
    #[ts(
        optional,
        type = "Usage & { models?: { model: string, usage: Usage }[] }"
    )]
    pub cumulative: Option<Box<SessionTotals>>,
    pub clear_cumulative: Option<bool>,
    pub used: Option<u64>,
    pub size: Option<u64>,
    pub cost: Option<Cost>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
    pub thought_tokens: Option<u64>,
    pub cached_read_tokens: Option<u64>,
    pub cached_write_tokens: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MessageRole {
    User,
    Agent,
    Thought,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct OutputPreview {
    pub owner: String,
    pub kind: LiveKind,
    pub id: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tool_id: Option<String>,
}

/// A message the server sends to a client over the WebSocket.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ServerMessage {
    /// The agent published an interactive HTML visual in the conversation.
    Visual {
        title: String,
        html: String,
    },
    /// The agent drafted a linked subthread for the user to review and start.
    Delegation {
        title: String,
        task: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        provider: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        worktree: Option<WorktreeProposal>,
    },
    /// First message on every connection.
    Hello {
        server_version: String,
        protocol_version: u32,
    },
    /// Persist the ID alongside the thread for subsequent connections.
    Session {
        session_id: String,
        resumed: bool,
        can_fork: bool,
        can_list: bool,
        can_title: bool,
    },
    Account {
        #[serde(skip)]
        #[ts(skip)]
        limit_owner: Option<String>,
        state: String,
        methods: Vec<ConfigChoice>,
        terminals: Vec<TerminalLogin>,
        can_logout: bool,
        quota: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        meters: Option<Vec<LimitMeter>>,
    },
    Cursor {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        metadata: Option<MetadataPatch>,
        cursor_id: String,
        anchor: String,
        before: bool,
        fork: bool,
        rewind: bool,
    },
    Rewound {
        cursor_id: String,
    },
    RewindComplete,
    #[ts(optional_fields)]
    Work {
        // Used only while aggregating this turn. Never add raw paths to viewer data.
        #[serde(skip)]
        #[ts(skip)]
        changed_paths: Vec<std::path::PathBuf>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        terminal_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        has_input: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        has_diff: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool_kind: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        metadata: Option<MetadataPatch>,
        owner: String,
        kind: String,
        id: String,
        title: String,
        text: String,
        status: String,
        attachments: Vec<PromptImage>,
        cancellable: bool,
    },
    PlanDeclined {
        owner: String,
        child: bool,
        id: String,
        text: String,
    },
    LiveOutput {
        hosted: bool,
        previews: Vec<OutputPreview>,
    },
    WorkState {
        state: String,
        background: Vec<String>,
    },
    Snapshot {
        content_changed: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        metadata: Option<MetadataPatch>,
        #[serde(default)]
        images: Vec<PromptImage>,
        message_id: String,
        role: String,
        text: String,
    },
    Chunk {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        images: Option<Vec<PromptImage>>,
        message_id: String,
        role: MessageRole,
        text: String,
    },
    ProviderList {
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        request_id: Option<String>,
        providers: String,
    },
    AccountState {
        #[serde(skip)]
        #[ts(skip)]
        limit_owner: Option<String>,
        state: String,
    },
    Quota {
        lines: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        meters: Option<Vec<LimitMeter>>,
    },
    Suggestions {
        attachments: Vec<Vec<PromptImage>>,
        prompts: Vec<String>,
        #[serde(default)]
        #[ts(type = "unknown[][]")]
        layouts: Vec<Vec<serde_json::Value>>,
    },
    Archived {
        session_id: String,
        archived: bool,
    },
    SessionDetails {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        foreground: Option<String>,
        #[serde(default)]
        background: Vec<String>,
        session_id: String,
        details: Vec<String>,
    },
    Deleted {
        session_id: String,
    },
    Sessions {
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        request_id: Option<String>,
        can_load: bool,
        can_resume: bool,
        can_delete: bool,
        can_archive: bool,
        can_inspect: bool,
        sessions: Vec<SessionSummary>,
        cursor: Option<String>,
    },
    SessionTitle {
        title: String,
    },
    UserText {
        text: String,
    },
    Thought {
        text: String,
    },
    Media {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        role: Option<String>,
        mime_type: String,
        data: String,
    },
    /// Unrecognized updates are inert data, never executable client commands.
    Extension {
        owner: String,
        name: String,
        #[ts(type = "Record<string, unknown>")]
        fields: serde_json::Map<String, serde_json::Value>,
    },
    #[ts(optional_fields)]
    Activity {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        plan_entries: Option<Vec<PlanEntry>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        compaction_status: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        owner: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachments: Option<Vec<PromptImage>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        metadata: Option<MetadataPatch>,
        id: String,
        title: String,
        text: String,
        append: bool,
    },
    Question {
        // Only a session-scoped form may be coordinated by a delegated task owner.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        session_form: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        owner: Option<String>,
        request_id: String,
        message: String,
        schema: Option<String>,
        url: Option<String>,
    },
    Withdraw {
        request_id: String,
    },
    SessionInfo {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        metadata: Option<MetadataPatch>,
        title: Option<String>,
        title_changed: bool,
        updated_at: Option<String>,
        time_changed: bool,
    },
    /// Message IDs are scoped to their child session and role. Chunks append,
    /// while snapshots replace all content or patch metadata alone.
    ChildMessage {
        session_id: String,
        message_id: String,
        role: MessageRole,
        append: bool,
        content_changed: bool,
        text: String,
        attachments: Vec<PromptImage>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        metadata: Option<MetadataPatch>,
    },
    ChildText {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        attachments: Option<Vec<PromptImage>>,
        session_id: String,
        text: String,
    },
    Subagent {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        background: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        options: Option<Vec<ConfigOption>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        commands: Option<Vec<SlashCommand>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        metadata: Option<MetadataPatch>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        parent_id: Option<String>,
        state: Option<String>,
        cancellable: Option<bool>,
        session_id: String,
        title: Option<String>,
        description: Option<String>,
    },
    /// The provider requires an explicit decision before proceeding.
    #[ts(optional_fields)]
    Permission {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        can_deny_with_note: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        presentation: Option<PermissionPresentation>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        owner: Option<String>,
        request_id: String,
        title: String,
        detail: String,
        // False when only output, content or locations describe the tool. Older hosts omit it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        has_input: Option<bool>,
        options: Vec<PermissionOption>,
    },
    /// Replace any previous progress for this tool call.
    #[ts(optional_fields)]
    Tool {
        // Used only while aggregating this turn. Never add raw paths to viewer data.
        #[serde(skip)]
        #[ts(skip)]
        changed_paths: Vec<std::path::PathBuf>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        kind: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachments: Option<Vec<PromptImage>>,
        id: String,
        title: String,
        status: String,
        detail: String,
    },
    /// Replace the entire current plan.
    Plan {
        entries: Vec<PlanEntry>,
    },
    /// Replace the available session settings.
    #[ts(optional_fields)]
    Config {
        options: Vec<ConfigOption>,
        // Unsolicited updates cannot release a prompt waiting on a settings RPC.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        confirmed_config: Option<String>,
        // Only a successful mode command can confirm the pending change.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        confirmed_mode: Option<String>,
    },
    /// A model change was rejected. Keep the last confirmed settings.
    ModelRejected,
    /// Replace the available provider commands.
    Commands {
        commands: Vec<SlashCommand>,
        // Only present when the session negotiated skill support.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        skills: Option<Vec<AdvertisedSkill>>,
    },
    /// Supplied only when the agent reports usage.
    Usage(Usage),
    /// An informational or recoverable problem that does not end the turn.
    Notice {
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        failed_session_change: Option<SessionChangeFailure>,
    },
    /// The next piece of the agent's reply. Append it to the current reply.
    AgentText {
        text: String,
    },
    /// A provider allowance stopped the prompt. Only v2 can confirm non-delivery.
    QuotaExceeded {
        reset_at: Option<u64>,
        rejected: bool,
    },
    /// The agent finished its turn. `stop_reason` is ACP's, such as `end_turn`.
    TurnEnded {
        stop_reason: String,
    },
    /// The server or the agent could not handle the client's last message.
    Error {
        message: String,
        #[serde(default)]
        kind: FailureKind,
        /// The agent's error code. Its own wording can hold private data.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        code: Option<i32>,
    },
}

impl ServerMessage {
    pub fn error(message: impl Into<String>) -> Self {
        Self::failure(FailureKind::Other, message)
    }
    pub fn failure(kind: FailureKind, message: impl Into<String>) -> Self {
        Self::Error {
            message: message.into(),
            kind,
            code: None,
        }
    }
}

/// What Tuki knows about a failure. The viewer uses it to offer the next step.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum FailureKind {
    /// The agent needs an account.
    SignIn,
    /// Tuki could not launch the agent with its current settings.
    Setup,
    /// The thread's Session setup needs attention.
    SessionSetup,
    /// The agent and Tuki share no protocol version.
    Incompatible,
    /// The agent answered a request with an error code.
    Rejected,
    /// The agent process or its connection ended.
    Stopped,
    /// The agent kept working after it was told to stop.
    Unresponsive,
    #[default]
    Other,
}

/// Private profile descriptor for local launchers. Never print or export it.
#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RunningServer {
    pub pid: u32,
    pub port: u16,
    pub remote_port: Option<u16>,
    // A supervising launcher may still be starting its own services.
    pub launcher_pid: Option<u32>,
    pub token: String,
    pub client_token: String,
    pub server_version: String,
    pub protocol_version: u32,
}

/// First line on the web child's stdout.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WebHostReady {
    pub port: u16,
    pub phone_unavailable: bool,
}

/// The local listener in web.json. A standalone launcher can itself be the host.
#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RunningWebHost {
    pub pid: u32,
    pub server_pid: u32,
    pub launcher_pid: Option<u32>,
    pub api_port: u16,
    // Older hosts omit the per-listener identity.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub instance_id: Option<String>,
    #[serde(flatten)]
    pub ready: WebHostReady,
}

impl RunningWebHost {
    pub fn belongs_to(&self, pid: u32, port: u16, launcher_pid: Option<u32>) -> bool {
        self.server_pid == pid
            && self.api_port == port
            && self.launcher_pid == launcher_pid
            && self.pid != pid
            && self.pid != 0
            && self.ready.port != 0
            && self.ready.port != port
            && self.instance_id.as_ref().is_none_or(|id| !id.is_empty())
    }

    pub fn matches_listener<'a>(
        &self,
        mut hosts: impl Iterator<Item = &'a [u8]>,
        mut instances: impl Iterator<Item = &'a [u8]>,
    ) -> bool {
        hosts.next() == Some(self.pid.to_string().as_bytes())
            && hosts.next().is_none()
            && instances.next() == self.instance_id.as_deref().map(str::as_bytes)
            && instances.next().is_none()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum StartupFailure {
    NewerProfile,
    DamagedDatabase,
    WrongDatabase,
    UnreadableConversation,
    PermissionDenied,
    Busy,
    DiskFull,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum PhoneFailure {
    InvalidOrigin,
    InvalidPort,
    PortBusy,
    Unavailable,
}

/// One JSON line the server prints on stdout so the process that launched it
/// (such as the desktop app) can find it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "event",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LaunchEvent {
    /// Desktop only. Report completed work, never a timer heartbeat.
    Restoring {
        completed: u32,
        total: u32,
    },
    StartupFailed {
        reason: StartupFailure,
    },
    PhoneUnavailable {
        reason: PhoneFailure,
    },
    /// No usable project was found. Pick a trusted directory before launching again.
    ChooseProject,
    /// The server is accepting connections on this loopback port.
    Listening {
        port: u16,
    },
    /// A profile owner started or an existing owner accepted an attachment.
    Standalone {
        port: u16,
        profile: std::path::PathBuf,
        attached: bool,
    },
}

/// What a browser tab shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum TabKind {
    /// A web page reached over HTTP(S).
    Web,
    /// A self-contained HTML document rendered offline.
    Html,
}

/// Where the environment's browser tabs run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum BrowserHost {
    /// Native views in the desktop app that launched this server.
    Desktop,
    /// A headless Chromium owned by the server. Every client sees a stream.
    Headless,
}

/// Find-in-page progress for a tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct FindMatches {
    pub current: u32,
    pub count: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum PageDialogKind {
    Alert,
    Confirm,
    Prompt,
    BeforeUnload,
}

/// A website request pending in one tab. A reply is valid only for this ID.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BrowserDialog {
    pub id: String,
    pub origin: String,
    pub kind: PageDialogKind,
    pub message: String,
    pub default_prompt: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BlockedTransfer {
    Download { id: String },
    Upload { id: String },
}

/// One browser tab as clients display it.
#[serde_with::skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BrowserTab {
    #[ts(optional)]
    pub pdf: Option<String>,
    #[ts(optional)]
    pub preview_warning: Option<String>,
    pub id: String,
    pub kind: TabKind,
    pub title: String,
    pub url: String,
    pub loading: bool,
    pub error: Option<String>,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub agent_owned: bool,
    #[ts(optional)]
    pub desktop_visible: Option<bool>,
    #[ts(optional)]
    pub blocked_transfer: Option<BlockedTransfer>,
    #[ts(optional)]
    pub dialog: Option<BrowserDialog>,
    pub matches: Option<FindMatches>,
}

/// Every tab in the environment, shared by all connected clients.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BrowserState {
    // Temporary setup status shared by viewers of this host.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub startup: Option<String>,
    pub host: BrowserHost,
    pub active_id: Option<String>,
    pub tabs: Vec<BrowserTab>,
}

/// A transient control on a streamed page, scoped to the requesting viewer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PagePicker {
    Select {
        options: Vec<PageOption>,
        selected: i32,
    },
    Date {
        value: String,
        min: String,
        max: String,
        step: String,
    },
    Color {
        value: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct PageOption {
    pub label: String,
    pub disabled: bool,
}

/// A pointer event for a streamed tab, in CSS pixels of the page viewport.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MouseAction {
    Down,
    Up,
    Move,
    Wheel,
}

/// A key event for a streamed tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum KeyAction {
    Down,
    Up,
}

/// A browser command from a client. Tab IDs come from [`BrowserState`].
#[serde_with::skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(optional_fields)]
pub enum BrowserCommand {
    NativeViewer {
        key: String,
    },
    ReadPdf {
        id: String,
        document: String,
    },
    AnswerChallenge {
        id: String,
        challenge: String,
        accept: bool,
        username: String,
        password: String,
    },
    /// Open a tab, optionally at an HTTP(S) address. Replies with the tab ID.
    Open {
        url: Option<String>,
    },
    /// Render self-contained HTML offline in a new tab. Replies with the tab ID.
    Render {
        html: String,
        title: Option<String>,
    },
    Navigate {
        id: String,
        url: String,
    },
    Back {
        id: String,
    },
    Forward {
        id: String,
    },
    Reload {
        id: String,
    },
    Stop {
        id: String,
    },
    Close {
        id: String,
    },
    /// Copy only the selection of the page the viewer is watching.
    Selection {
        id: String,
    },
    Choose {
        id: String,
        picker: String,
        value: String,
    },
    AnswerDialog {
        id: String,
        dialog_id: String,
        accept: bool,
        prompt_text: String,
    },
    /// Search the page. Omit `forward` to start over after the text changes.
    Find {
        id: String,
        text: String,
        forward: Option<bool>,
    },
    /// Preferred CSS width for fitting the current page, including its scrollbar.
    PageWidth {
        id: String,
    },
    /// Replies with the HTML of an offline preview tab.
    Source {
        id: String,
    },
    /// Replies with a base64 PNG of the visible page.
    Capture {
        id: String,
    },
    /// Hit-test a point in the visible screenshot, without dispatching input.
    InspectElement {
        id: String,
        #[serde(default)]
        prepare: bool,
        detail: Option<BrowserDetailRequest>,
        x: f64,
        y: f64,
    },
    /// Capture a PNG and its matching key for this viewer only.
    CaptureComparison {
        id: String,
    },
    /// Stream this tab's frames to the sender, or stop streaming with `None`.
    Watch {
        id: Option<String>,
    },
    /// Size a streamed tab's viewport to the viewer, in CSS pixels.
    Viewport {
        id: String,
        width: u32,
        height: u32,
        scale: f64,
        mobile: bool,
    },
    Mouse {
        id: String,
        action: MouseAction,
        x: f64,
        y: f64,
        // `none`, `left`, `middle` or `right`.
        button: String,
        // Pressed buttons as a DOM `MouseEvent.buttons` bit mask.
        buttons: u32,
        click_count: u32,
        // Alt 1, Ctrl 2, Meta 4, Shift 8.
        modifiers: u32,
        delta_x: f64,
        delta_y: f64,
    },
    Key {
        id: String,
        action: KeyAction,
        key: String,
        code: String,
        key_code: u32,
        modifiers: u32,
        text: Option<String>,
    },
    /// Insert text at the focus, as a paste or IME commit does.
    InsertText {
        id: String,
        text: String,
    },
}

/// A numbered browser request. Comparison captures return [`BrowserEvent::Comparison`] on success.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct BrowserRequest {
    pub id: u32,
    pub command: BrowserCommand,
}

/// A private comparison result. The key covers the tab, page and visual viewport.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BrowserShot {
    pub data: String,
    pub view: String,
}

/// A deliberate request for a single preview on an already identified target.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BrowserDetailRequest {
    pub revision: String,
    pub key: String,
    pub kind: BrowserDetailKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum BrowserDetailKind {
    Text,
    Selector,
}

/// Opaque page revision plus an optional visible hit. Only explicit requests can return a detail.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BrowserInspection {
    pub revision: String,
    pub element: Option<BrowserElement>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub surface: Option<BrowserSurface>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BrowserSurface {
    pub width: u32,
    pub height: u32,
    // Viewport rectangles to cover before displaying or cropping a review.
    pub masks: Vec<[u32; 4]>,
}

/// Only geometry, an opaque document-local identity and a generic element kind leave the page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BrowserElement {
    pub key: String,
    pub kind: String,
    pub width: u32,
    pub height: u32,
    pub left: u32,
    pub top: u32,
    pub right: u32,
    pub bottom: u32,
}

/// A text message from the server on the browser WebSocket.
///
/// Streamed frames arrive as binary messages instead: a big-endian `u16` header
/// length, a JSON [`FrameHeader`], then the JPEG bytes.
#[serde_with::skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(optional_fields)]
pub enum BrowserEvent {
    Popup {
        opener: String,
        tab: String,
    },
    Challenge {
        tab: String,
        challenge: String,
        origin: String,
        certificate: bool,
    },
    ChallengeClosed {
        challenge: String,
    },
    Picker {
        tab: String,
        picker: String,
        control: PagePicker,
    },
    Element {
        id: u32,
        inspection: BrowserInspection,
    },
    Comparison {
        id: u32,
        shot: BrowserShot,
    },
    State {
        state: BrowserState,
    },
    Reply {
        id: u32,
        value: Option<String>,
        error: Option<String>,
    },
}

/// Describes the JPEG that follows it in a binary frame message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct FrameHeader {
    pub id: String,
    /// Viewport size in CSS pixels, for mapping pointer positions.
    pub width: u32,
    pub height: u32,
}

#[cfg(test)]
mod bindings;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sparse_changes_omit_absent_fields_and_preserve_false() {
        let prefs = json!({"defaultBrowserAccess": false, "homeLayout": []});
        let patch: PreferencePatch = serde_json::from_value(prefs.clone()).unwrap();
        assert_eq!(json!(patch), prefs);

        let merge = json!({"type": "completeMerge", "allowMarkers": false});
        let operation: GitOperation = serde_json::from_value(merge.clone()).unwrap();
        assert_eq!(json!(operation), merge);
    }

    #[test]
    fn client_messages_use_a_type_tag() {
        let prompt: ClientMessage =
            serde_json::from_value(json!({ "type": "prompt", "text": "hi" }))
                .expect("prompt should parse");
        assert_eq!(prompt, ClientMessage::Prompt { text: "hi".into() });
    }

    #[test]
    fn server_message_fields_are_camel_case() {
        let ended = ServerMessage::TurnEnded {
            stop_reason: "end_turn".into(),
        };
        assert_eq!(
            serde_json::to_value(ended).expect("message should serialize"),
            json!({ "type": "turnEnded", "stopReason": "end_turn" })
        );
    }

    #[test]
    fn web_host_publishes_the_same_readiness_in_the_profile_and_on_stdout() {
        let descriptor = json!({
            "pid": 31, "serverPid": 32, "apiPort": 4567, "launcherPid": null,
            "port": 4568, "phoneUnavailable": true, "instanceId": "example",
        });
        let host: RunningWebHost = serde_json::from_value(descriptor.clone()).unwrap();
        assert_eq!(serde_json::to_value(&host).unwrap(), descriptor);
        assert_eq!(
            serde_json::to_value(host.ready).unwrap(),
            json!({"port":4568, "phoneUnavailable":true})
        );
        for invalid in [
            json!({"port":4568}),
            json!({"port":65536,"phoneUnavailable":false}),
        ] {
            assert!(serde_json::from_value::<WebHostReady>(invalid).is_err());
        }
    }

    #[test]
    fn launch_event_matches_what_the_desktop_app_parses() {
        assert_eq!(
            serde_json::to_value(LaunchEvent::ChooseProject).expect("event should serialize"),
            json!({ "event": "chooseProject" })
        );
        for (event, expected) in [
            (
                LaunchEvent::Restoring {
                    completed: 3,
                    total: 7,
                },
                json!({"event":"restoring","completed":3,"total":7}),
            ),
            (
                LaunchEvent::StartupFailed {
                    reason: StartupFailure::UnreadableConversation,
                },
                json!({"event":"startupFailed","reason":"unreadableConversation"}),
            ),
            (
                LaunchEvent::PhoneUnavailable {
                    reason: PhoneFailure::InvalidOrigin,
                },
                json!({"event":"phoneUnavailable","reason":"invalidOrigin"}),
            ),
        ] {
            assert_eq!(serde_json::to_value(event).unwrap(), expected);
        }
        let event = LaunchEvent::Listening { port: 4321 };
        assert_eq!(
            serde_json::to_value(event).expect("event should serialize"),
            json!({ "event": "listening", "port": 4321 })
        );
        let event = LaunchEvent::Standalone {
            port: 4321,
            profile: "example".into(),
            attached: true,
        };
        assert_eq!(
            serde_json::to_value(event).expect("event should serialize"),
            json!({ "event": "standalone", "port": 4321, "profile":"example", "attached":true })
        );
    }
}
