use crate::runtime::{
    Arc, Duration, HashMap, Hub, PathBuf, Result, Value, Viewer, ViewerRole, json, mpsc, phones,
    string, uuid,
};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::io::{Read, Write};
use std::path::Path;
use tokio::{sync::watch, time::Instant};
use tuki_protocol::{TerminalCommand, TerminalEvent};

#[derive(serde::Serialize)]
pub(in crate::runtime) struct Frame {
    pub terminal: String,
    #[serde(skip)]
    pub generation: String,
    pub event: TerminalEvent,
}

pub(in crate::runtime) struct Terminal {
    pid: Option<u32>,
    pub(in crate::runtime) verification_interrupted: Option<Arc<std::sync::atomic::AtomicBool>>,
    pub(in crate::runtime) thread: Option<String>,
    master: Arc<std::sync::Mutex<Option<Box<dyn MasterPty + Send>>>>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    pub generation: String,
    shell: Option<Shell>,
}

// Only ordinary shells have a replaceable output destination. Account logins
// and project actions always end with the original connection.
struct Shell {
    key: String,
    root: String,
    output: watch::Sender<mpsc::Sender<Frame>>,
}

#[derive(PartialEq)]
enum Authority {
    Owner,
    Local,
    Device(String),
}

impl ViewerRole {
    fn shell_authority(&self) -> Authority {
        match self {
            Self::Owner => Authority::Owner,
            Self::Local => Authority::Local,
            Self::Phone(grant) => Authority::Device(grant.access().id),
        }
    }
}

pub(in crate::runtime) struct DetachedShell {
    id: String,
    terminal: Terminal,
    authority: Authority,
    deadline: Instant,
}

pub(in crate::runtime) type DetachedShells = std::sync::Mutex<HashMap<String, DetachedShell>>;

const GRACE: Duration = Duration::from_secs(30);
const EXPIRED: &str = "Shell expired. Choose Restart shell to start again.";

impl Viewer {
    pub(in crate::runtime) fn detach_shells(&mut self, hub: &Arc<Hub>) {
        if *hub.app.shutdown.borrow() || self.check_connected().is_err() {
            self.terminals.clear();
            return;
        }
        let deadline = Instant::now() + GRACE;
        for (id, terminal) in self.terminals.drain() {
            let Some(shell) = &terminal.shell else {
                continue;
            };
            let key = shell.key.clone();
            {
                let mut shells = hub.detached_shells.lock().unwrap();
                if shells.len() >= 128 {
                    continue;
                }
                shells.insert(
                    key.clone(),
                    DetachedShell {
                        id,
                        terminal,
                        deadline,
                        authority: self.role.shell_authority(),
                    },
                );
            }
            let mut grant = self.role.phone().cloned();
            let hub = Arc::downgrade(hub);
            tokio::spawn(async move {
                tokio::select! {
                    _ = tokio::time::sleep_until(deadline) => (),
                    _ = phones::revoked(&mut grant) => (),
                }
                if let Some(hub) = hub.upgrade() {
                    // An earlier disconnect must not reap a later one.
                    let expired = {
                        let mut shells = hub.detached_shells.lock().unwrap();
                        if shells.get(&key).is_some_and(|s| s.deadline == deadline) {
                            shells.remove(&key)
                        } else {
                            None
                        }
                    };
                    drop(expired);
                }
            });
        }
    }
}

