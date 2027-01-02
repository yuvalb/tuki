use super::*;
use crate::backups::{LEGACY_MAGIC, MAGIC, digest, export, read, restore, snapshot};
use crate::storage::Operation::*;
use std::{fs, path::PathBuf};
mod profiles;

#[test]
fn recovery_preserves_canonical_backups_across_versions() -> Result<()> {
    let (dir, _, parent) = legacy()?;
    let mut backup = snapshot(&dir.0)?;
    let child = Uuid::new_v4().to_string();
    let independent = Uuid::new_v4().to_string();
    let future = 8_000_000_000_000_000_u64;
    backup.conversations[0].thread["organization"] = json!({"type":"snoozed","until":future});
    backup.conversations[0].entries.push(json!({
        "threadId":parent,"position":4,"type":"tool","id":"search","title":"Search",
        "status":"completed","detail":"Looking up files"
    }));
    for id in [&child, &independent] {
        let mut thread = json!({
            "id":id,"workspace":backup.projects[0],"provider":"claude","title":"Linked",
            "parentId":parent,"organization":{"type":"snoozed","until":future},
        });
        if id == &child {
            thread["organizedWith"] = json!(parent);
        }
        backup.conversations.push(Conversation {
            thread,
            entries: vec![],
            outbox: Value::Null,
            profile: vec![],
        });
    }
    // Produce canonical records as if the file had been written before the wake time.
    backup.validate()?;
    // Older archives predate project appearances. Keep their original settings bytes.
    backup
        .preferences
        .as_object_mut()
        .unwrap()
        .remove("projectAppearances");
    // Older exports could capture a tool before its final update.
    backup.conversations[0].entries[2]["status"] = json!("in_progress");
    for c in &mut backup.conversations[..2] {
        c.thread["organization"]["until"] = json!(1);
    }
    let payload = backup.encode()?;
    let mut stream = b"3\n".to_vec();
    for c in std::mem::take(&mut backup.conversations) {
        stream.extend(c.encode()?);
        stream.push(b'\n');
    }
    let mut v4 = stream.clone();
    v4.extend(b"2\n");
    for item in [
        json!({"type":"app","published":1,"records":1,"checkpoints":1,"exchanges":1}),
        json!({"type":"version"}),
        json!({"type":"checkpoint"}),
        json!({"type":"exchange"}),
        json!({"type":"record","data":"retired text"}),
        json!({"type":"app","published":null,"records":0}),
    ] {
        v4.extend(serde_json::to_vec(&item)?);
        v4.push(b'\n');
    }
    v4.extend(backup.encode()?);
    v4.push(b'\n');
    stream.extend(backup.encode()?);
    stream.push(b'\n');
    let path = dir.0.join("snooze.tuki");
    for (version, body) in [(1, &payload), (2, &payload), (3, &stream), (4, &v4)] {
        let hash = digest(body);
        let bytes = [format!("TUKI-BACKUP {version} {hash}\n").as_bytes(), body].concat();
        fs::write(&path, &bytes)?;
        let (_, review) = read(&path, &mut |_| Ok(()))?;
        assert_eq!(review["digest"], hash);
        let result = restore(&path, &hash, &dir.0)?;
        let mut db = Sqlite::open(&Path::new(field(&result, "profile")?).join("tuki.sqlite3"))?;
        if version == 4 {
            assert_eq!(
                db.0.query_row(
                    "SELECT count(*) FROM sqlite_schema WHERE name='apps'",
                    [],
                    |row| row.get::<_, i64>(0)
                )?,
                0
            );
            fs::write(
                &path,
                String::from_utf8(bytes.clone())?.replace("retired text", "changed text"),
            )?;
            assert!(read(&path, &mut |_| Ok(())).is_err());
            assert!(restore(&path, &hash, &dir.0).is_err());
            fs::write(&path, &bytes)?;
        }
        let threads = db.execute(Threads)?;
        let threads = threads.as_array().unwrap();
        assert_eq!(threads.len(), 3);
        for id in [&parent, &child] {
            let t = threads.iter().find(|t| t["id"] == *id).unwrap();
            assert!(t.get("organization").is_none());
            assert!(t.get("organizedWith").is_none());
        }
        let active = threads.iter().find(|t| t["id"] == independent).unwrap();
        assert_eq!(active["organization"]["until"], future);
        let entries = db.execute(Entries { id: parent.clone() })?;
        assert_eq!(entries[2]["detail"], "Looking up files");
        assert_eq!(fs::read(&path)?, bytes);
    }
    Ok(())
}

