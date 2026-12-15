//! The libp2p call backend's sidecar (TASK-084, TASK-092): `rtc-node` (free-network/libp2p-rtc, MIT), which the call
//! window (Windows) or the native engine (`call_libp2p.rs`) drives over its WebSocket, protocol v3. Ported from spore's
//! `rtc_node.rs`: downloaded on first use from the rolling `nightly` release and checked against the sha256 GitHub lists
//! for it (integrity only, not a pin: maintainer's choice), run on a free loopback port behind a random `--token`, and
//! killed with the app (Windows: a job object; Linux: `PR_SET_PDEATHSIG`; everywhere: Drop).

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::Value;
use sha2::{Digest, Sha256};

const RELEASE_API: &str =
    "https://api.github.com/repos/free-network/libp2p-rtc/releases/tags/nightly";
const DOWNLOAD_PREFIX: &str = "https://github.com/free-network/libp2p-rtc/releases/download/";
/// Only requests to GitHub's API carry the token; the asset download (`browser_download_url`) redirects to other hosts.
const GITHUB_API_PREFIX: &str = "https://api.github.com/";
/// A GitHub token for the release lookup (TASK-097: CI passes the workflow's read-only `GITHUB_TOKEN` under this name, as
/// anonymous lookups hit the API's rate limit). Plain `GITHUB_TOKEN` is never read, so a developer's shell token is never
/// picked up implicitly.
const GITHUB_TOKEN_ENV: &str = "RADICA_GITHUB_TOKEN";
/// The build is about 43 MB; anything far larger is refused.
const MAX_BINARY: u64 = 128 * 1024 * 1024;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(30);
const ADMIN_TIMEOUT: Duration = Duration::from_secs(5);
/// The most `admin_get` reads: `/admin` and the graph SVG are far smaller.
pub const MAX_ADMIN_BYTES: u64 = 2 * 1024 * 1024;

/// The nightly's build for `os`/`arch` (`std::env::consts`), spore's table. None: no build, so no libp2p backend.
pub fn asset_name(os: &str, arch: &str) -> Option<&'static str> {
    match (os, arch) {
        ("linux", "x86_64") => Some("rtc-node-linux-x86_64"),
        ("linux", "aarch64") => Some("rtc-node-linux-aarch64"),
        ("macos", "aarch64") => Some("rtc-node-macos-aarch64"),
        ("windows", "x86_64") => Some("rtc-node-windows-x86_64.exe"),
        _ => None,
    }
}

/// The build for this machine.
pub fn this_asset() -> Option<&'static str> {
    asset_name(std::env::consts::OS, std::env::consts::ARCH)
}

/// A running `rtc-node`. Dropping it kills the process; if the app dies first, the job object (Windows) or the parent
/// death signal (Linux) does.
pub struct Node {
    child: Child,
    /// The node's WebSocket, `ws://127.0.0.1:<port>/v3`, without the token.
    pub url: String,
    /// Its `--token`, which grants everything (PROTOCOL.md *Version 3*). Never shown to the page.
    pub token: String,
    /// Base of its admin API, `http://127.0.0.1:<port>`.
    pub admin: String,
    /// The flags it was started with, without port and token: a restart is due when they change.
    pub args: Vec<String>,
    #[cfg(windows)]
    _job: std::os::windows::io::OwnedHandle,
}

impl Node {
    /// Whether the process is still running.
    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for Node {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// A job that kills `child` when its last handle closes, which the OS does for us however the app ends.
#[cfg(windows)]
fn job_holding(child: &Child) -> std::io::Result<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };
    // SAFETY: the handle is new and ours (OwnedHandle closes it), `info` is a plain C struct of the size passed, and
    // `child`'s handle is open while we borrow it.
    unsafe {
        let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if raw.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(raw);
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let set = SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            (&raw const info).cast(),
            size_of_val(&info) as u32,
        );
        if set == 0 || AssignProcessToJobObject(raw, child.as_raw_handle()) == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(job)
    }
}

