//! A folder always scopes execution. Project membership only shares instructions
//! and defaults. Scratch folders deliberately have no common project identity.
pub(in crate::runtime) mod appearance;
use tuki_protocol::ProjectAppearanceEdit;
pub(in crate::runtime) mod project_actions;
pub(in crate::runtime) mod project_context;
pub(in crate::runtime) mod removal;
pub(in crate::runtime) mod resources;
mod snooze;
pub(crate) mod worktrees;
use super::{
    Arc, Data, Hub, LabFeature, PathBuf, PromoteScratch, RegisterFolder, Result, Store, Thread,
    Value, Viewer, agent_tools, json, uuid, workspace,
};
use crate::project::external_folder;
use std::{fs, path::Path};
use tuki_protocol::{ProjectFolder, ProjectFolderKind as Kind};

fn home() -> Result<PathBuf> {
    let path = crate::paths::get()
        .managed
        .clone()
        .ok_or("Missing project home.")?;
    if !path.is_absolute() {
        return Err("Choose an absolute project home.".into());
    }
    Ok(path)
}

// Never let a symlink, junction, or a name from a backup redirect managed writes.
fn directory(parts: &[&str], create: bool) -> Result<Option<PathBuf>> {
    let home = home()?;
    let mut dir = dunce::canonicalize(home.parent().ok_or("Invalid project home.")?)?;
    if create
        && dir
            .ancestors()
            .any(|p| p.join(".git").symlink_metadata().is_ok())
    {
        return Err("Keep the managed project home outside Git repositories.".into());
    }
    for part in std::iter::once(home.file_name().ok_or("Invalid project home.")?)
        .chain(parts.iter().map(std::ffi::OsStr::new))
    {
        dir.push(part);
        if create {
            let builder = fs::DirBuilder::new();
            #[cfg(unix)]
            let builder = {
                use std::os::unix::fs::DirBuilderExt as _;
                let mut builder = builder;
                builder.mode(0o700);
                builder
            };
            if let Err(e) = builder.create(&dir)
                && e.kind() != std::io::ErrorKind::AlreadyExists
            {
                return Err(e.into());
            }
        }
        let meta = match fs::symlink_metadata(&dir) {
            Err(e) if !create && e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            value => value?,
        };
        if !meta.is_dir() || dunce::canonicalize(&dir)? != dir {
            return Err("Choose a project home without linked directories.".into());
        }
        if dir.join(".git").symlink_metadata().is_ok() {
            return Err("Keep the managed project home outside Git repositories.".into());
        }
    }
    Ok(Some(dir))
}

fn checked_id(id: &str) -> Result<&str> {
    if id.len() > 80 || id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("Invalid project identity.".into());
    }
    Ok(id)
}

pub(super) fn library(create: bool) -> Result<PathBuf> {
    Ok(directory(&["contexts"], create)?.unwrap_or(home()?.join("contexts")))
}

pub(super) fn existing_context_dir(id: &str) -> Result<Option<PathBuf>> {
    directory(&["projects", checked_id(id)?, "context"], false)
}

pub(super) fn context_dir(id: &str) -> Result<PathBuf> {
    directory(&["projects", checked_id(id)?, "context"], true)?
        .ok_or_else(|| "Missing context folder.".into())
}

pub(super) fn worktrees_dir(id: &str) -> Result<PathBuf> {
    directory(&["worktrees", checked_id(id)?], true)?
        .ok_or_else(|| "Missing worktree folder.".into())
}

fn new_id(name: &str) -> Result<(String, String)> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 120 || name.chars().any(char::is_control) {
        return Err("Enter a single-line project name of up to 120 characters.".into());
    }
    let slug = name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-")
        .to_ascii_lowercase();
    let slug = if slug.is_empty() {
        "project"
    } else {
        &slug[..slug.len().min(24)]
    };
    Ok((
        format!(
            "{slug}-{}",
            &uuid::Uuid::new_v4().simple().to_string()[..16]
        ),
        name.into(),
    ))
}

fn writable_folder(parts: &[&str]) -> Result<String> {
    let parent = directory(&parts[..parts.len() - 1], true)?.ok_or("Missing project home.")?;
    let folder = parent.join(parts.last().unwrap());
    fs::create_dir(&folder)?;
    Ok(folder.to_str().ok_or("Invalid folder path.")?.to_owned())
}

