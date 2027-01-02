//! Portable data only. Rebuild the same allowlist on both sides of the file boundary.
//! In particular, an untrusted file cannot add a session, a watch or a delivery receipt.
use super::{
    HashMap, Result, Thread, Value, agent_tools, json, now, predictions, preferences, schedules,
    string, uuid, worktrees,
};
use crate::snapshot::{Backup, Conversation, Family};
use crate::storage::{Operation, Storage};
use base64::prelude::{BASE64_STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use tuki_protocol::{
    MessageRole, PlanEntry, ProfileTurn, ProjectFolderKind, Prompt, PromptImage, ScheduledTask,
    agent_of, valid_agent_id as provider,
};
mod profile;

// Intentionally omit provider metadata, browser and GitHub state, setup instructions,
// worktree ownership, session and handoff state. The next send starts a fresh session.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    id: String,
    workspace: String,
    provider: String,
    title: String,
    #[serde(default)]
    updated: u64,
    #[serde(default)]
    draft: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    draft_files: Vec<tuki_protocol::DraftFile>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    label_ids: Vec<String>,
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    archived: bool,
    #[serde(default)]
    unread: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    manual_unread: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    never_settle: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    settle_after: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    woke_at: Option<u64>,
    #[serde(default)]
    has_local_turn: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    organization: Option<tuki_protocol::ThreadOrganization>,
    #[serde(skip_serializing_if = "Option::is_none")]
    organized_with: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    archived_with: Option<String>,
    #[serde(default)]
    custom_title: bool,
    #[serde(default)]
    side_chat: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent_id: Option<String>,
    // This blocks sending an isolated draft in the shared checkout until reviewed.
    #[serde(skip_serializing_if = "Option::is_none")]
    worktree_proposal: Option<tuki_protocol::WorktreeProposal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    new_worktree: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    schedule_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    schedule_started_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    schedule_status: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct History {
    thread_id: String,
    position: i64,
    #[serde(default)]
    time: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    time_unknown: Option<bool>,
    #[serde(flatten)]
    content: Content,
}

#[derive(Serialize, Deserialize)]
struct ChildMessage {
    text: String,
    #[serde(rename = "messageId", skip_serializing_if = "Option::is_none")]
    message_id: Option<String>,
    #[serde(default)]
    attachments: Vec<PromptImage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    role: Option<MessageRole>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum DelegationNotice {
    Question,
    Completion,
}

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Content {
    User {
        #[serde(flatten)]
        prompt: Prompt,
        #[serde(skip_serializing_if = "Option::is_none")]
        delegation_notice: Option<DelegationNotice>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        wake_children: Vec<String>,
    },
    Agent(Prompt),
    Thought(Prompt),
    Notice {
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        steered: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        task_parent: Option<String>,
    },
    Handoff {
        from: String,
        to: String,
    },
    Delegation {
        child_id: String,
        title: String,
    },
    Plan {
        entries: Vec<PlanEntry>,
    },
    Media(PromptImage),
    Tool {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        kind: Option<String>,
        title: String,
        status: String,
        detail: String,
        #[serde(default)]
        attachments: Vec<PromptImage>,
    },
    Activity {
        id: String,
        title: String,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        plan_entries: Option<Vec<PlanEntry>>,
        #[serde(default)]
        attachments: Vec<PromptImage>,
    },
    Work {
        #[serde(skip_serializing_if = "Option::is_none")]
        terminal_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        tool_kind: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        has_input: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        has_diff: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        declined_plan: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        child_plan: Option<bool>,
        id: String,
        owner: String,
        kind: String,
        title: String,
        status: String,
        text: String,
        #[serde(default)]
        attachments: Vec<PromptImage>,
    },
    Subagent {
        session_id: String,
        title: Option<String>,
        description: Option<String>,
        state: Option<String>,
        #[serde(default)]
        messages: Vec<ChildMessage>,
        #[serde(default)]
        attachments: Vec<PromptImage>,
        #[serde(skip_serializing_if = "Option::is_none")]
        transcript: Option<String>,
    },
}

// A dismissed or manual wake keeps only the settlement cutoff.
#[derive(Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum SavedProjectSnooze {
    Visible(tuki_protocol::ProjectSnooze),
    LastWake { at: u64 },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    agent_messages: Option<tuki_protocol::AgentMessages>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    auto_resume: Option<bool>,
    #[serde(default)]
    open_links_externally: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    prompt_suggestions: Option<tuki_protocol::PromptSuggestions>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    git_suggestions: Option<tuki_protocol::PromptSuggestions>,
    theme: String,
    font_size: u8,
    send_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    steer_while_busy: Option<bool>,
    provider: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    removed_projects: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    project_snoozes: BTreeMap<String, SavedProjectSnooze>,
    project_titles: BTreeMap<String, String>,
    project_icons: BTreeMap<String, String>,
    overrides: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    default_model: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    model_overrides: BTreeMap<String, String>,
    custom_themes: BTreeMap<String, Palette>,
    #[serde(default)]
    pinned_phrases: Vec<tuki_protocol::PinnedPhrase>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    thread_labels: Vec<tuki_protocol::ThreadLabel>,
    #[serde(default)]
    home_layout: Vec<tuki_protocol::HomePlacement>,
}

#[derive(Serialize, Deserialize)]
struct Palette {
    appearance: String,
    colors: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Usage {
    id: String,
    thread_id: String,
    provider: String,
    workspace: String,
    time: u64,
    #[serde(flatten)]
    counts: tuki_protocol::Usage,
}

fn unique<'a>(values: impl Iterator<Item = &'a str>) -> Result<()> {
    let mut ids = HashSet::new();
    for id in values {
        if id.trim().is_empty() || !ids.insert(id) {
            return Err("Missing or duplicate identity".into());
        }
    }
    Ok(())
}

fn fold_account(value: &mut Value, key: &str) {
    if let Some(provider) = value.get_mut(key)
        && let Some(id) = provider.as_str()
    {
        *provider = json!(agent_of(id));
    }
}

fn local_project(root: &str) -> bool {
    // Project paths are identities, never extraction targets. Preserve registered
    // aliases (including parent components) without probing the reviewer's disk.
    let bytes = root.as_bytes();
    let drive = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\');
    (drive || (root.starts_with('/') && !root.starts_with("//") && !root.contains('\\')))
        && !root.chars().any(char::is_control)
}

fn check_image(image: &PromptImage) -> Result<()> {
    if image.mime_type.is_empty() || BASE64_STANDARD.decode(&image.data).is_err() {
        return Err("Malformed attachment".into());
    }
    Thread::check_attachment_name(image)
}

fn check_positions<'a>(
    text: &mut String,
    offsets: impl Iterator<Item = &'a mut u32>,
) -> Result<()> {
    // A credential mask can shorten exported text. Keep anchors valid in
    // the portable copy without admitting malformed offsets on import.
    let mut filtered = text.clone();
    agent_tools::secrets::redact_text(&mut filtered, 0, &mut 0);
    let mut previous = 0;
    let mut byte = 0;
    for at in offsets {
        let delta = at.checked_sub(previous).ok_or("Invalid attachment order")?;
        byte += crate::session::file_position(&text[byte..], delta)
            .ok_or("Invalid attachment position")?;
        previous = *at;
        if *text != filtered {
            *at = crate::runtime::conversations::move_file(text, &filtered, *at);
        }
    }
    *text = filtered;
    Ok(())
}

