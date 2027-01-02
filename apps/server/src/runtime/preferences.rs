//! Both viewer commands and agent tools edit the current host preferences.
use super::{
    Data, Hub, PauseAutomations, Result, SavePreferences, Store, UnregisterProject, Value, Viewer,
    agent_tools, json, merge, predictions, uuid, workflows,
};
use tuki_protocol::{HomePlacement, PreferencePatch, PromptSuggestions};

/// Never send conversation excerpts to a different account after removal or restore.
pub(super) fn disable_missing_suggestions(prefs: &mut Value, gone: impl Fn(&str) -> bool) {
    if let PromptSuggestions::Model { provider, .. } = predictions::git_choice(prefs)
        && gone(&provider)
    {
        prefs["gitSuggestions"] = json!(PromptSuggestions::Off);
    }
    if let PromptSuggestions::Model { provider, .. } = predictions::choice(prefs)
        && gone(&provider)
    {
        prefs["promptSuggestions"] = json!(PromptSuggestions::Off);
    }
}

const DEFAULT_THEME: &str = "tuki";
const LEGACY_THEME: &str = "laser";
pub(super) const BUILT_INS: [&str; 3] = [DEFAULT_THEME, "light", "system"];

#[derive(Clone, Copy)]
pub(super) enum LabFeature {
    Workflows,
    ScheduledTasks,
    Contexts,
    ThreadProfiler,
    PinnedPhrases,
    Home,
}

impl LabFeature {
    fn setting(self) -> (&'static str, &'static str) {
        match self {
            Self::Workflows => ("labWorkflows", "Workflows"),
            Self::ScheduledTasks => ("labScheduledTasks", "Scheduled tasks"),
            Self::Contexts => ("labContexts", "Contexts"),
            Self::ThreadProfiler => ("labThreadProfiler", "Thread profiler"),
            Self::PinnedPhrases => ("labPinnedPhrases", "Pinned phrases"),
            Self::Home => ("labHome", "Home"),
        }
    }
}

pub(super) fn agent_messages(prefs: &Value) -> tuki_protocol::AgentMessages {
    use tuki_protocol::AgentMessages::*;
    match prefs.get("agentMessages").and_then(Value::as_str) {
        Some("automatic") => Automatic,
        Some("onRequest") => OnRequest,
        _ => Off,
    }
}

pub(super) fn defaults() -> Value {
    json!({"theme":DEFAULT_THEME,"fontSize":14,"autoResume":true,"settleIdleDays":0,"settleClosedPulls":false,"provider":"claude","sendKey":"enter","overrides":{},"modelOverrides":{},"threadDefaults":{},"accessDefaults":{},"worktreeIncludes":{},
        "openLinksExternally":false,"promptSuggestions":PromptSuggestions::default(),"gitSuggestions":PromptSuggestions::default(),"defaultBrowserAccess":true,"defaultWorkspaceTools":true,"agentMessages":tuki_protocol::AgentMessages::OnRequest,
        "labWorkflows":false,"labScheduledTasks":false,"labContexts":false,"labThreadProfiler":false,
        "labPinnedPhrases":false,"labHome":false,"homeLayout":[]})
}

pub(super) fn normalize_theme_id(id: &mut String) -> bool {
    if id == LEGACY_THEME {
        *id = DEFAULT_THEME.into();
        return true;
    }
    false
}

// Migrate before adding defaults. An explicit "tuki" could select a custom
// palette, while an omitted theme and the old built-in both select the default.
pub(crate) fn migrate_theme(prefs: &mut Value) -> bool {
    let mut changed = false;
    for id in [DEFAULT_THEME, LEGACY_THEME] {
        let selected = id == DEFAULT_THEME && prefs["theme"] == id;
        let Some(themes) = prefs.get_mut("customThemes").and_then(Value::as_object_mut) else {
            break;
        };
        let Some(palette) = themes.remove(id) else {
            continue;
        };
        let mut name = String::from("tuki-custom");
        let mut suffix = 2;
        while themes.contains_key(&name) {
            name = format!("tuki-custom-{suffix}");
            suffix += 1;
        }
        themes.insert(name.clone(), palette);
        if selected {
            prefs["theme"] = Value::String(name);
        }
        changed = true;
    }
    if let Some(Value::String(id)) = prefs.get_mut("theme") {
        changed |= normalize_theme_id(id);
    }
    changed
}

pub(super) fn drop_account_models(prefs: &mut Value, gone: impl Fn(&str) -> bool) {
    if prefs["provider"].as_str().is_some_and(&gone) {
        prefs.as_object_mut().unwrap().remove("defaultModel");
    }
    if let Some(map) = prefs
        .get_mut("accessDefaults")
        .and_then(Value::as_object_mut)
    {
        map.retain(|id, _| !gone(id));
    }
    if let Some(scopes) = prefs
        .get_mut("threadDefaults")
        .and_then(Value::as_object_mut)
    {
        for settings in scopes.values_mut() {
            for key in ["effort", "approvals"] {
                if settings[key]["provider"].as_str().is_some_and(&gone) {
                    settings.as_object_mut().unwrap().remove(key);
                }
            }
        }
    }
    if let Some(mut models) = prefs.get_mut("modelOverrides").map(Value::take) {
        if let Some(map) = models.as_object_mut() {
            map.retain(|root, _| !prefs["overrides"][root].as_str().is_some_and(&gone));
        }
        prefs["modelOverrides"] = models;
    }
}

