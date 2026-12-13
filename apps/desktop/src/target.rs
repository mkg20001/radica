//! Which Radica web the desktop opens, and on which node. Normally the published contract on the user's node at
//! 127.0.0.1:7509 ([`WebTarget::published`]). The local testnet (TASK-093) points the app at another contract on another
//! loopback port with `RADICA_WEB_URL`, and then the app keeps its profile apart (`-testnet` names, or
//! `RADICA_PROFILE_DIR`) and never installs or starts a Freenet node. Pure: `web.rs` reads the environment once.

use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::host::NodeProbe;

/// Radica web, as the user's node serves it.
pub const RADICA_KEY: &str = "Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw";
/// Viso, Radica's sign-in app, on the same node.
pub const VISO_KEY: &str = "GzHy3jnEtj26EoGqMsBpoawcY378hK9kp91rTcNYiAac";
const PUBLISHED_HOST_PORT: &str = "127.0.0.1:7509";

/// How long an unmanaged (testnet) node may take to answer before the app gives up.
pub const UNMANAGED_DEADLINE: Duration = Duration::from_secs(30);

/// Where the app's Radica web lives, and what goes with it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WebTarget {
    /// The page to load, ending in `/`.
    pub url: String,
    /// `127.0.0.1:<port>` or `localhost:<port>`, as given.
    pub host_port: String,
    /// The port of `host_port`.
    pub port: u16,
    /// Radica web's contract key.
    pub key: String,
    /// Set by `RADICA_WEB_URL`: a separate profile, no node management.
    pub testnet: bool,
    /// The Viso contract on the same node the page may navigate to, if any.
    pub viso_key: Option<String>,
    /// Root for the profile in testnet mode (`RADICA_PROFILE_DIR`).
    pub profile_dir: Option<PathBuf>,
    /// A second (third, …) app on the same testnet (`RADICA_TESTNET_INSTANCE`, `[a-z0-9]{1,8}`): marks the title and
    /// gives the page its own identity delegate instance (`ui/src/delegate.ts`), so two apps on one node sign in as
    /// two people. Only in testnet mode.
    pub instance: Option<String>,
    /// Run by the headless harness (`RADICA_HARNESS=1`, TASK-093): the webviews get WebKitGTK's mock camera and
    /// microphone instead of the real ones. Only in testnet mode; never set in a normal run.
    pub harness: bool,
}

/// One step of waiting for a node the app does not manage.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Step {
    Open,
    Wait,
    Fail(String),
}

fn is_base58(c: char) -> bool {
    c.is_ascii_alphanumeric() && !matches!(c, '0' | 'O' | 'I' | 'l')
}

fn refusal(name: &str, value: &str) -> String {
    format!("Radica: {name} must be http://127.0.0.1:<port>/v1/contract/web/<key>/ (got {value:?})")
}

/// `(host_port, key)` of a contract URL on a loopback node: `http://127.0.0.1:<port>/v1/contract/web/<key>/` or the
/// same on `localhost`, the trailing `/` optional. Anything else (https, another host, no or a zero port, userinfo, a
/// query, a fragment, another path, a key that is not base58 of 32 to 64 characters) is refused with the message the
/// app prints.
pub fn parse_web_url(url: &str) -> Result<(String, String), String> {
    parse(url).ok_or_else(|| refusal("RADICA_WEB_URL", url))
}

fn parse(url: &str) -> Option<(String, String)> {
    let rest = url.strip_prefix("http://")?;
    let (authority, path) = rest.split_at(rest.find('/')?);
    let (host, port) = authority.split_once(':')?;
    if !matches!(host, "127.0.0.1" | "localhost") {
        return None;
    }
    let port_num: u16 = port.parse().ok()?;
    // digits only, no sign or leading zero, and not 0
    if port_num == 0 || port_num.to_string() != port {
        return None;
    }
    let key = path.strip_prefix("/v1/contract/web/")?;
    let key = key.strip_suffix('/').unwrap_or(key);
    if !(32..=64).contains(&key.len()) || !key.chars().all(is_base58) {
        return None;
    }
    Some((authority.to_string(), key.to_string()))
}