struct Fixture(PathBuf);
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn legacy() -> Result<(Fixture, Sqlite, String)> {
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    fs::create_dir(&dir)?;
    let path = dir.join("tuki.sqlite3");
    let root = dir.to_string_lossy().into_owned();
    let old = Connection::open(&path)?;
    old.execute_batch(include_str!("../../001.sql"))?;
    old.execute("INSERT INTO projects VALUES(?)", [&root])?;
    drop(old);
    let mut db = Sqlite::open(&path)?;
    let id = Uuid::new_v4().to_string();
    db.execute(SaveAgent {
        id: "registry-other".into(),
        agent: json!({"command":["forbidden-adapter"],"enabled":true}),
    })?;
    db.execute(SaveAccount {
        provider: "claude".into(),
        root: root.clone(),
        account: json!({"token":"forbidden-auth"}),
    })?;
    db.0.execute("INSERT INTO managed_worktrees VALUES(?)", [&root])?;
    db.execute(SavePreferences {
        value: json!({"fontSize":18,"token":"forbidden-pref",
            "trackedRepositories":{&root:[{"id":"forbidden-id","path":root}]},
            "projectActions":{&root:[{"id":"clean","command":"forbidden-script","label":"Clean","hook":"cleanup"}]}
        }),
    })?;
    db.execute(ImportThread {
        thread: json!({"id":id,"title":"Imported","workspace":root,"provider":"claude","draft":"keep",
            "sessionId":"forbidden-session","setup":{"instructions":"forbidden-instruction"},
            "githubLinks":[{"watch":true}],"workspaceTools":{"enabled":true},"metadata":{"key":"forbidden-meta"}}),
        entries: vec![
            json!({"threadId":id,"position":0,"type":"agent","text":"safe tuki_secret_01234567-89ab-cdef-0123-456789abcdef",
                "metadata":{"authToken":"forbidden-token"}}),
            json!({"threadId":id,"position":3,"type":"visual","title":"Offline","html":"<script>confirm(1)</script>"}),
        ],
        outbox: Some(json!({"id":id,"queue":[{"text":"wait"}],"images":[{"mimeType":"text/plain","data":"YQ=="}]})),
        usage: vec![json!({"id":"record","threadId":id,"workspace":root,"provider":"claude","time":23,"inputTokens":10})],
    })?;
    Ok((Fixture(dir), db, id))
}