pub(super) fn valid_model(id: &str) -> bool {
    !id.is_empty() && id.len() <= 512 && id.trim() == id && !id.contains(char::is_control)
}

pub(super) fn loaded(value: &Value) -> Value {
    let mut prefs = defaults();
    merge(&mut prefs, value);
    prefs.as_object_mut().unwrap().remove("labApps");
    // Older profiles may omit these maps. Never index a malformed scalar as a map.
    for key in [
        "overrides",
        "modelOverrides",
        "threadDefaults",
        "accessDefaults",
        "worktreeIncludes",
        "projectTitles",
        "projectSnoozes",
        "projectIcons",
        "projectAppearances",
        "customThemes",
        "projectActions",
        "unattendedActions",
        "trackedRepositories",
    ] {
        if !prefs[key].is_object() {
            prefs[key] = json!({});
        }
    }
    if let Some(id) = prefs["theme"].as_str()
        && check_theme(&prefs, id).is_err()
    {
        // Keep the saved palette so its owner can repair it by name.
        prefs["theme"] = json!(DEFAULT_THEME);
    }
    prefs["agentMessages"] = json!(agent_messages(&prefs));
    prefs["gitSuggestions"] = json!(predictions::git_choice(&prefs));
    prefs["promptSuggestions"] = json!(predictions::choice(&prefs));
    // Saved separately from the defaults so a reset keeps the user's phrases.
    if !prefs["pinnedPhrases"].is_array() {
        prefs["pinnedPhrases"] = json!([]);
    }
    prefs
}

pub(super) fn check_home(layout: &[HomePlacement]) -> Result<()> {
    for (i, placed) in layout.iter().enumerate() {
        if layout[..i].iter().any(|p| p.section == placed.section) {
            return Err("Place each Home section once.".into());
        }
    }
    Ok(())
}

pub(super) fn check_theme(prefs: &Value, id: &str) -> Result<()> {
    if BUILT_INS.contains(&id) {
        return Ok(());
    }
    let palette = &prefs["customThemes"][id];
    if !palette.is_object() {
        return Err("Choose a saved theme or supply colors to create one.".into());
    }
    // Check the effective colors, including tokens inherited from the appearance.
    let color = |key: &str, dark: u32, light: u32| -> Result<f64> {
        let rgb = match palette["colors"].get(key) {
            Some(value) => value
                .as_str()
                .and_then(|s| s.strip_prefix('#'))
                .filter(|s| s.len() == 6)
                .and_then(|s| u32::from_str_radix(s, 16).ok())
                .ok_or_else(|| format!("Use #RRGGBB for {key}."))?,
            None if palette["appearance"] == "light" => light,
            None => dark,
        };
        let linear = |channel: u32| {
            let x = (channel & 255) as f64 / 255.;
            if x <= 0.04045 {
                x / 12.92
            } else {
                ((x + 0.055) / 1.055).powf(2.4)
            }
        };
        Ok(0.2126 * linear(rgb >> 16) + 0.7152 * linear(rgb >> 8) + 0.0722 * linear(rgb))
    };
    let surfaces = [
        ("background", color("background", 0x080b16, 0xfbfafd)?),
        ("surface", color("surface", 0x101421, 0xf3f2f6)?),
        ("raised", color("raised", 0x171d2b, 0xffffff)?),
        ("hover", color("hover", 0x1d2333, 0xe9e7ee)?),
    ];
    for (name, ink, hover_minimum) in [
        ("foreground", color("foreground", 0xfff8ec, 0x181b26)?, 4.5),
        ("muted", color("muted", 0xa0a7bc, 0x626579)?, 4.5),
        ("accent", color("accent", 0xff4274, 0xbf1046)?, 3.0),
        ("orange", color("orange", 0xff8755, 0xab420e)?, 3.0),
        ("lime", color("lime", 0xa4f542, 0x447a05)?, 3.0),
    ] {
        for (surface, fill) in surfaces {
            // Labels use foreground or muted on hover. The other colors mark controls.
            let minimum = if surface == "hover" {
                hover_minimum
            } else {
                4.5
            };
            let ratio = (ink.max(fill) + 0.05) / (ink.min(fill) + 0.05);
            if ratio < minimum {
                return Err(format!(
                    "Increase contrast for {name} on {surface} to at least {minimum}:1."
                )
                .into());
            }
        }
    }
    Ok(())
}

