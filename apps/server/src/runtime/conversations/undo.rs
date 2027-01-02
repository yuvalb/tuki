//! A viewer holds at most one inverse. Revisions are sampled under the same
//! lock as the commit, including every descendant that moved with the parent.
use super::{
    Arc, Attachment, Data, DraftSuggestion, Hub, Result, Store, Thread, Value, json, uuid,
};
use crate::storage::Operation::UpdateThreadFields;
use std::collections::BTreeMap;
use tuki_protocol::DraftFile;

const STALE: &str = "Can't undo because this thread or a related conversation changed.";
type Version = (u64, u64, u64, u64, u64, Option<String>, bool);
fn version(t: &Thread) -> Version {
    (
        t.meta.revision(),
        t.transcript_revision,
        t.outbox_revision,
        t.generation,
        t.turn,
        t.task_revision.clone(),
        t.needs_attention(false),
    )
}

pub(in crate::runtime) struct Undo {
    pub(in crate::runtime) id: String,
    pub(in crate::runtime) owner: String,
    versions: Vec<(String, Version)>,
    fields: Vec<(String, Value)>,
    draft: Option<Draft>,
}

#[derive(Default)]
struct Draft {
    text: String,
    files: Vec<DraftFile>,
    images: Vec<Attachment>,
    suggestion: Option<DraftSuggestion>,
    uploads: Vec<String>,
    cleanup: Option<(std::sync::Weak<Hub>, String)>,
}

// Dismissal, a stale restore, a replacement action and disconnect all release
// the viewer's inverse. Keep file I/O outside the workspace lock.
impl Drop for Draft {
    fn drop(&mut self) {
        let Some((hub, owner)) = self.cleanup.take() else {
            return;
        };
        let ids = std::mem::take(&mut self.uploads);
        let files = std::mem::take(&mut self.images);
        tokio::spawn(async move {
            for item in files {
                if let Some(file) = &item.image.stored
                    && ids.contains(&file.id)
                    && crate::runtime::attachments::discard(&owner, &item.image).await
                    && let Some(hub) = hub.upgrade()
                    && let Some(thread) = hub.data.lock().await.threads.get_mut(&owner)
                {
                    thread.outbox.discarded_uploads.remove(&file.id);
                }
            }
        });
    }
}

impl Draft {
    fn swap(&mut self, thread: &mut Thread) {
        std::mem::swap(&mut self.text, &mut thread.meta.draft);
        std::mem::swap(&mut self.files, &mut thread.meta.draft_files);
        let outbox = thread.outbox_mut();
        // Rollback swaps both the draft and the recovery IDs back together.
        if self.images.is_empty() {
            outbox
                .discarded_uploads
                .extend(self.uploads.iter().cloned());
        } else {
            for id in &self.uploads {
                outbox.discarded_uploads.remove(id);
            }
        }
        std::mem::swap(&mut self.images, &mut outbox.images);
        std::mem::swap(&mut self.suggestion, &mut outbox.suggestion);
    }

    async fn replace(&mut self, thread: &mut Thread, store: &Store) -> Result<()> {
        self.swap(thread);
        let revision = thread.advance_draft();
        let generation = thread.meta.draft_generation;
        thread.meta.draft_generation = generation.wrapping_add(1);
        if let Err(error) = thread.save(store).await {
            self.swap(thread);
            thread.meta.draft_revision = revision;
            thread.meta.draft_generation = generation;
            return Err(error);
        }
        thread.touch_draft();
        Ok(())
    }
}

impl Undo {
    pub(in crate::runtime) fn capture(
        data: &Data,
        owner: &str,
        id: &str,
        targets: impl IntoIterator<Item = String>,
        keys: &[&str],
    ) -> Result<Self> {
        if id.is_empty() || id.len() > 64 {
            return Err("Invalid undo ID.".into());
        }
        let fields = targets
            .into_iter()
            .map(|target| {
                let current = &data.threads[&target].meta.fields;
                let mut patch = json!({});
                for &key in keys {
                    patch[key] = current[key].clone();
                }
                (target, patch)
            })
            .collect();
        Ok(Self {
            id: id.into(),
            owner: owner.into(),
            fields,
            versions: vec![],
            draft: None,
        })
    }