// Keep the existing bounded PTY pipe while offline. An undelivered frame
// waits for the new destination or for the shell to be dropped.
async fn deliver(
    output: &mpsc::Sender<Frame>,
    route: &mut Option<watch::Receiver<mpsc::Sender<Frame>>>,
    mut frame: Frame,
) -> bool {
    let Some(route) = route else {
        return output.send(frame).await.is_ok();
    };
    loop {
        let destination = route.borrow_and_update().clone();
        match destination.send(frame).await {
            Ok(()) => return true,
            Err(error) => frame = error.0,
        }
        if route.changed().await.is_err() {
            return false;
        }
    }
}
impl Drop for Terminal {
    fn drop(&mut self) {
        if self.master.lock().unwrap().is_some() {
            self.interrupt_verification();
            let _ = self.killer.kill();
        }
    }
}
fn size(cols: u16, rows: u16) -> Result<PtySize> {
    if !(2..=1000).contains(&cols) || !(1..=500).contains(&rows) {
        return Err("Invalid terminal dimensions".into());
    }
    Ok(PtySize {
        cols,
        rows,
        pixel_width: 0,
        pixel_height: 0,
    })
}
pub(in crate::runtime) struct Login {
    pub provider: String,
    pub revision: (Value, Option<u64>),
    pub command: Vec<String>,
    pub env: HashMap<String, String>,
    pub root: String,
    pub account: String,
}
impl Login {
    async fn check_profile(&mut self, hub: &Hub) -> Result<()> {
        if tuki_protocol::agent_of(&self.provider) == self.provider {
            crate::runtime::accounts::apply_profile(
                Some(&hub.store),
                &self.provider,
                &mut self.env,
            )
            .await
            .map_err(crate::unavailable)?;
        } else {
            crate::adapter_launch(&hub.app, &self.provider, self.root.clone().into())
                .await
                .map_err(crate::unavailable)?
                .ok_or("Sign-in expired")?;
        }
        Ok(())
    }
}

pub(in crate::runtime) struct Run {
    pub terminal: Terminal,
    preview: Option<Preview>,
    pub output: mpsc::Receiver<String>,
    pub exit: tokio::sync::oneshot::Receiver<i64>,
}

impl Terminal {
    fn interrupt_verification(&self) {
        if let Some(flag) = &self.verification_interrupted {
            flag.store(true, std::sync::atomic::Ordering::Release);
        }
    }

    pub(in crate::runtime) fn live_pid(&self) -> Option<u32> {
        self.master.lock().ok()?.as_ref()?;
        self.pid
    }
}

fn start(
    root: Arc<Path>,
    mut program: CommandBuilder,
    env: HashMap<String, String>,
    size: PtySize,
    ticket: Option<crate::runtime::jobs::Ticket>,
) -> Result<Run> {
    // Windows PowerShell cannot resolve relative file operations from a
    // verbatim drive path. Keep the canonical target while using shell syntax.
    let cwd = dunce::simplified(&root);
    #[cfg(windows)]
    let plain = cwd.to_str().and_then(crate::project::plain_unc);
    #[cfg(windows)]
    let cwd = plain.as_deref().map(Path::new).unwrap_or(cwd);
    program.cwd(cwd);
    program.env_clear();
    for (k, v) in std::env::vars_os() {
        let key = k.to_string_lossy().to_ascii_uppercase();
        if !key.starts_with("TUKI_") && !key.starts_with("ELECTRON_") {
            program.env(k, v)
        }
    }
    program.env("TERM", "xterm-256color");
    for (k, v) in env {
        program.env(k, v)
    }
    let pair = native_pty_system().openpty(size)?;
    let mut reader = pair.master.try_clone_reader()?;
    let writer = pair.master.take_writer()?;
    // portable-pty silently substitutes the home folder when cwd disappears.
    // Hold a Windows directory handle without delete sharing through CreateProcess.
    if !cwd.is_absolute() || !cwd.is_dir() {
        return Err(crate::project::UNAVAILABLE.into());
    }
    #[cfg(windows)]
    let _directory = {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new()
            .access_mode(0)
            .share_mode(3) // FILE_SHARE_READ | FILE_SHARE_WRITE
            .custom_flags(0x02000000) // FILE_FLAG_BACKUP_SEMANTICS
            .open(cwd)
            .map_err(|_| crate::project::UNAVAILABLE)?
    };
    // On Unix a directory can be renamed even while open. Check in the child
    // before the shell or login program can execute in the fallback directory.
    #[cfg(unix)]
    program.get_argv_mut().splice(
        ..0,
        [
            "/bin/sh".into(),
            "-c".into(),
            "cd \"$1\" || exit 1; shift; exec \"$@\"".into(),
            "tuki".into(),
            cwd.as_os_str().to_owned(),
        ],
    );
    let mut child = pair.slave.spawn_command(program)?;
    if let Some(slot) = &ticket {
        slot.started();
    }
    drop(pair.slave);
    let pid = child.process_id();
    let killer = child.clone_killer();
    let master = Arc::new(std::sync::Mutex::new(Some(pair.master)));
    let (done, exit) = tokio::sync::oneshot::channel();
    let owner = master.clone();
    // ConPTY keeps the output pipe open until its master closes. Wait for
    // the process independently, then drain all remaining output before exit.
    std::thread::spawn(move || {
        let code = child
            .wait()
            .map_or(-1, |status| i64::from(status.exit_code()));
        let handle = owner.lock().unwrap().take();
        drop(handle);
        drop(root);
        drop(ticket);
        let _ = done.send(code);
    });
    let (tx, output) = mpsc::channel(32);
    std::thread::spawn(move || {
        let mut buf = [0; 8192];
        let mut partial = vec![];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            partial.extend_from_slice(&buf[..n]);
            let len = match std::str::from_utf8(&partial) {
                Err(e) if e.error_len().is_none() => e.valid_up_to(),
                _ => partial.len(),
            };
            let text = String::from_utf8_lossy(&partial[..len]);
            if tx.blocking_send(text.into_owned()).is_err() {
                return;
            }
            partial.drain(..len);
        }
    });
    Ok(Run {
        preview: None,
        terminal: Terminal {
            pid,
            verification_interrupted: None,
            thread: None,
            master,
            writer,
            killer,
            generation: uuid(),
            shell: None,
        },
        output,
        exit,
    })
}

