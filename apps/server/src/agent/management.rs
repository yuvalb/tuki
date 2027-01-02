//! Account and provider-side session operations do not run model prompts.
use super::{Command, Connection, OpenSession};
use crate::updates::{config_options, wire_name};
use agent_client_protocol::{Error, v1::schema as acp};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};
use tuki_protocol::{ServerMessage, SessionChangeFailure};

impl Command {
    pub(crate) fn session_change(&self) -> Option<SessionChangeFailure> {
        match self {
            Self::Delete(id) | Self::Archive(id, _) => Some(SessionChangeFailure {
                session_id: id.clone(),
                uncertain: false,
            }),
            _ => None,
        }
    }
}

// A failed request must release only its own pending change. An unrelated
// notice from the agent, even for the same thread, is not a completion.
pub(super) async fn outcome(
    mut failed_session_change: Option<SessionChangeFailure>,
    operation: impl Future<Output = Result<ServerMessage, Error>>,
) -> ServerMessage {
    let message = match tokio::time::timeout(std::time::Duration::from_secs(20), operation).await {
        Ok(Ok(ServerMessage::Notice { message, .. })) => message,
        Ok(Ok(event)) => return event,
        Ok(Err(error)) => {
            if let Some(change) = &mut failed_session_change {
                // Both SDK versions use ParseError for an undecodable success.
                // The write may have committed before the malformed reply.
                change.uncertain = error.code == agent_client_protocol::ErrorCode::PARSE_ERROR
                    || agent_client_protocol::is_connection_terminated(&error)
                    || agent_client_protocol::is_incoming_transport_closed(&error);
            }
            error.message
        }
        Err(_) => {
            if let Some(change) = &mut failed_session_change {
                change.uncertain = true;
            }
            "Session operation timed out.".into()
        }
    };
    ServerMessage::Notice {
        message,
        failed_session_change,
    }
}

pub(super) fn revoke_uncertain<T>(listed: &mut HashMap<String, T>, result: &ServerMessage) {
    if let ServerMessage::Notice {
        failed_session_change:
            Some(SessionChangeFailure {
                session_id,
                uncertain: true,
            }),
        ..
    } = result
    {
        listed.remove(session_id);
    }
}

// Only the runtime uses this marker. A changed plan description or missing
// status must not discard the last verified account's measurements.
pub(super) fn limit_owner(state: &acp::AuthState, accounts: &[acp::AuthAccount]) -> Option<String> {
    use base64::prelude::{BASE64_STANDARD, Engine as _};
    use sha2::{Digest, Sha256};
    match state {
        acp::AuthState::Unauthenticated => Some("signed-out".into()),
        acp::AuthState::Authenticated => {
            let mut ids: Vec<_> = accounts
                .iter()
                .filter(|a| a.active != Some(false))
                .map(|a| a.email.as_ref().unwrap_or(&a.label))
                .collect();
            ids.sort();
            (!ids.is_empty())
                .then(|| BASE64_STANDARD.encode(Sha256::digest(serde_json::to_vec(&ids).unwrap())))
        }
        _ => None,
    }
}