#[test]
fn migrated_roots_keep_their_identity_and_restore_gets_fresh_private_contexts() -> Result<()> {
    let (dir, mut source, _) = legacy()?;
    let before = source.execute(ProjectFolders)?;
    let path = dir.0.join("tuki.sqlite3");
    let mut reopened = Sqlite::open(&path)?;
    assert_eq!(reopened.execute(ProjectFolders)?, before);
    assert_eq!(before[0]["kind"], "external");
    let mut linked: ProjectFolder = serde_json::from_value(before[0].clone())?;
    linked.primary = false;
    linked.kind = ProjectFolderKind::Linked;
    linked.root = dir.0.join("second").to_string_lossy().into_owned();
    source.execute(RegisterFolder {
        preferences: None,
        folder: linked,
        thread: None,
    })?;
    let root = &before[0]["root"];
    for invalid in [
        json!([root, root]),
        json!(["/unknown"]),
        json!([dir.0.join("second")]),
    ] {
        let mut backup = Backup::capture(&mut source)?;
        backup.preferences["removedProjects"] = invalid;
        assert!(backup.validate().is_err());
    }
    let mut backup = Backup::capture(&mut source)?;
    backup.folders[1].id = Some("missing".into());
    assert!(backup.validate().is_err());
    let mut copy = Sqlite::open(Path::new(":memory:"))?;
    let mut backup = Backup::capture(&mut source)?;
    let appearance = json!({
        "suggestedIcon":"sprout","suggestedColor":"green","icon":"mountain","color":"orange"
    });
    let root = root.as_str().unwrap();
    backup.preferences["projectAppearances"][root] = appearance.clone();
    backup.validate()?;
    populate(&mut copy, backup)?;
    assert_eq!(
        copy.execute(Preferences)?["projectAppearances"][root],
        appearance
    );
    let restored = copy.execute(ProjectFolders)?;
    assert_ne!(restored[0]["id"], before[0]["id"]);
    assert_eq!(restored[0]["id"], restored[1]["id"]);
    assert_eq!(restored[1]["kind"], "linked");
    assert_eq!(copy.execute(Projects)?, source.execute(Projects)?);
    Ok(())
}

#[test]
fn backups_before_and_after_project_removal_restore_the_reviewed_list() -> Result<()> {
    let (dir, mut source, _) = legacy()?;
    let mut backup = Backup::capture(&mut source)?;
    let root = backup.projects[0].clone();
    let path = dir.0.join("projects.tuki");
    for removed in [Value::Null, json!([root])] {
        if removed.is_null() {
            backup
                .preferences
                .as_object_mut()
                .unwrap()
                .shift_remove("removedProjects");
        } else {
            backup.preferences["removedProjects"] = removed.clone();
            backup.validate()?;
        }
        let payload = backup.encode()?;
        let hash = digest(&payload);
        fs::write(
            &path,
            [format!("{MAGIC}{hash}\n").into_bytes(), payload].concat(),
        )?;
        let result = restore(&path, &hash, &dir.0)?;
        let mut copy = Sqlite::open(&Path::new(field(&result, "profile")?).join("tuki.sqlite3"))?;
        assert_eq!(copy.execute(Preferences)?["removedProjects"], removed);
    }
    Ok(())
}

#[test]
fn theme_migration_preserves_the_reviewed_backup_and_exports_the_new_id() -> Result<()> {
    let (dir, mut source, _) = legacy()?;
    let palette = json!({"appearance":"dark","colors":{"accent":"#123456"}});
    let original = json!({"theme":"laser","customThemes":{"tuki":palette}});
    source.execute(SavePreferences {
        value: original.clone(),
    })?;
    let mut backup = Backup::capture(&mut source)?;
    assert_eq!(backup.preferences["theme"], "tuki");
    assert_eq!(
        backup.preferences["customThemes"],
        json!({"tuki-custom":palette})
    );
    assert_eq!(source.execute(Preferences)?, original);

    backup.preferences["theme"] = json!("laser");
    backup.preferences["customThemes"] = original["customThemes"].clone();
    let payload = backup.encode()?;
    let hash = digest(&payload);
    let path = dir.0.join("previous.tuki");
    let bytes = [format!("{MAGIC}{hash}\n").into_bytes(), payload].concat();
    fs::write(&path, &bytes)?;
    let result = restore(&path, &hash, &dir.0)?;
    let mut restored = Sqlite::open(&Path::new(field(&result, "profile")?).join("tuki.sqlite3"))?;
    let settings = restored.execute(Preferences)?;
    assert_eq!(settings["theme"], "tuki");
    assert_eq!(settings["customThemes"], json!({"tuki-custom":palette}));
    assert_eq!(fs::read(&path)?, bytes);
    Ok(())
}

