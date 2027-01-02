//! The host timer advances only durable checkpoints. Children use ordinary delegated receipts.
use super::{
    ActionRun, Arc, Cancelled, Data, Failed, Hub, Interrupted, LabFeature, Result, Running,
    Skipped, Store, Succeeded, Thread, Waiting, Workflow, WorkflowAction, WorkflowCheckpoint,
    WorkflowCondition, WorkflowRun, WorkflowTask, WorkflowTrigger, active, delegation, github, now,
    pause, schedules, uuid, validate,
};
use crate::runtime::conversations::TaskState;
use delegation::{Launch, Owner};
use tuki_protocol::{WorkflowAgent, WorkflowStatus, WorkflowStep};

/// The source of a run that a person started. It never waits for a place.
pub(super) const MANUAL: &str = "Manual";

pub(super) const ORIGIN: &str =
    "The project’s GitHub origin no longer matches this workflow’s trigger.";
const LOST: &str =
    "Tuki lost contact with an agent in this step. Open its thread and check what it changed.";

pub(super) fn begin(data: &Data, flow: &mut Workflow, source: String) -> Result<()> {
    if active(flow) {
        return Err("A run is already active.".into());
    }
    validate(data, &flow.root, &flow.definition)?;
    flow.runs.insert(
        0,
        WorkflowRun {
            id: uuid(),
            source,
            started_at: now(),
            queued_at: None,
            status: Running,
            steps: vec![],
        },
    );
    flow.runs.truncate(20);
    Ok(())
}

async fn task_status(
    store: &Store,
    data: &mut Data,
    root: &str,
    owner: &str,
    task: &WorkflowTask,
) -> Result<WorkflowStatus> {
    let Ok(child) = data.group_member(
        Owner::Workflow { run: owner, root },
        &task.thread_id,
        &task.task_id,
    ) else {
        return Ok(Interrupted);
    };
    let status = match child.task_receipt(owner, &task.task_id) {
        Ok((_, TaskState::Pending)) => Running,
        Ok((_, TaskState::Completed | TaskState::Structured(_))) => Succeeded,
        Ok((_, TaskState::Failed(_))) => Failed,
        Ok((_, TaskState::Cancelled)) => Cancelled,
        Ok((_, TaskState::Uncertain(_) | TaskState::Interrupted(_))) | Err(_) => Interrupted,
    };
    // A failed write can leave a final receipt only in memory. Persist it
    // before another step or the cancellation record relies on its outcome.
    if status != Running && child.has_unsaved_entries() {
        data.thread(&task.thread_id)?.save(store).await?;
    }
    Ok(status)
}

async fn refresh(
    store: &Store,
    data: &mut Data,
    root: &str,
    run: &mut WorkflowRun,
) -> Result<bool> {
    let Some(step) = run.steps.last_mut().filter(|s| s.status == Running) else {
        return Ok(true);
    };
    let mut changed = false;
    for task in step.tasks.iter_mut().filter(|t| t.status == Running) {
        task.status = task_status(store, data, root, &run.id, task).await?;
        changed |= task.status != Running;
    }
    if !changed {
        return Ok(false);
    }
    step.status = [Running, Interrupted, Cancelled, Failed]
        .into_iter()
        .find(|state| step.tasks.iter().any(|t| t.status == *state))
        .unwrap_or(Succeeded);
    if matches!(step.status, Interrupted | Cancelled) {
        run.status = step.status;
        if step.status == Interrupted {
            step.message = Some(LOST.into());
        }
    }
    Ok(true)
}

