//! Test vectors for Radica's port of fedlink's portal protocol, made with fedlink's own helpers (TASK-105 core-1).
//!
//! `cargo run` prints every fixture as one JSON object keyed by file name; `cargo run -- --write <dir>` writes them
//! as `<dir>/<name>.json`; `--wasm <file>` also writes the shard contract wasm fedlink embeds (to compare with
//! `ui/src/wasm/signed_shard_contract.wasm`). Bytes are hex; JSON the protocol signs or encrypts is kept as the exact
//! text fedlink produced. Keys: app `[1;32]`, bridge `[2;32]`, another key `[3;32]`, persona `[4;32]`.

use ed25519_dalek::{Signer, SigningKey};
use fedlink_core::portal::{
    self, Answer, Config, Device, Following, MetaState, Outcome, OwnedAccount, Registration, Request, Sealed,
    SignedConfig, SourceSpec,
};
use fedlink_core::{Actor, Attachment, Command, Entry, Inbound, Log};
use fedlink_meta_contract::{check_registration, merge, MetaDelta};
use serde_json::{json, Value};

const CLIENT_PATH: &str = "/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/";
const FEDLINK_REV: &str = "b30cb92cf0f3f334952c960fd3233fa997fafdef";
const ACCOUNT: &str = "alice.radica";
const DOMAIN: &str = "bridge.example";

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn key(n: u8) -> SigningKey {
    SigningKey::from_bytes(&[n; 32])
}

fn text(b: &[u8]) -> String {
    String::from_utf8(b.to_vec()).expect("utf-8")
}

fn to_text<T: serde::Serialize>(v: &T) -> String {
    serde_json::to_string(v).expect("serializes")
}

fn key_json(k: &SigningKey) -> Value {
    json!({
        "seed": hex(&k.to_bytes()),
        "public": hex(k.verifying_key().as_bytes()),
        "base58": fedlink_core::key_to_string(&k.verifying_key()),
    })
}

/// A signed shard state and everything a reader derives from it.
fn shard_case(writer: &SigningKey, name: &str, version: u64, payload: &[u8]) -> Value {
    let state = signed_shard_contract_state(writer, name, version, payload);
    let ck = fedlink_core::contract_key(&writer.verifying_key(), name);
    json!({
        "writer": hex(writer.verifying_key().as_bytes()),
        "name": name,
        "version": version,
        "payload": text(payload),
        "params": hex(&fedlink_core::params(&writer.verifying_key(), name)),
        "state": hex(&state),
        "instance_id": ck.id().to_string(),
    })
}

fn signed_shard_contract_state(writer: &SigningKey, name: &str, version: u64, payload: &[u8]) -> Vec<u8> {
    // What fedlink_core::write does after serializing its log.
    signed_shard_contract::sign_state(writer, name, version, payload).expect("signs")
}

fn entry<T>(id: &str, at: u64, item: T) -> Entry<T> {
    Entry { id: id.into(), at, item }
}