fn powershell() -> CommandBuilder {
    CommandBuilder::new(
        PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()))
            .join("System32/WindowsPowerShell/v1.0/powershell.exe"),
    )
}

pub(in crate::runtime) fn action(
    root: Arc<Path>,
    command: &str,
    preview: Option<&str>,
    ticket: Option<crate::runtime::jobs::Ticket>,
) -> Result<Run> {
    let program = if cfg!(windows) {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let script = format!(
            "$ErrorActionPreference = 'Stop'\n{command}\nif ($null -ne $LASTEXITCODE) {{ exit $LASTEXITCODE }}"
        );
        let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let mut shell = powershell();
        shell.args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            &STANDARD.encode(bytes),
        ]);
        shell
    } else {
        let mut shell = CommandBuilder::new("/bin/sh");
        shell.args(["-c", command]);
        shell
    };
    // Check at dispatch, after queue admission and renewed approval, without
    // making a request to an existing service or changing the reviewed command.
    let preview = preview.map(Preview::check);
    let mut run = start(root, program, HashMap::new(), PtySize::default(), ticket)?;
    run.preview = preview;
    // ConPTY asks for the initial cursor position. A workflow has no xterm
    // attached to answer that query, so start each action at the top left.
    if cfg!(windows) {
        run.terminal.writer.write_all(b"\x1b[1;1R")?;
    }
    Ok(run)
}

enum Preview {
    Blocked(String),
    Waiting {
        url: String,
        addresses: Vec<std::net::SocketAddr>,
    },
}

impl Preview {
    fn check(raw: &str) -> Self {
        use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
        use tokio::net::TcpSocket;

        let unavailable = || {
            Self::Blocked(
                "Could not check the preview port. Check the address in Project actions.".into(),
            )
        };
        let Ok(url) = reqwest::Url::parse(raw) else {
            return unavailable();
        };
        let Some(port) = url.port() else {
            return unavailable();
        };
        let v4 = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
        let v6 = SocketAddr::from((Ipv6Addr::LOCALHOST, port));
        let addresses = match url.host_str() {
            Some("localhost") => vec![v4, v6],
            Some("127.0.0.1") => vec![v4],
            Some("[::1]") => vec![v6],
            _ => return unavailable(),
        };
        let probes = addresses.iter().copied();
        // Windows and macOS permit a loopback bind alongside a wildcard
        // listener. Probe both, but only ever connect to loopback.
        #[cfg(any(windows, target_os = "macos"))]
        let probes = probes.flat_map(|addr| {
            let wildcard = if addr.is_ipv4() {
                SocketAddr::from((Ipv4Addr::UNSPECIFIED, port))
            } else {
                SocketAddr::from((Ipv6Addr::UNSPECIFIED, port))
            };
            [addr, wildcard]
        });
        let probes = probes.map(|addr| {
            let socket = if addr.is_ipv4() {
                TcpSocket::new_v4()
            } else {
                TcpSocket::new_v6()
            };
            (addr, socket)
        });
        // Winsock also permits a single-family bind beside a dual-stack listener.
        #[cfg(windows)]
        let probes = probes.chain(std::iter::once_with(|| {
            let socket = TcpSocket::new_v6().and_then(|socket| {
                socket2::SockRef::from(&socket).set_only_v6(false)?;
                Ok(socket)
            });
            (SocketAddr::from((Ipv6Addr::UNSPECIFIED, port)), socket)
        }));
        for (addr, socket) in probes {
            // Match server restart semantics on Unix. A closed connection in
            // TIME_WAIT is not a listener. Windows reuse can steal a live port.
            #[cfg(unix)]
            let socket = socket.and_then(|socket| {
                socket.set_reuseaddr(true)?;
                Ok(socket)
            });
            if let Err(error) = socket.and_then(|socket| socket.bind(addr)) {
                match error.kind() {
                    std::io::ErrorKind::AddrInUse => {
                        return Self::Blocked(format!(
                            "Preview skipped. Port {port} was already in use. Stop the other server or choose a different port."
                        ));
                    }
                    std::io::ErrorKind::AddrNotAvailable | std::io::ErrorKind::Unsupported
                        if addresses.len() > 1 || addr.ip().is_unspecified() =>
                    {
                        continue;
                    }
                    _ => return unavailable(),
                }
            }
        }
        Self::Waiting {
            url: raw.to_owned(),
            addresses,
        }
    }