/// Linux: the child gets SIGKILL when the thread that forked it ends (`PR_SET_PDEATHSIG` follows the thread, not the
/// process). So every child is forked by one thread that lives as long as the app, and dies only with it.
#[cfg(target_os = "linux")]
fn spawn_tied(mut command: Command) -> std::io::Result<Child> {
    use std::os::unix::process::CommandExt;
    use std::sync::mpsc::{Sender, channel};
    use std::sync::{Mutex, OnceLock};

    type Job = (Command, Sender<std::io::Result<Child>>);
    static SPAWNER: OnceLock<Mutex<Sender<Job>>> = OnceLock::new();

    let parent = std::process::id();
    // SAFETY: only async-signal-safe calls (prctl, getppid) run between fork and exec.
    unsafe {
        command.pre_exec(move || {
            if libc::prctl(
                libc::PR_SET_PDEATHSIG,
                libc::SIGKILL as libc::c_ulong,
                0,
                0,
                0,
            ) != 0
            {
                return Err(std::io::Error::last_os_error());
            }
            // the app died between fork and prctl: nobody would kill us
            if libc::getppid() as u32 != parent {
                return Err(std::io::Error::other("the app is gone"));
            }
            Ok(())
        });
    }
    let spawner = SPAWNER.get_or_init(|| {
        let (jobs, queue) = channel::<Job>();
        std::thread::Builder::new()
            .name("rtc-node spawner".into())
            .spawn(move || {
                for (mut command, reply) in queue {
                    let _ = reply.send(command.spawn());
                }
            })
            .expect("a thread for spawning rtc-node");
        Mutex::new(jobs)
    });
    let (reply, result) = channel();
    spawner
        .lock()
        .map_err(|_| std::io::Error::other("the spawner is gone"))?
        .send((command, reply))
        .map_err(|_| std::io::Error::other("the spawner is gone"))?;
    result
        .recv()
        .map_err(|_| std::io::Error::other("the spawner is gone"))?
}

#[cfg(not(target_os = "linux"))]
fn spawn_tied(mut command: Command) -> std::io::Result<Child> {
    command.spawn()
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(60))
        // GitHub's API refuses requests without a User-Agent.
        .user_agent("radica")
        .build()
}

/// The download URL and hex sha256 of `asset`, from GitHub's description of the release.
pub fn parse_release(release: &Value, asset: &str) -> Result<(String, String), String> {
    let found = release["assets"]
        .as_array()
        .and_then(|a| a.iter().find(|a| a["name"] == asset))
        .ok_or_else(|| format!("the nightly release has no {asset}"))?;
    let sha256 = found["digest"]
        .as_str()
        .and_then(|d| d.strip_prefix("sha256:"))
        .filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(|| format!("the nightly release lists no sha256 for {asset}"))?;
    let url = found["browser_download_url"]
        .as_str()
        .filter(|u| u.starts_with(DOWNLOAD_PREFIX))
        .ok_or("the nightly release points outside its repository")?;
    Ok((url.to_owned(), sha256.to_ascii_lowercase()))
}

/// The `Authorization` header value for a request to `url`: `Bearer <token>` when `token` is set and non-empty and `url`
/// is GitHub's API, else None (anonymous; never for downloads or any other host).
pub fn github_auth(url: &str, token: Option<&str>) -> Option<String> {
    let token = token.map(str::trim).filter(|t| !t.is_empty())?;
    url.starts_with(GITHUB_API_PREFIX).then(|| format!("Bearer {token}"))
}

fn latest(asset: &str) -> Result<(String, String), String> {
    let token = std::env::var(GITHUB_TOKEN_ENV).ok();
    let mut request = agent().get(RELEASE_API).timeout(Duration::from_secs(15));
    if let Some(auth) = github_auth(RELEASE_API, token.as_deref()) {
        // ureq 2 drops `authorization` on redirects by default (`RedirectAuthHeaders::Never`)
        request = request.set("Authorization", &auth);
    }
    // the error text names the URL and status only (ureq never prints request headers)
    let response = request.call().map_err(|e| e.to_string())?;
    let release = serde_json::from_reader(response.into_reader().take(1024 * 1024))
        .map_err(|e| e.to_string())?;
    parse_release(&release, asset)
}

fn download(url: &str, progress: &mut dyn FnMut(u64, Option<u64>)) -> Result<Vec<u8>, String> {
    let response = agent().get(url).call().map_err(|e| e.to_string())?;
    let total = response
        .header("content-length")
        .and_then(|v| v.parse::<u64>().ok());
    let mut reader = response.into_reader().take(MAX_BINARY + 1);
    let mut bytes = Vec::new();
    let mut chunk = vec![0; 256 * 1024];
    let mut told = Instant::now();
    loop {
        let n = reader.read(&mut chunk).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        bytes.extend_from_slice(&chunk[..n]);
        if told.elapsed() > Duration::from_millis(250) {
            told = Instant::now();
            progress(bytes.len() as u64, total);
        }
    }
    if bytes.len() as u64 > MAX_BINARY {
        return Err("the download is far larger than rtc-node".into());
    }
    Ok(bytes)
}