pub(super) fn apply_override(
    prefs: &mut Value,
    key: &str,
    root: &str,
    change: Option<Option<String>>,
) {
    match change {
        Some(Some(value)) => prefs[key][root] = json!(value),
        Some(None) => {
            if let Some(map) = prefs.get_mut(key).and_then(Value::as_object_mut) {
                map.remove(root);
            }
        }
        None => {}
    }
}

impl Hub {
    pub(super) async fn update_preferences(
        &self,
        v: &mut Viewer,
        changes: PreferencePatch,
    ) -> Result<()> {
        // Let a project edit already writing files finish before opt-out.
        let _writes = if changes.lab_contexts == Some(false) {
            Some(self.context_writes.lock().await)
        } else {
            None
        };
        let mut d = self.data.lock().await;
        v.check_connected()?;
        let next = d.patched_preferences(changes)?;
        d.save_preferences(&self.store, next).await
    }

    pub(super) async fn reset_preferences(&self) -> Result<()> {
        let _writes = self.context_writes.lock().await;
        let mut d = self.data.lock().await;
        let mut next = d.preferences.clone();
        merge(&mut next, &defaults());
        next.as_object_mut().unwrap().remove("defaultModel");
        d.save_preferences(&self.store, next).await
    }
}

pub(super) fn offers_auto(option: &tuki_protocol::ConfigOption, id: &str) -> bool {
    // Older adapters used the same IDs for different permissions.
    let mut choices = option.choices.iter().filter(|c| c.id == id);
    choices.next().is_some_and(|choice| match id {
        "agent" => choice.name.eq_ignore_ascii_case("Auto review"),
        "auto" => choice.name.eq_ignore_ascii_case("Auto"),
        _ => false,
    }) && choices.next().is_none()
}

pub(super) fn auto_access(provider: &str) -> Option<&'static str> {
    match tuki_protocol::agent_of(provider) {
        "codex" | "registry-codex-acp" => Some("agent"),
        "claude" | "registry-claude-acp" => Some("auto"),
        _ => None,
    }
}

impl Data {
    pub(super) fn lab_enabled(&self, feature: LabFeature) -> bool {
        self.preferences[feature.setting().0] == true
    }

    pub(super) fn require_lab(&self, feature: LabFeature) -> Result<()> {
        if !self.lab_enabled(feature) {
            return Err(format!("Turn on {} in Settings → Lab.", feature.setting().1).into());
        }
        Ok(())
    }

    pub(super) async fn load_preferences(
        &mut self,
        store: &Store,
        threads: &[Value],
    ) -> Result<()> {
        // Only pre-Lab profiles can inherit an opt-in. Persist it once so that
        // resolving the last approval doesn't hide the feature on next launch.
        let legacy_workflows = self.preferences.get("labWorkflows").is_none()
            && self
                .workflows
                .values()
                .any(|flow| flow.enabled || workflows::active(flow));
        // A one-shot is disabled as soon as it's claimed. Its thread can still
        // be waiting for a decision when the previous version exits.
        let legacy_tasks = self.preferences.get("labScheduledTasks").is_none()
            && (self.schedules.values().any(|task| task.enabled)
                || threads.iter().any(|thread| {
                    thread["scheduleStatus"] == "running"
                        && thread["scheduleId"]
                            .as_str()
                            .and_then(|id| self.schedules.get(id))
                            .and_then(|task| task.last_thread_id.as_deref())
                            .is_some_and(|id| thread["id"] == id)
                }));
        let mut saved = std::mem::take(&mut self.preferences);
        let theme_changed = migrate_theme(&mut saved);
        self.preferences = loaded(&saved);
        let mut assigned = false;
        for folder in &self.folders {
            if self.preferences["projectAppearances"][&folder.root].is_null() {
                assigned |= super::projects::appearance::assign(
                    &mut self.preferences,
                    folder,
                    Default::default(),
                )?;
            }
        }
        // A missing preferences row is the desktop legacy import signal.
        let assigned = assigned && saved.is_object();
        if legacy_workflows || legacy_tasks {
            if legacy_workflows {
                self.preferences["labWorkflows"] = json!(true);
            }
            if legacy_tasks {
                self.preferences["labScheduledTasks"] = json!(true);
            }
            saved = self.preferences.clone();
        } else if assigned {
            saved["projectAppearances"] = self.preferences["projectAppearances"].clone();
        }
        if legacy_workflows || legacy_tasks || assigned || theme_changed {
            store.run(SavePreferences { value: saved }).await?;
        }
        Ok(())
    }

    // Only explicit viewer creation applies these defaults. Reopening a saved
    // thread, handing off and starting unattended work never restore a grant.
    pub(super) fn apply_new_chat_access(&mut self, id: &str) -> Result<()> {
        self.prepare_host_mode(id)?;
        let browser = self.preferences["defaultBrowserAccess"] == true;
        let workspace = self.preferences["defaultWorkspaceTools"] == true;
        let chat = &mut self.thread(id)?.chat;
        chat.fields["browserAccess"] = json!(browser);
        chat.pending_workspace_tools = Some(tuki_protocol::WorkspaceTools {
            revision: uuid(),
            enabled: workspace,
        });
        Ok(())
    }