/// An empty folder for hidden prompt suggestion sessions. It never holds a project.
pub(super) async fn suggestions_folder() -> Result<PathBuf> {
    tokio::task::spawn_blocking(|| {
        directory(&["suggestions"], true)?.ok_or_else(|| "Missing project home.".into())
    })
    .await?
}

pub(super) async fn scratch_folder() -> Result<ProjectFolder> {
    tokio::task::spawn_blocking(|| {
        Ok(ProjectFolder {
            name: "No Project".into(),
            id: None,
            primary: false,
            kind: Kind::Scratch,
            root: writable_folder(&["scratch", &uuid()])?,
        })
    })
    .await?
}

pub(super) async fn managed_folder(name: &str, git: bool) -> Result<ProjectFolder> {
    let (id, name) = new_id(name)?;
    let folder = tokio::task::spawn_blocking(move || -> Result<ProjectFolder> {
        context_dir(&id)?;
        let root = writable_folder(&["projects", &id, "files"])?;
        Ok(ProjectFolder {
            id: Some(id),
            name,
            root,
            primary: true,
            kind: Kind::Managed,
        })
    })
    .await??;
    if git {
        workspace::git(Path::new(&folder.root), &["init", "-q", "-b", "main"]).await?;
    }
    Ok(folder)
}

pub(super) async fn external_path(root: &str) -> Result<PathBuf> {
    let path = PathBuf::from(root);
    if !path.is_absolute() || !tokio::fs::metadata(&path).await.is_ok_and(|m| m.is_dir()) {
        return Err("Choose an existing absolute directory.".into());
    }
    tokio::task::spawn_blocking(move || {
        let real = dunce::canonicalize(path)?;
        if let Some(home) = directory(&[], false)?
            && real.starts_with(&home)
        {
            return Err("Choose a folder outside Tuki's managed home.".into());
        }
        Ok(real)
    })
    .await?
}

impl Data {
    fn registered_roots(&self) -> impl Iterator<Item = &str> {
        self.projects
            .iter()
            .map(String::as_str)
            .chain(self.removed_roots())
    }

    pub(super) fn folder(&self, root: &str) -> Option<&ProjectFolder> {
        self.folders.iter().find(|f| f.root == root)
    }

    pub(super) fn is_worktree(&self, root: &str) -> bool {
        self.worktree_branches.contains_key(root)
            || self.folder(root).is_some_and(|f| f.kind == Kind::Worktree)
    }

    pub(super) fn is_scratch(&self, root: &str) -> bool {
        self.folder(root).is_some_and(|f| f.kind == Kind::Scratch)
    }

    pub(super) fn check_project(&self, root: &str) -> Result<()> {
        self.check(root)?;
        if self.is_scratch(root) {
            return Err("Turn this conversation into a project first.".into());
        }
        Ok(())
    }

    pub(super) fn primary_folder(&self, root: &str) -> Option<&ProjectFolder> {
        self.project_by_id(self.folder(root)?.id.as_deref()?)
    }

    pub(super) fn project_by_id(&self, id: &str) -> Option<&ProjectFolder> {
        self.folders
            .iter()
            .find(|f| f.primary && f.id.as_deref() == Some(id))
    }