pub(super) fn account_label(state: acp::AuthState, accounts: Vec<acp::AuthAccount>) -> String {
    let mut lines = vec![wire_name(state)];
    for account in accounts {
        let mut line = account.label;
        if account.active == Some(true) {
            line.push_str(" (active)");
        }
        for detail in [account.description, account.email].into_iter().flatten() {
            line.push_str(" - ");
            line.push_str(&detail);
        }
        lines.push(line);
    }
    lines.join(" / ")
}
pub(super) async fn account(
    cx: &Connection,
    capabilities: &acp::AgentCapabilities,
    auth_methods: &[acp::AuthMethod],
    method: Option<String>,
    logout: bool,
) -> Result<ServerMessage, Error> {
    let methods = auth_methods
        .iter()
        .filter(|m| matches!(m, acp::AuthMethod::Agent(_)))
        .map(|m| tuki_protocol::ConfigChoice {
            resolved_model: None,
            group: None,
            id: m.id().to_string(),
            name: m.name().to_owned(),
        })
        .collect::<Vec<_>>();
    let can_logout = capabilities.auth.logout.is_some();
    let terminals = auth_methods
        .iter()
        .filter_map(|method| {
            if let acp::AuthMethod::Terminal(login) = method {
                Some(tuki_protocol::TerminalLogin {
                    name: login.name.clone(),
                    args: login.args.clone(),
                    env: login.env.clone(),
                })
            } else {
                None
            }
        })
        .collect();
    if logout && can_logout {
        cx.request(acp::LogoutRequest::new()).await?;
    } else if let Some(method) = method {
        if !methods.iter().any(|m| m.id == method) {
            return Err(Error::invalid_params());
        }
        cx.request(acp::AuthenticateRequest::new(method)).await?;
    }
    let mut owner = None;
    let state = if capabilities.auth.status.is_some() {
        let status = cx.request(acp::AuthStatusRequest::new()).await?;
        owner = limit_owner(&status.state, &status.accounts);
        account_label(status.state, status.accounts)
    } else {
        "status_unavailable".into()
    };
    let (quota, meters) = if capabilities.quota.is_some() && !logout {
        match cx.request(acp::QuotaStatusRequest::new()).await {
            Ok(response) => quota_report(response.pools),
            Err(_) => (vec!["Quota unavailable".into()], vec![]),
        }
    } else {
        Default::default()
    };
    Ok(ServerMessage::Account {
        limit_owner: if logout {
            Some("signed-out".into())
        } else {
            owner
        },
        meters: Some(meters),
        terminals,
        quota,
        state,
        methods,
        can_logout,
    })
}

// Agents can echo the submitted Authorization header in their error messages.
pub(super) fn provider_change_failed(error: Error) -> Error {
    Error::new(error.code, "The agent rejected the provider change.")
}

pub(super) fn provider_list_failed(error: Error) -> Error {
    Error::new(error.code, "Could not refresh the provider list.")
}

pub(super) fn session_change_failed(mut error: Error) -> Error {
    error.message = "Could not confirm the session change. Refresh the session list.".into();
    error.data = None;
    error
}

pub(super) fn session_list_failed(error: Error) -> Error {
    Error::new(error.code, "Could not refresh the session list.")
}

pub(super) fn session_details_failed(error: Error) -> Error {
    Error::new(error.code, "Could not load session details.")
}

pub(super) fn session_title_failed(error: Error) -> Error {
    Error::new(error.code, "Could not confirm the session title change.")
}