// Backups don't include the host's private directory. Preserve a visible
// reminder without exporting a usable file handle or breaking inline offsets.
fn omitted_file(text: &mut String, file: &PromptImage) {
    if !text.is_empty() {
        text.push('\n');
    }
    text.push_str("[Reattach file: ");
    text.push_str(file.name.as_deref().unwrap_or("attachment"));
    text.push(']');
}

fn portable_prompt(p: &mut Prompt) -> Result<()> {
    p.layout = None;
    if let Some(offsets) = &mut p.file_offsets {
        if offsets.len() != p.images.len() {
            return Err("Missing attachment position".into());
        }
        check_positions(&mut p.text, offsets.iter_mut())?;
    }
    p.images.iter().try_for_each(check_image)?;
    for i in (0..p.images.len()).rev() {
        if p.images[i].stored.is_some() {
            omitted_file(&mut p.text, &p.images.remove(i));
            if let Some(offsets) = &mut p.file_offsets {
                offsets.remove(i);
            }
        }
    }
    Ok(())
}

fn history(mut raw: Value, id: &str, previous: i64) -> Result<Value> {
    // Keep the user position for the turn timeline, without a live receipt
    // or the instructions sent to the agent. Remote IDs aren't local links.
    if raw["type"] == "user"
        && let Some(key) = raw["wakeId"].as_str()
    {
        let question = key.starts_with("question:");
        if key.starts_with("remote:") || !raw["wakeHost"].is_null() {
            raw["wakeChildren"] = json!([]);
        }
        raw["delegationNotice"] = json!(if question { "question" } else { "completion" });
    }
    // Preserve HTML source as plain text. Rendering an imported visual would run its scripts.
    match raw["type"].as_str() {
        Some("visual") => {
            raw["text"] = json!(format!(
                "{} (HTML source)\n{}",
                string(&raw["title"])?,
                string(&raw["html"])?
            ));
            raw["type"] = json!("notice");
        }
        Some("extension") => {
            raw["text"] = json!(format!("Provider extension: {}", string(&raw["name"])?));
            raw["type"] = json!("notice");
        }
        Some("subagent") => raw["sessionId"] = json!(format!("history-{}", raw["position"])),
        Some("work") => raw["owner"] = json!("history"),
        // Portable activity omits child session IDs. Keep its readable text
        // without turning a child's checklist into the main agent's plan.
        Some("activity") if !raw["owner"].is_null() => raw["planEntries"] = Value::Null,
        _ => {}
    }
    let mut entry: History = serde_json::from_value(raw)?;
    if entry.thread_id != id
        || !(0..9_007_199_254_740_991).contains(&entry.position)
        || entry.position <= previous
    {
        return Err("Invalid history order or owner".into());
    }
    match &mut entry.content {
        Content::Media(file) => check_image(file)?,
        Content::User {
            prompt,
            delegation_notice,
            wake_children,
        } => {
            if let Some(kind) = delegation_notice {
                if wake_children.len() > 8 {
                    return Err("Too many tasks in a delegation notice".into());
                }
                unique(wake_children.iter().map(String::as_str))?;
                for child in wake_children {
                    uuid::Uuid::parse_str(child)?;
                }
                *prompt = Prompt {
                    text: match kind {
                        DelegationNotice::Question => "A delegated task needs input",
                        DelegationNotice::Completion => "Delegated work finished",
                    }
                    .into(),
                    ..Default::default()
                };
            } else {
                wake_children.clear();
                portable_prompt(prompt)?;
            }
        }
        Content::Notice {
            task_parent: Some(parent),
            ..
        } => {
            uuid::Uuid::parse_str(parent)?;
        }
        Content::Agent(p) | Content::Thought(p) => portable_prompt(p)?,
        Content::Tool { attachments, .. }
        | Content::Activity { attachments, .. }
        | Content::Work { attachments, .. } => attachments.iter().try_for_each(check_image)?,
        Content::Subagent {
            messages,
            attachments,
            ..
        } => {
            attachments
                .iter()
                .chain(messages.iter().flat_map(|m| &m.attachments))
                .try_for_each(check_image)?;
        }
        _ => {}
    }
    Ok(serde_json::to_value(entry)?)
}

