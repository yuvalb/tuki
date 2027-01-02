//! Load durable state and construct the independent listeners.
use super::viewers::{
    admin,
    connection::{upgrade, visual},
};
use super::{
    Accounts, AddProject, Agents, AppState, Arc, Data, Histories, Hub, LoadAgentAccounts,
    ManagedWorktrees, Mutex, PathBuf, PhoneEndpoint, Preferences, ProjectFolders, Projects, Result,
    Router, Schedules, StartupThread, Store, Thread, Threads, Value, Workflows, agent_tools, get,
    json, post, projects, string, uuid, workflows,
};
pub enum Startup {
    Source { connect: bool },
    Resume,
    OpenProject,
    Scratch(tuki_protocol::ProjectFolder),
}

pub(super) async fn available(workspace: &str) -> bool {
    crate::project::available(workspace.as_ref()).await
}

pub async fn startup_project(
    store: &Store,
    requested: Option<PathBuf>,
) -> Result<Option<(PathBuf, Startup)>> {
    let projects: Vec<String> = serde_json::from_value(store.run(Projects).await?)?;
    if let Some(dir) = requested {
        let Some(root) = dir.to_str() else {
            return Ok(None);
        };
        // Existing managed folders can reopen. New ones must pass the same
        // checks as Open project before they can be registered as external.
        if projects.iter().any(|p| p == root) {
            return Ok(available(root).await.then_some((dir, Startup::OpenProject)));
        }
        let Ok(real) = projects::external_path(root).await else {
            return Ok(None);
        };
        let saved = projects::removal::matching_root(projects, real).await?;
        let folder = match saved {
            Some(saved) => saved,
            None => crate::project::project_spelling(root.to_owned()).await?,
        };
        return Ok(Some((folder.into(), Startup::OpenProject)));
    }
    if projects.is_empty() {
        // Give the server the same safe working directory as the first chat.
        // Passing it as an explicit workspace would register an external project.
        let folder = projects::scratch_folder().await?;
        return Ok(Some((
            PathBuf::from(&folder.root),
            Startup::Scratch(folder),
        )));
    }
    for root in projects {
        if available(&root).await {
            return Ok(Some((root.into(), Startup::Resume)));
        }
    }
    Ok(None)
}

pub struct ClientRoutes {
    pub local: Router,
    pub admin: Router,
    pub remote: Option<(tokio::net::TcpListener, Router)>,
}

pub async fn routes(
    app: Arc<AppState>,
    store: Store,
    origin: String,
    token: String,
    startup: Option<Startup>,
    phone_endpoint: Option<PhoneEndpoint>,
    progress: impl Fn(usize, usize),
) -> Result<ClientRoutes> {
    let root = app.workspace.to_string_lossy().into_owned();
    let explicit_workspace = crate::paths::get().workspace.is_some();
    let mut data = Data {
        jobs: app.jobs.clone(),
        resource_revision: crate::runtime::uuid(),
        managed_worktrees: serde_json::from_value(store.run(ManagedWorktrees).await?)?,
        workflows: serde_json::from_value::<Vec<tuki_protocol::Workflow>>(
            store.run(Workflows).await?,
        )?
        .into_iter()
        .map(|flow| (flow.id.clone(), flow))
        .collect(),
        schedules: serde_json::from_value::<Vec<tuki_protocol::ScheduledTask>>(
            store.run(Schedules).await?,
        )?
        .into_iter()
        .map(|task| (task.id.clone(), task))
        .collect(),
        preferences: store.run(Preferences).await?,
        configured: [
            app.claude.as_ref().map(|_| "claude"),
            app.codex.as_ref().map(|_| "codex"),
        ]
        .into_iter()
        .flatten()
        .collect(),
        agents: store.run(Agents).await?,
        agent_accounts: serde_json::from_value::<Vec<super::accounts::AgentAccount>>(
            store.run(LoadAgentAccounts).await?,
        )?
        .into_iter()
        .map(|account| (account.id.clone(), account))
        .collect(),
        ..Data::default()
    };
    // Legacy installs predate revision checks. Stamp them before any viewer connects.
    if let Some(agents) = data.agents.as_object_mut() {
        for agent in agents
            .values_mut()
            .filter(|a| a.is_object() && !a["revision"].is_string())
        {
            agent["revision"] = json!(uuid());
        }
    }
    for item in store
        .run(Accounts)
        .await?
        .as_array()
        .ok_or("Invalid accounts")?
    {
        data.accounts.insert(
            (string(&item["provider"])?, string(&item["root"])?),
            item["account"].clone(),
        );
    }
    // Remember which automations were live before recovery pauses interrupted runs.
    let threads = store.run(Threads).await?;
    let threads = threads.as_array().ok_or("Invalid threads")?;
    // Read every conversation before recovering any of them. A bad later row
    // must not consume an earlier turn's interrupted state or a workflow.
    if startup.is_some() {
        // Keep only one batch of raw history alongside the restored threads.
        for batch in threads.chunks(64) {
            let ids = batch
                .iter()
                .map(|meta| string(&meta["id"]))
                .collect::<Result<_>>()?;
            let mut histories = store.run(Histories { ids }).await?;
            for meta in batch {
                let id = string(&meta["id"])?;
                let history = &mut histories[&id];
                let thread = Thread::new(
                    meta.clone(),
                    serde_json::from_value(history["entries"].take())?,
                    history["outbox"].take(),
                )?;
                if data.threads.insert(id, thread).is_some() {
                    return Err("Duplicate conversation".into());
                }
                progress(data.threads.len(), threads.len());
            }
        }
    }
    if startup.is_some() && explicit_workspace {
        store.run(AddProject { root: root.clone() }).await?;
    }
    data.projects = serde_json::from_value(store.run(Projects).await?)?;
    data.folders = serde_json::from_value(store.run(ProjectFolders).await?)?;
    data.load_preferences(&store, threads).await?;
    // Setup shares profile ownership and registration rules, without consuming
    // interrupted turns or creating an initial conversation before agent selection.
    let interrupted = if let Some(startup) = &startup {
        restore(
            &mut data,
            &store,
            threads,
            startup,
            root,
            explicit_workspace,
        )
        .await?
    } else {
        data.load_removed_projects();
        Vec::new()
    };
    if startup.is_some() && super::attachments::recover(&mut data).await.is_err() {
        tracing::warn!("Could not finish cleaning up old attachment files.");
    }
    let changed = app.jobs.changed.clone();
    let hub = Arc::new(Hub {
        app,
        store,
        data: Mutex::new(data),
        home_drafts: Mutex::new(()),
        context_writes: Mutex::new(()),
        model_reads: tokio::sync::Semaphore::new(2),
        predictions: tokio::sync::Semaphore::new(2),
        changed,
        origin,
        visuals: Mutex::default(),
        merge_reviews: Mutex::default(),
        detached_shells: Default::default(),
        loopback_clients: Default::default(),
        phones: phone_endpoint.as_ref().map(|p| p.registry.clone()),
        hosts: if startup.is_some() {
            super::hosts::Hosts::configured()?
        } else {
            None
        },
        board_requests: Default::default(),
        token,
    });
    let admin = Router::new()
        .route("/admin", post(admin::request))
        .with_state(hub.clone());
    if startup.is_none() {
        return Ok(ClientRoutes {
            local: Router::new(),
            admin,
            remote: None,
        });
    }
    hub.refresh_worktree_branches(&*hub.data.lock().await, None);
    for (id, ticket) in interrupted {
        let mut data = hub.data.lock().await;
        if hub.available_provider(&data, &data.threads[&id].meta.provider) {
            let t = data.thread(&id)?;
            if t.resume_interrupted(&hub, string(&ticket)?.as_str())
                .await
                .is_err()
            {
                t.notice("Could not start automatic recovery.");
                t.save(&hub.store).await?;
            }
        }
    }
    hub.start_scheduler();
    hub.start_context_sync();
    hub.start_github_watches();
    hub.start_auto_settlement();
    hub.start_idle_checks();
    hub.end_board_links(None).await;
    hub.start_links().await?;
    let remote = phone_endpoint.map(|endpoint| endpoint.routes(hub.clone()));
    let local = Router::new()
        .route("/hooks/workflows/{id}", post(workflows::webhook))
        .route("/client", get(upgrade))
        .route("/paired-client", get(super::phones::local_upgrade))
        .route("/secret", post(agent_tools::secrets::redeem))
        .route("/visual/{id}", get(visual))
        .with_state(hub);
    Ok(ClientRoutes {
        local,
        admin,
        remote,
    })
}

