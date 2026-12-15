//! The host's side of rtc-node (TASK-092): which node Radica uses (the built-in sidecar or the user's own, "local"),
//! its lifetime, the grants a local node gave, and a monitor session that feeds the page's Debug view. The page speaks
//! to it over `rtc:` IPC (contract 2) and hears `radica_rtc` messages (contract 3); it never talks to rtc-node itself,
//! since its sandboxed frame has an opaque origin that v3 refuses.
//!
//! [`NodeHost`] is a state machine without IO: `web.rs` performs the [`HostAction`]s it returns, starts the built-in
//! node off the event loop and runs the [`Monitor`].

use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};

use crate::rtc_client::{self, NodeAccess, SessionEvent};
use crate::rtc_node::{self, Node};

/// The page's `rtc:` messages are small.
pub const MAX_RTC_MESSAGE_BYTES: usize = 4096;
pub const DEFAULT_LOCAL_URL: &str = "ws://127.0.0.1:7700/v3";
const MAX_EVENTS: usize = 50;
const MAX_NODE_STATUS_BYTES: usize = 64 * 1024;
const MAX_GRAPH_BYTES: usize = 2 * 1024 * 1024;
const MAX_TOKEN_BYTES: usize = 512;
const INVALID_LOCAL_URL: &str = "invalid local node URL";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NodeMode {
    Builtin,
    Local,
}

impl NodeMode {
    fn as_str(self) -> &'static str {
        match self {
            NodeMode::Builtin => "builtin",
            NodeMode::Local => "local",
        }
    }
}

/// The page's `config` (contract 2).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RtcConfig {
    pub calls: bool,
    pub backend: String,
    pub node: NodeMode,
    pub local_url: String,
}

impl RtcConfig {
    /// Whether this config uses rtc-node at all, on an app that has it.
    fn uses_node(&self, backends: &[&str]) -> bool {
        self.calls && self.backend == "libp2p" && backends.contains(&"libp2p")
    }

    pub fn wants_builtin(&self, backends: &[&str]) -> bool {
        self.uses_node(backends) && self.node == NodeMode::Builtin
    }

    pub fn wants_local(&self, backends: &[&str]) -> bool {
        self.uses_node(backends) && self.node == NodeMode::Local
    }
}

/// A page → host `rtc:` message.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PageRequest {
    Config(RtcConfig),
    Status,
    Graph,
    Connect,
    /// Tune in to a Spore station (TASK-113), replacing the current one.
    Radio(crate::radio::Request),
    RadioAlive,
    RadioStop,
}

/// None for anything malformed, oversized, of another version, or an unknown op.
pub fn parse_request(text: &str) -> Option<PageRequest> {
    if text.len() > MAX_RTC_MESSAGE_BYTES {
        return None;
    }
    let msg: Value = serde_json::from_str(text).ok()?;
    if msg["v"] != 1 {
        return None;
    }
    match msg["op"].as_str()? {
        "config" => {
            let backend = msg["backend"].as_str().filter(|b| b.len() <= 16)?;
            let node = match msg["node"].as_str()? {
                "builtin" => NodeMode::Builtin,
                "local" => NodeMode::Local,
                _ => return None,
            };
            Some(PageRequest::Config(RtcConfig {
                calls: msg["calls"].as_bool()?,
                backend: backend.to_owned(),
                node,
                local_url: msg["localUrl"].as_str()?.to_owned(),
            }))
        }
        "status" => Some(PageRequest::Status),
        "graph" => Some(PageRequest::Graph),
        "connect" => Some(PageRequest::Connect),
        "radio" => crate::radio::Request::parse(&msg).map(PageRequest::Radio),
        "radio_alive" => Some(PageRequest::RadioAlive),
        "radio_stop" => Some(PageRequest::RadioStop),
        _ => None,
    }
}

/// The `config` in `text`, if that is what it is.
pub fn parse_config(text: &str) -> Option<RtcConfig> {
    match parse_request(text)? {
        PageRequest::Config(c) => Some(c),
        _ => None,
    }
}

/// `host:port` of a loopback `ws://` or `http://` URL, if it is one: host `127.0.0.1`, `localhost` or `[::1]`, an
/// explicit port 1–65535, no userinfo, no control characters or spaces. Returns the authority and the rest.
fn loopback_authority<'a>(url: &'a str, scheme: &str) -> Option<(&'a str, &'a str)> {
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }
    let rest = url.strip_prefix(scheme)?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(end);
    let (host, port) = if let Some(port) = authority.strip_prefix("[::1]:") {
        ("[::1]", port)
    } else {
        authority.rsplit_once(':')?
    };
    if !matches!(host, "127.0.0.1" | "localhost" | "[::1]") {
        return None;
    }
    let valid_port = !port.is_empty()
        && port.len() <= 5
        && port.bytes().all(|b| b.is_ascii_digit())
        && port.parse::<u32>().is_ok_and(|p| (1..=65535).contains(&p));
    valid_port.then_some((authority, tail))
}

/// A local node's URL as the host accepts it: `ws://` + loopback host + explicit port + path `/v3`, nothing else.
pub fn is_local_node_url(url: &str) -> bool {
    loopback_authority(url, "ws://").is_some_and(|(_, tail)| tail == "/v3")
}

/// The approval page a local node offers: `http://` on that node's own host and port.
pub fn is_approval_url(ui: &str, local_url: &str) -> bool {
    let Some((node, _)) = loopback_authority(local_url, "ws://") else {
        return false;
    };
    loopback_authority(ui, "http://")
        .is_some_and(|(authority, tail)| authority == node && tail.starts_with('/'))
}

/// A grant token as the host keeps it: 1 to 512 printable ASCII characters.
pub fn is_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= MAX_TOKEN_BYTES
        && token.bytes().all(|b| b.is_ascii_graphic())
}

/// Write `bytes` to `path` readable by the user only (0600 on unix), atomically: aside, then renamed.
pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".tmp");
    let tmp = path.with_file_name(name);
    {
        let mut opts = std::fs::OpenOptions::new();
        opts.create(true).write(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, path)
}

/// Which session a local node's grant is for: grants are per Origin, so the call window's and the host's differ.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Client {
    Window,
    Native,
}

impl Client {
    fn key(self) -> &'static str {
        match self {
            Client::Window => "window",
            Client::Native => "native",
        }
    }
}

/// Local nodes' grant tokens, `{ "<url>": { "native"?: token, "window"?: token } }`, in a 0600 file. Never shown to
/// the page.
pub struct GrantStore {
    path: Option<PathBuf>,
    grants: BTreeMap<String, BTreeMap<String, String>>,
}

impl GrantStore {
    /// What `path` holds; empty when missing or unreadable. None keeps grants in memory only.
    pub fn load(path: Option<PathBuf>) -> GrantStore {
        let grants = path
            .as_ref()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .and_then(|v| v.as_object().cloned())
            .map(|urls| {
                urls.into_iter()
                    .filter(|(url, _)| is_local_node_url(url))
                    .map(|(url, tokens)| {
                        let tokens = tokens
                            .as_object()
                            .into_iter()
                            .flatten()
                            .filter_map(|(k, t)| {
                                let t = t.as_str().filter(|t| is_token(t))?;
                                matches!(k.as_str(), "window" | "native")
                                    .then(|| (k.clone(), t.to_owned()))
                            })
                            .collect();
                        (url, tokens)
                    })
                    .collect()
            })
            .unwrap_or_default();
        GrantStore { path, grants }
    }

    pub fn get(&self, url: &str, client: Client) -> Option<&str> {
        self.grants.get(url)?.get(client.key()).map(String::as_str)
    }