/// A testnet instance name: 1 to 8 of `a-z`, `0-9`.
pub fn is_instance_name(s: &str) -> bool {
    (1..=8).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

fn port_of(host_port: &str) -> u16 {
    host_port
        .rsplit_once(':')
        .and_then(|(_, p)| p.parse().ok())
        .unwrap_or(0)
}

impl WebTarget {
    /// The published Radica on the user's node: what the app opens without `RADICA_WEB_URL`.
    pub fn published() -> Self {
        WebTarget {
            url: format!("http://{PUBLISHED_HOST_PORT}/v1/contract/web/{RADICA_KEY}/"),
            host_port: PUBLISHED_HOST_PORT.to_string(),
            port: port_of(PUBLISHED_HOST_PORT),
            key: RADICA_KEY.to_string(),
            testnet: false,
            viso_key: Some(VISO_KEY.to_string()),
            profile_dir: None,
            instance: None,
            harness: false,
        }
    }

    /// The target for these variables' values (`None`: unset). Without `web`, the others are ignored and the target is
    /// [`published`](Self::published). A value that is set but malformed is an error, never a fallback to the real node.
    pub fn from_vars(
        web: Option<&str>,
        viso: Option<&str>,
        profile: Option<&str>,
        instance: Option<&str>,
    ) -> Result<Self, String> {
        let Some(web) = web else {
            return Ok(Self::published());
        };
        let (host_port, key) = parse_web_url(web)?;
        let viso_key = match viso {
            None => None,
            Some(v) => match parse(v) {
                Some((hp, k)) if hp == host_port => Some(k),
                _ => return Err(refusal("RADICA_TESTNET_VISO_URL", v)),
            },
        };
        let profile_dir = match profile {
            None => None,
            Some(p) if Path::new(p).is_absolute() => Some(PathBuf::from(p)),
            Some(p) => return Err(format!("Radica: RADICA_PROFILE_DIR must be an absolute path (got {p:?})")),
        };
        let instance = match instance {
            None => None,
            Some(i) if is_instance_name(i) => Some(i.to_string()),
            Some(i) => return Err(format!("Radica: RADICA_TESTNET_INSTANCE must be 1 to 8 of a-z, 0-9 (got {i:?})")),
        };
        Ok(WebTarget {
            url: format!("http://{host_port}/v1/contract/web/{key}/"),
            port: port_of(&host_port),
            host_port,
            key,
            testnet: true,
            viso_key,
            profile_dir,
            instance,
            harness: false,
        })
    }

    /// This target with `RADICA_HARNESS`'s value (`None`: unset) applied: harness mode only for exactly `"1"`, and only
    /// in testnet mode (the published target ignores it, like every other override variable).
    pub fn with_harness(mut self, harness: Option<&str>) -> Self {
        self.harness = self.testnet && harness == Some("1");
        self
    }

    /// Whether the webviews use WebKitGTK's mock capture devices (`enable-mock-capture-devices`) instead of the real
    /// camera and microphone: in harness mode, which exists only on a testnet.
    pub fn mock_capture(&self) -> bool {
        self.testnet && self.harness
    }

    /// [`from_vars`](Self::from_vars) on `RADICA_WEB_URL`, `RADICA_TESTNET_VISO_URL`, `RADICA_PROFILE_DIR` and
    /// `RADICA_TESTNET_INSTANCE`, then [`with_harness`](Self::with_harness) on `RADICA_HARNESS`.
    pub fn from_env() -> Result<Self, String> {
        let var = |name: &str| match std::env::var(name) {
            Ok(v) => Some(v),
            Err(std::env::VarError::NotPresent) => None,
            Err(std::env::VarError::NotUnicode(v)) => Some(v.to_string_lossy().into_owned()),
        };
        let (web, viso, profile) = (var("RADICA_WEB_URL"), var("RADICA_TESTNET_VISO_URL"), var("RADICA_PROFILE_DIR"));
        let instance = var("RADICA_TESTNET_INSTANCE");
        let harness = var("RADICA_HARNESS");
        Self::from_vars(web.as_deref(), viso.as_deref(), profile.as_deref(), instance.as_deref())
            .map(|t| t.with_harness(harness.as_deref()))
    }

    /// The node's `/v1/version` endpoint.
    pub fn version_url(&self) -> String {
        format!("http://{}/v1/version", self.host_port)
    }

    /// `url` is in the web contract `key` on this target's port, on `127.0.0.1` or `localhost`: the contract's root,
    /// or anything after it that starts with `/`, `?` or `#` (so a longer key does not match).
    pub fn is_contract_prefix(&self, url: &str, key: &str) -> bool {
        ["127.0.0.1", "localhost"].iter().any(|host| {
            let base = format!("http://{host}:{}/v1/contract/web/{key}", self.port);
            url.strip_prefix(&base)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(['/', '?', '#']))
        })
    }

    /// Radica's own page: its contract here, or the web built into the app (`bundled_origin`).
    pub fn is_radica_url(&self, url: &str, bundled_origin: &str) -> bool {
        self.is_contract_prefix(url, &self.key) || url.starts_with(bundled_origin)
    }

    /// Where the main window may go: Radica, this target's Viso, and blank or inline pages.
    pub fn is_allowed_nav(&self, url: &str, bundled_origin: &str) -> bool {
        self.is_radica_url(url, bundled_origin)
            || self.viso_key.as_deref().is_some_and(|k| self.is_contract_prefix(url, k))
            || url == "about:blank"
            || url.starts_with("data:text/html")
    }

    /// The JavaScript regex (source) the native bridge checks `location.href` against: this target's Radica, then
    /// the bundled web on either platform's origin.
    pub fn storage_regex(&self) -> String {
        format!(
            r"^(?:http:\/\/(?:127\.0\.0\.1|localhost):{}\/v1\/contract\/web\/{}(?:[/?#]|$)|https:\/\/radica\.localhost\/|radica:\/\/localhost\/)",
            self.port, self.key
        )
    }

    /// Whether the app may join the LAN mesh (UDP 47509, `mesh.rs`). Not on a testnet: its identities must never
    /// exchange packets with real Radica apps on the network.
    pub fn lan_mesh(&self) -> bool {
        !self.testnet
    }

    /// Appended to profile folder and file names: `""` normally, `"-testnet"` on a testnet.
    pub fn suffix(&self) -> &'static str {
        if self.testnet { "-testnet" } else { "" }
    }

    /// A window title: `base`, marked on a testnet, with the instance (upper-cased) if any: "Radica (testnet B)".
    pub fn title(&self, base: &str) -> String {
        match (self.testnet, &self.instance) {
            (false, _) => base.to_string(),
            (true, None) => format!("{base} (testnet)"),
            (true, Some(i)) => format!("{base} (testnet {})", i.to_uppercase()),
        }
    }

    /// The folder the profile lives under: `RADICA_PROFILE_DIR` if given, else `default` (the app's data folder).
    pub fn data_root(&self, default: Option<&Path>) -> Option<PathBuf> {
        self.profile_dir.clone().or_else(|| default.map(Path::to_path_buf))
    }

    /// The message for a node that does not answer within [`UNMANAGED_DEADLINE`].
    pub fn no_node_message(&self) -> String {
        format!(
            "No testnet node answers at {}. Start it with `npm run testnet`, then try again.",
            self.host_port
        )
    }

    /// What to do after probing a node the app does not manage, `waited` after the first probe.
    pub fn unmanaged_step(&self, probe: &NodeProbe, waited: Duration) -> Step {
        match probe {
            NodeProbe::Running { .. } => Step::Open,
            NodeProbe::Outdated { running, minimum } => Step::Fail(outdated_message(running.as_deref(), minimum)),
            NodeProbe::InstalledNotRunning | NodeProbe::NotInstalled if waited >= UNMANAGED_DEADLINE => {
                Step::Fail(self.no_node_message())
            }
            NodeProbe::InstalledNotRunning | NodeProbe::NotInstalled => Step::Wait,
        }
    }
}