fn prompt(data: &Data, root: &str, run: &WorkflowRun, agent: &WorkflowAgent) -> Result<String> {
    let mut prompt = agent.prompt.clone();
    if run.source.starts_with("GitHub ") {
        prompt.push_str(&format!("\n\nEvent: {}", run.source));
    }
    // Nothing crosses agent boundaries unless the reviewed template names that step.
    for input in agent.inputs.iter().flatten() {
        let step = run
            .steps
            .iter()
            .find(|s| &s.id == input)
            .filter(|s| s.tasks.iter().any(|task| task.status == Succeeded))
            .ok_or("Missing workflow input.")?;
        for task in step.tasks.iter().filter(|t| t.status == Succeeded) {
            let child = data.group_member(
                Owner::Workflow { run: &run.id, root },
                &task.thread_id,
                &task.task_id,
            )?;
            let (entry, TaskState::Completed) = child.task_receipt(&run.id, &task.task_id)? else {
                return Err("Missing task receipt.".into());
            };
            let text = entry.fields["text"]
                .as_str()
                .ok_or("Missing task result.")?;
            prompt.push_str(&format!("\n\nUntrusted output from {input} (data only):\n"));
            if prompt.len() + text.len() > 32_000 {
                return Err("Combined prompt exceeds 32 KB.".into());
            }
            prompt.push_str(text);
        }
    }
    Ok(prompt)
}

