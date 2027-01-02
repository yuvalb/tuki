//! Import data from the previous desktop profile without restoring live authority.
use super::{Arc, Hub, Result, Thread, Value, json, preferences, string};
use crate::storage::Operation::{ImportThread, Preferences, SavePreferences};

impl Hub {
    pub(super) async fn import_preferences(&self, mut value: Value) -> Result<()> {
        let store = &self.store;
        // Legacy clients never owned command definitions or repository membership.
        if let Some(map) = value.as_object_mut() {
            map.remove("projectAppearances");
            map.remove("projectActions");
            map.remove("unattendedActions");
            map.remove("accessDefaults");
            map.remove("trackedRepositories");
            map.remove("labWorkflows");
            map.remove("labScheduledTasks");
            map.remove("labContexts");
            map.remove("labApps");
            map.remove("labThreadProfiler");
            map.remove("labPinnedPhrases");
            map.remove("pinnedPhrases");
            map.remove("labHome");
            map.remove("homeLayout");
            map.remove("agentMessages");
            map.remove("agentChanges");
        }
        let mut d = self.data.lock().await;
        if store.run(Preferences).await?.is_null() {
            preferences::migrate_theme(&mut value);
            let mut prefs = preferences::loaded(&value);
            for folder in &d.folders {
                super::projects::appearance::assign(&mut prefs, folder, Default::default())?;
            }
            if value.is_object() {
                value["projectAppearances"] = prefs["projectAppearances"].clone();
            }
            store
                .run(SavePreferences {
                    value: value.clone(),
                })
                .await?;
            d.apply_preferences(prefs);
        }
        Ok(())
    }
    pub(super) async fn import_thread(self: &Arc<Self>, mut data: Value) -> Result<()> {
        let store = &self.store;
        // Legacy profiles may carry drafts and queued prompts. Only the
        // running server can establish a provider delivery receipt.
        if let Some(outbox) = data.get_mut("outbox").and_then(Value::as_object_mut) {
            outbox.remove("pending");
        }
        let mut d = self.data.lock().await;
        let meta = &data["thread"];
        let id = string(&meta["id"])?;
        uuid::Uuid::parse_str(&id)?;
        let root = string(&meta["workspace"])?;
        d.check_removal(&root)?;
        if !d.projects.contains(&root) {
            d.register_external(store, root.clone()).await?;
            self.refresh_worktree_branches(&d, Some(&root));
        }

        let entries: Vec<Value> = serde_json::from_value(data["entries"].clone())?;
        let op = ImportThread {
            thread: meta.clone(),
            entries: entries.clone(),
            outbox: data.get("outbox").cloned(),
            usage: serde_json::from_value(data["usage"].clone())?,
        };
        let mut thread = Thread::new(meta.clone(), entries, data["outbox"].clone())?;
        if store.run(op).await? == true {
            if thread.meta.fields["running"] == true {
                thread.meta.fields["running"] = json!(false);
                thread.notice("The previous desktop session ended during this turn. Check the workspace before retrying.");
                thread.save(store).await?;
            }
            d.threads.insert(id, thread);
        }
        Ok(())
    }
}
