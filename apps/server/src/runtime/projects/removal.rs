//! A removed project stays in storage. Keep its objects outside live command
//! lookups so stale viewers and the scheduler cannot start work in it.
use crate::runtime::{Data, Hub, Result, Store, Thread, json, projects, uuid, workflows};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::Weak,
};
use tuki_protocol::{ProjectFolder, ScheduledTask, Workflow};

pub(in crate::runtime) struct Removed {
    folders: Vec<ProjectFolder>,
    threads: Vec<Thread>,
    schedules: Vec<ScheduledTask>,
    workflows: Vec<Workflow>,
}

impl Data {
    pub(in crate::runtime) fn removed_roots(&self) -> impl Iterator<Item = &str> {
        self.removed
            .values()
            .flat_map(|p| p.folders.iter().map(|f| f.root.as_str()))
    }

    pub(in crate::runtime) fn removed_threads(&self) -> impl Iterator<Item = &Thread> {
        self.removed.values().flat_map(|p| p.threads.iter())
    }

    pub(in crate::runtime) fn update_removed_labels(
        &mut self,
        mut changes: std::collections::HashMap<String, serde_json::Value>,
    ) {
        for t in self.removed.values_mut().flat_map(|p| p.threads.iter_mut()) {
            if let Some(ids) = changes.remove(&t.meta.id) {
                t.meta.fields["labelIds"] = ids;
            }
        }
        debug_assert!(changes.is_empty());
    }

    pub(in crate::runtime) fn removed_folder(&self, root: &str) -> bool {
        self.removed_roots().any(|p| p == root)
    }

    // Paused definitions still count toward profile limits and depend on their providers.
    pub(in crate::runtime) fn saved_workflows(&self) -> impl Iterator<Item = &Workflow> {
        self.workflows
            .values()
            .chain(self.removed.values().flat_map(|p| p.workflows.iter()))
    }

    pub(in crate::runtime) fn saved_schedules(&self) -> impl Iterator<Item = &ScheduledTask> {
        self.schedules
            .values()
            .chain(self.removed.values().flat_map(|p| p.schedules.iter()))
    }

    fn project_roots(&self, project: &str) -> HashSet<String> {
        self.folders
            .iter()
            .filter(|f| f.id.as_deref() == Some(project))
            .map(|f| f.root.clone())
            .collect()
    }

    fn hide_project(&mut self, root: String, roots: &HashSet<String>) {
        let folders = self
            .folders
            .extract_if(.., |f| roots.contains(&f.root))
            .collect();
        self.projects.retain(|p| !roots.contains(p));
        let threads = self
            .threads
            .extract_if(|_, t| roots.contains(&t.meta.workspace))
            .filter_map(|(_, mut t)| {
                t.disconnect();
                t.composer.is_none().then_some(t)
            })
            .collect();
        let schedules = self
            .schedules
            .extract_if(.., |_, s| roots.contains(&s.spec.root))
            .map(|(_, s)| s)
            .collect();
        let workflows = self
            .workflows
            .extract_if(.., |_, w| roots.contains(&w.root))
            .map(|(_, w)| w)
            .collect();
        self.removed.insert(
            root,
            Removed {
                folders,
                threads,
                schedules,
                workflows,
            },
        );
        self.resource_revision = uuid();
    }

