# TASK-066: write limits in log-contract for DMs and chat rooms (deferred)

## Context & Goal
`log-contract` accepts a v2 entry from anyone with 12 bits of PoW (`POW_BITS`). For `room/`, `dm/` and `community-chat/` logs, once `MAX_ENTRIES` (10 000) is reached the contract drops others' oldest entries. Anyone who knows a room id or a DM pair can flood that log and push real messages out. Encryption still keeps the content private, so the risk is availability, not privacy.

No attack has been seen. **Deferred:** any change to `log-contract` changes its WASM hash, so every log moves to a new key and has to be carried forward (`legacy.ts`, `LEGACY`, see TASK-062/063). Do this only together with the next `log-contract` re-key that happens for another reason, or earlier if a real flood shows up.

## Requirements
- `dm/<pkA>:<pkB>`: accept only entries whose `author` is pkA or pkB (both keys are already in the parameters). No new state, so delivery order does not matter.
- `room/` and `community-chat/`: a cap of entries per author, so a single key fills only its own share and cannot evict other members' messages. Alternative: a higher `POW_BITS` for these logs only.
- Old entries stay readable through carry-forward; the client fold (`shared/roomFold.js`) stays authoritative for roster and moderation.
- Carry-forward must not get stuck on the stricter rules. Old states can hold entries the new contract refuses (a non-participant in a DM, an author over the cap), and `push` sends the whole state, which the contract rejects as a whole. Then that log is never carried and the client retries on every open. Both fixes are needed:
  - client: before pushing an old generation, filter its entries with the new rules (next to `compactLog` in `fromLegacy`, `ui/src/network.ts`);
  - contract: in `update_state`, drop the entries over the per-author cap instead of refusing the update; refuse only forged entries.
- Release steps: rebuild `log.wasm`, move the old `CURRENT.log` hash to the front of `LEGACY.log` (`ui/src/legacy.ts`, `legacy.test.ts`), publish the app (`npm run freenet:update`), redeploy attester and bridge-matrix, and add an `updates.ts` entry asking users to open their chats once.
- Out of scope: a dedicated room contract with roster or epoch (the River approach). Reconsider only if the per-author cap is not enough against a real flood.

## Status
⚪ TODO (deferred: bundle with the next `log-contract` re-key)