    pub(super) fn thread_defaults<'a>(
        &'a self,
        root: &str,
        prefs: &'a Value,
    ) -> (&'a str, Option<&'a str>) {
        let scoped = |key: &str| {
            prefs["overrides"][key]
                .as_str()
                .map(|id| (id, prefs["modelOverrides"][key].as_str()))
        };
        let (preferred, model) = scoped(root)
            .or_else(|| scoped(&self.primary_folder(root)?.root))
            .unwrap_or_else(|| {
                (
                    prefs["provider"].as_str().unwrap_or("claude"),
                    prefs["defaultModel"].as_str(),
                )
            });
        if agent_tools::validate_provider(self, preferred).is_ok() {
            return (preferred, model);
        }
        // Resolve only implicit choices for new threads. Existing conversations
        // retain their provider even if its installation is currently disabled.
        let mut enabled = self.configured.iter().copied().chain(
            self.agents
                .as_object()
                .into_iter()
                .flat_map(|a| a.keys())
                .map(String::as_str)
                .filter(|id| {
                    !self.configured.contains(id)
                        && agent_tools::validate_provider(self, id).is_ok()
                }),
        );
        let Some(first) = enabled.next() else {
            return (preferred, None);
        };
        if enabled.next().is_none() {
            return (first, None);
        }
        // A paired browser cannot change agents. Reuse this project's most
        // recent available choice before falling back to the first enabled one.
        let fallback = self
            .visible_threads()
            .filter(|t| {
                t.meta.workspace == root
                    && agent_tools::validate_provider(self, &t.meta.provider).is_ok()
            })
            .max_by_key(|t| (t.meta.fields["updated"].as_u64(), &t.meta.provider))
            .map_or(first, |t| &t.meta.provider);
        (fallback, None)
    }

    pub(super) fn register_worktree(&mut self, root: &str, project_id: &str, branch: Option<&str>) {
        self.worktree_branches.insert(
            root.to_owned(),
            branch.unwrap_or("Detached HEAD").to_owned(),
        );
        if self.folder(root).is_none() {
            let main = self
                .project_by_id(project_id)
                .expect("The source project was checked before binding the checkout");
            self.folders.push(ProjectFolder {
                root: root.to_owned(),
                kind: Kind::Worktree,
                primary: false,
                ..main.clone()
            });
        }
    }

    async fn register(
        &mut self,
        store: &Store,
        folder: ProjectFolder,
        thread: Option<Thread>,
        appearance: ProjectAppearanceEdit,
    ) -> Result<()> {
        self.check_removal(&folder.root)?;
        if self.removed_folder(&folder.root) {
            return Err("Reopen this project first.".into());
        }
        let preferences = self.project_preferences(&folder, appearance)?;
        store
            .run(RegisterFolder {
                preferences: preferences.clone(),
                folder: folder.clone(),
                thread: thread.as_ref().map(|t| json!(t.meta)),
            })
            .await?;
        if let Some(value) = preferences {
            self.apply_preferences(value);
        }
        self.publish_folder(folder, thread);
        Ok(())
    }

    pub(super) fn publish_folder(&mut self, folder: ProjectFolder, thread: Option<Thread>) {
        self.projects.push(folder.root.clone());
        self.folders.push(folder);
        if let Some(t) = thread {
            self.threads.insert(t.id(), t);
        }
    }

    pub(super) async fn register_external(&mut self, store: &Store, root: String) -> Result<()> {
        self.register(store, external_folder(root), None, Default::default())
            .await
    }

    pub(super) async fn register_conversation(
        &mut self,
        store: &Store,
        folder: ProjectFolder,
        provider: Option<String>,
        draft: String,
        appearance: ProjectAppearanceEdit,
    ) -> Result<String> {
        let mut t = self.compose_thread(
            folder.root.clone(),
            provider,
            json!({"draft":draft,"mainDraft":true}),
        )?;
        if folder.id.is_some() {
            t.meta.fields["newWorktree"] =
                json!(self.draft_preference(&folder.root, "checkout") == "worktree");
        }
        let id = t.id();
        self.register(store, folder, Some(t), appearance).await?;
        Ok(id)
    }

    pub(super) async fn open_folder(
        &mut self,
        store: &Store,
        folder: ProjectFolder,
        provider: Option<String>,
        appearance: ProjectAppearanceEdit,
    ) -> Result<String> {
        if let Some(id) = &provider {
            agent_tools::validate_provider(self, id)?;
        }
        self.reopen_project(store, &folder.root).await?;
        if self.folder(&folder.root).is_some() {
            if self.is_scratch(&folder.root) {
                return Err("Turn this conversation into a project first.".into());
            }
            return self
                .create(store, folder.root, provider, json!({"mainDraft":true}))
                .await;
        }
        self.register_conversation(store, folder, provider, String::new(), appearance)
            .await
    }
}

