//! One-shot host commands do not select a chat or subscribe to history.
use crate::runtime::{
    Arc, HeaderMap, Hub, IntoResponse, Response, Result, State, StatusCode, Value, Viewer,
    ViewerRole, json, mpsc, projects,
};
use axum::{Json, body::Bytes, http::header};
use tuki_protocol::{PhoneAction, WorkspaceCommand as Cmd};

pub(in crate::runtime) async fn request(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let mut auth = headers.get_all(header::AUTHORIZATION).iter();
    let key = auth
        .next()
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .filter(|s| !s.is_empty());
    if headers.contains_key(header::ORIGIN)
        || auth.next().is_some()
        || key.is_none()
        || key != hub.app.token.as_deref()
    {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Ok(command) = serde_json::from_slice::<Cmd>(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    match &command {
        Cmd::Phones {
            action:
                PhoneAction::List
                | PhoneAction::Pair
                | PhoneAction::PairLocal
                | PhoneAction::PairWorkspace { .. }
                | PhoneAction::Revoke { .. },
        }
        | Cmd::Hosts { .. }
        | Cmd::Query {
            query: tuki_protocol::WorkspaceQuery::Locate { .. },
            target: None,
            ..
        }
        | Cmd::Projects
        | Cmd::AddRoot { .. }
        | Cmd::Agents
        | Cmd::SaveAgent { .. }
        | Cmd::Enable { .. }
        | Cmd::UninstallAgent { .. }
        | Cmd::CleanAgentFiles => (),
        _ => return StatusCode::FORBIDDEN.into_response(),
    }
    let (output, _) = mpsc::channel(1);
    let mut owner = Viewer::new(ViewerRole::Owner, output, String::new(), None);
    let result = match command {
        Cmd::Projects => Ok(json!(hub.project_list(None).await)),
        Cmd::AddRoot { root, provider } => hub.register_project(root, provider).await,
        Cmd::SaveAgent {
            ref id,
            revision: None,
            ref agent,
        } if agent["version"] == "local"
            && agent["name"] == *id
            && agent["installId"].is_null() =>
        {
            let data = hub.data.lock().await;
            let prior = &data.agents[id];
            if prior["version"] == "local"
                && prior["name"] == *id
                && prior["command"] == agent["command"]
                && prior["installId"].is_null()
                && !data.configured.contains(&id.as_str())
            {
                Ok(data.installed())
            } else {
                drop(data);
                hub.command(&mut owner, command)
                    .await
                    .map(|reply| json!(reply))
            }
        }
        other => hub
            .command(&mut owner, other)
            .await
            .map(|reply| json!(reply)),
    };
    let result = match result {
        Ok(value) => (StatusCode::OK, Json(value)),
        Err(err) => (StatusCode::CONFLICT, Json(json!({"error":err.to_string()}))),
    };
    ([(header::CACHE_CONTROL, "no-store")], result).into_response()
}

impl Hub {
    // Register once, even when two setup commands target the same folder.
    // The interactive Open Folder command deliberately starts a new conversation.
    async fn register_project(
        self: &Arc<Self>,
        root: String,
        provider: Option<String>,
    ) -> Result<Value> {
        let project = projects::external_path(&root).await?;
        let dir = crate::paths::get()
            .data
            .as_deref()
            .ok_or("Missing profile")?;
        let profile = tokio::task::spawn_blocking(move || dunce::canonicalize(dir)).await??;
        if project.starts_with(&profile) || profile.starts_with(&project) {
            return Err("Keep the project and Tuki profile in separate folders.".into());
        }
        let (mut data, root) = self.resolve_external_root(root, project).await?;
        if data.folder(&root).is_some() {
            data.check_project(&root)?;
            return Ok(Value::Null);
        }
        if data.removed.contains_key(&root) {
            data.reopen_project(&self.store, &root).await?;
        } else {
            data.open_folder(
                &self.store,
                crate::project::external_folder(root.clone()),
                provider,
                Default::default(),
            )
            .await?;
        }
        self.refresh_worktree_branches(&data, Some(&root));
        self.notify();
        Ok(Value::Null)
    }
}
