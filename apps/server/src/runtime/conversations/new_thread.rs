use crate::runtime::{Composer, Data, Hub, Result, Viewer, projects};
use serde_json::json;
use std::sync::Arc;

impl Hub {
    pub(in crate::runtime) async fn open_home_draft(
        self: &Arc<Self>,
        v: &mut Viewer,
        request_id: String,
        root: Option<String>,
        draft: String,
    ) -> Result<()> {
        use crate::runtime::{CreateHomeDraft, HomeDraft, LabFeature};
        use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
        use sha2::{Digest, Sha256};

        let key = uuid::Uuid::parse_str(&request_id).map_err(|_| "Invalid draft request.")?;
        if key.get_version_num() != 4 || key.to_string() != request_id || draft.trim().is_empty() {
            return Err("Invalid draft request.".into());
        }
        self.data.lock().await.require_lab(LabFeature::Home)?;
        if let Some(path) = &root {
            self.require_folder(path).await?;
        }
        // Bind the original intent to this profile or pairing, without keeping a
        // second copy of the prompt or exposing a retry key in thread summaries.
        let pairing = v.role.phone().map(|grant| grant.access().id);
        let request = URL_SAFE_NO_PAD.encode(Sha256::digest(key.as_bytes()));
        let fingerprint = URL_SAFE_NO_PAD.encode(Sha256::digest(serde_json::to_vec(&(
            request_id, pairing, &root, &draft,
        ))?));
        // Serialize lookup through publication, including scratch allocation.
        // Other workspace commands can still run while the filesystem is busy.
        let _opening = self.home_drafts.lock().await;
        v.check_connected()?;
        let receipt = self
            .store
            .run(HomeDraft {
                request: request.clone(),
                fingerprint: fingerprint.clone(),
            })
            .await?;
        if let Some(id) = receipt.as_str() {
            let d = self.data.lock().await;
            v.check_connected()?;
            d.require_lab(LabFeature::Home)?;
            let t = d
                .threads
                .get(id)
                .ok_or("The original thread is unavailable.")?;
            d.check(&t.meta.workspace)?;
            if t.meta.fields["archived"] == true {
                return Err("Restore the original thread before retrying.".into());
            }
            let same_project = match root {
                Some(path) => path == t.meta.workspace && !d.is_scratch(&path),
                None => d.is_scratch(&t.meta.workspace),
            };
            if !same_project {
                return Err("The original thread moved. Open it from Recent work.".into());
            }
            // Selection alone preserves later edits and access changes.
            v.selected = id.to_owned();
            return Ok(());
        }
        let folder = if root.is_none() {
            Some(projects::scratch_folder().await?)
        } else {
            None
        };
        let mut d = self.data.lock().await;
        let connected = v.check_connected();
        let create: Result<_> = async {
            connected?;
            d.require_lab(LabFeature::Home)?;
            let path = match &folder {
                Some(folder) => {
                    d.check_removal(&folder.root)?;
                    folder.root.clone()
                }
                None => {
                    let path = root.ok_or("Choose a project.")?;
                    d.check(&path)?;
                    if d.is_scratch(&path) {
                        return Err("Start a new No Project conversation in its own folder.".into());
                    }
                    path
                }
            };
            let t = d.compose_thread(path, None, json!({"draft":draft,"mainDraft":true}))?;
            self.store
                .run(CreateHomeDraft {
                    request,
                    fingerprint,
                    thread: json!(t.meta),
                    folder: folder.clone(),
                })
                .await?;
            Ok(t)
        }
        .await;
        let t = match create {
            Ok(t) => t,
            Err(error) => {
                drop(d);
                if let Some(folder) = folder {
                    let _ = tokio::fs::remove_dir(folder.root).await;
                }
                return Err(error);
            }
        };
        v.selected = t.id();
        if let Some(folder) = folder {
            d.publish_folder(folder, Some(t));
        } else {
            d.threads.insert(t.id(), t);
        }
        self.prepare_selection(&mut d, v, true)
    }

    pub(in crate::runtime) async fn open_scratch(
        self: &Arc<Self>,
        v: &mut Viewer,
        provider: Option<String>,
        draft: String,
    ) -> Result<()> {
        let folder = projects::scratch_folder().await?;
        let mut d = self.data.lock().await;
        v.check_connected()?;
        if draft.is_empty() {
            let mut t =
                d.compose_thread(folder.root.clone(), provider, json!({"mainDraft":true}))?;
            t.composer = Some(Composer::Owned(Arc::downgrade(&v.connection)));
            d.check_removal(&folder.root)?;
            t.pending_folder = Some(folder.clone());
            v.selected = t.id();
            d.publish_folder(folder, Some(t));
        } else {
            v.selected = d
                .register_conversation(&self.store, folder, provider, draft, Default::default())
                .await?;
        }
        self.prepare_selection(&mut d, v, true)
    }