    /// Keep `token` for `client` at `url`, or drop it (None). An invalid token or URL is ignored.
    pub fn set(&mut self, url: &str, client: Client, token: Option<&str>) {
        if !is_local_node_url(url) {
            return;
        }
        match token {
            Some(t) if is_token(t) => {
                self.grants
                    .entry(url.to_owned())
                    .or_default()
                    .insert(client.key().to_owned(), t.to_owned());
            }
            Some(_) => return,
            None => {
                let Some(tokens) = self.grants.get_mut(url) else {
                    return;
                };
                if tokens.remove(client.key()).is_none() {
                    return;
                }
                if tokens.is_empty() {
                    self.grants.remove(url);
                }
            }
        }
        if let Some(path) = &self.path {
            let text = serde_json::to_string(&self.grants).unwrap_or_default();
            if let Err(e) = write_private(path, text.as_bytes()) {
                eprintln!("Radica: could not save rtc-node grants: {e}");
            }
        }
    }
}

/// What [`NodeHost`] needs of a running built-in node; [`Node`] in the app.
pub trait Process {
    fn url(&self) -> &str;
    fn token(&self) -> &str;
    fn admin(&self) -> &str;
    fn args(&self) -> &[String];
    fn alive(&mut self) -> bool;
}

impl Process for Node {
    fn url(&self) -> &str {
        &self.url
    }
    fn token(&self) -> &str {
        &self.token
    }
    fn admin(&self) -> &str {
        &self.admin
    }
    fn args(&self) -> &[String] {
        &self.args
    }
    fn alive(&mut self) -> bool {
        Node::alive(self)
    }
}

/// What `web.rs` does for the host.
#[derive(Debug, PartialEq)]
pub enum HostAction {
    /// Download if needed and start rtc-node with `args`, off the event loop; the result goes to
    /// [`NodeHost::started`] with `generation`, progress to [`NodeHost::progress`].
    StartBuiltin {
        generation: u64,
        args: Vec<String>,
    },
    /// (Re)start the monitor session; its messages go to [`NodeHost::monitor_msg`] with `id`. `interactive`: a
    /// challenge opens the approval page (only after the user pressed *Connect*); otherwise it gives up.
    StartMonitor {
        id: u64,
        access: NodeAccess,
        admin: Option<String>,
        interactive: bool,
    },
    StopMonitor,
    /// Open a local node's approval page in the system browser (already checked with [`is_approval_url`]).
    OpenApproval(String),
    /// Post `{type: "radica_rtc", msg}` to the page.
    ToPage(Value),
}

/// Whether a libp2p call can have its node now.
#[derive(Debug, PartialEq, Eq)]
pub enum Readiness {
    Ready,
    Pending,
    Failed(String),
}

enum Builtin<N> {
    Off,
    Starting { generation: u64 },
    Running(N),
    Failed(String),
}

/// The monitor session's state, as the host last heard it.
#[derive(Clone, Debug, PartialEq)]
enum MonitorState {
    Off,
    Connecting,
    Connected,
    /// A local node wants the user's approval (no valid native grant).
    Approval,
    Failed(String),
}

/// What the monitor tells the host.
#[derive(Clone, Debug, PartialEq)]
pub enum MonitorMsg {
    Connected {
        peer_id: String,
        hint: String,
    },
    /// Interactive: the user is asked on this page.
    Approval(String),
    /// Not interactive, and the node asks for approval; `rejected`: the stored token is worthless.
    NeedsApproval {
        rejected: bool,
    },
    /// A local node's grant for the host: keep it, or drop the stored one.
    Token(Option<String>),
    Hint(String),
    /// A `node` event, at ms since the epoch.
    Event(u64, Value),
    Status(MonitorReport),
    Graph(Result<String, String>),
    /// Connecting failed.
    Failed(String),
    /// The session ended.
    Gone(String),
}

/// A fresh look at the node, for one `status` reply.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MonitorReport {
    pub node_status: Option<Value>,
    pub addrs: Option<Vec<String>>,
    pub sessions: Option<u64>,
    pub channels: Option<u64>,
}

/// How to answer the page's `status` or `graph`.
#[derive(Debug, PartialEq)]
pub enum Route {
    /// Post this now.
    Now(Value),
    /// Ask the running monitor; its reply comes as a [`MonitorMsg`].
    AskMonitor,
}

/// Which node Radica uses, and its state. Owns the built-in node: dropping it kills the process.
pub struct NodeHost<N: Process = Node> {
    /// rtc-node's flags for this app (`rtc_node::node_args`), without port and token.
    args: Vec<String>,
    available: bool,
    native_media: bool,
    config: Option<RtcConfig>,
    generation: u64,
    builtin: Builtin<N>,
    download: Option<(u64, Option<u64>)>,
    /// The built-in node is no longer wanted, but a libp2p call still uses it.
    stop_deferred: bool,
    grants: GrantStore,
    monitor_id: u64,
    monitor: MonitorState,
    /// The local URL the monitor runs for, when local.
    monitor_url: Option<String>,
    peer_id: Option<String>,
    hint: Option<String>,
    events: VecDeque<(u64, Value)>,
}

impl<N: Process> NodeHost<N> {
    /// `available`: an rtc-node build exists here; `native_media`: libp2p call audio runs in the host (not Windows).
    pub fn new(args: Vec<String>, grants: GrantStore, available: bool, native_media: bool) -> Self {
        NodeHost {
            args,
            available,
            native_media,
            config: None,
            generation: 0,
            builtin: Builtin::Off,
            download: None,
            stop_deferred: false,
            grants,
            monitor_id: 0,
            monitor: MonitorState::Off,
            monitor_url: None,
            peer_id: None,
            hint: None,
            events: VecDeque::new(),
        }
    }

    fn mode(&self) -> NodeMode {
        self.config.as_ref().map_or(NodeMode::Builtin, |c| c.node)
    }

    fn local_url(&self) -> Option<&str> {
        self.config
            .as_ref()
            .filter(|c| c.node == NodeMode::Local && is_local_node_url(&c.local_url))
            .map(|c| c.local_url.as_str())
    }

    fn start_monitor(
        &mut self,
        access: NodeAccess,
        admin: Option<String>,
        interactive: bool,
    ) -> HostAction {
        self.monitor_id += 1;
        self.monitor = MonitorState::Connecting;
        self.monitor_url = access.local.then(|| access.url.clone());
        self.peer_id = None;
        self.hint = None;
        HostAction::StartMonitor {
            id: self.monitor_id,
            access,
            admin,
            interactive,
        }
    }

    fn stop_monitor(&mut self, actions: &mut Vec<HostAction>) {
        if self.monitor != MonitorState::Off {
            // a late message of the old one is told apart by its id
            self.monitor_id += 1;
            actions.push(HostAction::StopMonitor);
        }
        self.monitor = MonitorState::Off;
        self.monitor_url = None;
        self.peer_id = None;
        self.hint = None;
    }

    fn stop_builtin(&mut self, actions: &mut Vec<HostAction>) {
        if !matches!(self.builtin, Builtin::Off) {
            if self.monitor_url.is_none() {
                self.stop_monitor(actions);
            }
            self.generation += 1; // a start under way is dropped when it ends
            self.builtin = Builtin::Off;
            self.download = None;
        }
        self.stop_deferred = false;
    }

    /// The built-in node: running with the current args, or started (again).
    fn ensure_builtin(&mut self, actions: &mut Vec<HostAction>) {
        if !self.available {
            self.builtin = Builtin::Failed(format!(
                "there is no rtc-node build for {}/{}",
                std::env::consts::OS,
                std::env::consts::ARCH
            ));
            return;
        }
        self.stop_deferred = false;
        let args = &self.args;
        let healthy = match &mut self.builtin {
            Builtin::Running(n) => n.args() == args.as_slice() && n.alive(),
            Builtin::Starting { .. } => true,
            Builtin::Off | Builtin::Failed(_) => false,
        };
        if healthy {
            return;
        }
        if self.monitor_url.is_none() {
            self.stop_monitor(actions);
        }
        self.generation += 1;
        self.builtin = Builtin::Starting {
            generation: self.generation,
        };
        self.download = None;
        actions.push(HostAction::StartBuiltin {
            generation: self.generation,
            args: self.args.clone(),
        });
    }

