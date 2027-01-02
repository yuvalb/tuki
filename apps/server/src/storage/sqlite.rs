use super::{Operation, Result, Storage};
use crate::project::external_folder;
use rusqlite::{Connection, OptionalExtension, Params, params};
use serde_json::{Value, json};
use std::path::Path;
use tuki_protocol::{ProjectFolder, ProjectFolderKind};

pub(crate) mod backup;
mod profile;

pub(crate) fn busy(error: &(dyn std::error::Error + 'static)) -> bool {
    error
        .downcast_ref::<rusqlite::Error>()
        .and_then(rusqlite::Error::sqlite_error_code)
        == Some(rusqlite::ErrorCode::DatabaseBusy)
}

#[derive(Debug)]
pub enum ProfileError {
    Empty,
    Unrecognized,
    Newer,
    InvalidRecord,
}

impl std::fmt::Display for ProfileError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Empty => "The existing history database is empty.",
            Self::Unrecognized => "This is not a Tuki history database.",
            Self::Newer => "A newer version of Tuki created this profile.",
            Self::InvalidRecord => "A conversation record does not match its database key.",
        })
    }
}

impl std::error::Error for ProfileError {}

pub struct Sqlite(Connection);
impl Sqlite {
    pub fn open(path: &Path) -> Result<Self> {
        let existing = path != Path::new(":memory:") && path.try_exists()?;
        if existing && path.metadata()?.len() == 0 {
            return Err(ProfileError::Empty.into());
        }
        let mut db = Connection::open(path)?;
        // Refuse a newer profile before changing its journal mode or schema.
        let version = db.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))?;
        if version > 1 {
            return Err(ProfileError::Newer.into());
        }
        if existing
            && (version != 1
                || !db.query_row(
                    "SELECT count(*) = 4 FROM sqlite_master WHERE type='table'
             AND name IN ('projects','threads','entries','outbox')",
                    [],
                    |row| row.get::<_, bool>(0),
                )?)
        {
            return Err(ProfileError::Unrecognized.into());
        }
        db.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;",
        )?;
        if version == 0 {
            db.execute_batch(include_str!("001.sql"))?;
        }
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS schedules(id TEXT PRIMARY KEY, data TEXT NOT NULL)",
        )?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS workflows(id TEXT PRIMARY KEY, data TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS workflow_deliveries(
                workflow TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
                digest TEXT NOT NULL, PRIMARY KEY(workflow,digest));",
        )?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS managed_worktrees(root TEXT PRIMARY KEY);")?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS agent_accounts(id TEXT PRIMARY KEY, data TEXT NOT NULL);",
        )?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS retired_agents(install_id TEXT PRIMARY KEY, provider TEXT NOT NULL);")?;
        // Keep the legacy roots (including aliases) untouched. A path is a workspace,
        // never evidence that two existing projects should share private instructions.
        let tx = db.transaction()?;
        profile::open(&tx)?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS pull_wakes(pull BLOB NOT NULL, at INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS home_drafts(
                request TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
                thread TEXT REFERENCES threads(id) ON DELETE SET NULL);
             CREATE INDEX IF NOT EXISTS home_draft_thread ON home_drafts(thread);
             CREATE TABLE IF NOT EXISTS whiteboards(
            thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
            data TEXT NOT NULL);",
        )?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS project_folders(
                root TEXT PRIMARY KEY REFERENCES projects(root) ON DELETE CASCADE,
                data TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS project_resources(
                project TEXT NOT NULL, root TEXT NOT NULL REFERENCES projects(root) ON DELETE CASCADE,
                target TEXT NOT NULL, data TEXT, PRIMARY KEY(project,target));",
        )?;
        let missing: Vec<String> = serde_json::from_value(many(
            &tx,
            "SELECT json_quote(root) FROM projects WHERE root NOT IN (SELECT root FROM project_folders)",
            [],
        )?)?;
        for root in missing {
            put_folder(&tx, &external_folder(root))?;
        }
        tx.commit()?;
        Ok(Self(db))
    }
}

fn board_data(db: &Connection, thread: &str) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT data FROM whiteboards WHERE thread=?",
            [thread],
            |row| row.get(0),
        )
        .optional()?)
}

// Board writes run independently of the conversation lock.
fn check_boards(db: &Connection, boards: super::BoardVersions) -> Result<()> {
    for (thread, expected) in boards {
        let current = board_data(db, &thread)?
            .as_deref()
            .map(super::board_version);
        if current != expected {
            return Err("The whiteboard changed. Close and review this thread again.".into());
        }
    }
    Ok(())
}

fn put_folder(db: &Connection, folder: &ProjectFolder) -> Result<()> {
    db.execute(
        "INSERT INTO project_folders(root,data) VALUES(?,?)",
        params![folder.root, serde_json::to_string(folder)?],
    )?;
    Ok(())
}

