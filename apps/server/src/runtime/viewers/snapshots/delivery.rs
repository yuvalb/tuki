use super::{Arc, Data, Hub, Thread, Value, Viewer, ViewerRole, json, phones};
use crate::runtime::conversations::RECEIPT_ROWS;
use crate::storage::Store;
use tokio::sync::{Mutex, mpsc, watch};
use tuki_protocol::{BrowserHost, WorkspaceUpdate};

fn hub(count: usize, rows: usize) -> Arc<Hub> {
    let mut data = Data {
        projects: vec!["sample".into()],
        preferences: json!({}),
        ..Default::default()
    };
    for i in 0..count {
        let id = i.to_string();
        let history = (0..if i == 0 { rows } else { 0 })
            .map(|position| {
                json!({
                    "threadId": id, "position": position, "type": if position % 2 == 0 {"user"} else {"agent"},
                    "messageId":position.to_string(), "text":"Update"
                })
            })
            .collect();
        data.threads.insert(
            id.clone(),
            Thread::new(
                json!({
                    "id":id, "provider":"example","workspace":"sample","title":format!("Report {i}")
                }),
                history,
                Value::Null,
            )
            .unwrap(),
        );
    }
    let app = Arc::new(crate::AppState {
        jobs: data.jobs.clone(),
        storage: None,
        client: None,
        token: None,
        workspace: "sample".into(),
        claude: None,
        codex: None,
        agents_file: None,
        proxy_chains: Default::default(),
        mcp_url: None,
        tools: Default::default(),
        browser: crate::browser::Browser::new(BrowserHost::Headless),
        renderer_origin: None,
        shutdown: watch::channel(false).1,
    });
    Arc::new(Hub {
        changed: app.jobs.changed.clone(),
        app,
        store: Store::in_memory(),
        data: Mutex::new(data),
        home_drafts: Mutex::default(),
        context_writes: Mutex::default(),
        model_reads: tokio::sync::Semaphore::new(1),
        predictions: tokio::sync::Semaphore::new(1),
        origin: String::new(),
        visuals: Mutex::default(),
        merge_reviews: Mutex::default(),
        detached_shells: Default::default(),
        loopback_clients: Default::default(),
        phones: None,
        hosts: None,
        board_requests: Default::default(),
        token: String::new(),
    })
}

#[tokio::test]
async fn late_limits_cannot_replace_the_new_sign_in() {
    use crate::storage::Operation::UsageLimits;
    use tuki_protocol::ServerMessage;
    let hub = hub(2, 0);
    for thread in hub.data.lock().await.threads.values_mut() {
        thread.live = Some(mpsc::channel(1).0);
    }
    let sign_in = |name: &str| ServerMessage::AccountState {
        state: "authenticated".into(),
        limit_owner: Some(name.into()),
    };
    let quota = |value| {
        serde_json::from_value(json!({"type":"quota","lines":[],"meters":[{"pool":"plan","id":"week","label":"Weekly","percent":value}]})).unwrap()
    };
    hub.receive("0", 0, sign_in("first")).await.unwrap();
    hub.receive("0", 0, quota(35)).await.unwrap();
    hub.receive("1", 0, sign_in("second")).await.unwrap();
    hub.receive("1", 0, quota(8)).await.unwrap();
    hub.receive("0", 0, sign_in("first")).await.unwrap();
    hub.receive("0", 0, quota(98)).await.unwrap();
    let history = || hub.store.run(UsageLimits { start: 0 });
    assert_eq!(history().await.unwrap()[0]["meters"][0]["percent"], 8.0);
    hub.data
        .lock()
        .await
        .threads
        .get_mut("0")
        .unwrap()
        .generation += 1;
    hub.receive("0", 1, quota(12)).await.unwrap();
    assert_eq!(history().await.unwrap()[0]["meters"][0]["percent"], 12.0);
}

fn viewer(role: ViewerRole) -> Viewer {
    Viewer::new(role, mpsc::channel(1).0, "0".into(), None)
}

async fn stream(hub: &Arc<Hub>, position: usize) {
    let event = json!({"type":"chunk","role":"agent","text":"!","messageId":position.to_string()});
    hub.receive("0", 0, serde_json::from_value(event).unwrap())
        .await
        .unwrap();
}