    pub(in crate::runtime) fn load_removed_projects(&mut self) {
        let roots = self.preferences["removedProjects"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        for root in roots.iter().filter_map(|r| r.as_str()) {
            if let Some(folder) = self.folder(root).filter(|f| f.primary)
                && let Some(id) = &folder.id
            {
                self.hide_project(root.to_owned(), &self.project_roots(id));
            }
        }
    }

    pub(in crate::runtime) async fn reopen_project(
        &mut self,
        store: &Store,
        root: &str,
    ) -> Result<()> {
        if !self.removed.contains_key(root) {
            return Ok(());
        }
        let mut prefs = self.preferences.clone();
        prefs["removedProjects"] = json!(
            self.removed
                .keys()
                .filter(|r| *r != root)
                .collect::<Vec<_>>()
        );
        self.save_preferences(store, prefs).await?;
        let project = self.removed.remove(root).expect("checked project");
        for f in project.folders {
            self.publish_folder(f, None);
        }
        self.threads
            .extend(project.threads.into_iter().map(|t| (t.id(), t)));
        self.schedules
            .extend(project.schedules.into_iter().map(|s| (s.id.clone(), s)));
        self.workflows
            .extend(project.workflows.into_iter().map(|w| (w.id.clone(), w)));
        self.resource_revision = uuid();
        Ok(())
    }

    fn check_close(
        &self,
        project: &str,
        revision: &str,
        viewer: &Weak<()>,
    ) -> Result<(String, HashSet<String>)> {
        let folder = self
            .project_by_id(project)
            .filter(|_| self.resource_revision == revision)
            .ok_or("Project changed. Open the menu again.")?;
        let roots = self.project_roots(project);
        // Another viewer may still be typing its first draft or reconnecting to save it.
        if self.threads.values().any(|t| {
            roots.contains(&t.meta.workspace)
                && t.composer.as_ref().is_some_and(|c| !c.owned_by(viewer))
        }) {
            return Err("Another window has a new thread in this project. Save a draft or switch threads there first. If the window closed, try again in a few minutes.".into());
        }
        let jobs = self.jobs.thread_ids();
        if self.removing_worktree.is_some()
            || roots.iter().any(|root| self.action_in_use(Path::new(root)))
            || self.workflows.values().any(|w| {
                roots.contains(&w.root)
                    && (workflows::active(w) || !w.pending_deliveries.is_empty())
            })
            || self.threads.values().any(|t| {
                roots.contains(&t.meta.workspace)
                    && (jobs.contains(&t.meta.id)
                        || t.schedule_active()
                        || t.needs_attention(false)
                        || t.has_active_task()
                        || self.remote_task_count(&t.meta.id) > 0
                        || t.outbox.pending.is_some()
                        || !t.outbox.queue.is_empty()
                        || t.meta.fields["quotaPause"].is_object()
                        || t.meta.fields["scheduleStatus"] == "running")
            })
        {
            return Err("Finish or stop running and queued work, answer requests and clear queued messages before removing this project.".into());
        }
        if self
            .threads
            .values()
            .any(|t| roots.contains(&t.meta.workspace) && t.has_pending_results())
        {
            return Err("Wait for delegated results before removing this project. If a model was rejected, choose another model in the parent thread.".into());
        }
        Ok((folder.root.clone(), roots))
    }
}

pub(in crate::runtime) async fn matching_root(
    roots: Vec<String>,
    real: PathBuf,
) -> Result<Option<String>> {
    tokio::task::spawn_blocking(move || {
        let mut matches = roots
            .into_iter()
            .filter(|p| dunce::canonicalize(p).is_ok_and(|path| path == real));
        let first = matches.next();
        if matches.next().is_some() {
            return Err("Several projects use this folder. Choose the saved path.".into());
        }
        Ok(first)
    })
    .await?
}

impl Hub {
    // Preserve the saved spelling and ID when a folder picker returns an alias.
    pub(in crate::runtime) async fn resolve_external_root(
        &self,
        root: String,
        real: PathBuf,
    ) -> Result<(tokio::sync::MutexGuard<'_, Data>, String)> {
        let data = self.data.lock().await;
        if data.folder(&root).is_some() || data.removed_folder(&root) {
            return Ok((data, root));
        }
        let unc = root.strip_prefix(r"\\").filter(|_| cfg!(windows));
        let mut roots: Vec<_> = data.removed_roots().map(str::to_owned).collect();
        if let Some(rest) = unc {
            // Older projects can use either spelling. Compare the physical
            // path before reusing their saved key, threads and preferences.
            let other = match rest.strip_prefix(r"?\UNC\") {
                Some(path) => format!(r"\\{path}"),
                None => format!(r"\\?\UNC\{rest}"),
            };
            if data.folder(&other).is_some() {
                roots.push(other);
            }
        } else if roots.is_empty() {
            return Ok((data, root));
        }
        let revision = data.resource_revision.clone();
        drop(data);
        let saved = match matching_root(roots, real).await? {
            Some(saved) => saved,
            None => crate::project::project_spelling(root.clone()).await?,
        };
        let data = self.data.lock().await;
        if data.resource_revision != revision || data.folder(&root).is_some() {
            return Err("Open folders changed. Choose the folder again.".into());
        }
        Ok((data, saved))
    }

    pub(in crate::runtime) async fn remove_project(
        &self,
        project: &str,
        revision: &str,
        viewer: Weak<()>,
    ) -> Result<()> {
        let mut d = self.data.lock().await;
        let (root, roots) = d.check_close(project, revision, &viewer)?;
        let replacement = if !d
            .visible_threads()
            .any(|t| !roots.contains(&t.meta.workspace))
        {
            drop(d);
            let folder = projects::scratch_folder().await?;
            d = self.data.lock().await;
            Some(folder)
        } else {
            None
        };
        let scratch = replacement.as_ref().map(|f| f.root.clone());
        let result = async {
            if let Some(folder) = replacement {
                let (_, current) = d.check_close(project, revision, &viewer)?;
                if current != roots {
                    return Err("Project changed. Open the menu again.".into());
                }
                if !d
                    .visible_threads()
                    .any(|t| !roots.contains(&t.meta.workspace))
                {
                    d.register_conversation(&self.store, folder, None, String::new())
                        .await?;
                }
            }
            let mut prefs = d.preferences.clone();
            prefs["removedProjects"] = json!(
                d.removed
                    .keys()
                    .chain(std::iter::once(&root))
                    .collect::<Vec<_>>()
            );
            if let Some(allowed) = prefs["unattendedActions"].as_object_mut() {
                allowed.retain(|root, _| !roots.contains(root));
            }
            d.pause_project(&self.store, prefs, &roots).await?;
            d.hide_project(root, &roots);
            Ok(())
        }
        .await;
        if let Some(path) = scratch.filter(|path| d.folder(path).is_none()) {
            drop(d);
            let _ = tokio::fs::remove_dir(path).await;
        }
        result
    }
}
