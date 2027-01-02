//! Named /client commands. Agent and browser sockets have separate schemas.
use super::ClientMessage;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

mod agents;
mod boards;
mod commands;
mod contexts;
mod github;
mod hosts;
mod organization;
mod phones;
mod preferences;
mod profile;
mod project;
mod replies;
mod repository;
mod schedules;
mod thread;
mod viewer;
mod workflows;
mod worktrees;

pub use agents::*;
pub use boards::*;
pub use commands::*;
pub use contexts::*;
pub use github::*;
pub use hosts::*;
pub use organization::*;
pub use phones::*;
pub use preferences::*;
pub use profile::*;
pub use project::*;
pub use replies::*;
pub use repository::*;
pub use schedules::*;
pub use thread::*;
pub use viewer::*;
pub use workflows::*;
pub use worktrees::*;

// Do not derive Debug on commands carrying credentials.
#[derive(Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum WorkspaceCommand {
    ReviewIdleAgents,
    DisconnectIdleAgents {
        revision: String,
    },
    Board {
        thread_id: String,
        action: BoardAction,
    },
    RemoteChoices {
        thread_id: String,
        host: String,
    },
    RunRemote {
        thread_id: String,
        run: RemoteRun,
    },
    RemoteResult {
        thread_id: String,
        host: String,
        task_id: String,
    },
    Phones {
        #[serde(flatten)]
        action: PhoneAction,
    },
    Hosts {
        #[serde(flatten)]
        action: HostAction,
    },
    ClaimAlert {
        id: String,
    },
    WebPush {
        #[serde(flatten)]
        action: WebPushAction,
    },
    RegisterPush {
        platform: PushPlatform,
        token: String,
    },
    SearchMessages {
        thread_id: String,
        root: String,
        query: String,
    },
    SearchThreads {
        thread_id: String,
        root: String,
        query: String,
        scope: SearchScope,
        #[ts(optional)]
        cursor: Option<String>,
    },
    TaskGraph {
        thread_id: String,
        root: String,
    },
    HostResources {
        thread_id: String,
        root: String,
    },
    DraftTask {
        thread_id: String,
        root: String,
        owner_id: String,
        task_id: String,
        revision: String,
    },
    EditWork {
        thread_id: String,
        root: String,
        owner_id: String,
        #[ts(optional)]
        expected_owner: Option<WorkOwner>,
        revision: String,
        edit: WorkEdit,
    },
    SetTaskBlocker {
        thread_id: String,
        root: String,
        task_id: String,
        blocker_id: String,
        blocked: bool,
        revision: String,
    },
    #[ts(optional_fields)]
    LoadProfile {
        thread_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        before_turn: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        turn: Option<String>,
        limit: u32,
    },
    LoadHistory {
        thread_id: String,
        before: u32,
        all: bool,
    },
    OpenHomeDraft {
        request_id: String,
        // Only an explicit null requests a No Project folder.
        #[serde(deserialize_with = "Option::deserialize")]
        root: Option<String>,
        draft: String,
    },
    NewScratch {
        provider: Option<String>,
        draft: String,
    },
    CreateProject {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        appearance: Option<ProjectAppearanceEdit>,
        name: String,
        git: bool,
    },
    PromoteScratch {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        appearance: Option<ProjectAppearanceEdit>,
        thread_id: String,
        name: String,
    },
    LinkFolder {
        thread_id: String,
        project_id: String,
        root: String,
    },
    ProjectResources {
        project_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        offset: Option<u32>,
    },
    DismissResource {
        project_id: String,
        revision: String,
    },
    ProjectContext {
        thread_id: String,
        project_id: String,
    },
    SaveProjectContext {
        thread_id: String,
        project_id: String,
        #[serde(flatten)]
        edit: ProjectEdit,
    },
    #[ts(optional_fields)]
    ProjectActions {
        tracked_id: Option<String>,
        thread_id: String,
        root: String,
        checkout: Option<WorktreeTarget>,
        operation: ProjectActionCommand,
    },
    TrackRepository {
        thread_id: String,
        root: String,
        path: String,
    },
    UntrackRepository {
        thread_id: String,
        root: String,
        id: String,
    },
    Contexts {
        thread_id: String,
        provider: String,
    },
    ReadContext {
        thread_id: String,
        provider: String,
        id: String,
    },
    ReviewContexts,
    PreviewImport {
        revision: String,
        id: String,
    },
    SyncContexts {
        revision: String,
        items: Vec<String>,
        agents: Vec<String>,
        automatic: bool,
    },
    DisableContextSync {
        revision: String,
    },
    CodeCheckpoints {
        thread_id: String,
        root: String,
        action: CheckpointAction,
    },
    DiffReviewers,
    ReviewDiff {
        thread_id: String,
        destination: String,
        project: String,
        reviewer: String,
        model: String,
        instructions: String,
        lines: Vec<ReviewSourceLine>,
    },
    ReviewSuggestion {
        thread_id: String,
        #[ts(optional)]
        tracked_id: Option<String>,
    },
    SuggestGit {
        thread_id: String,
        #[ts(optional)]
        tracked_id: Option<String>,
        revision: String,
        kind: GitSuggestionKind,
    },
    ReviewPublish {
        thread_id: String,
        #[ts(optional)]
        tracked_id: Option<String>,
        snapshot: String,
    },
    #[ts(optional_fields)]
    Publish {
        thread_id: String,
        tracked_id: Option<String>,
        plan: Box<PublishPlan>,
        job: Option<String>,
    },
    Github {
        #[ts(optional)]
        tracked_id: Option<String>,
        thread_id: String,
        repo: String,
        action: GithubAction,
    },
    DraftIssue {
        draft: GithubIssueDraft,
    },
    AnswerAgentMessage {
        thread_id: String,
        request_id: String,
        approve: bool,
    },
    AnswerGithub {
        thread_id: String,
        request_id: String,
        approve: bool,
    },
    SetWorkspaceTools {
        thread_id: String,
        revision: String,
        enabled: bool,
    },
    AnswerSecret {
        thread_id: String,
        request_id: String,
        value: String,
    },
    DeclineSecret {
        thread_id: String,
        request_id: String,
    },
    GenerateWorkflowKey {
        target: WorkflowTarget,
        rotate: bool,
    },
    CreateWorkflow {
        root: String,
        definition: WorkflowDefinition,
    },
    EditWorkflow {
        target: WorkflowTarget,
        definition: WorkflowDefinition,
    },
    SetWorkflowEnabled {
        target: WorkflowTarget,
        enabled: bool,
    },
    RunWorkflow {
        target: WorkflowTarget,
    },
    AnswerWorkflow {
        target: WorkflowTarget,
        run_id: String,
        step_id: String,
        approve: bool,
    },
    CancelWorkflow {
        target: WorkflowTarget,
        run_id: String,
    },
    DeleteWorkflow {
        target: WorkflowTarget,
        #[ts(optional)]
        discard_pending: Option<u32>,
    },
    CreateSchedule {
        spec: ScheduleSpec,
    },
    UpdateSchedule {
        id: String,
        revision: String,
        spec: ScheduleSpec,
    },
    SetScheduleEnabled {
        id: String,
        revision: String,
        enabled: bool,
    },
    RunSchedule {
        id: String,
        revision: String,
    },
    AcknowledgeSchedule {
        id: String,
        revision: String,
    },
    DeleteSchedule {
        id: String,
        revision: String,
    },
    Thread {
        thread_id: String,
        #[ts(optional)]
        handoff_position: Option<i64>,
        action: ThreadAction,
    },
    NewSideChat {
        parent_id: String,
        #[ts(optional)]
        handoff_position: Option<i64>,
        draft: String,
        command: Option<String>,
    },
    Ping,
    MarkAllRead {
        revisions: std::collections::BTreeMap<String, String>,
    },
    VisibleThreads {
        #[ts(optional)]
        focused: Option<bool>,
        main: Option<String>,
        side: Option<String>,
        #[ts(optional)]
        other_side: Option<String>,
    },
    WatchThread {
        thread_id: Option<String>,
        #[ts(optional)]
        other_thread_id: Option<String>,
    },
    #[ts(optional_fields)]
    ThreadImpact {
        thread_id: String,
        settle: Option<bool>,
        archive: Option<bool>,
    },
    Worktrees {
        #[ts(optional)]
        tracked_id: Option<String>,
        thread_id: String,
        root: String,
    },
    #[ts(optional_fields)]
    PrepareDraftWorktree {
        thread_id: String,
        root: String,
        draft_revision: u32,
        branch: Option<String>,
        review: Option<String>,
    },
    CreateWorktree {
        #[ts(optional)]
        tracked_id: Option<String>,
        thread_id: String,
        root: String,
        branch: String,
        base: WorktreeBase,
        mode: WorktreeMode,
    },
    OpenWorktree {
        #[ts(optional)]
        tracked_id: Option<String>,
        thread_id: String,
        root: String,
        target: WorktreeTarget,
    },
    RemoveWorktree {
        #[ts(optional)]
        tracked_id: Option<String>,
        thread_id: String,
        root: String,
        target: WorktreeTarget,
    },
    DiscardUnusedSideChat {
        thread_id: String,
    },
    ContinueThread {
        parent_id: String,
        provider: String,
        #[ts(optional)]
        handoff_position: Option<i64>,
    },
    LaunchSuggestion {
        thread_id: String,
        suggestion: SuggestionLaunch,
    },
    NewThread {
        root: String,
        // Null selects the latest project or host default at creation time.
        provider: Option<String>,
        draft: String,
        parent_id: Option<String>,
    },
    SetProjectSnooze {
        project_id: String,
        revision: String,
        change: ProjectSnoozeChange,
    },
    RemoveProject {
        project_id: String,
        revision: String,
    },
    AddRoot {
        root: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        provider: Option<String>,
    },
    Projects,
    Agents,
    Browser,
    Usage {
        start: i64,
    },
    PreloadModels {
        thread_id: String,
        provider: String,
    },
    SessionOptions {
        thread_id: String,
        target: SetupTarget,
        #[ts(optional)]
        handoff_position: Option<i64>,
        directories: Vec<String>,
    },
    Account {
        #[ts(type = "unknown")]
        input: Value,
        operation: ClientMessage,
    },
    Release {
        id: String,
    },
    Visual {
        html: String,
    },
    ReleaseVisual {
        url: String,
    },
    Preferences {
        changes: PreferencePatch,
    },
    ReviewAgentSetting {
        id: String,
        undo: bool,
    },
    ResetPreferences,
    #[ts(optional_fields)]
    SetProjectDisplay {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        appearance: Option<ProjectAppearanceEdit>,
        project_id: String,
        #[serde(
            default,
            deserialize_with = "project_override",
            skip_serializing_if = "Option::is_none"
        )]
        title: Option<Option<String>>,
        #[serde(
            default,
            deserialize_with = "project_override",
            skip_serializing_if = "Option::is_none"
        )]
        icon: Option<Option<String>>,
    },
    PinPhrase {
        content: PhraseContent,
    },
    EditPhrase {
        id: String,
        revision: String,
        content: PhraseContent,
    },
    UnpinPhrase {
        id: String,
        revision: String,
    },
    ClearAccessDefault {
        provider: String,
        revision: String,
    },
    SetThreadDefaults {
        root: Option<String>,
        expected: ThreadDefaults,
        defaults: ThreadDefaults,
    },
    SetProjectProvider {
        root: String,
        provider: String,
        #[ts(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        model: Option<String>,
    },
    ClearProjectProvider {
        root: String,
    },
    Enable {
        id: String,
        enabled: bool,
        revision: String,
    },
    SaveAgent {
        id: String,
        revision: Option<String>,
        #[ts(type = "unknown")]
        agent: Value,
    },
    UninstallAgent {
        id: String,
        revision: String,
    },
    CleanAgentFiles,
    AgentAccounts,
    AddAgentAccount {
        agent: String,
        name: String,
        // Null creates a folder in the Tuki profile.
        folder: Option<String>,
        // Explicit consent to try a provider with simulated isolation tests only.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        preview: Option<bool>,
    },
    RenameAgentAccount {
        id: String,
        // Null until the agent's first account gets a name.
        revision: Option<String>,
        name: String,
    },
    RemoveAgentAccount {
        id: String,
        revision: String,
        delete_folder: bool,
    },
    File {
        root: String,
        action: FileAction,
    },
    CancelGit {
        job: String,
    },
    SaveDocument {
        root: String,
        path: String,
        expected: String,
        text: String,
    },
    Query {
        #[ts(optional)]
        target: Option<RepositoryTarget>,
        root: String,
        query: WorkspaceQuery,
    },
    Git {
        #[ts(optional)]
        target: Option<RepositoryTarget>,
        root: String,
        action: GitAction,
    },
    Repository {
        #[ts(optional)]
        target: Option<RepositoryTarget>,
        root: String,
        action: RepositoryAction,
    },
    Terminal {
        command: TerminalCommand,
    },
    Imported {
        source: String,
    },
    MarkImported {
        source: String,
    },
    ImportPreferences {
        #[ts(type = "unknown")]
        value: Value,
    },
    ImportThread {
        #[ts(type = "unknown")]
        data: Value,
    },
}
