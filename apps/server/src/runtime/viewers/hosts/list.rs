//! The part of a host that a linked host may see, and changes between two lists.
use crate::runtime::Hub;
use std::collections::BTreeMap;
use tuki_protocol::{HostListPatch, HostProject, HostThread};

pub(super) const LIST_LIMIT: usize = 16 << 20;

/// One connection starts with a replacement list. Charge only changed rows so
/// a busy thread never requires re-encoding every other thread on this host.
#[derive(Default)]
pub(super) struct ListBudget {
    projects: usize,
    threads: usize,
}

impl ListBudget {
    pub fn accepts(&mut self, current: Option<&List>, patch: &HostListPatch) -> bool {
        let projects = patch.projects.as_ref().map_or(self.projects, |rows| {
            serde_json::to_vec(rows).map_or(LIST_LIMIT + 1, |json| json.len())
        });
        let mut threads = self.threads;
        for (id, next) in patch.threads.iter().flatten() {
            let size = |row: &HostThread| {
                serde_json::to_vec(&(id, row)).map_or(LIST_LIMIT + 1, |json| json.len())
            };
            if let Some(previous) = current.and_then(|list| list.threads.get(id)) {
                threads -= size(previous);
            }
            if let Some(row) = next {
                threads += size(row);
            }
        }
        if projects + threads > LIST_LIMIT {
            return false;
        }
        self.projects = projects;
        self.threads = threads;
        true
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct List {
    pub name: String,
    pub projects: Vec<HostProject>,
    pub threads: BTreeMap<String, HostThread>,
}

impl List {
    pub fn named(name: String) -> Self {
        Self {
            name,
            ..Default::default()
        }
    }

    /// Everything when there is no earlier list.
    pub fn changes(&self, old: Option<&Self>) -> HostListPatch {
        let mut threads: BTreeMap<_, _> = self
            .threads
            .iter()
            .filter(|(id, thread)| old.is_none_or(|old| old.threads.get(*id) != Some(thread)))
            .map(|(id, thread)| (id.clone(), Some(thread.clone())))
            .collect();
        for id in old.into_iter().flat_map(|old| old.threads.keys()) {
            if !self.threads.contains_key(id) {
                threads.insert(id.clone(), None);
            }
        }
        HostListPatch {
            name: old
                .is_none_or(|old| old.name != self.name)
                .then(|| self.name.clone()),
            projects: old
                .is_none_or(|old| old.projects != self.projects)
                .then(|| self.projects.clone()),
            threads: (old.is_none() || !threads.is_empty()).then_some(threads),
        }
    }

    pub fn apply(&mut self, patch: HostListPatch) {
        if let Some(name) = patch.name {
            self.name = name;
        }
        if let Some(projects) = patch.projects {
            self.projects = projects;
        }
        for (id, thread) in patch.threads.into_iter().flatten() {
            match thread {
                Some(thread) => self.threads.insert(id, thread),
                None => self.threads.remove(&id),
            };
        }
    }
}

impl Hub {
    /// Read only. A viewer would select a thread, mark it read and could ask a
    /// model for suggestions.
    pub(super) async fn host_list(&self) -> List {
        let name = self.host_name().unwrap_or_default();
        let data = self.data.lock().await;
        let label = |key: &str, root: &str| data.preferences[key][root].as_str().map(str::to_owned);
        let projects = data
            .visible_projects(|_| false)
            .1
            .into_iter()
            .map(|folder| {
                let a = &data.preferences["projectAppearances"][&folder.root];
                HostProject {
                    snoozed: folder
                        .id
                        .as_ref()
                        .is_some_and(|id| {
                            data.preferences["projectSnoozes"][id]["type"] == "snoozed"
                        })
                        .then_some(true),
                    id: folder.id.clone(),
                    name: folder.name.clone(),
                    root: folder.root.clone(),
                    primary: folder.primary,
                    title: label("projectTitles", &folder.root),
                    icon: label("projectIcons", &folder.root),
                    symbol: a
                        .get("icon")
                        .unwrap_or(&a["suggestedIcon"])
                        .as_str()
                        .map(str::to_owned),
                    color: serde_json::from_value(
                        a.get("color").unwrap_or(&a["suggestedColor"]).clone(),
                    )
                    .ok(),
                }
            })
            .collect();
        let threads = data
            .threads
            .iter()
            .filter(|(_, thread)| thread.composer.is_none())
            .map(|(id, thread)| {
                let fields = &thread.meta.fields;
                let busy = thread.busy_including_scheduled_work();
                let waiting = thread.needs_attention(true);
                let failed = !busy
                    && !waiting
                    && fields["organization"].is_null()
                    && fields["quotaPause"]["scheduled"] != true
                    && (fields["turnFailed"] == true || !fields["agentFailure"].is_null());
                let summary = HostThread {
                    workspace: thread.meta.workspace.clone(),
                    provider: thread.meta.provider.clone(),
                    title: fields["title"].as_str().unwrap_or_default().to_owned(),
                    updated: fields["updated"].as_u64().unwrap_or_default(),
                    parent_id: fields["parentId"].as_str().map(str::to_owned),
                    organization: serde_json::from_value(fields["organization"].clone()).ok(),
                    side_chat: fields["sideChat"] == true,
                    pinned: fields["pinned"] == true,
                    archived: fields["archived"] == true,
                    unread: fields["unread"] == true,
                    busy,
                    waiting,
                    failed: failed.then_some(true),
                    quiet_completion: thread.quiet_completion.then_some(true),
                };
                (id.clone(), summary)
            })
            .collect();
        List {
            name,
            projects,
            threads,
        }
    }
}