impl Conversation {
    pub(crate) fn capture(db: &mut impl Storage, mut thread: Value) -> Result<Self> {
        let id = string(&thread["id"])?;
        fold_account(&mut thread, "provider");
        let mut entries: Vec<Value> =
            serde_json::from_value(db.execute(Operation::Entries { id: id.clone() })?)?;
        for entry in &mut entries {
            if entry["type"] == "handoff" {
                fold_account(entry, "from");
                fold_account(entry, "to");
            }
        }
        let profile = db.execute(Operation::BackupProfile {
            thread_id: id.clone(),
        })?;
        let outbox = db.execute(Operation::Outbox { id })?;
        Ok(Self {
            thread,
            entries,
            outbox,
            profile: serde_json::from_value(profile)?,
        })
    }

    pub(crate) fn encode(&self) -> Result<Vec<u8>> {
        encode(self)
    }

    // Validation compares canonical bytes. A snooze may expire between export,
    // review and restore, so wake it only in the staged copy.
    pub(crate) fn wake_if_due(&mut self) {
        if self.thread["organization"]["until"]
            .as_u64()
            .is_some_and(|at| at <= now())
            && let Some(fields) = self.thread.as_object_mut()
        {
            fields.remove("organization");
            fields.remove("organizedWith");
        }
    }