pub(super) fn provider_request(data: &str) -> Result<acp::SetProviderRequest, Error> {
    let request: acp::SetProviderRequest =
        serde_json::from_str(data).map_err(|_| Error::invalid_params())?;
    let url = reqwest::Url::parse(&request.base_url).map_err(|_| Error::invalid_params())?;
    if !url.username().is_empty()
        || url.password().is_some()
        || !(url.scheme() == "https"
            || (url.scheme() == "http" && url.host_str() == Some("127.0.0.1")))
    {
        return Err(Error::invalid_params());
    }
    Ok(request)
}
pub(super) async fn manage(
    cx: &Connection,
    capabilities: &acp::AgentCapabilities,
    cwd: &Path,
    session: &OpenSession,
    listed: &mut HashMap<String, Vec<PathBuf>>,
    command: Command,
) -> Result<ServerMessage, Error> {
    let caps = &capabilities.session_capabilities;
    let can_inspect = caps.status.is_some() || caps.options.is_some();
    Ok(match command {
        Command::Providers(action, data, request_id) if capabilities.providers.is_some() => {
            let data = data.as_deref().unwrap_or_default();
            match action.as_str() {
                "set" => {
                    let request = provider_request(data)?;
                    cx.request(request).await.map_err(provider_change_failed)?;
                }
                "disable" => {
                    // Refresh before disabling. Another viewer can change the route
                    // after the confirmation dialog opens.
                    let list = cx
                        .request(acp::ListProvidersRequest::new())
                        .await
                        .map_err(provider_list_failed)?;
                    if !list.providers.iter().any(|p| {
                        p.provider_id.0.as_ref() == data && !p.required && p.current.is_some()
                    }) {
                        return Ok(crate::session::notice("This provider cannot be disabled."));
                    }
                    cx.request(acp::DisableProviderRequest::new(data.to_owned()))
                        .await
                        .map_err(provider_change_failed)?;
                }
                "list" => {}
                _ => return Err(Error::invalid_params()),
            }
            let list = cx
                .request(acp::ListProvidersRequest::new())
                .await
                .map_err(provider_list_failed)?;
            ServerMessage::ProviderList {
                request_id,
                providers: serde_json::to_string_pretty(&list.providers)
                    .map_err(|_| Error::invalid_params())?,
            }
        }
        Command::List { cursor, request_id } if session.can_list => {
            let can_archive = caps.archive.is_some();
            let mut request = acp::ListSessionsRequest::new()
                .cwd(cwd.to_path_buf())
                .cursor(cursor);
            if can_archive {
                request = request.archived(acp::SessionArchiveFilter::Include);
            }
            listed.clear();
            let page = cx.request(request).await.map_err(session_list_failed)?;
            let can_delete = caps.delete.is_some();
            ServerMessage::Sessions {
                request_id,
                can_load: capabilities.load_session,
                can_resume: caps.resume.is_some(),
                can_delete,
                can_archive,
                can_inspect,
                sessions: page
                    .sessions
                    .into_iter()
                    .filter(|s| s.cwd == cwd)
                    .inspect(|s| {
                        listed.insert(s.session_id.to_string(), s.additional_directories.clone());
                    })
                    .map(|s| tuki_protocol::SessionSummary {
                        session_id: s.session_id.to_string(),
                        title: s.title,
                        archived: s.archived.unwrap_or(false),
                        updated_at: s.updated_at,
                        directories: s
                            .additional_directories
                            .iter()
                            .map(|p| p.display().to_string())
                            .collect(),
                    })
                    .collect(),
                cursor: page.next_cursor,
            }
        }
        Command::Inspect(id) if can_inspect && listed.contains_key(&id) => {
            let mut details = vec![];
            if caps.status.is_some() {
                let result = cx
                    .request(acp::SessionStatusRequest::new(id.clone()))
                    .await
                    .map_err(session_details_failed)?;
                details.push(wire_name(result.status));
            }
            if caps.options.is_some() {
                let mut request = acp::SessionOptionsRequest::new(cwd.to_path_buf())
                    .session_id(acp::SessionId::new(id.clone()));
                if caps.additional_directories.is_some() {
                    let roots = &listed[&id];
                    if roots.iter().any(|path| !path.is_absolute()) {
                        return Err(Error::invalid_params());
                    }
                    request = request.additional_directories(roots.clone());
                }
                let result = cx.request(request).await.map_err(session_details_failed)?;
                for o in config_options(result.config_options.unwrap_or_default()) {
                    details.push(format!("{} = {}", o.name, o.value));
                }
                if let Some(modes) = result.modes {
                    details.push(format!("Mode = {}", modes.current_mode_id));
                }
            }
            ServerMessage::SessionDetails {
                foreground: None,
                background: vec![],
                session_id: id,
                details,
            }
        }
        Command::Archive(id, archived)
            if caps.archive.is_some()
                && listed.contains_key(&id)
                && id != session.id.to_string() =>
        {
            if archived {
                cx.request(acp::ArchiveSessionRequest::new(id.clone()))
                    .await
                    .map_err(session_change_failed)?;
            } else {
                cx.request(acp::UnarchiveSessionRequest::new(id.clone()))
                    .await
                    .map_err(session_change_failed)?;
            }
            ServerMessage::Archived {
                session_id: id,
                archived,
            }
        }
        Command::Delete(id)
            if caps.delete.is_some()
                && id != session.id.to_string()
                && listed.contains_key(&id) =>
        {
            cx.request(acp::DeleteSessionRequest::new(id.clone()))
                .await
                .map_err(session_change_failed)?;
            listed.remove(&id);
            ServerMessage::Deleted { session_id: id }
        }
        Command::Title(title) if session.can_title => {
            let saved = cx
                .request(acp::SetSessionTitleRequest::new(session.id.clone(), title))
                .await
                .map_err(session_title_failed)?;
            ServerMessage::SessionTitle { title: saved.title }
        }
        Command::Providers(..)
        | Command::Inspect(_)
        | Command::Archive(_, _)
        | Command::Delete(_)
        | Command::List { .. }
        | Command::Title(_) => {
            crate::session::notice("This agent does not support that session operation.")
        }

        _ => return Err(Error::invalid_params()),
    })
}
pub(super) fn quota_report(
    pools: Vec<acp::QuotaPool>,
) -> (Vec<String>, Vec<tuki_protocol::LimitMeter>) {
    use tuki_protocol::LimitStatus;
    let mut meters = vec![];
    for pool in &pools {
        if meters.len() >= 32 {
            break;
        }
        let pool_id = pool.pool_id.to_string();
        if pool_id.len() > 128 {
            continue;
        }
        let pool_name = pool.label.as_ref().unwrap_or(&pool_id);
        let status = match pool.state.as_ref() {
            None | Some(acp::QuotaPoolState::Available) => None,
            Some(acp::QuotaPoolState::Exhausted) => Some(LimitStatus::Exhausted),
            _ => Some(LimitStatus::Unavailable),
        };
        if pool.meters.is_empty() || status == Some(LimitStatus::Unavailable) {
            meters.push(tuki_protocol::LimitMeter {
                pool: pool_id.clone(),
                id: String::new(),
                label: pool_name.chars().take(100).collect(),
                status,
                percent: None,
                remaining: None,
                unit: None,
                resets_at: None,
            });
            continue;
        }
        for meter in &pool.meters {
            if meters.len() == 32 {
                break;
            }
            let percent = meter
                .used_percent
                .or_else(|| {
                    let limit = meter.limit.filter(|n| *n > 0.)?;
                    let used = meter
                        .used
                        .or_else(|| meter.remaining.map(|left| limit - left))?;
                    Some(used / limit * 100.)
                })
                .filter(|n| n.is_finite() && *n >= 0.);
            let id = meter.meter_id.to_string();
            if id.len() > 128 {
                continue;
            }
            let label = meter
                .label
                .as_ref()
                .or(meter.window.as_ref())
                .unwrap_or(&id);
            let status = status.clone().or(match meter.status.as_ref() {
                Some(acp::QuotaMeterStatus::Exceeded) => Some(LimitStatus::Exhausted),
                Some(acp::QuotaMeterStatus::Warning) => Some(LimitStatus::Warning),
                _ => None,
            });
            meters.push(tuki_protocol::LimitMeter {
                pool: pool_id.clone(),
                id: id.clone(),
                label: if pool_name == label {
                    label.chars().take(100).collect()
                } else {
                    format!("{pool_name} · {label}").chars().take(100).collect()
                },
                status,
                percent,
                remaining: meter.remaining,
                unit: meter.unit.clone().filter(|u| u.len() <= 32),
                resets_at: meter.resets_at.clone().filter(|t| t.len() <= 48),
            });
        }
    }
    (quota_lines(pools), meters)
}

