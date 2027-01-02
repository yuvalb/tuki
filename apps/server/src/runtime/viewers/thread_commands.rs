use crate::runtime::conversations::undo::Undo;
use crate::runtime::{
    Arc, Hub, Result, Thread, Value, Viewer, agent_tools, history, json, projects,
};
use tuki_protocol::{ClientMessage as Msg, ThreadAction};
impl Thread {
    fn require_listing(&self, viewer: &Viewer, listing_id: &str) -> Result<()> {
        if viewer.selected != self.meta.id {
            return Err("Select this thread first.".into());
        }
        if self.chat.fields["listing"]["requestId"] != listing_id {
            return Err("Refresh the session list before using this page.".into());
        }
        Ok(())
    }

    fn require_listed_session(
        &self,
        viewer: &Viewer,
        listing_id: &str,
        session_id: &str,
    ) -> Result<&Value> {
        self.require_listing(viewer, listing_id)?;
        self.listed_session(session_id)
            .ok_or_else(|| "Refresh the session list before using this session.".into())
    }

    fn references_session(&self, provider: &str, session_id: &str) -> bool {
        self.meta.provider == provider
            && (self.meta.fields["sessionId"] == session_id
                || self.meta.fields["pendingSession"]["sessionId"] == session_id)
    }

    // A pending fork protects its source from deletion but opens a different conversation.
    fn local_session_id(&self) -> Option<&str> {
        let pending = &self.meta.fields["pendingSession"];
        if pending["type"] == "import" {
            pending["sessionId"].as_str()
        } else {
            self.meta.fields["sessionId"].as_str()
        }
    }
}

