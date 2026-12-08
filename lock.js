// Face ID lock: a passkey made on this phone (WebAuthn, platform authenticator). Opening the app asks for it;
// so does coming back after 2 minutes away. It guards the screen of this phone only: there is no server, so the
// passkey is a key to the door, not to the data, which stays in this browser either way.

const KEY = "tri.lock";
const AWAY_MS = 2 * 60 * 1000;
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

const saved = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
export const lockOn = () => !!saved()?.id;

export async function lockAvailable() {
  try { return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch { return false; }
}

// Asks for Face ID (or the phone's passcode) against the saved passkey. Resolves true when it passes.
export async function verify() {
  const s = saved(); if (!s) return true;
  try {
    await navigator.credentials.get({ publicKey: { challenge: rand(32), allowCredentials: [{ type: "public-key", id: unb64(s.id) }], userVerification: "required", timeout: 60000 } });
    return true;
  } catch { return false; }
}

export async function enableLock() {
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: rand(32), rp: { name: "Tri" },
    user: { id: rand(16), name: "Tri lock", displayName: "Tri lock" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
    timeout: 60000,
  } });
  localStorage.setItem(KEY, JSON.stringify({ id: b64(cred.rawId) }));
}

export async function disableLock() {
  if (!(await verify())) return false;
  localStorage.removeItem(KEY);
  return true;
}

// ---------- the lock screen ----------
let el, hiddenAt = 0, busy = false;
function show() {
  if (el) return;
  el = document.createElement("div");
  el.className = "lock";
  el.innerHTML = `<img src="icons/icon-192.png" alt="" width="84" height="84"/><div class="lock-title">Tri is locked</div>
    <button class="btn primary" data-unlock>Unlock with Face ID</button>
    <button class="lock-reset" data-reset>Can't unlock?</button>`;
  el.onclick = async (e) => {
    if (e.target.closest("[data-unlock]")) unlock();
    else if (e.target.closest("[data-reset]")) {
      if (!confirm("Without Face ID the only way in is to erase Tri on this phone: your plan settings, everything you've marked and the intervals.icu key. You can restore a backup afterwards. Erase?")) return;
      for (const k of Object.keys(localStorage)) if (k.startsWith("tri.")) localStorage.removeItem(k);
      location.reload();
    }
  };
  document.body.append(el);
  document.documentElement.classList.add("locked");
}
async function unlock() {
  if (busy) return; busy = true;
  const ok = await verify();
  busy = false;
  if (ok && el) { el.remove(); el = null; document.documentElement.classList.remove("locked"); }
}

// Call once at start, before anything is drawn.
export function guard() {
  if (lockOn()) { show(); unlock(); } // Safari may want a tap first; the button is there for that
  document.addEventListener("visibilitychange", () => {
    if (!lockOn()) return;
    if (document.hidden) hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > AWAY_MS) { show(); unlock(); }
  });
}
