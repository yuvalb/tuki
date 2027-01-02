//! The socket sends the payload alone. The request ID identifies its command.
use super::*;

// Keep the Rust result and its TypeScript lookup in one declaration. Never
// deserialize these untagged alternatives by shape (several are identical).
macro_rules! replies {
    ($reply:ident, $map:ident { $($(#[$attr:meta])* $variant:ident: $ty:ty,)* }) => {
        #[derive(Serialize)]
        #[serde(untagged)]
        pub enum $reply { $($variant($ty),)* }

        #[derive(TS)]
        #[ts(rename_all = "camelCase")]
        #[allow(non_snake_case)]
        pub struct $map { $($(#[$attr])* pub $variant: $ty,)* }
    };
}

#[derive(Serialize, TS)]
pub struct GithubProject {
    pub repo: String,
    pub branch: String,
    pub head: String,
    pub links: Vec<GithubLink>,
}

#[derive(Serialize, TS)]
pub struct GithubPage {
    pub items: Vec<GithubItem>,
    pub more: bool,
}

#[derive(Default, Serialize, TS)]
pub struct GithubReceipt {
    pub number: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub state: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub merged: Option<Option<bool>>,
}

replies!(GithubReply, GithubReplies {
    DefaultBranch: String,
    Project: GithubProject,
    List: GithubPage,
    Read: Box<GithubDetail>,
    Conversation: GithubConversation,
    LookupPull: Option<GithubItem>,
    SearchPulls: Vec<GithubPullMatch>,
    ReviewLines: GithubReviewLines,
    History: GithubHistory,
    Trends: GithubTrends,
    Diff: String,
    Logs: String,
    Link: Vec<GithubLink>,
    Write: GithubReceipt,
});

replies!(CheckpointReply, CheckpointReplies {
    List: Vec<CodeCheckpoint>,
    Preview: CheckpointPreview,
    Turn: TurnFiles,
    Compare: TurnComparison,
    ReviewFiles: RestoreReview,
    Recovery: Option<String>,
    NextFiles: RestoreReview,
    ApplyFiles: (),
    Restore: (),
});

replies!(RepositoryReply, RepositoryReplies {
    Inspect: Box<RepositoryInfo>,
    ConflictPreview: Box<ConflictPreview>,
    History: Box<RepositoryHistory>,
    Clone: String,
    Initialize: (),
    Update: (),
});

#[derive(Serialize, Deserialize, TS)]
pub struct ProjectList {
    pub root: Option<String>,
    pub projects: Vec<String>,
}

#[derive(Serialize, TS)]
pub struct DiscardReview {
    pub version: String,
    pub tracked: bool,
    pub deleted: bool,
}

#[derive(Serialize, TS)]
pub struct Cleanup {
    pub removed: usize,
    pub retained: usize,
}

#[serde_with::skip_serializing_none]
#[derive(Serialize, Deserialize, TS, Debug, PartialEq)]
#[ts(optional_fields)]
pub struct PairedDevice {
    pub online: Option<bool>,
    pub id: String,
    pub name: String,
    #[ts(optional)]
    pub expires: Option<i64>,
    pub workspace: Option<bool>,
    pub terminal: Option<bool>,
}

#[derive(Default, Serialize, Deserialize, TS, Debug, PartialEq)]
pub struct PhoneSettings {
    pub origin: Option<String>,
    pub devices: Vec<PairedDevice>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pair: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub revoked: Option<bool>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RemoteReceipt {
    pub host: String,
    pub task_id: String,
    pub thread_id: String,
    pub status: String,
    pub result: Option<String>,
    pub truncated: bool,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStart {
    #[serde(flatten)]
    pub receipt: RemoteReceipt,
    pub branch: String,
    pub commit: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub link_not_saved: Option<bool>,
}

macro_rules! workspace_replies {
    ($($(#[$attr:meta])* $command:ident: $ty:ty,)* ; $($source:ident: $view:ty,)* ; $($key:ident: $projected:ty,)*) => {
        #[derive(Serialize)]
        #[serde(untagged)]
        pub enum WorkspaceReply {
            $($command($ty),)*
            Empty,
            ContextSync(Box<ContextSyncReply>),
            $($source(Value),)*
        }

        #[derive(TS)]
        #[ts(rename_all = "camelCase")]
        #[allow(non_snake_case)]
        pub struct WorkspaceReplies<Agent: TS + 'static, Account: TS + 'static, Record: TS + 'static> {
            $($(#[$attr])* pub $command: $ty,)*
            $(pub $source: $view,)*
            $(pub $key: $projected,)*
        }
    };
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum ContextSyncReply {
    Review(ContextUnifier),
    Preview(ContextPreview),
    Automatic,
}

// Projected JSON records and acknowledgements share their socket representation.
// The client supplies the existing types for records still owned by viewer adapters.
workspace_replies! {
    Projects: ProjectList,
    ReviewIdleAgents: IdleAgentReview,
    Board: Box<BoardView>,
    RemoteChoices: RemoteChoices,
    RunRemote: RemoteStart,
    RemoteResult: RemoteReceipt,
    Hosts: HostSettings,
    Phones: PhoneSettings,
    ClaimAlert: bool,
    WebPush: WebPushState,
    SearchMessages: Vec<MessageMatch>,
    SearchThreads: ThreadSearchPage,
    TaskGraph: TaskGraph,
    HostResources: HostResources,
    DraftTask: String,
    LoadProfile: Box<ThreadProfile>,
    OpenHomeDraft: String,
    NewScratch: String,
    ProjectResources: Vec<ProjectResource>,
    ProjectContext: ProjectContext,
    SaveProjectContext: ProjectContext,
    #[ts(as = "ProjectActions")]
    ProjectActions: Option<ProjectActions>,
    TrackRepository: Vec<TrackedRepository>,
    UntrackRepository: Vec<TrackedRepository>,
    #[ts(as = "CheckpointReplies")]
    CodeCheckpoints: CheckpointReply,
    DiffReviewers: std::collections::BTreeMap<String, Vec<String>>,
    ReviewDiff: Vec<ReviewFinding>,
    ReviewPublish: PublishReview,
    Publish: PublishResult,
    ReviewSuggestion: GitSuggestionReview,
    SuggestGit: GitSuggestion,
    #[ts(as = "GithubReplies")]
    Github: Box<GithubReply>,
    DraftIssue: String,
    GenerateWorkflowKey: String,
    CreateWorkflow: Box<Workflow>,
    EditWorkflow: Box<Workflow>,
    SetWorkflowEnabled: Box<Workflow>,
    RunWorkflow: Box<Workflow>,
    AnswerWorkflow: Box<Workflow>,
    CancelWorkflow: Box<Workflow>,
    CreateSchedule: Box<ScheduledTask>,
    UpdateSchedule: Box<ScheduledTask>,
    SetScheduleEnabled: Box<ScheduledTask>,
    RunSchedule: Box<ScheduledTask>,
    AcknowledgeSchedule: Box<ScheduledTask>,
    NewSideChat: String,
    ThreadImpact: ThreadImpact,
    Worktrees: WorktreeList,
    PrepareDraftWorktree: DraftCheckout,
    CreateWorktree: String,
    LaunchSuggestion: String,
    NewThread: String,
    Browser: String,
    SessionOptions: SessionPreview,
    Visual: String,
    CleanAgentFiles: Cleanup,
    UsageLimits: Vec<LimitSnapshot>,
    AgentAccounts: Vec<AgentAccountStatus>,
    AddAgentAccount: String,
    #[ts(as = "String")]
    File: Option<String>,
    Query: Box<WorkspacePage>,
    #[ts(as = "DiscardReview")]
    Git: Option<DiscardReview>,
    #[ts(as = "RepositoryReplies")]
    Repository: RepositoryReply,
    Terminal: Option<String>,
    Imported: bool,
    ;
    // These handlers project or redact existing JSON records.
    Contexts: ContextCatalog,
    ReadContext: ContextPreview,
    Agents: Vec<Agent>,
    Usage: Vec<Record>,
    Account: Account,
    Enable: Vec<Agent>,
    SaveAgent: Vec<Agent>,
    UninstallAgent: Vec<Agent>,
    ;
    DisconnectIdleAgents: (),
    RegisterPush: (),
    EditWork: (),
    SetTaskBlocker: (),
    LoadHistory: (),
    CreateProject: (),
    PromoteScratch: (),
    LinkFolder: (),
    DismissResource: (),
    ReviewContexts: ContextUnifier,
    PreviewImport: ContextPreview,
    SyncContexts: ContextUnifier,
    DisableContextSync: ContextUnifier,
    AnswerAgentMessage: (),
    AnswerGithub: (),
    SetWorkspaceTools: (),
    AnswerSecret: (),
    DeclineSecret: (),
    DeleteWorkflow: (),
    DeleteSchedule: (),
    MarkAllRead: (),
    Thread: (),
    Ping: (),
    VisibleThreads: (),
    WatchThread: (),
    OpenWorktree: (),
    RemoveWorktree: (),
    DiscardUnusedSideChat: (),
    ContinueThread: (),
    SetProjectSnooze: (),
    RemoveProject: (),
    AddRoot: (),
    PreloadModels: (),
    Release: (),
    ReleaseVisual: (),
    Preferences: (),
    ReviewAgentSetting: (),
    ResetPreferences: (),
    SetProjectDisplay: (),
    PinPhrase: (),
    EditPhrase: (),
    UnpinPhrase: (),
    ClearAccessDefault: (),
    SetThreadDefaults: (),
    SetProjectProvider: (),
    ClearProjectProvider: (),
    RenameAgentAccount: (),
    RemoveAgentAccount: (),
    CancelGit: (),
    SaveDocument: (),
    MarkImported: (),
    ImportPreferences: (),
    ImportThread: (),
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, to_value};

    #[test]
    fn command_replies_send_only_the_payload() {
        assert_eq!(
            to_value(WorkspaceReply::DraftTask("child".into())).unwrap(),
            json!("child")
        );
        assert_eq!(
            to_value(GithubReply::List(GithubPage {
                items: vec![],
                more: false
            }))
            .unwrap(),
            json!({"items":[],"more":false})
        );
        assert_eq!(
            to_value(GithubReply::Write(GithubReceipt::default())).unwrap(),
            json!({"number":null})
        );
        let created = GithubReceipt {
            number: Some(7),
            state: Some(Some("open".into())),
            merged: Some(None),
        };
        assert_eq!(
            to_value(GithubReply::Write(created)).unwrap(),
            json!({"number":7,"state":"open","merged":null})
        );
    }
}
