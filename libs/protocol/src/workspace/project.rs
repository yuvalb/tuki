use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ProjectFolderKind {
    External,
    Managed,
    Linked,
    Worktree,
    Scratch,
}

/// The project groups conversations. The exact root still scopes file access.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ProjectFolder {
    pub id: Option<String>,
    pub name: String,
    pub root: String,
    pub primary: bool,
    pub kind: ProjectFolderKind,
}

#[derive(Serialize, Deserialize, TS)]
pub struct ProjectEdit {
    pub revision: String,
    pub instructions: String,
    pub memory: String,
    pub notes: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ResourceCategory {
    Issue,
    Pull,
    Documentation,
    Website,
    File,
    Folder,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ResourceSource {
    Thread,
    Created,
    Agent,
}

#[serde_with::skip_serializing_none]
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(optional_fields)]
pub struct ProjectResource {
    pub revision: String,
    pub category: ResourceCategory,
    pub target: String,
    pub title: String,
    pub description: String,
    pub source: ResourceSource,
    pub status: Option<String>,
    pub root: Option<String>,
}

/// Private response to the requesting viewer. Never part of a workspace snapshot.
#[derive(Serialize, TS)]
pub struct ProjectContext {
    pub revision: String,
    pub instructions: String,
    pub memory: String,
    pub notes: String,
    pub directory: String,
    pub applied: bool,
}

/// An omitted override preserves the saved value. Explicit null clears it.
pub fn project_override<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(d).map(Some)
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum WorktreeHook {
    Setup,
    Cleanup,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum JobResource {
    Light,
    Heavy,
    Performance,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum JobWait {
    Job(String),
    EarlierJobs,
    Slots,
    Cpu,
    Memory,
    Capacity,
}

#[derive(Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ManagedJob {
    pub id: String,
    pub label: String,
    pub resource: JobResource,
    pub thread_id: Option<String>,
    pub workflow_id: Option<String>,
    pub running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub waiting: Option<JobWait>,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ProjectAction {
    pub id: String,
    pub label: String,
    pub command: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub resource: Option<JobResource>,
    pub hook: Option<WorktreeHook>,
    pub preview: Option<String>,
}

#[serde_with::skip_serializing_none]
#[derive(Serialize, TS)]
#[ts(optional_fields)]
pub struct ProjectActions {
    pub revision: String,
    pub shared: Vec<ProjectAction>,
    pub local: Vec<ProjectAction>,
    /// Reviewed for this server run and the exact files on disk.
    pub trusted: Vec<String>,
    /// Workflows may run these after a restart or a commit, until the
    /// approved definition, branch or checkout changes.
    pub unattended: Vec<String>,
    /// Approved earlier with another command, branch or checkout. The action can
    /// be missing from both lists. Workflows cannot run these until someone
    /// reviews them or that state returns.
    #[serde(rename = "unattendedChanged")]
    pub unattended_changed: Vec<String>,
    pub conflict: Option<String>,
    /// Why tuki.json supplies no actions. Local actions remain available.
    pub problem: Option<String>,
}

#[serde_with::skip_serializing_none]
#[derive(Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
#[ts(optional_fields)]
pub enum ProjectActionCommand {
    Inspect,
    Save {
        revision: String,
        action: ProjectAction,
    },
    Delete {
        revision: String,
        id: String,
    },
    Trust {
        revision: String,
        id: String,
        trusted: bool,
    },
    Unattended {
        setup: Option<bool>,
        revision: String,
        id: String,
        allowed: bool,
    },
    Run {
        revision: String,
        id: String,
        terminal_id: String,
        verification: Option<VerificationTarget>,
    },
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrackedRepository {
    pub id: String,
    pub path: String,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RepositoryTarget {
    pub thread_id: String,
    pub id: String,
}

#[derive(Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum VerificationScope {
    Focused,
    Full,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VerificationTarget {
    pub link_revision: String,
    pub scope: VerificationScope,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum CheckoutState {
    Clean,
    Modified,
    Unknown,
    Changed,
}

#[derive(Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum VerificationExit {
    Passed,
    Failed,
    Interrupted,
    Unconfirmed,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LocalCheck {
    pub id: String,
    pub link_revision: String,
    pub repo: String,
    pub action_id: String,
    pub scope: VerificationScope,
    pub commit: Option<String>,
    pub checkout: CheckoutState,
    pub exit: VerificationExit,
    pub started_at: u64,
}

/// Missing fields keep their value. Null restores automatic selection for just that field.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectAppearanceEdit {
    #[serde(
        default,
        deserialize_with = "project_override",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub icon: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "project_override",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub color: Option<Option<IconColor>>,
}

/// A small dictionary shared by the name preview and the host. In a tie the host
/// can use the first message to disambiguate a project later.
pub const PROJECT_ICON_MODIFIERS: &[&str] = &["trip", "trips", "web", "mobile"];
pub const PROJECT_ICONS: &[(&str, IconColor, &str)] = &[
    (
        "sprout",
        IconColor::Green,
        "garden gardening plant plants seeds orchard farm גינה צמחים",
    ),
    (
        "leaf",
        IconColor::Teal,
        "nature ecology sustainability forest",
    ),
    (
        "cloud-rain",
        IconColor::Blue,
        "weather forecast rain climate rainfall מזג תחזית",
    ),
    (
        "plane",
        IconColor::Blue,
        "flight flights travel trip trips itinerary vacation טיול טיסות",
    ),
    ("map", IconColor::Teal, "map maps navigation routes gps מפה"),
    (
        "mountain",
        IconColor::Orange,
        "hike trails trail hiking alpine mountain",
    ),
    (
        "wallet",
        IconColor::Teal,
        "budget expenses spending money finance finances תקציב",
    ),
    (
        "credit-card",
        IconColor::Purple,
        "payments checkout billing invoices invoice",
    ),
    (
        "book-open",
        IconColor::Purple,
        "book books reading library documentation docs ספרים",
    ),
    (
        "headphones",
        IconColor::Pink,
        "podcast podcasts audio music sound recording מוזיקה",
    ),
    (
        "camera",
        IconColor::Orange,
        "photo photos camera photography gallery video תמונות",
    ),
    (
        "house",
        IconColor::Orange,
        "house smarthome homeassistant apartment renovation בית",
    ),
    (
        "palette",
        IconColor::Pink,
        "design branding colors palette artwork illustration עיצוב",
    ),
    (
        "gamepad-2",
        IconColor::Purple,
        "game gaming games arcade משחק",
    ),
    (
        "database",
        IconColor::Blue,
        "database databases sql sqlite postgres storage",
    ),
    (
        "server",
        IconColor::Teal,
        "api backend server servers infra infrastructure",
    ),
    (
        "globe",
        IconColor::Blue,
        "website websites frontend browser web אתר",
    ),
    ("smartphone", IconColor::Purple, "mobile android ios phone"),
    (
        "terminal",
        IconColor::Green,
        "cli terminal shell scripts automation",
    ),
    (
        "chart-column",
        IconColor::Orange,
        "analytics reports metrics dashboard statistics",
    ),
    (
        "flask-conical",
        IconColor::Purple,
        "science chemistry experiment experiments research lab מחקר",
    ),
    (
        "wrench",
        IconColor::Orange,
        "tools workshop repairs maintenance",
    ),
    (
        "utensils",
        IconColor::Red,
        "food recipes recipe cooking kitchen restaurant מתכונים",
    ),
    ("heart", IconColor::Red, "fitness health workout training"),
    (
        "calendar",
        IconColor::Blue,
        "calendar schedule events appointments",
    ),
    (
        "shopping-cart",
        IconColor::Green,
        "shop store commerce ecommerce shopping",
    ),
    (
        "lock",
        IconColor::Yellow,
        "security privacy auth authentication",
    ),
    ("mail", IconColor::Blue, "email mail newsletter inbox"),
    (
        "message-square",
        IconColor::Teal,
        "chat messaging conversation messages",
    ),
    ("bird", IconColor::Pink, "bird parrot birds תוכי"),
];