fn actor(user: &str, name: Option<&str>, avatar: bool) -> Actor {
    Actor {
        id: format!("https://mastodon.example/users/{user}"),
        handle: format!("@{user}@mastodon.example"),
        name: name.map(Into::into),
        avatar: avatar.then(|| format!("https://mastodon.example/avatars/{user}.png")),
        url: avatar.then(|| format!("https://mastodon.example/@{user}")),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = |flag: &str| args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned();

    let app = key(1);
    let bridge = key(2);
    let other = key(3);
    let persona = key(4);
    let bridge_vk = bridge.verifying_key();
    let mut out = serde_json::Map::new();

    out.insert(
        "keys".into(),
        json!({
            "fedlink_rev": FEDLINK_REV,
            "app": key_json(&app),
            "bridge": key_json(&bridge),
            "other": key_json(&other),
            "persona": key_json(&persona),
        }),
    );

    // ---- outbox: every command, then an entry this version does not know ----
    let outbox = Log {
        entries: vec![
            entry("e1", 1_765_650_001, Command::Follow { actor: "gerda@gts.example".into() }),
            entry("e2", 1_765_650_002, Command::Follow { actor: "https://mastodon.example/users/bob".into() }),
            entry("e3", 1_765_650_003, Command::Unfollow { actor: "gerda@gts.example".into() }),
            entry("e4", 1_765_650_004, Command::Like { object: "https://mastodon.example/users/bob/statuses/1".into() }),
            entry("e5", 1_765_650_005, Command::Unlike { object: "https://mastodon.example/users/bob/statuses/1".into() }),
            entry(
                "e6",
                1_765_650_006,
                Command::Post {
                    content: format!("<p>{}<br>{}</p>", portal::escape_text("a < b & c"), portal::escape_text("second line")),
                    in_reply_to: Some("https://mastodon.example/users/bob/statuses/1".into()),
                },
            ),
            entry("e7", 1_765_650_007, Command::Delete { post: "e6".into() }),
            entry("e8", 1_765_650_008, Command::Post { content: "<p>top level</p>".into(), in_reply_to: None }),
        ],
    };
    let outbox_text = to_text(&outbox);
    let mut with_unknown: Value = serde_json::from_str(&outbox_text).unwrap();
    with_unknown["entries"]
        .as_array_mut()
        .unwrap()
        .insert(2, json!({"id": "u1", "at": 1_765_650_002u64, "type": "react", "object": "https://x.example/n/1", "emoji": "+"}));
    with_unknown["entries"].as_array_mut().unwrap().push(json!({"id": "u2", "at": 1_765_650_009u64}));
    let with_unknown_text = with_unknown.to_string();
    let parsed: Log<Command> = serde_json::from_str(&with_unknown_text).unwrap();
    out.insert(
        "outbox".into(),
        json!({
            "account": ACCOUNT,
            "shard_name": portal::portal_outbox_name(ACCOUNT),
            "log": outbox_text,
            "entries": outbox.entries.iter().map(|e| json!({"id": e.id, "text": to_text(e)})).collect::<Vec<_>>(),
            "with_unknown": with_unknown_text,
            "read_by_fedlink": to_text(&parsed),
            "read_ids": parsed.entries.iter().map(|e| e.id.clone()).collect::<Vec<_>>(),
            "escape_text": {"input": "a < b & c > d \"q\"", "output": portal::escape_text("a < b & c > d \"q\"")},
            "limits": {"note": "fedlink-bridge sync.rs constants (not a library: copied by value)", "follows_per_day": 100, "max_following": 2000, "likes_per_day": 500},
        }),
    );

    // ---- shards ----
    let empty_requests = to_text(&Log::<Sealed>::default());
    out.insert(
        "shard".into(),
        json!({
            "code_hash": fedlink_core::SHARD_CODE_HASH,
            "wasm_len": fedlink_core::CONTRACT_WASM.len(),
            "outbox": shard_case(&app, &portal::portal_outbox_name(ACCOUNT), 3, outbox_text.as_bytes()),
            "empty_requests": shard_case(&app, portal::REQUESTS, 1, empty_requests.as_bytes()),
            "max_name": shard_case(&app, &"n".repeat(64), 1, empty_requests.as_bytes()),
        }),
    );

    // ---- sealed ----
    let req = Request::ClaimOwnAuthor;
    let sealed_req = Sealed::seal(&req, &app, &bridge_vk, [7; 24]);
    assert_eq!(sealed_req.open::<Request>(&bridge, &app.verifying_key()).unwrap(), req);
    let answer = Answer { request: req.clone(), outcome: Outcome::Done { detail: format!("@alice@radica.{DOMAIN}") } };
    let sealed_ans = Sealed::seal(&answer, &bridge, &app.verifying_key(), [3; 24]);
    assert_eq!(sealed_ans.open::<Answer>(&app, &bridge_vk).unwrap(), answer);
    let wrong = sealed_req.open::<Request>(&other, &app.verifying_key()).unwrap_err();
    out.insert(
        "sealed".into(),
        json!({
            "request": {"from": "app", "to": "bridge", "nonce": hex(&[7; 24]), "plain": to_text(&req), "sealed": to_text(&sealed_req)},
            "answer": {"from": "bridge", "to": "app", "nonce": hex(&[3; 24]), "plain": to_text(&answer), "sealed": to_text(&sealed_ans)},
            "wrong_key_error": wrong,
        }),
    );

    // ---- meta contract: pointer, keys, config ----
    let pointer = portal::meta_pointer_state(&bridge, 1, [9; 32]);
    let foreign_pointer = portal::meta_pointer_state(&other, 1, [9; 32]);
    let portal_path = portal::portal_app_path(&bridge_vk);
    let meta_case = |path: &str| {
        let k = portal::meta_key(&bridge_vk, &pointer, path).expect("meta key");
        json!({
            "app_path": path,
            "params": hex(&portal::meta_params(&bridge_vk, path)),
            "instance_id": k.id().to_string(),
            "code_hash": k.encoded_code_hash(),
            "register_message": hex(&portal::register_message(&portal::meta_params(&bridge_vk, path))),
        })
    };
    let client_params = portal::meta_params(&bridge_vk, CLIENT_PATH);
    let config = SignedConfig::sign(Config { version: 2, domain: DOMAIN.into(), approvals: false }, &bridge, &client_params);
    config.verify(&bridge_vk, &client_params).unwrap();
    let portal_config = SignedConfig::sign(
        Config { version: 2, domain: DOMAIN.into(), approvals: false },
        &bridge,
        &portal::meta_params(&bridge_vk, &portal_path),
    );
    assert!(portal_config.verify(&bridge_vk, &client_params).is_err());

    // ---- registration ----
    let base = format!("http://127.0.0.1:7509{CLIENT_PATH}");
    let ts: u64 = 1_765_650_000_000;
    let challenge = portal::connect_challenge(&app.verifying_key(), "00112233445566778899aabbccddeeff");
    let persona_pk = persona.verifying_key().to_bytes();
    let message = portal::connect_message(&persona_pk, &base, &challenge, ts);
    let sig = hex(&persona.sign(&message).to_bytes());
    let credential = portal::bare_credential(&persona_pk, &base, &challenge, ts, &sig);
    let reg0 = Registration::new(credential.clone(), &app, &client_params);
    let reg3 = Registration::with_counter(credential.clone(), &app, &client_params, 3);
    let delta0 = portal::registration_delta(&reg0);
    let delta3 = portal::registration_delta(&reg3);
    let who = check_registration(&reg0, &client_params, &[]).expect("admitted");
    assert_eq!(who.persona, persona.verifying_key());
    assert_eq!(who.app_key, app.verifying_key());
    check_registration(&reg3, &client_params, &[]).expect("admitted with a counter");
    let portal_params = portal::meta_params(&bridge_vk, &portal_path);
    let refused_path = check_registration(&Registration::new(credential.clone(), &app, &portal_params), &portal_params, &[]).unwrap_err();
    let refused_sig = check_registration(&Registration::new(credential.clone(), &other, &client_params), &client_params, &[]).unwrap_err();
    // The deltas merge into a state that has the config, the higher counter replacing the first.
    let fresh = MetaState { config: config.clone(), registrations: vec![] };
    let d0: MetaDelta = serde_json::from_slice(&delta0).unwrap();
    let s1 = merge(Some(fresh.clone()), d0, &client_params, &[]).unwrap();
    let d3: MetaDelta = serde_json::from_slice(&delta3).unwrap();
    let s2 = merge(Some(s1.clone()), d3, &client_params, &[]).unwrap();
    assert_eq!((s1.registrations.len(), s2.registrations.len(), s2.registrations[0].counter), (1, 1, 3));

    out.insert(
        "meta".into(),
        json!({
            "bridge": hex(bridge_vk.as_bytes()),
            "pointer": {
                "app_id": "fedlink.meta",
                "params": hex(&portal::meta_pointer_params(&bridge_vk)),
                "instance_id": portal::meta_pointer_id(&bridge_vk).to_string(),
                "state": hex(&pointer),
                "version": 1,
                "code_hash": hex(&[9; 32]),
            },
            "foreign_pointer": {"state": hex(&foreign_pointer), "error": portal::meta_key(&bridge_vk, &foreign_pointer, CLIENT_PATH).unwrap_err()},
            "portal": meta_case(&portal_path),
            "client": meta_case(CLIENT_PATH),
            "config": to_text(&config),
            "portal_config": to_text(&portal_config),
            "state_empty": to_text(&fresh),
            "state_registered": to_text(&s1),
        }),
    );
    out.insert(
        "register".into(),
        json!({
            "app_path": CLIENT_PATH,
            "base": base,
            "ts": ts,
            "nonce": "00112233445566778899aabbccddeeff",
            "challenge": challenge,
            "connect_message": hex(&message),
            "sig": sig,
            "credential": text(&credential),
            "registration0": to_text(&reg0),
            "registration3": to_text(&reg3),
            "delta0": text(&delta0),
            "delta3": text(&delta3),
            "registrant": {"persona": hex(who.persona.as_bytes()), "app_key": hex(who.app_key.as_bytes()), "badge": who.proof.is_some()},
            "refused_portal_path": refused_path,
            "refused_other_signer": refused_sig,
        }),
    );

    // ---- requests, outcomes, answers ----
    let requests = vec![
        Request::ClaimOwnAuthor,
        Request::ClaimAuthor { handle: format!("@alice@radica.{DOMAIN}") },
        Request::NameDevice { name: "Radica".into() },
        Request::ClaimSubdomain { name: "ada".into() },
        Request::UnlinkDevice { app_key: fedlink_core::key_to_string(&other.verifying_key()) },
        Request::Appeal { request: "r1".into(), text: "please".into() },
        Request::UpdateProfile { handle: "@a@b".into(), display_name: Some("A".into()), summary: None, enabled: true },
        Request::DeleteAccount { handle: "@a@b".into() },
        Request::CreateAccount { name: "a".into(), display_name: None, summary: None, sources: SourceSpec { portal: true, ..Default::default() } },
    ];
    let outcomes = vec![
        Outcome::Pending,
        Outcome::AwaitingProof { text: "proof".into() },
        Outcome::Moderated { reason: "spam".into() },
        Outcome::Appealed { reason: "spam".into(), appeal: "no".into(), by_system: true },
        Outcome::Done { detail: format!("@alice@radica.{DOMAIN}") },
        Outcome::Rejected { reason: format!("@alice@radica.{DOMAIN} is claimed already") },
        Outcome::Failed { error: "boom".into() },
    ];
    // What a bridge stores for a request it cannot read (fedlink-bridge portal.rs `requests`: request "null"): the
    // error is what `Sealed::open::<Request>` says about an op this version does not know.
    let future = Sealed::seal(&json!({"op": "something_new"}), &app, &bridge_vk, [8; 24]);
    let unreadable_error = format!("unreadable request: {}", future.open::<Request>(&bridge, &app.verifying_key()).unwrap_err());
    let unreadable = json!({"request": null, "outcome": Outcome::Failed { error: unreadable_error.clone() }});
    out.insert(
        "requests".into(),
        json!({
            "requests": requests.iter().map(to_text).collect::<Vec<_>>(),
            "outcomes": outcomes.iter().map(|o| json!({"text": to_text(o), "final": o.is_final()})).collect::<Vec<_>>(),
            "answer_claim_own": to_text(&Answer { request: Request::ClaimOwnAuthor, outcome: Outcome::Done { detail: format!("@alice@radica.{DOMAIN}") } }),
            "answer_claim_own_rejected": to_text(&Answer { request: Request::ClaimOwnAuthor, outcome: Outcome::Rejected { reason: "no account of yours is mirrored here yet; try again in a few minutes".into() } }),
            "answer_unreadable": unreadable.to_string(),
            "unreadable_error": unreadable_error,
            "unreadable_note": "fedlink-bridge (trunk 8fe377e and b30cb92) stores this answer but leaves it out of the responses shard (portal.rs `entries`: `continue; // unreadable when it came in`)",
        }),
    );

    // ---- responses: the bridge's sealed log for the app key ----
    let account = OwnedAccount {
        handle: format!("@alice@radica.{DOMAIN}"),
        name: ACCOUNT.into(),
        display_name: Some("Alice".into()),
        summary: None,
        site: None,
        feed_path: None,
        owner_key: None,
        contract: Some("96nKb99ypu3A9qRF8r2DKhUzpMSpDsFaULZc2SUbMwCe".into()),
        kind: Some("radica".into()),
        portal: false,
        enabled: true,
        claimed: true,
        posts: 3,
        followers: 1,
        following: vec![
            Following { actor: "https://gts.example/users/gerda".into(), handle: Some("@gerda@gts.example".into()), accepted: true },
            Following { actor: "https://mastodon.example/users/bob".into(), handle: None, accepted: false },
        ],
        error: Some("(un)follow nobody@nowhere.example: not found; like https://x.example/n/1: 500 likes a day at most; retried later".into()),
    };
    let mut old_account = serde_json::to_value(&OwnedAccount { handle: format!("@bob@radica.{DOMAIN}"), name: "bob.radica".into(), following: vec![], error: None, ..account.clone() }).unwrap();
    old_account.as_object_mut().unwrap().remove("following");
    old_account.as_object_mut().unwrap().remove("error");
    let devices = vec![
        Device { app_key: fedlink_core::key_to_string(&app.verifying_key()), name: Some("Radica".into()) },
        Device { app_key: fedlink_core::key_to_string(&other.verifying_key()), name: None },
    ];
    let plain: Vec<(String, u64, Value)> = vec![
        ("r1".into(), 1_765_650_100, serde_json::to_value(Answer { request: Request::ClaimOwnAuthor, outcome: Outcome::Done { detail: format!("@alice@radica.{DOMAIN}") } }).unwrap()),
        ("r2".into(), 1_765_650_050, serde_json::to_value(Answer { request: Request::NameDevice { name: "Radica".into() }, outcome: Outcome::Done { detail: "named".into() } }).unwrap()),
        ("r3".into(), 1_765_650_200, unreadable.clone()),
        (portal::SUBDOMAIN.into(), 1_765_650_300, Value::Null),
        (portal::DEVICES.into(), 1_765_650_300, serde_json::to_value(&devices).unwrap()),
        (portal::BAN.into(), 1_765_650_300, Value::Null),
        (portal::account_entry(ACCOUNT), 1_765_650_300, serde_json::to_value(&account).unwrap()),
        (portal::account_entry("bob.radica"), 1_765_650_300, old_account.clone()),
    ];
    let mut sealed_log: Log<Sealed> = Log::default();
    for (i, (id, at, v)) in plain.iter().enumerate() {
        sealed_log.entries.push(entry(id, *at, Sealed::seal(v, &bridge, &app.verifying_key(), [20 + i as u8; 24])));
    }
    // An entry for another app key (it cannot be opened with ours): skipped.
    sealed_log.entries.push(entry("r9", 1_765_650_400, Sealed::seal(&json!({"request": {"op": "claim_own_author"}, "outcome": {"status": "pending"}}), &bridge, &other.verifying_key(), [40; 24])));
    let responses_name = portal::responses_name(&app.verifying_key());
    let responses_text = to_text(&sealed_log);
    let fedlink_read = portal::read_responses(&sealed_log, &app, &bridge_vk);
    out.insert(
        "responses".into(),
        json!({
            "shard": shard_case(&bridge, &responses_name, 7, responses_text.as_bytes()),
            "plain": plain.iter().map(|(id, at, v)| json!({"id": id, "at": at, "value": v.to_string()})).collect::<Vec<_>>(),
            "read_by_fedlink": to_text(&fedlink_read),
            "note": "r3 (request null) is skipped by fedlink's read_responses; r9 is sealed to another app key",
        }),
    );

    // ---- inbox ----
    let inbox: Log<Inbound> = Log {
        entries: vec![
            entry(
                "i1",
                1_765_650_500,
                Inbound::Note {
                    object: "https://gts.example/users/gerda/statuses/01OLD".into(),
                    actor: Actor { id: "https://gts.example/users/gerda".into(), handle: "@gerda@gts.example".into(), ..Default::default() },
                    content: "<p>old bridge note</p>".into(),
                    reply_to: None,
                    url: None,
                    in_reply_to: None,
                    sensitive: false,
                    summary: None,
                    attachments: vec![],
                    published: None,
                },
            ),
            entry(
                "i2",
                1_765_650_600,
                Inbound::Note {
                    object: "https://mastodon.example/users/bob/statuses/2".into(),
                    actor: actor("bob", Some("Bob <B>"), true),
                    content: "<p>Hello <a href=\"https://mastodon.example/tags/radica\">#radica</a> &amp; friends<br>line 2</p><p>para</p>".into(),
                    reply_to: None,
                    url: Some("https://mastodon.example/@bob/2".into()),
                    in_reply_to: Some("https://elsewhere.example/notes/9".into()),
                    sensitive: true,
                    summary: Some("CW: food &amp; drink".into()),
                    attachments: vec![
                        Attachment { url: "https://mastodon.example/media/1.png".into(), media_type: Some("image/png".into()), description: Some("a <cat>".into()) },
                        Attachment { url: "https://mastodon.example/media/2.mp4".into(), media_type: None, description: None },
                    ],
                    published: Some(1_765_640_000),
                },
            ),
            entry(
                "i3",
                1_765_650_700,
                Inbound::Note {
                    object: "https://mastodon.example/users/carol/statuses/3".into(),
                    actor: actor("carol", None, false),
                    content: "<p>a reply to your post</p>".into(),
                    reply_to: Some("post/0123456789abcdef".into()),
                    url: None,
                    in_reply_to: None,
                    sensitive: false,
                    summary: None,
                    attachments: vec![],
                    published: Some(1_765_650_690),
                },
            ),
            entry("i4", 1_765_650_800, Inbound::Like { actor: actor("carol", Some("Carol"), false), post: "comment/0123456789abcdef/k1".into() }),
            entry("i5", 1_765_650_900, Inbound::Boost { actor: actor("dave", None, false), post: format!("fedlink-outbox:{}:e6", &fedlink_core::key_to_string(&app.verifying_key())[..8]) }),
            entry("i6", 1_765_651_000, Inbound::Followed { actor: actor("erin", Some("Erin"), true) }),
        ],
    };
    let inbox_text = to_text(&inbox);
    let mut inbox_unknown: Value = serde_json::from_str(&inbox_text).unwrap();
    inbox_unknown["entries"]
        .as_array_mut()
        .unwrap()
        .insert(3, json!({"id": "i9", "at": 1_765_650_750u64, "type": "poll", "object": "https://x.example/p/1"}));
    let inbox_unknown_text = inbox_unknown.to_string();
    let inbox_read: Log<Inbound> = serde_json::from_str(&inbox_unknown_text).unwrap();
    let inbox_name = fedlink_core::inbox_name(ACCOUNT);
    out.insert(
        "inbox".into(),
        json!({
            "shard": shard_case(&bridge, &inbox_name, 12, inbox_unknown_text.as_bytes()),
            "log": inbox_text,
            "read_by_fedlink": to_text(&inbox_read),
            "read_ids": inbox_read.entries.iter().map(|e| e.id.clone()).collect::<Vec<_>>(),
        }),
    );
    // A reader of the inbox signed by the wrong key fails, as Radica's must.
    let state = hex_decode(out["inbox"]["shard"]["state"].as_str().unwrap());
    assert!(fedlink_core::read::<Inbound>(&state, &app.verifying_key(), &inbox_name).is_err());
    assert_eq!(fedlink_core::read::<Inbound>(&state, &bridge_vk, &inbox_name).unwrap().0, 12);

    if let Some(path) = arg("--wasm") {
        std::fs::write(&path, fedlink_core::CONTRACT_WASM).expect("writes the wasm");
    }
    match arg("--write") {
        Some(dir) => {
            // public keys as `{{who.form}}` placeholders (tests/fedlinkFixtures.ts expands them from keys.json): no
            // key-shaped literals for secret scanners
            let mut keys: Vec<(String, String)> = Vec::new();
            for (who, k) in out["keys"].as_object().unwrap() {
                for form in ["base58", "public"] {
                    if let Some(v) = k.get(form).and_then(Value::as_str) {
                        keys.push((v.to_string(), format!("{{{{{who}.{form}}}}}")));
                    }
                }
            }
            for (name, value) in &out {
                let path = format!("{dir}/{name}.json");
                let mut text = serde_json::to_string_pretty(value).unwrap() + "\n";
                if name != "keys" {
                    for (v, placeholder) in &keys {
                        text = text.replace(v.as_str(), placeholder);
                    }
                }
                std::fs::write(&path, text).expect("writes");
                eprintln!("wrote {path}");
            }
        }
        None => println!("{}", serde_json::to_string_pretty(&Value::Object(out)).unwrap()),
    }
}

fn hex_decode(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}
