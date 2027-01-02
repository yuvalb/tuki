//! Portable records shared by the workspace validator and database importer.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tuki_protocol::{ProfileTurn, ProjectFolder, ScheduledTask};

// Keep the references needed to validate a streamed backup across conversation records.
pub(crate) type Family =
    std::collections::HashMap<String, (Option<String>, String, bool, Vec<String>)>;

#[derive(Serialize, Deserialize)]
pub(crate) struct Backup {
    pub created: u64,
    pub projects: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<ProjectFolder>,
    pub preferences: Value,
    pub conversations: Vec<Conversation>,
    pub schedules: Vec<ScheduledTask>,
    pub usage: Vec<Value>,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Conversation {
    pub thread: Value,
    pub entries: Vec<Value>,
    pub outbox: Value,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub profile: Vec<ProfileTurn>,
}