/// Put `bytes` at `dest` only if they are the build the release lists: written aside, made executable, then renamed
/// into place.
fn install(dest: &Path, bytes: &[u8], sha256: &str) -> Result<(), String> {
    let got = hex::encode(Sha256::digest(bytes));
    if got != sha256 {
        return Err(format!(
            "the downloaded rtc-node has sha256 {got}, but the release lists {sha256}"
        ));
    }
    let dir = dest.parent().ok_or("bad rtc-node path")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(bytes).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tmp.as_file()
            .set_permissions(std::fs::Permissions::from_mode(0o755))
            .map_err(|e| e.to_string())?;
    }
    // closed before the rename: Windows will not run a file still open for writing
    tmp.into_temp_path()
        .persist(dest)
        .map_err(|e| e.to_string())
}

/// The binary to run: the latest nightly, downloaded when it differs. With GitHub out of reach (offline, rate limit)
/// the one already installed, which was checked when it was.
fn ensure_binary(
    dir: &Path,
    asset: &str,
    progress: &mut dyn FnMut(u64, Option<u64>),
) -> Result<PathBuf, String> {
    let bin = dir.join(asset);
    match latest(asset) {
        Ok((url, sha256)) => {
            let current = std::fs::read(&bin).map(|b| hex::encode(Sha256::digest(b)));
            if current.ok().as_deref() != Some(sha256.as_str()) {
                install(&bin, &download(&url, progress)?, &sha256)?;
            }
        }
        Err(e) if bin.exists() => {
            eprintln!(
                "Radica: could not check for an rtc-node update ({e}); using the one we have"
            );
        }
        Err(e) => return Err(format!("downloading rtc-node failed: {e}")),
    }
    Ok(bin)
}

/// The flags, without `--ws-listen` and `--token` (which change every start). `--allow-origin` only matters to v1/v2
/// sessions; v3 (what Radica speaks) ignores it, so it stays for older call windows and is harmless.
pub fn node_args(state_dir: &Path, origin: &str) -> Vec<String> {
    vec![
        "--state-dir".into(),
        state_dir.display().to_string(),
        "--allow-origin".into(),
        origin.trim_end_matches('/').into(),
        // Only Radica's sha256-checked download may change the binary, and no crash report may leak the user's IP.
        "--auto-update".into(),
        "false".into(),
        "--crash-reports".into(),
        "false".into(),
    ]
}

pub(crate) fn random_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(hex::encode(bytes))
}

/// Download `rtc-node` if needed and start it with `args` (see [`node_args`]). Blocking: run it off the event loop.
/// `progress` hears the bytes of a download.
pub fn start(
    bin_dir: &Path,
    state_dir: &Path,
    args: Vec<String>,
    progress: &mut dyn FnMut(u64, Option<u64>),
) -> Result<Node, String> {
    let asset = this_asset().ok_or_else(|| {
        format!(
            "there is no rtc-node build for {}/{}",
            std::env::consts::OS,
            std::env::consts::ARCH
        )
    })?;
    let bin = ensure_binary(bin_dir, asset, progress)?;
    std::fs::create_dir_all(state_dir).map_err(|e| e.to_string())?;
    // a free port: the OS picks one, we release it and hand it to the node
    let listen = TcpListener::bind("127.0.0.1:0")
        .and_then(|l| l.local_addr())
        .map_err(|e| e.to_string())?;
    let token = random_token()?;
    let log_path = state_dir.join("rtc-node.log");
    let log = std::fs::File::create(&log_path).map_err(|e| e.to_string())?;
    let mut command = Command::new(&bin);
    command
        .args(&args)
        .args(["--ws-listen", &listen.to_string(), "--token", &token])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(log);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let child = spawn_tied(command).map_err(|e| format!("starting rtc-node failed: {e}"))?;
    #[cfg(windows)]
    let mut child = child;
    #[cfg(windows)]
    let job = match job_holding(&child) {
        Ok(job) => job,
        Err(e) => {
            let _ = child.kill();
            return Err(format!("could not tie rtc-node to the app: {e}"));
        }
    };
    let mut node = Node {
        child,
        url: format!("ws://{listen}/v3"),
        token,
        admin: format!("http://{listen}"),
        args,
        #[cfg(windows)]
        _job: job,
    };
    wait_ready(&mut node, listen, &log_path)?;
    Ok(node)
}

