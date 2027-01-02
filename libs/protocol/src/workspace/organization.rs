use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadImpact {
    pub tasks: usize,
    pub unfinished: usize,
    pub remote_tasks: usize,
    pub subthreads: usize,
    pub checkout: Option<RetainedCheckout>,
    /// Linked threads that can open this thread's shared whiteboard. Omitted without one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub board_readers: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub settlement: Option<Settlement>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub review: Option<String>,
}

#[derive(Debug, Serialize, TS, Default)]
#[serde(rename_all = "camelCase")]
pub struct Settlement {
    pub revision: String,
    pub needs_review: bool,
    pub tasks: Vec<SettlementTask>,
    pub repositories: Vec<SettlementRepository>,
    pub pulls: Vec<SettlementPull>,
    pub unknown: bool,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable: Option<String>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SettlementTask {
    pub thread_id: String,
    pub title: String,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SettlementRepository {
    pub thread_id: String,
    pub dirty: Option<bool>,
    pub ahead: Option<u32>,
    pub target: Option<String>,
}

#[derive(Debug, Serialize, TS)]
pub struct SettlementPull {
    pub repo: String,
    pub id: String,
    pub title: String,
    pub open: Option<bool>,
    pub base: Option<String>,
}

#[derive(Debug, Serialize, TS)]
pub struct RetainedCheckout {
    pub dirty: Option<bool>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ThreadStatus {
    #[default]
    Idle,
    Starting,
    Ready,
    Working,
    Stopping,
    Rewinding,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ThreadOrganization {
    Active,
    Settled,
    Snoozed {
        #[serde(deserialize_with = "Deserialize::deserialize")]
        until: Option<u64>,
    },
}

/// Null means manual wake. A missing deadline is a malformed command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ProjectSnoozeChange {
    Wake,
    Snooze {
        #[serde(deserialize_with = "Deserialize::deserialize")]
        until: Option<u64>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ProjectSnooze {
    Snoozed {
        #[serde(deserialize_with = "Deserialize::deserialize")]
        until: Option<u64>,
    },
    Woke {
        at: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThreadLabel {
    pub id: String,
    pub revision: String,
    pub name: String,
    pub color: String,
    pub description: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum LabelChange {
    Create {
        name: String,
        color: String,
        description: String,
        thread_ids: Vec<String>,
    },
    Edit {
        id: String,
        revision: String,
        name: String,
        color: String,
        description: String,
    },
    Merge {
        id: String,
        revision: String,
        into: String,
        into_revision: String,
    },
    Delete {
        id: String,
        revision: String,
    },
    Assign {
        thread_ids: Vec<String>,
        add: Vec<String>,
        remove: Vec<String>,
    },
}