fn quota_lines(pools: Vec<acp::QuotaPool>) -> Vec<String> {
    let mut lines = Vec::new();
    for pool in pools {
        let mut name = pool.label.unwrap_or_else(|| pool.pool_id.to_string());
        for field in [pool.state.map(wire_name), pool.description, pool.url]
            .into_iter()
            .flatten()
        {
            name.push_str(" / ");
            name.push_str(&field);
        }
        if pool.meters.is_empty() {
            lines.push(name.clone());
        }
        for meter in pool.meters {
            let mut parts = vec![
                name.clone(),
                meter.label.unwrap_or_else(|| meter.meter_id.to_string()),
            ];
            if let Some(value) = meter.used_percent {
                parts.push(format!("{value}% used"));
            }
            if let Some(value) = meter.used {
                parts.push(format!("{value} used"));
            }
            if let Some(value) = meter.limit {
                parts.push(format!("limit {value}"));
            }
            if let Some(value) = meter.remaining {
                parts.push(format!("{value} remaining"));
            }
            parts.extend(meter.unit);
            parts.extend(meter.window);
            parts.extend(meter.status.map(wire_name));
            if let Some(reset) = meter.resets_at {
                parts.push(format!("resets {reset}"));
            }
            lines.push(parts.join(" / "));
        }
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_session_change_timeout_is_not_a_rejection() {
        let change = Command::Delete("saved".into()).session_change();
        let response = outcome(change, std::future::pending()).await;
        let ServerMessage::Notice {
            failed_session_change,
            ..
        } = response
        else {
            panic!("expected a recoverable timeout")
        };
        assert_eq!(
            failed_session_change,
            Some(SessionChangeFailure {
                session_id: "saved".into(),
                uncertain: true,
            })
        );
    }

    #[test]
    fn limits_keep_zero_unknown_and_unavailable_distinct() {
        let pools=serde_json::from_value(serde_json::json!([
            {"poolId":"one","meters":[
                {"meterId":"zero","usedPercent":0,"resetsAt":"2026-01-01T12:00:00Z"},
                {"meterId":"balance","remaining":12,"limit":16},
                {"meterId":"unknown","used":0,"limit":0},
                {"meterId":"over","used":12,"limit":10,"status":"exceeded"}
            ]},
            {"poolId":"offline","state":"unavailable","meters":[{"meterId":"ignored","usedPercent":0}]},
            {"poolId":"unsupported","state":"_future","meters":[]},
            {"poolId":"done","state":"exhausted","meters":[]}
        ])).unwrap();
        let (_, meters) = quota_report(pools);
        assert_eq!(
            meters.iter().map(|m| m.percent).collect::<Vec<_>>(),
            [Some(0.), Some(25.), None, Some(120.), None, None, None]
        );
        assert_eq!(meters[0].resets_at.as_deref(), Some("2026-01-01T12:00:00Z"));
        use tuki_protocol::LimitStatus;
        for i in [4, 5] {
            assert_eq!(meters[i].status, Some(LimitStatus::Unavailable));
        }
        for i in [3, 6] {
            assert_eq!(meters[i].status, Some(LimitStatus::Exhausted));
        }
        let owner = |description| {
            limit_owner(
                &acp::AuthState::Authenticated,
                &[serde_json::from_value(
                    serde_json::json!({"label":"Work","description":description}),
                )
                .unwrap()],
            )
        };
        assert_eq!(owner("First"), owner("Changed"));
        assert_eq!(limit_owner(&acp::AuthState::Unknown, &[]), None);
    }

    #[test]
    fn auth_and_quota_retain_identity_and_limits() {
        let accounts = serde_json::from_value(
            serde_json::json!([{"label":"Work","active":true},{"label":"Personal","active":false}]),
        )
        .unwrap();
        assert_eq!(
            account_label(acp::AuthState::Authenticated, accounts),
            "authenticated / Work (active) / Personal"
        );
        let pools=serde_json::from_value(serde_json::json!([{"poolId":"billing","state":"available","meters":[{"meterId":"chat","status":"warning","window":"daily","usedPercent":89}]}])).unwrap();
        let line = &quota_lines(pools)[0];
        for part in ["billing", "available", "chat", "warning", "daily", "89%"] {
            assert!(line.contains(part), "{line} lacks {part}")
        }
    }
}
