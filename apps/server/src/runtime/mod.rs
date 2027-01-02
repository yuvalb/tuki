//! Shared state and coordination for long-lived sessions and independent viewers.
mod agents;
mod alerts;
pub(crate) mod attachments;
mod automation;
mod backup;
mod boards;
mod contexts;
mod conversations;
pub(crate) mod jobs;
pub use jobs::Jobs;
mod legacy_import;
mod phrases;
pub(crate) mod preferences;
mod projects;
mod startup;
mod tracked;
mod unifier;
mod viewers;
mod workspace;

use crate::{
    AppState,
    storage::{Operation::*, Result, Store},
};
pub(crate) use agents::accounts;
pub(crate) use agents::agent_tools;
use agents::session_options;
use automation::{schedules, workflows};
use axum::{
    Router,
    extract::{
        Path, State, WebSocketUpgrade,
        ws::{CloseFrame, Message, WebSocket},
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use conversations::Thread;
pub(crate) use conversations::delegation::{
    MAX_MODEL_CHARS, MAX_TASK_CHARS, MAX_TITLE_CHARS, validate_task,
};
use conversations::{delegation, history, predictions};
use preferences::LabFeature;
pub(crate) use projects::worktrees;
use projects::{project_actions, project_context};
use serde_json::{Value, json};
use startup::available;
pub use startup::{Startup, routes, startup_project};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::sync::{Mutex, mpsc, watch};
use tuki_protocol::{PHONE_PROTOCOL_VERSION, ViewerHandshake, WorkspaceUpdate};
pub use viewers::phones::PhoneEndpoint;
use viewers::{Viewer, ViewerRole, hosts, phones};
pub(crate) use workspace::checkpoints::{Checkpoints, WriteReview};
use workspace::{github, terminal};

enum Composer {
    Owned(std::sync::Weak<()>),
    Closing,
}

impl Composer {
    fn owned_by(&self, connection: &std::sync::Weak<()>) -> bool {
        matches!(self, Self::Owned(owner) if owner.ptr_eq(connection))
    }
}

fn uuid() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn string(v: &Value) -> Result<String> {
    Ok(v.as_str().ok_or("Expected text")?.to_owned())
}
fn merge(target: &mut Value, src: &Value) {
    if !target.is_object() {
        *target = json!({})
    }
    if let Some(map) = src.as_object() {
        target.as_object_mut().unwrap().extend(map.clone())
    }
}
struct StartupThread {
    id: String,
    open_project: bool,
    created: bool,
}

// The last strong reference releases the reservation, including on a failed
// start or unlink. Notify after weak references stop resolving to this task.
struct RemoteTask {
    owner: String,
    hub: std::sync::Weak<Hub>,
}

impl Drop for RemoteTask {
    fn drop(&mut self) {
        if let Some(hub) = self.hub.upgrade() {
            hub.notify();
        }
    }
}

#[derive(Default)]
struct Data {
    jobs: Arc<Jobs>,
    resource_revision: String,
    git_revisions: HashMap<String, String>,
    startup_thread: Option<StartupThread>,
    action_reviews: HashMap<String, project_actions::Review>,
    // Held from launch reservation until the worker reports a terminal state.
    remote_tasks: Vec<std::sync::Weak<RemoteTask>>,
    // Keep the registered root even if its alias changes. The process waiter
    // owns the resolved directory until the command exits.
    active_actions: Vec<(String, std::sync::Weak<std::path::Path>)>,
    removed: HashMap<String, projects::removal::Removed>,
    worktree_branches: HashMap<String, String>,
    // Membership in worktree_branches also marks a linked checkout for removal checks.
    primary_branches: HashMap<String, String>,
    unavailable_folders: std::collections::HashSet<String>,
    managed_worktrees: std::collections::HashSet<String>,
    removing_worktree: Option<String>,
    workflows: std::collections::BTreeMap<String, tuki_protocol::Workflow>,
    schedules: std::collections::BTreeMap<String, tuki_protocol::ScheduledTask>,
    threads: HashMap<String, Thread>,
    projects: Vec<String>,
    folders: Vec<tuki_protocol::ProjectFolder>,
    preferences: Value,
    configured: Vec<&'static str>,
    agents: Value,
    models: session_options::ModelCatalog,
    predictions: predictions::Pace,
    // A selection survives hiding the window. Only rendered conversations count as read.
    visible: Vec<(std::sync::Weak<()>, Vec<String>, bool)>,
    alerts: alerts::Alerts,
    // The last sign-in and limits each agent reported, by provider and project.
    accounts: HashMap<(String, String), Value>,
    agent_accounts: std::collections::BTreeMap<String, accounts::AgentAccount>,
}
impl Data {
    fn last_owner(&self, provider: &str) -> Option<&Value> {
        self.accounts
            .iter()
            .filter(|((key, _), a)| key == provider && a["limitOwner"].is_string())
            .map(|(_, a)| a)
            .max_by_key(|a| a["ownerSince"].as_u64())
    }
    fn account_revision(&self, provider: &str) -> (Value, Option<u64>) {
        (
            self.provider_revision(provider),
            self.last_owner(provider)
                .and_then(|a| a["ownerSince"].as_u64()),
        )
    }
    async fn update_account(
        &mut self,
        store: &Store,
        provider: String,
        root: String,
        mut patch: Value,
        source: Option<&str>,
    ) -> Result<()> {
        if self.provider_revision(&provider) == "removed" {
            return Ok(());
        }
        agent_tools::secrets::redact(&mut patch);
        let time = now();
        let owner = patch
            .as_object_mut()
            .and_then(|map| map.remove("limitOwner"))
            .filter(Value::is_string);
        let signed_out = owner.as_ref().is_some_and(|id| id == "signed-out");
        let mut since = time;
        let changed = owner.as_ref().is_some_and(|id| {
            let last = self.last_owner(&provider);
            let changed = signed_out || last.is_some_and(|a| a["limitOwner"] != *id);
            // Preserve parallel requests for the same owner. A switch, even within
            // the same millisecond, invalidates replies from the prior sign-in.
            if let Some(prior) = last.and_then(|a| a["ownerSince"].as_u64()) {
                since = if changed {
                    time.max(prior.saturating_add(1))
                } else {
                    prior
                };
            }
            changed
        });
        let meters = patch.as_object_mut().and_then(|map| map.remove("meters"));
        let key = (provider, root);
        let mut account = self.accounts.get(&key).cloned().unwrap_or_default();
        merge(&mut account, &patch);
        if let Some(id) = owner {
            account["limitOwner"] = id;
            account["ownerSince"] = json!(since);
        }
        account["checked"] = json!(time);
        store
            .run(SaveAccount {
                provider: key.0.clone(),
                root: key.1.clone(),
                account: account.clone(),
                meters: meters.filter(|_| !signed_out),
                changed,
            })
            .await?;
        let provider = key.0.clone();
        if changed {
            // Quota notifications carry no account identity. Other live sessions
            // may still report for the previous sign-in until they reconnect.
            for (id, thread) in &mut self.threads {
                if thread.meta.provider == provider
                    && thread.live.is_some()
                    && (source != Some(id.as_str()) || signed_out)
                {
                    thread.previous_account_generation = Some(thread.generation);
                }
            }
        }
        self.accounts.insert(key, account);
        // A usage report keeps the last known state without confirming it.
        match patch["state"].as_str() {
            Some(state) => self.clear_sign_in(store, &provider, state).await,
            None => Ok(()),
        }
    }
    fn discard_composer(&mut self, id: &str) {
        // Keep the adapter and its reservation until the last change is resolved.
        if let Some(t) = self.threads.get_mut(id)
            && !t.chat.pending_session_changes.is_empty()
        {
            t.composer = Some(Composer::Closing);
            return;
        }
        if let Some(folder) = self.threads.remove(id).and_then(|t| t.pending_folder) {
            self.projects.retain(|root| root != &folder.root);
            self.folders.retain(|f| f.root != folder.root);
            // A terminal may have written files before the first message.
            tokio::spawn(async move {
                let _ = tokio::fs::remove_dir(folder.root).await;
            });
        }
    }
    fn visible_threads(&self) -> impl Iterator<Item = &Thread> {
        self.threads.values().filter(|t| {
            t.composer.is_none()
                && t.meta.fields["archived"] != true
                && t.meta.fields["sideChat"] != true
        })
    }
    fn latest(&self, project: Option<&str>) -> Option<String> {
        self.visible_threads()
            .filter(|t| project.is_none_or(|root| t.meta.workspace == root))
            .max_by_key(|t| t.meta.fields["updated"].as_u64())
            .map(Thread::id)
    }
    async fn latest_available(&self) -> Option<String> {
        let mut recent: Vec<_> = self.visible_threads().collect();
        recent.sort_unstable_by_key(|t| std::cmp::Reverse(t.meta.fields["updated"].as_u64()));
        let mut checked = std::collections::HashSet::new();
        for thread in recent {
            let root = &thread.meta.workspace;
            if checked.insert(root) && available(root).await {
                return Some(thread.id());
            }
        }
        None
    }
    fn thread(&mut self, id: &str) -> Result<&mut Thread> {
        self.threads
            .get_mut(id)
            .ok_or_else(|| "Unknown thread".into())
    }
    fn check(&self, root: &str) -> Result<()> {
        self.check_removal(root)?;
        if !self.projects.iter().any(|s| s == root) {
            return Err("Open this folder in Tuki first.".into());
        }
        Ok(())
    }
    fn new_thread(&self, root: String, provider: Option<String>, extra: Value) -> Result<Thread> {
        self.check(&root)?;
        self.compose_thread(root, provider, extra)
    }
    fn compose_thread(
        &self,
        root: String,
        provider: Option<String>,
        extra: Value,
    ) -> Result<Thread> {
        let (provider, model) = match provider.as_deref() {
            Some(id) => (id, None),
            None => self.thread_defaults(&root, &self.preferences),
        };
        let mut meta = json!({
            "id": uuid(),
            "workspace": root,
            "provider": provider,
            "updated": now(),
            "draft": "",
            "title": "New thread"
        });
        if let Some(model) = model
            && extra["parentId"].is_null()
            && extra["setup"].is_null()
        {
            meta["initialModel"] = json!(model);
        }
        if extra["mainDraft"] == true {
            let effort = self.draft_preference(&root, "effort");
            if effort["provider"] == provider {
                meta["initialEffort"] = effort["value"].clone();
            }
            let approval = self.draft_approval(&root, provider);
            if !approval.is_null() {
                meta["initialMode"] = approval["value"].clone();
            }
            if self.folder(&root).is_some_and(|f| f.id.is_some()) {
                meta["newWorktree"] = json!(self.draft_preference(&root, "checkout") == "worktree");
            }
        }
        merge(&mut meta, &extra);
        meta.as_object_mut().unwrap().remove("mainDraft");
        Thread::new(meta, vec![], Value::Null)
    }
    async fn create(
        &mut self,
        store: &Store,
        root: String,
        provider: Option<String>,
        extra: Value,
    ) -> Result<String> {
        let t = self.new_thread(root, provider, extra)?;
        self.save_new_thread(store, t).await
    }
    async fn save_new_thread(&mut self, store: &Store, mut t: Thread) -> Result<String> {
        let id = t.id();
        t.save(store).await?;
        self.threads.insert(id.clone(), t);
        Ok(id)
    }
}
pub struct Hub {
    app: Arc<AppState>,
    store: Store,
    data: Mutex<Data>,
    home_drafts: Mutex<()>,
    context_writes: Mutex<()>,
    model_reads: tokio::sync::Semaphore,
    predictions: tokio::sync::Semaphore,
    changed: watch::Sender<u64>,
    origin: String,
    visuals: Mutex<HashMap<String, String>>,
    merge_reviews: Mutex<HashMap<PathBuf, String>>,
    detached_shells: terminal::DetachedShells,
    phones: Option<phones::Registry>,
    loopback_clients: tokio::sync::OnceCell<phones::Registry>,
    // Off unless the server starts with TUKI_LINKED_HOSTS=1.
    hosts: Option<hosts::Hosts>,
    board_requests: boards::BoardRequests,
    token: String,
}
impl Hub {
    fn notify(&self) {
        self.changed.send_modify(|seq| *seq += 1)
    }
    async fn receive(
        self: &Arc<Self>,
        id: &str,
        generation: u64,
        event: tuki_protocol::ServerMessage,
    ) -> Result<()> {
        use tuki_protocol::ServerMessage as Event;
        let mut d = self.data.lock().await;
        let Some(t) = d.threads.get(id) else {
            return Ok(());
        };
        if t.generation != generation {
            return Ok(());
        }
        if let Some(revision) = &t.chat.access_default
            && matches!(&event, Event::Config { .. })
            && !d.access_default(&t.meta.provider).is_some_and(|saved| {
                saved["revision"] == *revision && saved["value"] == t.meta.fields["initialMode"]
            })
        {
            d.thread(id)?.chat.access_default = None;
        }
        let t = &d.threads[id];
        let automated = t.chat.automated_turn;
        if matches!(&event, Event::Suggestions { .. }) && (automated || !d.agent_suggestions()) {
            return Ok(());
        }
        let finished_unseen = t.ends_user_turn(&event)
            && !d.visible.iter().any(|(viewer, threads, _)| {
                viewer.strong_count() > 0 && threads.iter().any(|thread| thread == id)
            });
        if !t.chat.pending_session_changes.is_empty() && d.session_event(id, &event)? {
            self.notify();
            return Ok(());
        }
        let t = d.thread(id)?;
        if let Event::LiveOutput { hosted, previews } = event {
            if t.preview_output(hosted, previews) {
                self.notify();
            }
            return Ok(());
        }
        let applied = matches!(&event, Event::Rewound { .. });
        use tuki_protocol::AlertKind;
        let notification = match &event {
            Event::Question { .. } => Some(AlertKind::Question),
            Event::Permission { .. } => Some(AlertKind::Approval),
            Event::TurnEnded { stop_reason }
                if t.chat.status == tuki_protocol::ThreadStatus::Working
                    && stop_reason == "end_turn"
                    && t.meta.fields["pendingSession"]["type"] != "import" =>
            {
                Some(AlertKind::Completed)
            }
            _ if t.ends_user_turn(&event) => Some(AlertKind::Failure),
            _ => None,
        };
        // receive() may immediately drain the queue and append the next user row.
        let last_position = if notification == Some(AlertKind::Completed) {
            t.entries.last().map(|entry| entry.position)
        } else {
            None
        };
        let rewind = applied
            || matches!(&event, Event::RewindComplete)
            || (t.chat.status == tuki_protocol::ThreadStatus::Rewinding
                && matches!(&event, Event::Error { .. }));
        let account = match &event {
            Event::AccountState { state, limit_owner } => {
                Some(json!({"state":state,"limitOwner":limit_owner}))
            }
            Event::Quota { lines, meters } => Some(json!({"quota":lines,"meters":meters})),
            _ => None,
        };
        if let Some(patch) = account {
            if t.previous_account_generation == Some(generation) {
                return Ok(());
            }
            let provider = t.meta.provider.clone();
            let root = t.meta.workspace.clone();
            d.update_account(&self.store, provider, root, patch, Some(id))
                .await?;
        } else if let Some(child) = t.receive(&self.store, event).await? {
            let root = t.meta.workspace.clone();
            let provider = child["provider"]
                .as_str()
                .unwrap_or(&t.meta.provider)
                .to_owned();
            let mut metadata = json!({
                "draft": child["task"],
                "title": child["title"],
                "unread": true,
                "parentId": id
            });
            if child["worktree"].is_object() {
                metadata["worktreeProposal"] = child["worktree"].clone();
            }
            let child_id = d
                .create(&self.store, root, Some(provider), metadata)
                .await?;
            d.thread(id)?
                .add(json!({"type":"delegation","childId":child_id,"title":child["title"]}));
        }
        let thread = d.thread(id)?;
        if finished_unseen {
            thread.meta.fields["unread"] = json!(true);
        }
        // The event itself can disconnect the agent and advance its generation.
        // Only a change after that transition supersedes this save.
        let save_generation = thread.generation;
        let dispatch = thread.chat.dispatch_after_save;
        let mut saved = if applied && thread.chat.status == tuki_protocol::ThreadStatus::Rewinding {
            // The truncation already committed. Wait for the separate response before dispatch.
            Ok(())
        } else if rewind && thread.chat.status == tuki_protocol::ThreadStatus::Ready {
            thread.drain_after_rewind(&self.store).await
        } else {
            thread.save(&self.store).await
        };
        // Retry only the dirty snapshot, never the agent event or a prompt.
        // Release the shared state during backoff. A replacement adapter owns
        // its own queue and must not inherit this adapter's dispatch.
        if !rewind
            && saved
                .as_ref()
                .is_err_and(|e| crate::storage::sqlite::busy(e.as_ref()))
        {
            drop(d);
            tokio::time::sleep(Duration::from_millis(200)).await;
            d = self.data.lock().await;
            let Some(t) = d
                .threads
                .get_mut(id)
                .filter(|t| t.generation == save_generation)
            else {
                self.notify();
                return Ok(());
            };
            if dispatch && t.chat.status == tuki_protocol::ThreadStatus::Ready && !t.chat.paused {
                t.chat.dispatch_after_save = true;
            }
            saved = t.save(&self.store).await;
        }
        if let Err(error) = saved {
            if rewind {
                // The recovery notice may also fail to persist.
                self.notify();
                return Err("Could not save the rewind state.".into());
            }
            if save_generation != generation {
                // The adapter loop can only recover a still-connected session.
                d.thread(id)?.report_failed_save();
                self.notify();
            }
            return Err(error);
        }
        let thread = &d.threads[id];
        let mut alert = notification.and_then(|kind| thread.alert(kind, last_position));
        if let Some(event) = &alert
            && event.kind == AlertKind::Completed
        {
            // Preserve the completion signal for the timeline and workspace refresh.
            // A delayed viewer must not announce a quiet completion after wake.
            let quiet = thread.meta.fields["organization"]["type"] == "snoozed"
                || d.project_snoozed(&thread.meta.workspace);
            let thread = d.thread(id)?;
            thread.completed_turn = Some(event.id.clone());
            thread.quiet_completion = quiet;
            if quiet {
                alert = None;
            }
        }
        if let Some(event) = &alert {
            d.alerts.record(event.clone());
        }
        drop(d);
        self.notify();
        if let (Some(phones), Some(event)) = (&self.phones, alert) {
            if event.kind != AlertKind::Failure {
                phones.notify(id, event.kind != AlertKind::Completed);
            }
            phones.notify_web(self, event);
        }
        Ok(())
    }
}
