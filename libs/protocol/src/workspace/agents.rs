use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Registry identity shared by setup, installation and backup validation.
pub fn valid_agent_id(id: &str) -> bool {
    matches!(id, "claude" | "codex")
        || id.strip_prefix("registry-").is_some_and(|name| {
            (1..=80).contains(&name.len())
                && !name.starts_with('-')
                && name
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

/// One installed agent can hold several sign-ins. Every account after the first
/// has the agent's ID, `~` and a key of its own.
pub fn agent_of(provider: &str) -> &str {
    provider
        .split_once('~')
        .map_or(provider, |(agent, _)| agent)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum LimitStatus {
    Unavailable,
    Exhausted,
    Warning,
}

/// One numeric account allowance. Never include agent metadata, URLs or login details.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LimitMeter {
    pub pool: String,
    pub id: String,
    pub label: String,
    pub status: Option<LimitStatus>,
    pub percent: Option<f64>,
    pub remaining: Option<f64>,
    pub unit: Option<String>,
    pub resets_at: Option<String>,
}

#[derive(Serialize, Deserialize, TS)]
pub struct LimitSnapshot {
    pub provider: String,
    #[ts(type = "number")]
    pub time: u64,
    pub meters: Vec<LimitMeter>,
}

/// Sent on request, never to a paired phone. The sign-in label can name a person.
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AgentAccountStatus {
    pub id: String,
    /// Null for the account that uses the agent's own settings folder.
    pub folder: Option<String>,
    /// Tuki created the folder and may delete it.
    pub managed: bool,
    /// What the agent last reported. Null before Tuki has asked.
    pub state: Option<String>,
    pub quota: Vec<String>,
    /// Another account of this agent that reports the same sign-in.
    pub same_as: Option<String>,
}

#[derive(Debug, Serialize, TS)]
pub struct WorkspaceTools {
    pub revision: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
pub struct IdleAgent {
    pub id: String,
    pub title: String,
    pub granted: bool,
}

#[derive(Debug, Serialize, TS)]
pub struct IdleAgentReview {
    pub revision: String,
    pub threads: Vec<IdleAgent>,
}

/// Public metadata only. A credential never appears in a workspace snapshot.
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SecretRequest {
    pub request_id: String,
    pub label: String,
    pub reason: String,
    pub expires_at: u64,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AgentMessageRequest {
    pub request_id: String,
    pub target_id: String,
    pub title: String,
    pub provider: String,
    pub message: String,
    pub attachments: Vec<String>,
    pub output_schema: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SetupTarget {
    pub provider: String,
    pub workspace: String,
    #[ts(optional)]
    pub revision: Option<String>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionPreview {
    pub options: Vec<crate::ConfigOption>,
    pub commands: Vec<crate::SlashCommand>,
    pub legacy_mode: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields)]
pub struct SessionSetup {
    pub instructions: String,
    pub replace: bool,
    pub directories: Vec<String>,
    pub servers: Option<String>,
    pub initial: Option<String>,
}