#[tokio::test]
async fn delivery_work_per_edit() {
    let hub = hub(1000, 10000);
    let mut viewers: Vec<_> = (0..12).map(|_| viewer(ViewerRole::Local)).collect();
    let mut work = Vec::new();
    for stage in ["initial", "unchanged", "typing", "stream"] {
        match stage {
            "typing" => hub
                .data
                .lock()
                .await
                .thread("0")
                .unwrap()
                .replace_draft(&hub.store, "a".into(), None)
                .await
                .unwrap(),
            "stream" => stream(&hub, 9999).await,
            _ => {}
        }
        let mut elapsed = std::time::Duration::ZERO;
        let (mut builds, mut rows, mut bytes) = (0, 0, 0);
        RECEIPT_ROWS.set(0);
        for v in &mut viewers {
            v.previous.builds = 0;
            v.previous.main.scans = 0;
            let start = std::time::Instant::now();
            let view = hub.view(v).await;
            elapsed += start.elapsed();
            builds += v.previous.builds;
            rows += v.previous.main.scans;
            if stage == "typing" {
                assert_eq!(view.threads.as_ref().unwrap().len(), 1);
            }
            if stage == "stream" {
                assert_eq!(
                    view.main.entries.as_ref().unwrap().changed[0].1["text"],
                    "Update!"
                );
            }
            let size = serde_json::to_string(&WorkspaceUpdate { view })
                .unwrap()
                .len();
            if stage != "initial" {
                assert!(size < 2048);
            }
            bytes += size;
        }
        eprintln!(
            "{stage} {elapsed:?} builds={builds} rows={rows} receipts={} bytes={bytes}",
            RECEIPT_ROWS.get()
        );
        work.push((builds, rows, RECEIPT_ROWS.get()));
    }
    assert_eq!(work[0], (12000, 120000, 0));
    assert_eq!(work[1], (0, 0, 0));
    assert_eq!(work[2], (12, 0, 0));
    assert!(work[3].0 <= 12);
    assert_eq!((work[3].1, work[3].2), (12, 0));
}

fn phone() -> Viewer {
    viewer(ViewerRole::Phone(phones::Grant::linked(
        "sample".into(),
        "phone".into(),
        false,
        watch::channel(false).1,
    )))
}

#[tokio::test]
async fn coalesced_updates_reconstruct_a_fresh_selection() {
    let hub = hub(4, 260);
    let mut local = viewer(ViewerRole::Local);
    let mut paired = phone();
    let initial = hub.view(&mut local).await;
    let mut threads = initial.threads.unwrap();
    let mut entries = initial.main.entries.unwrap().changed;
    let page = hub.view(&mut paired).await.main.entries.unwrap();
    assert_eq!(page.start, Some(160));
    assert!(serde_json::to_vec(&page).unwrap().len() < 20_000);
    paired.previous.load_history("0", 160, false).unwrap();
    stream(&hub, 259).await;
    let prepended = hub.view(&mut paired).await.main.entries.unwrap();
    assert_eq!(prepended.start, Some(60));
    assert_eq!(prepended.changed.len(), 101);
    assert_eq!(prepended.changed[100].1["text"], "Update!");
    assert!(paired.previous.load_history("0", 160, false).is_err());
    stream(&hub, 1).await;
    stream(&hub, 259).await;
    {
        let mut data = hub.data.lock().await;
        data.thread("1").unwrap().meta.fields["title"] = json!("Report 0");
        data.thread("2").unwrap().chat.fields["workState"] = json!({"state":"requires_action"});
        data.threads.remove("3");
    }
    let update = hub.view(&mut local).await;
    for (id, summary) in update.threads.unwrap() {
        if summary.is_none() {
            threads.remove(&id);
        } else {
            threads.insert(id, summary);
        }
    }
    for (index, row) in update.main.entries.unwrap().changed {
        entries[index].1 = row;
    }
    let fresh = hub.view(&mut viewer(ViewerRole::Local)).await;
    assert_eq!(threads, fresh.threads.unwrap());
    assert_eq!(entries, fresh.main.entries.unwrap().changed);
    assert_eq!(threads["0"].as_ref().unwrap()["promptPreview"], "Update");
    assert_eq!(threads["2"].as_ref().unwrap()["waiting"], true);
    assert_eq!(entries[1].1["text"], "Update!");
    assert_eq!(entries[259].1["text"], "Update!!");
    let phone_patch = hub.view(&mut paired).await;
    assert!(
        phone_patch
            .threads
            .unwrap()
            .values()
            .flatten()
            .all(|s| s.get("promptPreview").is_none())
    );
    let changed = phone_patch.main.entries.unwrap().changed;
    assert_eq!(changed.len(), 1);
    assert_eq!(changed[0].0, 199);
    assert_eq!(changed[0].1["text"], "Update!!");
}

