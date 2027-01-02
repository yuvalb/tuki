use crate::runtime::{
    Arc, Hub, Imported, MarkImported, Result, Usage, Viewer, ViewerRole, agent_tools, phones,
    project_actions, projects, schedules, terminal, tracked, unifier, uuid, workflows, workspace,
    worktrees,
};
use tuki_protocol::{
    ProjectList, ScheduledTask, Workflow, WorkflowTarget, WorkspaceCommand as Cmd,
    WorkspaceReply as Reply,
};

impl Viewer {
    fn worktree_source<'a>(
        &'a self,
        id: &'a str,
        root: &'a str,
        tracked_id: Option<&'a str>,
    ) -> worktrees::Source<'a> {
        worktrees::Source {
            selected: &self.selected,
            id,
            root,
            tracked_id,
        }
    }

    fn require_local_review(&self) -> Result<()> {
        if !matches!(self.role, ViewerRole::Owner | ViewerRole::Local) {
            return Err("Review changes on the host.".into());
        }
        Ok(())
    }

    fn require_selected(&self, thread_id: &str) -> Result<()> {
        if self.selected != thread_id {
            return Err("Selected conversation changed.".into());
        }
        Ok(())
    }

    fn check_remote_request(&self, thread_id: &str) -> Result<()> {
        self.require_selected(thread_id)?;
        if self.remote.is_some() {
            return Err("A remote request is in progress.".into());
        }
        Ok(())
    }

    fn require_owner(&self) -> Result<()> {
        if !matches!(self.role, ViewerRole::Owner) {
            return Err("This operation requires the profile owner.".into());
        }
        Ok(())
    }
}

impl Hub {
    fn publish_change(&self) -> Reply {
        self.notify();
        Reply::Empty
    }

    async fn changed_workflow(
        self: &Arc<Self>,
        target: WorkflowTarget,
        change: workflows::Change,
    ) -> Result<Box<Workflow>> {
        self.workflow(target, change)
            .await?
            .map(Box::new)
            .ok_or_else(|| "Missing workflow.".into())
    }

    async fn changed_schedule(
        self: &Arc<Self>,
        change: schedules::Change,
    ) -> Result<Box<ScheduledTask>> {
        self.schedule(None, change)
            .await?
            .map(Box::new)
            .ok_or_else(|| "Missing scheduled task.".into())
    }

    // A connected viewer needs its scratch root to reopen No Project. The CLI
    // lists registered projects without selecting a conversation.
    pub(super) async fn project_list(&self, selected: Option<&str>) -> ProjectList {
        let d = self.data.lock().await;
        let (mut projects, folders) = d.visible_projects(|id| Some(id) == selected);
        if selected.is_none() {
            let scratch: std::collections::HashSet<_> = folders
                .into_iter()
                .filter(|f| f.kind == tuki_protocol::ProjectFolderKind::Scratch)
                .map(|f| &f.root)
                .collect();
            projects.retain(|path| !scratch.contains(path));
        }
        let root = if crate::paths::get().workspace.is_some()
            && self
                .app
                .workspace
                .to_str()
                .is_some_and(|p| d.folder(p).is_some())
        {
            self.app.workspace.to_str()
        } else {
            selected
                .and_then(|id| d.threads.get(id))
                .map(|t| t.meta.workspace.as_str())
        };
        ProjectList {
            root: root.map(str::to_owned),
            projects: projects.into_iter().cloned().collect(),
        }
    }