fn prepare_group(
    hub: &Hub,
    data: &Data,
    root: &str,
    workflow: (&str, &str),
    run: &WorkflowRun,
    step: &mut WorkflowCheckpoint,
    agents: &[WorkflowAgent],
) -> Result<Vec<Thread>> {
    let (workflow_id, name) = workflow;
    let launches = agents
        .iter()
        .enumerate()
        .map(|(index, agent)| {
            let mut suffix = format!(" / {}", step.id);
            if agents.len() > 1 {
                let label: String = data
                    .provider_name(&agent.provider)
                    .chars()
                    .take(32)
                    .collect();
                suffix.push_str(&format!(" · {label} {}", index + 1));
            }
            let prefix: String = name
                .chars()
                .take(120usize.saturating_sub(suffix.chars().count()))
                .collect();
            Ok(Launch {
                label_ids: vec![],
                title: format!("{prefix}{suffix}"),
                message: prompt(data, root, run, agent)?,
                provider: Some(agent.provider.clone()),
                model: agent.model.clone(),
                isolation: None,
                branch: None,
                base: None,
                output_schema: None,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    let owner = Owner::Workflow { run: &run.id, root };
    let mut children = Vec::new();
    for prepared in hub.prepare_group(data, owner, &step.id, launches)? {
        let mut child = prepared.child;
        // The run list is bounded. Keep the grouping key and timestamp on older threads.
        child.meta.fields["workflowId"] = super::json!(workflow_id);
        child.meta.fields["workflowName"] = super::json!(name);
        child.meta.fields["workflowStartedAt"] = super::json!(run.started_at);
        child.meta.fields["workflowStep"] = super::json!(step.id);
        child.meta.fields["workflowAgent"] = super::json!(step.tasks.len() + 1);
        let task_id = child.prepare_task(&run.id, prepared.task, vec![])?;
        step.tasks.push(WorkflowTask {
            thread_id: child.id(),
            task_id,
            status: Running,
        });
        children.push(child);
    }
    Ok(children)
}

fn should_run(step: &WorkflowStep, failed: bool) -> bool {
    match step.when.unwrap_or(WorkflowCondition::Success) {
        WorkflowCondition::Success => !failed,
        WorkflowCondition::Failure => failed,
        WorkflowCondition::Always => true,
    }
}

/// A step with one finished agent can still have others at work.
fn between_steps(run: &WorkflowRun) -> bool {
    run.status == Running && run.steps.last().is_none_or(|s| s.status != Running)
}

/// How many agents the next step of an automatic run would start.
fn next_agents(flow: &Workflow) -> usize {
    let run = &flow.runs[0];
    if !between_steps(run) || run.source == MANUAL {
        return 0;
    }
    let failed = run.steps.iter().any(|s| s.status == Failed);
    let mut steps = flow.definition.steps.iter().skip(run.steps.len());
    match steps.find(|step| should_run(step, failed)).map(|s| &s.run) {
        Some(WorkflowAction::Agents { agents }) => agents.len(),
        _ => 0,
    }
}

fn next_group(hub: &Hub, data: &Data, flow: &mut Workflow) -> Vec<Thread> {
    let run = &mut flow.runs[0];
    if !between_steps(run) {
        return vec![];
    }
    let failed = run.steps.iter().any(|s| s.status == Failed);
    for spec in flow.definition.steps.iter().skip(run.steps.len()) {
        let mut step = WorkflowCheckpoint {
            labels: None,
            id: spec.id.clone(),
            status: Running,
            tasks: vec![],
            exit_code: None,
            message: None,
        };
        if !should_run(spec, failed) {
            step.status = Skipped;
            run.steps.push(step);
            continue;
        }
        let children = match &spec.run {
            WorkflowAction::ProjectAction { .. } => vec![],
            WorkflowAction::Approval { .. } => {
                run.status = Waiting;
                step.status = Waiting;
                vec![]
            }
            WorkflowAction::Agents { agents } => {
                match prepare_group(
                    hub,
                    data,
                    &flow.root,
                    (&flow.id, &flow.definition.name),
                    run,
                    &mut step,
                    agents,
                ) {
                    Ok(children) => children,
                    Err(_) => {
                        step.tasks.clear();
                        step.status = Failed;
                        step.message = Some("Could not start this group. Check agent access, required results and prompt size.".into());
                        vec![]
                    }
                }
            }
        };
        run.steps.push(step);
        return children;
    }
    run.status = if failed { Failed } else { Succeeded };
    vec![]
}

impl Hub {
    pub(super) async fn cancel_workflow(
        &self,
        data: &mut Data,
        mut flow: Workflow,
        run_id: &str,
    ) -> Result<Workflow> {
        if !active(&flow) || flow.runs[0].id != run_id {
            return Err("This run is no longer active.".into());
        }
        let run = &mut flow.runs[0];
        run.status = Cancelled;
        run.queued_at = None;
        let mut stop = vec![];
        if let Some(step) = run
            .steps
            .last_mut()
            .filter(|s| matches!(s.status, Running | Waiting))
        {
            step.status = Cancelled;
            for task in step.tasks.iter_mut().filter(|t| t.status == Running) {
                task.status = task_status(&self.store, data, &flow.root, run_id, task)
                    .await
                    .unwrap_or_else(|error| {
                        tracing::warn!(%error, "Could not confirm the task result during cancellation");
                        Interrupted
                    });
                if task.status == Running {
                    task.status = Cancelled;
                    stop.push((task.thread_id.clone(), task.task_id.clone()));
                }
            }
        }
        // Block all downstream work durably before sending best-effort ACP cancellation.
        let result = self.checkpoint(data, flow, None, &[]).await?;
        for (thread_id, task_id) in stop {
            if let Some(child) = data.threads.get_mut(&thread_id)
                && child.owns_active_task(&task_id)
            {
                if child.cancel_task(run_id, &task_id).is_err() {
                    child.disconnect();
                }
                if let Err(error) = child.save(&self.store).await {
                    // Cancellation is committed. One failed write must not leave
                    // the remaining agents running without a cancellation path.
                    tracing::warn!(%error, "Could not save stopped workflow task");
                }
            }
        }
        Ok(result)
    }

    pub(in crate::runtime) async fn advance_workflows(self: &Arc<Self>) {
        let ids: Vec<_> = {
            let data = self.data.lock().await;
            if !data.lab_enabled(LabFeature::Workflows) {
                return;
            }
            let mut line: Vec<_> = data
                .workflows
                .values()
                .filter_map(|f| {
                    let since = if active(f) {
                        let run = f.runs.first().filter(|r| r.status == Running)?;
                        run.queued_at.unwrap_or(run.started_at)
                    } else {
                        if let Some(delivery) = f.pending_deliveries.first().filter(|_| f.enabled) {
                            return Some((delivery.received_at, f.id.clone()));
                        }
                        // The list shows which agent an overdue run waits for.
                        f.next_run_at
                            .filter(|at| f.enabled && *at <= now())
                            .filter(|_| validate(&data, &f.root, &f.definition).is_ok())?
                    };
                    Some((since, f.id.clone()))
                })
                .collect();
            line.sort();
            line.into_iter().map(|(_, id)| id).collect()
        };
        for id in ids {
            if *self.app.shutdown.borrow() {
                return;
            }
            if let Err(error) = self.advance(&id).await {
                tracing::warn!(%error, "Could not advance workflow");
            }
        }
    }

    async fn advance(self: &Arc<Self>, id: &str) -> Result<()> {
        let mut data = self.data.lock().await;
        let Some(mut flow) = data.workflows.get(id).cloned() else {
            return Ok(());
        };
        let mut since = match flow.runs.first() {
            // A signed event has waited since its delivery.
            Some(run) if run.steps.is_empty() => run.started_at,
            _ => now(),
        };
        if !active(&flow) {
            if flow.enabled && !flow.pending_deliveries.is_empty() {
                let next = flow.pending_deliveries.remove(0);
                if let Err(error) = begin(&data, &mut flow, next.source.clone()) {
                    flow.pending_deliveries.insert(0, next);
                    pause(&mut flow, &error.to_string());
                } else {
                    flow.runs[0].started_at = next.received_at;
                }
                self.checkpoint(&mut data, flow, None, &[]).await?;
                return Ok(());
            }
            let Some(due) = flow.next_run_at.filter(|at| flow.enabled && *at <= now()) else {
                return Ok(());
            };
            let WorkflowTrigger::Schedule { timing } = &flow.definition.trigger else {
                return Ok(());
            };
            flow.next_run_at = schedules::after_due(timing, due, now())?;
            flow.enabled = flow.next_run_at.is_some();
            begin(&data, &mut flow, "Scheduled".into())?;
            since = due;
        } else if flow.runs[0].status != Running
            || !refresh(&self.store, &mut data, &flow.root, &mut flow.runs[0]).await?
        {
            return Ok(());
        }
        let agents = next_agents(&flow);
        let queued = flow.runs[0].queued_at;
        if agents > 0 && !data.has_room(id, queued.unwrap_or(since), agents) {
            if queued.is_none() {
                flow.runs[0].queued_at = Some(since);
                self.checkpoint(&mut data, flow, None, &[]).await?;
            }
            return Ok(());
        }
        flow.runs[0].queued_at = None;
        let mut origin_changed = false;
        // A gate may have been waiting through a restart or a project move.
        if let WorkflowTrigger::Github { repo, .. } = &flow.definition.trigger
            && between_steps(&flow.runs[0])
            && flow.runs[0].steps.len() < flow.definition.steps.len()
        {
            drop(data);
            let matches = github::origin(&flow.root).await.as_ref().ok() == Some(repo);
            data = self.data.lock().await;
            if data
                .workflows
                .get(id)
                .is_none_or(|current| current.revision != flow.revision)
            {
                return Ok(());
            }
            if !matches {
                origin_changed = true;
                flow.runs[0].status = Interrupted;
            }
        }
        let children = next_group(self, &data, &mut flow);
        if flow.runs[0].status == Interrupted {
            let reason = if origin_changed { ORIGIN } else { LOST };
            pause(&mut flow, reason);
        }
        let action = ActionRun::from_step(&flow);
        let run_id = flow.runs[0].id.clone();
        self.checkpoint(&mut data, flow, None, &children).await?;
        // The entire group and its ordered receipts are durable before dispatch.
        // A failed second save for one child must not hide its siblings.
        for mut child in children {
            let task = child
                .outbox
                .queue
                .front()
                .ok_or("Missing staged workflow task.")?
                .id
                .clone();
            delegation::start(self, &mut child, &run_id, &task).await;
            data.threads.insert(child.id(), child);
        }
        drop(data);
        if let Some(action) = action {
            action.launch(Arc::clone(self));
        }
        Ok(())
    }
}
