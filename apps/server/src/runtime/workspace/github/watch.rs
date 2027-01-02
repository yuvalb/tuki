use super::follow;
use super::{
    Arc, Duration, GithubLink, HashMap, Hub, Pull, Result, Store, Thread, cli, json, read, tracked,
    uuid,
};

pub(in crate::runtime) fn links(t: &Thread) -> Result<Vec<GithubLink>> {
    let value = &t.meta.fields["githubLinks"];
    if value.is_null() {
        return Ok(Vec::new());
    }
    Ok(serde_json::from_value(value.clone())?)
}

pub(super) async fn save(thread: &mut Thread, store: &Store, links: &[GithubLink]) -> Result<()> {
    let old = std::mem::replace(&mut thread.meta.fields["githubLinks"], json!(links));
    if let Err(error) = thread.save(store).await {
        thread.meta.fields["githubLinks"] = old;
        return Err(error);
    }
    Ok(())
}

impl Hub {
    pub(in crate::runtime) fn start_github_watches(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        let mut shutdown = self.app.shutdown.clone();
        tokio::spawn(async move {
            let mut interval = Duration::from_secs(5);
            // The restart test restores a watch before each scripted poll.
            #[cfg(debug_assertions)]
            if std::env::var_os("TUKI_TEST_GH_COMMAND").is_some()
                && std::env::var("TUKI_TEST_GH_POLL_ON_START").as_deref() == Ok("1")
            {
                interval = Duration::ZERO;
            }
            loop {
                tokio::select! {
                    _=shutdown.wait_for(|stop|*stop)=>break,
                    _=tokio::time::sleep(interval)=>{}
                }
                let Some(hub) = weak.upgrade() else { break };
                interval = Duration::from_secs(90);
                let mut targets = HashMap::<_, Vec<_>>::new();
                {
                    let data = hub.data.lock().await;
                    for thread in data
                        .threads
                        .values()
                        .filter(|t| t.meta.fields["archived"] != true)
                    {
                        for link in links(thread).unwrap_or_default().into_iter().filter(|l| {
                            l.kind == Pull && (l.watching || follow::active(thread, &l.revision))
                        }) {
                            let Ok(root) =
                                data.repository_root(&thread.id(), link.tracked_id.as_deref())
                            else {
                                continue;
                            };
                            targets
                                .entry((root.to_owned(), link.repo.clone(), link.id.clone()))
                                .or_default()
                                .push((thread.id(), follow::active(thread, &link.revision), link));
                        }
                    }
                }
                for ((root, repo, id), threads) in targets {
                    if *shutdown.borrow() {
                        return;
                    }
                    if threads.iter().any(|(_, _, link)| link.tracked_id.is_some())
                        && tracked::validate_repository(&root).await.is_err()
                    {
                        continue;
                    }
                    if cli::origin(&root).await.as_deref().ok() != Some(repo.as_str()) {
                        continue;
                    }
                    let item = read::current(&repo, Pull, &id).await.ok();
                    let mut incomplete = std::collections::HashSet::new();
                    if threads.iter().any(|(_, active, _)| *active)
                        && let Some(pull) = item.as_ref().filter(|i| i.state == "open")
                        && let Ok((events, partial)) =
                            follow::events(&repo, &id, &pull.head, false).await
                    {
                        for (thread, active, link) in &threads {
                            if *active {
                                let result =
                                    follow::poll(&hub, &root, link, thread, &pull.head, &events)
                                        .await;
                                if partial || result.is_err() {
                                    incomplete.insert(link.revision.clone());
                                }
                            }
                        }
                    }
                    let status = match &item {
                        Some(item) if item.state == "open" => {
                            match read::checks(&repo, &item.head).await {
                                Ok(checks) => summary(&checks),
                                Err(_) => "checks unavailable".into(),
                            }
                        }
                        Some(item) => item.state.clone(),
                        None => "pull request unavailable".into(),
                    };
                    let mut d = hub.data.lock().await;
                    for (thread_id, _, target) in threads {
                        let revision = target.revision;
                        let tracked_id = target.tracked_id;
                        if d.repository_root(&thread_id, tracked_id.as_deref()).ok()
                            != Some(root.as_str())
                        {
                            continue;
                        }
                        let Some(t) = d.threads.get_mut(&thread_id) else {
                            continue;
                        };
                        if t.meta.fields["archived"] == true {
                            continue;
                        }
                        let Ok(mut current) = links(t) else { continue };
                        let Some(link) = current.iter_mut().find(|l| l.revision == revision) else {
                            continue;
                        };
                        let full = follow::full(t, &revision);
                        let following = follow::active(t, &revision);
                        let ending = full
                            || following
                                && item.as_ref().is_some_and(|i| {
                                    matches!(i.state.as_str(), "closed" | "merged")
                                });
                        let issue = "Follow-up incomplete. Retrying.";
                        let status = if full {
                            "Follow-up stopped. Restart to clear the event history."
                        } else if following && (incomplete.contains(&revision) || item.is_none()) {
                            issue
                        } else {
                            &status
                        };
                        if !link.watching
                            && !ending
                            && !(following && (status == issue || link.status == issue))
                        {
                            continue;
                        }
                        if !ending
                            && link.status == status
                            && item.as_ref().is_none_or(|i| link.title == i.title)
                        {
                            continue;
                        }
                        status.clone_into(&mut link.status);
                        if let Some(item) = &item {
                            link.title.clone_from(&item.title);
                        }
                        let previous = t.meta.fields["githubFollowups"].clone();
                        if ending
                            && let Some(states) = t.meta.fields["githubFollowups"].as_object_mut()
                        {
                            states.remove(&revision);
                        }
                        let unread = std::mem::replace(&mut t.meta.fields["unread"], json!(true));
                        if save(t, &hub.store, &current).await.is_ok() {
                            t.organization_revision = uuid();
                            d.resource_revision = uuid();
                            hub.notify();
                        } else {
                            t.meta.fields["githubFollowups"] = previous;
                            t.meta.fields["unread"] = unread;
                        }
                    }
                }
            }
        });
    }
}

fn summary(checks: &[read::Check]) -> String {
    if checks.is_empty() {
        return "no checks".into();
    }
    let mut failed = 0;
    let mut pending = 0;
    let mut incomplete = None;
    for check in checks {
        match check.status.as_str() {
            "error" | "failure" | "timed_out" | "cancelled" | "action_required"
            | "startup_failure" => failed += 1,
            "success" | "neutral" | "skipped" => {}
            "not displayed" => incomplete = Some("partial checks"),
            "unknown" => incomplete = Some("checks unavailable"),
            _ => pending += 1,
        }
    }
    if failed > 0 {
        format!("{failed} failed")
    } else if let Some(label) = incomplete {
        if pending > 0 {
            format!("{pending} pending ({label})")
        } else {
            label.into()
        }
    } else if pending == 0 {
        "checks passed".into()
    } else {
        format!("{pending} pending")
    }
}