    pub(crate) fn validate(&mut self, parents: &mut Family) -> Result<()> {
        // Reuse startup recovery, including expiry of delegated prompts. Never carry
        // pending delivery tickets into a new provider session.
        let thread = Thread::from_snapshot(
            self.thread.take(),
            std::mem::take(&mut self.entries),
            self.outbox.take(),
        )?;
        let mut summary: Summary = serde_json::from_value(json!(thread.meta))?;
        uuid::Uuid::parse_str(&summary.id)?;
        if let Some(tuki_protocol::ThreadOrganization::Snoozed { until: Some(until) }) =
            summary.organization
            && until > super::history::MAX_WAKE_TIME
        {
            return Err("Invalid thread wake time".into());
        }
        for link in [&summary.organized_with, &summary.archived_with] {
            if link.is_some() && link != &summary.parent_id {
                return Err("Invalid organization parent".into());
            }
        }
        if let Some(proposal) = &summary.worktree_proposal {
            worktrees::check_proposal(proposal)?;
        }
        if !provider(&summary.provider)
            || parents
                .insert(
                    summary.id.clone(),
                    (
                        summary.parent_id.clone(),
                        summary.workspace.clone(),
                        summary.side_chat,
                        summary.label_ids.clone(),
                    ),
                )
                .is_some()
        {
            return Err("Duplicate or unregistered thread".into());
        }
        if summary.schedule_status.as_deref() == Some("running") {
            summary.schedule_status = Some("interrupted".into());
        }
        let mut previous = -1;
        for entry in thread.entries {
            let row = history(serde_json::to_value(&entry)?, &summary.id, previous)?;
            previous = entry.position;
            self.entries.push(row);
        }
        profile::validate(&mut self.profile, &self.entries)?;
        let mut outbox = thread.outbox;
        unique(outbox.queue.iter().map(|p| p.id.as_str()))?;
        let steering = outbox.steering_id.take();
        if let Some(id) = &steering
            && !outbox
                .queue
                .iter()
                .any(|item| &item.id == id && item.revision.is_some())
        {
            return Err("Invalid steering reservation".into());
        }
        unique(outbox.images.iter().map(|p| p.id.as_str()))?;
        unique(outbox.stash.iter().map(|p| p.id.as_str()))?;
        Thread::check_attachments(&outbox.images, &[])?;
        unique(summary.draft_files.iter().map(|file| file.id.as_str()))?;
        if summary
            .draft_files
            .iter()
            .any(|file| !outbox.images.iter().any(|image| image.id == file.id))
        {
            return Err("Unknown draft attachment".into());
        }
        check_positions(
            &mut summary.draft,
            summary.draft_files.iter_mut().map(|file| &mut file.at),
        )?;
        for queued in &mut outbox.queue {
            if queued
                .queued_at
                .is_some_and(|at| at > super::history::MAX_WAKE_TIME)
            {
                return Err("Invalid queue timestamp".into());
            }
            Thread::check_attachments(&[], &queued.prompt.images)?;
            portable_prompt(&mut queued.prompt)?;
        }
        outbox
            .images
            .iter()
            .try_for_each(|a| check_image(&a.image))?;
        outbox.images.retain(|item| {
            if item.image.stored.is_none() {
                return true;
            }
            summary.draft_files.retain(|file| file.id != item.id);
            omitted_file(&mut summary.draft, &item.image);
            false
        });
        self.outbox = serde_json::to_value(outbox)?;
        if let Some(id) = steering {
            self.outbox["steering_id"] = json!(id);
        }
        self.outbox["id"] = json!(summary.id);
        self.thread = serde_json::to_value(summary)?;

        Ok(())
    }
}

fn encode(value: &impl Serialize) -> Result<Vec<u8>> {
    let mut data = serde_json::to_value(value)?;
    agent_tools::secrets::redact(&mut data);
    Ok(serde_json::to_vec(&data)?)
}

impl Backup {
    fn validate_folders(&self) -> Result<()> {
        use ProjectFolderKind::*;
        unique(self.folders.iter().map(|f| f.root.as_str()))?;
        let roots: HashSet<_> = self.projects.iter().collect();
        if self.folders.len() != roots.len() {
            return Err("Incomplete project membership in backup.".into());
        }
        let mut primary = HashMap::new();
        for f in &self.folders {
            let named =
                f.id.as_ref()
                    .is_some_and(|id| !id.is_empty() && id.len() <= 80);
            if !roots.contains(&f.root)
                || f.name.is_empty()
                || f.name.chars().any(char::is_control)
                || (f.kind == Scratch && (f.id.is_some() || f.name != "No Project"))
                || (f.kind != Scratch && !named)
                || f.primary != matches!(f.kind, Managed | External)
                || (f.primary && primary.insert(&f.id, f.name.as_str()).is_some())
            {
                return Err("Invalid project folder in backup.".into());
            }
        }
        for f in self.folders.iter().filter(|f| !f.primary && f.id.is_some()) {
            if primary.get(&f.id).copied() != Some(f.name.as_str()) {
                return Err("Missing project for this folder.".into());
            }
        }
        Ok(())
    }

    pub fn encode(&self) -> Result<Vec<u8>> {
        encode(self)
    }

    #[cfg(test)]
    pub fn capture(db: &mut impl Storage) -> Result<Self> {
        let mut backup = Self::metadata(db)?;
        for thread in serde_json::from_value::<Vec<Value>>(db.execute(Operation::Threads)?)? {
            backup
                .conversations
                .push(Conversation::capture(db, thread)?);
        }
        backup.validate()?;
        Ok(backup)
    }

