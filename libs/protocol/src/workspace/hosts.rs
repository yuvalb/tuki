//! Messages between two linked hosts, and what viewers see of a link.
use super::ThreadOrganization;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use ts_rs::TS;

/// Owner commands for links in both directions. Never derive Debug. An
/// invitation carries a one-use code.
#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum HostAction {
    List,
    /// Let another host list this one.
    Invite,
    /// Explicit permission to control conversations and edit the workspace.
    InviteControl,
    InviteManager {
        control: bool,
    },
    /// Redeem an invitation created on another host.
    Link {
        invitation: String,
    },
    /// Stop listing another host.
    Unlink {
        id: String,
        revision: String,
    },
    /// End another host's access to this one.
    Revoke {
        id: String,
    },
    Rename {
        name: String,
    },
}

/// Only an invite returns a private one-use invitation. Never derive Debug.
/// A name comes from the owner or a private address. Sharing requires that
/// address. If unlinking reports an unreachable host, its grant remains there.
#[serde_with::skip_serializing_none]
#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields)]
pub struct HostSettings {
    pub name: Option<String>,
    pub origin: Option<String>,
    pub links: Vec<HostLink>,
    pub grants: Vec<HostGrant>,
    pub invitation: Option<String>,
    pub unreachable: Option<bool>,
    pub revoked: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct HostLink {
    pub control: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub manage_clients: Option<bool>,
    pub id: String,
    // A new connection to the same host must survive stale confirmations.
    pub revision: String,
    pub name: String,
    pub origin: String,
    pub status: HostStatus,
}

/// A host that may list this one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct HostGrant {
    pub control: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub manage_clients: Option<bool>,
    pub id: String,
    pub name: String,
    pub used: u64,
    pub connected: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum HostStatus {
    Connecting,
    Connected,
    Offline,
    /// The other host no longer accepts this link.
    Ended,
    /// Another profile answers at the saved address.
    Replaced,
    /// The two hosts do not share a protocol version.
    Update,
}

/// A named linked computer or "auto". The source resolves its own HEAD.
#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(optional_fields)]
pub struct RemoteRun {
    pub host: String,
    pub branch: String,
    pub title: String,
    pub message: String,
    pub provider: String,
    pub model: Option<String>,
    pub os: Option<String>,
    pub tools: Option<Vec<String>>,
    pub min_memory_mb: Option<u32>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum HostOperation {
    Choices {
        repository: String,
    },
    Probe {
        repository: String,
        branch: String,
        provider: String,
        tools: Vec<String>,
    },
    Start {
        repository: String,
        project: String,
        commit: String,
        owner: String,
        run: Box<RemoteRun>,
    },
    Result {
        owner: String,
        task_id: String,
    },
}

#[derive(Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct HostCapacity {
    pub project: String,
    pub os: String,
    pub available_mb: u32,
    pub cpu: u32,
    pub busy: u32,
}

/// Advisory defaults from a matching checkout. Never include account or session details.
#[derive(Default, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RemoteChoices {
    pub agents: BTreeMap<String, Vec<String>>,
    pub tools: Vec<String>,
}

#[derive(Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ExecutionReply {
    Choices {
        choices: RemoteChoices,
    },
    Capacity {
        capacity: HostCapacity,
    },
    Task {
        task_id: String,
        thread_id: String,
        status: String,
        result: Option<String>,
        truncated: bool,
        // The worker's Git spelling on launch, absent for status reads.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        branch: Option<String>,
    },
    Unavailable,
}

/// Sent before any credential, so a host can check whom it reached.
#[derive(Serialize, Deserialize, TS)]
pub struct HostHello {
    pub version: u32,
    pub id: String,
}

/// The first message selects a list, a control session or a link operation. Never derive Debug.
#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum HostRequest {
    Clients {
        id: String,
        secret: String,
        operation: super::ClientOperation,
    },
    Board {
        id: String,
        secret: String,
    },
    Execution {
        id: String,
        secret: String,
        operation: Box<HostOperation>,
    },
    Link {
        code: String,
        name: String,
    },
    List {
        secret: String,
    },
    Control {
        id: String,
        secret: String,
        workspace: bool,
        selection: super::ViewerSelection,
    },
    Unlink {
        secret: String,
    },
}