#[test]
fn legacy_profile_stays_intact_and_only_portable_records_reopen() -> Result<()> {
    let (dir, mut source, id) = legacy()?;
    source.0.execute_batch(
        "CREATE TABLE apps(id TEXT PRIMARY KEY);
         INSERT INTO apps VALUES('forbidden-retired-record');",
    )?;
    let before = source.execute(Threads)?;
    let path = dir.0.join("save.tuki");
    let review = export(&dir.0, &path)?;
    let text = fs::read_to_string(&path)?;
    assert!(text.starts_with(MAGIC));
    assert_eq!(
        source
            .0
            .query_row("SELECT id FROM apps", [], |row| row.get::<_, String>(0))?,
        "forbidden-retired-record"
    );
    for forbidden in [
        "forbidden-",
        "tuki_secret_",
        "githubLinks",
        "workspaceTools",
        "running.json",
    ] {
        assert!(!text.contains(forbidden));
    }
    let result = restore(&path, field(&review, "digest")?, &dir.0)?;
    let mut restored = Sqlite::open(&Path::new(field(&result, "profile")?).join("tuki.sqlite3"))?;
    assert_eq!(
        source.execute(ManagedWorktrees)?.as_array().unwrap().len(),
        1
    );
    assert_eq!(restored.execute(ManagedWorktrees)?, json!([]));
    assert_eq!(restored.execute(Agents)?, json!({}));
    assert_eq!(restored.execute(Accounts)?, json!([]));
    assert_eq!(restored.execute(Usage { start: 0 })?[0]["inputTokens"], 10);
    assert_eq!(restored.execute(Preferences)?["fontSize"], 18);
    assert_eq!(restored.execute(Threads)?[0]["draft"], "keep");
    assert_eq!(restored.execute(Threads)?[0]["restoredThrough"], 3);
    assert_eq!(
        restored.execute(Imported {
            source: "desktop-file:".into()
        })?,
        true
    );
    let entries = restored.execute(Entries { id: id.clone() })?;
    assert_eq!(entries[0]["text"], "safe [credential hidden]");
    assert_eq!(entries[1]["type"], "notice");
    assert!(field(&entries[1], "text")?.contains("<script>confirm(1)</script>"));
    let outbox = restored.execute(Outbox { id: id.clone() })?;
    assert!(outbox["queue"][0]["id"].is_string());
    assert_eq!(outbox["images"][0]["data"], "YQ==");
    assert_eq!(source.execute(Threads)?, before);
    assert!(source.execute(Outbox { id })?["images"][0]["id"].is_null());
    assert_eq!(
        source.execute(Accounts)?[0]["account"]["token"],
        "forbidden-auth"
    );
    Ok(())
}

#[test]
fn restore_preserves_queued_work_without_transferring_retry_authority() -> Result<()> {
    let (dir, mut source, id) = legacy()?;
    let thread = source.execute(Threads)?[0].take();
    let prompt = json!({"threadId":id,"position":4,"type":"user","text":"awaiting receipt"});
    let digest = [7_u8; 32];
    let outbox = json!({
        "id":id,
        "pending":{"position":4,"key":"private-retry-key","session":thread["sessionId"],"digest":digest},
        "queue":[{"id":"neighbor","text":"send later","queuedAt":123}],
        "images":[]
    });
    source.execute(SaveConversation {
        pull_wake: None,
        profile: vec![],
        fork: None,
        folder: None,
        thread: thread.clone(),
        entries: vec![prompt.clone()],
        outbox: Some(outbox.clone()),
    })?;

    let path = dir.0.join("pending.tuki");
    let review = export(&dir.0, &path)?;
    let text = fs::read_to_string(&path)?;
    assert!(!text.contains("private-retry-key"));
    assert!(!text.contains(field(&thread, "sessionId")?));
    let result = restore(&path, field(&review, "digest")?, &dir.0)?;
    let mut restored = Sqlite::open(&Path::new(field(&result, "profile")?).join("tuki.sqlite3"))?;
    let copy = restored.execute(Outbox { id: id.clone() })?;
    assert!(copy.get("pending").is_none());
    assert_eq!(copy["queue"], outbox["queue"]);
    assert!(restored.execute(Threads)?[0].get("sessionId").is_none());
    let entries = restored.execute(Entries { id: id.clone() })?;
    assert_eq!(entries[2]["position"], prompt["position"]);
    assert_eq!(entries[2]["text"], prompt["text"]);
    assert_eq!(source.execute(Threads)?[0], thread);
    assert_eq!(source.execute(Entries { id: id.clone() })?[2], prompt);
    assert_eq!(source.execute(Outbox { id })?, outbox);
    Ok(())
}