/// The message for a node older than Radica supports.
pub fn outdated_message(running: Option<&str>, minimum: &str) -> String {
    format!(
        "Your Freenet node ({}) is older than Radica needs ({minimum}). Update Freenet and try again.",
        running.unwrap_or("an old version")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw";
    const MOCK: &str = "9vXoQh3pG8sKcYd7wLmNaBtRfE2uJzH5qWxC4yUiVkPo";
    const BUNDLED: &str = "radica://localhost/";

    fn testnet(viso: Option<&str>) -> WebTarget {
        WebTarget::from_vars(Some(&format!("http://127.0.0.1:7510/v1/contract/web/{KEY}/")), viso, None, None).unwrap()
    }

    #[test]
    fn the_parser_takes_loopback_contract_urls_only() {
        let ok = |url: &str, hp: &str| {
            assert_eq!(parse_web_url(url), Ok((hp.to_string(), KEY.to_string())), "{url}");
        };
        ok(&format!("http://127.0.0.1:7510/v1/contract/web/{KEY}/"), "127.0.0.1:7510");
        ok(&format!("http://localhost:7510/v1/contract/web/{KEY}/"), "localhost:7510");
        ok(&format!("http://127.0.0.1:7510/v1/contract/web/{KEY}"), "127.0.0.1:7510");
        ok(&format!("http://127.0.0.1:1/v1/contract/web/{KEY}/"), "127.0.0.1:1");
        ok(&format!("http://127.0.0.1:65535/v1/contract/web/{KEY}/"), "127.0.0.1:65535");

        for bad in [
            format!("http://127.0.0.1/v1/contract/web/{KEY}/"),
            format!("http://127.0.0.1:/v1/contract/web/{KEY}/"),
            format!("http://127.0.0.1:0/v1/contract/web/{KEY}/"),
            format!("http://127.0.0.1:65536/v1/contract/web/{KEY}/"),
            format!("http://127.0.0.1:07510/v1/contract/web/{KEY}/"),
            format!("http://127.0.0.1:+7510/v1/contract/web/{KEY}/"),
            format!("https://127.0.0.1:7510/v1/contract/web/{KEY}/"),
            format!("http://127.0.0.2:7510/v1/contract/web/{KEY}/"),
            format!("http://evil.example:7510/v1/contract/web/{KEY}/"),
            format!("http://[::1]:7510/v1/contract/web/{KEY}/"),
            format!("http://user@127.0.0.1:7510/v1/contract/web/{KEY}/"),
            format!("http://user:pw@localhost:7510/v1/contract/web/{KEY}/"),
            format!("http://127.0.0.1:7510/v1/contract/web/{KEY}/?x=1"),
            format!("http://127.0.0.1:7510/v1/contract/web/{KEY}?x=1"),
            format!("http://127.0.0.1:7510/v1/contract/web/{KEY}/#p=1"),
            format!("http://127.0.0.1:7510/v1/contract/web/{KEY}/index.html"),
            format!("http://127.0.0.1:7510/v1/contract/web/{KEY}//"),
            format!("http://127.0.0.1:7510/v2/contract/web/{KEY}/"),
            format!("http://127.0.0.1:7510/v1/contract/web/{KEY}0/"),
            format!("http://127.0.0.1:7510/v1/contract/web/{}/", KEY.replace('E', "l")),
            format!("http://127.0.0.1:7510/v1/contract/web/{}/", &KEY[..31]),
            format!("http://127.0.0.1:7510/v1/contract/web/{}/", "1".repeat(65)),
            "http://127.0.0.1:7510".to_string(),
            String::new(),
        ] {
            let err = parse_web_url(&bad).unwrap_err();
            assert!(
                err.starts_with("Radica: RADICA_WEB_URL must be http://127.0.0.1:<port>/v1/contract/web/<key>/ (got "),
                "{bad}: {err}"
            );
        }
    }

    #[test]
    fn the_trailing_slash_is_normalised() {
        let t = WebTarget::from_vars(Some(&format!("http://localhost:7510/v1/contract/web/{KEY}")), None, None, None).unwrap();
        assert_eq!(t.url, format!("http://localhost:7510/v1/contract/web/{KEY}/"));
        assert_eq!(t.host_port, "localhost:7510");
        assert_eq!(t.port, 7510);
        assert!(t.testnet);
        assert_eq!(t.viso_key, None);
        assert_eq!(t.version_url(), "http://localhost:7510/v1/version");
    }

    #[test]
    fn without_the_variable_the_target_is_today_s() {
        let t = WebTarget::published();
        assert_eq!(WebTarget::from_vars(None, Some("garbage"), Some("relative"), Some("BAD!")), Ok(t.clone()));
        assert_eq!(t.url, "http://127.0.0.1:7509/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/");
        assert_eq!(t.version_url(), "http://127.0.0.1:7509/v1/version");
        assert_eq!(t.key, RADICA_KEY);
        assert_eq!(t.viso_key.as_deref(), Some(VISO_KEY));
        assert!(!t.testnet);
        assert_eq!(t.suffix(), "");
        assert_eq!(t.title("Radica"), "Radica");
        assert_eq!(t.title("Radica Messenger"), "Radica Messenger");
        let default = Path::new("/data/Radica");
        assert_eq!(t.data_root(Some(default)), Some(default.to_path_buf()));
        assert_eq!(t.data_root(None), None);
        assert_eq!(
            t.storage_regex(),
            r"^(?:http:\/\/(?:127\.0\.0\.1|localhost):7509\/v1\/contract\/web\/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw(?:[/?#]|$)|https:\/\/radica\.localhost\/|radica:\/\/localhost\/)"
        );
    }

    #[test]
    fn published_gates_untrusted_contracts_as_before() {
        let t = WebTarget::published();
        assert!(t.is_radica_url(&t.url, BUNDLED));
        assert!(t.is_radica_url(&format!("http://localhost:7509/v1/contract/web/{KEY}/#p=1"), BUNDLED));
        assert!(t.is_radica_url(&format!("http://127.0.0.1:7509/v1/contract/web/{KEY}?x"), BUNDLED));
        assert!(t.is_radica_url(&format!("http://127.0.0.1:7509/v1/contract/web/{KEY}"), BUNDLED));
        assert!(t.is_radica_url("radica://localhost/index.html", BUNDLED));
        assert!(!t.is_radica_url(&format!("http://127.0.0.1:7509/v1/contract/web/{VISO_KEY}/"), BUNDLED));
        assert!(!t.is_radica_url(&format!("http://127.0.0.1:7509/v1/contract/web/{KEY}EVIL/"), BUNDLED));
        assert!(!t.is_radica_url(&format!("http://127.0.0.1:7510/v1/contract/web/{KEY}/"), BUNDLED));

        assert!(t.is_allowed_nav(&t.url, BUNDLED));
        assert!(t.is_allowed_nav(&format!("http://127.0.0.1:7509/v1/contract/web/{VISO_KEY}/?connect=v1"), BUNDLED));
        assert!(t.is_allowed_nav("about:blank", BUNDLED));
        assert!(t.is_allowed_nav("data:text/html,<p>", BUNDLED));
        assert!(!t.is_allowed_nav("http://127.0.0.1:7509/v1/contract/web/SomeOtherApp/", BUNDLED));
        assert!(!t.is_allowed_nav(&format!("http://127.0.0.1:7509/v1/contract/web/{MOCK}/"), BUNDLED));
        assert!(!t.is_allowed_nav("https://evil.example/", BUNDLED));
    }

    #[test]
    fn an_override_moves_every_check_to_its_port() {
        let t = testnet(Some(&format!("http://127.0.0.1:7510/v1/contract/web/{MOCK}/")));
        assert_eq!(t.viso_key.as_deref(), Some(MOCK));
        assert!(t.is_radica_url(&format!("http://127.0.0.1:7510/v1/contract/web/{KEY}/"), BUNDLED));
        assert!(t.is_radica_url(&format!("http://localhost:7510/v1/contract/web/{KEY}/#x"), BUNDLED));
        assert!(!t.is_radica_url(&format!("http://127.0.0.1:7509/v1/contract/web/{KEY}/"), BUNDLED));
        assert!(t.is_allowed_nav(&format!("http://127.0.0.1:7510/v1/contract/web/{MOCK}/?connect=v1"), BUNDLED));
        assert!(!t.is_allowed_nav(&format!("http://127.0.0.1:7509/v1/contract/web/{MOCK}/"), BUNDLED));
        assert!(!t.is_allowed_nav(&format!("http://127.0.0.1:7510/v1/contract/web/{VISO_KEY}/"), BUNDLED));
        assert!(!t.is_allowed_nav(&format!("http://127.0.0.1:7509/v1/contract/web/{VISO_KEY}/"), BUNDLED));

        let no_viso = testnet(None);
        assert!(!no_viso.is_allowed_nav(&format!("http://127.0.0.1:7510/v1/contract/web/{MOCK}/"), BUNDLED));
        assert!(!no_viso.is_allowed_nav(&format!("http://127.0.0.1:7509/v1/contract/web/{VISO_KEY}/"), BUNDLED));

        assert_eq!(t.suffix(), "-testnet");
        assert_eq!(t.title("Radica"), "Radica (testnet)");
        assert_eq!(t.title("Radica Messenger"), "Radica Messenger (testnet)");
        assert_eq!(t.version_url(), "http://127.0.0.1:7510/v1/version");
    }

    #[test]
    fn only_the_published_target_joins_the_lan_mesh() {
        assert!(WebTarget::published().lan_mesh());
        assert!(!testnet(None).lan_mesh());
        let profile = std::env::temp_dir().join("radica-testnet-profile");
        let with_profile = WebTarget::from_vars(
            Some(&format!("http://localhost:7509/v1/contract/web/{KEY}/")),
            None,
            profile.to_str(),
            None,
        )
        .unwrap();
        assert!(!with_profile.lan_mesh());
    }

    #[test]
    fn the_viso_url_must_sit_on_the_same_node() {
        let web = format!("http://127.0.0.1:7510/v1/contract/web/{KEY}/");
        for bad in [
            format!("http://127.0.0.1:7509/v1/contract/web/{MOCK}/"),
            format!("http://localhost:7510/v1/contract/web/{MOCK}/"),
            format!("https://127.0.0.1:7510/v1/contract/web/{MOCK}/"),
            "nope".to_string(),
        ] {
            let err = WebTarget::from_vars(Some(&web), Some(&bad), None, None).unwrap_err();
            assert!(err.starts_with("Radica: RADICA_TESTNET_VISO_URL must be "), "{bad}: {err}");
        }
    }

    #[test]
    fn the_profile_dir_must_be_absolute_and_roots_the_profile() {
        let web = format!("http://127.0.0.1:7510/v1/contract/web/{KEY}/");
        let abs = std::env::temp_dir().join("radica-testnet-profile");
        let t = WebTarget::from_vars(Some(&web), None, abs.to_str(), None).unwrap();
        assert_eq!(t.profile_dir.as_deref(), Some(abs.as_path()));
        assert_eq!(t.data_root(Some(Path::new("/data/Radica"))), Some(abs.clone()));
        assert_eq!(t.data_root(None), Some(abs));
        let err = WebTarget::from_vars(Some(&web), None, Some("relative/dir"), None).unwrap_err();
        assert!(err.starts_with("Radica: RADICA_PROFILE_DIR must be an absolute path"), "{err}");
        assert!(WebTarget::from_vars(Some(&web), None, Some(""), None).is_err());

        let no_profile = testnet(None);
        assert_eq!(no_profile.data_root(Some(Path::new("/data/Radica"))), Some(PathBuf::from("/data/Radica")));
    }

    #[test]
    fn a_set_but_bad_variable_is_an_error_not_the_real_node() {
        assert!(WebTarget::from_vars(Some(""), None, None, None).is_err());
        assert!(WebTarget::from_vars(Some("http://127.0.0.1:7509/"), None, None, None).is_err());
    }

    #[test]
    fn the_storage_regex_follows_the_target() {
        let t = testnet(None);
        assert_eq!(
            t.storage_regex(),
            format!(
                r"^(?:http:\/\/(?:127\.0\.0\.1|localhost):7510\/v1\/contract\/web\/{KEY}(?:[/?#]|$)|https:\/\/radica\.localhost\/|radica:\/\/localhost\/)"
            )
        );
        assert!(t.storage_regex().contains(r":7510\/"));
        assert!(!t.storage_regex().contains("7509"));
    }

    #[test]
    fn an_unmanaged_node_is_waited_on_then_reported() {
        let t = testnet(None);
        let running = NodeProbe::Running { version: "0.2.177".into() };
        let outdated = NodeProbe::Outdated { running: Some("0.2.1".into()), minimum: "0.2.155".into() };
        let ancient = NodeProbe::Outdated { running: None, minimum: "0.2.155".into() };
        let s = Duration::from_secs;
        assert_eq!(t.unmanaged_step(&running, s(0)), Step::Open);
        assert_eq!(t.unmanaged_step(&running, s(100)), Step::Open);
        assert_eq!(
            t.unmanaged_step(&outdated, s(0)),
            Step::Fail("Your Freenet node (0.2.1) is older than Radica needs (0.2.155). Update Freenet and try again.".into())
        );
        assert_eq!(
            t.unmanaged_step(&ancient, s(0)),
            Step::Fail(
                "Your Freenet node (an old version) is older than Radica needs (0.2.155). Update Freenet and try again."
                    .into()
            )
        );
        for nothing in [NodeProbe::InstalledNotRunning, NodeProbe::NotInstalled] {
            assert_eq!(t.unmanaged_step(&nothing, s(0)), Step::Wait);
            assert_eq!(t.unmanaged_step(&nothing, s(29)), Step::Wait);
            assert_eq!(
                t.unmanaged_step(&nothing, s(30)),
                Step::Fail(
                    "No testnet node answers at 127.0.0.1:7510. Start it with `npm run testnet`, then try again.".into()
                )
            );
        }
    }

    #[test]
    fn the_instance_is_a_short_lowercase_name_on_a_testnet_only() {
        let web = format!("http://127.0.0.1:7510/v1/contract/web/{KEY}/");
        let with = |i: Option<&str>| WebTarget::from_vars(Some(&web), None, None, i);
        assert_eq!(with(None).unwrap().instance, None);
        assert_eq!(with(Some("b")).unwrap().instance.as_deref(), Some("b"));
        assert_eq!(with(Some("c2")).unwrap().instance.as_deref(), Some("c2"));
        assert_eq!(with(Some("abcdefgh")).unwrap().instance.as_deref(), Some("abcdefgh"));
        for bad in ["", "B", "Bob", "abcdefghi", "b-1", "b_1", "b.", " b", "b ", "ä", "b/"] {
            let err = with(Some(bad)).unwrap_err();
            assert_eq!(err, format!("Radica: RADICA_TESTNET_INSTANCE must be 1 to 8 of a-z, 0-9 (got {bad:?})"));
        }
        // ignored, like the other variables, without RADICA_WEB_URL: the real app never gets an instance
        assert_eq!(WebTarget::from_vars(None, None, None, Some("b")), Ok(WebTarget::published()));
        assert_eq!(WebTarget::from_vars(None, None, None, Some("BAD!")), Ok(WebTarget::published()));
        assert_eq!(WebTarget::published().instance, None);
    }

    #[test]
    fn the_instance_marks_the_title() {
        let web = format!("http://127.0.0.1:7510/v1/contract/web/{KEY}/");
        let b = WebTarget::from_vars(Some(&web), None, None, Some("b")).unwrap();
        assert_eq!(b.title("Radica"), "Radica (testnet B)");
        assert_eq!(b.title("Radica Messenger"), "Radica Messenger (testnet B)");
        let c2 = WebTarget::from_vars(Some(&web), None, None, Some("c2")).unwrap();
        assert_eq!(c2.title("Radica"), "Radica (testnet C2)");
        assert_eq!(testnet(None).title("Radica"), "Radica (testnet)");
        assert_eq!(WebTarget::published().title("Radica"), "Radica");
    }

    #[test]
    fn harness_mode_is_exactly_one_and_only_on_a_testnet() {
        // (RADICA_HARNESS, on a testnet)
        let table: &[(Option<&str>, bool)] = &[
            (None, false),
            (Some("1"), true),
            (Some(""), false),
            (Some("0"), false),
            (Some("true"), false),
            (Some("yes"), false),
            (Some(" 1"), false),
            (Some("1 "), false),
            (Some("01"), false),
            (Some("2"), false),
        ];
        for &(value, on) in table {
            let t = testnet(None).with_harness(value);
            assert_eq!(t.harness, on, "RADICA_HARNESS={value:?}");
            assert_eq!(t.mock_capture(), on, "RADICA_HARNESS={value:?}");
            // ignored without RADICA_WEB_URL: the real app never uses mock devices
            let real = WebTarget::published().with_harness(value);
            assert!(!real.harness && !real.mock_capture(), "published, RADICA_HARNESS={value:?}");
            assert_eq!(real, WebTarget::published());
        }
        // from_vars alone never turns it on, and the struct cannot claim it outside a testnet
        assert!(!testnet(None).harness);
        let forged = WebTarget { harness: true, ..WebTarget::published() };
        assert!(!forged.mock_capture());
    }
}
