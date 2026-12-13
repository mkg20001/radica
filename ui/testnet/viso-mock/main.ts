// The mock Viso page (TASK-093): one button per test persona, and Deny. Markup in index.html (ids #personas, #deny,
// #error); no inline script, the Freenet shell's CSP allows only this module.
import { toBase58 } from "../../src/base58.ts";
import { PERSONAS, personaPubkey, type Persona } from "../personas.ts";
import { answer, denied, parseRequest } from "./handoff.ts";

/** Leave for `href` as Radica's `goTo` does: through the Freenet shell when framed, else directly. */
function goTo(href: string): void {
  if (window.parent !== window) {
    const targetOrigin = location.origin && location.origin !== "null" ? location.origin : "*";
    parent.postMessage({ __freenet_shell__: true, type: "navigate", href }, targetOrigin);
  } else {
    location.href = href;
  }
}

const errorEl = document.getElementById("error") as HTMLElement | null;
function showError(msg: string): void {
  if (!errorEl) return;
  errorEl.textContent = msg;
  errorEl.hidden = false;
}

function personaButton(p: Persona, onPick: (p: Persona) => void, enabled: boolean): HTMLLIElement {
  const li = document.createElement("li");
  const b = document.createElement("button");
  b.type = "button";
  b.disabled = !enabled;
  const pk = personaPubkey(p.seed);
  const name = document.createElement("span");
  name.className = "persona-name";
  name.textContent = p.name;
  const key = document.createElement("span");
  key.className = "persona-key";
  key.textContent = `${toBase58(Uint8Array.from(pk.match(/../g)!, (x) => parseInt(x, 16))).slice(0, 8)}…`;
  key.title = pk;
  b.append(name, key);
  if (p.poh) {
    const poh = document.createElement("span");
    poh.className = "persona-poh";
    poh.textContent = "PoH";
    poh.title = "Attested by the testnet's test PoH issuer";
    b.append(poh);
  }
  b.addEventListener("click", () => onPick(p));
  li.append(b);
  return li;
}

const req = parseRequest(location.search, location.host);
const list = document.getElementById("personas");
const deny = document.getElementById("deny") as HTMLButtonElement | null;
let busy = false;

const pick = async (p: Persona) => {
  if (busy || req instanceof Error) return;
  busy = true;
  try {
    goTo(await answer(req, p, Date.now()));
  } catch (e) {
    busy = false;
    showError(`Could not answer the sign-in: ${e instanceof Error ? e.message : String(e)}`);
  }
};

if (req instanceof Error) showError(req.message);
list?.replaceChildren(...PERSONAS.map((p) => personaButton(p, (x) => void pick(x), !(req instanceof Error))));
if (deny) {
  deny.disabled = req instanceof Error;
  deny.addEventListener("click", () => {
    if (!(req instanceof Error) && !busy) goTo(denied(req));
  });
}