    pub(in crate::runtime) async fn continue_thread(
        self: &Arc<Self>,
        v: &mut Viewer,
        parent_id: String,
        provider: String,
        handoff_position: Option<i64>,
    ) -> Result<()> {
        self.require_thread_folder(&parent_id).await?;
        let mut d = self.data.lock().await;
        v.check_connected()?;
        if v.selected != parent_id {
            return Err("Select the parent thread first.".into());
        }
        let parent = d.thread(&parent_id)?;
        if parent.handoff_position() != handoff_position {
            return Err("The agent changed. Review this thread and try again.".into());
        }
        if parent.meta.fields["archived"] == true || parent.meta.fields["sideChat"] == true {
            return Err("Select an active main thread first.".into());
        }
        let root = parent.meta.workspace.clone();
        let draft = parent.continuation_draft(false);
        self.open_thread(&mut d, v, root, Some(provider), draft, Some(parent_id))
            .await?;
        Ok(())
    }

    // The caller holds the same lock from task validation through the durable insert.
    // Keep the link on the child so a retry never has to compare or replace draft text.
    pub(in crate::runtime) async fn draft_task(
        self: &Arc<Self>,
        d: &mut Data,
        graph: &tuki_protocol::TaskGraph,
        owner_id: &str,
        task_id: &str,
    ) -> Result<String> {
        use tuki_protocol::WorkStatus::{Cancelled, Completed};
        let task = graph
            .tasks
            .iter()
            .find(|task| {
                task.task_id == task_id
                    && task.parent_id == owner_id
                    && task.source == Some(tuki_protocol::TaskSource::Manual)
            })
            .ok_or("Choose a manual task in this project.")?;
        let parent = &d.threads[&task.parent_id];
        if parent.meta.fields["archived"] == true {
            return Err("Restore the task's thread first.".into());
        }
        if let Some(child) = d.threads.values().find(|t| {
            t.meta.fields["manualTaskId"] == task.task_id
                && t.meta.fields["parentId"] == task.parent_id
        }) {
            if child.meta.fields["archived"] == true {
                return Err("Restore the linked conversation first.".into());
            }
            return Ok(child.id());
        }
        if matches!(task.stage, Some(Completed | Cancelled)) {
            return Err("Reopen the task before creating a draft.".into());
        }
        let root = parent.meta.workspace.clone();
        let provider = parent.meta.provider.clone();
        let id = d
            .create(
                &self.store,
                root,
                Some(provider),
                json!({"draft":task.title, "parentId":task.parent_id, "manualTaskId":task.task_id}),
            )
            .await?;
        if self.available_provider(d, &d.threads[&id].meta.provider) {
            d.thread(&id)?.prepare_new(self)?;
        }
        Ok(id)
    }

    pub(in crate::runtime) async fn open_thread(
        self: &Arc<Self>,
        d: &mut Data,
        v: &mut Viewer,
        root: String,
        provider: Option<String>,
        draft: String,
        parent_id: Option<String>,
    ) -> Result<()> {
        if d.is_scratch(&root)
            && !parent_id.as_deref().is_some_and(|parent| {
                d.threads
                    .get(parent)
                    .is_some_and(|t| t.meta.workspace == root)
            })
        {
            return Err("Start a new No Project conversation in its own folder.".into());
        }
        if draft.is_empty() && parent_id.is_none() {
            let mut t = d.new_thread(root, provider, json!({"mainDraft":true}))?;
            t.composer = Some(Composer::Owned(Arc::downgrade(&v.connection)));
            v.selected = t.id();
            d.threads.insert(t.id(), t);
        } else {
            if let Some(parent) = &parent_id {
                d.thread(parent)?
                    .retain_composer(&self.store, &v.connection)
                    .await?;
            }
            v.selected = d
                .create(
                    &self.store,
                    root,
                    provider,
                    json!({"draft":draft,"parentId":parent_id,"mainDraft":parent_id.is_none()}),
                )
                .await?;
        }
        self.prepare_selection(d, v, parent_id.is_none())
    }

    pub(in crate::runtime) fn prepare_selection(
        self: &Arc<Self>,
        d: &mut Data,
        v: &Viewer,
        top_level: bool,
    ) -> Result<()> {
        if top_level && v.role.phone().is_none() {
            d.apply_new_chat_access(&v.selected)?;
        }
        if self.available_provider(d, &d.threads[&v.selected].meta.provider) {
            d.thread(&v.selected)?.prepare_new(self)?;
        }
        Ok(())
    }
}

impl Data {
    pub(in crate::runtime) fn prepare_host_mode(&mut self, id: &str) -> Result<()> {
        let t = &self.threads[id];
        // Another viewer can start the launch thread before the first owner arrives.
        if !t.unstarted_agent() || !t.meta.fields["setup"].is_null() {
            return Ok(());
        }
        let scoped = self.draft_approval(&t.meta.workspace, &t.meta.provider);
        if t.meta.fields["initialMode"].is_null() && !scoped.is_null() {
            let value = scoped["value"].clone();
            self.thread(id)?.meta.fields["initialMode"] = value;
        }
        let t = &self.threads[id];
        if let Some(saved) = self.access_default(&t.meta.provider).cloned()
            && (t.meta.fields["initialMode"].is_null()
                || t.meta.fields["initialMode"] == saved["value"])
        {
            let t = self.thread(id)?;
            t.meta.fields["initialMode"] = saved["value"].clone();
            t.chat.access_default = saved["revision"].as_str().map(str::to_owned);
        } else if t.meta.fields["initialMode"].is_null()
            && self.preferences["accessDefaults"][&t.meta.provider].is_null()
        {
            let mode = crate::runtime::preferences::auto_access(&t.meta.provider);
            self.thread(id)?.chat.auto_access = mode;
        }
        Ok(())
    }
}