    async fn ready(self) -> TerminalEvent {
        let (url, addresses) = match self {
            Self::Blocked(message) => return preview_error(&message),
            Self::Waiting { url, addresses } => (url, addresses),
        };
        let listen = async {
            loop {
                if tokio::net::TcpStream::connect(addresses.as_slice())
                    .await
                    .is_ok()
                {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
        };
        if tokio::time::timeout(Duration::from_secs(60), listen)
            .await
            .is_ok()
        {
            TerminalEvent::Preview { preview: url }
        } else {
            preview_error(
                "Preview timed out after 60 seconds. Check the port in the terminal and open it manually.",
            )
        }
    }
}

const PREVIEW_EXITED: &str =
    "The command exited before the preview was ready. Check the terminal output.";

fn preview_error(message: &str) -> TerminalEvent {
    TerminalEvent::Data {
        data: format!("\r\n{message}\r\n"),
        preview_error: Some(true),
    }
}

pub(in crate::runtime) struct PendingAction {
    pub announced: bool,
    pub ticket: crate::runtime::jobs::Ticket,
    pub action: String,
    pub grant: String,
    pub verification: Option<tuki_protocol::VerificationTarget>,
    pub project: String,
    pub tracked: Option<String>,
    pub checkout: Option<tuki_protocol::WorktreeTarget>,
    pub size: Option<PtySize>,
    pub thread: String,
}

impl Viewer {
    pub(in crate::runtime) fn finish_action(
        &mut self,
        id: String,
        thread: String,
        size: Option<PtySize>,
        result: Result<Run>,
    ) -> Frame {
        match result {
            Ok(mut run) => {
                run.terminal.thread = Some(thread);
                if let Some(size) = size
                    && let Some(master) = run.terminal.master.lock().unwrap().as_ref()
                {
                    let _ = master.resize(size);
                }
                self.attach_terminal(id.clone(), run);
                Frame {
                    terminal: id,
                    generation: String::new(),
                    event: TerminalEvent::Queued {
                        queued: false,
                        job_id: None,
                    },
                }
            }
            Err(error) => Frame {
                terminal: id,
                generation: String::new(),
                event: TerminalEvent::Exit {
                    exit_code: -1,
                    error: Some(error.to_string()),
                },
            },
        }
    }

    pub(in crate::runtime) fn check_terminal(&self, id: &str) -> Result<()> {
        uuid::Uuid::parse_str(id)?;
        if self.terminals.len() + self.pending_actions.len() >= 16
            || self.terminals.contains_key(id)
            || self.pending_actions.contains_key(id)
        {
            return Err("Close another terminal first.".into());
        }
        Ok(())
    }
    pub(in crate::runtime) fn attach_terminal(&mut self, id: String, mut run: Run) {
        let master = run.terminal.master.clone();
        let generation = run.terminal.generation.clone();
        let mut route = run.terminal.shell.as_ref().map(|s| s.output.subscribe());
        self.terminals.insert(id.clone(), run.terminal);
        let tx = self.output.clone();
        tokio::spawn(async move {
            let frame = |event| Frame {
                terminal: id.clone(),
                generation: generation.clone(),
                event,
            };
            let mut waiting = run.preview.is_some();
            let ready = async {
                match run.preview {
                    Some(preview) => preview.ready().await,
                    None => std::future::pending().await,
                }
            };
            tokio::pin!(ready);
            loop {
                let event = tokio::select! {
                    biased;
                    event = &mut ready, if waiting => {
                        waiting = false;
                        // The process waiter takes the PTY before draining its last output.
                        // A verification result can keep the exit channel pending even longer.
                        if matches!(event, TerminalEvent::Preview { .. }) && master.lock().unwrap().is_none() {
                            preview_error(PREVIEW_EXITED)
                        } else {
                            event
                        }
                    }
                    text = run.output.recv() => match text {
                        Some(data) => TerminalEvent::Data{data, preview_error: None},
                        None => break,
                    },
                };
                if !deliver(&tx, &mut route, frame(event)).await {
                    return;
                }
            }
            let exit_code = run.exit.await.unwrap_or(-1);
            if waiting {
                deliver(&tx, &mut route, frame(preview_error(PREVIEW_EXITED))).await;
            }
            deliver(
                &tx,
                &mut route,
                frame(TerminalEvent::Exit {
                    exit_code,
                    error: None,
                }),
            )
            .await;
        });
    }
    pub(in crate::runtime) async fn terminal(
        &mut self,
        hub: &Hub,
        cmd: TerminalCommand,
    ) -> Result<Option<String>> {
        use TerminalCommand::*;
        let mut owner = None;
        if let Open { root, login, .. } = &cmd {
            hub.require_folder(root).await?;
            let d = hub.data.lock().await;
            d.check(root)?;
            if d.threads
                .get(&self.selected)
                .is_some_and(|t| t.meta.workspace == *root)
            {
                owner = Some(self.selected.clone());
            }
            if self.role.phone().is_some() && d.project_owner(&self.selected)? != root.as_str() {
                return Err("Select the terminal's project first.".into());
            }
            if let Some(login) = login.as_deref().and_then(|key| self.logins.get_mut(key)) {
                if d.account_revision(&login.provider) != login.revision {
                    return Err("Sign-in expired".into());
                }
                drop(d);
                // A folder or link can change while the sign-in dialog is open.
                login.check_profile(hub).await?;
                let d = hub.data.lock().await;
                d.check(root)?;
                if d.account_revision(&login.provider) != login.revision {
                    return Err("Sign-in expired".into());
                }
            }
        }
        self.check_connected()?;
        let id = match &cmd {
            Open { id, .. }
            | Resume { id, .. }
            | Resize { id, .. }
            | Write { id, .. }
            | Close { id } => id,
        };
        uuid::Uuid::parse_str(id).map_err(|_| "Invalid terminal id")?;
        match cmd {
            Resume {
                id,
                key,
                cols,
                rows,
            } => {
                let dimensions = size(cols, rows)?;
                self.check_terminal(&id)?;
                let detached = {
                    let mut shells = hub.detached_shells.lock().unwrap();
                    let Some(shell) = shells.get(&key) else {
                        return Err(EXPIRED.into());
                    };
                    if shell.id != id
                        || shell.authority != self.role.shell_authority()
                        || shell.deadline <= Instant::now()
                    {
                        return Err(EXPIRED.into());
                    }
                    shells.remove(&key).expect("checked detached terminal")
                };
                let terminal = detached.terminal;
                let shell = terminal.shell.as_ref().ok_or(EXPIRED)?;
                hub.data.lock().await.check(&shell.root)?;
                self.check_connected()?;
                if let Some(master) = terminal.master.lock().unwrap().as_ref() {
                    master.resize(dimensions)?;
                }
                shell.output.send_replace(self.output.clone());
                self.terminals.insert(id, terminal);
            }
            Open {
                id,
                root,
                login,
                cols,
                rows,
            } => {
                let dimensions = size(cols, rows)?;
                self.check_terminal(&id)?;
                let login = if let Some(key) = login.as_deref() {
                    Some(
                        self.logins
                            .remove(key)
                            .filter(|l| l.root == root)
                            .ok_or("Sign-in expired")?,
                    )
                } else {
                    None
                };
                let program = if let Some(l) = &login {
                    let mut p =
                        CommandBuilder::new(l.command.first().ok_or("Missing login program")?);
                    p.args(&l.command[1..]);
                    p
                } else if cfg!(windows) {
                    let mut p = powershell();
                    p.arg("-NoLogo");
                    p
                } else {
                    CommandBuilder::new(
                        std::env::var_os("SHELL").unwrap_or_else(|| "/bin/sh".into()),
                    )
                };
                let owner = owner.filter(|_| login.is_none());
                let ordinary = login.is_none();
                let mut run = start(
                    Path::new(&root).into(),
                    program,
                    login.map(|l| l.env).unwrap_or_default(),
                    dimensions,
                    None,
                )?;
                run.terminal.thread = owner;
                let receipt = if ordinary {
                    let key = uuid();
                    run.terminal.shell = Some(Shell {
                        key: key.clone(),
                        root,
                        output: watch::channel(self.output.clone()).0,
                    });
                    // Sent only to the opener, never in terminal frames or snapshots.
                    Some(key)
                } else {
                    None
                };
                self.attach_terminal(id, run);
                return Ok(receipt);
            }
            Close { id } => {
                self.pending_actions.remove(&id);
                self.terminals.remove(&id);
            }
            Resize { id, cols, rows } => {
                let dimensions = size(cols, rows)?;
                if let Some(pending) = self.pending_actions.get_mut(&id) {
                    pending.size = Some(dimensions);
                }
                if let Some(pty) = self.terminals.get(&id)
                    && let Some(master) = pty.master.lock().unwrap().as_ref()
                {
                    master.resize(dimensions)?;
                }
            }
            Write { id, data } => {
                if let Some(pty) = self.terminals.get_mut(&id) {
                    if data.contains(['\x03', '\x1c']) {
                        pty.interrupt_verification();
                    }
                    pty.writer.write_all(data.as_bytes())?;
                }
            }
        }
        Ok(None)
    }
}
// A login can pause for a form or URL. Only the initiating viewer may answer.
pub(in crate::runtime) struct PendingAccount {
    pub input: Value,
    revision: (Value, Option<u64>),
    request_id: String,
    pub session: crate::session::Session,
}
pub(in crate::runtime) async fn account(
    h: &Hub,
    v: &mut Viewer,
    input: &Value,
    request: tuki_protocol::ClientMessage,
) -> Result<Value> {
    let root = string(&input["workspace"])?;
    let provider = string(&input["provider"])?;
    let revision = {
        let d = h.data.lock().await;
        d.check(&root)?;
        d.account_revision(&provider)
    };
    use tuki_protocol::ClientMessage;
    let answer = match &request {
        ClientMessage::Answer { request_id, .. } => Some(request_id),
        ClientMessage::Account { .. } => None,
        _ => return Err("Invalid account operation".into()),
    };
    let account_id = string(&input["id"])?;
    let mut config = crate::adapter_launch(&h.app, &provider, root.clone().into())
        .await
        .map_err(crate::unavailable)?;
    let launch = config.as_ref().ok_or("Agent unavailable")?;
    let cmd = launch.command.clone();
    let env = launch.env.clone();
    let mut session = if let Some(request_id) = answer {
        let pending = v
            .account
            .take_if(|p| p.input == *input && request_id == &p.request_id)
            .ok_or("This sign-in question has expired.")?;
        if pending.revision != revision {
            pending.session.close().await;
            return Err("This sign-in question has expired.".into());
        }
        config = None;
        Some(pending.session)
    } else {
        if let Some(previous) = v.account.take() {
            previous.session.close().await;
        }
        v.logins.retain(|_, l| l.account != account_id);
        None
    };
    if let Some(msg) = crate::dispatch(request, &mut config, &mut session, None) {
        return Err(format!("Account unavailable: {msg:?}").into());
    }
    let mut session = session.ok_or("Agent unavailable")?;
    let result = tokio::time::timeout(Duration::from_secs(120), async {
        while let Some(msg) = session.next().await {
            match msg {
                q @ tuki_protocol::ServerMessage::Question { .. } => return Ok(json!(q)),
                tuki_protocol::ServerMessage::Account {
                    state,
                    quota,
                    meters,
                    limit_owner,
                    methods,
                    terminals,
                    can_logout,
                } => {
                    let mut d = h.data.lock().await;
                    if d.account_revision(&provider) != revision {
                        return Err("This sign-in has expired.".into());
                    }
                    d.update_account(
                        &h.store,
                        provider.clone(),
                        root.clone(),
                        json!({"state":state,"quota":quota,"meters":meters,"limitOwner":limit_owner}),
                        None,
                    )
                    .await?;
                    let revision = d.account_revision(&provider);
                    drop(d);
                    h.notify();
                    let mut choices = vec![];
                    for terminal in terminals {
                        let id = uuid();
                        let mut command = cmd.clone();
                        command.extend(terminal.args);
                        let mut vars = env.clone();
                        let agent = tuki_protocol::agent_of(&provider);
                        if agent != provider
                            && crate::runtime::accounts::shared_storage(
                                agent,
                                terminal.env.iter().map(|(k, v)| (k, v.as_str())),
                            )
                        {
                            return Err("This sign-in method uses shared storage.".into());
                        }
                        vars.extend(terminal.env.into_iter().filter(|(key, _)| {
                            agent == provider
                                || !crate::runtime::accounts::protected_setting(agent, key)
                        }));
                        v.logins.insert(
                            id.clone(),
                            Login {
                                provider: provider.clone(),
                                revision: revision.clone(),
                                command,
                                env: vars,
                                root: root.clone(),
                                account: string(&input["id"])?,
                            },
                        );
                        choices.push(json!({"name":terminal.name,"id":id}));
                    }
                    let mut reply=json!({
                        "type":"account","state":state,"quota":quota,"canLogout":can_logout,
                        "methods":methods,"terminals":choices
                    });
                    crate::runtime::agent_tools::secrets::redact(&mut reply);
                    return Ok(reply);
                }
                tuki_protocol::ServerMessage::Error { message, .. } => return Err(message.into()),
                _ => (),
            }
        }
        Err("Account connection closed.".into())
    })
    .await;
    if let Ok(Ok(q)) = &result
        && q["type"] == "question"
    {
        v.account = Some(PendingAccount {
            revision,
            input: input.clone(),
            request_id: string(&q["requestId"])?,
            session,
        });
    } else {
        session.close().await;
    }
    result?
}

#[tokio::test]
async fn wildcard_listeners_block_loopback_previews() {
    use std::net::{Ipv4Addr, Ipv6Addr, TcpListener};

    let ipv4 = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap();
    let port = ipv4.local_addr().unwrap().port();
    assert!(matches!(
        Preview::check(&format!("http://127.0.0.1:{port}")),
        Preview::Blocked(message) if message.contains("already in use")
    ));
    if let Ok(ipv6) = TcpListener::bind((Ipv6Addr::UNSPECIFIED, 0)) {
        let port = ipv6.local_addr().unwrap().port();
        assert!(matches!(
            Preview::check(&format!("http://[::1]:{port}")),
            Preview::Blocked(message) if message.contains("already in use")
        ));
        #[cfg(windows)]
        {
            let dual = tokio::net::TcpSocket::new_v6().unwrap();
            socket2::SockRef::from(&dual).set_only_v6(false).unwrap();
            dual.bind((Ipv6Addr::UNSPECIFIED, 0).into()).unwrap();
            let listener = dual.listen(1).unwrap();
            let port = listener.local_addr().unwrap().port();
            assert!(matches!(
                Preview::check(&format!("http://127.0.0.1:{port}")),
                Preview::Blocked(message) if message.contains("already in use")
            ));
        }
    }
}

#[test]
fn terminal_generation_stays_inside_the_server() {
    let frame = Frame {
        terminal: "example".into(),
        generation: "internal".into(),
        event: TerminalEvent::Exit {
            exit_code: 0,
            error: None,
        },
    };
    assert_eq!(
        serde_json::to_value(frame).unwrap(),
        json!({"terminal":"example","event":{"exitCode":0}})
    );
}