/// Ready once the WebSocket port accepts connections.
fn wait_ready(node: &mut Node, listen: SocketAddr, log_path: &Path) -> Result<(), String> {
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    loop {
        if let Some(status) = node.child.try_wait().map_err(|e| e.to_string())? {
            return Err(format!(
                "rtc-node exited ({status}), see {}",
                log_path.display()
            ));
        }
        if TcpStream::connect_timeout(&listen, Duration::from_millis(200)).is_ok() {
            return Ok(());
        }
        if Instant::now() > deadline {
            return Err(format!("rtc-node did not open {listen} in time"));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// GET `path` from the admin API at `admin` (a [`Node::admin`]). Loopback needs no admin token; no proxy, which could
/// not reach our loopback. At most [`MAX_ADMIN_BYTES`]. Blocking.
pub fn admin_get_at(admin: &str, path: &str) -> Result<String, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(ADMIN_TIMEOUT)
        .user_agent("radica")
        .build();
    let response = agent
        .get(&format!("{admin}{path}"))
        .call()
        .map_err(|e| e.to_string())?;
    let mut body = String::new();
    response
        .into_reader()
        .take(MAX_ADMIN_BYTES + 1)
        .read_to_string(&mut body)
        .map_err(|e| e.to_string())?;
    if body.len() as u64 > MAX_ADMIN_BYTES {
        return Err(format!("rtc-node's {path} is larger than 2 MiB"));
    }
    Ok(body)
}

/// GET `path` from `node`'s admin API.
pub fn admin_get(node: &Node, path: &str) -> Result<String, String> {
    admin_get_at(&node.admin, path)
}

/// From `GET /admin`: the multiaddrs, and the counts of sessions and open channels. Each None when missing.
pub fn parse_admin(admin: &Value) -> (Option<Vec<String>>, Option<u64>, Option<u64>) {
    let addrs = admin["addrs"].as_array().map(|a| {
        a.iter()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect()
    });
    (
        addrs,
        admin["sessions"].as_u64(),
        admin["channels"].as_u64(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ASSETS: [&str; 4] = [
        "rtc-node-linux-x86_64",
        "rtc-node-linux-aarch64",
        "rtc-node-macos-aarch64",
        "rtc-node-windows-x86_64.exe",
    ];

    fn release(asset: &str, digest: &str, url: &str) -> Value {
        json!({ "assets": [
            { "name": "rtc-node-other", "digest": format!("sha256:{}", "b".repeat(64)),
              "browser_download_url": format!("{DOWNLOAD_PREFIX}nightly/rtc-node-other") },
            { "name": asset, "digest": digest, "browser_download_url": url },
        ] })
    }

    #[test]
    fn the_github_token_goes_to_the_api_only() {
        let download = format!("{DOWNLOAD_PREFIX}nightly/rtc-node-linux-x86_64");
        assert_eq!(github_auth(RELEASE_API, Some("t0k")), Some("Bearer t0k".to_owned()));
        assert_eq!(github_auth(&download, Some("t0k")), None);
        assert_eq!(github_auth("https://objects.githubusercontent.com/x", Some("t0k")), None);
        assert_eq!(github_auth("https://api.github.com.evil.example/x", Some("t0k")), None);
        assert_eq!(github_auth("http://api.github.com/x", Some("t0k")), None);
        assert_eq!(github_auth(RELEASE_API, Some("")), None);
        assert_eq!(github_auth(RELEASE_API, Some("  ")), None);
        assert_eq!(github_auth(RELEASE_API, None), None);
    }

    #[test]
    fn each_desktop_has_its_build_and_others_none() {
        assert_eq!(asset_name("linux", "x86_64"), Some(ASSETS[0]));
        assert_eq!(asset_name("linux", "aarch64"), Some(ASSETS[1]));
        assert_eq!(asset_name("macos", "aarch64"), Some(ASSETS[2]));
        assert_eq!(asset_name("windows", "x86_64"), Some(ASSETS[3]));
        for (os, arch) in [
            ("macos", "x86_64"),
            ("windows", "aarch64"),
            ("windows", "x86"),
            ("linux", "arm"),
            ("android", "aarch64"),
            ("freebsd", "x86_64"),
            ("", ""),
        ] {
            assert_eq!(asset_name(os, arch), None, "{os}/{arch}");
        }
        assert_eq!(
            this_asset(),
            asset_name(std::env::consts::OS, std::env::consts::ARCH)
        );
    }

    #[test]
    fn the_release_must_list_a_digest_and_stay_in_its_repository() {
        for asset in ASSETS {
            let url = format!("{DOWNLOAD_PREFIX}nightly/{asset}");
            let digest = format!("sha256:{}", "A".repeat(64));
            assert_eq!(
                parse_release(&release(asset, &digest, &url), asset),
                Ok((url.clone(), "a".repeat(64)))
            );
            assert!(parse_release(&release(asset, "md5:ab", &url), asset).is_err());
            assert!(parse_release(&release(asset, "sha256:ab", &url), asset).is_err());
            assert!(
                parse_release(
                    &release(asset, &digest, "https://evil.example/rtc-node"),
                    asset
                )
                .is_err()
            );
            assert!(parse_release(&json!({ "assets": [] }), asset).is_err());
            // another platform's build is not ours
            let other = if asset == ASSETS[0] {
                ASSETS[1]
            } else {
                ASSETS[0]
            };
            assert!(parse_release(&release(other, &digest, &url), asset).is_err());
        }
    }

    #[test]
    fn only_the_listed_bytes_are_installed() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("sub").join(ASSETS[0]);
        let sha256 = hex::encode(Sha256::digest(b"node"));
        assert!(install(&dest, b"other", &sha256).is_err());
        assert!(!dest.exists());
        install(&dest, b"node", &sha256).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"node");
        assert_eq!(
            std::fs::read_dir(dest.parent().unwrap()).unwrap().count(),
            1
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_installed_build_is_executable() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join(ASSETS[0]);
        install(&dest, b"node", &hex::encode(Sha256::digest(b"node"))).unwrap();
        let mode = std::fs::metadata(&dest).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o755);
    }

    #[test]
    fn the_flags_keep_updates_and_crash_reports_off_and_carry_no_token() {
        let args = node_args(Path::new("state"), "https://radica.localhost/");
        assert_eq!(
            args,
            [
                "--state-dir",
                "state",
                "--allow-origin",
                "https://radica.localhost",
                "--auto-update",
                "false",
                "--crash-reports",
                "false"
            ]
        );
        assert!(!args.iter().any(|a| a == "--token" || a == "--ws-listen"));
        let token = random_token().unwrap();
        assert_eq!(token.len(), 64);
        assert_ne!(token, random_token().unwrap());
    }

    #[test]
    fn admin_gives_addrs_and_counts() {
        let admin = json!({
            "version": "abc", "status": {"connections": []},
            "addrs": ["/ip4/127.0.0.1/udp/4001/quic-v1", "/ip4/1.2.3.4/tcp/4001", 7],
            "hint": "rtc1.x", "sessions": 2, "channels": 5, "grants": []
        });
        assert_eq!(
            parse_admin(&admin),
            (
                Some(vec![
                    "/ip4/127.0.0.1/udp/4001/quic-v1".to_owned(),
                    "/ip4/1.2.3.4/tcp/4001".to_owned()
                ]),
                Some(2),
                Some(5)
            )
        );
        assert_eq!(parse_admin(&json!({})), (None, None, None));
    }

    #[test]
    fn admin_get_reads_a_loopback_page_and_refuses_huge_ones() {
        use std::io::BufRead;
        let serve = |body: Vec<u8>| {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            std::thread::spawn(move || {
                let (mut s, _) = listener.accept().unwrap();
                let mut reader = std::io::BufReader::new(s.try_clone().unwrap());
                let mut line = String::new();
                while reader.read_line(&mut line).is_ok_and(|n| n > 2) {
                    line.clear();
                }
                let head = format!(
                    "HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                    body.len()
                );
                let _ = s.write_all(head.as_bytes());
                let _ = s.write_all(&body);
            });
            base
        };
        let base = serve(b"{\"addrs\":[]}".to_vec());
        assert_eq!(admin_get_at(&base, "/admin").unwrap(), "{\"addrs\":[]}");
        let base = serve(vec![b'a'; MAX_ADMIN_BYTES as usize + 10]);
        assert!(admin_get_at(&base, "/admin/graph.svg").is_err());
    }

    /// The child forked on the spawner thread dies with the app, not with the thread that asked for it.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_tied_child_outlives_the_thread_that_started_it() {
        let mut child = std::thread::spawn(|| {
            let mut c = Command::new("sleep");
            c.arg("30").stdout(Stdio::null());
            spawn_tied(c).unwrap()
        })
        .join()
        .unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert!(
            child.try_wait().unwrap().is_none(),
            "killed with its thread"
        );
        child.kill().unwrap();
        child.wait().unwrap();
    }

    /// No orphan: closing the job (what the OS does when the app dies) ends the child.
    #[cfg(windows)]
    #[test]
    fn closing_the_job_ends_the_child() {
        let mut child = Command::new("ping")
            .args(["-n", "60", "127.0.0.1"])
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let job = job_holding(&child).unwrap();
        assert!(child.try_wait().unwrap().is_none());
        drop(job);
        let deadline = Instant::now() + Duration::from_secs(5);
        while child.try_wait().unwrap().is_none() {
            assert!(Instant::now() < deadline, "the child outlived its job");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}