    pub(crate) fn metadata(db: &mut impl Storage) -> Result<Self> {
        let mut schedules: Vec<ScheduledTask> =
            serde_json::from_value(db.execute(Operation::Schedules)?)?;
        for task in &mut schedules {
            task.enabled = false;
            task.next_run_at = None;
            task.revision = uuid();
            task.edit_revision = None;
            task.spec.provider = agent_of(&task.spec.provider).to_owned();
            if let Some(creator) = &mut task.created_by {
                creator.provider = agent_of(&creator.provider).to_owned();
                creator.pending = false;
            }
        }
        let mut prefs = db.execute(Operation::Preferences)?;
        preferences::migrate_theme(&mut prefs);
        // Accounts stay on this computer. A restored copy uses the agent's first one.
        prefs = preferences::loaded(&prefs);
        preferences::drop_account_models(&mut prefs, |id| agent_of(id) != id);
        fold_account(&mut prefs, "provider");
        preferences::disable_missing_suggestions(&mut prefs, |id| agent_of(id) != id);
        if let Some(overrides) = prefs["overrides"].as_object_mut() {
            for (_, provider) in overrides {
                *provider = json!(agent_of(provider.as_str().unwrap_or_default()));
            }
        }
        let mut usage: Vec<Value> =
            serde_json::from_value(db.execute(Operation::Usage { start: 0 })?)?;
        for row in &mut usage {
            fold_account(row, "provider");
        }
        Ok(Self {
            created: now(),
            projects: serde_json::from_value(db.execute(Operation::Projects)?)?,
            folders: serde_json::from_value(db.execute(Operation::ProjectFolders)?)?,
            preferences: prefs,
            conversations: Vec::new(),
            schedules,
            usage,
        })
    }

    pub fn validate(&mut self) -> Result<()> {
        let mut parents = Family::default();
        for c in &mut self.conversations {
            c.validate(&mut parents)?;
        }
        self.finish(&parents)
    }

    pub(crate) fn finish(&mut self, parents: &Family) -> Result<()> {
        unique(self.projects.iter().map(String::as_str))?;
        if !self.folders.is_empty() {
            self.validate_folders()?;
        }
        if self.projects.is_empty()
            || !self.projects.iter().all(|p| local_project(p))
            || parents.is_empty()
            || parents
                .values()
                .any(|(_, workspace, _, _)| !self.projects.contains(workspace))
            || self.schedules.len() > 200
            || self.created > 253402300800000
        {
            return Err("Incomplete workspace".into());
        }
        let mut settings: Settings = serde_json::from_value(self.preferences.take())?;
        for (_, _, _, ids) in parents.values() {
            super::labels::check_ids(&settings.thread_labels, ids)?;
        }
        for (id, state) in &settings.project_snoozes {
            use tuki_protocol::ProjectSnooze::*;
            let time = match state {
                SavedProjectSnooze::Visible(Snoozed { until }) => *until,
                SavedProjectSnooze::Visible(Woke { at }) | SavedProjectSnooze::LastWake { at } => {
                    Some(*at)
                }
            };
            if time.is_some_and(|at| at > super::history::MAX_WAKE_TIME)
                || !self
                    .folders
                    .iter()
                    .any(|f| f.primary && f.id.as_ref() == Some(id))
            {
                return Err("Invalid project snooze.".into());
            }
        }
        if !settings.removed_projects.is_empty() {
            let mut removed: HashSet<_> = settings.removed_projects.iter().collect();
            if removed.len() != settings.removed_projects.len() {
                return Err("Duplicate removed project in backup.".into());
            }
            for folder in self.folders.iter().filter(|f| f.primary) {
                removed.remove(&folder.root);
            }
            if !removed.is_empty() {
                return Err("Unknown removed project in backup.".into());
            }
        }
        // Carry a restriction to another host, never an unattended sending permission.
        if matches!(
            settings.agent_messages,
            Some(tuki_protocol::AgentMessages::Automatic)
        ) {
            settings.agent_messages = None;
        }
        if !(12..=22).contains(&settings.font_size)
            || !provider(&settings.provider)
            || settings
                .default_model
                .as_deref()
                .is_some_and(|id| !preferences::valid_model(id))
            || settings.model_overrides.iter().any(|(root, id)| {
                !settings.overrides.contains_key(root) || !preferences::valid_model(id)
            })
            || !settings.overrides.values().all(|id| provider(id))
            || !matches!(settings.send_key.as_str(), "enter" | "mod-enter")
            || settings
                .git_suggestions
                .as_ref()
                .is_some_and(|choice| predictions::check_shape(choice).is_err())
            || settings
                .prompt_suggestions
                .as_ref()
                .is_some_and(|choice| predictions::check_shape(choice).is_err())
            || settings.custom_themes.values().any(|p| {
                !matches!(p.appearance.as_str(), "light" | "dark")
                    || !p.colors.contains_key("accent")
                    || p.colors.values().any(|s| {
                        s.len() != 7
                            || !s.starts_with('#')
                            || !s[1..].bytes().all(|b| b.is_ascii_hexdigit())
                    })
            })
            || super::labels::validate(&settings.thread_labels).is_err()
            || super::phrases::validate(&settings.pinned_phrases).is_err()
            || super::preferences::check_home(&settings.home_layout).is_err()
        {
            return Err("Invalid settings".into());
        }
        self.preferences = serde_json::to_value(settings)?;
        let mut checked = HashSet::new();
        for id in parents.keys() {
            let mut seen = HashSet::new();
            let mut current = id;
            while let Some((Some(parent), workspace, side_chat, _)) = parents.get(current) {
                if checked.contains(current) {
                    break;
                }
                let Some((_, parent_workspace, _, _)) = parents.get(parent) else {
                    return Err("Invalid thread ancestry".into());
                };
                if !seen.insert(current) || (*side_chat && workspace != parent_workspace) {
                    return Err("Invalid thread ancestry".into());
                }
                current = parent;
            }
            checked.extend(seen);
        }
        unique(self.schedules.iter().map(|s| s.id.as_str()))?;
        for task in &self.schedules {
            // Expired one-off tasks are valid history, so validate relative to the epoch.
            schedules::next(&task.spec.timing, 0)?;
            if task.enabled
                || task.next_run_at.is_some()
                || !provider(&task.spec.provider)
                || task.created_by.as_ref().is_some_and(|c| {
                    !provider(&c.provider) || c.thread_id.is_empty() || c.thread_id.len() > 128
                })
                || !schedules::valid_model(&task.spec)
                || task.revision.is_empty()
                || !self.projects.contains(&task.spec.root)
                || task.spec.name.trim().is_empty()
                || task.spec.prompt.trim().is_empty()
                || task.spec.prompt.len() > 32_000
                || task.spec.name.chars().count() > 120
            {
                return Err("Invalid or active schedule".into());
            }
        }
        let mut ids = HashSet::new();
        for row in &mut self.usage {
            row.as_object_mut()
                .ok_or("Missing usage")?
                .remove("metadata");
            let mut usage: Usage = serde_json::from_value(row.take())?;
            if !parents.contains_key(&usage.thread_id)
                || !ids.insert(usage.id.clone())
                || !provider(&usage.provider)
                || !self.projects.contains(&usage.workspace)
            {
                return Err("Invalid usage owner or identity".into());
            }
            usage.counts.cumulative = None;
            *row = serde_json::to_value(usage)?;
        }
        Ok(())
    }
}