/// Never derive Debug. A new link carries its secret.
#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum HostReply {
    Clients {
        settings: super::PhoneSettings,
    },
    ClientsDenied,
    Board {
        view: super::BoardView,
    },
    BoardDenied {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        missing: Option<bool>,
    },
    BoardStale,
    Execution {
        reply: ExecutionReply,
    },
    Linked {
        secret: String,
        name: String,
        #[serde(default)]
        control: bool,
        #[serde(
            default,
            rename = "manageClients",
            skip_serializing_if = "Option::is_none"
        )]
        #[ts(optional)]
        manage_clients: Option<bool>,
    },
    Unlinked,
    List {
        changes: HostListPatch,
    },
}

/// A thread as another host may see it. Name every field here, so a new thread
/// field stays on its own host until someone decides to share it. An unnamed
/// thread uses the first words of its first prompt.
#[serde_with::skip_serializing_none]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields)]
pub struct HostThread {
    pub workspace: String,
    pub provider: String,
    pub title: String,
    pub updated: u64,
    pub parent_id: Option<String>,
    pub organization: Option<ThreadOrganization>,
    pub side_chat: bool,
    pub pinned: bool,
    pub archived: bool,
    pub unread: bool,
    pub busy: bool,
    pub waiting: bool,
    pub failed: Option<bool>,
    pub quiet_completion: Option<bool>,
}

/// The ID groups a project with its worktrees. A scratch folder has none.
#[serde_with::skip_serializing_none]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(optional_fields)]
pub struct HostProject {
    pub snoozed: Option<bool>,
    pub id: Option<String>,
    pub name: String,
    pub root: String,
    pub primary: bool,
    pub title: Option<String>,
    pub icon: Option<String>,
    pub symbol: Option<String>,
    pub color: Option<super::IconColor>,
}

/// A missing section is unchanged. A null thread was removed.
#[serde_with::skip_serializing_none]
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(optional_fields)]
pub struct HostListPatch {
    pub name: Option<String>,
    pub projects: Option<Vec<HostProject>>,
    pub threads: Option<BTreeMap<String, Option<HostThread>>>,
}

/// For a lost connection, seen records the last reply until this host exits.
#[serde_with::skip_serializing_none]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[ts(optional_fields)]
pub struct LinkedHostPatch {
    pub control: Option<String>,
    pub origin: String,
    pub status: HostStatus,
    #[ts(optional)]
    pub seen: Option<u64>,
    #[serde(flatten)]
    pub list: HostListPatch,
}

/// The first update names every linked host. A null host was unlinked.
/// The name labels this host's own projects beside the others.
#[serde_with::skip_serializing_none]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[ts(optional_fields)]
pub struct HostsPatch {
    pub execution: Option<bool>,
    pub name: Option<String>,
    pub linked: BTreeMap<String, Option<LinkedHostPatch>>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json, to_value};

    #[test]
    fn missing_board_extends_the_existing_denial() {
        #[derive(Deserialize)]
        #[serde(tag = "type", rename_all = "camelCase")]
        enum OlderReply {
            BoardDenied,
        }

        let denied = json!({"type":"boardDenied"});
        assert!(matches!(
            from_value::<HostReply>(denied.clone()).unwrap(),
            HostReply::BoardDenied { missing: None }
        ));
        assert_eq!(
            to_value(HostReply::BoardDenied { missing: None }).unwrap(),
            denied
        );
        let missing = to_value(HostReply::BoardDenied {
            missing: Some(true),
        })
        .unwrap();
        assert_eq!(missing, json!({"type":"boardDenied","missing":true}));
        assert!(matches!(
            from_value::<OlderReply>(missing).unwrap(),
            OlderReply::BoardDenied
        ));
    }
}
