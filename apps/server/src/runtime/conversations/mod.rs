pub(in crate::runtime) mod delegation;
mod events;
mod failure;
pub(in crate::runtime) mod history;
pub(super) mod idle;
mod lifecycle;
mod live;
mod message_checkpoints;
pub(in crate::runtime) mod new_thread;
mod removal;
pub(in crate::runtime) mod search;
mod settlement;
pub(in crate::runtime) mod side_chat;
pub(in crate::runtime) mod undo;
use super::{
    Arc, Composer, Data, Duration, Hub, LabFeature, PathBuf, Result, Store, Value, Viewer,
    agent_tools, github, json, merge, mpsc, now, uuid,
};
use crate::storage::Operation::*;
use crate::{WsParams, dispatch, next_event, next_tool_event, prepare};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use tuki_protocol::{ClientMessage, Prompt, PromptImage, ServerMessage, ThreadStatus};

mod child_messages;
mod continuation;
mod metadata;
use metadata::apply_metadata;
mod handoff;
pub(super) mod next_model;
pub(super) mod predictions;
mod profile;
mod queue;
mod quota;
mod requests;
pub(super) use queue::move_file;
mod submission;
mod suggestions;
use crate::agent::submission::{Delivery, Pending, Receipt, Submission};
use submission::Input;
mod startup;
mod task;
#[cfg(test)]
pub(super) use task::RECEIPT_ROWS;
mod work;
pub(super) use task::State as TaskState;
mod edits;
mod transcript;
mod usage;

const REOPEN_FOLDERS: &str =
    "Reopen the folders in Session setup or remove them before connecting.";

#[derive(Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub(super) struct ThreadMetadata {
    #[serde(skip, default = "next_revision")]
    revision: u64,
    data: Metadata,
}

impl ThreadMetadata {
    pub(super) fn revision(&self) -> u64 {
        self.revision
    }
}

// A saved copy can be restored or edited independently. Give every mutable
// borrow a distinct revision, including edits to flattened provider fields.
fn next_revision() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

impl std::ops::Deref for ThreadMetadata {
    type Target = Metadata;

    fn deref(&self) -> &Metadata {
        &self.data
    }
}

impl std::ops::DerefMut for ThreadMetadata {
    fn deref_mut(&mut self) -> &mut Metadata {
        self.revision = next_revision();
        &mut self.data
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Metadata {
    pub id: String,
    pub workspace: String,
    pub provider: String,
    #[serde(default)]
    pub draft: String,
    // Shared across edits. A successful submit consumes this generation for every viewer.
    #[serde(default, rename = "draftGeneration")]
    pub draft_generation: u32,
    // Text and inline positions change independently of submission. Adding and
    // removing uploads is reconciled by ID, without replacing the text.
    #[serde(default, rename = "draftRevision")]
    pub draft_revision: u32,
    // This small placement list can move with edits without republishing file bytes.
    #[serde(default, rename = "draftFiles", skip_serializing_if = "Vec::is_empty")]
    pub draft_files: Vec<tuki_protocol::DraftFile>,
    #[serde(default, rename = "projectWork", skip_serializing_if = "Vec::is_empty")]
    pub(super) work: Vec<work::Item>,
    #[serde(default, rename = "localChecks", skip_serializing_if = "Vec::is_empty")]
    pub(super) local_checks: Vec<tuki_protocol::LocalCheck>,
    #[serde(flatten)]
    pub fields: Value,
}
#[derive(Serialize, Deserialize)]
pub(super) struct Entry {
    pub position: i64,
    #[serde(skip)]
    masked_remaining: usize,
    #[serde(skip)]
    child_masks: std::collections::HashMap<usize, usize>,
    #[serde(
        default,
        rename = "delegatedRun",
        skip_serializing_if = "Option::is_none"
    )]
    task: Option<task::Run>,
    #[serde(flatten)]
    pub fields: Value,
    #[serde(skip)]
    pub revision: u64,
}

impl Entry {
    fn is_delegation_notice(&self) -> bool {
        self.fields["type"] == "user"
            && (self.fields["wakeId"].is_string() || self.fields["delegationNotice"].is_string())
    }

    // Automatic delegation prompts belong to the agent session, not the user's messages.
    pub(in crate::runtime) fn visible_message(&self) -> Option<(&str, &str)> {
        let role @ ("user" | "agent") = self.fields["type"].as_str()? else {
            return None;
        };
        if self.is_delegation_notice() {
            return None;
        }
        Some((role, self.fields["text"].as_str()?))
    }
}

#[derive(Serialize, Deserialize)]
pub(super) struct PendingRequest {
    #[serde(skip, default = "uuid")]
    pub alert_id: String,
    #[serde(rename = "requestId")]
    pub request_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    #[serde(flatten)]
    pub fields: Value,
}
#[derive(Default, Serialize)]
pub(super) struct ConversationState {
    #[serde(skip)]
    pub activity: live::Activity,
    #[serde(skip)]
    pub(super) editing: Option<message_checkpoints::Edit>,
    #[serde(rename = "nextModel", skip_serializing_if = "Option::is_none")]
    pub next_model: Option<tuki_protocol::NextModel>,
    #[serde(skip)]
    applying: Option<(String, String)>,
    #[serde(skip)]
    pending_settings: usize,
    #[serde(skip)]
    initial_change: Option<String>,
    #[serde(skip)]
    defaults_ready: bool,
    // Only the first connection of a new, locally created main draft can use this consent.
    #[serde(skip)]
    pub(in crate::runtime) access_default: Option<String>,
    // A first-connection preference, never persisted or restored on resume.
    #[serde(skip)]
    pub(in crate::runtime) auto_access: Option<&'static str>,
    #[serde(rename = "defaultError", skip_serializing_if = "Option::is_none")]
    pub(super) default_error: Option<&'static str>,
    #[serde(rename = "pendingModel", skip_serializing_if = "Option::is_none")]
    pending_model: Option<String>,
    #[serde(skip)]
    pub(super) selected_model: bool,
    #[serde(rename = "modelError", skip_serializing_if = "Option::is_none")]
    pub(super) model_error: Option<&'static str>,
    #[serde(skip)]
    pub(super) dispatch_after_save: bool,
    // The current connection has reported its settings, even an empty list.
    #[serde(skip)]
    pub configured: bool,
    // This connection opened the session, so nothing earlier can be lost with it.
    #[serde(skip)]
    pub new_session: bool,
    #[serde(skip)]
    remembered_choice: bool,
    pub options: Vec<tuki_protocol::ConfigOption>,
    #[serde(skip)]
    pub skills: Option<Vec<tuki_protocol::AdvertisedSkill>>,
    #[serde(skip)]
    pub suggestions: std::collections::HashMap<String, Prompt>,
    #[serde(skip)]
    pub prediction: predictions::Prediction,
    // Nobody typed the message that started this turn.
    #[serde(skip)]
    pub automated_turn: bool,
    #[serde(rename = "approvalRevision", skip_serializing_if = "Option::is_none")]
    pub approval_revision: Option<String>,
    #[serde(rename = "pendingMode", skip_serializing_if = "Option::is_none")]
    pub pending_mode: Option<String>,
    #[serde(skip)]
    pub pending_providers: Option<String>,
    #[serde(skip)]
    pub pending_listing: Option<String>,
    #[serde(skip)]
    pub pending_session_changes: std::collections::HashSet<String>,
    #[serde(rename = "workspaceTools", skip_serializing_if = "Option::is_none")]
    pub workspace_tools: Option<tuki_protocol::WorkspaceTools>,
    #[serde(skip)]
    pub pending_workspace_tools: Option<tuki_protocol::WorkspaceTools>,
    #[serde(skip)]
    pub resume_without_history: bool,
    pub status: ThreadStatus,
    // A phone can reconnect after the start of the turn has left its window.
    #[serde(rename = "streamingFrom", skip_serializing_if = "Option::is_none")]
    streaming_from: Option<i64>,
    pub permissions: Vec<PendingRequest>,
    pub paused: bool,
    #[serde(flatten)]
    pub fields: Value,
}
impl ConversationState {
    fn finish_work(&mut self) {
        self.status = ThreadStatus::Ready;
        self.streaming_from = None;
    }