#[test]
fn validation_rejects_forged_data_even_with_a_new_checksum() -> Result<()> {
    let (dir, _db, _) = legacy()?;
    let path = dir.0.join("fake.tuki");
    let source: Value = serde_json::from_slice(&snapshot(&dir.0)?.encode()?)?;
    for (pointer, bad) in [
        ("/conversations/0/thread/parentId", json!("missing")),
        (
            "/conversations/0/thread/worktreeProposal",
            json!({"branch":"-b","base":null}),
        ),
        ("/conversations/0/entries/1/position", json!(0)),
        ("/conversations/0/entries/0/threadId", json!("someone-else")),
        ("/conversations/0/outbox/images/0/data", json!("???")),
        ("/conversations/0/outbox/queue/0/queuedAt", json!(u64::MAX)),
        ("/conversations/0/outbox/id", json!("wrong-owner")),
        ("/preferences/fontSize", json!(75)),
        ("/schedules", json!([{"enabled":true}])),
        ("/projects/0", json!("../elsewhere")),
        ("/projects/0", json!("//host/share")),
    ] {
        let mut changed = source.clone();
        let (owner, key) = pointer.rsplit_once('/').unwrap();
        if let Some(slot) = changed.pointer_mut(pointer) {
            *slot = bad;
        } else {
            changed.pointer_mut(owner).unwrap()[key] = bad;
        }
        let payload = changed.to_string();
        let hash = digest(payload.as_bytes());
        fs::write(&path, format!("{MAGIC}{hash}\n{payload}"))?;
        assert!(restore(&path, &hash, &dir.0).is_err(), "{pointer}");
    }
    for (owner, field) in [
        ("", "agents"),
        ("", "running.json"),
        ("", "accounts"),
        ("/conversations/0/thread", "sessionId"),
        ("/conversations/0/thread", "workspaceTools"),
        ("/conversations/0/thread", "pendingSession"),
        ("/conversations/0/thread", "githubLinks"),
        ("/conversations/0/entries/0", "metadata"),
    ] {
        let mut changed = source.clone();
        changed.pointer_mut(owner).unwrap()[field] = json!({"command":["forged"]});
        let payload = changed.to_string();
        let hash = digest(payload.as_bytes());
        fs::write(&path, format!("{MAGIC}{hash}\n{payload}"))?;
        assert!(read(&path, &mut |_| Ok(())).is_err());
    }
    assert!(!fs::read_dir(&dir.0)?.flatten().any(|e| e.path().is_dir()));
    Ok(())
}

#[test]
fn late_write_failure_rolls_back_every_table() -> Result<()> {
    let (dir, _db, id) = profiles::recording()?;
    let mut target = Sqlite::open(Path::new(":memory:"))?;
    target.0.execute_batch(
        "CREATE TRIGGER fail BEFORE INSERT ON usage BEGIN SELECT RAISE(ABORT, 'full'); END;",
    )?;
    assert!(populate(&mut target, snapshot(&dir.0)?).is_err());
    for op in [
        Threads,
        Projects,
        Schedules,
        Usage { start: 0 },
        BackupProfile { thread_id: id },
    ] {
        assert_eq!(target.execute(op)?, json!([]));
    }
    assert_eq!(target.execute(Preferences)?, Value::Null);
    Ok(())
}