impl Hub {
    pub(super) async fn add_root(
        self: &Arc<Self>,
        v: &mut Viewer,
        root: String,
        provider: Option<String>,
    ) -> Result<()> {
        let saved = self.data.lock().await.removed.contains_key(&root);
        let (mut d, root) = if saved {
            if !crate::runtime::available(&root).await {
                return Err("The project folder is unavailable.".into());
            }
            (self.data.lock().await, root)
        } else {
            let real = external_path(&root).await?;
            self.resolve_external_root(root, real).await?
        };
        let reopen = d.removed.contains_key(&root);
        if reopen {
            d.reopen_project(&self.store, &root).await?;
            self.refresh_worktree_branches(&d, Some(&root));
            if let Some(id) = d.latest(Some(&root)) {
                v.selected = id;
                return Ok(());
            }
        }
        v.selected = d
            .open_folder(
                &self.store,
                external_folder(root.clone()),
                provider,
                Default::default(),
            )
            .await?;
        if !reopen {
            self.refresh_worktree_branches(&d, Some(&root));
        }
        self.prepare_selection(&mut d, v, true)
    }

    // Availability is a hint for viewers. Every launch checks the exact root again.
    pub(super) async fn require_folder(&self, root: &str) -> Result<()> {
        self.data.lock().await.check(root)?;
        let available = super::available(root).await;
        let mut d = self.data.lock().await;
        d.check(root)?;
        let changed = if available {
            d.unavailable_folders.remove(root)
        } else {
            d.unavailable_folders.insert(root.to_owned())
        };
        if changed {
            self.notify();
        }
        if !available {
            return Err(crate::project::UNAVAILABLE.into());
        }
        Ok(())
    }

    pub(super) async fn require_thread_folder(&self, id: &str) -> Result<()> {
        let root = self.data.lock().await.thread(id)?.meta.workspace.clone();
        self.require_folder(&root).await
    }

    pub(super) async fn link_folder(
        self: &Arc<Self>,
        selected: &str,
        thread: &str,
        project: &str,
        root: String,
    ) -> Result<()> {
        let roots = {
            let data = self.data.lock().await;
            data.require_lab(LabFeature::Contexts)?;
            data.registered_roots()
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };
        let real = external_path(&root).await?;
        let (registered, duplicate) = tokio::task::spawn_blocking(move || {
            let duplicate = roots
                .iter()
                .any(|p| dunce::canonicalize(p).is_ok_and(|s| s == real));
            (roots, duplicate)
        })
        .await?;
        let mut d = self.data.lock().await;
        d.require_lab(LabFeature::Contexts)?;
        let source = d.project_owner(thread)?;
        let parent = d
            .folder(source)
            .filter(|f| selected == thread && f.id.as_deref() == Some(project))
            .ok_or("Select this project's conversation first.")?;
        if !d
            .registered_roots()
            .eq(registered.iter().map(String::as_str))
        {
            return Err("Open folders changed. Choose the folder again.".into());
        }
        if duplicate || d.folder(&root).is_some() {
            return Err("This folder already belongs to a project.".into());
        }
        let folder = ProjectFolder {
            root: root.clone(),
            kind: Kind::Linked,
            primary: false,
            ..parent.clone()
        };
        d.register(&self.store, folder, None, Default::default())
            .await?;
        self.refresh_worktree_branches(&d, Some(&root));
        Ok(())
    }

    pub(super) async fn promote_scratch(
        &self,
        selected: &str,
        connection: &Arc<()>,
        thread: &str,
        name: &str,
        appearance: ProjectAppearanceEdit,
    ) -> Result<()> {
        let (id, name) = new_id(name)?;
        let mut d = self.data.lock().await;
        let root = d.project_owner(thread)?.to_owned();
        if selected != thread || !d.is_scratch(&root) {
            return Err("Select a No Project conversation first.".into());
        }
        if d.threads
            .values()
            .any(|t| t.meta.workspace == root && t.busy_including_scheduled_work())
        {
            return Err("Wait for conversations using this folder to finish.".into());
        }
        let folder = ProjectFolder {
            id: Some(id),
            name,
            root: root.clone(),
            primary: true,
            kind: Kind::Managed,
        };
        d.thread(thread)?
            .retain_composer(&self.store, connection)
            .await?;
        let preferences = d.project_preferences(&folder, appearance)?;
        self.store
            .run(PromoteScratch {
                preferences: preferences.clone(),
                folder: folder.clone(),
            })
            .await?;
        if let Some(value) = preferences {
            d.apply_preferences(value);
        }
        for t in d.threads.values_mut().filter(|t| t.meta.workspace == root) {
            t.disconnect();
        }
        *d.folders
            .iter_mut()
            .find(|f| f.root == root)
            .expect("checked scratch folder") = folder;
        Ok(())
    }
}
