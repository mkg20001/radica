# TASK-118: The `directory` log no longer validates on a fresh node (5 s compute limit)

## Context & Goal
Seen on 2026-12-15, when the attester moved to a separate, freshly started Freenet node (0.2.177) on the VPS. Every
GET of the `directory` log (instance id `96nKb99ypu3A9qRF8r2DKhUzpMSpDsFaULZc2SUbMwCe`, official app path) fails:

```
WARN get: PutQuery rejected by executor key=96nKb99ypu3A9qRF8r2DKhUzpMSpDsFaULZc2SUbMwCe err=update error for contract
96nKb99…, reason: execution error: The operation exceeded the maximum allowed compute time
WARN get: terminal reply classified success but local store lookup returned no state; synthesizing client error
```

The client sees `GET succeeded on wire but local store lookup failed for 96nKb99…`, so the attester's AI helper pass
(`recentAuthors(getEntries(api, "directory"))`) fails, and any other reader of the directory on that node does too.

Why: `log-contract/src/lib.rs` `validate_state` (line 230) re-merges the whole state into an empty one to check it is
canonical, and `merge` checks every entry (ed25519 `verify_strict`, or a whoiam delegation, plus the PoW bits of v2
entries). That is O(entries) signature checks on a log that only grows. freenet-core gives one contract execution
`max_execution_seconds: 5.0` (`crates/core/src/wasm_runtime/runtime.rs`, not configurable), so past a certain size a
node that does not hold the state yet cannot accept it at all. A node that already held it (the attester's old,
in-container node) keeps working, because it only merges small deltas in `update_state`.

So this hits every new node: a user who installs Radica today, a reinstalled node, a node that evicted the directory.
Other shared logs that only grow (`reports`, `handles`, `post-edits`, `supporter-*`) will hit the same wall later.

Goal: a fresh node can GET and validate the `directory` log (and the other shared logs) within the limit, with room
to grow.

## Requirements
- This is the check TASK-010 left for before publishing ("measure the largest real feeds and logs"), never run.
- Measure first: entries and bytes of the live `directory` state, and `validate_state` time for it in the node's
  wasmtime (or `cargo bench` on the native build as a lower bound). Same for the other shared logs.
- Pick and document a design that keeps validation bounded as the log grows. Candidates, to be weighed in the plan:
  - lighter `validate_state` (structure and size checks only, signatures checked when entries arrive in
    `update_state`), if the security model allows it: a full state a peer sends must not smuggle in unsigned entries;
  - compaction: drop superseded entries (older versions of the same `author:id`), cap entries per author;
  - sharding the directory (for example by key prefix) so each contract stays small.
- Any change to `log.wasm` changes every log's contract key: plan the migration like the earlier ones (sweep,
  `legacy.ts`), and say what happens to readers on old builds.
- Tests: a state at the measured size validates under the limit; an entry with a bad signature is still refused.
- Docs: CHANGELOG, CONTEXT.md (the invariant), README if operators must act.

Workaround until then (operators): start a new node from a copy of an old node's data directory that already holds
the directory state.

## Measurements (2026-12-15)
Tool: `log-contract/examples/validate_bench.rs` (synthetic `directory` states: hello-shaped bodies, every entry from
a distinct author, PoW-ground v2 or legacy v1). Times are one `validate_state` call, on a 4-core Xeon 2.3 GHz.

| state | native, `opt-level = "z"` (the release profile) | native, `opt-level = 3` | WASM (wasmtime), `"z"` | WASM, `3` |
|---|---|---|---|---|
| 1 000 v2, 0.48 MB | 2 333 ms | — | 138 ms | 105 ms |
| 10 000 v2, 4.9 MB | 23 500 ms | 492 ms | 1 475 ms | — |
| 2 000 v1, 4 KB bodies, 8.7 MB | 4 749 ms | — | — | — |

- Cost is linear in entries and barely depends on body size: it is the signature check (~140 µs per entry in WASM).
- Live `directory` (2026-12-15, read through the attester): 4 541 entries, 3.7 MB, **79 authors**, one author with
  1 332 entries; all `hello`; 2 323 legacy v1 and 2 218 v2; **4 234 carry a Viso delegation (`cert`)**, so two
  signatures each.
- The same shape synthetically (4 541 `cert` entries, 3.6 MB): 1 147 ms in WASM at wasmtime defaults; **2 125 ms with
  the node's settings** (Cranelift `OptLevel::None`, as freenet-core ran it Feb-Dec 2026, explicit bounds checks under
  a 256 MiB reservation, epoch interruption). The VPS node passes 5 s on it, so that host is at least ~2.5x slower than
  the 4-core Xeon here: the per-entry budget must hold for slow hosts, not this one.
- So the cap is not the problem; the growth is: 57 `hello`s per author on average where one each would do (79 entries,
  ~40 ms).
- The native `"z"` numbers only matter for tools and tests that link the crate natively.
- Growth: a `hello` is not a state slot (`ui/src/logfold.ts` `STATE_SUBJECT`), so each one is a new entry: one per
  user per week or name change, never replaced. The `directory` is a shared log without an owner, so past
  `MAX_ENTRIES` it refuses new entries ("log is full") instead of evicting old ones.

## Design (2026-12-15)
The cost was the growth, not the contract, so `log.wasm` stays as it is:
- `hello` is a state slot (`ui/src/logfold.ts` `STATE_SUBJECT`): one entry per author, the newest replaces the older.
- `announceIdentity`, online, sends one only once the log is read (`hasLoadedLog`); unread, its own last hello looked
  missing. Offline it is queued as before (a needless one only replaces the author's own slot).
- New shared log `people` (a new name, so only its own key is new; `legacy.ts` probes no older builds for it).
  Readers (Explore names and lane weights, the attester's AI helper and sweep) take `people` and `directory`
  together; the attester tolerates a `directory` its node cannot validate.
- The hello is also written to `directory` (one slot per author) while older builds and the fedlink bridge read only
  that. Drop that write, and the `directory` reads, once fedlink reads `people` and older builds are gone.
- Limit: one entry per persona with a delegation took over 1 ms to validate on the VPS, so `people` reaches the 5 s
  wall at a few thousand personas. Before that: shard it (for example by key prefix).

## Status
🟢 DONE (2026-12-15) for the growth; sharding `people` when it nears a few thousand personas is the follow-up.
