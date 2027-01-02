//! Domain operations shared by the session runtime and registry.
pub mod sqlite;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tuki_protocol::{ProfileTotals, ProfileTurn};

/// Only finished turns are durable in this aggregate. The recorder overlays
/// the active clock and any writes waiting for a retry after a page read.
#[derive(Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct ProfileCheckpoint {
    pub totals: ProfileTotals,
    pub revision: u64,
    pub end: Option<u64>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ProfilePage {
    pub completed: ProfileCheckpoint,
    pub rows: Vec<ProfileTurn>,
    pub active: Option<ProfileTurn>,
    pub before_found: bool,
}

/// Replace only the changed suffix of a turn. A rejected prompt retracts its
/// provisional recording without affecting any neighboring turn.
#[derive(Clone)]
pub struct ProfileWrite {
    pub turn: tuki_protocol::ProfileTurn,
    pub from: usize,
    pub spans: Vec<tuki_protocol::ProfileSpan>,
    pub discard: bool,
}

pub(crate) fn check_profile_id(id: &str) -> Result<()> {
    let turn = uuid::Uuid::parse_str(id)?;
    if turn.get_version_num() != 4 || turn.to_string() != id {
        return Err("Invalid activity turn ID".into());
    }
    Ok(())
}

// Keep the rate limit independent of thread deletion without retaining repository names.
pub struct PullWake {
    pub pull: [u8; 32],
    pub at: u64,
}

pub enum Operation {
    CanWakePull(PullWake),
    ReadBoard {
        thread: String,
    },
    // Threads whose board has requests or linked readers.
    SharedBoards,
    WriteBoard {
        thread: String,
        previous: Option<String>,
        board: Option<Value>,
    },
    Workflows,
    SaveWorkflow {
        workflow: Value,
        delivery: Option<String>,
        // Every new delegated conversation belongs to the same durable checkpoint.
        children: Vec<(Value, Value, Vec<Value>)>,
    },
    WorkflowDelivery {
        id: String,
        digest: String,
    },
    DeleteWorkflow {
        id: String,
    },
    Schedules,
    SaveSchedule {
        task: Value,
        run: Option<(Value, Value)>,
    },
    DeleteSchedule {
        id: String,
    },
    SaveConversation {
        pull_wake: Option<PullWake>,
        folder: Option<tuki_protocol::ProjectFolder>,
        fork: Option<(Value, Option<Value>)>,
        thread: Value,
        outbox: Option<Value>,
        entries: Vec<Value>,
        profile: Vec<ProfileWrite>,
    },
    SaveTaskBlockers {
        thread: String,
        position: i64,
        task: String,
        blockers: Vec<String>,
    },
    Projects,
    ProjectFolders,
    ProjectResources {
        project: String,
    },
    SaveProjectResource {
        project: String,
        root: String,
        key: String,
        data: Option<tuki_protocol::ProjectResource>,
        previous: Option<String>,
    },
    HomeDraft {
        request: String,
        fingerprint: String,
    },
    CreateHomeDraft {
        request: String,
        fingerprint: String,
        thread: Value,
        folder: Option<tuki_protocol::ProjectFolder>,
    },
    RegisterFolder {
        folder: tuki_protocol::ProjectFolder,
        thread: Option<Value>,
    },
    PromoteScratch {
        folder: tuki_protocol::ProjectFolder,
    },
    AddProject {
        root: String,
    },
    UnregisterProject {
        root: String,
        preferences: Value,
        managed: bool,
    },
    ManagedWorktrees,
    BindWorktree {
        project_id: String,
        preferences: Option<Value>,
        thread: Value,
        outbox: Option<Value>,
        entries: Vec<Value>,
        created: bool,
        profile: Vec<ProfileWrite>,
    },
    Agents,
    SaveAgent {
        id: String,
        agent: Value,
    },
    UninstallAgent {
        id: String,
        preferences: Value,
    },
    LoadAgentAccounts,
    SaveAgentAccount {
        id: String,
        account: Value,
    },
    RemoveAgentAccount {
        id: String,
        preferences: Value,
    },
    RetiredAgents,
    RetireCandidate {
        id: String,
        install_id: String,
    },
    ForgetRetiredAgent {
        install_id: String,
    },
    Preferences,
    SavePreferences {
        value: Value,
    },
    PauseAutomations {
        preferences: Value,
        schedules: Vec<Value>,
        workflows: Vec<Value>,
    },
    Accounts,
    UsageLimits {
        start: u64,
    },
    SaveAccount {
        changed: bool,
        meters: Option<Value>,
        provider: String,
        root: String,
        account: Value,
    },
    Threads,
    LoadProfile {
        thread_id: String,
        before: Option<String>,
        turn: Option<String>,
        limit: u32,
    },
    BackupProfile {
        thread_id: String,
    },
    Histories {
        ids: Vec<String>,
    },
    Entries {
        id: String,
    },
    Outbox {
        id: String,
    },
    Usage {
        start: i64,
    },
    SaveUsage {
        usage: Value,
    },
    Truncate {
        thread: Value,
        outbox: Option<Value>,
        notice: Option<Value>,
        positions: Vec<i64>,
    },
    Recover {
        thread: Value,
        position: i64,
        entry: Value,
        outbox: Value,
    },
    CreateSideChat {
        thread: Value,
        outbox: Value,
        consumed_revision: Option<u32>,
    },
    UpdateThreadFields(Vec<(String, Value)>),
    ArchiveThreads {
        ids: Vec<String>,
        boards: BoardVersions,
        owner: String,
        archived: bool,
        replacement: Option<(tuki_protocol::ProjectFolder, Value)>,
    },
    Remove {
        ids: Vec<String>,
        boards: BoardVersions,
        parent: Option<String>,
        replacement: Option<(tuki_protocol::ProjectFolder, Value)>,
    },
    ImportThread {
        thread: Value,
        entries: Vec<Value>,
        outbox: Option<Value>,
        usage: Vec<Value>,
    },
    Imported {
        source: String,
    },
    MarkImported {
        source: String,
    },
}

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
pub trait Storage: Send {
    fn execute(&mut self, op: Operation) -> Result<Value>;
}

#[derive(Clone)]
pub struct Store(Arc<Mutex<Box<dyn Storage>>>);
impl Store {
    pub fn new(db: impl Storage + 'static) -> Self {
        Self(Arc::new(Mutex::new(Box::new(db))))
    }

    #[cfg(test)]
    pub(crate) fn in_memory() -> Self {
        Self::new(sqlite::Sqlite::open(std::path::Path::new(":memory:")).expect("test database"))
    }

    pub async fn run(&self, op: Operation) -> Result<Value> {
        let inner = self.0.clone();
        tokio::task::spawn_blocking(move || {
            let mut db = inner.lock().map_err(|_| "storage lock poisoned")?;
            db.execute(op)
        })
        .await?
    }
}

pub(crate) type BoardVersions = std::collections::BTreeMap<String, Option<[u8; 32]>>;

pub(crate) fn board_version(data: &str) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    Sha256::digest(data).into()
}