    /// The monitor of a local node: running for `url` if a native grant is kept (or the user asked), else waiting for
    /// the user.
    fn ensure_local(&mut self, url: &str, interactive: bool, actions: &mut Vec<HostAction>) {
        let running = self.monitor_url.as_deref() == Some(url)
            && matches!(
                self.monitor,
                MonitorState::Connecting | MonitorState::Connected
            );
        if running {
            return;
        }
        self.stop_monitor(actions);
        let token = self.grants.get(url, Client::Native).map(str::to_owned);
        if token.is_none() && !interactive {
            self.monitor = MonitorState::Approval;
            self.monitor_url = Some(url.to_owned());
            return;
        }
        let access = NodeAccess {
            url: url.to_owned(),
            token,
            local: true,
        };
        actions.push(self.start_monitor(access, None, interactive));
    }

    /// The page's config. `backends`: what this app offers (`call::backends`); `call_active`: a libp2p call is
    /// current, so the built-in node must not stop now (it does at [`NodeHost::call_ended`]).
    pub fn configure(
        &mut self,
        cfg: RtcConfig,
        backends: &[&str],
        call_active: bool,
    ) -> Vec<HostAction> {
        let mut actions = Vec::new();
        if cfg.wants_builtin(backends) {
            if self.monitor_url.is_some() {
                self.stop_monitor(&mut actions);
            }
            self.config = Some(cfg);
            self.ensure_builtin(&mut actions);
            if let Builtin::Running(_) = self.builtin
                && self.monitor == MonitorState::Off
            {
                actions.extend(self.builtin_monitor());
            }
            return actions;
        }
        if !matches!(self.builtin, Builtin::Off) {
            if call_active {
                self.stop_deferred = true;
            } else {
                self.stop_builtin(&mut actions);
            }
        }
        if cfg.wants_local(backends) && is_local_node_url(&cfg.local_url) {
            let url = cfg.local_url.clone();
            self.config = Some(cfg);
            self.ensure_local(&url, false, &mut actions);
        } else {
            if self.monitor_url.is_some() {
                self.stop_monitor(&mut actions);
            }
            self.config = Some(cfg);
        }
        actions
    }

    fn builtin_monitor(&mut self) -> Option<HostAction> {
        let Builtin::Running(n) = &self.builtin else {
            return None;
        };
        let access = NodeAccess {
            url: n.url().to_owned(),
            token: Some(n.token().to_owned()),
            local: false,
        };
        let admin = Some(n.admin().to_owned());
        Some(self.start_monitor(access, admin, false))
    }

    /// A libp2p call opens and needs its node: the built-in one is started if it is not running (also when the page
    /// sent no config, as older pages do not), a local one must have a valid URL.
    pub fn call_needs_node(&mut self) -> (Vec<HostAction>, Readiness) {
        let mut actions = Vec::new();
        if self.mode() == NodeMode::Local {
            let ready = match self.local_url() {
                Some(_) => Readiness::Ready,
                None => Readiness::Failed(INVALID_LOCAL_URL.into()),
            };
            return (actions, ready);
        }
        self.ensure_builtin(&mut actions);
        // started for a Spore radio (TASK-113) with calls off: it stops at `call_ended`
        if self
            .config
            .as_ref()
            .is_some_and(|c| !(c.calls && c.backend == "libp2p"))
        {
            self.stop_deferred = true;
        }
        if matches!(self.builtin, Builtin::Running(_)) && self.monitor == MonitorState::Off {
            actions.extend(self.builtin_monitor());
        }
        (actions, self.readiness())
    }

    /// Whether the node a call would use is there.
    pub fn readiness(&self) -> Readiness {
        if self.mode() == NodeMode::Local {
            return match self.local_url() {
                Some(_) => Readiness::Ready,
                None => Readiness::Failed(INVALID_LOCAL_URL.into()),
            };
        }
        match &self.builtin {
            Builtin::Running(_) => Readiness::Ready,
            Builtin::Starting { .. } => Readiness::Pending,
            Builtin::Failed(e) => Readiness::Failed(e.clone()),
            Builtin::Off => Readiness::Failed("rtc-node is not running".into()),
        }
    }

    /// The libp2p call is over: a stop deferred for it happens now.
    pub fn call_ended(&mut self, backends: &[&str]) -> Vec<HostAction> {
        match self.config.clone() {
            Some(cfg) if self.stop_deferred => self.configure(cfg, backends, false),
            _ => Vec::new(),
        }
    }

    /// The built-in node's start of generation `generation` ended. A result nobody wants any more is dropped (killing it).
    pub fn started(&mut self, generation: u64, result: Result<N, String>) -> Vec<HostAction> {
        if !matches!(self.builtin, Builtin::Starting { generation: g } if g == generation) {
            return Vec::new();
        }
        self.download = None;
        match result {
            Ok(node) => {
                self.builtin = Builtin::Running(node);
                self.builtin_monitor().into_iter().collect()
            }
            Err(e) => {
                eprintln!("Radica: {e}");
                self.builtin = Builtin::Failed(e);
                Vec::new()
            }
        }
    }

    /// The built-in node is downloading.
    pub fn progress(&mut self, generation: u64, received: u64, total: Option<u64>) {
        if matches!(self.builtin, Builtin::Starting { generation: g } if g == generation) {
            self.download = Some((received, total));
        }
    }

    /// How `client` reaches the node in use: the built-in one with its `--token`, or the local one with the grant kept
    /// for `client`. None when there is none.
    pub fn access(&self, client: Client) -> Option<NodeAccess> {
        if let Some(url) = self.local_url() {
            return Some(NodeAccess {
                url: url.to_owned(),
                token: self.grants.get(url, client).map(str::to_owned),
                local: true,
            });
        }
        match &self.builtin {
            Builtin::Running(n) if self.mode() == NodeMode::Builtin => Some(NodeAccess {
                url: n.url().to_owned(),
                token: Some(n.token().to_owned()),
                local: false,
            }),
            _ => None,
        }
    }

    /// A local node's grant for `client` (from a call): kept, or dropped (None). Built-in mode ignores it.
    pub fn store_grant(&mut self, client: Client, token: Option<String>) -> Vec<HostAction> {
        let Some(url) = self.local_url().map(str::to_owned) else {
            return Vec::new();
        };
        self.grants.set(&url, client, token.as_deref());
        let mut actions = Vec::new();
        // the host's monitor can use a grant the native engine got
        if client == Client::Native
            && token.is_some()
            && matches!(
                self.monitor,
                MonitorState::Approval | MonitorState::Failed(_)
            )
        {
            self.monitor = MonitorState::Off;
            self.ensure_local(&url, false, &mut actions);
        }
        actions
    }

    /// The page's `connect`: for a local node, open the host's session now, asking the user if needed.
    pub fn connect(&mut self) -> Vec<HostAction> {
        let mut actions = Vec::new();
        if let Some(url) = self.local_url().map(str::to_owned)
            && !matches!(
                self.monitor,
                MonitorState::Connecting | MonitorState::Connected
            )
        {
            self.monitor = MonitorState::Off;
            self.ensure_local(&url, true, &mut actions);
        }
        actions
    }

    /// The app is closing: the built-in node goes now (the event loop exits without running destructors).
    pub fn shutdown(&mut self) {
        self.generation += 1;
        self.builtin = Builtin::Off;
        self.monitor = MonitorState::Off;
        self.monitor_url = None;
    }

    /// The page's `status`.
    pub fn request_status(&self) -> Route {
        if self.monitor == MonitorState::Connected {
            Route::AskMonitor
        } else {
            Route::Now(self.status_json(None))
        }
    }

    /// The page's `graph`.
    pub fn request_graph(&self) -> Route {
        if self.monitor == MonitorState::Connected {
            Route::AskMonitor
        } else {
            Route::Now(graph_json(Err("rtc-node is not connected".into())))
        }
    }