    fn new(outbox: &Outbox) -> Self {
        Self {
            paused: !outbox.queue.is_empty(),
            fields: json!({"commands":[],"browserAccess":false}),
            ..Self::default()
        }
    }
}
#[derive(Serialize, Deserialize)]
pub(super) struct Attachment {
    #[serde(default = "uuid")]
    pub id: String,
    #[serde(flatten)]
    pub image: PromptImage,
}
impl From<PromptImage> for Attachment {
    fn from(image: PromptImage) -> Self {
        Self { id: uuid(), image }
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct QueuedPrompt {
    #[serde(default, rename = "queuedAt", skip_serializing_if = "Option::is_none")]
    pub queued_at: Option<u64>,
    #[serde(default, rename = "nextModel", skip_serializing_if = "Option::is_none")]
    pub next_model: Option<tuki_protocol::NextModel>,
    #[serde(default = "uuid")]
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
    #[serde(flatten)]
    pub prompt: Prompt,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Outbox {
    // Host-only recovery for discarded uploads. Save with the draft in SQLite.
    #[serde(skip_serializing)]
    pub discarded_uploads: std::collections::BTreeSet<String>,
    #[serde(skip_serializing)]
    pub last_share: Option<tuki_protocol::AttachmentShare>,
    // Private receipts are persisted with the draft, never published to viewers.
    #[serde(skip_serializing)]
    plan_receipts: VecDeque<(String, String)>,
    #[serde(skip_serializing)]
    pub plan_revision: u32,
    #[serde(skip_serializing)]
    diff_receipts: VecDeque<(String, String)>,
    #[serde(skip_serializing)]
    pub diff_revision: u32,
    #[serde(skip_serializing)]
    pub pending: Option<Pending>,
    #[serde(skip_serializing)]
    pub steering_id: Option<String>,
    #[serde(skip_serializing)]
    suggestion: Option<DraftSuggestion>,
    pub queue: VecDeque<QueuedPrompt>,
    pub images: Vec<Attachment>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub stash: Vec<tuki_protocol::StashedPrompt>,
}
#[derive(Serialize, Deserialize)]
struct DraftSuggestion {
    #[serde(default = "uuid")]
    id: String,
    provider: String,
    handoff: Option<i64>,
    layout: Vec<Value>,
}
pub(super) struct Thread {
    pub checkpoints: crate::runtime::Checkpoints,
    turn_changes: Option<tuki_protocol::TurnSummary>,
    pub processes: crate::host::Processes,
    pub profile: profile::Recorder,
    // Agent uploads belong to this live grant, never to a viewer's draft or SQLite.
    pub uploads: Vec<Attachment>,
    pub secret: Option<agent_tools::secrets::Secret>,
    pub message_approval: Option<agent_tools::MessageApproval>,
    pub github_approval: Option<github::Approval>,
    pub turn: u64,
    steering: Option<crate::agent::steering::Offer>,
    // Only live viewers compare this marker. Never replay alerts from storage.
    pub quiet_completion: bool,
    pub completed_turn: Option<String>,
    pub organization_revision: String,
    pub publish_retry: Option<[u8; 32]>,
    pub wake_epoch: u64,
    // Only live delegation watchers can owe a notification.
    pending_results: std::collections::HashMap<String, std::sync::Weak<()>>,
    active_task: Option<String>,
    pub task_revision: Option<String>,
    has_receipts: bool,
    // The foreground turn ended, but its provider still owns background work.
    workflow_turn_end: Option<String>,
    pub(super) release_after_run: bool,
    pub(super) preparing_checkout: std::sync::Weak<()>,
    pub(super) warm_until: Option<tokio::time::Instant>,
    pub meta: ThreadMetadata,
    pub chat: ConversationState,
    pub entries: Vec<Entry>,
    pub live: Option<mpsc::Sender<Input>>,
    // Digest of the rules supplied to this connection, never the rules themselves.
    pub(super) project_instructions: Option<[u8; 32]>,
    retrying: bool,
    resuming: bool,
    pub(super) requested_model: Option<String>,
    pub(super) pending_folder: Option<tuki_protocol::ProjectFolder>,
    pub(super) board_binding: std::sync::Weak<()>,
    // Only the creating connection can discard a fresh, unshared side chat.
    pub(super) unused_side_chat_owner: std::sync::Weak<()>,
    pub(super) composer: Option<Composer>,
    idle_since: Option<tokio::time::Instant>,
    idle_resume: Option<idle::Resume>,
    prompt_receipts: bool,
    pub generation: u64,
    pub(super) previous_account_generation: Option<u64>,
    pub outbox: Outbox,
    pub outbox_revision: u64,
    saved_outbox: Option<u64>,
    pub instance: u64,
    archive_revision: String,
    pub transcript_revision: u64,
    pub changed_from: usize,
    dirty: Vec<usize>,
    replay: Vec<Value>,
    replay_size: usize,
    repeats: std::collections::HashMap<i64, transcript::Repeat>,
}
fn array(v: &mut Value) -> &mut Vec<Value> {
    if !v.is_array() {
        *v = json!([])
    }
    v.as_array_mut().expect("array initialized")
}
fn anchor(e: &Value, session: &Value) -> Value {
    match e["type"].as_str() {
        Some("tool") => json!(format!("tool:{}", e["id"].as_str().unwrap_or_default())),
        Some("work") if e["kind"] == "tool" && e["owner"] == *session => {
            json!(format!("tool:{}", e["id"].as_str().unwrap_or_default()))
        }
        Some("activity") if e["owner"].is_null() => e["id"].clone(),
        Some(role @ ("user" | "agent" | "thought")) => e["messageId"]
            .as_str()
            .map(|id| json!(format!("{role}:{id}")))
            .unwrap_or_default(),
        _ => Value::Null,
    }
}
fn session_plan(e: &Value) -> bool {
    e["type"] == "plan"
        || (e["type"] == "activity"
            && e["owner"].is_null()
            && e["id"].as_str().is_some_and(|id| id.starts_with("plan:")))
}
impl Thread {
    pub(super) fn checkpoint(&self, id: &str) -> Option<(&Value, i64)> {
        let point = self.chat.fields["cursors"]
            .as_array()?
            .iter()
            .find(|c| c["cursorId"] == id)?;
        let entry = self.entries[self.session_start()..]
            .iter()
            .find(|e| anchor(&e.fields, &self.meta.fields["sessionId"]) == point["anchor"])?;
        Some((point, entry.position))
    }
    pub fn new(meta: Value, entries: Vec<Value>, outbox: Value) -> Result<Self> {
        let mut thread = Self::from_snapshot(meta, entries, outbox)?;
        thread.cancel_open_tools(true);
        Ok(thread)
    }

    // A backup can capture a running tool. Only mark it cancelled when the
    // conversation opens, after checking the original archive's canonical bytes.
    pub(super) fn from_snapshot(meta: Value, entries: Vec<Value>, outbox: Value) -> Result<Self> {
        let outbox: Outbox = serde_json::from_value::<Option<Outbox>>(outbox)?.unwrap_or_default();
        let mut thread = Self {
            profile: Default::default(),
            checkpoints: Default::default(),
            turn_changes: None,
            processes: Default::default(),
            uploads: Vec::new(),
            secret: None,
            message_approval: None,
            github_approval: None,
            turn: 0,
            steering: None,
            quiet_completion: false,
            completed_turn: None,
            organization_revision: uuid(),
            publish_retry: None,
            wake_epoch: 0,
            pending_results: Default::default(),
            active_task: None,
            task_revision: None,
            has_receipts: false,
            workflow_turn_end: None,
            retrying: false,
            resuming: false,
            requested_model: None,
            pending_folder: None,
            board_binding: std::sync::Weak::new(),
            unused_side_chat_owner: std::sync::Weak::new(),
            composer: None,
            idle_since: None,
            idle_resume: None,
            prompt_receipts: false,
            release_after_run: false,
            preparing_checkout: std::sync::Weak::new(),
            warm_until: None,
            meta: serde_json::from_value(meta)?,
            chat: ConversationState::new(&outbox),
            entries: entries
                .into_iter()
                .map(serde_json::from_value)
                .collect::<std::result::Result<_, _>>()?,
            outbox,
            outbox_revision: 0,
            saved_outbox: None,
            instance: next_revision(),
            archive_revision: uuid(),
            transcript_revision: 0,
            changed_from: 0,
            live: None,
            project_instructions: None,
            generation: 0,
            previous_account_generation: None,
            dirty: vec![],
            replay: vec![],
            replay_size: 0,
            repeats: Default::default(),
        };
        thread.expire_tasks();
        thread.recover_work();
        thread.has_receipts = thread.entries.iter().any(|e| e.task.is_some());
        if thread.has_receipts || !thread.meta.work.is_empty() {
            thread.task_revision = Some(uuid());
        }
        thread.recover_delivery();
        Ok(thread)
    }
    pub(super) fn has_unsaved_entries(&self) -> bool {
        !self.dirty.is_empty()
    }
    pub fn busy(&self) -> bool {
        self.applying_model()
            || !self.chat.pending_session_changes.is_empty()
            || (!matches!(self.chat.status, ThreadStatus::Idle | ThreadStatus::Ready)
                && !self.can_abandon())
    }
    pub fn id(&self) -> String {
        self.meta.id.clone()
    }
    pub fn outbox_mut(&mut self) -> &mut Outbox {
        self.outbox_revision += 1;
        &mut self.outbox
    }
    pub(super) fn saved_queue(&self) -> Value {
        let mut value = json!({
            "id": self.meta.id,
            "plan_receipts": self.outbox.plan_receipts,
            "last_share": self.outbox.last_share,
            "plan_revision": self.outbox.plan_revision,
            "diff_receipts": self.outbox.diff_receipts,
            "diff_revision": self.outbox.diff_revision,
            "queue": self.outbox.queue,
            "images": self.outbox.images,
            "discarded_uploads": self.outbox.discarded_uploads,
            "pending": self.outbox.pending,
            "suggestion": self.outbox.suggestion,
            "stash": self.outbox.stash,
        });
        if let Some(id) = &self.outbox.steering_id {
            value["steering_id"] = json!(id);
        }
        value
    }
    pub(in crate::runtime) fn rename(&mut self, title: String) -> Result<()> {
        if self.meta.fields["canTitle"] == true && self.chat.status == ThreadStatus::Ready {
            self.send(ClientMessage::SetTitle {
                title: title.clone(),
            })?;
        }
        self.update_title(&title);
        self.meta.fields["customTitle"] = json!(true);
        Ok(())
    }

    fn update_title(&mut self, title: &str) {
        if self.meta.fields["title"] != title {
            self.meta.fields["title"] = json!(title);
            self.organization_revision = uuid();
        }
    }

    pub(in crate::runtime) async fn change_provider(
        &mut self,
        hub: &Arc<Hub>,
        provider: String,
    ) -> Result<()> {
        if self.has_history()
            || !self.queue_undelivered()
            || self.meta.fields["pendingSession"].is_object()
            || self.busy()
            || (self.meta.fields["sessionId"].is_string() && !self.can_abandon())
        {
            return Err("Start a new thread to change agent.".into());
        }
        let mut next = self.meta.clone();
        if next.provider != provider {
            // An advertised option ID belongs to the adapter that issued it.
            if next.fields["setup"]["initial"].is_string() {
                next.fields["setup"]["initial"] = Value::Null;
            }
            next.fields["setupRevision"] = json!(uuid());
            next.fields["agentFailure"] = Value::Null;
            next.fields["lastModel"] = Value::Null;
            next.fields["lastModelId"] = Value::Null;
            next.fields["initialModel"] = Value::Null;
            next.fields["initialEffort"] = Value::Null;
            next.fields["initialMode"] = Value::Null;
            next.fields["lastMode"] = Value::Null;
        }
        next.provider = provider;
        next.fields["pendingSession"] = Value::Null;
        let queue = self.outbox.queue.clone();
        if next.provider != self.meta.provider {
            self.detach_queue();
        }
        if let Err(error) = self.commit_settings(&hub.store, next).await {
            self.outbox_mut().queue = queue;
            return Err(error);
        }
        self.prepare_new(hub)
    }

    pub(in crate::runtime) fn stop(&mut self) -> Result<()> {
        if !self.chat.pending_session_changes.is_empty()
            && self.chat.status != ThreadStatus::Working
        {
            return Err("A session change is in progress.".into());
        }
        self.wake_epoch += 1;
        self.clear_message_request();
        self.secret = None;
        if self.workflow_turn_end.is_some() {
            self.finish_task(Err("cancelled"));
            self.disconnect();
            return Ok(());
        }
        if self.chat.status == ThreadStatus::Starting {
            self.finish_task(Err("cancelled"));
        }
        self.chat.paused = !self.outbox.queue.is_empty();
        if self.chat.status == ThreadStatus::Working {
            self.send(ClientMessage::Cancel)?;
            self.profile.stop();
            self.meta.fields["running"] = json!(false);
            self.chat.status = ThreadStatus::Stopping;
            self.chat.permissions.retain(|p| p.owner.is_some());
        } else if self.can_abandon() {
            self.disconnect();
        } else {
            self.disconnect();
            self.notice("Session disconnected.");
        }
        Ok(())
    }

    pub(in crate::runtime) fn select_model(&mut self, hub: &Arc<Hub>, model: String) -> Result<()> {
        if self.chat.status == ThreadStatus::Ready {
            return self.set_option("model".into(), model);
        }
        if !matches!(
            self.chat.status,
            ThreadStatus::Idle | ThreadStatus::Starting
        ) || !self.queue_undelivered()
            || self.requested_model.is_some()
            || self.resuming
            || self.retrying
        {
            return Err("Wait for the provider to finish starting.".into());
        }
        if self.meta.fields["newWorktree"] == true {
            self.meta.fields["initialModel"] = json!(model);
            return Ok(());
        }
        self.connect(hub)?;
        if self.meta.fields["newWorktree"].is_boolean() {
            self.meta.fields["initialModel"] = json!(model);
        }
        self.chat.selected_model = true;
        self.requested_model = Some(model);
        Ok(())
    }

    pub(in crate::runtime) fn set_option(
        &mut self,
        config_id: String,
        value: String,
    ) -> Result<()> {
        let selecting = config_id == "model";
        self.apply_option(config_id.clone(), value.clone())?;
        if self.has_initial_options()
            || self.meta.fields["initialModel"].is_string()
            || self.meta.fields["newWorktree"].is_boolean()
        {
            if selecting {
                self.meta.fields["initialModel"] = json!(value);
            } else if config_id == "mode" {
                self.chat.access_default = None;
                self.chat.auto_access = None;
                self.meta.fields["initialMode"] = json!(value);
            } else if next_model::effort(&config_id) {
                self.meta.fields["initialEffort"] = json!(value);
            }
            self.chat.defaults_ready = false;
            self.chat.initial_change = None;
        }
        self.chat.selected_model |= selecting;
        Ok(())
    }

    fn apply_option(&mut self, config_id: String, value: String) -> Result<()> {
        if self.applying_model() {
            return Err("Wait for the queued model change to finish.".into());
        }
        if self.chat.pending_model.is_some() {
            return Err("Wait for the agent to confirm the model.".into());
        }
        if config_id == "model"
            && (self.chat.status != ThreadStatus::Ready
                || !self
                    .chat
                    .options
                    .iter()
                    .any(|o| o.id == "model" && o.choices.iter().any(|choice| choice.id == value)))
        {
            return Err("Choose an available model on an idle thread.".into());
        }
        let mode = (config_id == "mode").then(|| value.clone());
        if mode.is_some() {
            if self.chat.pending_mode.is_some() {
                return Err("An approval mode change is pending.".into());
            }
            if self.chat.status != ThreadStatus::Ready
                || !self
                    .chat
                    .options
                    .iter()
                    .any(|o| o.id == "mode" && o.choices.iter().any(|choice| choice.id == value))
            {
                return Err("Choose an available approval mode on an idle thread.".into());
            }
        }
        let model = (config_id == "model").then(|| value.clone());
        self.send(ClientMessage::SetConfig { config_id, value })?;
        if let Some(model) = model {
            self.invalidate_quota_choice();
            self.chat.pending_model = Some(model);
            self.chat.model_error = None;
        }
        self.chat.pending_settings += 1;
        if mode.is_some() {
            self.wake_epoch += 1;
            // Block delegation from the moment we enqueue the command,
            // until this generation confirms the requested mode.
            self.chat.pending_mode = mode;
        }
        // Selected settings live on the adapter and would be lost on expiry.
        self.warm_until = None;
        Ok(())
    }

    pub(super) async fn set_setup(
        &mut self,
        store: &Store,
        setup: Option<tuki_protocol::SessionSetup>,
    ) -> Result<()> {
        if setup.is_some() && self.meta.fields["newWorktree"] == true {
            return Err("Choose the current checkout before customizing session setup.".into());
        }
        if self.live.is_some() && !self.can_abandon() {
            return Err("Disconnect the agent before changing session setup.".into());
        }
        let mut next = self.meta.clone();
        next.fields["setup"] = json!(setup);
        next.fields["setupRevision"] = json!(uuid());
        if next.fields["agentFailure"]["kind"] == json!(tuki_protocol::FailureKind::SessionSetup) {
            next.fields["agentFailure"] = Value::Null;
        }
        self.commit_settings(store, next).await
    }

    async fn commit_settings(&mut self, store: &Store, next: ThreadMetadata) -> Result<()> {
        // A rejected write must preserve the old agent and the exact grants and
        // revision the viewer reviewed, even across a later unrelated save.
        // Choosing an agent alone must not publish a viewer's blank composer.
        // Saving actual setup is an explicit edit, including in No Project.
        if self.composer.is_none() || !next.fields["setup"].is_null() {
            self.save_snapshot(store, json!(next), None, None, None, None)
                .await?;
        }
        if self.meta.provider != next.provider || !next.fields["setup"].is_null() {
            self.chat.auto_access = None;
            self.chat.access_default = None;
        }
        self.meta = next;
        if self.live.is_some() {
            self.disconnect();
        }
        Ok(())
    }

    pub fn disconnect(&mut self) {
        self.settle_repeats();
        self.retain_interrupted_output();
        self.cancel_open_tools(true);
        self.processes = Default::default();
        self.reconcile_work(true);
        self.profile.finish(true);
        self.message_approval = None;
        self.github_approval = None;
        self.requested_model = None;
        self.uploads.clear();
        self.secret = None;
        self.interrupt_task("Agent disconnected.");
        self.release_after_run = false;
        if self.meta.fields["scheduleStatus"] == "running" {
            self.meta.fields["scheduleStatus"] = json!("interrupted");
        }
        self.warm_until = None;
        if self.preparing() {
            Self::clear_prepared(&mut self.meta.fields);
        }
        self.live = None;
        self.steering = None;
        self.resuming = false;
        self.project_instructions = None;
        self.idle_since = None;
        self.prompt_receipts = false;
        self.retrying = false;
        self.generation += 1;
        self.chat = ConversationState::new(&self.outbox);
        self.recover_delivery();
        self.meta.fields["running"] = json!(false);
        self.replay.clear();
        self.replay_size = 0;
    }
    fn pending_user(&self) -> Option<&Entry> {
        let pending = self.outbox.pending.as_ref()?;
        self.entries
            .iter()
            .rev()
            .find(|entry| entry.position == pending.position && entry.fields["type"] == "user")
    }
    fn recover_delivery(&mut self) {
        if self.outbox.pending.is_none() {
            return;
        }
        // An expired delegated run belongs to its originating agent. Never
        // convert its lost acknowledgement into a viewer's retry authority.
        let user_prompt = self
            .pending_user()
            .is_some_and(|e| e.fields["taskId"].is_null());
        if user_prompt {
            self.chat.fields["uncertainPrompt"] = json!(uuid());
        } else {
            self.outbox.pending = None;
            self.saved_outbox = None;
        }
    }
    fn begin_work(&mut self) {
        self.chat.streaming_from = Some(self.next_position());
        self.chat.status = ThreadStatus::Working;
    }

    fn next_position(&self) -> i64 {
        self.entries.last().map_or(0, |e| e.position + 1)
    }
    fn next_entry(&self, mut e: Value) -> Entry {
        e["threadId"] = json!(self.meta.id);
        let position = self.next_position();
        e["time"] = json!(now());
        Entry {
            position,
            masked_remaining: 0,
            child_masks: Default::default(),
            task: None,
            fields: e,
            // Recovery can replace a loaded prompt before the next ordinary save.
            revision: self.transcript_revision,
        }
    }
    pub fn add(&mut self, e: Value) {
        let manual = e["type"] == "user" && e["automated"] != true && e["wakeId"].is_null();
        if matches!(e["type"].as_str(), Some("user" | "agent"))
            && (manual || self.meta.fields["organization"]["type"] != "snoozed")
        {
            self.clear_organization();
            self.organization_revision = uuid();
        }
        self.dirty.push(self.entries.len());
        self.entries.push(self.next_entry(e));
    }
    fn clear_interruption(&mut self) {
        if let Some(fields) = self.meta.fields.as_object_mut() {
            fields.remove("resumeId");
            fields.remove("resumeSession");
            fields.remove("quotaPause");
            fields.remove("turnFailed");
        }
    }
    pub(super) fn mark_interrupted(&mut self) -> bool {
        self.meta.fields["running"] = json!(false);
        let eligible = self.meta.fields["sessionId"].is_string()
            && self.meta.fields["archived"] != true
            && self.meta.fields["scheduleStatus"].is_null()
            && self.meta.fields["workflowRunId"].is_null()
            && self.meta.fields["pendingSession"].is_null()
            && self.outbox.pending.is_none()
            && self.outbox.steering_id.is_none()
            && self
                .entries
                .iter()
                .rev()
                .find(|e| e.fields["type"] == "user")
                .is_some_and(|e| e.fields["taskId"].is_null());
        if eligible {
            let id = uuid();
            self.meta.fields["resumeId"] = json!(id);
            self.meta.fields["resumeSession"] = self.meta.fields["sessionId"].clone();
            self.add(json!({"type":"notice","resumeId":id,"text":"The server stopped during this turn."}));
        } else {
            self.notice(
                "The server stopped during this turn. Check the workspace before retrying.",
            );
        }
        eligible
    }
    pub(super) async fn resume_interrupted(&mut self, hub: &Arc<Hub>, id: &str) -> Result<()> {
        if self.meta.fields["resumeId"] != id {
            return Err("This turn is no longer available to resume.".into());
        }
        self.resume_saved(hub).await
    }

    async fn resume_saved(&mut self, hub: &Arc<Hub>) -> Result<()> {
        if self.busy()
            || self.direct_model_pending()
            || self.resuming
            || self.meta.fields["archived"] == true
            || self.outbox.pending.is_some()
            || self.outbox.steering_id.is_some()
            || self.meta.fields["pendingSession"].is_object()
            || !self.meta.fields["sessionId"].is_string()
            || self.meta.fields["sessionId"] != self.meta.fields["resumeSession"]
        {
            return Err("This turn is no longer available to resume.".into());
        }
        if self.live.is_some() {
            return self.continue_turn(&hub.store).await;
        }
        self.connect(hub)?;
        self.resuming = true;
        Ok(())
    }

    pub fn notice(&mut self, text: &str) {
        self.add(json!({"type":"notice","text":text}))
    }
    pub(super) fn require_owner(&self, connection: &Arc<()>) -> Result<()> {
        if self
            .composer
            .as_ref()
            .is_some_and(|owner| !owner.owned_by(&Arc::downgrade(connection)))
        {
            return Err("This draft belongs to another viewer.".into());
        }
        Ok(())
    }

    pub(super) async fn retain_composer(
        &mut self,
        store: &Store,
        connection: &Arc<()>,
    ) -> Result<()> {
        self.require_owner(connection)?;
        if self.composer.is_some() {
            self.save_with_link(store, None, None).await?;
        }
        Ok(())
    }
    pub(super) async fn drain_after_rewind(&mut self, store: &Store) -> Result<()> {
        // Truncate already saved the checkpoint. A paused or empty queue
        // needs no further write, and only a new dispatch changes the outbox.
        let Some(queued) = self
            .outbox
            .queue
            .front()
            .filter(|_| !self.chat.paused)
            .cloned()
        else {
            return Ok(());
        };
        let previous = self.meta.clone();
        let previous_len = self.entries.len();
        if self.drain().is_err() {
            self.disconnect();
            self.notice("Rewind succeeded. Resume the queue to send your follow-up.");
            return self.save(store).await;
        }
        // The checkpoint write already saved this queue. Model dispatch
        // handles its own rollback and must not restore the front twice.
        if std::mem::take(&mut self.chat.dispatch_after_save) {
            self.dispatch_saved_queue(store).await;
            return Ok(());
        }
        if self.chat.status == ThreadStatus::Working
            && let Err(error) = self.save(store).await
        {
            // The adapter loop awaits this handler, so the queued command
            // cannot have reached the agent yet. Returning the error stops
            // that loop before it can read the abandoned command.
            self.meta = previous;
            self.entries.truncate(previous_len);
            self.profile.reject();
            self.dirty.retain(|&i| i < previous_len);
            self.outbox_mut().queue.push_front(queued);
            self.disconnect();
            self.notice("Rewind succeeded, but the follow-up could not be saved. Resume the queue to try again.");
            self.save(store).await?;
            return Err(error);
        }
        Ok(())
    }
    pub(in crate::runtime) async fn save_review(
        &mut self,
        store: &Store,
        text: String,
    ) -> Result<()> {
        let index = self.entries.len();
        self.add(json!({"type":"notice", "text":text}));
        if let Err(error) = self.save_with_link(store, None, None).await {
            self.entries.truncate(index);
            self.dirty.retain(|i| *i < index);
            return Err(error);
        }
        Ok(())
    }

    pub async fn save(&mut self, store: &Store) -> Result<()> {
        if self.composer.is_some()
            && self.meta.draft.is_empty()
            && self.outbox.queue.is_empty()
            && self.outbox.images.is_empty()
            && self.outbox.stash.is_empty()
            && self.meta.fields["customTitle"] != true
            && self.meta.fields["pinned"] != true
            && self.meta.fields["githubLinks"]
                .as_array()
                .is_none_or(Vec::is_empty)
            && !self.entries.iter().any(|e| e.fields["type"] == "user")
        {
            return Ok(());
        }
        let dispatch = std::mem::take(&mut self.chat.dispatch_after_save);
        self.save_with_link(store, None, None).await?;
        if dispatch {
            self.dispatch_saved_queue(store).await;
        }
        Ok(())
    }
    async fn save_with_link(
        &mut self,
        store: &Store,
        link: Option<&Entry>,
        checkout_project: Option<&str>,
    ) -> Result<()> {
        self.save_snapshot(store, json!(self.meta), link, checkout_project, None, None)
            .await
    }
    pub(super) async fn save_fork(&mut self, store: &Store, fork: &Thread) -> Result<()> {
        // An empty parent and its folder are still private. Publish them only
        // if SQLite can also insert the child that refers to them.
        let child = (
            json!(fork.meta),
            (fork.outbox_revision != 0).then(|| fork.saved_queue()),
        );
        self.save_snapshot(store, json!(self.meta), None, None, Some(child), None)
            .await
    }
    async fn save_snapshot(
        &mut self,
        store: &Store,
        mut thread: Value,
        link: Option<&Entry>,
        checkout_project: Option<&str>,
        fork: Option<(Value, Option<Value>)>,
        pull_wake: Option<crate::storage::PullWake>,
    ) -> Result<()> {
        if self.preparing() {
            Self::clear_prepared(&mut thread);
        }
        let outbox = (self.saved_outbox != Some(self.outbox_revision)).then(|| self.saved_queue());
        self.dirty.sort_unstable();
        self.dirty.dedup();
        let entries = self
            .dirty
            .iter()
            .filter_map(|&i| self.entries.get(i))
            .chain(link)
            .map(|e| json!(e))
            .collect();
        let profile = self.profile.writes();
        let op = if let Some(project_id) = checkout_project {
            BindWorktree {
                profile,
                project_id: project_id.to_owned(),
                preferences: None,
                thread,
                created: true,
                outbox,
                entries,
            }
        } else {
            SaveConversation {
                pull_wake,
                profile,
                folder: self.pending_folder.clone(),
                fork,
                thread,
                outbox,
                entries,
            }
        };
        let saved = store.run(op).await?;
        let warn = self.profile.committed(saved != false);
        self.pending_folder = None;
        self.composer = None;
        self.saved_outbox = Some(self.outbox_revision);
        self.publish_dirty_entries();
        self.dirty.clear();
        if warn {
            self.notice("Could not save activity timing. Tuki will retry on the next save.");
        }
        Ok(())
    }
    pub(super) fn report_failed_save(&mut self) {
        self.notice("Tuki could not save this turn and stopped the agent. Keep Tuki open, check disk space and folder permissions, then edit the draft to save again. Check what ran before retrying.");
        self.publish_dirty_entries();
    }
    // Deletion can shift surviving rows before the next ordinary save.
    fn rows_removed(&mut self) {
        self.transcript_revision += 1;
        self.changed_from = 0;
    }

    fn publish_dirty_entries(&mut self) {
        if let Some(&first) = self.dirty.iter().min() {
            self.transcript_revision += 1;
            self.changed_from = first;
        }
        for &i in &self.dirty {
            if let Some(e) = self.entries.get_mut(i) {
                e.revision = self.transcript_revision;
            }
        }
    }
    pub fn send(&self, value: ClientMessage) -> Result<()> {
        self.enqueue(Input::Control(value))
    }
    pub(super) fn listed_session(&self, session_id: &str) -> Option<&Value> {
        self.chat.fields["listing"]["sessions"]
            .as_array()?
            .iter()
            .find(|row| row["sessionId"] == session_id)
    }
    pub(super) fn close_listing(&mut self) {
        self.chat.pending_listing = None;
        self.chat.fields["listing"] = Value::Null;
        self.chat.fields["details"] = Value::Null;
    }
    pub(super) fn list_sessions(&mut self, cursor: Option<String>) -> Result<()> {
        self.close_listing();
        let request_id = uuid();
        self.send(ClientMessage::ListSessions {
            cursor,
            request_id: Some(request_id.clone()),
        })?;
        self.chat.pending_listing = Some(request_id);
        Ok(())
    }
    pub(in crate::runtime) fn manage_providers(
        &mut self,
        action: String,
        data: Option<String>,
    ) -> Result<()> {
        // Invalidate the reviewed list and outstanding reads even if the agent's
        // queue is full. Only the latest successful reply restores write access.
        let request_id = uuid();
        self.chat.pending_providers = Some(request_id.clone());
        self.chat.fields["providersRevision"] = Value::Null;
        self.send(ClientMessage::Providers {
            action,
            data,
            request_id: Some(request_id),
        })
    }
    fn enqueue(&self, value: Input) -> Result<()> {
        self.live
            .as_ref()
            .ok_or("Connect the agent first.")?
            .try_send(value)
            .map_err(|_| "Agent is unavailable or busy.")?;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reopening_and_disconnecting_keep_the_queue_paused_and_drop_session_grants() {
        let mut thread = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"agent"}),
            vec![],
            json!({"queue":[{"text":"later"}]}),
        )
        .unwrap();
        assert!(thread.chat.paused);
        thread.chat.paused = false;
        thread.chat.configured = true;
        thread.chat.fields = json!({"commands":["old"],"browserAccess":true});
        thread.begin_work();
        assert!(json!(thread.chat).get("streamingFrom").is_some());
        thread.disconnect();
        assert!(json!(thread.chat).get("streamingFrom").is_none());
        assert!(thread.chat.paused);
        assert!(!thread.chat.configured);
        assert_eq!(thread.chat.status, ThreadStatus::Idle);
        assert_eq!(
            thread.chat.fields,
            json!({"commands":[],"browserAccess":false})
        );
        thread.outbox_mut().queue.clear();
        thread.disconnect();
        assert!(!thread.chat.paused);
    }

    #[tokio::test]
    async fn confirmed_model_label_is_bounded_masked_and_cleared_on_handoff() {
        let store = Store::in_memory();
        let mut t = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"agent","sessionId":"session"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        t.add(json!({"type":"user","text":"request"}));
        for (resolved, expected) in [
            ("Meadow 7.2".to_owned(), "Meadow 7.2".to_owned()),
            (
                format!("tuki_secret_{}", uuid()),
                "[credential hidden]".to_owned(),
            ),
            ("x".repeat(300), "x".repeat(256)),
        ] {
            t.receive_json(&store,json!({"type":"config","options":[{"id":"model","name":"Model","value":"default","boolean":false,"choices":[{"id":"default","name":"Default (recommended)","resolvedModel":resolved}]}]})).await.unwrap();
            assert_eq!(t.meta.fields["lastModel"], expected);
            assert_eq!(t.meta.fields["lastModelId"], "default");
        }
        t.handoff(&store, "agent".into(), "other".into())
            .await
            .unwrap();
        assert!(t.meta.fields["lastModel"].is_null());
        assert!(t.meta.fields["lastModelId"].is_null());
    }

    #[test]
    fn checkpoints_cannot_match_child_work_or_activity() {
        let mut t = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"agent","sessionId":"root"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        for (anchor, item) in [
            (
                "tool:build",
                json!({"type":"work","owner":"root","kind":"tool","id":"build"}),
            ),
            ("compact:run", json!({"type":"activity","id":"compact:run"})),
            ("message:run", json!({"type":"activity","id":"message:run"})),
        ] {
            let mut child = item.clone();
            child["owner"] = json!("worker");
            t.add(child);
            t.chat.fields["cursors"] = json!([{"cursorId":"point","anchor":anchor}]);
            assert!(t.checkpoint("point").is_none());
            let root_position = t.next_position();
            t.add(item);
            assert_eq!(t.checkpoint("point").unwrap().1, root_position);
        }
    }
    #[tokio::test]
    async fn closed_or_failed_refresh_discards_late_pages_and_details() {
        let store = Store::in_memory();
        let mut t = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"agent"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        let (tx, _rx) = mpsc::channel(1);
        t.live = Some(tx);
        let details = json!({"type":"sessionDetails","sessionId":"saved","details":["old"]});
        let page = json!({"type":"sessions","requestId":"prior","canLoad":true,"canResume":true,"canDelete":true,"canArchive":true,"canInspect":true,"sessions":[{"sessionId":"saved","directories":[],"archived":false}]});
        for close in [true, false] {
            t.chat.pending_listing = Some("prior".into());
            t.chat.fields["listing"] = page.clone();
            t.chat.fields["details"] = details.clone();
            if close {
                t.close_listing();
            } else {
                t.send(ClientMessage::Start).unwrap();
                assert!(t.list_sessions(None).is_err());
            }
            t.receive_json(&store, page.clone()).await.unwrap();
            t.receive_json(&store, details.clone()).await.unwrap();
            assert!(t.chat.pending_listing.is_none());
            assert!(t.chat.fields["listing"].is_null());
            assert!(t.chat.fields["details"].is_null());
        }
    }
    #[test]
    fn failed_provider_dispatch_invalidates_prior_reads_and_reviews() {
        let mut t = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"agent"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        let (tx, _rx) = mpsc::channel(1);
        t.live = Some(tx);
        t.send(ClientMessage::Start).unwrap();
        t.chat.pending_providers = Some("old".into());
        t.chat.fields["providersRevision"] = json!("reviewed");
        assert!(t.manage_providers("list".into(), None).is_err());
        assert!(t.chat.fields["providersRevision"].is_null());
        assert_ne!(t.chat.pending_providers.as_deref(), Some("old"));
    }
    #[tokio::test]
    async fn stopping_a_quota_rejection_clears_the_receipt_without_recovery() {
        let store = Store::in_memory();
        let mut t = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"agent","sessionId":"session"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        t.add(json!({"type":"user","text":"request"}));
        t.outbox.pending = Some(serde_json::from_value(json!({
            "position":t.entries[0].position,"key":"pending","session":"session","digest":vec![0;32]
        })).unwrap());
        t.chat.status = ThreadStatus::Stopping;
        t.receive_json(
            &store,
            json!({"type":"quotaExceeded","resetAt":null,"rejected":true}),
        )
        .await
        .unwrap();
        assert!(t.outbox.pending.is_none());
        assert!(t.chat.fields["uncertainPrompt"].is_null());
        assert!(t.meta.fields["quotaPause"].is_null());
        assert_eq!(t.entries.last().unwrap().fields["text"], "Stopped");
    }

    #[tokio::test]
    async fn disconnecting_an_import_does_not_count_as_a_local_turn() {
        let store = Store::in_memory();
        let mut t = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"agent","pendingSession":{"type":"import"}}),
            vec![],
            Value::Null,
        ).unwrap();
        for event in [
            json!({"type":"sessionInfo","titleChanged":false,"timeChanged":true,"updatedAt":"2025-01-01T12:00:00Z"}),
            json!({"type":"session","sessionId":"root","canFork":false,"canTitle":false,"canList":false,"resumed":false}),
        ] {
            t.receive_json(&store, event).await.unwrap();
        }
        t.disconnect();
        t.save(&store).await.unwrap();
        let saved = store.run(Threads).await.unwrap()[0].clone();
        assert_eq!(saved["agentUpdatedAt"], "2025-01-01T12:00:00Z");
        assert_eq!(saved["running"], false);
        assert!(saved["hasLocalTurn"].is_null());
    }

    #[tokio::test]
    async fn resumed_work_streams_only_new_replies_until_settlement() {
        let store = Store::in_memory();
        let mut t = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"agent"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        t.add(json!({"type":"agent","text":"History"}));
        t.chat.status = ThreadStatus::Ready;
        let running = json!({"type":"workState","state":"running","background":[]});
        for event in [
            running.clone(),
            json!({"type":"chunk","role":"agent","messageId":"live","text":"Partial"}),
            running,
        ] {
            t.receive_json(&store, event).await.unwrap();
        }
        assert_eq!(json!(t.chat)["streamingFrom"], t.entries[1].position);
        t.receive_json(&store, json!({"type":"turnEnded","stopReason":"end_turn"}))
            .await
            .unwrap();
        assert!(json!(t.chat).get("streamingFrom").is_none());
    }

    #[tokio::test]
    async fn replay_and_live_updates_survive_storage_without_duplicate_usage_or_controls() {
        let store = Store::in_memory();
        let mut t = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"agent","pendingSession":{"type":"import"}}),
            vec![],
            Value::Null,
        ).unwrap();
        let snapshot = json!({"type":"snapshot","contentChanged":true,"messageId":"m","role":"agent_message","images":[{"mimeType":"image/png","data":"AQ=="}],"text":""});
        let usage = json!({"type":"usage","cumulative":{"totalTokens":70,"models":[{"model":"a","usage":{"totalTokens":70}}]}});
        for m in [
            snapshot.clone(),
            usage.clone(),
            json!({"type":"session","sessionId":"root","canFork":false,"canTitle":false,"canList":false,"resumed":false}),
        ] {
            t.receive_json(&store, m).await.unwrap();
        }
        assert_eq!(t.meta.fields["usage"]["totalTokens"], 70);
        assert_eq!(t.entries[0].fields["images"][0]["data"], "AQ==");
        t.save(&store).await.unwrap();
        assert_eq!(store.run(Usage { start: 0 }).await.unwrap(), json!([]));
        t.chat.status = ThreadStatus::Working;
        for m in [
            json!({"type":"usage","totalTokens":3}),
            json!({"type":"usage","cumulative":{"totalTokens":80,"models":[{"model":"a","usage":{"totalTokens":80}}]}}),
            json!({"type":"usage","totalTokens":10}),
            json!({"type":"turnEnded","stopReason":"end_turn"}),
            json!({"type":"sessionInfo","titleChanged":false,"timeChanged":true,"updatedAt":"2026-11-02T12:00:00Z"}),
        ] {
            t.receive_json(&store, m).await.unwrap();
        }
        assert_eq!(
            store.run(Usage { start: 0 }).await.unwrap()[0]["totalTokens"],
            10
        );
        for text in ["Hel", "Hello"] {
            t.receive_json(&store,json!({"type":"work","owner":"root","kind":"terminal","id":"same","title":"Run","status":"running","attachments":[],"text":text,"cancellable":true})).await.unwrap();
        }
        assert_eq!(t.chat.fields["liveWork"].as_array().unwrap().len(), 1);
        t.save(&store).await.unwrap();
        let meta = store.run(Threads).await.unwrap()[0].clone();
        let entries = store.run(Entries { id: t.id() }).await.unwrap();
        let mut reopened =
            Thread::new(meta, entries.as_array().unwrap().clone(), Value::Null).unwrap();
        assert_eq!(reopened.meta.fields["hasLocalTurn"], true);
        assert_eq!(reopened.meta.fields["usage"]["totalTokens"], 80);
        assert_eq!(
            reopened.meta.fields["usage"]["models"][0]["usage"]["totalTokens"],
            80
        );
        assert_eq!(
            reopened.meta.fields["agentUpdatedAt"],
            "2026-11-02T12:00:00Z"
        );
        assert_eq!(reopened.entries.len(), 2);
        assert_eq!(reopened.entries[0].fields["timeUnknown"], true);
        assert!(reopened.entries[1].fields.get("timeUnknown").is_none());
        assert_eq!(reopened.entries[1].fields["text"], "Hello");
        assert_eq!(reopened.entries[1].fields["status"], "cancelled");
        assert!(reopened.chat.fields["liveWork"].is_null());
        let mut replacement = snapshot;
        replacement["images"] = json!([]);
        reopened.content(replacement, false);
        assert_eq!(reopened.entries.len(), 2);
        assert_eq!(reopened.entries[0].fields["images"], json!([]));
        reopened
            .receive_json(
                &store,
                json!({"type":"sessionInfo","titleChanged":false,"timeChanged":true,"updatedAt":null}),
            )
            .await
            .unwrap();
        assert!(reopened.meta.fields["agentUpdatedAt"].is_null());
        reopened
            .receive_json(
                &store,
                json!({"type":"usage","cumulative":{"totalTokens":90}}),
            )
            .await
            .unwrap();
        assert_eq!(reopened.meta.fields["usage"]["totalTokens"], 90);
        assert!(reopened.meta.fields["usage"]["models"].is_null());
        reopened
            .receive_json(&store, json!({"type":"usage","clearCumulative":true}))
            .await
            .unwrap();
        assert!(reopened.meta.fields["usage"]["totalTokens"].is_null());
    }
}