fn register_folder(db: &Connection, folder: &ProjectFolder, thread: Option<&Value>) -> Result<()> {
    db.execute("INSERT INTO projects VALUES(?)", [&folder.root])?;
    put_folder(db, folder)?;
    if let Some(thread) = thread {
        if field(thread, "workspace")? != folder.root {
            return Err("Conversation folder changed.".into());
        }
        put_thread(db, thread)?;
    }
    Ok(())
}
fn field<'a>(v: &'a Value, name: &str) -> Result<&'a str> {
    v[name]
        .as_str()
        .ok_or_else(|| format!("Missing {name}").into())
}
fn retire_agent(db: &Connection, id: &str, replacement: Option<&str>) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO retired_agents
         SELECT json_extract(data,'$.installId'), id FROM agents
         WHERE id=?1 AND json_extract(data,'$.installId') IS NOT NULL
         AND json_extract(data,'$.installId') IS NOT ?2",
        params![id, replacement],
    )?;
    Ok(())
}
fn put_thread(db: &Connection, t: &Value) -> Result<()> {
    let written = db.execute(
        "INSERT INTO threads VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
        params![field(t, "id")?, t.to_string()],
    )?;
    if written != 1 {
        return Err("Could not save the thread.".into());
    }
    Ok(())
}
fn put_entry(db: &Connection, e: &Value) -> Result<()> {
    let written = db.execute(
        "INSERT OR REPLACE INTO entries VALUES(?,?,?)",
        params![
            field(e, "threadId")?,
            e["position"].as_i64().ok_or("Missing position")?,
            e.to_string()
        ],
    )?;
    if written != 1 {
        return Err("Could not save the conversation entry.".into());
    }
    Ok(())
}
fn put_outbox(db: &Connection, o: &Value) -> Result<()> {
    let written = db.execute(
        "INSERT OR REPLACE INTO outbox VALUES(?,?)",
        params![field(o, "id")?, o.to_string()],
    )?;
    if written != 1 {
        return Err("Could not save the outbox.".into());
    }
    Ok(())
}
fn put_conversation(
    db: &Connection,
    thread: &Value,
    outbox: Option<Value>,
    entries: Vec<Value>,
) -> Result<()> {
    put_thread(db, thread)?;
    if let Some(outbox) = outbox {
        put_outbox(db, &outbox)?;
    }
    for entry in entries {
        put_entry(db, &entry)?;
    }
    Ok(())
}
fn put_usage(db: &Connection, u: &Value) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO usage VALUES(?,?,?,?)",
        params![
            field(u, "id")?,
            field(u, "threadId")?,
            u["time"].as_i64().ok_or("Missing time")?,
            u.to_string()
        ],
    )?;
    Ok(())
}
const PULL_WINDOW_MS: u64 = 86_400_000;

fn can_wake_pull(db: &Connection, wake: &super::PullWake) -> Result<bool> {
    Ok(db.query_row(
        "SELECT count(*) < 6 FROM pull_wakes WHERE pull = ? AND at > ?",
        params![
            wake.pull,
            i64::try_from(wake.at.saturating_sub(PULL_WINDOW_MS))?
        ],
        |row| row.get(0),
    )?)
}

fn claim_pull_wake(tx: &rusqlite::Transaction<'_>, wake: super::PullWake) -> Result<()> {
    // The earlier availability check avoids starting an idle adapter. Two threads
    // can still race for the last slot, so enforce it with the prompt write.
    if !can_wake_pull(tx, &wake)? {
        return Err("Pull request follow-up limit reached.".into());
    }
    tx.execute(
        "DELETE FROM pull_wakes WHERE at <= ?",
        [i64::try_from(wake.at.saturating_sub(PULL_WINDOW_MS))?],
    )?;
    tx.execute(
        "INSERT INTO pull_wakes(pull, at) VALUES(?, ?)",
        params![wake.pull, i64::try_from(wake.at)?],
    )?;
    Ok(())
}

fn put_preferences(db: &Connection, value: &Value) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO preferences VALUES(1,?)",
        [value.to_string()],
    )?;
    Ok(())
}
fn one(db: &Connection, sql: &str, args: impl Params) -> Result<Value> {
    let value: Option<String> = db.query_row(sql, args, |r| r.get(0)).optional()?;
    Ok(value
        .map(|s| serde_json::from_str(&s))
        .transpose()?
        .unwrap_or_default())
}
fn many(db: &Connection, sql: &str, args: impl Params) -> Result<Value> {
    let mut stmt = db.prepare(sql)?;
    let rows = stmt.query_map(args, |row| row.get::<_, String>(0))?;
    let mut values = Vec::new();
    for row in rows {
        values.push(serde_json::from_str(&row?)?);
    }
    Ok(Value::Array(values))
}

fn history_entry(id: &str, position: i64, data: String) -> Result<Value> {
    let entry: Value = serde_json::from_str(&data)?;
    if entry["threadId"] != id || entry["position"].as_i64() != Some(position) {
        return Err(ProfileError::InvalidRecord.into());
    }
    Ok(entry)
}

fn checked_outbox(id: &str, outbox: Value) -> Result<Value> {
    if !outbox.is_null() && outbox["id"] != id {
        return Err(ProfileError::InvalidRecord.into());
    }
    Ok(outbox)
}