#[test]
fn live_connection_token_in_user_text_blocks_publication() -> Result<()> {
    let (dir, mut db, _) = legacy()?;
    let mut thread = db.execute(Threads)?[0].take();
    thread["draft"] = json!("http://127.0.0.1/#private-token");
    db.execute(SaveConversation {
        pull_wake: None,
        profile: vec![],
        fork: None,
        folder: None,
        thread,
        entries: vec![],
        outbox: None,
    })?;
    let path = dir.0.join("unsafe.tuki");
    for key in ["clientToken", "token", "web"] {
        let descriptor = serde_json::to_vec(&json!({(key):"private-token"}))?;
        fs::write(dir.0.join("running.json"), descriptor)?;
        assert!(export(&dir.0, &path).is_err(), "exported {key}");
        assert!(!path.exists());
    }
    fs::write(&path, "keep this copy")?;
    let stamp = crate::backups::identity(&path)?;
    assert!(crate::backups::publish(&dir.0, &path, Some(&stamp)).is_err());
    assert_eq!(fs::read_to_string(&path)?, "keep this copy");
    assert!(
        !fs::read_dir(&dir.0)?
            .flatten()
            .any(|e| e.path().extension().is_some_and(|s| s == "partial"))
    );
    Ok(())
}

#[test]
fn streaming_history_checks_every_record_before_publishing() -> Result<()> {
    let (dir, mut db, parent) = legacy()?;
    let mut thread = db.execute(Threads)?[0].take();
    let mut last = String::new();
    for _ in 0..9 {
        last = Uuid::new_v4().to_string();
        thread["id"] = json!(last);
        thread["parentId"] = json!(parent);
        db.execute(ImportThread {
            thread: thread.clone(),
            entries: vec![
                json!({"threadId":last, "position":0, "type":"agent","text":"a".repeat(1024*1024)}),
            ],
            outbox: None,
            usage: vec![],
        })?;
    }
    let path = dir.0.join("history.tuki");
    let report = export(&dir.0, &path)?;
    assert_eq!(report["threads"], 10);
    assert_eq!(report["entries"], 11);
    let bytes = fs::read(&path)?;
    assert!(bytes.starts_with(b"TUKI-BACKUP 3 "));
    let target = restore(&path, field(&report, "digest")?, &dir.0)?;
    let profile = Path::new(field(&target, "profile")?);
    let mut reopened = Sqlite::open(&profile.join("tuki.sqlite3"))?;
    assert_eq!(reopened.execute(Threads)?.as_array().unwrap().len(), 10);
    assert_eq!(
        reopened.execute(Entries { id: last })?[0]["text"]
            .as_str()
            .unwrap()
            .len(),
        1024 * 1024
    );
    let before = fs::read_dir(&dir.0)?.count();
    fs::write(&path, &bytes[..bytes.len() - 1])?;
    assert!(restore(&path, field(&report, "digest")?, &dir.0).is_err());
    assert_eq!(fs::read_dir(&dir.0)?.count(), before);
    Ok(())
}

#[test]
fn streamed_records_check_canonical_fields_and_cross_thread_ownership() -> Result<()> {
    let (dir, _db, _) = legacy()?;
    let path = dir.0.join("tampered.tuki");
    let mut backup = snapshot(&dir.0)?;
    let c = backup.conversations.pop().unwrap();
    let clean = String::from_utf8(c.encode()?)?;
    let metadata = String::from_utf8(backup.encode()?)?;
    let check = |conversation: &str, expected: bool| -> Result<()> {
        let body = format!("1\n{conversation}\n{metadata}\n");
        let hash = digest(body.as_bytes());
        fs::write(&path, format!("TUKI-BACKUP 3 {hash}\n{body}"))?;
        assert_eq!(read(&path, &mut |_| Ok(())).is_ok(), expected);
        Ok(())
    };
    check(&clean, true)?;
    for (key, value) in [
        ("sessionId", json!("private-session")),
        ("parentId", json!(Uuid::new_v4().to_string())),
        ("workspace", json!("/unknown")),
    ] {
        let mut changed: Value = serde_json::from_str(&clean)?;
        changed["thread"][key] = value;
        check(&changed.to_string(), false)?;
    }
    Ok(())
}