#[test]
fn portable_history_preserves_unknown_message_times() -> Result<()> {
    let id = uuid();
    let row = json!({"type":"agent","position":4,"threadId":id,"text":"Earlier answer",
        "time":1000,"timeUnknown":true});
    let saved = history(row, &id, 3)?;
    assert_eq!(saved["time"], 1000);
    assert_eq!(saved["timeUnknown"], true);
    Ok(())
}

#[test]
fn portable_delegation_notices_keep_only_local_links_and_readable_text() -> Result<()> {
    let id = uuid();
    let child = uuid();
    for (wake, kind, text) in [
        (
            "question:private",
            "question",
            "A delegated task needs input",
        ),
        (
            "completion:private",
            "completion",
            "Delegated work finished",
        ),
        ("remote:private", "completion", "Delegated work finished"),
    ] {
        let mut row = json!({"type":"user","position":4,"threadId":id,"text":"private prompt",
            "wakeId":wake,"taskId":wake,"wakeChildren":[child]});
        let remote = wake.starts_with("remote:");
        if remote {
            row["wakeHost"] = json!("private host");
        }
        let saved = history(row, &id, 3)?;
        assert!(!saved.to_string().contains("private"));
        assert_eq!(saved["type"], "user");
        assert_eq!(saved["position"], 4);
        assert_eq!(saved["delegationNotice"], kind);
        assert_eq!(saved["text"], text);
        if remote {
            assert!(!saved.to_string().contains(&child));
        } else {
            assert_eq!(saved["wakeChildren"], json!([child]));
        }
        assert_eq!(history(saved.clone(), &id, 3)?, saved);
    }
    for children in [
        vec![id.clone(), id.clone()],
        (0..9).map(|_| uuid()).collect(),
    ] {
        let row = json!({"type":"user","position":4,"threadId":id,"text":"Delegated work finished",
            "delegationNotice":"completion","wakeChildren":children});
        assert!(history(row, &id, 3).is_err());
    }
    Ok(())
}

