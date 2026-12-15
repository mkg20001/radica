//! TASK-118: how long `validate_state` takes on a shared log of a given size, in wasmtime as on a node.
//!   cargo run --release --example validate_bench -- gen <entries> <v1|v2> <body bytes> <out.json>   (native: signs, grinds)
//!   cargo build --release --example validate_bench --target wasm32-wasip1
//!   then run the .wasm under WASI with: bench <state.json>   (prints ms per validate_state)
use ed25519_dalek::{Signer, SigningKey};
use freenet_stdlib::prelude::*;
use radica_log_contract::*;
use std::time::Instant;

const PARAMS: &str = "radica/directory|/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/";

fn main() {
    let a: Vec<String> = std::env::args().collect();
    match a.get(1).map(String::as_str) {
        Some("gen") => gen(a[2].parse().unwrap(), &a[3], a[4].parse().unwrap(), &a[5]),
        Some("bench") => bench(&a[2]),
        _ => panic!("usage: gen <n> <v1|v2> <body bytes> <out> | bench <file>"),
    }
}

fn gen(n: usize, v: &str, body_len: usize, out: &str) {
    let ph = hex::encode(PARAMS);
    let mut s = LogState::default();
    for i in 0..n {
        let mut seed = [0u8; 32];
        seed[..8].copy_from_slice(&(i as u64).to_le_bytes());
        let sk = SigningKey::from_bytes(&seed);
        let pad = "x".repeat(body_len.saturating_sub(60));
        let mut e = Entry {
            author: hex::encode(sk.verifying_key().to_bytes()),
            id: format!("m{i:x}abcdef"),
            ts: 1_780_000_000_000 + i as u64,
            body: format!(r#"{{"type":"hello","display_name":"Persona {i}","pow":"{pad}"}}"#),
            sig: String::new(),
            cert: None,
            v: (v == "v2").then_some(2),
            nonce: 0,
        };
        let msg = if v == "v2" {
            while pow_bits(&entry_msg2(&ph, &e)) < POW_BITS {
                e.nonce += 1;
            }
            entry_msg2(&ph, &e)
        } else {
            entry_msg(&ph, &e)
        };
        e.sig = hex::encode(sk.sign(msg.as_bytes()).to_bytes());
        s.entries.insert(format!("{}:{}", e.author, e.id), e);
    }
    std::fs::write(out, serde_json::to_vec(&s).unwrap()).unwrap();
}

fn bench(file: &str) {
    let state = std::fs::read(file).unwrap();
    for _ in 0..3 {
        let t = Instant::now();
        let r = RadicaLogContract::validate_state(Parameters::from(PARAMS.as_bytes().to_vec()), State::from(state.clone()), RelatedContracts::default());
        println!("{} bytes: {:?} in {} ms", state.len(), r.map(|v| matches!(v, ValidateResult::Valid)), t.elapsed().as_millis());
    }
}
