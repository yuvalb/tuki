use super::*;
use crate::runtime::uuid;
use serde_json::json;
use tuki_protocol::{HostProject, HostThread, PhoneAction};

struct File(std::path::PathBuf);

impl File {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("tuki-hosts-{}.sqlite3", uuid())))
    }

    fn contains(&self, secret: &str) -> bool {
        let bytes = std::fs::read(&self.0).unwrap();
        bytes.windows(secret.len()).any(|b| b == secret.as_bytes())
    }
}

impl Drop for File {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn thread(title: &str) -> HostThread {
    HostThread {
        workspace: "/projects/atlas".into(),
        provider: "claude".into(),
        title: title.into(),
        updated: 1,
        parent_id: None,
        organization: None,
        side_chat: false,
        pinned: false,
        archived: false,
        unread: false,
        busy: false,
        waiting: false,
        failed: None,
        quiet_completion: None,
    }
}

#[tokio::test]
async fn an_invitation_links_one_host_until_it_is_revoked() -> Result<()> {
    let file = File::new();
    let (db, id, _) = Registry::open(&file.0)?;
    let replaced = db.invite(false, false).await?;
    let code = db.invite(false, false).await?;
    assert!(db.redeem(replaced, "Laptop".into()).await?.is_none());
    for name in ["", "  ", "two\nlines", &"x".repeat(161)] {
        assert!(db.redeem(code.clone(), name.into()).await?.is_none());
    }
    let (key, control, false_grant) = db.redeem(code.clone(), " Laptop ".into()).await?.unwrap();
    assert!(db.redeem(code.clone(), "Again".into()).await?.is_none());
    assert!(!control && !false_grant);
    let (other, control, manager) = db
        .redeem(db.invite(true, true).await?, "Desk".into())
        .await?
        .unwrap();
    assert!(control && manager);
    let pending = db.invite(false, false).await?;
    drop(db);
    for secret in [&code, &key, &other, &pending] {
        assert!(!file.contains(secret), "Incoming access keeps only digests");
    }
    let (db, reopened, _) = Registry::open(&file.0)?;
    assert_eq!(id, reopened);
    assert!(db.redeem(pending, "Late".into()).await?.is_none());
    let mut grant = db.login(key.clone()).await?.unwrap();
    let neighbor = db.login(other.clone()).await?.unwrap();
    let [first, second] = &db.grants().await?[..] else {
        panic!("Expected two grants");
    };
    assert!(!first.control && !grant.control);
    assert!(second.control && neighbor.control);
    assert_eq!((&*first.name, first.connected), ("Laptop", true));
    db.revoke(first.id.clone()).await?;
    assert!(*grant.revoked.wait_for(|revoked| *revoked).await?);
    assert!(!*neighbor.revoked.borrow());
    assert!(db.login(key.clone()).await?.is_none());
    assert_eq!(db.forget(key).await?, None);
    drop(neighbor);
    let [left] = &db.grants().await?[..] else {
        panic!("Expected one grant");
    };
    assert_eq!((&left.id, left.connected), (&second.id, false));
    assert_eq!(db.forget(other).await?, Some(second.id.clone()));
    assert!(db.grants().await?.is_empty());
    Ok(())
}

#[tokio::test]
async fn links_share_the_device_registry_without_changing_paired_devices() -> Result<()> {
    let file = File::new();
    let site = "https://studio.example.org";
    let devices = phones::Registry::open(site.into(), &file.0)?;
    let code = |reply: tuki_protocol::PhoneSettings| reply.pair.unwrap();
    let pair = code(devices.manage(PhoneAction::Pair).await?);
    let phone = devices.pair(pair, "Phone".into(), false).await?;
    let before = devices.manage(PhoneAction::List).await?;
    let (db, id, name) = Registry::open(&file.0)?;
    assert_eq!(name, None);
    let device = code(devices.manage(PhoneAction::Pair).await?);
    let host = db.invite(false, false).await?;
    assert!(db.redeem(device, "Laptop".into()).await?.is_none());
    assert!(
        devices
            .pair(host.clone(), "Phone".into(), false)
            .await
            .is_err()
    );
    let (key, _, _) = db.redeem(host, "Laptop".into()).await?.unwrap();
    assert!(devices.login(key, false).await.is_err());
    assert!(db.login(phone.clone()).await?.is_none());
    devices.login(phone, false).await?;
    assert_eq!(devices.manage(PhoneAction::List).await?, before);
    let link = Saved {
        id: "other".into(),
        name: "Studio".into(),
        origin: site.into(),
        secret: "outgoing".into(),
        control: true,
        manage_clients: true,
    };
    db.save_link(link.clone(), None).await?;
    assert!(
        db.save_link(link.clone(), Some("stale".into()))
            .await
            .is_err()
    );
    assert!(
        db.save_link(link.clone(), None).await.is_err(),
        "One link for each host"
    );
    db.track(link.clone(), "owner".into(), "pending".into())
        .await?;
    let replacement = Saved {
        secret: "new link".into(),
        ..link.clone()
    };
    db.save_link(replacement, Some(link.secret.clone())).await?;
    assert!(db.track(link, "owner".into(), "late".into()).await.is_err());
    assert!(db.pending().await?.is_empty());
    db.rename_link("other".into(), "Workshop".into()).await?;
    db.rename("Laptop".into()).await?;
    drop(db);
    let (db, reopened, name) = Registry::open(&file.0)?;
    assert_eq!((reopened, name.as_deref()), (id, Some("Laptop")));
    let saved = db.unlink("other".into()).await?.unwrap();
    assert!(saved.control);
    assert_eq!((&*saved.name, &*saved.secret), ("Workshop", "new link"));
    assert!(db.unlink("other".into()).await?.is_none());
    drop((db, devices));
    assert!(
        !file.contains("outgoing"),
        "Unlinking also erases the secret"
    );
    Ok(())
}

#[test]
fn applying_changes_always_reproduces_the_other_list() {
    let project = |name: &str| HostProject {
        snoozed: None,
        id: Some(name.into()),
        name: name.into(),
        root: format!("/projects/{name}"),
        primary: true,
        title: None,
        icon: None,
        symbol: None,
        color: None,
    };
    // Every combination of three threads, two titles, two names and two projects.
    let lists: Vec<_> = (0..108)
        .map(|n| {
            let threads = [n % 3, n / 3 % 3, n / 9 % 3];
            List {
                name: ["Studio", "Laptop"][n / 27 % 2].into(),
                projects: vec![project(["atlas", "orbit"][n / 54])],
                threads: (0..3)
                    .filter(|&i| threads[i] > 0)
                    .map(|i| (i.to_string(), thread(["", "One", "Two"][threads[i]])))
                    .collect(),
            }
        })
        .collect();
    for old in &lists {
        let mut fresh = List::default();
        let mut budget = list::ListBudget::default();
        assert!(budget.accepts(None, &old.changes(None)));
        fresh.apply(old.changes(None));
        assert_eq!(&fresh, old);
        for next in &lists {
            let changes = next.changes(Some(old));
            assert_eq!(changes == Default::default(), old == next);
            assert!(budget.accepts(Some(old), &changes));
            assert!(budget.accepts(Some(next), &old.changes(Some(next))));
            let mut copy = old.clone();
            copy.apply(changes);
            assert_eq!(&copy, next);
        }
    }
}

#[test]
fn older_host_rows_omit_the_failure_flag() {
    let mut row = thread("Map");
    let old = json!(row);
    assert!(old.get("failed").is_none());
    assert_eq!(serde_json::from_value::<HostThread>(old).unwrap(), row);
    row.failed = Some(true);
    assert_eq!(json!(row)["failed"], true);
}

#[test]
fn a_viewer_receives_only_the_hosts_that_changed() {
    let host = |title: &str| {
        let mut list = List::named("Studio".into());
        list.threads.insert("thread".into(), thread(title));
        Arc::new(LinkedHost {
            control: None,
            origin: "https://studio.example.org".into(),
            status: HostStatus::Connected,
            seen: None,
            list,
        })
    };
    let name = Some("Laptop".to_owned());
    let (first, second) = (host("One"), host("One"));
    let mut links = BTreeMap::from([("a".to_owned(), first), ("b".to_owned(), second.clone())]);
    let sent = |links: &BTreeMap<_, _>| Sent {
        name: name.clone(),
        links: links.clone(),
    };
    let empty = changes(&None, &BTreeMap::new(), None).unwrap();
    assert_eq!(json!(empty), json!({"linked":{}}), "Clears a stale list");
    let full = changes(&name, &links, None).unwrap();
    assert_eq!(full.linked.len(), 2);
    let before = sent(&links);
    assert_eq!(changes(&name, &links, Some(&before)), None);
    let mut offline = (*host("Two")).clone();
    offline.status = HostStatus::Offline;
    offline.seen = Some(5);
    links.insert("a".into(), Arc::new(offline));
    let patch = json!(changes(&name, &links, Some(&before)).unwrap());
    assert_eq!(patch["linked"].as_object().unwrap().len(), 1);
    let mut changed = thread("Two");
    changed.updated = 1;
    assert_eq!(
        patch["linked"]["a"],
        json!({
            "origin":"https://studio.example.org", "status":"offline", "seen":5,
            "threads":{"thread":changed}
        })
    );
    links.remove("a");
    let patch = json!(changes(&name, &links, Some(&before)).unwrap());
    assert_eq!(patch, json!({"name":"Laptop","linked":{"a":null}}));
    let renamed = changes(&Some("Desk".into()), &links, Some(&sent(&links))).unwrap();
    assert_eq!(json!(renamed), json!({"name":"Desk","linked":{}}));
}

#[test]
fn a_private_address_supplies_a_short_name() {
    for (origin, name) in [
        ("https://studio.tail1.example.org", "studio"),
        ("https://studio.example.org:9443", "studio"),
        ("https://192.0.2.4", "192.0.2.4"),
        ("https://[2001:db8::1]", "[2001:db8::1]"),
    ] {
        assert_eq!(default_name(origin).as_deref(), Some(name));
    }
}