    /// What monitor `id` said. Messages of an older monitor are dropped.
    pub fn monitor_msg(&mut self, id: u64, msg: MonitorMsg) -> Vec<HostAction> {
        if id != self.monitor_id {
            return Vec::new();
        }
        let mut actions = Vec::new();
        match msg {
            MonitorMsg::Connected { peer_id, hint } => {
                self.monitor = MonitorState::Connected;
                self.peer_id = Some(peer_id);
                self.hint = Some(hint);
            }
            MonitorMsg::Approval(ui) => {
                self.monitor = MonitorState::Approval;
                if self
                    .monitor_url
                    .as_deref()
                    .is_some_and(|url| is_approval_url(&ui, url))
                {
                    actions.push(HostAction::OpenApproval(ui));
                }
            }
            MonitorMsg::NeedsApproval { rejected } => {
                if rejected && let Some(url) = self.monitor_url.clone() {
                    self.grants.set(&url, Client::Native, None);
                }
                self.monitor = MonitorState::Approval;
            }
            MonitorMsg::Token(token) => {
                if let Some(url) = self.monitor_url.clone() {
                    self.grants.set(&url, Client::Native, token.as_deref());
                }
            }
            MonitorMsg::Hint(hint) => self.hint = Some(hint),
            MonitorMsg::Event(at, event) => {
                self.events.push_front((at, event));
                self.events.truncate(MAX_EVENTS);
            }
            MonitorMsg::Status(report) => {
                actions.push(HostAction::ToPage(self.status_json(Some(&report))));
            }
            MonitorMsg::Graph(svg) => actions.push(HostAction::ToPage(graph_json(svg))),
            MonitorMsg::Failed(why) => {
                let approval = why == rtc_client::NOT_ALLOWED && self.monitor_url.is_some();
                self.monitor = if approval {
                    MonitorState::Approval
                } else {
                    MonitorState::Failed(why)
                };
                self.peer_id = None;
            }
            MonitorMsg::Gone(why) => {
                self.monitor = MonitorState::Failed(why);
                self.peer_id = None;
                // the built-in node died: start it again while it is wanted
                let dead = match &mut self.builtin {
                    Builtin::Running(n) => !n.alive(),
                    _ => false,
                };
                if dead && self.monitor_url.is_none() {
                    self.builtin = Builtin::Failed("rtc-node exited".into());
                    let wanted = self.stop_deferred
                        || self
                            .config
                            .as_ref()
                            .is_none_or(|c| c.node == NodeMode::Builtin);
                    if wanted {
                        self.monitor = MonitorState::Off;
                        self.ensure_builtin(&mut actions);
                    }
                }
            }
        }
        actions
    }

    /// The `status` event (contract 3). Never carries a token.
    pub fn status_json(&self, report: Option<&MonitorReport>) -> Value {
        let mode = self.mode();
        let wanted = self
            .config
            .as_ref()
            .is_some_and(|c| c.calls && c.backend == "libp2p");
        let local_invalid = mode == NodeMode::Local
            && self
                .config
                .as_ref()
                .is_some_and(|c| !is_local_node_url(&c.local_url));
        let (state, error, url): (&str, Option<String>, Option<String>) = if !self.available {
            let why = format!(
                "there is no rtc-node build for {}/{}",
                std::env::consts::OS,
                std::env::consts::ARCH
            );
            ("error", Some(why), None)
        } else if mode == NodeMode::Local {
            if !wanted {
                ("off", None, None)
            } else if local_invalid {
                ("error", Some(INVALID_LOCAL_URL.into()), None)
            } else {
                let url = self.local_url().map(str::to_owned);
                match &self.monitor {
                    MonitorState::Connected => ("running", None, url),
                    MonitorState::Connecting => ("starting", None, url),
                    MonitorState::Approval | MonitorState::Off => ("approval", None, url),
                    MonitorState::Failed(e) => ("error", Some(e.clone()), url),
                }
            }
        } else {
            match &self.builtin {
                Builtin::Off => ("off", None, None),
                Builtin::Starting { .. } if self.download.is_some() => ("downloading", None, None),
                Builtin::Starting { .. } => ("starting", None, None),
                Builtin::Running(n) => ("running", None, Some(n.url().to_owned())),
                Builtin::Failed(e) => ("error", Some(e.clone()), None),
            }
        };
        let grant = match mode {
            NodeMode::Builtin => "builtin",
            NodeMode::Local => match self.local_url() {
                Some(url) if self.grants.get(url, Client::Native).is_some() => "token",
                _ => "none",
            },
        };
        let report = report.cloned().unwrap_or_default();
        let node_status = report
            .node_status
            .filter(|s| serde_json::to_string(s).is_ok_and(|t| t.len() <= MAX_NODE_STATUS_BYTES));
        let builtin = mode == NodeMode::Builtin;
        json!({
            "v": 1,
            "ev": "status",
            "version": env!("CARGO_PKG_VERSION"),
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "available": self.available,
            "wanted": wanted,
            "mode": mode.as_str(),
            "media": if self.native_media { "native" } else { "window" },
            "state": state,
            "url": url,
            "download": self.download.map(|(received, total)| json!({ "received": received, "total": total })),
            "error": error,
            "peerId": self.peer_id,
            "hint": self.hint,
            "addrs": if builtin { report.addrs.map(Value::from) } else { None },
            "sessions": if builtin { report.sessions } else { None },
            "channels": if builtin { report.channels } else { None },
            "nodeStatus": node_status,
            "events": self.events.iter().map(|(at, event)| json!({ "at": at, "event": event })).collect::<Vec<_>>(),
            "grant": grant,
        })
    }
}

/// The `graph` event (contract 3): the SVG, or null and why.
pub fn graph_json(svg: Result<String, String>) -> Value {
    match svg {
        Ok(svg) if svg.len() <= MAX_GRAPH_BYTES => json!({ "v": 1, "ev": "graph", "svg": svg }),
        Ok(_) => {
            json!({ "v": 1, "ev": "graph", "svg": null, "error": "the graph is larger than 2 MiB" })
        }
        Err(e) => json!({ "v": 1, "ev": "graph", "svg": null, "error": e }),
    }
}

/// The page's `radio` / `radio_audio` event for a radio [`crate::radio::Event`]; None for what stays in the host
/// (approval, grant).
pub fn radio_json(event: &crate::radio::Event) -> Option<Value> {
    use crate::radio::Event;
    let state = |state: &str, route: Option<&str>, error: Option<&str>| {
        // the page takes at most 256 chars
        let error = error.map(|e| e.chars().take(256).collect::<String>());
        json!({ "v": 1, "ev": "radio", "state": state, "route": route, "error": error })
    };
    Some(match event {
        Event::Playing { route } => state("playing", Some(route.as_str()), None),
        Event::Audio(p) => json!({ "v": 1, "ev": "radio_audio", "p": p }),
        Event::Ended(why) => state("ended", None, Some(why)),
        Event::Error(why) => state("error", None, Some(why)),
        Event::Approval(_) | Event::Token(_) => return None,
    })
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

enum MonitorCmd {
    Status,
    Graph,
}

/// One rtc-node session with the status scope, on its own thread and runtime, while the node is up: peer id, hint and
/// `node` events as they come, and `status` / `graph` on request. Dropping it ends the session.
pub struct Monitor {
    cmds: mpsc::UnboundedSender<MonitorCmd>,
    _stop: oneshot::Sender<()>,
}

impl Monitor {
    /// `admin`: the built-in node's admin API, for multiaddrs and counts. `on` hears everything, from the monitor's
    /// thread.
    pub fn start(
        access: NodeAccess,
        admin: Option<String>,
        interactive: bool,
        on: impl Fn(MonitorMsg) + Send + Sync + 'static,
    ) -> Monitor {
        let (cmds, commands) = mpsc::unbounded_channel();
        let (stop, stopped) = oneshot::channel();
        let on: Arc<dyn Fn(MonitorMsg) + Send + Sync> = Arc::new(on);
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(1)
                .enable_all()
                .build();
            match runtime {
                Ok(runtime) => runtime.block_on(async {
                    tokio::select! {
                        _ = stopped => {}
                        _ = monitor(access, admin, interactive, commands, on.clone()) => {}
                    }
                }),
                Err(e) => on(MonitorMsg::Failed(e.to_string())),
            }
        });
        Monitor { cmds, _stop: stop }
    }

    pub fn status(&self) {
        let _ = self.cmds.send(MonitorCmd::Status);
    }

    pub fn graph(&self) {
        let _ = self.cmds.send(MonitorCmd::Graph);
    }
}