#[tokio::test]
async fn replacements_with_equal_revisions_refresh_rows_and_outbox() {
    let hub = hub(3, 2);
    let mut local = viewer(ViewerRole::Local);
    hub.view(&mut local).await;
    let replaced = Thread::new(
        json!({"id":"0","provider":"example","workspace":"sample","title":"New"}),
        vec![
            json!({"position":0,"type":"user","text":"New"}),
            json!({"position":1,"type":"agent","text":"Reply"}),
        ],
        json!({"images":[]}),
    )
    .unwrap();
    hub.data.lock().await.threads.insert("0".into(), replaced);
    let update = hub.view(&mut local).await;
    assert_eq!(update.main.entries.unwrap().changed[0].1["text"], "New");
    assert!(update.main.outbox.is_some());
    local.previous.invalidate_draft("0");
    assert_eq!(
        hub.view(&mut local).await.threads.unwrap()["0"]
            .as_ref()
            .unwrap()["draft"],
        ""
    );
    local.previous.invalidate_draft("0");
    {
        let mut data = hub.data.lock().await;
        data.threads.remove("0");
        let other = data.thread("2").unwrap();
        other.meta.workspace = "another".into();
        other.meta.fields["updated"] = json!(100);
    }
    let removed = hub.view(&mut local).await;
    assert_eq!(removed.threads.unwrap()["0"], None);
    assert_eq!(removed.main.selected, "1");
    assert!(removed.main.entries.is_some());
}

#[tokio::test]
async fn selected_details_follow_access_even_when_metadata_stays_the_same() {
    let hub = hub(3, 0);
    let mut local = viewer(ViewerRole::Local);
    let mut paired = phone();
    let child = Thread::new(
        json!({"id":"0","provider":"example","workspace":"sample",
        "forkOrigin":{"threadId":"1","excerpt":"Shared context"}}),
        vec![json!({"position":0,"type":"notice",
            "delegatedRun":{"id":"0:1","owner":"1","state":{"interrupted":"Review"}}})],
        Value::Null,
    )
    .unwrap();
    hub.data.lock().await.threads.insert("0".into(), child);
    let first = hub.view(&mut local).await;
    assert_eq!(
        first.main.chat.unwrap()["interruptedTask"]["message"],
        "Review"
    );
    assert_eq!(
        first.threads.unwrap()["0"].as_ref().unwrap()["forkOrigin"]["excerpt"],
        "Shared context"
    );
    assert!(
        hub.view(&mut paired)
            .await
            .main
            .chat
            .unwrap()
            .get("interruptedTask")
            .is_none()
    );
    local.selected = "2".into();
    let switched = hub.view(&mut local).await;
    assert!(
        switched.threads.unwrap()["0"].as_ref().unwrap()["forkOrigin"]
            .get("excerpt")
            .is_none()
    );
    local.watching[0] = Some("0".into());
    let watching = hub.view(&mut local).await;
    assert!(
        watching
            .side
            .unwrap()
            .chat
            .unwrap()
            .get("interruptedTask")
            .is_none()
    );
    assert_eq!(
        watching.threads.unwrap()["0"].as_ref().unwrap()["forkOrigin"]["excerpt"],
        "Shared context"
    );
    hub.data.lock().await.threads.remove("1");
    let deleted = hub.view(&mut local).await;
    assert!(
        deleted.threads.unwrap()["0"].as_ref().unwrap()["forkOrigin"]
            .get("excerpt")
            .is_none()
    );
    local.selected = "0".into();
    assert!(
        hub.view(&mut local)
            .await
            .main
            .chat
            .unwrap()
            .get("interruptedTask")
            .is_none()
    );
}