impl Storage for Sqlite {
    fn execute(&mut self, op: Operation) -> Result<Value> {
        use Operation::*;
        let db = &mut self.0;
        match op {
            ReadBoard { thread } => {
                return Ok(json!(board_data(db, &thread)?));
            }
            SharedBoards => {
                return many(
                    db,
                    "SELECT json_quote(thread) FROM whiteboards
                     WHERE CASE WHEN json_valid(data)
                         THEN json_array_length(data,'$.content.Local.grants')>0 ELSE 0 END",
                    [],
                );
            }
            WriteBoard {
                thread,
                previous,
                board,
            } => {
                // Compare and write in one statement, including creation and withdrawal.
                let changed = match (previous, board) {
                    (None, Some(row)) => db.execute(
                        "INSERT OR IGNORE INTO whiteboards(thread,data) VALUES(?,?)",
                        params![thread, row.to_string()],
                    )?,
                    (Some(old), Some(row)) => db.execute(
                        "UPDATE whiteboards SET data=? WHERE thread=? AND json_extract(data,'$.version')=?",
                        params![row.to_string(), thread, old],
                    )?,
                    (Some(old), None) => db.execute(
                        "DELETE FROM whiteboards WHERE thread=? AND json_extract(data,'$.version')=?",
                        params![thread, old],
                    )?,
                    (None, None) => 0,
                };
                return Ok(json!(changed == 1));
            }
            Workflows => return many(db, "SELECT data FROM workflows ORDER BY rowid", []),
            WorkflowDelivery { id, digest } => {
                return Ok(json!(db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM workflow_deliveries WHERE workflow=? AND digest=?)",
                    params![id, digest], |r| r.get::<_,bool>(0))?));
            }
            SaveWorkflow {
                workflow,
                delivery,
                children,
            } => {
                let tx = db.transaction()?;
                let id = field(&workflow, "id")?;
                tx.execute(
                    "INSERT INTO workflows VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
                    params![id, workflow.to_string()],
                )?;
                if let Some(digest) = delivery {
                    tx.execute(
                        "INSERT INTO workflow_deliveries VALUES(?,?)",
                        params![id, digest],
                    )?;
                }
                for (thread, outbox, entries) in children {
                    put_conversation(&tx, &thread, Some(outbox), entries)?;
                }
                tx.commit()?;
            }
            DeleteWorkflow { id } => {
                db.execute("DELETE FROM workflows WHERE id=?", [id])?;
            }
            Schedules => return many(db, "SELECT data FROM schedules ORDER BY rowid", []),
            SaveSchedule { task, run } => {
                // Claim the occurrence and persist its queued prompt in one transaction.
                let tx = db.transaction()?;
                tx.execute(
                    "INSERT INTO schedules VALUES(?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
                    params![field(&task, "id")?, task.to_string()],
                )?;
                if let Some((thread, outbox)) = run {
                    put_thread(&tx, &thread)?;
                    put_outbox(&tx, &outbox)?;
                }
                tx.commit()?;
            }
            DeleteSchedule { id } => {
                db.execute("DELETE FROM schedules WHERE id=?", [id])?;
            }
            CanWakePull(wake) => return Ok(json!(can_wake_pull(db, &wake)?)),
            SaveConversation {
                pull_wake,
                folder,
                fork,
                thread,
                outbox,
                entries,
                profile,
            } => {
                let tx = db.transaction()?;
                if let Some(wake) = pull_wake {
                    claim_pull_wake(&tx, wake)?;
                }
                if let Some(folder) = folder {
                    register_folder(&tx, &folder, None)?;
                }
                put_conversation(&tx, &thread, outbox, entries)?;
                if let Some((child, files)) = fork {
                    put_conversation(&tx, &child, files, vec![])?;
                }
                return profile::commit(tx, field(&thread, "id")?, profile);
            }