async fn monitor(
    access: NodeAccess,
    admin: Option<String>,
    interactive: bool,
    mut commands: mpsc::UnboundedReceiver<MonitorCmd>,
    on: Arc<dyn Fn(MonitorMsg) + Send + Sync>,
) {
    let (challenged, mut challenge) = oneshot::channel();
    let asked = on.clone();
    let connecting = rtc_client::connect(&access.url, access.token.as_deref(), true, move |c| {
        if interactive {
            if c.rejected.is_some() {
                asked(MonitorMsg::Token(None));
            }
            asked(MonitorMsg::Approval(c.ui.clone()));
        } else {
            let _ = challenged.send(c.rejected.is_some());
        }
    });
    tokio::pin!(connecting);
    let connected = tokio::select! {
        r = &mut connecting => r,
        // not asked to bother the user: give up, the Debug view offers Connect
        Ok(rejected) = &mut challenge => {
            on(MonitorMsg::NeedsApproval { rejected });
            return;
        }
    };
    let (session, grant) = match connected {
        Ok(s) => s,
        Err(e) => return on(MonitorMsg::Failed(e)),
    };
    if access.local && grant.new_token.is_some() {
        on(MonitorMsg::Token(grant.new_token));
    }
    let rtc_client::Session {
        client,
        mut events,
        peer_id,
        hint,
    } = session;
    on(MonitorMsg::Connected { peer_id, hint });
    loop {
        tokio::select! {
            command = commands.recv() => {
                let Some(command) = command else { break };
                let (client, on, admin) = (client.clone(), on.clone(), admin.clone());
                tokio::spawn(async move {
                    match command {
                        MonitorCmd::Status => on(MonitorMsg::Status(report(&client, admin).await)),
                        MonitorCmd::Graph => on(MonitorMsg::Graph(client.graph().await.map_err(|e| e.to_string()))),
                    }
                });
            }
            event = events.recv() => match event {
                Some(SessionEvent::Node(event)) => on(MonitorMsg::Event(now_ms(), event)),
                Some(SessionEvent::Hint(hint)) => on(MonitorMsg::Hint(hint)),
                Some(SessionEvent::Gone(why)) => return on(MonitorMsg::Gone(why)),
                Some(_) => {}
                None => return on(MonitorMsg::Gone("closed".into())),
            },
        }
    }
    client.close();
}