async fn restore(
    data: &mut Data,
    store: &Store,
    threads: &[Value],
    startup: &Startup,
    root: String,
    explicit_workspace: bool,
) -> Result<Vec<(String, Value)>> {
    data.recover_workflows(store).await?;
    let mut interrupted = Vec::new();
    let auto_resume = data.preferences["autoResume"] == true;
    for meta in threads {
        let id = string(&meta["id"])?;
        let t = data.thread(&id)?;
        if t.meta.fields["running"] == true || t.meta.fields["scheduleStatus"] == "running" {
            if t.meta.fields["scheduleStatus"] == "running" {
                t.meta.fields["scheduleStatus"] = json!("interrupted");
            }
            // Choosing a replacement project must not resume work in a missing folder.
            if t.mark_interrupted() && auto_resume && available(&t.meta.workspace).await {
                interrupted.push((id.clone(), t.meta.fields["resumeId"].clone()));
            }
        }
        if t.has_unsaved_entries() {
            t.save(store).await?;
        }
    }
    data.load_removed_projects();
    if matches!(startup, Startup::OpenProject) {
        data.reopen_project(store, &root).await?;
    }
    interrupted.retain(|(id, _)| data.threads.contains_key(id));
    // Restored timestamps can be ahead of this computer's clock. Use the
    // chosen conversation's ID for the first window instead of relying on time.
    let initial = match startup {
        Startup::Source { .. } => data.latest(None),
        Startup::Resume => data.latest_available().await,
        Startup::OpenProject => data.latest(Some(&root)),
        Startup::Scratch(folder) => Some(
            data.register_conversation(
                store,
                folder.clone(),
                None,
                String::new(),
                Default::default(),
            )
            .await?,
        ),
    };
    // Never start an unrelated chat in an old scratch directory, even
    // if it's the first saved folder still present on disk.
    let scratch = data.removed_folder(&root)
        || data.is_scratch(&root)
        || (matches!(startup, Startup::Source { .. }) && !explicit_workspace);
    let created = initial.is_none() || matches!(startup, Startup::Scratch(_));
    let id = match initial {
        Some(id) => id,
        None if scratch => {
            data.register_conversation(
                store,
                projects::scratch_folder().await?,
                None,
                String::new(),
                Default::default(),
            )
            .await?
        }
        None => data.create(store, root, None, json!({})).await?,
    };
    data.startup_thread =
        (!matches!(startup, Startup::Source { connect: false })).then_some(StartupThread {
            id,
            created,
            open_project: matches!(startup, Startup::OpenProject),
        });
    Ok(interrupted)
}