impl Hub {
    pub(super) async fn thread_command(
        self: &Arc<Self>,
        v: &mut Viewer,
        id: String,
        handoff_position: Option<i64>,
        action: ThreadAction,
    ) -> Result<()> {
        use ThreadAction::*;
        if let CancelUpload { upload_id } = action {
            v.uploads.cancel(&upload_id);
            return Ok(());
        }
        let store = &self.store;
        if matches!(
            action,
            SetDraft { .. } | DiscardDraft { .. } | UndoThreadAction { .. }
        ) {
            v.saved_drafts.remove(&id);
        }
        if matches!(
            action,
            Connect
                | UseCurrentCheckout { .. }
                | Submit { .. }
                | SendIndependent { .. }
                | SendAttachments { .. }
                | Steer { .. }
                | SteerQueued { .. }
                | Handoff { .. }
                | ForkThread { .. }
                | ForkFromHere { .. }
                | ImportSession { .. }
                | ResumeQueue { .. }
                | ResumeQuota { .. }
                | ResumeInterrupted { .. }
                | RetryPrompt { .. }
                | ContinueTask { .. }
        ) {
            self.require_thread_folder(&id).await?;
        }
        let mut d = if let AppendDiffComments {
            tracked_id: Some(tracked),
            ..
        }
        | SendIndependent {
            tracked_id: Some(tracked),
            ..
        } = &action
        {
            self.tracked_draft(&v.selected, &id, tracked).await?
        } else if let SetOrganization {
            state: tuki_protocol::ThreadOrganization::Settled,
            review,
            ..
        } = &action
        {
            let (data, impact) = self
                .settlement(&id, v.role.phone().is_some_and(|g| g.workspace()))
                .await?;
            let current = impact.settlement.ok_or("Review this thread first.")?;
            if (current.needs_review || review.is_some())
                && review.as_ref() != Some(&current.revision)
            {
                return Err("Work changed or needs attention. Review this thread again.".into());
            }
            data
        } else {
            self.data.lock().await
        };
        v.check_connected()?;
        if let ChangeProvider { provider } = &action {
            agent_tools::validate_provider(&d, provider)?;
            d.check_provider_change(&id)?;
        }
        if matches!(
            action,
            Connect
                | UseCurrentCheckout { .. }
                | Submit { .. }
                | Steer { .. }
                | SteerQueued { .. }
                | SendIndependent { .. }
        ) && let Some(thread) = d.threads.get(&id)
        {
            agent_tools::validate_provider(&d, &thread.meta.provider)?;
        }
        if let Handoff { provider, .. } | SelectModel { provider, .. } = &action {
            if !self.available_provider(&d, provider) {
                return Err("Enable the target agent in Settings before handing off.".into());
            }
            if !matches!(action, SelectModel { ref from, .. } if from == provider) {
                d.check_provider_change(&id)?;
            }
        }
        if let DeleteSession { session_id, .. }
        | ArchiveSession { session_id, .. }
        | ImportSession { session_id, .. } = &action
        {
            let source = d.threads.get(&id).ok_or("Unknown thread")?;
            if d.threads.values().any(|t| {
                t.meta.provider == source.meta.provider
                    && t.chat.pending_session_changes.contains(session_id)
            }) {
                return Err("A session change is in progress.".into());
            }
        }
        if let DeleteSession {
            listing_id,
            session_id,
        }
        | ArchiveSession {
            listing_id,
            session_id,
            ..
        } = &action
        {
            let source = d.threads.get(&id).ok_or("Unknown thread")?;
            source.require_listed_session(v, listing_id, session_id)?;
            let required = if matches!(action, DeleteSession { .. }) {
                "canDelete"
            } else {
                "canArchive"
            };
            if source.chat.fields["listing"][required] != true {
                return Err("This agent cannot make that session change.".into());
            }
            // Another viewer can import the target after the agent returned its page.
            if d.threads
                .values()
                .any(|t| t.references_session(&source.meta.provider, session_id))
            {
                return Err("This agent session belongs to a local thread.".into());
            }
        }
        if let SetSetup { target, .. } | ClearSetup { target } = &action {
            let t = d.threads.get(&id).ok_or("Unknown thread")?;
            t.check_setup(target)?;
            if v.selected != id {
                return Err("The thread or agent changed. Review setup and try again.".into());
            }
            if let SetSetup { setup, .. } = &action {
                d.check_directories(&t.meta.workspace, &setup.directories)?;
                crate::agent::mcp_servers(setup.servers.as_deref())
                    .map_err(|error| error.message)?;
                crate::agent::initial_settings(setup.initial.as_deref()).map_err(
                    |_| "Check initial session options. Use unique IDs and a review mode.",
                )?;
            }
        }
        if matches!(
            action,
            ResumeInterrupted { .. } | ScheduleQuotaResume { .. } | ResumeQuota { .. }
        ) && !d
            .threads
            .get(&id)
            .is_some_and(|t| self.available_provider(&d, &t.meta.provider))
        {
            return Err("Enable this agent before resuming.".into());
        }
        let t = d.thread(&id)?;
        t.require_owner(&v.connection)?;
        if matches!(action, EditFromHere { .. } | ForkFromHere { .. }) && v.selected != id {
            return Err("Select this thread first.".into());
        }
        if matches!(
            action,
            Handoff { .. }
                | StopWork { .. }
                | UploadChunk { .. }
                | AnswerWithFiles { .. }
                | DenyWithNote { .. }
                | InsertDraftText { .. }
                | InsertTextFile { .. }
                | SelectModel { .. }
                | SetNextModel { .. }
                | ConfirmApproval { .. }
                | SetAccessDefault { .. }
                | ScheduleQuotaResume { .. }
                | CancelQuotaResume { .. }
                | ResumeQuota { .. }
                | DismissQuota { .. }
                | ResumeInterrupted { .. }
                | RetryPrompt { .. }
                | DismissPrompt { .. }
                | Steer { .. }
                | SteerQueued { .. }
                | ResolveSteering { .. }
                | ClearQueue { .. }
                | UseCurrentCheckout { .. }
                | UseAgentSettings { .. }
                | RewindThread { .. }
                | UseSuggestion { .. }
                | StashPrompt { .. }
                | RestoreStashedPrompt { .. }
                | DeleteStashedPrompt { .. }
                | SendIndependent { .. }
                | SendAttachments { .. }
                | EditQueued { .. }
                | MoveQueued { .. }
                | RemoveQueued { .. }
        ) && !v.displays(&id)
        {
            return Err("Select this thread first.".into());
        }
        // A delayed send or approval must never reach another provider's session.
        if !matches!(
            action,
            SetDraft { .. } | SelectThread | SelectMessage { .. } | Pin { .. }
        ) && handoff_position != t.handoff_position()
        {
            return Err("The agent changed. Review this thread and try again.".into());
        }
        // Keep the draft and queue until someone restores the conversation.
        if t.meta.fields["archived"] == true && needs_agent(&action) {
            return Err("Restore this conversation before continuing.".into());
        }
        let forget = matches!(action, ForgetThreadAction { .. });
        match action {
            ContinueTask {
                provider,
                task_id,
                message,
            } => {
                if v.selected != id {
                    return Err("Select this thread first.".into());
                }
                // Before the first dispatch an agent can change without a handoff entry.
                if provider != t.meta.provider {
                    return Err("The agent changed. Review this thread and try again.".into());
                }
                return self.continue_task(&mut d, &id, &task_id, message).await;
            }
            SetNextModel {
                provider,
                session_id,
                selection,
            } => {
                t.stage_model(&provider, &session_id, selection)?;
            }
            SelectModel {
                from,
                provider,
                model,
                handoff,
            } => {
                if from != t.meta.provider || model.as_deref() == Some("") {
                    return Err("Review the current provider and model.".into());
                }
                if from != provider {
                    if handoff {
                        t.handoff(store, from, provider).await?;
                    } else {
                        t.change_provider(self, provider).await?;
                    }
                }
                if let Some(model) = model {
                    t.select_model(self, model)?;
                } else if t.meta.fields["newWorktree"] == true {
                    t.meta.fields["initialModel"] = serde_json::Value::Null;
                } else {
                    t.connect(self)?;
                }
            }
            Handoff { from, provider } => {
                t.handoff(store, from, provider).await?;
                return t.connect(self);
            }
            SelectThread | SelectMessage { .. } => {
                let focus = if let SelectMessage {
                    position,
                    ref excerpt,
                    archived,
                } = action
                {
                    let index = t
                        .entries
                        .binary_search_by_key(&position, |entry| entry.position)
                        .ok()
                        .filter(|&index| {
                            t.composer.is_none()
                                && (t.meta.fields["archived"] == true) == archived
                                && !excerpt.is_empty()
                                && excerpt.len() <= 2048
                                && t.entries[index]
                                    .visible_message()
                                    .is_some_and(|(_, text)| text.contains(excerpt))
                        })
                        .ok_or("This message changed. Search again.")?;
                    v.role.phone().map(|_| index)
                } else {
                    None
                };
                v.previous.select_window(t, focus);
                v.selected = id;
                if t.meta.fields["unread"] == true {
                    t.set_flag(store, "unread", false).await?;
                }
                let root = t.meta.workspace.clone();
                let hub = Arc::clone(self);
                tokio::spawn(async move { hub.refresh_branch(&root).await });
                return Ok(());
            }
            SetArchived {
                archived: false, ..
            } => {
                return d
                    .change_history(
                        store,
                        Some(v),
                        &id,
                        history::Change::Archive(false),
                        None,
                        Default::default(),
                    )
                    .await;
            }
            SetArchived {
                archived: true,
                ref review,
                ..
            }
            | DeleteThread { ref review } => {
                let archive = matches!(action, SetArchived { .. });
                if archive && t.meta.fields["archived"] == true {
                    return Ok(());
                }
                let change = if archive {
                    history::Change::Archive(true)
                } else {
                    history::Change::Delete
                };
                let replace = d.needs_replacement(&id, &change);
                drop(d);
                let scratch = if replace {
                    Some(projects::scratch_folder().await?)
                } else {
                    None
                };
                let root = scratch.as_ref().map(|folder| folder.root.clone());
                let result = async {
                    let (mut data, impact, boards) = self
                        .removal_impact(&id, archive, v.role.phone().is_some())
                        .await?;
                    v.check_connected()?;
                    let t = data.thread(&id)?;
                    t.require_owner(&v.connection)?;
                    if handoff_position != t.handoff_position() {
                        return Err("The agent changed. Review this thread and try again.".into());
                    }
                    if archive && t.meta.fields["archived"] == true {
                        return Ok(());
                    }
                    if review.is_none() || review != &impact.review {
                        return Err("This thread changed. Close and review it again.".into());
                    }
                    let undo = match &action {
                        SetArchived {
                            undo_id: Some(token),
                            ..
                        } => Some(Undo::capture(
                            &data,
                            &id,
                            token,
                            boards.keys().cloned(),
                            &[
                                "archived",
                                "archivedWith",
                                "quotaPause",
                                "resumeSession",
                                "resumeId",
                            ],
                        )?),
                        _ => None,
                    };
                    data.change_history(store, Some(v), &id, change, scratch, boards)
                        .await?;
                    if let Some(undo) = undo {
                        v.undo = Some(undo.committed(&data));
                    }
                    Ok(())
                }
                .await;
                if let Some(root) = root
                    && self.data.lock().await.folder(&root).is_none()
                {
                    let _ = tokio::fs::remove_dir(root).await;
                }
                return result;
            }
            ReturnToParent {
                child_id,
                answer_revision,
                draft_revision,
                reviewed,
                mention_at,
            } => {
                if v.selected != id && v.selected != child_id {
                    return Err("Open the parent or child thread and try again.".into());
                }
                let child = d.thread(&child_id)?;
                child.require_owner(&v.connection)?;
                let answer = child.reviewed_answer(&id, &answer_revision)?;
                d.thread(&id)?
                    .append_answer(store, reviewed, draft_revision, mention_at, &answer)
                    .await?;
                v.selected = id;
                return Ok(());
            }
            ForkThread { cursor_id } => {
                let fork = d.new_fork(&id, cursor_id.as_deref())?;
                v.selected = d.save_fork_thread(store, &id, fork, None).await?;
                return d.thread(&v.selected)?.connect(self);
            }
            ForkFromHere { point, worktree } => {
                drop(d);
                v.selected = match worktree {
                    Some(request) => {
                        self.fork_in_worktree(v, &point, handoff_position, request)
                            .await?
                    }
                    None => {
                        self.fork_from_here(v, &point, handoff_position, None)
                            .await?
                    }
                };
                return self.data.lock().await.thread(&v.selected)?.connect(self);
            }
            EditFromHere {
                point,
                draft_revision,
            } => t.edit_from_here(point, draft_revision).await?,
            ImportSession {
                listing_id,
                session_id,
            } => {
                let row = t.require_listed_session(v, &listing_id, &session_id)?;
                let title = row["title"].as_str().unwrap_or(&session_id);
                let root = t.meta.workspace.clone();
                let provider = t.meta.provider.clone();
                let mut extra = json!({"setup": t.meta.fields["setup"], "title": title});
                if t.chat.fields["listing"]["canLoad"] == true {
                    extra["pendingSession"] = json!({"type":"import","sessionId":session_id})
                } else if t.chat.fields["listing"]["canResume"] == true {
                    extra["sessionId"] = json!(session_id)
                } else {
                    return Err("This agent cannot open saved sessions.".into());
                }
                if let Some(existing) = d.threads.values().find(|t| {
                    t.meta.workspace == root
                        && t.meta.provider == provider
                        && t.local_session_id() == Some(session_id.as_str())
                }) {
                    existing.require_owner(&v.connection)?;
                    v.selected = existing.id();
                } else {
                    // Transfer the private folder with the import. A failed write
                    // must leave the original composer and its folder untouched.
                    let mut imported = d.new_thread(root, Some(provider), extra)?;
                    // Resume-only agents have a session ID from the start and no replay request.
                    imported.chat.resume_without_history =
                        imported.meta.fields["sessionId"].is_string();
                    imported.pending_folder = d.thread(&id)?.pending_folder.clone();
                    v.selected = d.save_new_thread(store, imported).await?;
                    d.thread(&id)?.pending_folder = None;
                    d.thread(&v.selected)?.connect(self)?;
                }
                d.thread(&id)?.close_listing();
                return Ok(());
            }
            StashPrompt { draft } => {
                t.stash_prompt(store, draft).await?;
                v.previous.invalidate_draft(&id);
                return Ok(());
            }
            AppendBrowserFeedback {
                expected_provider,
                draft,
                draft_generation,
                attachment_ids,
                feedback,
                images,
            } => {
                if v.selected != id || expected_provider != t.meta.provider {
                    return Err(
                        "Select the original thread and agent before adding feedback.".into(),
                    );
                }
                t.append_browser_feedback(
                    store,
                    &draft,
                    draft_generation,
                    &attachment_ids,
                    &feedback,
                    images,
                )
                .await?;
                v.previous.invalidate_draft(&id);
                return Ok(());
            }
            AppendPlanComments { draft, comments } => {
                if v.selected != id {
                    return Err("Select this thread first.".into());
                }
                t.append_plan_comments(store, &draft, comments).await?;
                v.previous.invalidate_draft(&id);
                return Ok(());
            }
            AppendDiffComments {
                draft, feedback, ..
            } => {
                if v.selected != id {
                    return Err("Select this thread first.".into());
                }
                t.append_diff_comments(store, &draft, feedback).await?;
                v.previous.invalidate_draft(&id);
                return Ok(());
            }
            RestoreStashedPrompt { id, draft } => t.restore_prompt(&id, &draft)?,
            DeleteStashedPrompt { id } => t.delete_stashed_prompt(&id)?,
            UseSuggestion { id: choice } => {
                t.use_suggestion(store, &choice).await?;
                d.suggestion_used(&id);
                return Ok(());
            }
            HoldComposer { held } => {
                // A blank conversation is private until the first real edit. Keep it
                // reachable only from this viewer while it reviews dictated words.
                if held {
                    if v.selected != id || v.dictation_drafts.len() >= 32 {
                        return Err("Finish reviewing your drafts before dictating.".into());
                    }
                    if t.composer.is_some() {
                        v.dictation_drafts.insert(id);
                    }
                } else {
                    v.dictation_drafts.remove(&id);
                }
                return Ok(());
            }
            InsertTextFile {
                id: file,
                revision,
                generation,
                files,
            } => {
                return t
                    .insert_text_file(store, &file, revision, generation, files)
                    .await;
            }
            InsertDraftText {
                insertion,
                draft_generation,
                draft_files,
                text,
            } => {
                if draft_generation != t.meta.draft_generation || draft_files != t.meta.draft_files
                {
                    return Err("The draft changed. Review it again.".into());
                }
                return t.insert_draft_text(store, insertion, &text).await;
            }
            SetDraft {
                draft_revision,
                reviewed,
                draft,
                draft_files,
                draft_generation,
            } => {
                if draft_generation.is_some_and(|generation| generation != t.meta.draft_generation)
                {
                    return Err("The submitted draft was already consumed.".into());
                }
                if let Some(expected) = reviewed {
                    if !v.displays(&id)
                        || handoff_position != t.handoff_position()
                        || draft_files.is_some()
                    {
                        return Err("Review the conversation before reusing text.".into());
                    }
                    t.reuse_text(store, expected, draft).await?;
                    v.previous.invalidate_draft(&id);
                    return Ok(());
                }
                if draft_revision != Some(t.meta.draft_revision) {
                    return Err(tuki_protocol::WorkspaceErrorCode::DraftChanged.into());
                }
                t.replace_draft(store, draft, draft_files).await?;
                v.previous.invalidate_draft(&id);
                v.saved_drafts.insert(id, t.meta.draft_revision);
                return Ok(());
            }
            SetUnread { unread, revision } => {
                if t.composer.is_some() {
                    return Err("Choose a saved conversation.".into());
                }
                if !unread
                    && t.meta.fields["unread"] == true
                    && revision != Some(t.meta.revision().to_string())
                {
                    return Err("This thread changed. Review it before marking it read.".into());
                }
                return t.set_flag(store, "unread", unread).await;
            }
            SetNeverSettle { enabled } => {
                if t.composer.is_some()
                    || t.meta.fields["archived"] == true
                    || t.meta.fields["sideChat"] == true
                {
                    return Err("Choose a saved, active thread.".into());
                }
                return t.set_flag(store, "neverSettle", enabled).await;
            }
            UndoThreadAction { undo_id } | ForgetThreadAction { undo_id } => {
                if v.undo
                    .as_ref()
                    .is_none_or(|u| u.owner != id || u.id != undo_id)
                {
                    return Err("Undo is no longer available in this window.".into());
                }
                let undo = v.undo.take().unwrap();
                if forget {
                    return Ok(());
                }
                v.previous.invalidate_draft(&id);
                return undo.restore(&mut d, store).await;
            }
            DiscardDraft {
                undo_id,
                draft_revision,
                reviewed,
            } => {
                if t.composer.is_some()
                    || !t.matches_draft(&reviewed)
                    || draft_revision != t.meta.draft_revision
                    || (t.meta.draft.is_empty() && t.outbox.images.is_empty())
                {
                    return Err("The draft changed. Review it before discarding.".into());
                }
                let mut undo = Undo::capture(&d, &id, &undo_id, [id.clone()], &[])?;
                undo.discard(d.thread(&id)?, self).await?;
                v.previous.invalidate_draft(&id);
                v.undo = Some(undo.committed(&d));
                return Ok(());
            }
            Pin { pinned, undo_id } => {
                let undo = undo_id
                    .map(|token| Undo::capture(&d, &id, &token, [id.clone()], &["pinned"]))
                    .transpose()?;
                d.thread(&id)?.set_flag(store, "pinned", pinned).await?;
                if let Some(undo) = undo {
                    v.undo = Some(undo.committed(&d));
                }
                return Ok(());
            }
            SetOrganization {
                state,
                revision,
                undo_id,
                ..
            } => {
                if v.role.phone().is_some_and(|g| !g.workspace()) {
                    use tuki_protocol::ThreadOrganization::{Active, Settled};
                    let current = &t.meta.fields["organization"];
                    if !((state == Settled && current.is_null())
                        || (state == Active && current["type"] == "settled"))
                    {
                        return Err("Only active threads can be settled and settled threads reopened on a paired phone.".into());
                    }
                }
                if revision != t.organization_revision {
                    return Err("Thread changed. Review it again.".into());
                }
                let undo = undo_id
                    .map(|token| {
                        Undo::capture(
                            &d,
                            &id,
                            &token,
                            d.organization_ids(&id, &state)?,
                            &[
                                "organization",
                                "organizedWith",
                                "wokeAt",
                                "settledReason",
                                "settleAfter",
                            ],
                        )
                    })
                    .transpose()?;
                d.organize(store, &id, state).await?;
                if let Some(undo) = undo {
                    v.undo = Some(undo.committed(&d));
                }
                return Ok(());
            }
            SetSetup { setup, .. } => return t.set_setup(store, Some(setup)).await,
            ClearSetup { .. } => return t.set_setup(store, None).await,
            RenameThread {
                expected_title,
                new_title,
            } => {
                if t.meta.fields["title"] != expected_title {
                    return Err(
                        "The thread title changed. Review the new title before saving.".into(),
                    );
                }
                t.rename(new_title)?;
            }
            ChangeProvider { provider } => return t.change_provider(self, provider).await,
            Connect => t.connect(self)?,
            Disconnect => t.disconnect_idle()?,
            Stop => {
                t.stop()?;
                t.meta.fields["githubFollowups"] = serde_json::Value::Null;
            }
            SendIndependent {
                expected_provider,
                text,
                ..
            } => {
                if expected_provider != t.meta.provider {
                    return Err("The agent changed. Review this thread before sending.".into());
                }
                if text.trim().is_empty() {
                    return Err("Write a message first.".into());
                }
                let ignored = t.chat.prediction.offered();
                t.receive_files(self, vec![], Some(text), None).await?;
                if ignored {
                    d.predictions.unused();
                }
                return Ok(());
            }
            SetBrowserAccess { enabled } => return t.set_browser_access(enabled),
            RemoveImage { id } => return t.remove_image(store, &id).await,
            UploadChunk {
                upload_id,
                name,
                size,
                offset,
                data,
                request_id,
            } => {
                if let Some(request) = request_id.as_deref() {
                    t.check_question(request)?;
                }
                drop(d);
                v.uploads
                    .append(
                        &id,
                        request_id,
                        tuki_protocol::StoredFile {
                            id: upload_id.clone(),
                            size,
                        },
                        name,
                        offset,
                        data,
                    )
                    .await?;
                let mut d = self.data.lock().await;
                if v.check_connected().is_err() || d.thread(&id).is_err() {
                    v.uploads.cancel(&upload_id);
                    return Err("This conversation is no longer available.".into());
                }
                return Ok(());
            }
            CancelUpload { .. } => unreachable!("viewer cleanup precedes thread lookup"),
            AnswerWithFiles {
                request_id,
                content,
                mut files,
            } => {
                t.check_question(&request_id)?;
                let claims = v
                    .uploads
                    .claim(
                        &id,
                        Some(&request_id),
                        files.iter_mut().map(|f| &mut f.image),
                    )
                    .await?;
                t.answer_files(request_id, content, files)?;
                claims.commit();
                return Ok(());
            }
            DenyWithNote { request_id, note } => {
                if v.steering.is_some() {
                    return Err("Wait for the previous reply.".into());
                }
                v.steering = Some(t.deny_with_note(request_id, note)?);
                return Ok(());
            }
            AttachImages {
                expected_provider,
                mut images,
                insertion,
            } => {
                if expected_provider.is_some_and(|p| p != t.meta.provider) {
                    return Err(
                        "The agent changed. Review this thread and attach the file again.".into(),
                    );
                }
                let claims = v.uploads.claim(&id, None, &mut images).await?;
                t.receive_files(self, images, None, insertion).await?;
                claims.commit();
                return Ok(());
            }
            SendAttachments {
                share,
                target_id,
                target_title,
                source_files,
                target_provider,
                target_handoff_position,
                attachment_ids,
                text,
            } => {
                if target_id == id || attachment_ids.is_empty() || t.meta.fields["archived"] == true
                {
                    return Err("Choose files and another active thread.".into());
                }
                if source_files.is_some_and(|files| files != t.meta.draft_files) {
                    return Err("Attachment positions changed. Review the files again.".into());
                }
                let mut images = t.draft_files(&attachment_ids)?;
                let root = t.meta.workspace.clone();
                let positions = t.meta.draft_files.clone();
                let check_target = |target: &Thread| -> Result<()> {
                    if target_title
                        .as_ref()
                        .is_some_and(|title| target.meta.fields["title"] != *title)
                        || target.meta.workspace != root
                        || target.meta.fields["archived"] == true
                        || target.meta.fields["sideChat"] == true
                        || !target.meta.fields["worktreeProposal"].is_null()
                    {
                        return Err("Choose another active thread in this project.".into());
                    }
                    target.check_attachment_target(&target_provider, target_handoff_position)
                };
                check_target(d.thread(&target_id)?)?;
                drop(d);
                let copies =
                    crate::runtime::attachments::share(&id, &target_id, &mut images).await?;
                let mut d = self.data.lock().await;
                v.check_connected()?;
                let source = d.thread(&id)?;
                source.require_owner(&v.connection)?;
                if source.meta.workspace != root
                    || source.meta.fields["archived"] == true
                    || source.meta.draft_files != positions
                    || source.handoff_position() != handoff_position
                    || !source
                        .outbox
                        .images
                        .iter()
                        .map(|file| &file.id)
                        .eq(&attachment_ids)
                {
                    return Err("Attachments changed. Review the files again.".into());
                }
                let target = d.thread(&target_id)?;
                check_target(target)?;
                target.receive_share(self, images, text, share).await?;
                copies.commit();
                return Ok(());
            }
            Submit {
                steer_turn,
                after_draft,
                draft_generation,
                expected_provider,
                expected_model,
                text,
                draft_files,
                next_model,
                links,
                attachment_ids,
                suggested_draft_id,
                starter_provider,
                empty_draft,
            } => {
                if expected_provider.is_some_and(|p| p != t.meta.provider) {
                    return Err("The agent changed. Review this thread before sending.".into());
                }
                if draft_files.as_deref().unwrap_or_default() != t.meta.draft_files
                    || (!t.meta.draft_files.is_empty() && text != t.meta.draft)
                {
                    return Err(
                        "Attachment positions changed. Review the draft before sending.".into(),
                    );
                }
                // Startup can discover a default after typing starts. An explicit
                // selection must be visible to the sender, even on a fresh thread.
                let current = t
                    .chat
                    .options
                    .iter()
                    .find(|o| o.id == "model")
                    .map(|o| &o.value);
                if (expected_model.is_some() || t.chat.selected_model)
                    && expected_model.as_ref() != current
                    && !t.direct_model_pending()
                {
                    return Err(tuki_protocol::WorkspaceErrorCode::ModelChanged.into());
                }
                if next_model != t.chat.next_model {
                    return Err(tuki_protocol::WorkspaceErrorCode::NextModelChanged.into());
                }
                if let Some(provider) = starter_provider
                    && (provider != t.meta.provider
                        || v.selected != id
                        || !t.meta.draft.is_empty()
                        || !t.entries.is_empty()
                        || !t.outbox.images.is_empty()
                        || !t.outbox.queue.is_empty()
                        || t.busy())
                {
                    return Err("This thread changed. Review it before sending a starter.".into());
                }
                if empty_draft == Some(true)
                    && (!t.meta.draft.trim().is_empty() || !t.outbox.images.is_empty())
                {
                    return Err("The draft changed. Review it before sending a phrase.".into());
                }
                if let Some(base) = after_draft
                    && (t.meta.draft_revision != base.wrapping_add(1)
                        || v.saved_drafts.remove(&id) != Some(t.meta.draft_revision))
                {
                    return Err(
                        "This draft changed or could not be saved. Review it before sending."
                            .into(),
                    );
                }
                // submit checks a suggested draft's text alongside its ID and layout.
                if draft_generation.is_some_and(|generation| {
                    generation != t.meta.draft_generation
                        || (suggested_draft_id.is_none()
                            && empty_draft != Some(true)
                            && text.trim() != t.meta.draft.trim())
                }) {
                    return Err(
                        "This draft changed or was already sent. Review the current conversation."
                            .into(),
                    );
                }
                let ignored = t.chat.prediction.offered();
                if steer_turn.is_some()
                    && (v.steering.is_some()
                        || draft_generation.is_none()
                        || empty_draft == Some(true)
                        || !v.displays(&id))
                {
                    return Err("Review this draft before steering.".into());
                }
                let opening = (t.entries.is_empty()
                    && t.outbox.queue.is_empty()
                    && suggested_draft_id.is_none()
                    && !t.meta.fields["parentId"].is_string()
                    && !text.trim_start().starts_with('/'))
                .then(|| {
                    (
                        t.meta.workspace.clone(),
                        text.chars().take(256).collect::<String>(),
                    )
                });
                if let Some(confirmation) = t
                    .submit(
                        self,
                        text,
                        links,
                        attachment_ids,
                        suggested_draft_id,
                        steer_turn,
                    )
                    .await?
                {
                    v.steering = Some(confirmation);
                    self.notify();
                }
                if let Some((workspace, subject)) = opening {
                    self.refine_project(&d, &workspace, &subject);
                }
                if ignored {
                    d.predictions.unused();
                }
                return Ok(());
            }
            ScheduleQuotaResume { ticket } => return t.schedule_quota(store, &ticket, true).await,
            CancelQuotaResume { ticket } => return t.schedule_quota(store, &ticket, false).await,
            DismissQuota { ticket } => return t.dismiss_quota(store, &ticket).await,
            ResumeQuota { ticket } => t.resume_quota(self, &ticket).await?,
            ResumeInterrupted { resume_id } => t.resume_interrupted(self, &resume_id).await?,
            RetryPrompt { ticket } => t.resolve_prompt(self, &ticket, true)?,
            DismissPrompt { ticket } => t.resolve_prompt(self, &ticket, false)?,
            ResumeQueue { revision } => t.resume_queue(self, &revision)?,
            ClearQueue { revision } => return t.clear_queue(store, &revision).await,
            ResolveSteering { ticket, decision } => {
                return t.resolve_steering(store, &ticket, decision).await;
            }
            SteerQueued {
                turn_id,
                id,
                revision,
            } => {
                if v.steering.is_some() {
                    return Err("Wait for the agent to confirm the last direction.".into());
                }
                v.steering = Some(
                    t.steer_queued(store, &turn_id, &id, revision.as_deref())
                        .await?,
                );
                self.notify();
                return Ok(());
            }
            EditQueued {
                id,
                revision,
                text,
                links,
                file_offsets,
            } => t.edit_queued(&id, revision.as_deref(), text, Some(links), file_offsets)?,
            MoveQueued {
                id,
                revision,
                order,
                before_id,
            } => t.move_queued(&id, revision.as_deref(), &order, before_id.as_deref())?,
            RemoveQueued { id, revision } => t.remove_queued(&id, revision.as_deref())?,
            CloseListing { listing_id } => {
                t.require_listing(v, &listing_id)?;
                t.close_listing();
                return Ok(());
            }
            Respond {
                request_id,
                option_id,
            } => t.respond_permission(request_id, option_id)?,
            Answer {
                request_id,
                action,
                content,
            } => t.answer_question(request_id, action, content)?,
            Steer { turn_id, text } => {
                if v.steering.is_some() {
                    return Err("Wait for the agent to confirm the last direction.".into());
                }
                v.steering = Some(t.steer(&turn_id, text)?);
                return Ok(());
            }
            RewindThread { cursor_id } => t.rewind(cursor_id)?,
            ListSessions { listing_id, cursor } => {
                if v.selected != id {
                    return Err("Select this thread first.".into());
                }
                if let Some(cursor) = &cursor {
                    t.require_listing(v, listing_id.as_deref().unwrap_or_default())?;
                    if t.chat.fields["listing"]["cursor"] != *cursor {
                        return Err("Refresh the session list before changing pages.".into());
                    }
                }
                return t.list_sessions(cursor).inspect_err(|_| self.notify());
            }
            CancelWork { .. } | CancelChild { .. } => {
                return Err("Refresh before stopping this job.".into());
            }
            StopWork { run } => return t.stop_work(&run),
            DeleteSession { session_id, .. } => return t.delete_session(session_id),
            InspectSession {
                listing_id,
                session_id,
            } => {
                t.require_listed_session(v, &listing_id, &session_id)?;
                if t.chat.fields["listing"]["canInspect"] != true {
                    return Err("This agent cannot inspect saved sessions.".into());
                }
                return t.send(Msg::InspectSession { session_id });
            }
            ArchiveSession {
                session_id,
                archived,
                ..
            } => return t.archive_session(session_id, archived),
            ManageProviders {
                provider,
                session_id,
                revision,
                action,
                data,
            } => {
                if v.selected != id
                    || t.meta.provider != provider
                    || t.meta.fields["sessionId"] != session_id
                    || t.live.is_none()
                {
                    return Err(
                        "Select the connected agent again before managing providers.".into(),
                    );
                }
                if action != "list"
                    && (revision.is_none()
                        || t.chat.fields["providersRevision"].as_str() != revision.as_deref())
                {
                    return Err("Refresh Model providers and review the settings again.".into());
                }
                return t
                    .manage_providers(action, data)
                    .inspect_err(|_| self.notify());
            }
            SetAccessDefault {
                provider,
                revision,
                expected,
                value,
            } => {
                if v.role.phone().is_some()
                    || t.meta.provider != provider
                    || t.chat.approval_revision.as_ref() != Some(&revision)
                    || t.live.is_none()
                    || t.busy()
                    || t.chat.pending_mode.is_some()
                    || t.direct_model_pending()
                    || t.applying_model()
                    || t.meta.fields["archived"] == true
                {
                    return Err("Settings changed. Review approvals again.".into());
                }
                let confirmed = crate::runtime::conversations::next_model::available(
                    &t.chat.options,
                    |key| key == "mode",
                    &value,
                );
                if !confirmed.is_some_and(|mode| {
                    mode.value == value
                        && (crate::agent::is_review_mode(&value)
                            || crate::updates::full_access(&value)
                            || (crate::runtime::preferences::auto_access(&provider)
                                == Some(value.as_str())
                                && crate::runtime::preferences::offers_auto(mode, &value)))
                }) {
                    return Err("Choose a confirmed approval mode first.".into());
                }
                agent_tools::validate_provider(&d, &provider)?;
                let mut prefs = d.preferences.clone();
                if prefs["accessDefaults"][&provider]["revision"].as_str() != expected.as_deref() {
                    return Err("The saved access mode changed. Review it again.".into());
                }
                prefs["accessDefaults"][&provider] = json!({
                    "value":value, "revision":crate::runtime::uuid(),
                    "installation":d.provider_revision(&provider)
                });
                return d.save_preferences(store, prefs).await;
            }
            ConfirmApproval { revision, value } => {
                if t.chat.approval_revision.as_ref() != Some(&revision) || t.live.is_none() {
                    return Err("Settings changed. Review approvals again.".into());
                }
                t.set_option("mode".into(), value)?;
            }
            UseCurrentCheckout { root } => {
                if t.meta.workspace != root
                    || t.meta.fields["newWorktree"] != true
                    || t.preparing_checkout.upgrade().is_some()
                {
                    return Err("The checkout changed. Review this thread again.".into());
                }
                t.meta.fields["newWorktree"] = json!(false);
                if let Err(error) = t.save(store).await {
                    t.meta.fields["newWorktree"] = json!(true);
                    return Err(error);
                }
                return t.prepare_new(self);
            }
            UseAgentSettings { revision } => {
                if t.chat.default_error.is_none() || t.chat.fields["defaultRevision"] != revision {
                    return Err("Agent settings changed. Review the current choices again.".into());
                }
                let before = t.meta.clone();
                t.meta.fields["initialEffort"] = serde_json::Value::Null;
                t.meta.fields["initialMode"] = serde_json::Value::Null;
                if let Err(error) = t.save(store).await {
                    t.meta = before;
                    return Err(error);
                }
                t.chat.auto_access = None;
                t.chat.default_error = None;
                t.chat.fields["defaultRevision"] = serde_json::Value::Null;
                return Ok(());
            }
            SetOption { config_id, value } => {
                if config_id == "mode" && crate::updates::full_access(&value) {
                    return Err("Confirm full access in the thread's approval settings.".into());
                }
                t.set_option(config_id, value)?;
            }
        }
        t.save(store).await
    }
}

fn needs_agent(action: &ThreadAction) -> bool {
    use ThreadAction::*;
    matches!(
        action,
        Connect
            | UseCurrentCheckout { .. }
            | UseAgentSettings { .. }
            | UploadChunk { .. }
            | AttachImages { .. }
            | AnswerWithFiles { .. }
            | DenyWithNote { .. }
            | Submit { .. }
            | SendIndependent { .. }
            | Steer { .. }
            | SteerQueued { .. }
            | ClearQueue { .. }
            | ResolveSteering { .. }
            | ResumeQueue { .. }
            | RetryPrompt { .. }
            | ContinueTask { .. }
            | ResumeInterrupted { .. }
            | ResumeQuota { .. }
            | ScheduleQuotaResume { .. }
            | SelectModel { .. }
            | Handoff { .. }
            | ChangeProvider { .. }
            | RewindThread { .. }
            | EditFromHere { .. }
            | ForkFromHere { .. }
    )
}