#[test]
fn portable_prompts_exclude_provider_layouts_but_keep_reviewed_content() -> Result<()> {
    let id = uuid();
    let layout = json!([{"type":"text", "text":"Review", "_meta":{"opaque":"provider-only"}}]);
    let mut backup = Backup {
        created: 0,
        projects: vec!["/example".into()],
        folders: vec![],
        preferences: preferences::loaded(&Value::Null),
        conversations: vec![Conversation {
            profile: vec![],
            thread: json!({"id":id,"workspace":"/example","provider":"claude","title":"Example","draft":"Review"}),
            entries: vec![
                json!({"threadId":id,"position":1,"type":"user","text":"Review","layout":layout,
                    "images":[{"mimeType":"text/plain","data":"YQ==","name":"notes.txt"}]}),
                json!({"threadId":id,"position":2,"type":"activity","id":"plan:a",
                    "title":"Plan","text":"Check routes","planEntries":[
                        {"content":"Check routes","status":"pending","priority":"high"}]}),
                json!({"threadId":id,"position":3,"type":"activity","id":"plan:b",
                    "owner":"provider-only","title":"Plan","text":"Check paths","planEntries":[
                        {"content":"Check paths","status":"pending","priority":"high"}]}),
                json!({"threadId":id,"position":4,"type":"work","id":"plan","owner":"provider-only",
                    "kind":"tool","status":"failed","title":"Plan","text":"Details","declinedPlan":"# Read this","childPlan":true}),
                json!({"threadId":id,"position":5,"type":"notice","steered":true,
                    "text":"Task from a linked computer"}),
                json!({"threadId":id,"position":6,"type":"tool","id":"map","kind":"edit",
                    "status":"completed","title":"Update map","detail":"Label routes"}),
                json!({"threadId":id,"position":7,"type":"work","id":"label","owner":"provider-only",
                    "kind":"tool","toolKind":"edit","status":"completed","title":"Label map","text":"Done"}),
            ],
            outbox: json!({
                "suggestion":{"provider":"claude","layout":layout},
                "queue":[{"id":"one","text":"Review","layout":layout}],
                "images":[{"id":"file","mimeType":"text/plain","data":"YQ=="}]
            }),
        }],
        schedules: vec![],
        usage: vec![],
    };
    backup.preferences["accessDefaults"] = json!({"codex":{"value":"agent-full-access"}});
    backup.preferences["agentMessages"] = json!("automatic");
    backup.preferences["unattendedActions"] =
        json!({"/example":{"check":{"token":"a","scope":"b"}}});
    backup.validate()?;
    assert!(backup.preferences.get("unattendedActions").is_none());
    assert!(backup.preferences.get("accessDefaults").is_none());
    assert!(backup.preferences.get("agentMessages").is_none());
    let portable = backup.encode()?;
    let label_id = uuid();
    for (ids, valid) in [
        (json!([label_id]), true),
        (json!([label_id, label_id]), false),
        (json!([uuid()]), false),
    ] {
        let mut labeled: Backup = serde_json::from_slice(&portable)?;
        labeled.preferences["threadLabels"] = json!([{"id":label_id,"name":"CI","color":"#9771ee","description":"","revision":uuid()}]);
        labeled.conversations[0].thread["labelIds"] = ids;
        assert_eq!(labeled.validate().is_ok(), valid);
    }
    let mut held: Backup = serde_json::from_slice(&portable)?;
    held.conversations[0].outbox["steering_id"] = json!("one");
    held.conversations[0].outbox["queue"][0]["revision"] = json!("review");
    held.validate()?;
    assert_eq!(held.conversations[0].outbox["steering_id"], "one");
    held.conversations[0].outbox["steering_id"] = json!("gone");
    assert!(held.validate().is_err());
    assert!(!std::str::from_utf8(&portable)?.contains("provider-only"));
    let mut detached: Backup = serde_json::from_slice(&portable)?;
    let c = &mut detached.conversations[0];
    let file = json!({"id":"draft","name":"survey.csv","mimeType":"text/csv","data":"","stored":{"id":"local-only","size":2}});
    c.thread["draft"] = json!("Read");
    c.thread["draftFiles"] = json!([{"id":"draft","at":4}]);
    c.outbox["images"] = json!([file]);
    c.outbox["queue"][0] = json!({"id":"one","text":"Read","images":[file,{"mimeType":"image/png","data":"YQ=="}],"fileOffsets":[0,4]});
    detached.validate()?;
    let c = &detached.conversations[0];
    assert_eq!(c.thread["draft"], "Read\n[Reattach file: survey.csv]");
    assert_eq!(c.outbox["queue"][0]["fileOffsets"], json!([4]));
    assert!(!std::str::from_utf8(&detached.encode()?)?.contains("local-only"));
    let with_positions = || -> Result<Backup> {
        let mut candidate: Backup = serde_json::from_slice(&portable)?;
        let c = &mut candidate.conversations[0];
        c.thread["draft"] = json!("a💡b");
        c.thread["draftFiles"] = json!([{"id":"file","at":3}]);
        let image = json!({"mimeType":"text/plain","data":"YQ=="});
        c.outbox["queue"][0] =
            json!({"id":"one","text":"a💡b","images":[image,image],"fileOffsets":[1,3]});
        Ok(candidate)
    };
    let mut positioned = with_positions()?;
    positioned.validate()?;
    let mut reopened: Backup = serde_json::from_slice(&positioned.encode()?)?;
    reopened.validate()?;
    let c = &reopened.conversations[0];
    assert_eq!(c.thread["draftFiles"], json!([{"id":"file","at":3}]));
    assert_eq!(c.entries[1]["planEntries"][0]["content"], "Check routes");
    assert_eq!(c.entries[2]["text"], "Check paths");
    assert!(c.entries[2].get("planEntries").is_none());
    assert_eq!(c.entries[3]["declinedPlan"], "# Read this");
    assert_eq!(c.entries[3]["childPlan"], true);
    assert_eq!(c.outbox["queue"][0]["fileOffsets"], json!([1, 3]));
    for invalid in [
        json!([{"id":"gone","at":1}]),
        json!([{"id":"file","at":2}]),
        json!([{"id":"file","at":1},{"id":"file","at":3}]),
    ] {
        let mut candidate = with_positions()?;
        candidate.conversations[0].thread["draftFiles"] = invalid;
        assert!(candidate.validate().is_err());
    }
    for invalid in [json!([1]), json!([3, 1]), json!([1, 2]), json!([1, 5])] {
        let mut candidate = with_positions()?;
        candidate.conversations[0].outbox["queue"][0]["fileOffsets"] = invalid;
        assert!(candidate.validate().is_err());
    }
    let mut candidate = with_positions()?;
    let text = format!("tuki_secret_{} end", uuid());
    let c = &mut candidate.conversations[0];
    c.thread["draft"] = json!(text);
    c.thread["draftFiles"][0]["at"] = json!(text.len());
    candidate.validate()?;
    let mut masked: Backup = serde_json::from_slice(&candidate.encode()?)?;
    masked.validate()?;
    let saved = &masked.conversations[0].thread;
    assert_eq!(saved["draft"], "[credential hidden] end");
    assert_eq!(
        saved["draftFiles"][0]["at"],
        "[credential hidden] end".len()
    );
    for workspace in ["/example", "/other"] {
        let mut candidate: Backup = serde_json::from_slice(&portable)?;
        candidate.projects.push("/other".into());
        candidate.conversations.push(Conversation {
            profile: vec![],
            thread: json!({"id":uuid(),"workspace":workspace,"provider":"claude","title":"Related","sideChat":true,"parentId":id}),
            entries: vec![],
            outbox: Value::Null,
        });
        assert_eq!(candidate.validate().is_ok(), workspace == "/example");
    }
    let mut family: Backup = serde_json::from_slice(&portable)?;
    family.conversations.push(Conversation {
        profile: vec![],
        thread: json!({"id":uuid(),"workspace":"/example","provider":"claude","title":"Done",
            "parentId":id,"hasLocalTurn":true,"organization":{"type":"settled"},
            "organizedWith":id,"archived":true,"archivedWith":id}),
        entries: vec![],
        outbox: Value::Null,
    });
    family.validate()?;
    let mut reopened: Backup = serde_json::from_slice(&family.encode()?)?;
    reopened.validate()?;
    let child = &reopened.conversations[1].thread;
    assert_eq!(child["hasLocalTurn"], true);
    assert_eq!(child["organizedWith"], id);
    assert_eq!(child["archivedWith"], id);
    let future = now() + 60_000;
    for until in [future, 1, u64::MAX] {
        let mut candidate: Backup = serde_json::from_slice(&portable)?;
        candidate.conversations[0].thread["organization"] = json!({"type":"snoozed","until":until});
        if until == u64::MAX {
            assert!(candidate.validate().is_err());
        } else {
            candidate.validate()?;
            let state = &candidate.conversations[0].thread["organization"];
            assert_eq!(state["until"], until);
        }
    }
    let mut restored: Backup = serde_json::from_slice(&portable)?;
    restored.validate()?;
    let c = &restored.conversations[0];
    assert_eq!(c.entries[0]["text"], "Review");
    assert_eq!(c.entries[0]["images"][0]["name"], "notes.txt");
    assert_eq!(c.entries[5]["kind"], "edit");
    assert_eq!(c.entries[6]["toolKind"], "edit");
    assert_eq!(c.entries[4]["steered"], true);
    assert_eq!(c.entries[4]["text"], "Task from a linked computer");
    assert_eq!(c.outbox["queue"][0]["text"], "Review");
    assert_eq!(c.outbox["images"][0]["data"], "YQ==");
    assert_eq!(c.thread["draft"], "Review");
    restored.conversations[0].entries[0]["images"][0]["name"] = json!("../notes.txt");
    assert!(restored.validate().is_err());
    Ok(())
}