    pub(super) fn owns_other_folders(&self, root: &str) -> bool {
        self.folder(root).is_some_and(|folder| {
            folder.primary
                && self
                    .folders
                    .iter()
                    .any(|other| other.id == folder.id && other.root != root)
        })
    }

    pub(super) async fn unregister_project(
        &mut self,
        store: &Store,
        root: &str,
        managed: bool,
    ) -> Result<()> {
        if self.owns_other_folders(root) {
            return Err("Remove linked folders and worktrees before removing this project.".into());
        }
        let mut preferences = self.preferences.clone();
        if let Some(id) = self
            .folder(root)
            .filter(|f| f.primary)
            .and_then(|f| f.id.as_ref())
            && let Some(rows) = preferences["projectSnoozes"].as_object_mut()
        {
            rows.remove(id);
            if rows.is_empty() {
                preferences
                    .as_object_mut()
                    .unwrap()
                    .remove("projectSnoozes");
            }
        }
        for key in [
            "projectTitles",
            "projectIcons",
            "projectAppearances",
            "overrides",
            "modelOverrides",
            "threadDefaults",
            "worktreeIncludes",
            "projectActions",
            "unattendedActions",
            "trackedRepositories",
        ] {
            apply_override(&mut preferences, key, root, Some(None));
        }
        if let Some(groups) = preferences["trackedRepositories"].as_object_mut() {
            for group in groups.values_mut().filter_map(Value::as_array_mut) {
                group.retain(|repo| repo["path"] != root);
            }
        }
        store
            .run(UnregisterProject {
                root: root.into(),
                preferences: preferences.clone(),
                managed,
            })
            .await?;
        self.preferences = preferences;
        self.action_reviews.remove(root);
        self.projects.retain(|r| r != root);
        self.folders.retain(|folder| folder.root != root);
        self.resource_revision = uuid();
        self.managed_worktrees.remove(root);
        self.worktree_branches.remove(root);
        self.primary_branches.remove(root);
        self.unavailable_folders.remove(root);
        Ok(())
    }

