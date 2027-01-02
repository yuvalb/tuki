use super::*;

pub(super) async fn account(
    cx: &Connection,
    init: v::InitializeResponse,
    method: Option<String>,
    logout: bool,
) -> Result<Msg, Error> {
    let can_logout = !init.auth_methods.is_empty();
    let mut methods = vec![];
    let mut terminals = vec![];
    for m in init.auth_methods {
        match m {
            v::AuthMethod::Agent(a) => methods.push(tuki_protocol::ConfigChoice {
                resolved_model: None,
                group: None,
                id: a.method_id.to_string(),
                name: a.name,
            }),
            v::AuthMethod::Terminal(t) => terminals.push(tuki_protocol::TerminalLogin {
                name: t.name,
                args: t.args,
                env: t.env.into_iter().map(|e| (e.name, e.value)).collect(),
            }),
            _ => {}
        }
    }
    if logout && !can_logout {
        return Err(Error::invalid_params());
    }
    if logout {
        cx.request(v::LogoutAuthRequest::new()).await?;
    } else if let Some(id) = method {
        if !methods.iter().any(|m| m.id == id) {
            return Err(Error::invalid_params());
        }
        cx.request(v::LoginAuthRequest::new(id)).await?;
    }
    let mut owner = None;
    let state = if init.capabilities.auth.is_some_and(|a| a.status.is_some()) {
        let s = cx.request(v::AuthStatusRequest::new()).await?;
        let state = convert(s.state)?;
        let accounts: Vec<_> = convert(s.accounts)?;
        owner = crate::agent::management::limit_owner(&state, &accounts);
        crate::agent::management::account_label(state, accounts)
    } else {
        "status_unavailable".into()
    };
    let (quota, meters) = if !logout && init.capabilities.quota.is_some() {
        match cx.request(v::QuotaStatusRequest::new()).await {
            Ok(q) => crate::agent::management::quota_report(convert(q.pools)?),
            Err(_) => (vec!["Quota unavailable".into()], vec![]),
        }
    } else {
        Default::default()
    };
    Ok(Msg::Account {
        limit_owner: if logout {
            Some("signed-out".into())
        } else {
            owner
        },
        meters: Some(meters),
        state,
        methods,
        terminals,
        quota,
        can_logout,
    })
}