#[tokio::test]
async fn recovery_replaces_a_loaded_prompt_before_another_save() {
    let hub = hub(1, 1);
    let mut local = viewer(ViewerRole::Local);
    {
        let mut data = hub.data.lock().await;
        let thread = data.thread("0").unwrap();
        thread.chat.status = tuki_protocol::ThreadStatus::Working;
        thread.entries[0].fields["messageId"] = Value::Null;
    }
    let first = hub.view(&mut local).await;
    assert_eq!(first.main.entries.unwrap().changed[0].1["type"], "user");
    let failure =
        tuki_protocol::ServerMessage::failure(tuki_protocol::FailureKind::SignIn, "Sign in");
    hub.data
        .lock()
        .await
        .thread("0")
        .unwrap()
        .receive(&hub.store, failure)
        .await
        .unwrap();
    let update = hub.view(&mut local).await;
    let entries = update.main.entries.unwrap();
    assert_eq!(entries.changed[0].1["type"], "notice");
    assert_eq!(update.main.outbox.unwrap()["queue"][0]["text"], "Update");
    let fresh = hub.view(&mut viewer(ViewerRole::Local)).await;
    assert_eq!(entries.changed, fresh.main.entries.unwrap().changed);
}

#[tokio::test]
async fn selection_distinguishes_an_explicit_quota_clear_from_an_omitted_field() {
    let hub = hub(2, 0);
    let mut local = viewer(ViewerRole::Local);
    hub.data.lock().await.thread("0").unwrap().meta.fields["quotaPause"] = Value::Null;
    for selected in ["0", "1", "0"] {
        local.selected = selected.into();
        let threads = hub.view(&mut local).await.threads.unwrap();
        let summary = threads["0"].as_ref().unwrap();
        assert_eq!(
            summary.get("quotaPause"),
            (selected == "0").then_some(&Value::Null)
        );
    }
}

#[tokio::test]
async fn simultaneous_windows_claim_each_live_request_once_and_drop_withdrawn_requests() {
    let hub = hub(1, 0);
    let mut first = viewer(ViewerRole::Owner);
    let mut second = viewer(ViewerRole::Local);
    hub.view(&mut first).await;
    hub.view(&mut second).await;
    for request in ["first", "second"] {
        let event = json!({"type":"question","requestId":request,"message":"Continue?"});
        hub.receive("0", 0, serde_json::from_value(event).unwrap())
            .await
            .unwrap();
    }
    let events = hub.view(&mut first).await.alerts.unwrap();
    assert_eq!(events.len(), 2);
    assert_eq!(
        json!(events),
        json!(hub.view(&mut second).await.alerts.unwrap())
    );
    assert_eq!(json!(events[0])["kind"], "question");
    assert_ne!(events[0].id, events[1].id);
    assert!(
        hub.view(&mut viewer(ViewerRole::Local))
            .await
            .alerts
            .is_none()
    );
    assert!(hub.view(&mut first).await.alerts.is_none());
    assert!(hub.data.lock().await.claim_alert(&events[0].id));
    assert!(!hub.data.lock().await.claim_alert(&events[0].id));
    hub.receive(
        "0",
        0,
        tuki_protocol::ServerMessage::Withdraw {
            request_id: "second".into(),
        },
    )
    .await
    .unwrap();
    assert!(!hub.data.lock().await.claim_alert(&events[1].id));
}

#[tokio::test]
async fn a_late_window_receives_the_same_claimed_usage_alert() {
    let hub = hub(1, 0);
    let mut first = viewer(ViewerRole::Owner);
    let mut second = viewer(ViewerRole::Local);
    hub.view(&mut first).await;
    hub.view(&mut second).await;
    hub.data.lock().await.thread("0").unwrap().meta.fields["quotaPause"] =
        json!({"scheduled":false});
    let events = hub.view(&mut first).await.alerts.unwrap();
    assert!(hub.data.lock().await.claim_alert(&events[0].id));
    let later = hub.view(&mut second).await.alerts.unwrap();
    assert_eq!(events[0].id, later[0].id);
    assert!(!hub.data.lock().await.claim_alert(&later[0].id));
}