    /// Keep one outstanding change per shared setting. The receipt is saved
    /// with the setting, so a failed write cannot advertise an undo.
    pub(super) fn record_agent_settings(
        &self,
        next: &mut Value,
        caller: &agent_tools::Caller,
    ) -> Result<()> {
        let provider = &caller.live_thread(self)?.meta.provider;
        let mut changes = self.preferences["agentChanges"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        for field in ["fontSize", "sendKey", "theme", "provider"] {
            let theme = next["theme"].as_str().unwrap_or_default();
            let palette = field == "theme"
                && self.preferences["customThemes"][theme] != next["customThemes"][theme];
            if self.preferences[field] == next[field] && !palette {
                continue;
            }
            changes.retain(|c| c["field"] != field);
            let mut item = json!({"id":uuid(),"field":field,"before":self.preferences[field],"after":next[field],
                "threadId":caller.id,"provider":provider});
            if field == "provider" && self.preferences["defaultModel"].is_string() {
                item["previousModel"] = self.preferences["defaultModel"].clone();
            }
            if palette {
                item["previousPalette"] = self.preferences["customThemes"][theme].clone();
                item["palette"] = next["customThemes"][theme].clone();
            }
            changes.push(item);
        }
        if !changes.is_empty() {
            next["agentChanges"] = json!(changes);
        }
        Ok(())
    }

    pub(super) fn review_agent_setting(&self, id: &str, undo: bool) -> Result<Value> {
        const STALE: &str = "This setting changed. Review the current value in Settings.";
        let mut next = self.preferences.clone();
        let changes = next["agentChanges"].as_array_mut().ok_or(STALE)?;
        let index = changes.iter().position(|c| c["id"] == id).ok_or(STALE)?;
        let change = changes.remove(index);
        if undo {
            let field = change["field"].as_str().ok_or(STALE)?;
            if !matches!(field, "fontSize" | "sendKey" | "theme" | "provider")
                || next[field] != change["after"]
            {
                return Err(STALE.into());
            }
            if let Some(palette) = change.get("palette") {
                let name = change["after"].as_str().ok_or(STALE)?;
                if field != "theme" || next["customThemes"][name] != *palette {
                    return Err(STALE.into());
                }
                if change["previousPalette"].is_null() {
                    next["customThemes"]
                        .as_object_mut()
                        .ok_or(STALE)?
                        .remove(name);
                } else {
                    next["customThemes"][name] = change["previousPalette"].clone();
                }
            }
            let patch = serde_json::from_value(json!({(field):change["before"]}))?;
            next[field] = self.patched_preferences(patch)?[field].clone();
            if field == "provider" {
                if let Some(model) = change.get("previousModel") {
                    next["defaultModel"] = model.clone();
                } else {
                    next.as_object_mut().unwrap().remove("defaultModel");
                }
            }
            if field == "theme" {
                check_theme(&next, next[field].as_str().ok_or(STALE)?)?;
            }
        }
        Ok(next)
    }

    pub(super) fn patched_preferences(&self, mut changes: PreferencePatch) -> Result<Value> {
        if let Some(theme) = &mut changes.theme {
            normalize_theme_id(theme);
            check_theme(&self.preferences, theme)?;
        }
        if changes
            .default_model
            .as_deref()
            .is_some_and(|id| changes.provider.is_none() || !valid_model(id))
        {
            return Err("Choose a model and its provider.".into());
        }
        if let Some(provider) = &changes.provider {
            agent_tools::validate_provider(self, provider)?;
        }
        if changes.settle_idle_days.is_some_and(|days| days > 3650) {
            return Err("Choose at most 3650 idle days.".into());
        }
        if changes.font_size.is_some_and(|n| !(12..=22).contains(&n))
            || changes
                .send_key
                .as_deref()
                .is_some_and(|s| !matches!(s, "enter" | "mod-enter"))
        {
            return Err("Invalid font size or send shortcut.".into());
        }
        for choice in [&changes.prompt_suggestions, &changes.git_suggestions]
            .into_iter()
            .flatten()
        {
            predictions::check_choice(self, choice)?;
        }
        if let Some(layout) = &changes.home_layout {
            self.require_lab(LabFeature::Home)?;
            check_home(layout)?;
            let expected = changes
                .expected_home_layout
                .take()
                .ok_or("Update Tuki and reopen Customize Home before saving.")?;
            if self.preferences["homeLayout"] != serde_json::to_value(expected)? {
                return Err(tuki_protocol::WorkspaceErrorCode::HomeLayoutChanged.into());
            }
        } else if changes.expected_home_layout.is_some() {
            return Err("Specify a Home layout to save.".into());
        }
        let patch = serde_json::to_value(changes)?;
        if patch == json!({}) {
            return Err("Specify a setting to change.".into());
        }
        let mut prefs = self.preferences.clone();
        if patch["provider"].is_string() {
            prefs.as_object_mut().unwrap().remove("defaultModel");
        }
        merge(&mut prefs, &patch);
        Ok(prefs)
    }

    pub(super) fn patched_project_preferences(
        &self,
        root: &str,
        mut title: Option<Option<String>>,
        mut icon: Option<Option<String>>,
        provider: Option<Option<String>>,
    ) -> Result<Value> {
        self.check_project(root)?;
        if title.is_none() && icon.is_none() && provider.is_none() {
            return Err("Specify a project setting to change.".into());
        }
        for (change, limit) in [(&mut title, 100), (&mut icon, 4)] {
            if let Some(Some(value)) = change {
                if value.trim().is_empty() || value.chars().any(char::is_control) {
                    return Err("Choose a nonempty, single-line project label.".into());
                }
                if value.chars().count() > limit {
                    return Err(format!("Use at most {limit} characters.").into());
                }
                *value = value.trim().to_owned();
            }
        }
        if let Some(Some(id)) = &provider {
            agent_tools::validate_provider(self, id)?;
        }
        let mut prefs = self.preferences.clone();
        apply_override(&mut prefs, "projectTitles", root, title);
        if icon.is_some()
            && let Some(a) = prefs
                .get_mut("projectAppearances")
                .and_then(|all| all.get_mut(root))
                .and_then(Value::as_object_mut)
        {
            a.remove("icon");
        }
        apply_override(&mut prefs, "projectIcons", root, icon);
        if provider.is_some() {
            apply_override(&mut prefs, "modelOverrides", root, Some(None));
        }
        apply_override(&mut prefs, "overrides", root, provider);
        Ok(prefs)
    }

    pub(super) async fn change_project_display(
        &mut self,
        store: &Store,
        project_id: &str,
        title: Option<Option<String>>,
        icon: Option<Option<String>>,
        appearance: Option<tuki_protocol::ProjectAppearanceEdit>,
    ) -> Result<()> {
        let project = self
            .project_by_id(project_id)
            .ok_or("Project is no longer registered.")?;
        if icon.is_some() && appearance.as_ref().is_some_and(|edit| edit.icon.is_some()) {
            return Err("Choose only one project icon.".into());
        }
        let mut next = if title.is_some() || icon.is_some() || appearance.is_none() {
            self.patched_project_preferences(&project.root, title, icon, None)?
        } else {
            self.check_project(&project.root)?;
            self.preferences.clone()
        };
        if let Some(edit) = appearance {
            if edit == Default::default() {
                return Err("Specify an icon or color.".into());
            }
            super::projects::appearance::assign(&mut next, project, edit)?;
        }
        self.save_preferences(store, next).await
    }

    pub(super) async fn change_thread_defaults(
        &mut self,
        store: &Store,
        root: Option<String>,
        expected: tuki_protocol::ThreadDefaults,
        defaults: tuki_protocol::ThreadDefaults,
    ) -> Result<()> {
        if let Some(path) = &root {
            self.check_project(path)?;
        }
        let key = root.as_deref().unwrap_or("");
        let current = &self.preferences["threadDefaults"][key];
        if !current.is_null() && *current != json!(expected)
            || current.is_null() && expected != tuki_protocol::ThreadDefaults::default()
        {
            return Err("New thread settings changed. Review them again.".into());
        }
        for option in [&defaults.effort, &defaults.approvals]
            .into_iter()
            .flatten()
        {
            agent_tools::validate_provider(self, &option.provider)?;
            if !valid_model(&option.value) {
                return Err("Choose an available agent setting.".into());
            }
        }
        if defaults.branch_prefix.as_deref().is_some_and(|s| {
            s.len() > 80
                || s.starts_with(['-', '/'])
                || s.contains("//")
                || !s
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_/".contains(&c))
        }) {
            return Err(
                "Use letters, numbers, hyphens, underscores and slashes in the branch prefix."
                    .into(),
            );
        }
        if defaults.worktree_folder.as_deref().is_some_and(|s| {
            s.len() > 4096 || !std::path::Path::new(s).is_absolute() || s.contains(char::is_control)
        }) {
            return Err("Choose an absolute path for new worktrees.".into());
        }
        let mut next = self.preferences.clone();
        if defaults == tuki_protocol::ThreadDefaults::default() {
            apply_override(&mut next, "threadDefaults", key, Some(None));
        } else {
            next["threadDefaults"][key] = json!(defaults);
        }
        self.save_preferences(store, next).await
    }

    pub(super) fn access_default(&self, provider: &str) -> Option<&Value> {
        let saved = &self.preferences["accessDefaults"][provider];
        (saved["revision"].is_string()
            && saved["installation"] == self.provider_revision(provider)
            && saved["value"].as_str().is_some_and(|mode| {
                crate::agent::is_review_mode(mode)
                    || crate::updates::full_access(mode)
                    || auto_access(provider) == Some(mode)
            }))
        .then_some(saved)
    }

    pub(super) fn draft_preference(&self, root: &str, key: &str) -> &Value {
        self.matching_draft_preference(root, key, |_| true)
    }

    pub(super) fn draft_approval(&self, root: &str, provider: &str) -> &Value {
        self.matching_draft_preference(root, "approvals", |choice| choice["provider"] == provider)
    }

    fn matching_draft_preference(
        &self,
        root: &str,
        key: &str,
        matches: impl Fn(&Value) -> bool,
    ) -> &Value {
        let settings = &self.preferences["threadDefaults"];
        let primary = self.primary_folder(root).map(|f| f.root.as_str());
        [Some(root), primary, Some("")]
            .into_iter()
            .flatten()
            .filter_map(|scope| settings[scope].get(key))
            .find(|choice| matches(choice))
            .unwrap_or(&Value::Null)
    }

    pub(super) async fn change_project_provider(
        &mut self,
        store: &Store,
        root: String,
        provider: Option<String>,
        model: Option<String>,
    ) -> Result<()> {
        if model
            .as_deref()
            .is_some_and(|id| provider.is_none() || !valid_model(id))
        {
            return Err("Choose a model and its provider.".into());
        }
        let mut prefs = self.patched_project_preferences(&root, None, None, Some(provider))?;
        apply_override(&mut prefs, "modelOverrides", &root, Some(model));
        self.save_preferences(store, prefs).await
    }

    pub(super) async fn save_preferences(&mut self, store: &Store, mut value: Value) -> Result<()> {
        // Invalidate even if another viewer later puts the same value back.
        if let Some(mut changes) = value.get_mut("agentChanges").map(Value::take) {
            if let Some(list) = changes.as_array_mut() {
                list.retain(|c| {
                    c["field"].as_str().is_some_and(|field| {
                        value[field] == c["after"]
                            && (field != "provider" || value["defaultModel"].is_null())
                    })
                });
            }
            value["agentChanges"] = changes;
        }
        if self.preferences == value {
            return Ok(());
        }
        self.pause_project(store, value, &Default::default()).await
    }

    pub(super) async fn pause_project(
        &mut self,
        store: &Store,
        value: Value,
        roots: &std::collections::HashSet<String>,
    ) -> Result<()> {
        let mut flows = Vec::new();
        let mut tasks = Vec::new();
        let disable_flows =
            self.lab_enabled(LabFeature::Workflows) && value["labWorkflows"] != true;
        if disable_flows || !roots.is_empty() {
            if disable_flows && self.workflows.values().any(workflows::active) {
                return Err(
                    "Finish or cancel active workflows before turning off Workflows.".into(),
                );
            }
            for flow in self
                .workflows
                .values()
                .filter(|flow| flow.enabled && (disable_flows || roots.contains(&flow.root)))
            {
                let mut paused = flow.clone();
                paused.enabled = false;
                paused.next_run_at = None;
                paused.revision = uuid();
                flows.push(paused);
            }
        }
        let disable_tasks =
            self.lab_enabled(LabFeature::ScheduledTasks) && value["labScheduledTasks"] != true;
        if disable_tasks || !roots.is_empty() {
            for task in self
                .schedules
                .values()
                .filter(|task| task.enabled && (disable_tasks || roots.contains(&task.spec.root)))
            {
                let mut paused = task.clone();
                paused.enabled = false;
                paused.next_run_at = None;
                paused.revision = uuid();
                paused.edit_revision = None;
                tasks.push(paused);
            }
        }
        // No catch-up after opting back in. Commit the pauses and the switches
        // together before publishing either to viewers or the scheduler.
        if flows.is_empty() && tasks.is_empty() {
            store
                .run(SavePreferences {
                    value: value.clone(),
                })
                .await?;
        } else {
            store
                .run(PauseAutomations {
                    preferences: value.clone(),
                    schedules: tasks.iter().map(|task| json!(task)).collect(),
                    workflows: flows.iter().map(|flow| json!(flow)).collect(),
                })
                .await?;
            for flow in flows {
                self.workflows.insert(flow.id.clone(), flow);
            }
            for task in tasks {
                self.schedules.insert(task.id.clone(), task);
            }
        }
        self.apply_preferences(value);
        Ok(())
    }

    pub(super) fn apply_preferences(&mut self, value: Value) {
        let suggestions = predictions::choice(&value) != predictions::choice(&self.preferences);
        if self.preferences["agentMessages"] != value["agentMessages"] {
            for t in self.threads.values_mut() {
                t.clear_message_request();
            }
        }
        // Removing a queued model can resume setup without another settings event.
        // Revoke unused consent in every waiting thread as soon as its default changes.
        if self.preferences["accessDefaults"] != value["accessDefaults"] {
            for t in self.threads.values_mut() {
                let provider = &t.meta.provider;
                if self.preferences["accessDefaults"][provider] != value["accessDefaults"][provider]
                {
                    t.chat.access_default = None;
                }
            }
        }
        if self.preferences["projectTitles"] != value["projectTitles"]
            || self.preferences["projectSnoozes"] != value["projectSnoozes"]
        {
            self.resource_revision = uuid();
        }
        self.preferences = value;
        if suggestions {
            self.reset_suggestions();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::Preferences;

    #[test]
    fn launch_does_not_grant_saved_access_to_a_session_started_by_another_viewer() -> Result<()> {
        let mut data = Data {
            preferences: json!({"accessDefaults":{"codex":{"value":"agent-full-access","revision":"saved","installation":null}}}),
            ..Data::default()
        };
        assert!(data.access_default("codex").is_some());
        let thread = data.compose_thread(
            "project".into(),
            Some("codex".into()),
            json!({"sessionId":"existing"}),
        )?;
        assert!(thread.can_prepare_at_launch());
        let id = thread.id();
        data.threads.insert(id.clone(), thread);
        data.prepare_host_mode(&id)?;
        let thread = data.thread(&id)?;
        assert!(thread.meta.fields["initialMode"].is_null());
        assert!(thread.chat.access_default.is_none());
        assert!(thread.chat.auto_access.is_none());
        Ok(())
    }

    #[test]
    fn auto_requires_one_unambiguous_advertised_choice() {
        let mut option: tuki_protocol::ConfigOption = serde_json::from_value(json!({
            "id":"mode","name":"Access","boolean":false,"value":"plan",
            "choices":[{"id":"agent","name":"Agent"}]
        }))
        .unwrap();
        assert!(!offers_auto(&option, "agent"));
        option.choices[0].name = "Auto review".into();
        assert!(offers_auto(&option, "agent"));
        option.choices.push(option.choices[0].clone());
        assert!(!offers_auto(&option, "agent"));
    }

    #[test]
    fn removing_a_provider_retires_undo_in_both_directions() {
        let data = Data {
            preferences: json!({"provider":"second","agentChanges":[
                {"field":"provider","before":"first","after":"second"},{"field":"fontSize"}
            ]}),
            ..Data::default()
        };
        for removed in ["first", "second"] {
            assert_eq!(
                data.preferences_without(|id| id == removed)["agentChanges"],
                json!([{"field":"fontSize"}])
            );
        }
        assert_eq!(
            data.preferences_without(|_| false)["agentChanges"],
            data.preferences["agentChanges"]
        );
    }

    #[tokio::test]
    async fn assigning_project_appearance_preserves_unrelated_saved_preferences() -> Result<()> {
        let store = Store::in_memory();
        let mut data = Data::default();
        data.folders.push(tuki_protocol::ProjectFolder {
            id: Some("garden".into()),
            root: "garden".into(),
            name: "Garden".into(),
            primary: true,
            kind: tuki_protocol::ProjectFolderKind::External,
        });
        data.load_preferences(&store, &[]).await?;
        assert!(store.run(Preferences).await?.is_null());

        // The runtime substitutes the default for a missing palette. Keep the saved choice.
        data.preferences = json!({"theme":"fog","fontSize":20});
        data.load_preferences(&store, &[]).await?;
        assert_eq!(data.preferences["theme"], "tuki");
        let mut saved = store.run(Preferences).await?;
        let appearances = saved
            .as_object_mut()
            .unwrap()
            .remove("projectAppearances")
            .unwrap();
        assert_eq!(appearances["garden"]["suggestedIcon"], "sprout");
        assert_eq!(saved, json!({"theme":"fog","fontSize":20}));
        Ok(())
    }

    #[tokio::test]
    async fn theme_upgrade_updates_only_existing_profiles() -> Result<()> {
        let store = Store::in_memory();
        let mut data = Data::default();
        data.load_preferences(&store, &[]).await?;
        assert!(store.run(Preferences).await?.is_null());
        assert_eq!(data.preferences["theme"], "tuki");

        data.preferences = json!({"theme":"laser","fontSize":20});
        data.load_preferences(&store, &[]).await?;
        assert_eq!(data.preferences["theme"], "tuki");
        assert_eq!(
            store.run(Preferences).await?,
            json!({"theme":"tuki","fontSize":20})
        );
        Ok(())
    }

    #[test]
    fn unreadable_saved_theme_is_retained_but_not_applied() {
        for (appearance, colors) in [
            ("light", json!({"accent":"#ffffff"})),
            ("dark", json!({"accent":"#abcdef","surface":"#ffffff"})),
        ] {
            let saved = json!({"theme":"fog","customThemes":{"fog":{"appearance":appearance,"colors":colors}}});
            let prefs = loaded(&saved);
            assert_eq!(prefs["theme"], "tuki");
            assert_eq!(prefs["customThemes"], saved["customThemes"]);
            assert!(check_theme(&prefs, "fog").is_err());
        }
    }

    #[test]
    fn theme_upgrade_preserves_unselected_palettes_without_shadowing_the_default() {
        let mut prefs = json!({"customThemes":{
            "tuki":{"appearance":"light"},"laser":{"appearance":"dark"}
        }});
        assert!(migrate_theme(&mut prefs));
        assert_eq!(loaded(&prefs)["theme"], "tuki");
        assert_eq!(
            prefs,
            json!({"customThemes":{
                "tuki-custom":{"appearance":"light"},"tuki-custom-2":{"appearance":"dark"}
            }})
        );
        assert!(!migrate_theme(&mut prefs));
    }

    #[tokio::test]
    async fn theme_upgrade_keeps_a_selected_custom_palette_at_the_first_free_name() -> Result<()> {
        let store = Store::in_memory();
        let original = json!({"appearance":"dark","colors":{"accent":"#55bcff"}});
        let neighbor = json!({"appearance":"light","colors":{"accent":"#3456aa"}});
        let prior = json!({
            "theme":"tuki","fontSize":18,"labContexts":true,
            "customThemes":{"tuki":original,"tuki-custom":neighbor,"tuki-custom-3":neighbor}
        });
        store.run(SavePreferences { value: prior }).await?;
        let mut data = Data {
            preferences: store.run(Preferences).await?,
            ..Data::default()
        };
        data.load_preferences(&store, &[]).await?;
        let saved = store.run(Preferences).await?;
        assert_eq!(saved["theme"], "tuki-custom-2");
        assert_eq!(
            saved["customThemes"],
            json!({"tuki-custom":neighbor,"tuki-custom-2":original,"tuki-custom-3":neighbor})
        );
        assert_eq!(saved["fontSize"], 18);
        assert_eq!(saved["labContexts"], true);
        assert!(saved.get("labWorkflows").is_none());
        assert!(saved.get("labScheduledTasks").is_none());
        assert_eq!(data.preferences["theme"], "tuki-custom-2");
        let first_load = data.preferences.clone();
        data.preferences = saved.clone();
        data.load_preferences(&store, &[]).await?;
        assert_eq!(data.preferences, first_load);
        assert_eq!(store.run(Preferences).await?, saved);

        for (theme, expected) in [
            ("laser", "tuki"),
            ("tuki", "tuki"),
            ("tuki-custom", "tuki-custom"),
        ] {
            let changes = serde_json::from_value(json!({"theme":theme}))?;
            let patched = data.patched_preferences(changes)?;
            assert_eq!(patched["theme"], expected);
            assert_eq!(patched["customThemes"], saved["customThemes"]);
        }
        assert!(
            data.patched_preferences(serde_json::from_value(json!({"theme":"unknown"}))?)
                .is_err()
        );
        Ok(())
    }
}