    pub(in crate::runtime) async fn discard(
        &mut self,
        t: &mut Thread,
        hub: &Arc<Hub>,
    ) -> Result<()> {
        let mut draft = Draft::default();
        draft.uploads.extend(
            t.outbox
                .images
                .iter()
                .filter(|item| t.draft_owns_upload(&item.image))
                .filter_map(|item| item.image.stored.as_ref().map(|file| file.id.clone())),
        );
        draft.replace(t, &hub.store).await?;
        if !draft.uploads.is_empty() {
            draft.cleanup = Some((Arc::downgrade(hub), self.owner.clone()));
        }
        self.draft = Some(draft);
        Ok(())
    }

    pub(in crate::runtime) fn committed(mut self, data: &Data) -> Self {
        self.versions = self
            .fields
            .iter()
            .map(|(key, _)| (key.clone(), version(&data.threads[key])))
            .collect();
        self
    }

    pub(in crate::runtime) async fn restore(
        mut self,
        data: &mut Data,
        store: &Store,
    ) -> Result<()> {
        for (key, expected) in &self.versions {
            if data
                .threads
                .get(key)
                .is_none_or(|t| version(t) != *expected)
            {
                return Err(STALE.into());
            }
        }
        let jobs = data.jobs.thread_ids();
        for (key, fields) in &self.fields {
            if fields["organization"]["type"] == "settled" {
                let t = &data.threads[key];
                if jobs.contains(key)
                    || t.schedule_active()
                    || data.action_in_use(std::path::Path::new(&t.meta.workspace))
                {
                    return Err("Can't restore Settled while work is running.".into());
                }
            }
        }
        if let Some(mut draft) = self.draft.take() {
            draft.replace(data.thread(&self.owner)?, store).await?;
            draft.cleanup = None;
            return Ok(());
        }
        data.update_thread_fields(store, self.fields).await
    }
}

impl Data {
    pub(in crate::runtime) async fn mark_all_read(
        &mut self,
        store: &Store,
        revisions: BTreeMap<String, String>,
    ) -> Result<()> {
        let changes = revisions
            .into_iter()
            .filter(|(id, rev)| {
                self.threads.get(id).is_some_and(|t| {
                    t.composer.is_none()
                        && t.meta.fields["archived"] != true
                        && t.meta.fields["unread"] == true
                        && t.meta.revision().to_string() == *rev
                })
            })
            .map(|(id, _)| (id, json!({"unread":false,"manualUnread":null})))
            .collect();
        self.update_thread_fields(store, changes).await
    }

    pub(super) async fn update_thread_fields(
        &mut self,
        store: &Store,
        changes: Vec<(String, Value)>,
    ) -> Result<()> {
        self.commit_thread_fields(store, changes, None).await
    }

    pub(in crate::runtime) async fn commit_thread_fields(
        &mut self,
        store: &Store,
        changes: Vec<(String, Value)>,
        preferences: Option<Value>,
    ) -> Result<()> {
        if changes.is_empty() && preferences.is_none() {
            return Ok(());
        }
        store
            .run(UpdateThreadFields(changes.clone(), preferences.clone()))
            .await?;
        if let Some(value) = preferences {
            self.preferences = value;
        }
        let mut hidden = std::collections::HashMap::new();
        for (id, mut fields) in changes {
            // Catalog changes also rewrite stored references in closed projects.
            if fields.get("labelIds").is_some() && !self.threads.contains_key(&id) {
                hidden.insert(id, fields["labelIds"].take());
                continue;
            }
            let t = self.thread(&id)?;
            if fields.get("archived").is_some() {
                t.archive_revision = uuid();
            }
            for (key, value) in fields.as_object().expect("thread fields") {
                if value.is_null() {
                    t.meta.fields.as_object_mut().unwrap().remove(key);
                } else {
                    t.meta.fields[key] = value.clone();
                }
            }
            t.organization_revision = uuid();
        }
        if !hidden.is_empty() {
            self.update_removed_labels(hidden);
        }
        self.resource_revision = uuid();
        Ok(())
    }
}