    pub(in crate::runtime) async fn command(
        self: &Arc<Self>,
        v: &mut Viewer,
        command: Cmd,
    ) -> Result<Reply> {
        let store = &self.store;
        if let Some(grant) = v.role.phone() {
            grant.authorize(v, &command)?;
        }
        // Viewer-local operations and independent I/O never hold the shared state lock.
        let reply = match command {
            Cmd::Phones {
                action: tuki_protocol::PhoneAction::Forget,
            } => {
                let grant = v
                    .role
                    .phone()
                    .ok_or("Only a phone can disconnect itself.")?;
                self.browser_registry().await?.forget(grant).await?;
                Reply::Empty
            }
            Cmd::Phones { action } => {
                v.require_owner()?;
                Reply::Phones(match action {
                    tuki_protocol::PhoneAction::Linked {
                        host,
                        revision,
                        operation,
                    } => self.linked_clients(host, revision, operation).await?,
                    action => self.manage_clients(action).await?,
                })
            }
            Cmd::Board { thread_id, action } => {
                if !v.displays(&thread_id) {
                    return Err("Selected conversation changed.".into());
                }
                if !matches!(
                    action,
                    tuki_protocol::BoardAction::Read { .. }
                        | tuki_protocol::BoardAction::Save { .. }
                ) {
                    v.require_owner()?;
                }
                let mut device = v.role.phone().cloned();
                let requests = matches!(v.role, ViewerRole::Owner);
                let hub = self.clone();
                // The owner of a joined board can take seconds to answer.
                v.board = Some(Box::pin(async move {
                    let mut view = tokio::select! {
                        biased;
                        _=phones::revoked(&mut device)=>return Err("Device access ended.".into()),
                        result=hub.board(&thread_id,action,None)=>result?,
                    };
                    if !requests {
                        view.requests.clear();
                    }
                    Ok(Reply::Board(Box::new(view)))
                }));
                Reply::Empty
            }
            Cmd::RemoteChoices { thread_id, host } => {
                v.check_remote_request(&thread_id)?;
                let hub = self.clone();
                v.remote = Some(Box::pin(async move {
                    Ok(Reply::RemoteChoices(
                        hub.remote_choices(&thread_id, &host).await?,
                    ))
                }));
                Reply::Empty
            }
            Cmd::RunRemote { thread_id, run } => {
                v.check_remote_request(&thread_id)?;
                let hub = self.clone();
                let connection = v.connection.clone();
                v.remote = Some(Box::pin(async move {
                    hub.run_remote(
                        &thread_id,
                        run,
                        super::hosts::RemoteOrigin::Viewer(&connection),
                    )
                    .await
                    .map(Reply::RunRemote)
                }));
                Reply::Empty
            }
            Cmd::RemoteResult {
                thread_id,
                host,
                task_id,
            } => {
                v.check_remote_request(&thread_id)?;
                let hub = self.clone();
                v.remote = Some(Box::pin(async move {
                    hub.remote_result(&thread_id, &host, &task_id)
                        .await
                        .map(Reply::RemoteResult)
                }));
                Reply::Empty
            }
            Cmd::Hosts { action } => {
                v.require_owner()?;
                Reply::Hosts(self.manage_hosts(action).await?)
            }
            Cmd::ClaimAlert { id } => {
                if v.role.phone().is_some() {
                    return Err("Local notifications only.".into());
                }
                Reply::ClaimAlert(self.data.lock().await.claim_alert(&id))
            }
            Cmd::WebPush { action } => {
                let grant = v.role.phone().ok_or("Pair a browser first.")?;
                Reply::WebPush(self.phone_registry()?.web_push(grant, action).await?)
            }
            Cmd::RegisterPush { platform, token } => {
                let grant = v.role.phone().ok_or("Pair a phone first.")?;
                self.phone_registry()?
                    .register(grant, platform, token)
                    .await?;
                Reply::Empty
            }
            Cmd::HostResources { thread_id, root } => {
                v.require_selected(&thread_id)?;
                Reply::HostResources(v.host_resources(self, &root).await?)
            }
            Cmd::ThreadImpact {
                thread_id,
                settle,
                archive,
            } => {
                let phone = v.role.phone().is_some();
                let impact = if settle == Some(true) {
                    let grant = v.role.phone();
                    let mut impact = self
                        .settlement(&thread_id, grant.is_some_and(|g| g.workspace()))
                        .await?
                        .1;
                    if grant.is_some_and(|g| !g.workspace()) {
                        // The host checks the work. A companion gets just the decision
                        // and its opaque revision, never the underlying evidence.
                        impact.tasks = 0;
                        impact.unfinished = 0;
                        impact.remote_tasks = 0;
                        if let Some(review) = &mut impact.settlement {
                            review.tasks.clear();
                            review.pulls.clear();
                            review.repositories.clear();
                            review.unknown = review.needs_review;
                            review.unavailable = review.needs_review.then(|| "Work is unfinished or could not be verified. Check the details on the host before settling.".into());
                        }
                    }
                    impact
                } else {
                    self.removal_impact(&thread_id, archive == Some(true), phone)
                        .await?
                        .1
                };
                v.check_connected()?;
                Reply::ThreadImpact(impact)
            }
            Cmd::TaskGraph { thread_id, root } => {
                v.require_selected(&thread_id)?;
                Reply::TaskGraph(self.data.lock().await.task_graph(&thread_id, &root)?)
            }
            Cmd::DraftTask {
                thread_id,
                root,
                owner_id,
                task_id,
                revision,
            } => {
                v.require_selected(&thread_id)?;
                self.require_thread_folder(&owner_id).await?;
                let mut data = self.data.lock().await;
                v.check_connected()?;
                let graph = data.reviewed_tasks(&thread_id, &root, &revision)?;
                let id = self
                    .draft_task(&mut data, &graph, &owner_id, &task_id)
                    .await?;
                self.notify();
                Reply::DraftTask(id)
            }
            Cmd::EditWork {
                thread_id,
                root,
                owner_id,
                expected_owner,
                revision,
                edit,
            } => {
                v.require_selected(&thread_id)?;
                let mut data = self.data.lock().await;
                v.check_connected()?;
                data.reviewed_tasks(&thread_id, &root, &revision)?;
                data.edit_project_work(store, &root, &owner_id, expected_owner, edit)
                    .await?;
                self.publish_change()
            }
            Cmd::SetTaskBlocker {
                thread_id,
                root,
                task_id,
                blocker_id,
                blocked,
                revision,
            } => {
                v.require_selected(&thread_id)?;
                let mut data = self.data.lock().await;
                v.check_connected()?;
                let graph = data.reviewed_tasks(&thread_id, &root, &revision)?;
                data.set_task_blocker(store, &graph, &task_id, blocker_id, blocked)
                    .await?;
                self.publish_change()
            }
            Cmd::SearchMessages {
                thread_id,
                root,
                query,
            } => {
                v.require_selected(&thread_id)?;
                // Older clients expect a bare list of messages in one working folder.
                let page = self.search_threads(v, root, query, None, None).await?;
                let matches = page
                    .hits
                    .into_iter()
                    .map(|hit| {
                        let tuki_protocol::SearchSource::Message { position } = hit.source else {
                            unreachable!("legacy search only returns messages");
                        };
                        tuki_protocol::MessageMatch {
                            thread_id: hit.thread_id,
                            position,
                            excerpt: hit.excerpt,
                        }
                    })
                    .collect();
                Reply::SearchMessages(matches)
            }
            Cmd::SearchThreads {
                thread_id,
                root,
                query,
                scope,
                cursor,
            } => {
                v.require_selected(&thread_id)?;
                Reply::SearchThreads(
                    self.search_threads(v, root, query, Some(scope), cursor)
                        .await?,
                )
            }
            Cmd::LoadProfile {
                thread_id,
                before_turn,
                turn,
                limit,
            } => Reply::LoadProfile(Box::new(
                self.load_profile(v, thread_id, before_turn, turn, limit)
                    .await?,
            )),
            Cmd::LoadHistory {
                thread_id,
                before,
                all,
            } => {
                if !v.displays(&thread_id) {
                    return Err("Select this conversation first.".into());
                }
                v.previous.load_history(&thread_id, before as usize, all)?;
                self.publish_change()
            }
            Cmd::ReviewContexts => {
                Reply::ContextSync(Box::new(self.unify(unifier::Request::Review).await?))
            }
            Cmd::PreviewImport { revision, id } => Reply::ContextSync(Box::new(
                self.unify(unifier::Request::Preview { revision, id })
                    .await?,
            )),
            Cmd::SyncContexts {
                revision,
                items,
                agents,
                automatic,
            } => Reply::ContextSync(Box::new(
                self.unify(unifier::Request::Sync {
                    revision,
                    items,
                    agents,
                    automatic,
                })
                .await?,
            )),
            Cmd::DisableContextSync { revision } => Reply::ContextSync(Box::new(
                self.unify(unifier::Request::Stop { revision }).await?,
            )),
            Cmd::OpenHomeDraft {
                request_id,
                root,
                draft,
            } => {
                self.open_home_draft(v, request_id, root, draft).await?;
                self.notify();
                Reply::OpenHomeDraft(v.selected.clone())
            }
            Cmd::NewScratch { provider, draft } => {
                self.open_scratch(v, provider, draft).await?;
                self.notify();
                Reply::NewScratch(v.selected.clone())
            }
            Cmd::CreateProject {
                name,
                git,
                appearance,
            } => {
                let appearance = appearance.unwrap_or_default();
                projects::appearance::validate(&appearance)?;
                let folder = projects::managed_folder(&name, git).await?;
                let mut d = self.data.lock().await;
                v.selected = d.open_folder(store, folder, None, appearance).await?;
                self.prepare_selection(&mut d, v, true)?;
                drop(d);
                self.publish_change()
            }
            Cmd::PromoteScratch {
                thread_id,
                name,
                appearance,
            } => {
                self.promote_scratch(
                    &v.selected,
                    &v.connection,
                    &thread_id,
                    &name,
                    appearance.unwrap_or_default(),
                )
                .await?;
                self.publish_change()
            }
            Cmd::LinkFolder {
                thread_id,
                project_id,
                root,
            } => {
                self.link_folder(&v.selected, &thread_id, &project_id, root)
                    .await?;
                self.publish_change()
            }
            Cmd::ProjectResources { project_id, offset } => Reply::ProjectResources(
                self.view_resources(&project_id, offset.unwrap_or_default() as usize, None)
                    .await?
                    .ok_or("Missing project resources.")?,
            ),
            Cmd::DismissResource {
                project_id,
                revision,
            } => {
                self.view_resources(&project_id, 0, Some(revision)).await?;
                Reply::Empty
            }
            Cmd::ProjectContext {
                thread_id,
                project_id,
            } => Reply::ProjectContext(
                self.project_context(&v.selected, &thread_id, &project_id, None)
                    .await?,
            ),
            Cmd::SaveProjectContext {
                thread_id,
                project_id,
                edit,
            } => Reply::SaveProjectContext(
                self.project_context(&v.selected, &thread_id, &project_id, Some(edit))
                    .await?,
            ),
            Cmd::ProjectActions {
                thread_id,
                root,
                tracked_id,
                checkout,
                operation,
            } => {
                let selected = v.selected.clone();
                let source = worktrees::Source {
                    selected: &selected,
                    id: &thread_id,
                    root: &root,
                    tracked_id: tracked_id.as_deref(),
                };
                Reply::ProjectActions(
                    self.project_actions(
                        v,
                        project_actions::Owner {
                            source,
                            checkout: checkout.as_ref(),
                        },
                        operation,
                    )
                    .await?,
                )
            }
            Cmd::TrackRepository {
                thread_id,
                root,
                path,
            } => Reply::TrackRepository(
                self.membership(
                    &v.selected,
                    &thread_id,
                    &root,
                    tracked::Membership::Track(path),
                )
                .await?,
            ),
            Cmd::UntrackRepository {
                thread_id,
                root,
                id,
            } => Reply::UntrackRepository(
                self.membership(
                    &v.selected,
                    &thread_id,
                    &root,
                    tracked::Membership::Untrack(id),
                )
                .await?,
            ),
            Cmd::Contexts {
                thread_id,
                provider,
            } => Reply::Contexts(
                self.contexts(&v.selected, &thread_id, &provider, None)
                    .await?,
            ),
            Cmd::ReadContext {
                thread_id,
                provider,
                id,
            } => Reply::ReadContext(
                self.contexts(&v.selected, &thread_id, &provider, Some(id))
                    .await?,
            ),
            Cmd::DiffReviewers => {
                v.require_local_review()?;
                Reply::DiffReviewers(crate::mcp::review::agents(
                    &self.app,
                    &self.data.lock().await.agents,
                ))
            }
            Cmd::ReviewDiff {
                thread_id,
                destination,
                project,
                reviewer,
                model,
                instructions,
                lines,
            } => {
                v.require_local_review()?;
                v.require_selected(&thread_id)?;
                let mut data = self.data.lock().await;
                let selection = crate::mcp::review::Selection::resolve(
                    &self.app,
                    &data.agents,
                    &reviewer,
                    &model,
                )?;
                let report_id = destination.clone();
                let validate = move |data: &mut crate::runtime::Data| -> Result<()> {
                    let parent = data.thread(&thread_id)?;
                    if parent.meta.workspace != project || parent.meta.fields["archived"] == true {
                        return Err("The review project changed.".into());
                    }
                    let target = data.thread(&destination)?;
                    if target.meta.workspace != project
                        || target.meta.fields["archived"] == true
                        || (destination != thread_id
                            && (target.meta.fields["parentId"] != thread_id
                                || target.meta.fields["sideChat"] != true))
                    {
                        return Err("The review destination changed.".into());
                    }
                    Ok(())
                };
                validate(&mut data)?;
                drop(data);
                let hub = self.clone();
                v.comparison = Some(Box::pin(async move {
                    let (answer, findings) =
                        crate::mcp::review::run(&hub.app, selection, instructions, lines).await?;
                    let mut data = hub.data.lock().await;
                    validate(&mut data)?;
                    let thread = data.thread(&report_id)?;
                    let mut text = format!("Review by {reviewer} ({model})\n{answer}");
                    for finding in &findings {
                        text.push_str(&format!(
                            "\n{}:{} · {} · {}",
                            finding.file,
                            finding.line,
                            serde_json::json!(finding.severity),
                            finding.finding
                        ));
                    }
                    thread.save_review(&hub.store, text).await?;
                    hub.notify();
                    Ok(Reply::ReviewDiff(findings))
                }));
                Reply::Empty
            }
            Cmd::ReviewPublish {
                thread_id,
                tracked_id,
                snapshot,
            } => {
                v.require_selected(&thread_id)?;
                Reply::ReviewPublish(
                    self.review_publish(&thread_id, tracked_id.as_deref(), &snapshot)
                        .await?,
                )
            }
            Cmd::Publish {
                thread_id,
                tracked_id,
                plan,
                ..
            } => {
                v.require_selected(&thread_id)?;
                Reply::Publish(
                    self.publish(&thread_id, tracked_id.as_deref(), *plan)
                        .await?,
                )
            }
            Cmd::ReviewSuggestion {
                thread_id,
                tracked_id,
            } => {
                v.require_selected(&thread_id)?;
                Reply::ReviewSuggestion(
                    self.review_suggestion(&thread_id, tracked_id.as_deref())
                        .await?,
                )
            }
            Cmd::SuggestGit {
                thread_id,
                tracked_id,
                revision,
                kind,
            } => {
                v.require_selected(&thread_id)?;
                let hub = self.clone();
                v.comparison = Some(Box::pin(async move {
                    hub.suggest_git(thread_id, tracked_id, revision, kind)
                        .await
                        .map(Reply::SuggestGit)
                }));
                Reply::Empty
            }
            Cmd::Github {
                tracked_id,
                thread_id,
                repo,
                action,
            } => {
                if v.selected != thread_id {
                    return Err("Select this conversation first.".into());
                }
                if matches!(action, tuki_protocol::GithubAction::Trends { .. }) {
                    let hub = self.clone();
                    v.comparison = Some(Box::pin(async move {
                        hub.github(&thread_id, &repo, action, None, tracked_id.as_deref())
                            .await
                            .map(|value| Reply::Github(Box::new(value)))
                    }));
                    return Ok(Reply::Empty);
                }
                Reply::Github(Box::new(
                    self.github(&thread_id, &repo, action, None, tracked_id.as_deref())
                        .await?,
                ))
            }
            Cmd::DraftIssue { draft } => {
                self.draft_issue(v, draft).await?;
                self.notify();
                Reply::DraftIssue(v.selected.clone())
            }
            Cmd::AnswerAgentMessage {
                thread_id,
                request_id,
                approve,
            } => {
                if thread_id != v.selected {
                    return Err("Select the requesting thread first.".into());
                }
                let mut d = self.data.lock().await;
                v.check_connected()?;
                d.thread(&thread_id)?
                    .answer_agent_message(&request_id, approve)?;
                drop(d);
                self.publish_change()
            }
            Cmd::AnswerGithub {
                thread_id,
                request_id,
                approve,
            } => {
                self.answer_github(&v.selected, &thread_id, &request_id, approve)
                    .await?;
                self.publish_change()
            }
            Cmd::SetWorkspaceTools {
                thread_id,
                revision,
                enabled,
            } => {
                if thread_id != v.selected {
                    return Err("Select this conversation first.".into());
                }
                self.data
                    .lock()
                    .await
                    .thread(&thread_id)?
                    .set_workspace_tools(&revision, enabled)?;
                self.publish_change()
            }
            Cmd::AnswerSecret {
                thread_id,
                request_id,
                value,
            } => {
                agent_tools::secrets::answer(
                    self,
                    &v.selected,
                    &thread_id,
                    &request_id,
                    Some(value),
                )
                .await?;
                self.publish_change()
            }
            Cmd::DeclineSecret {
                thread_id,
                request_id,
            } => {
                agent_tools::secrets::answer(self, &v.selected, &thread_id, &request_id, None)
                    .await?;
                self.publish_change()
            }
            Cmd::GenerateWorkflowKey { target, rotate } => {
                v.require_owner()?;
                Reply::GenerateWorkflowKey(self.generate_workflow_key(target, rotate).await?)
            }
            Cmd::CreateWorkflow { root, definition } => {
                Reply::CreateWorkflow(Box::new(self.save_workflow(root, definition, None).await?))
            }
            Cmd::EditWorkflow { target, definition } => Reply::EditWorkflow(Box::new(
                self.save_workflow(target.root.clone(), definition, Some(target))
                    .await?,
            )),
            Cmd::RunWorkflow { target } => Reply::RunWorkflow(
                self.changed_workflow(target, workflows::Change::Run)
                    .await?,
            ),
            Cmd::SetWorkflowEnabled { target, enabled } => Reply::SetWorkflowEnabled(
                self.changed_workflow(target, workflows::Change::Enable(enabled))
                    .await?,
            ),
            Cmd::AnswerWorkflow {
                target,
                run_id,
                step_id,
                approve,
            } => Reply::AnswerWorkflow(
                self.changed_workflow(
                    target,
                    workflows::Change::Answer {
                        run_id,
                        step_id,
                        approve,
                    },
                )
                .await?,
            ),
            Cmd::CancelWorkflow { target, run_id } => Reply::CancelWorkflow(
                self.changed_workflow(target, workflows::Change::Cancel(run_id))
                    .await?,
            ),
            Cmd::DeleteWorkflow {
                target,
                discard_pending,
            } => {
                self.workflow(target, workflows::Change::Delete(discard_pending))
                    .await?;
                Reply::Empty
            }
            Cmd::AcknowledgeSchedule { id, revision } => Reply::AcknowledgeSchedule(
                self.changed_schedule(schedules::Change::Acknowledge(id, revision))
                    .await?,
            ),
            Cmd::CreateSchedule { spec } => Reply::CreateSchedule(
                self.changed_schedule(schedules::Change::Create(spec))
                    .await?,
            ),
            Cmd::UpdateSchedule { id, revision, spec } => Reply::UpdateSchedule(
                self.changed_schedule(schedules::Change::Update(id, revision, spec))
                    .await?,
            ),
            Cmd::SetScheduleEnabled {
                id,
                revision,
                enabled,
            } => Reply::SetScheduleEnabled(
                self.changed_schedule(schedules::Change::Enable(id, revision, enabled))
                    .await?,
            ),
            Cmd::RunSchedule { id, revision } => Reply::RunSchedule(
                self.changed_schedule(schedules::Change::Run(id, revision))
                    .await?,
            ),
            Cmd::DeleteSchedule { id, revision } => {
                self.schedule(None, schedules::Change::Delete(id, revision))
                    .await?;
                Reply::Empty
            }
            Cmd::Terminal { command } => Reply::Terminal(v.terminal(self, command).await?),
            Cmd::PreloadModels {
                thread_id,
                provider,
            } => {
                if v.selected != thread_id {
                    return Err("Select this thread first.".into());
                }
                self.preload_models(&thread_id, provider).await?;
                Reply::Empty
            }
            Cmd::SessionOptions {
                thread_id,
                target,
                handoff_position,
                directories,
            } => {
                if v.selected != thread_id {
                    return Err("Select this thread first.".into());
                }
                Reply::SessionOptions(
                    self.session_options(&thread_id, &target, handoff_position, directories)
                        .await?,
                )
            }
            Cmd::Account { input, operation } => {
                Reply::Account(terminal::account(self, v, &input, operation).await?)
            }
            Cmd::Usage { start } => Reply::Usage(store.run(Usage { start }).await?),
            Cmd::Browser => Reply::Browser(format!(
                "{}/browser?token={}",
                self.origin.replacen("http", "ws", 1),
                self.token
            )),
            Cmd::Visual { html } => {
                // A 2 MiB visual plus the client's inline link handler.
                if html.len() > crate::browser::MAX_HTML + 1024 {
                    return Err("Preview too large".into());
                }
                let id = uuid();
                self.visuals.lock().await.insert(id.clone(), html);
                v.visuals.push(id.clone());
                Reply::Visual(format!("/visual/{id}"))
            }
            Cmd::ReleaseVisual { url } => {
                let id = url.trim_start_matches("/visual/");
                if v.visuals.iter().any(|key| key == id) {
                    self.visuals.lock().await.remove(id);
                    v.visuals.retain(|key| key != id);
                }
                Reply::Empty
            }
            Cmd::Release { id } => {
                v.logins.retain(|_, l| l.account != id);
                if let Some(pending) = v.account.take_if(|p| p.input["id"] == id) {
                    pending.session.close().await;
                }
                Reply::Empty
            }
            Cmd::PrepareDraftWorktree {
                thread_id,
                root,
                draft_revision,
                branch,
                review,
            } => {
                v.require_selected(&thread_id)?;
                let checkout = self
                    .prepare_draft_worktree((&*v).into(), &root, draft_revision, branch, review)
                    .await?;
                self.notify();
                Reply::PrepareDraftWorktree(checkout)
            }
            Cmd::Worktrees {
                thread_id,
                root,
                tracked_id,
            } => Reply::Worktrees(
                self.list_worktrees(v.worktree_source(&thread_id, &root, tracked_id.as_deref()))
                    .await?,
            ),
            Cmd::CreateWorktree {
                thread_id,
                root,
                tracked_id,
                branch,
                base,
                mode,
            } => {
                let source = v.worktree_source(&thread_id, &root, tracked_id.as_deref());
                v.selected = self.create_worktree(source, &branch, base, mode).await?;
                self.notify();
                Reply::CreateWorktree(v.selected.clone())
            }
            Cmd::OpenWorktree {
                thread_id,
                root,
                tracked_id,
                target,
            } => {
                let source = v.worktree_source(&thread_id, &root, tracked_id.as_deref());
                v.selected = self.open_worktree(source, target).await?;
                self.publish_change()
            }
            Cmd::RemoveWorktree {
                thread_id,
                root,
                tracked_id,
                target,
            } => {
                let source = v.worktree_source(&thread_id, &root, tracked_id.as_deref());
                self.remove_worktree(source, target).await?;
                self.publish_change()
            }
            Cmd::CodeCheckpoints {
                thread_id,
                root,
                action,
            } => Reply::CodeCheckpoints(
                workspace::checkpoints::command(self, v, &thread_id, root, action).await?,
            ),
            Cmd::CancelGit { .. } => return Err("This Git operation is no longer running.".into()),
            Cmd::File { root, action } => {
                Reply::File(workspace::file_action(self, v, &root, action).await?)
            }
            Cmd::SaveDocument {
                root,
                path,
                expected,
                text,
            } => {
                workspace::save_document(self, v, root, path, expected, text).await?;
                Reply::Empty
            }
            Cmd::Query {
                root,
                query,
                target,
            } => {
                if query.is_diff() {
                    self.data.lock().await.check_project(&root)?;
                }
                self.validate_target(&v.selected, &root, target.as_ref())
                    .await?;
                Reply::Query(Box::new(workspace::query(self, v, &root, query).await?))
            }
            Cmd::Git {
                root,
                action,
                target,
            } => {
                self.data.lock().await.check_project(&root)?;
                self.validate_target(&v.selected, &root, target.as_ref())
                    .await?;
                let result = workspace::apply_git(self, v, &root, action, target.as_ref()).await?;
                if result.is_none() {
                    self.data
                        .lock()
                        .await
                        .git_revisions
                        .insert(root, crate::runtime::uuid());
                    self.notify();
                }
                Reply::Git(result)
            }
            Cmd::Repository {
                root,
                action,
                target,
            } => {
                self.data.lock().await.check_project(&root)?;
                self.validate_target(&v.selected, &root, target.as_ref())
                    .await?;
                Reply::Repository(
                    workspace::repository(self, &root, action, target.as_ref()).await?,
                )
            }
            Cmd::ReviewIdleAgents => {
                v.require_owner()?;
                let (review, reply) = self.data.lock().await.review_idle_agents();
                v.idle_review = Some(review);
                Reply::ReviewIdleAgents(reply)
            }
            Cmd::DisconnectIdleAgents { revision } => {
                v.require_owner()?;
                self.data
                    .lock()
                    .await
                    .disconnect_idle_agents(v.idle_review.take(), &revision)?;
                self.publish_change()
            }
            Cmd::Imported { source } => {
                v.require_owner()?;
                Reply::Imported(serde_json::from_value(
                    store.run(Imported { source }).await?,
                )?)
            }
            Cmd::MarkImported { source } => {
                v.require_owner()?;
                store.run(MarkImported { source }).await?;
                Reply::Empty
            }
            Cmd::SetProjectSnooze {
                project_id,
                revision,
                change,
            } => {
                v.require_local_review()?;
                self.data
                    .lock()
                    .await
                    .set_project_snooze(store, &project_id, &revision, change)
                    .await?;
                self.publish_change()
            }
            Cmd::RemoveProject {
                project_id,
                revision,
            } => {
                self.remove_project(&project_id, &revision, Arc::downgrade(&v.connection))
                    .await?;
                self.publish_change()
            }
            Cmd::AddRoot { root, provider } => {
                self.add_root(v, root, provider).await?;
                self.publish_change()
            }
            Cmd::Ping => Reply::Empty,
            Cmd::Projects => Reply::Projects(self.project_list(Some(&v.selected)).await),
            Cmd::Agents => Reply::Agents(self.data.lock().await.installed()),
            Cmd::Preferences { changes } => {
                self.update_preferences(v, changes).await?;
                self.publish_change()
            }
            Cmd::ReviewAgentSetting { id, undo } => {
                let mut d = self.data.lock().await;
                v.check_connected()?;
                let prefs = d.review_agent_setting(&id, undo)?;
                d.save_preferences(store, prefs).await?;
                drop(d);
                self.publish_change()
            }
            Cmd::ResetPreferences => {
                self.reset_preferences().await?;
                self.publish_change()
            }
            Cmd::SetProjectDisplay {
                appearance,
                project_id,
                title,
                icon,
            } => {
                self.data
                    .lock()
                    .await
                    .change_project_display(store, &project_id, title, icon, appearance)
                    .await?;
                self.publish_change()
            }
            Cmd::PinPhrase { content } => {
                self.data.lock().await.pin_phrase(store, content).await?;
                self.publish_change()
            }
            Cmd::EditPhrase {
                id,
                revision,
                content,
            } => {
                let mut d = self.data.lock().await;
                d.edit_phrase(store, &id, &revision, content).await?;
                drop(d);
                self.publish_change()
            }
            Cmd::UnpinPhrase { id, revision } => {
                let mut d = self.data.lock().await;
                d.unpin_phrase(store, &id, &revision).await?;
                drop(d);
                self.publish_change()
            }
            Cmd::ClearAccessDefault { provider, revision } => {
                v.require_local_review()?;
                let mut d = self.data.lock().await;
                let mut prefs = d.preferences.clone();
                if prefs["accessDefaults"][&provider]["revision"] != revision {
                    return Err("The saved access mode changed. Review it again.".into());
                }
                if let Some(map) = prefs["accessDefaults"].as_object_mut() {
                    map.remove(&provider);
                }
                d.save_preferences(store, prefs).await?;
                drop(d);
                self.publish_change()
            }
            Cmd::SetThreadDefaults {
                root,
                expected,
                defaults,
            } => {
                self.data
                    .lock()
                    .await
                    .change_thread_defaults(store, root, expected, defaults)
                    .await?;
                self.publish_change()
            }
            Cmd::SetProjectProvider {
                root,
                provider,
                model,
            } => {
                self.data
                    .lock()
                    .await
                    .change_project_provider(store, root, Some(provider), model)
                    .await?;
                self.publish_change()
            }
            Cmd::ClearProjectProvider { root } => {
                self.data
                    .lock()
                    .await
                    .change_project_provider(store, root, None, None)
                    .await?;
                self.publish_change()
            }
            Cmd::NewSideChat {
                parent_id,
                handoff_position,
                draft,
                command,
            } => {
                let id = self
                    .new_side_chat(v, &parent_id, handoff_position, draft, command)
                    .await?;
                self.notify();
                Reply::NewSideChat(id)
            }
            Cmd::MarkAllRead { revisions } => {
                let mut data = self.data.lock().await;
                v.check_connected()?;
                data.mark_all_read(store, revisions).await?;
                drop(data);
                self.publish_change()
            }
            Cmd::VisibleThreads {
                main,
                side,
                other_side,
                focused,
            } => {
                let mut d = self.data.lock().await;
                v.check_connected()?;
                let connection = Arc::downgrade(&v.connection);
                d.visible
                    .retain(|(other, _, _)| other.strong_count() > 0 && !other.ptr_eq(&connection));
                let mut visible = Vec::new();
                // A delayed report must never mark another selection as read.
                for id in main
                    .filter(|id| id == &v.selected)
                    .into_iter()
                    .chain(side.filter(|id| Some(id) == v.watching[0].as_ref()))
                    .chain(other_side.filter(|id| Some(id) == v.watching[1].as_ref()))
                {
                    let Some(t) = d.threads.get_mut(&id) else {
                        continue;
                    };
                    if t.meta.fields["unread"] == true && t.meta.fields["manualUnread"] != true {
                        t.set_flag(store, "unread", false).await?;
                        self.notify();
                    }
                    visible.push(id);
                }
                if !visible.is_empty() {
                    d.visible.push((
                        connection,
                        visible,
                        v.role.phone().is_none() && focused == Some(true),
                    ));
                }
                Reply::Empty
            }
            Cmd::WatchThread {
                thread_id,
                other_thread_id,
            } => {
                if other_thread_id.is_some()
                    && (thread_id.is_none() || thread_id == other_thread_id)
                {
                    return Err("Choose two different conversations.".into());
                }
                let watching = [thread_id, other_thread_id];
                let mut d = self.data.lock().await;
                v.check_connected()?;
                // Validate both targets before changing either subscription or marking a chat read.
                for id in watching.iter().flatten() {
                    let t = d.thread(id)?;
                    if t.composer.is_some() {
                        return Err("This draft belongs to another viewer.".into());
                    }
                    if t.meta.fields["archived"] == true || id == &v.selected {
                        return Err(
                            "Cannot open this thread beside itself or while archived.".into()
                        );
                    }
                }
                for id in watching.iter().flatten() {
                    let t = d.thread(id)?;
                    if t.meta.fields["unread"] == true && t.meta.fields["manualUnread"] != true {
                        t.set_flag(store, "unread", false).await?;
                    }
                }
                v.watching = watching;
                drop(d);
                self.publish_change()
            }
            Cmd::DiscardUnusedSideChat { thread_id } => {
                self.discard_unused_side_chat(v, &thread_id).await?;
                self.publish_change()
            }
            Cmd::LaunchSuggestion {
                thread_id,
                suggestion,
            } => {
                if v.selected != thread_id {
                    return Err("Select the original conversation first.".into());
                }
                Reply::LaunchSuggestion(self.launch_suggestion(v, suggestion).await?)
            }
            Cmd::NewThread {
                root,
                provider,
                draft,
                parent_id,
            } => {
                self.require_folder(&root).await?;
                let mut d = self.data.lock().await;
                v.check_connected()?;
                self.open_thread(&mut d, v, root, provider, draft, parent_id)
                    .await?;
                self.notify();
                Reply::NewThread(v.selected.clone())
            }
            Cmd::ContinueThread {
                parent_id,
                provider,
                handoff_position,
            } => {
                self.continue_thread(v, parent_id, provider, handoff_position)
                    .await?;
                self.publish_change()
            }
            Cmd::Enable {
                id,
                revision,
                enabled,
            } => Reply::Enable(self.enable_agent(id, revision, enabled).await?),
            Cmd::SaveAgent {
                id,
                agent,
                revision,
            } => {
                v.require_owner()?;
                Reply::SaveAgent(self.install_agent(id, revision, agent).await?)
            }
            Cmd::UninstallAgent { id, revision } => {
                v.require_owner()?;
                Reply::UninstallAgent(self.uninstall_agent(id, revision).await?)
            }
            Cmd::CleanAgentFiles => {
                v.require_owner()?;
                Reply::CleanAgentFiles(self.clean_agent_files().await?)
            }
            Cmd::AgentAccounts => Reply::AgentAccounts(self.data.lock().await.account_status()),
            Cmd::AddAgentAccount {
                agent,
                name,
                folder,
                preview,
            } => {
                v.require_owner()?;
                Reply::AddAgentAccount(
                    self.add_agent_account(agent, name, folder, preview == Some(true))
                        .await?,
                )
            }
            Cmd::RenameAgentAccount { id, revision, name } => {
                v.require_owner()?;
                self.rename_agent_account(id, revision, name).await?;
                Reply::Empty
            }
            Cmd::RemoveAgentAccount {
                id,
                revision,
                delete_folder,
            } => {
                v.require_owner()?;
                self.remove_agent_account(id, revision, delete_folder)
                    .await?;
                Reply::Empty
            }
            Cmd::ImportPreferences { value } => {
                v.require_owner()?;
                self.import_preferences(value).await?;
                self.publish_change()
            }
            Cmd::ImportThread { data } => {
                v.require_owner()?;
                self.import_thread(data).await?;
                self.publish_change()
            }
            Cmd::Thread {
                thread_id,
                handoff_position,
                action,
            } => {
                let private_upload = matches!(
                    action,
                    tuki_protocol::ThreadAction::UploadChunk { .. }
                        | tuki_protocol::ThreadAction::CancelUpload { .. }
                );
                self.thread_command(v, thread_id, handoff_position, action)
                    .await?;
                if private_upload {
                    Reply::Empty
                } else {
                    self.publish_change()
                }
            }
        };
        Ok(reply)
    }
}