/// The `status` op, and for the built-in node `GET /admin`'s multiaddrs and counts.
async fn report(client: &rtc_client::Client, admin: Option<String>) -> MonitorReport {
    let node_status = client.status().await.ok();
    let mut report = MonitorReport {
        node_status,
        ..MonitorReport::default()
    };
    if let Some(admin) = admin {
        let got =
            tokio::task::spawn_blocking(move || rtc_node::admin_get_at(&admin, "/admin")).await;
        if let Ok(Ok(body)) = got
            && let Ok(v) = serde_json::from_str::<Value>(&body)
        {
            (report.addrs, report.sessions, report.channels) = rtc_node::parse_admin(&v);
        }
    }
    report
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rtc_client::fake::{FakeNode, Options, Plan};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    struct Fake {
        args: Vec<String>,
        alive: Arc<AtomicBool>,
    }

    impl Process for Fake {
        fn url(&self) -> &str {
            "ws://127.0.0.1:4000/v3"
        }
        fn token(&self) -> &str {
            "node-secret"
        }
        fn admin(&self) -> &str {
            "http://127.0.0.1:4000"
        }
        fn args(&self) -> &[String] {
            &self.args
        }
        fn alive(&mut self) -> bool {
            self.alive.load(Ordering::Relaxed)
        }
    }

    const ALL: &[&str] = &["webview", "rust", "libp2p"];

    fn args() -> Vec<String> {
        vec!["--state-dir".into(), "s".into()]
    }

    fn host() -> NodeHost<Fake> {
        NodeHost::new(args(), GrantStore::load(None), true, true)
    }

    fn cfg(calls: bool, backend: &str, node: NodeMode, url: &str) -> RtcConfig {
        RtcConfig {
            calls,
            backend: backend.into(),
            node,
            local_url: url.into(),
        }
    }

    fn builtin_cfg() -> RtcConfig {
        cfg(true, "libp2p", NodeMode::Builtin, DEFAULT_LOCAL_URL)
    }

    fn local_cfg(url: &str) -> RtcConfig {
        cfg(true, "libp2p", NodeMode::Local, url)
    }

    /// A host whose built-in node runs; the flag keeps it alive.
    fn running() -> (NodeHost<Fake>, Arc<AtomicBool>) {
        let mut host = host();
        let actions = host.configure(builtin_cfg(), ALL, false);
        let [HostAction::StartBuiltin { generation, .. }] = actions[..] else {
            panic!("{actions:?}");
        };
        let alive = Arc::new(AtomicBool::new(true));
        let started = host.started(
            generation,
            Ok(Fake {
                args: args(),
                alive: alive.clone(),
            }),
        );
        assert!(matches!(
            &started[..],
            [HostAction::StartMonitor {
                interactive: false,
                ..
            }]
        ));
        (host, alive)
    }

    #[test]
    fn config_messages_are_checked() {
        let ok = r#"{"v":1,"op":"config","calls":true,"backend":"libp2p","node":"local","localUrl":"ws://127.0.0.1:7700/v3"}"#;
        assert_eq!(parse_config(ok), Some(local_cfg("ws://127.0.0.1:7700/v3")));
        // an invalid local URL is still a config: the host then reports the error
        let bad_url = ok.replace("ws://127.0.0.1:7700/v3", "http://evil");
        assert_eq!(
            parse_config(&bad_url).map(|c| c.local_url),
            Some("http://evil".into())
        );
        for bad in [
            ok.replace(r#""v":1"#, r#""v":2"#),
            ok.replace(r#""calls":true"#, r#""calls":"yes""#),
            ok.replace(r#""node":"local""#, r#""node":"remote""#),
            ok.replace(r#","localUrl":"ws://127.0.0.1:7700/v3""#, ""),
            ok.replace(
                r#""backend":"libp2p""#,
                r#""backend":"libp2p-but-far-too-long""#,
            ),
            format!(
                r#"{{"v":1,"op":"config","x":"{}"}}"#,
                "a".repeat(MAX_RTC_MESSAGE_BYTES)
            ),
            "not json".into(),
        ] {
            assert_eq!(parse_config(&bad), None, "{bad}");
        }
        assert_eq!(
            parse_request(r#"{"v":1,"op":"status"}"#),
            Some(PageRequest::Status)
        );
        assert_eq!(
            parse_request(r#"{"v":1,"op":"graph"}"#),
            Some(PageRequest::Graph)
        );
        assert_eq!(
            parse_request(r#"{"v":1,"op":"connect"}"#),
            Some(PageRequest::Connect)
        );
        assert_eq!(parse_request(r#"{"v":1,"op":"explode"}"#), None);
        assert_eq!(parse_request(r#"{"op":"status"}"#), None);
        assert_eq!(parse_config(r#"{"v":1,"op":"status"}"#), None);
    }

    #[test]
    fn only_calls_on_libp2p_and_built_in_want_the_built_in_node() {
        let table = [
            (builtin_cfg(), ALL, true),
            (cfg(false, "libp2p", NodeMode::Builtin, ""), ALL, false),
            (cfg(true, "auto", NodeMode::Builtin, ""), ALL, false),
            (cfg(true, "rust", NodeMode::Builtin, ""), ALL, false),
            (local_cfg(DEFAULT_LOCAL_URL), ALL, false),
            (builtin_cfg(), &["webview", "rust"][..], false),
        ];
        for (c, backends, want) in table {
            assert_eq!(c.wants_builtin(backends), want, "{c:?} {backends:?}");
            let mut h = host();
            let starts = h
                .configure(c.clone(), backends, false)
                .iter()
                .any(|a| matches!(a, HostAction::StartBuiltin { .. }));
            assert_eq!(starts, want, "{c:?}");
        }
        assert!(local_cfg(DEFAULT_LOCAL_URL).wants_local(ALL));
        assert!(!local_cfg(DEFAULT_LOCAL_URL).wants_local(&["rust"]));
    }

    #[test]
    fn the_same_config_keeps_the_node_and_a_dead_or_changed_one_restarts() {
        let (mut host, alive) = running();
        host.monitor_msg(
            host.monitor_id,
            MonitorMsg::Connected {
                peer_id: "P".into(),
                hint: "h".into(),
            },
        );
        assert!(host.configure(builtin_cfg(), ALL, false).is_empty());
        assert_eq!(host.readiness(), Readiness::Ready);

        alive.store(false, Ordering::Relaxed);
        let actions = host.configure(builtin_cfg(), ALL, false);
        assert!(
            matches!(
                &actions[..],
                [HostAction::StopMonitor, HostAction::StartBuiltin { .. }]
            ),
            "{actions:?}"
        );
        assert_eq!(host.readiness(), Readiness::Pending);

        // other flags than the running node's
        let (mut host, _alive) = running();
        host.args.push("--is-relay".into());
        let actions = host.configure(builtin_cfg(), ALL, false);
        assert!(actions.iter().any(|a| matches!(a, HostAction::StartBuiltin { args, .. } if args.contains(&"--is-relay".to_owned()))));
    }

    #[test]
    fn a_late_start_of_an_old_config_is_dropped() {
        let mut host = host();
        let [
            HostAction::StartBuiltin {
                generation: first, ..
            },
        ] = host.configure(builtin_cfg(), ALL, false)[..]
        else {
            panic!();
        };
        host.configure(cfg(false, "libp2p", NodeMode::Builtin, ""), ALL, false);
        let [
            HostAction::StartBuiltin {
                generation: second, ..
            },
        ] = host.configure(builtin_cfg(), ALL, false)[..]
        else {
            panic!();
        };
        assert_ne!(first, second);
        let alive = Arc::new(AtomicBool::new(true));
        assert!(
            host.started(
                first,
                Ok(Fake {
                    args: args(),
                    alive: alive.clone()
                })
            )
            .is_empty()
        );
        assert_eq!(host.readiness(), Readiness::Pending);
        host.progress(first, 5, Some(10));
        assert!(host.status_json(None)["download"].is_null());
        host.progress(second, 5, Some(10));
        assert_eq!(host.status_json(None)["state"], "downloading");
        host.started(second, Err("no network".into()));
        assert_eq!(host.readiness(), Readiness::Failed("no network".into()));
        assert_eq!(host.status_json(None)["error"], "no network");
    }

    #[test]
    fn stopping_waits_for_the_call() {
        let (mut host, _alive) = running();
        let off = cfg(false, "libp2p", NodeMode::Builtin, "");
        let actions = host.configure(off.clone(), ALL, true);
        assert!(actions.is_empty());
        assert_eq!(host.readiness(), Readiness::Ready, "kept for the call");
        let actions = host.call_ended(ALL);
        assert!(
            matches!(&actions[..], [HostAction::StopMonitor]),
            "{actions:?}"
        );
        assert_eq!(host.status_json(None)["state"], "off");
        assert!(host.access(Client::Window).is_none());
        assert!(host.call_ended(ALL).is_empty());

        // turned back on before the call ended: nothing stops
        let (mut host, _alive) = running();
        host.configure(off, ALL, true);
        assert!(host.configure(builtin_cfg(), ALL, true).is_empty());
        assert!(host.call_ended(ALL).is_empty());
        assert_eq!(host.readiness(), Readiness::Ready);
    }

    #[test]
    fn a_call_without_config_starts_the_built_in_node() {
        let mut host = host();
        let (actions, ready) = host.call_needs_node();
        assert!(matches!(&actions[..], [HostAction::StartBuiltin { .. }]));
        assert_eq!(ready, Readiness::Pending);
        let mut none = NodeHost::<Fake>::new(args(), GrantStore::load(None), false, true);
        let (actions, ready) = none.call_needs_node();
        assert!(actions.is_empty());
        assert!(matches!(ready, Readiness::Failed(e) if e.contains("no rtc-node build")));
    }

    #[test]
    fn a_radio_with_calls_off_starts_the_node_and_stops_it_after() {
        let mut host = host();
        let off = cfg(false, "libp2p", NodeMode::Builtin, "");
        assert!(host.configure(off, ALL, false).is_empty());
        let (actions, ready) = host.call_needs_node();
        let [HostAction::StartBuiltin { generation, .. }] = actions[..] else {
            panic!("{actions:?}");
        };
        assert_eq!(ready, Readiness::Pending);
        let alive = Arc::new(AtomicBool::new(true));
        host.started(
            generation,
            Ok(Fake {
                args: args(),
                alive,
            }),
        );
        assert_eq!(host.readiness(), Readiness::Ready);
        let actions = host.call_ended(ALL);
        assert!(
            matches!(&actions[..], [HostAction::StopMonitor]),
            "{actions:?}"
        );
        assert_eq!(host.status_json(None)["state"], "off");
        // calls on: the node stays
        let (mut host, _alive) = running();
        host.call_needs_node();
        assert!(host.call_ended(ALL).is_empty());
        assert_eq!(host.readiness(), Readiness::Ready);
    }

    #[test]
    fn radio_requests_are_checked_and_events_shaped() {
        use crate::radio::{Event, Request, Route};
        let peer = "12D3KooWAbcdefghijkmnopqrstuvwxyzABCDEFGHJKLMN";
        let ok = format!(r#"{{"v":1,"op":"radio","peer":"{peer}","hint":"","stream":"rts1.a"}}"#);
        assert_eq!(
            parse_request(&ok),
            Some(PageRequest::Radio(Request {
                peer: peer.into(),
                hint: String::new(),
                stream: "rts1.a".into()
            }))
        );
        assert_eq!(
            parse_request(r#"{"v":1,"op":"radio_alive"}"#),
            Some(PageRequest::RadioAlive)
        );
        assert_eq!(
            parse_request(r#"{"v":1,"op":"radio_stop"}"#),
            Some(PageRequest::RadioStop)
        );
        for bad in [
            ok.replace(r#""v":1"#, r#""v":2"#),
            ok.replace(peer, "0OIl"),
            ok.replace(r#","stream":"rts1.a""#, ""),
            ok.replace("rts1.a", r"rts1\u0000"),
            ok.replace("rts1.a", &"a".repeat(MAX_RTC_MESSAGE_BYTES)),
        ] {
            assert_eq!(parse_request(&bad), None, "{bad}");
        }
        assert_eq!(
            radio_json(&Event::Playing {
                route: Route::Relay
            }),
            Some(json!({"v":1,"ev":"radio","state":"playing","route":"relay","error":null}))
        );
        assert_eq!(
            radio_json(&Event::Error("x".repeat(300))).unwrap()["error"]
                .as_str()
                .map(str::len),
            Some(256)
        );
        assert_eq!(
            radio_json(&Event::Ended("idle".into())),
            Some(json!({"v":1,"ev":"radio","state":"ended","route":null,"error":"idle"}))
        );
        assert_eq!(
            radio_json(&Event::Audio(vec!["YQ==".into()])),
            Some(json!({"v":1,"ev":"radio_audio","p":["YQ=="]}))
        );
        assert_eq!(
            radio_json(&Event::Approval("http://127.0.0.1:1/a".into())),
            None
        );
        assert_eq!(radio_json(&Event::Token(None)), None);
    }

    #[test]
    fn access_is_the_built_in_token_or_the_local_grant() {
        let (host, _alive) = running();
        assert_eq!(
            host.access(Client::Native),
            Some(NodeAccess {
                url: "ws://127.0.0.1:4000/v3".into(),
                token: Some("node-secret".into()),
                local: false
            })
        );

        let mut host = host_with_grants();
        let actions = host.configure(local_cfg(DEFAULT_LOCAL_URL), ALL, false);
        assert!(
            host.status_json(None)["state"] == "approval",
            "no native grant yet"
        );
        assert!(actions.is_empty());
        assert_eq!(host.call_needs_node(), (vec![], Readiness::Ready));
        assert_eq!(
            host.access(Client::Window),
            Some(NodeAccess {
                url: DEFAULT_LOCAL_URL.into(),
                token: None,
                local: true
            })
        );
        host.store_grant(Client::Window, Some("win".into()));
        assert_eq!(
            host.access(Client::Window).unwrap().token.as_deref(),
            Some("win")
        );
        assert_eq!(host.access(Client::Native).unwrap().token, None);
        // the native engine's grant lets the monitor in
        let actions = host.store_grant(Client::Native, Some("nat".into()));
        assert!(matches!(
            &actions[..],
            [HostAction::StartMonitor { access, interactive: false, .. }] if access.token.as_deref() == Some("nat")
        ));
        host.store_grant(Client::Window, None);
        assert_eq!(host.access(Client::Window).unwrap().token, None);

        let mut host = host_with_grants();
        host.configure(local_cfg("ws://evil.example:7700/v3"), ALL, false);
        assert!(host.access(Client::Window).is_none());
        assert_eq!(
            host.call_needs_node().1,
            Readiness::Failed(INVALID_LOCAL_URL.into())
        );
        let status = host.status_json(None);
        assert_eq!(
            (status["state"].as_str(), status["error"].as_str()),
            (Some("error"), Some(INVALID_LOCAL_URL))
        );
        assert!(status["url"].is_null());
    }

    fn host_with_grants() -> NodeHost<Fake> {
        NodeHost::new(args(), GrantStore::load(None), true, false)
    }

    #[test]
    fn connect_asks_the_user_and_opens_only_the_node_s_own_page() {
        let mut host = host_with_grants();
        host.configure(local_cfg(DEFAULT_LOCAL_URL), ALL, false);
        let actions = host.connect();
        let [
            HostAction::StartMonitor {
                id,
                interactive: true,
                ..
            },
        ] = actions[..]
        else {
            panic!("{actions:?}");
        };
        assert!(host.connect().is_empty(), "already connecting");
        assert!(
            host.monitor_msg(
                id,
                MonitorMsg::Approval("http://evil.example/approve".into())
            )
            .is_empty()
        );
        assert!(
            host.monitor_msg(
                id,
                MonitorMsg::Approval("http://127.0.0.1:7701/approve/1".into())
            )
            .is_empty()
        );
        assert_eq!(
            host.monitor_msg(
                id,
                MonitorMsg::Approval("http://127.0.0.1:7700/approve/1".into())
            ),
            [HostAction::OpenApproval(
                "http://127.0.0.1:7700/approve/1".into()
            )]
        );
        host.monitor_msg(id, MonitorMsg::Token(Some("granted".into())));
        host.monitor_msg(
            id,
            MonitorMsg::Connected {
                peer_id: "P".into(),
                hint: "h".into(),
            },
        );
        let status = host.status_json(None);
        assert_eq!(status["state"], "running");
        assert_eq!(status["grant"], "token");
        assert_eq!(status["peerId"], "P");
        assert_eq!(
            host.access(Client::Native).unwrap().token.as_deref(),
            Some("granted")
        );
        // an old monitor's word counts for nothing
        assert!(
            host.monitor_msg(id - 1, MonitorMsg::Gone("x".into()))
                .is_empty()
        );
        assert_eq!(host.status_json(None)["state"], "running");
        assert_eq!(host.request_status(), Route::AskMonitor);
    }

    #[test]
    fn a_refused_stored_grant_is_dropped_without_asking() {
        let mut host = host_with_grants();
        host.grants
            .set(DEFAULT_LOCAL_URL, Client::Native, Some("old"));
        let actions = host.configure(local_cfg(DEFAULT_LOCAL_URL), ALL, false);
        let [
            HostAction::StartMonitor {
                id,
                interactive: false,
                ..
            },
        ] = actions[..]
        else {
            panic!("{actions:?}");
        };
        assert!(
            host.monitor_msg(id, MonitorMsg::NeedsApproval { rejected: true })
                .is_empty()
        );
        assert_eq!(host.grants.get(DEFAULT_LOCAL_URL, Client::Native), None);
        assert_eq!(host.status_json(None)["state"], "approval");
        assert_eq!(host.status_json(None)["grant"], "none");
    }

    #[test]
    fn shutting_down_drops_the_node() {
        let (mut host, _alive) = running();
        host.shutdown();
        assert!(host.access(Client::Native).is_none());
        assert_eq!(host.status_json(None)["state"], "off");
    }

    #[test]
    fn a_dead_built_in_node_is_started_again() {
        let (mut host, alive) = running();
        let id = host.monitor_id;
        alive.store(false, Ordering::Relaxed);
        let actions = host.monitor_msg(id, MonitorMsg::Gone("closed".into()));
        assert!(
            matches!(&actions[..], [HostAction::StartBuiltin { .. }]),
            "{actions:?}"
        );
    }

    #[test]
    fn urls_and_tokens_are_checked() {
        for good in [
            "ws://127.0.0.1:7700/v3",
            "ws://localhost:1/v3",
            "ws://[::1]:65535/v3",
        ] {
            assert!(is_local_node_url(good), "{good}");
        }
        for bad in [
            "wss://127.0.0.1:7700/v3",
            "http://127.0.0.1:7700/v3",
            "ws://127.0.0.1/v3",
            "ws://127.0.0.1:0/v3",
            "ws://127.0.0.1:65536/v3",
            "ws://127.0.0.1:+80/v3",
            "ws://127.0.0.1:7700/v1",
            "ws://127.0.0.1:7700/v3/",
            "ws://127.0.0.1:7700",
            "ws://127.0.0.1:7700/v3?token=x",
            "ws://127.0.0.1:7700/v3#x",
            "ws://user@127.0.0.1:7700/v3",
            "ws://127.0.0.2:7700/v3",
            "ws://192.168.1.2:7700/v3",
            "ws://evil.example:7700/v3",
            "ws://localhost.evil:7700/v3",
            "ws://[::2]:7700/v3",
            "ws://127.0.0.1:7700/v3\n",
            " ws://127.0.0.1:7700/v3",
            "",
        ] {
            assert!(!is_local_node_url(bad), "{bad:?}");
        }

        let node = "ws://127.0.0.1:7700/v3";
        assert!(is_approval_url("http://127.0.0.1:7700/approve/5f1c", node));
        for bad in [
            "https://127.0.0.1:7700/approve/1",
            "http://127.0.0.1:7701/approve/1",
            "http://localhost:7700/approve/1",
            "http://evil.example:7700/approve/1",
            "http://user@127.0.0.1:7700/approve/1",
            "http://127.0.0.1:7700/approve/1\u{7}",
            "http://127.0.0.1:7700",
            "javascript:alert(1)",
        ] {
            assert!(!is_approval_url(bad, node), "{bad:?}");
        }
        assert!(!is_approval_url(
            "http://127.0.0.1:7700/approve/1",
            "ws://evil:7700/v3"
        ));

        assert!(is_token("abc-DEF_123.~"));
        assert!(is_token(&"t".repeat(512)));
        for bad in ["", "a b", "tök", "a\nb", &"t".repeat(513)] {
            assert!(!is_token(bad), "{bad:?}");
        }
    }

    #[test]
    fn grants_survive_a_restart_and_can_be_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sub").join("rtc-node-grants.json");
        let mut store = GrantStore::load(Some(path.clone()));
        store.set(DEFAULT_LOCAL_URL, Client::Native, Some("n1"));
        store.set(DEFAULT_LOCAL_URL, Client::Window, Some("w1"));
        store.set("ws://evil.example:1/v3", Client::Native, Some("x"));
        store.set(DEFAULT_LOCAL_URL, Client::Window, Some("bad token"));
        let again = GrantStore::load(Some(path.clone()));
        assert_eq!(again.get(DEFAULT_LOCAL_URL, Client::Native), Some("n1"));
        assert_eq!(again.get(DEFAULT_LOCAL_URL, Client::Window), Some("w1"));
        assert_eq!(again.get("ws://evil.example:1/v3", Client::Native), None);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        store.set(DEFAULT_LOCAL_URL, Client::Native, None);
        store.set(DEFAULT_LOCAL_URL, Client::Window, None);
        let empty = GrantStore::load(Some(path.clone()));
        assert_eq!(empty.get(DEFAULT_LOCAL_URL, Client::Window), None);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{}");
        assert_eq!(
            std::fs::read_dir(path.parent().unwrap()).unwrap().count(),
            1,
            "no temp file left"
        );
        // a broken file is no grants
        std::fs::write(&path, "garbage").unwrap();
        assert_eq!(
            GrantStore::load(Some(path)).get(DEFAULT_LOCAL_URL, Client::Native),
            None
        );
    }

    #[test]
    fn status_follows_contract_3_and_never_carries_a_token() {
        let (mut host, _alive) = running();
        let id = host.monitor_id;
        host.monitor_msg(
            id,
            MonitorMsg::Connected {
                peer_id: "12D3P".into(),
                hint: "rtc1.h".into(),
            },
        );
        for i in 0..60 {
            host.monitor_msg(
                id,
                MonitorMsg::Event(i, json!({ "type": "connected", "n": i })),
            );
        }
        let report = MonitorReport {
            node_status: Some(json!({ "connections": [] })),
            addrs: Some(vec!["/ip4/1.2.3.4/udp/4001/quic-v1".into()]),
            sessions: Some(2),
            channels: Some(1),
        };
        let [HostAction::ToPage(status)] = &host.monitor_msg(id, MonitorMsg::Status(report))[..]
        else {
            panic!();
        };
        let keys: Vec<&str> = status
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        let mut want = vec![
            "v",
            "ev",
            "version",
            "os",
            "arch",
            "available",
            "wanted",
            "mode",
            "media",
            "state",
            "url",
            "download",
            "error",
            "peerId",
            "hint",
            "addrs",
            "sessions",
            "channels",
            "nodeStatus",
            "events",
            "grant",
        ];
        want.sort();
        let mut keys = keys;
        keys.sort();
        assert_eq!(keys, want);
        assert_eq!(status["ev"], "status");
        assert_eq!(status["state"], "running");
        assert_eq!(status["url"], "ws://127.0.0.1:4000/v3");
        assert_eq!(status["media"], "native");
        assert_eq!(status["grant"], "builtin");
        assert_eq!(status["addrs"][0], "/ip4/1.2.3.4/udp/4001/quic-v1");
        assert_eq!(status["sessions"], 2);
        let events = status["events"].as_array().unwrap();
        assert_eq!(events.len(), 50);
        assert_eq!(events[0]["at"], 59, "newest first");
        assert!(!status.to_string().contains("node-secret"));

        // local: a token is held, and still never shown
        let mut host = host_with_grants();
        host.grants
            .set(DEFAULT_LOCAL_URL, Client::Native, Some("local-secret"));
        host.configure(local_cfg(DEFAULT_LOCAL_URL), ALL, false);
        let big = MonitorReport {
            node_status: Some(json!({ "x": "a".repeat(MAX_NODE_STATUS_BYTES) })),
            addrs: Some(vec![]),
            sessions: Some(1),
            channels: Some(1),
        };
        let status = host.status_json(Some(&big));
        assert!(!status.to_string().contains("local-secret"));
        assert_eq!(status["grant"], "token");
        assert_eq!(status["media"], "window");
        assert!(status["nodeStatus"].is_null(), "over 64 KiB");
        assert!(
            status["addrs"].is_null() && status["sessions"].is_null(),
            "local: not from /admin"
        );
    }

    #[test]
    fn graphs_are_capped() {
        assert_eq!(
            graph_json(Ok("<svg/>".into())),
            json!({ "v": 1, "ev": "graph", "svg": "<svg/>" })
        );
        let big = graph_json(Ok("a".repeat(MAX_GRAPH_BYTES + 1)));
        assert!(big["svg"].is_null() && big["error"].is_string());
        assert_eq!(graph_json(Err("down".into()))["error"], "down");
        assert!(matches!(host().request_graph(), Route::Now(g) if g["svg"].is_null()));
    }

    fn collect(rx: &std::sync::mpsc::Receiver<MonitorMsg>) -> MonitorMsg {
        rx.recv_timeout(Duration::from_secs(10))
            .expect("no monitor message")
    }

    #[test]
    fn the_monitor_reports_identity_events_status_and_graph() {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap();
        let node = rt.block_on(FakeNode::start(Options::default()));
        let (tx, rx) = std::sync::mpsc::channel();
        let access = NodeAccess {
            url: node.url.clone(),
            token: Some("node-token".into()),
            local: false,
        };
        let monitor = Monitor::start(access, None, false, move |m| {
            let _ = tx.send(m);
        });
        assert_eq!(
            collect(&rx),
            MonitorMsg::Connected {
                peer_id: "12D3KooWFake1".into(),
                hint: "rtc1.12D3KooWFake1".into()
            }
        );
        assert_eq!(node.requests.lock().unwrap()[0]["scopes"]["status"], true);
        node.broadcast(json!({ "ev": "node", "event": { "type": "reserved" } }));
        assert!(
            matches!(collect(&rx), MonitorMsg::Event(at, e) if at > 0 && e["type"] == "reserved")
        );
        monitor.status();
        assert!(
            matches!(collect(&rx), MonitorMsg::Status(r) if r.node_status.is_some() && r.addrs.is_none())
        );
        monitor.graph();
        assert!(matches!(collect(&rx), MonitorMsg::Graph(Ok(svg)) if svg.starts_with("<svg")));
        drop(monitor);
        assert!(rx.recv_timeout(Duration::from_millis(500)).is_err());
    }

    #[test]
    fn a_monitor_not_asked_to_bother_the_user_gives_up_on_a_challenge() {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap();
        let node = rt.block_on(FakeNode::start(Options {
            plan: Plan::Challenge(Some("t".into())),
            ..Options::default()
        }));
        let (tx, rx) = std::sync::mpsc::channel();
        let access = NodeAccess {
            url: node.url.clone(),
            token: Some("old".into()),
            local: true,
        };
        let _quiet = Monitor::start(access.clone(), None, false, move |m| {
            let _ = tx.send(m);
        });
        assert_eq!(collect(&rx), MonitorMsg::NeedsApproval { rejected: true });

        let (tx, rx) = std::sync::mpsc::channel();
        let _asking = Monitor::start(access, None, true, move |m| {
            let _ = tx.send(m);
        });
        assert_eq!(collect(&rx), MonitorMsg::Token(None));
        assert_eq!(
            collect(&rx),
            MonitorMsg::Approval("http://127.0.0.1:1/approve/abc".into())
        );
        assert_eq!(collect(&rx), MonitorMsg::Token(Some("t".into())));
        assert!(matches!(collect(&rx), MonitorMsg::Connected { .. }));
    }
}