            SaveTaskBlockers {
                thread,
                position,
                task,
                blockers,
            } => {
                // Completion can move the receipt. Never write into a reused position.
                if db.execute(
                    "UPDATE entries SET data=json_set(data,'$.delegatedRun.blockers',json(?))
                     WHERE thread=? AND position=? AND json_extract(data,'$.delegatedRun.id')=?",
                    params![serde_json::to_string(&blockers)?, thread, position, task],
                )? != 1
                {
                    return Err("Task receipt changed. Refresh and try again.".into());
                }
            }
            Projects => {
                return many(
                    db,
                    "SELECT json_quote(root) FROM projects ORDER BY rowid",
                    [],
                );
            }
            ProjectResources { project } => {
                return many(
                    db,
                    "SELECT json_array(target,json(data)) FROM project_resources WHERE project=?",
                    [project],
                );
            }
            SaveProjectResource {
                project,
                root,
                key,
                data,
                previous,
            } => {
                let tx = db.transaction()?;
                if let Some(old) = previous.filter(|old| old != &key) {
                    // A thread can still link the old target after a project-level move.
                    tx.execute("INSERT INTO project_resources(project,root,target,data)
                        VALUES(?1,(SELECT root FROM project_folders WHERE json_extract(data,'$.id')=?1 AND json_extract(data,'$.primary')=1),?2,NULL)
                        ON CONFLICT(project,target) DO UPDATE SET data=NULL",params![project,old])?;
                }
                let creation = data
                    .as_ref()
                    .is_some_and(|r| r.source == tuki_protocol::ResourceSource::Created);
                tx.execute("INSERT INTO project_resources(project,root,target,data) VALUES(?,?,?,?)
                    ON CONFLICT(project,target) DO UPDATE SET data=excluded.data,root=excluded.root WHERE NOT ?",
                    params![project,root,key,data.map(|d|serde_json::to_string(&d)).transpose()?,creation])?;
                tx.commit()?;
            }
            ProjectFolders => {
                return many(
                    db,
                    "SELECT f.data FROM projects p JOIN project_folders f ON f.root=p.root ORDER BY p.rowid",
                    [],
                );
            }
            AddProject { root } => {
                let tx = db.transaction()?;
                if tx.execute("INSERT OR IGNORE INTO projects VALUES(?)", [&root])? == 1 {
                    put_folder(&tx, &external_folder(root))?;
                }
                tx.commit()?;
            }
            HomeDraft {
                request,
                fingerprint,
            } => {
                let receipt = db
                    .query_row(
                        "SELECT fingerprint, thread FROM home_drafts WHERE request=?",
                        [request],
                        |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
                    )
                    .optional()?;
                let Some((saved, id)) = receipt else {
                    return Ok(Value::Null);
                };
                if saved != fingerprint {
                    return Err("This request belongs to a different prompt or viewer.".into());
                }
                // Deletion must not turn an old retry into a new conversation.
                return Ok(Value::String(id.ok_or("The original thread was deleted.")?));
            }
            CreateHomeDraft {
                request,
                fingerprint,
                thread,
                folder,
            } => {
                let tx = db.transaction()?;
                if let Some(folder) = folder {
                    register_folder(&tx, &folder, Some(&thread))?;
                } else {
                    put_thread(&tx, &thread)?;
                }
                tx.execute(
                    "INSERT INTO home_drafts(request,fingerprint,thread) VALUES(?,?,?)",
                    params![request, fingerprint, field(&thread, "id")?],
                )?;
                tx.commit()?;
            }
            RegisterFolder {
                folder,
                thread,
                preferences,
            } => {
                let tx = db.transaction()?;
                register_folder(&tx, &folder, thread.as_ref())?;
                if let Some(prefs) = preferences {
                    put_preferences(&tx, &prefs)?;
                }
                tx.commit()?;
            }
            PromoteScratch {
                folder,
                preferences,
            } => {
                let tx = db.transaction()?;
                if tx.execute(
                    "UPDATE project_folders SET data=? WHERE root=? AND json_extract(data,'$.kind')='scratch'",
                    params![serde_json::to_string(&folder)?, folder.root],
                )? != 1 {
                    return Err("This conversation already belongs to a project.".into());
                }
                if let Some(prefs) = preferences {
                    put_preferences(&tx, &prefs)?;
                }
                tx.commit()?;
            }
            UnregisterProject {
                root,
                preferences,
                managed,
            } => {
                let tx = db.transaction()?;
                if managed
                    && tx.execute("DELETE FROM managed_worktrees WHERE root=?", [&root])? != 1
                {
                    return Err("Unknown managed worktree.".into());
                }
                let removed = tx.execute(
                    "DELETE FROM projects WHERE root=?1 AND NOT EXISTS
                     (SELECT 1 FROM managed_worktrees WHERE root=?1) AND NOT EXISTS
                     (SELECT 1 FROM threads WHERE json_extract(data,'$.workspace')=?1) AND NOT EXISTS
                     (SELECT 1 FROM schedules WHERE json_extract(data,'$.spec.root')=?1) AND NOT EXISTS
                     (SELECT 1 FROM workflows WHERE json_extract(data,'$.root')=?1)",
                    [root],
                )?;
                if removed != 1 {
                    return Err("Only an existing project with no threads can be removed.".into());
                }
                tx.execute(
                    "INSERT OR REPLACE INTO preferences VALUES(1,?)",
                    [preferences.to_string()],
                )?;
                tx.commit()?;
            }
            ManagedWorktrees => {
                return many(db, "SELECT json_quote(root) FROM managed_worktrees", []);
            }
            BindWorktree {
                project_id,
                preferences,
                thread,
                created,
                outbox,
                entries,
                profile,
            } => {
                let root = field(&thread, "workspace")?;
                let tx = db.transaction()?;
                if tx.execute("INSERT OR IGNORE INTO projects VALUES(?)", [root])? == 1 {
                    let name: String = tx.query_row(
                        "SELECT json_extract(data,'$.name') FROM project_folders
                         WHERE json_extract(data,'$.id')=? AND json_extract(data,'$.primary')=1",
                        [&project_id],
                        |r| r.get(0),
                    )?;
                    put_folder(
                        &tx,
                        &ProjectFolder {
                            root: root.to_owned(),
                            id: Some(project_id),
                            name,
                            primary: false,
                            kind: ProjectFolderKind::Worktree,
                        },
                    )?;
                }
                if let Some(preferences) = preferences {
                    tx.execute(
                        "INSERT OR REPLACE INTO preferences VALUES(1,?)",
                        [preferences.to_string()],
                    )?;
                }
                if created {
                    tx.execute("INSERT INTO managed_worktrees VALUES(?)", [root])?;
                }
                put_conversation(&tx, &thread, outbox, entries)?;
                return profile::commit(tx, field(&thread, "id")?, profile);
            }
            Agents => {
                return one(
                    db,
                    "SELECT json_group_object(id,json(data)) FROM agents",
                    [],
                );
            }
            SaveAgent { id, agent } => {
                let tx = db.transaction()?;
                let install_id = agent["installId"].as_str();
                if let Some(key) = install_id
                    && tx.query_row(
                        "SELECT EXISTS(SELECT 1 FROM retired_agents WHERE install_id=?1)
                         OR EXISTS(SELECT 1 FROM agents WHERE id<>?2 AND json_extract(data,'$.installId')=?1)",
                        params![key, &id],
                        |row| row.get::<_, bool>(0),
                    )?
                {
                    return Err("This installation is no longer available.".into());
                }
                retire_agent(&tx, &id, install_id)?;
                tx.execute(
                    "INSERT OR REPLACE INTO agents VALUES(?,?)",
                    params![id, agent.to_string()],
                )?;
                tx.commit()?;
            }
            UninstallAgent { id, preferences } => {
                let tx = db.transaction()?;
                retire_agent(&tx, &id, None)?;
                if tx.execute("DELETE FROM agents WHERE id=?", [&id])? != 1 {
                    return Err("Unknown agent.".into());
                }
                // Extra accounts stay. Installing the agent again brings them back.
                tx.execute(
                    "DELETE FROM accounts WHERE provider=?1 OR instr(provider,?1||'~')=1",
                    [&id],
                )?;
                put_preferences(&tx, &preferences)?;
                tx.commit()?;
            }
            LoadAgentAccounts => {
                return many(db, "SELECT data FROM agent_accounts ORDER BY rowid", []);
            }
            SaveAgentAccount { id, account } => {
                db.execute(
                    "INSERT INTO agent_accounts VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
                    params![id, account.to_string()],
                )?;
            }
            RemoveAgentAccount { id, preferences } => {
                let tx = db.transaction()?;
                if tx.execute("DELETE FROM agent_accounts WHERE id=?", [&id])? != 1 {
                    return Err("Unknown account.".into());
                }
                tx.execute("DELETE FROM accounts WHERE provider=?", [&id])?;
                put_preferences(&tx, &preferences)?;
                tx.commit()?;
            }
            RetireCandidate { id, install_id } => {
                db.execute(
                    "INSERT OR IGNORE INTO retired_agents
                     SELECT ?1,?2 WHERE NOT EXISTS(
                         SELECT 1 FROM agents WHERE json_extract(data,'$.installId')=?1
                     )",
                    params![install_id, id],
                )?;
            }
            RetiredAgents => {
                return many(
                    db,
                    "SELECT json_array(install_id,provider) FROM retired_agents",
                    [],
                );
            }
            ForgetRetiredAgent { install_id } => {
                db.execute(
                    "DELETE FROM retired_agents WHERE install_id=?",
                    [install_id],
                )?;
            }
            Preferences => return one(db, "SELECT data FROM preferences", []),
            SavePreferences { value } => put_preferences(db, &value)?,
            PauseAutomations {
                preferences,
                schedules,
                workflows,
            } => {
                let tx = db.transaction()?;
                put_preferences(&tx, &preferences)?;
                for (sql, items) in [
                    ("UPDATE schedules SET data=? WHERE id=?", schedules),
                    ("UPDATE workflows SET data=? WHERE id=?", workflows),
                ] {
                    for item in items {
                        if tx.execute(sql, params![item.to_string(), field(&item, "id")?])? != 1 {
                            return Err("Automation changed while pausing. Try again.".into());
                        }
                    }
                }
                tx.commit()?;
            }
            Accounts => {
                return many(
                    db,
                    "SELECT json_object('provider',provider,'root',workspace,'account',json(data)) FROM accounts",
                    [],
                );
            }
            SaveAccount {
                provider,
                root,
                account,
            } => {
                db.execute(
                    "INSERT OR REPLACE INTO accounts VALUES(?,?,?)",
                    params![provider, root, account.to_string()],
                )?;
            }
            Threads => {
                let mut stmt = db.prepare("SELECT id, data FROM threads")?;
                let mut rows = stmt.query([])?;
                let mut threads = Vec::new();
                while let Some(row) = rows.next()? {
                    let meta: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
                    if meta["id"].as_str() != Some(&row.get::<_, String>(0)?) {
                        return Err(ProfileError::InvalidRecord.into());
                    }
                    threads.push(meta);
                }
                return Ok(Value::Array(threads));
            }
            LoadProfile {
                thread_id,
                before,
                turn,
                limit,
            } => {
                return profile::load(db, &thread_id, before.as_deref(), turn.as_deref(), limit);
            }
            BackupProfile { thread_id } => return profile::backup(db, &thread_id),
            Histories { ids } => {
                let keys = serde_json::to_string(&ids)?;
                let mut batch = serde_json::Map::new();
                for id in ids {
                    batch.insert(id, json!({"entries": [], "outbox": null}));
                }
                let mut stmt = db.prepare("SELECT thread, position, data FROM entries WHERE thread IN (SELECT value FROM json_each(?)) ORDER BY thread, position")?;
                let mut rows = stmt.query([&keys])?;
                while let Some(row) = rows.next()? {
                    let id: String = row.get(0)?;
                    batch[&id]["entries"]
                        .as_array_mut()
                        .unwrap()
                        .push(history_entry(&id, row.get(1)?, row.get(2)?)?);
                }
                let mut stmt = db.prepare("SELECT thread, data FROM outbox WHERE thread IN (SELECT value FROM json_each(?))")?;
                let mut rows = stmt.query([&keys])?;
                while let Some(row) = rows.next()? {
                    let id: String = row.get(0)?;
                    let outbox = serde_json::from_str(&row.get::<_, String>(1)?)?;
                    batch[&id]["outbox"] = checked_outbox(&id, outbox)?;
                }
                return Ok(Value::Object(batch));
            }
            Entries { id } => {
                let mut stmt = db.prepare(
                    "SELECT position, data FROM entries WHERE thread=? ORDER BY position",
                )?;
                let mut rows = stmt.query([&id])?;
                let mut entries = Vec::new();
                while let Some(row) = rows.next()? {
                    entries.push(history_entry(&id, row.get(0)?, row.get(1)?)?);
                }
                return Ok(Value::Array(entries));
            }
            Outbox { id } => {
                return checked_outbox(
                    &id,
                    one(db, "SELECT data FROM outbox WHERE thread=?", [&id])?,
                );
            }
            Usage { start } => {
                return many(
                    db,
                    "SELECT data FROM usage WHERE time>=? ORDER BY time",
                    [start],
                );
            }
            SaveUsage { usage } => put_usage(db, &usage)?,
            Truncate {
                thread,
                outbox,
                positions,
                notice,
            } => {
                let tx = db.transaction()?;
                put_conversation(&tx, &thread, outbox, notice.into_iter().collect())?;
                let id = field(&thread, "id")?;
                for p in positions {
                    let removed = tx.execute(
                        "DELETE FROM entries WHERE thread=? AND position=?",
                        params![id, p],
                    )?;
                    if removed != 1 {
                        return Err("Could not remove the checkpoint history.".into());
                    }
                    profile::detach(&tx, id, p)?;
                }
                tx.commit()?;
            }
            Recover {
                thread,
                position,
                entry,
                outbox,
            } => {
                let tx = db.transaction()?;
                put_thread(&tx, &thread)?;
                tx.execute(
                    "DELETE FROM entries WHERE thread=? AND position=?",
                    params![field(&thread, "id")?, position],
                )?;
                profile::detach(&tx, field(&thread, "id")?, position)?;
                put_entry(&tx, &entry)?;
                put_outbox(&tx, &outbox)?;
                tx.commit()?;
            }
            CreateSideChat {
                thread,
                outbox,
                consumed_revision,
            } => {
                let tx = db.transaction()?;
                if let Some(revision) = consumed_revision {
                    let parent = field(&thread, "parentId")?;
                    tx.execute(
                        "UPDATE threads SET data=json_set(data,'$.draft','','$.draftRevision',?) WHERE id=?",
                        params![revision, parent],
                    )?;
                }
                put_thread(&tx, &thread)?;
                put_outbox(&tx, &outbox)?;
                tx.commit()?;
            }
            UpdateThreadFields(changes) => {
                let tx = db.transaction()?;
                for (id, fields) in changes {
                    // A null organization clears it, but a null deadline means manual wake.
                    if tx.execute(
                        "UPDATE threads SET data=CASE WHEN json_type(?1,'$.organization')='object'
                             THEN json_set(json_patch(data,json_remove(?1,'$.organization')),
                                           '$.organization',json_extract(?1,'$.organization'))
                             ELSE json_patch(data,?1) END WHERE id=?2",
                        params![fields.to_string(), id],
                    )? != 1
                    {
                        return Err("Thread no longer exists.".into());
                    }
                }
                tx.commit()?;
            }
            ArchiveThreads {
                ids,
                boards,
                owner,
                archived,
                replacement,
            } => {
                let tx = db.transaction()?;
                check_boards(&tx, boards)?;
                for id in ids {
                    tx.execute(
                        "UPDATE threads SET data=json_patch(
                             CASE WHEN ?1 AND json_type(data,'$.quotaPause')='object'
                                  THEN json_remove(data,'$.quotaPause','$.resumeSession')
                                  ELSE data END,
                             json_object('archived',json(?2),'githubFollowups',NULL,'archivedWith',
                                 CASE WHEN ?1 AND id<>?4 AND json_extract(data,'$.sideChat') IS NOT 1
                                      THEN json_extract(data,'$.parentId') END)
                         ) WHERE id=?3",
                        params![archived, archived.to_string(), id, owner],
                    )?;
                }
                if let Some((folder, thread)) = replacement {
                    register_folder(&tx, &folder, Some(&thread))?;
                }
                tx.commit()?;
            }
            Remove {
                ids,
                boards,
                parent,
                replacement,
            } => {
                let tx = db.transaction()?;
                check_boards(&tx, boards)?;
                for id in ids {
                    tx.execute("UPDATE threads SET data=json_patch(json_remove(data,'$.organizedWith','$.archivedWith','$.forkOrigin.excerpt'),json_object('parentId',?)) WHERE json_extract(data,'$.parentId')=?",params![parent,id])?;
                    tx.execute("DELETE FROM threads WHERE id=?", [id])?;
                }
                if let Some((folder, thread)) = replacement {
                    register_folder(&tx, &folder, Some(&thread))?;
                }
                tx.commit()?;
            }
            Imported { source } => {
                return Ok(json!(
                    db.prepare("SELECT 1 FROM imports WHERE source=?")?
                        .exists([source])?
                ));
            }
            MarkImported { source } => {
                db.execute("INSERT OR IGNORE INTO imports VALUES(?)", [source])?;
            }
            ImportThread {
                thread,
                entries,
                outbox,
                usage,
            } => {
                let tx = db.transaction()?;
                let id = field(&thread, "id")?;
                if tx
                    .prepare("SELECT 1 FROM threads WHERE id=?")?
                    .exists([id])?
                {
                    return Ok(json!(false));
                }
                put_thread(&tx, &thread)?;
                for e in entries {
                    if field(&e, "threadId")? != id {
                        return Err("Mismatched thread".into());
                    }
                    put_entry(&tx, &e)?;
                }
                if let Some(o) = outbox {
                    if field(&o, "id")? != id {
                        return Err("Mismatched outbox".into());
                    }
                    put_outbox(&tx, &o)?;
                }
                for u in usage {
                    if field(&u, "threadId")? != id {
                        return Err("Mismatched usage".into());
                    }
                    put_usage(&tx, &u)?;
                }
                tx.commit()?;
                return Ok(json!(true));
            }
        }
        Ok(Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::{Operation::*, Store};

    #[test]
    fn thread_fields_preserve_manual_snooze_until_explicitly_cleared() -> Result<()> {
        let mut db = Sqlite::open(Path::new(":memory:"))?;
        put_thread(
            &db.0,
            &json!({"id":"t","organization":{"type":"snoozed","until":42}}),
        )?;
        let manual = json!({"type":"snoozed","until":null});
        let update = |fields| UpdateThreadFields(vec![("t".into(), fields)]);
        db.execute(update(json!({"organization":manual,"pinned":true})))?;
        db.execute(update(json!({"draft":"keep"})))?;
        assert_eq!(
            db.execute(Threads)?,
            json!([{
                "id":"t","organization":manual,"pinned":true,"draft":"keep"
            }])
        );
        let settled = json!({"type":"settled"});
        db.execute(update(json!({"organization":settled})))?;
        assert_eq!(db.execute(Threads)?[0]["organization"], settled);
        db.execute(update(json!({"organization":null})))?;
        assert_eq!(
            db.execute(Threads)?,
            json!([{"id":"t","pinned":true,"draft":"keep"}])
        );
        Ok(())
    }

    #[test]
    fn pull_limit_survives_thread_deletion_and_restart_and_rolls_back_with_prompt() -> Result<()> {
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let mut db = Sqlite::open(&path)?;
        let wake = |at| crate::storage::PullWake { pull: [1; 32], at };
        let save = |thread, at| SaveConversation {
            pull_wake: Some(wake(at)),
            thread,
            entries: vec![],
            folder: None,
            fork: None,
            outbox: None,
            profile: vec![],
        };
        // A rejected save must not spend a slot.
        assert!(db.execute(save(json!({}), 1)).is_err());
        for at in 1..=6 {
            db.execute(save(json!({"id":"source"}), at))?;
        }
        db.execute(Remove {
            boards: Default::default(),
            ids: vec!["source".into()],
            parent: None,
            replacement: None,
        })?;
        drop(db);
        let mut db = Sqlite::open(&path)?;
        assert_eq!(db.execute(CanWakePull(wake(PULL_WINDOW_MS)))?, false);
        assert!(
            db.execute(save(json!({"id":"relinked"}), PULL_WINDOW_MS))
                .is_err()
        );
        assert_eq!(db.execute(Threads)?, json!([]));
        assert_eq!(
            db.execute(CanWakePull(crate::storage::PullWake {
                pull: [2; 32],
                at: 7
            }))?,
            true
        );
        db.execute(save(json!({"id":"relinked"}), PULL_WINDOW_MS + 1))?;
        assert_eq!(db.execute(CanWakePull(wake(PULL_WINDOW_MS + 1)))?, false);
        drop(db);
        std::fs::remove_file(path)?;
        Ok(())
    }

    #[test]
    fn board_changes_after_review_abort_the_whole_removal() -> Result<()> {
        let mut db = Sqlite::open(Path::new(":memory:"))?;
        let row = json!({"workspace":"sample", "id":"source"});
        db.execute(RegisterFolder {
            preferences: None,
            folder: external_folder("sample".into()),
            thread: Some(row.clone()),
        })?;
        let boards = super::super::BoardVersions::from([("source".into(), None)]);
        db.execute(WriteBoard {
            thread: "source".into(),
            previous: None,
            board: Some(json!({"version":"new"})),
        })?;
        for op in [
            ArchiveThreads {
                ids: vec!["source".into()],
                owner: "source".into(),
                archived: true,
                replacement: None,
                boards: boards.clone(),
            },
            Remove {
                ids: vec!["source".into()],
                parent: None,
                replacement: None,
                boards,
            },
        ] {
            assert!(
                db.execute(op)
                    .unwrap_err()
                    .to_string()
                    .contains("whiteboard changed")
            );
            assert_eq!(db.execute(Threads)?, json!([row]));
            assert!(
                db.execute(ReadBoard {
                    thread: "source".into()
                })?
                .is_string()
            );
        }
        Ok(())
    }

    #[test]
    fn folder_registration_and_last_thread_replacement_roll_back_on_write_failure() -> Result<()> {
        let mut db = Sqlite::open(Path::new(":memory:"))?;
        let folder = external_folder("sample".into());
        let original = json!({"workspace":"sample", "id":"first"});
        let add = |thread| RegisterFolder {
            preferences: None,
            folder: folder.clone(),
            thread: Some(thread),
        };
        assert!(
            db.execute(add(json!({"workspace":"different", "id":"bad"})))
                .is_err()
        );
        assert_eq!(db.execute(Projects)?, json!([]));
        assert_eq!(db.execute(ProjectFolders)?, json!([]));
        db.execute(add(original.clone()))?;
        let collision = Some((folder.clone(), json!({"workspace":"sample", "id":"next"})));
        for op in [
            ArchiveThreads {
                boards: Default::default(),
                ids: vec!["first".into()],
                owner: "first".into(),
                archived: true,
                replacement: collision.clone(),
            },
            Remove {
                boards: Default::default(),
                ids: vec!["first".into()],
                parent: None,
                replacement: collision,
            },
        ] {
            assert!(db.execute(op).is_err());
            assert_eq!(db.execute(Threads)?, json!([original]));
            assert_eq!(db.execute(ProjectFolders)?, json!([folder]));
        }
        Ok(())
    }
    #[test]
    fn workflow_checkpoint_claim_and_parallel_prompts_roll_back_together() -> Result<()> {
        let mut db = Sqlite::open(Path::new(":memory:"))?;
        db.execute(AddProject {
            root: "project".into(),
        })?;
        let initial = json!({"id":"flow","root":"project","runs":[]});
        db.execute(SaveWorkflow {
            workflow: initial.clone(),
            delivery: None,
            children: vec![],
        })?;
        let group = |second: Value| SaveWorkflow {
            workflow: json!({"id":"flow","root":"project","runs":["claimed"]}),
            delivery: Some("delivery".into()),
            children: vec![
                (json!({"id":"one"}), json!({"id":"one"}), vec![]),
                (json!({"id":"two"}), second, vec![]),
            ],
        };
        let claim = || WorkflowDelivery {
            id: "flow".into(),
            digest: "delivery".into(),
        };
        assert!(db.execute(group(json!({}))).is_err());
        assert_eq!(db.execute(Workflows)?, json!([initial]));
        assert_eq!(db.execute(claim())?, false);
        assert_eq!(db.execute(Threads)?, json!([]));
        assert!(
            db.execute(UnregisterProject {
                root: "project".into(),
                preferences: json!({}),
                managed: false
            })
            .is_err()
        );
        db.execute(group(json!({"id":"two"})))?;
        assert_eq!(db.execute(claim())?, true);
        assert!(db.execute(group(json!({"id":"two"}))).is_err());
        db.execute(DeleteWorkflow { id: "flow".into() })?;
        assert_eq!(db.execute(claim())?, false);
        assert_eq!(db.execute(Threads)?.as_array().unwrap().len(), 2);
        Ok(())
    }

    #[test]
    fn deleting_a_fork_source_removes_its_excerpt_from_storage() -> Result<()> {
        let mut db = Sqlite::open(Path::new(":memory:"))?;
        for thread in [
            json!({"id":"source","workspace":"trail"}),
            json!({
                "id":"fork","workspace":"trail","parentId":"source",
                "organizedWith":"source","archivedWith":"source",
                "forkOrigin":{"threadId":"source","checkpoint":true,"excerpt":"Saved answer"}
            }),
        ] {
            db.execute(SaveConversation {
                pull_wake: None,
                profile: vec![],
                fork: None,
                folder: None,
                thread,
                outbox: None,
                entries: vec![],
            })?;
        }
        db.execute(Remove {
            boards: Default::default(),
            ids: vec!["source".into()],
            parent: Some("earlier".into()),
            replacement: None,
        })?;
        let threads = db.execute(Threads)?;
        assert_eq!(threads[0]["parentId"], "earlier");
        assert!(threads[0].get("organizedWith").is_none());
        assert!(threads[0].get("archivedWith").is_none());
        assert_eq!(
            threads[0]["forkOrigin"],
            json!({"threadId":"source","checkpoint":true})
        );
        Ok(())
    }

    #[test]
    fn unregister_project_preserves_threads_and_rejects_stale_removal() -> Result<()> {
        let mut db = Sqlite::open(Path::new(":memory:"))?;
        for root in ["busy", "empty"] {
            db.execute(AddProject { root: root.into() })?;
        }
        db.execute(SaveConversation {
            pull_wake: None,
            profile: vec![],
            fork: None,
            folder: None,
            thread: json!({"id":"t","workspace":"busy","archived":true}),
            outbox: None,
            entries: vec![],
        })?;
        let remove = |root: &str, preferences| UnregisterProject {
            root: root.into(),
            preferences,
            managed: false,
        };
        assert!(db.execute(remove("busy", json!({}))).is_err());
        assert!(db.execute(Preferences)?.is_null());
        let expected = json!({"theme":"ocean"});
        db.execute(remove("empty", expected.clone()))?;
        assert!(db.execute(remove("empty", json!({}))).is_err());
        assert_eq!(db.execute(Preferences)?, expected);
        assert_eq!(db.execute(Projects)?, json!(["busy"]));
        assert_eq!(db.execute(Threads)?[0]["id"], "t");
        Ok(())
    }
    #[test]
    fn history_batches_keep_order_and_reject_mismatched_records() -> Result<()> {
        let mut db = Sqlite::open(Path::new(":memory:"))?;
        db.0.execute_batch(
            r#"
            INSERT INTO threads VALUES ('a','{}'), ('b','{}'), ('c','{}');
            INSERT INTO entries VALUES ('b',2,'{"threadId":"b","position":2}'),
                ('b',1,'{"threadId":"b","position":1}'), ('c',1,'{}');
            INSERT INTO outbox VALUES ('a','{"id":"a"}');
        "#,
        )?;
        let batch = || Histories {
            ids: vec!["b".into(), "a".into()],
        };
        let rows = db.execute(batch())?;
        assert_eq!(rows["a"], json!({"entries":[],"outbox":{"id":"a"}}));
        assert_eq!(
            rows["b"],
            json!({"entries":[{"threadId":"b","position":1},{"threadId":"b","position":2}],"outbox":null})
        );
        assert!(rows.get("c").is_none());
        assert!(
            db.execute(Histories {
                ids: vec!["c".into()]
            })
            .is_err()
        );
        db.0.execute(r#"UPDATE outbox SET data='{"id":"b"}'"#, [])?;
        assert!(db.execute(batch()).is_err());
        Ok(())
    }

    #[tokio::test]
    async fn history_recovery_and_deletion_are_atomic() -> Result<()> {
        let store = Store::new(Sqlite::open(Path::new(":memory:"))?);
        let thread = json!({"id":"t"});
        store
            .run(SaveConversation {
                pull_wake: None,
                profile: vec![],
                fork: None,
                folder: None,
                thread: thread.clone(),
                entries: vec![json!({"threadId":"t","position":0})],
                outbox: None,
            })
            .await?;
        let result = store
            .run(Recover {
                thread,
                position: 0,
                entry: json!({}),
                outbox: json!({}),
            })
            .await;
        assert!(result.is_err());
        assert_eq!(
            store.run(Entries { id: "t".into() }).await?,
            json!([{"threadId":"t","position":0}])
        );
        store
            .run(Remove {
                boards: Default::default(),
                ids: vec!["t".into()],
                parent: None,
                replacement: None,
            })
            .await?;
        assert_eq!(store.run(Entries { id: "t".into() }).await?, json!([]));
        Ok(())
    }
}
