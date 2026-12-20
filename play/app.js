// ManaFold Play (web): joins the same live rooms as the Android app.
// Numbers are always sent as "add this much", so taps from several phones at once all count.
import { firebaseConfig } from "./config.js";

const FB = "https://www.gstatic.com/firebasejs/10.14.1/";
const COLOURS = ["#D7263D", "#1D5FE0", "#0E9F5E", "#7B3FE4", "#E0700F", "#0A9BAF", "#D63384", "#475A7A"];
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem("mf." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("mf." + k, JSON.stringify(v)); } catch {} },
};

let fb = null;          // firebase functions, loaded on first use
let db = null, uid = null;
let code = null, roomRef = null, unsub = [], room = null;
let mySeats = [], mineOnly = true;
let undo = [];
let logBuf = {}, logTimer = null;
let prevLife = {}, bursts = {};
let wake = null;
let sheet = null;       // which sheet is open
let layoutKey = "";

// ---------- Firebase ----------
async function connect() {
  if (db) return;
  if (!firebaseConfig) throw new Error("Live games aren't set up yet. Ask the host to finish the cloud setup.");
  const [app, auth, rtdb] = await Promise.all([
    import(FB + "firebase-app.js"), import(FB + "firebase-auth.js"), import(FB + "firebase-database.js"),
  ]);
  fb = { ...auth, ...rtdb };
  const a = app.initializeApp(firebaseConfig);
  db = rtdb.getDatabase(a);
  const au = auth.getAuth(a);
  const cred = au.currentUser ? { user: au.currentUser } : await auth.signInAnonymously(au);
  uid = cred.user.uid;
}

function newCode() { let s = ""; for (let i = 0; i < 4; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]; return s; }

async function host() {
  const count = +document.querySelector("#segCount .on").dataset.v;
  const start = +document.querySelector("#segLife .on").dataset.v;
  await connect();
  const me = myName();
  for (let attempt = 0; attempt < 8; attempt++) {
    const c = newCode();
    const now = Date.now();
    const s = {};
    for (let i = 0; i < 6; i++) s[i] = { name: i === 0 && me ? me : "Player " + (i + 1), color: i, life: start, poison: 0, tax: 0 };
    const res = await fb.runTransaction(fb.ref(db, "rooms/" + c), (cur) => {
      if (cur && cur.last && cur.last > now - 12 * 3600e3) return; // in use: abort
      return { v: 1, host: uid, created: now, last: now, count, start, monarch: -1, s };
    });
    if (res.committed) { mySeats = [0]; return enter(c); }
  }
  throw new Error("Couldn't find a free room code. Try again.");
}

async function join(raw) {
  const c = String(raw || "").trim().toUpperCase();
  if (!/^[A-HJ-NP-Z2-9]{4}$/.test(c)) throw new Error("Room codes are 4 letters or numbers.");
  await connect();
  const snap = await fb.get(fb.ref(db, "rooms/" + c));
  if (!snap.exists()) throw new Error("No room called " + c + ". Check the code with the host.");
  mySeats = store.get("seats." + c, []);
  return enter(c, mySeats.length === 0);
}

function enter(c, pickSeats) {
  code = c; store.set("lastCode", c);
  roomRef = fb.ref(db, "rooms/" + c);
  undo = []; prevLife = {}; bursts = {};
  $("start").classList.add("hide"); $("board").classList.remove("hide");
  $("codeTxt").textContent = c;
  const presence = fb.ref(db, "rooms/" + c + "/phones/" + uid);
  fb.onDisconnect(presence).remove();
  announce();
  unsub.push(fb.onValue(roomRef, (s) => {
    if (!s.exists()) { toast("The host closed the room."); leave(); return; }
    room = s.val(); render();
  }, () => { toast("Lost the room."); leave(); }));
  unsub.push(fb.onValue(fb.ref(db, ".info/connected"), (s) => {
    const on = s.val() === true;
    $("dot").classList.toggle("live", on);
    if (on) { fb.onDisconnect(presence).remove(); announce(); }
  }));
  keepAwake();
  if (pickSeats) openSheet("seats");
}

function leave() {
  unsub.forEach((u) => u()); unsub = [];
  if (roomRef && uid) fb.remove(fb.ref(db, "rooms/" + code + "/phones/" + uid)).catch(() => {});
  code = null; roomRef = null; room = null; layoutKey = ""; closeSheet();
  $("board").classList.add("hide"); $("start").classList.remove("hide");
  if (wake) { wake.release().catch(() => {}); wake = null; }
}

function announce() {
  if (!code || !uid) return;
  fb.set(fb.ref(db, "rooms/" + code + "/phones/" + uid), { name: myName() || "iPhone", seats: mySeats.join(","), at: fb.serverTimestamp() }).catch(() => {});
}

// ---------- Changes ----------
/** Add amounts, e.g. {"s/1/life": -3}. Recorded for Undo and the room's change list. */
function add(changes, { record = true } = {}) {
  if (!roomRef) return;
  const u = { last: fb.serverTimestamp() };
  for (const [k, d] of Object.entries(changes)) if (d) u[k] = fb.increment(d);
  fb.update(roomRef, u);
  if (record) {
    undo.push(changes); if (undo.length > 100) undo.shift();
    for (const [k, d] of Object.entries(changes)) logBuf[k] = (logBuf[k] || 0) + d;
    clearTimeout(logTimer); logTimer = setTimeout(flushLog, 1500);
  }
  $("undoBtn").disabled = undo.length === 0;
}

function undoLast() {
  const last = undo.pop(); if (!last) return;
  const inv = {}; for (const [k, d] of Object.entries(last)) inv[k] = -d;
  add(inv, { record: false });
  for (const [k, d] of Object.entries(inv)) logBuf[k] = (logBuf[k] || 0) + d;
  clearTimeout(logTimer); logTimer = setTimeout(flushLog, 1500);
  $("undoBtn").disabled = undo.length === 0;
}

function flushLog() {
  if (!roomRef || !room) { logBuf = {}; return; }
  const lines = [];
  for (const [k, d] of Object.entries(logBuf)) {
    if (!d) continue;
    const [, i, f, j] = k.split("/");
    const who = seat(i).name, sign = d > 0 ? "+" + d : "−" + -d;
    if (f === "life") lines.push(who + " " + sign);
    else if (f === "poison") lines.push(who + " poison " + sign);
    else if (f === "cmd") lines.push(who + " cmd dmg from " + seat(+j % PARTNER_KEY).name + (+j >= PARTNER_KEY ? " (partner)" : "") + " " + sign);
  }
  logBuf = {};
  if (!lines.length) return;
  fb.push(fb.ref(db, "rooms/" + code + "/log"), { by: (myName() || "iPhone").slice(0, 40), t: lines.join(", ").slice(0, 140), at: fb.serverTimestamp() }).catch(() => {});
}

function setField(path, value) { if (roomRef) fb.update(roomRef, { [path]: value, last: fb.serverTimestamp() }); }

function newGame() {
  const u = { last: fb.serverTimestamp(), monarch: -1 };
  for (let i = 0; i < 6; i++) { u[`s/${i}/life`] = room.start || 40; u[`s/${i}/poison`] = 0; u[`s/${i}/tax`] = 0; u[`s/${i}/cmd`] = null; u[`s/${i}/x`] = null; }
  fb.update(roomRef, u); undo = []; $("undoBtn").disabled = true;
}

// ---------- Reading the room ----------
function seat(i) {
  const s = (room && room.s && room.s[i]) || {};
  const cmd = s.cmd || {};
  const life = s.life ?? 40, poison = s.poison ?? 0, tax = s.tax ?? 0;
  const out = life <= 0 || poison >= 10 || Object.values(cmd).some((v) => v >= 21);
  return { i: +i, name: s.name || "Player " + (+i + 1), color: COLOURS[(s.color ?? +i) % COLOURS.length], life, poison, tax, cmd, out, partner: s.pt === 1 };
}
function active() { const n = Math.min(6, Math.max(2, room?.count || 4)); return [...Array(n).keys()].map(seat); }
function myName() { return ($("nameIn").value || store.get("name", "")).trim().slice(0, 30); }

// Every commander that can hit seat p: each opponent's, plus their partner's (key + 100).
const PARTNER_KEY = 100;
function sources(p, seats) {
  const out = [];
  seats.filter((o) => o.i !== p.i).forEach((o) => {
    out.push({ key: o.i, label: o.name });
    if (o.partner) out.push({ key: o.i + PARTNER_KEY, label: o.name + " (partner)" });
  });
  return out;
}

// ---------- Drawing ----------
const CROWN = '<svg viewBox="0 0 24 24"><path fill="#E8C26A" d="M3 18h18l-1.5-10-4.5 4-3-6-3 6-4.5-4z"/></svg>';

function render() {
  if (!room) return;
  const seats = active();
  // Running "+3 / −7" tally per seat, from any phone.
  const now = Date.now();
  seats.forEach((p) => {
    const before = prevLife[p.i];
    if (before != null && before !== p.life) {
      const b = bursts[p.i] && now - bursts[p.i].t < 1600 ? bursts[p.i].v : 0;
      bursts[p.i] = { v: b + (p.life - before), t: now };
      setTimeout(render, 1700);
    }
    prevLife[p.i] = p.life;
  });
  const mineSet = seats.filter((p) => mySeats.includes(p.i));
  const showMine = mineOnly && mineSet.length > 0;
  $("viewBtn").textContent = showMine ? "ALL PLAYERS" : "MY SEATS";
  $("viewBtn").classList.toggle("hide", mineSet.length === 0 || mineSet.length === seats.length);
  const strip = $("strip"), grid = $("grid");
  const shown = showMine ? mineSet : seats;
  const others = showMine ? seats.filter((p) => !mySeats.includes(p.i)) : [];
  // Only rebuild when the layout changes; otherwise just update the numbers, so a finger held
  // on a panel never loses the element it's pressing.
  const key = JSON.stringify([showMine, shown.map((p) => [p.i, p.name, p.color, p.out]), others.map((p) => [p.i, p.name, p.color, p.out]), seats.map((p) => [p.name, p.partner]), room.monarch]);
  if (key !== layoutKey) {
    layoutKey = key;
    strip.classList.toggle("hide", others.length === 0);
    strip.innerHTML = others.map((p) => `<button data-seat="${p.i}" style="background:${p.color}59"><span>${esc(p.name)}</span><b id="st-${p.i}"></b></button>`).join("");
    grid.className = "grid" + (showMine ? " mine" : "") + (!showMine && shown.length === 4 ? " c2" : "") + (!showMine && shown.length >= 5 ? " c3" : "");
    grid.innerHTML = shown.map((p) => panel(p, seats)).join("");
  }
  const txt = (id, v) => { const el = $(id); if (el && el.textContent !== String(v)) el.textContent = v; };
  others.forEach((p) => txt("st-" + p.i, p.out ? "OUT" : p.life));
  shown.forEach((p) => {
    txt("lf-" + p.i, p.life); txt("po-" + p.i, p.poison); txt("tx-" + p.i, p.tax);
    const b = bursts[p.i] && Date.now() - bursts[p.i].t < 1600 ? bursts[p.i].v : 0;
    txt("bu-" + p.i, b ? (b > 0 ? "+" + b : "−" + -b) : "");
    const most = Math.max(0, ...Object.values(p.cmd));
    const ct = $("ct-" + p.i); if (ct) { txt("ct-" + p.i, most); ct.parentElement.classList.toggle("hit", most > 0); }
    sources(p, seats).forEach((s) => {
      const el = $(`cv-${p.i}-${s.key}`); if (!el) return;
      const v = p.cmd[s.key] || 0;
      txt(`cv-${p.i}-${s.key}`, v); el.parentElement.classList.toggle("hit", v > 0);
    });
  });
  if (sheet) drawSheet();
}

function panel(p, seats) {
  const src = sources(p, seats);
  // Lots of opponents: one button that opens every commander's damage, like the Android board.
  void src;
  const chips = `<button data-cmd="${p.i}">CMDR DMG<span class="v" id="ct-${p.i}"></span></button>`;
  const monarch = room.monarch === p.i ? CROWN : "";
  return `<div class="panel${p.out ? " out" : ""}" style="background:linear-gradient(160deg,${p.color},${p.color}AA 60%,#0C0C0F)">
    <button class="pname" data-name="${p.i}">${monarch}${esc(p.name)}</button>
    <div class="cmds">${chips}</div>
    <div class="life">
      <div class="tap l" data-life="${p.i}" data-d="-1"><span class="sym">−</span></div>
      <div class="tap r" data-life="${p.i}" data-d="1"><span class="sym">+</span></div>
      <div class="burst" id="bu-${p.i}"></div>
      <div class="n" id="lf-${p.i}"></div>
    </div>
    <div class="ctrs">
      <button data-ctr="poison" data-seat-i="${p.i}">POISON<b id="po-${p.i}"></b></button>
      <button data-ctr="tax" data-seat-i="${p.i}">TAX<b id="tx-${p.i}"></b></button>
    </div>
    ${p.out ? '<div class="outtag">OUT</div>' : ""}
  </div>`;
}

// ---------- Sheets ----------
function openSheet(kind, i) { sheet = { kind, i }; drawSheet(); }
function closeSheet() { sheet = null; $("sheetHost").innerHTML = ""; }

function drawSheet() {
  if (!sheet || !room) return;
  const seats = active();
  let html = "";
  if (sheet.kind === "seats") {
    html = `<h2>Which seat is yours?</h2><p class="lbl">Tap every seat this phone is playing. Your seat shows big; everyone else sits in a strip on top.</p>
      <div class="seats">${seats.map((p) => `<button data-pick="${p.i}" class="${mySeats.includes(p.i) ? "on" : ""}" style="background:${mySeats.includes(p.i) ? p.color + "99" : "transparent"}">${esc(p.name)}</button>`).join("")}</div>
      <button class="btn main" data-close>Done</button>`;
  } else if (sheet.kind === "seat") {
    const p = seat(sheet.i);
    html = `<h2>${esc(p.name)}</h2>
      <div class="row"><input id="renameIn" class="field" maxlength="30" value="${esc(p.name)}"><button class="tb" data-rename="${p.i}" style="height:52px">SAVE</button></div>
      <div class="lbl">Commander damage taken</div>
      ${sources(p, seats).map((s) => `<div class="cd"><span>from ${esc(s.label)}</span><button data-cd="${p.i}/${s.key}" data-d="-1">−</button><b>${p.cmd[s.key] || 0}</b><button data-cd="${p.i}/${s.key}" data-d="1">+</button></div>`).join("")}
      <button class="btn ghost" data-partner="${p.i}">${p.partner ? "Partner commanders: on" : "Partner commanders: off"}</button>
      <button class="btn ghost" data-monarch="${p.i}">${room.monarch === p.i ? "Take away the Monarch" : "Give the Monarch"}</button>
      <button class="btn main" data-close>Done</button>`;
  } else if (sheet.kind === "menu") {
    const log = room.log ? Object.values(room.log).slice(-6).reverse() : [];
    const phones = room.phones ? Object.keys(room.phones).length : 1;
    html = `<h2>Room ${esc(code)}</h2><p class="lbl">${phones} phone${phones === 1 ? "" : "s"} connected. Read the code out so others can join.</p>
      ${onAndroid ? `<a class="btn main" href="manafold://room/${esc(code)}">Open in the ManaFold app</a>` : ""}
      <button class="btn ghost" data-open="seats">Change my seats</button>
      <button class="btn ghost" data-newgame>New game (reset everyone)</button>
      ${log.length ? `<div class="lbl">Latest changes</div><div class="log">${log.map((l) => `<div>${esc(l.by)}: ${esc(l.t)}</div>`).join("")}</div>` : ""}
      <button class="btn ghost" data-leave style="border-color:var(--ash);color:var(--sm)">Leave room</button>
      <button class="btn main" data-close>Back to the game</button>`;
  }
  const keepInput = document.activeElement && document.activeElement.id === "renameIn";
  if (keepInput) return; // don't wipe what someone is typing
  $("sheetHost").innerHTML = `<div class="scrim" data-scrim><div class="sheet">${html}</div></div>`;
}

// ---------- Input ----------
let hold = null;
function startHold(el, quick, long) {
  let fired = false;
  let reps = 0;
  const t1 = setTimeout(() => { fired = true; long(); hold.rep = setInterval(() => { if (++reps > 15) { clearInterval(hold.rep); return; } long(); }, 600); }, 450);
  hold = { el, t1, rep: null, end() { clearTimeout(t1); clearInterval(this.rep); if (!fired) quick(); hold = null; } };
}

document.addEventListener("pointerdown", (e) => {
  const lifeEl = e.target.closest("[data-life]");
  const ctr = e.target.closest("[data-ctr]");
  if (lifeEl) {
    const i = lifeEl.dataset.life, d = +lifeEl.dataset.d;
    startHold(lifeEl, () => add({ [`s/${i}/life`]: d }), () => add({ [`s/${i}/life`]: d * 10 }));
  } else if (ctr) {
    const i = ctr.dataset.seatI, k = ctr.dataset.ctr, step = k === "tax" ? 2 : 1;
    startHold(ctr, () => add({ [`s/${i}/${k}`]: step }), () => { if (seat(i)[k] > 0) add({ [`s/${i}/${k}`]: -Math.min(step, seat(i)[k]) }); });
  }
});
["pointerup", "pointercancel", "touchend"].forEach((ev) => document.addEventListener(ev, (e) => {
  if (!hold) return;
  if (ev !== "pointercancel") hold.end(); else { clearTimeout(hold.t1); clearInterval(hold.rep); hold = null; }
}, true));

document.addEventListener("click", (e) => {
  const t = e.target;
  const q = (sel) => t.closest(sel);
  let el;
  if ((el = q("[data-name]"))) openSheet("seat", +el.dataset.name);
  else if ((el = q("[data-cmd]"))) openSheet("seat", +el.dataset.cmd);
  else if ((el = q(".strip [data-seat]"))) openSheet("seat", +el.dataset.seat);
  else if ((el = q("[data-cd]"))) {
    const [i, from] = el.dataset.cd.split("/"); const d = +el.dataset.d;
    const cur = seat(i).cmd[from] || 0;
    if (d < 0 && cur <= 0) return;
    add({ [`s/${i}/cmd/${from}`]: d, [`s/${i}/life`]: -d }); // commander damage is also life loss
  } else if ((el = q("[data-pick]"))) {
    const i = +el.dataset.pick;
    mySeats = mySeats.includes(i) ? mySeats.filter((x) => x !== i) : [...mySeats, i].sort();
    store.set("seats." + code, mySeats);
    // First seat claimed: put your name on it if it still has a placeholder.
    const me = myName();
    if (mySeats.includes(i) && me && /^Player \d$/.test(seat(i).name) && mySeats.length === 1) setField(`s/${i}/name`, me);
    announce(); layoutKey = ""; render(); drawSheet();
  } else if ((el = q("[data-rename]"))) {
    const v = $("renameIn").value.trim().slice(0, 30);
    if (v) setField(`s/${el.dataset.rename}/name`, v);
    $("renameIn").blur(); closeSheet();
  } else if ((el = q("[data-monarch]"))) {
    const i = +el.dataset.monarch; setField("monarch", room.monarch === i ? -1 : i); closeSheet();
  } else if ((el = q("[data-partner]"))) {
    const i = +el.dataset.partner; setField(`s/${i}/pt`, seat(i).partner ? 0 : 1);
  } else if (q("[data-newgame]")) { newGame(); closeSheet(); }
  else if (q("[data-leave]")) leave();
  else if ((el = q("[data-open]"))) openSheet(el.dataset.open);
  else if (q("[data-close]")) closeSheet();
  else if (t.matches("[data-scrim]")) closeSheet();
});

$("menuBtn").onclick = () => openSheet("menu");
$("roomPill").onclick = () => openSheet("menu");
$("undoBtn").onclick = undoLast;
$("viewBtn").onclick = () => { mineOnly = !mineOnly; store.set("mineOnly", mineOnly); layoutKey = ""; render(); };
document.querySelectorAll(".seg").forEach((seg) => seg.addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  seg.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
}));

function busy(btn, on, label) { btn.disabled = on; if (label) btn.textContent = label; }
$("joinBtn").onclick = async () => {
  $("startErr").textContent = ""; busy($("joinBtn"), true, "Joining…");
  try { await join($("codeIn").value); } catch (err) { $("startErr").textContent = err.message || "Couldn't join."; }
  busy($("joinBtn"), false, "Join");
};
$("hostBtn").onclick = async () => {
  $("startErr").textContent = ""; busy($("hostBtn"), true, "Starting…");
  try { await host(); } catch (err) { $("startErr").textContent = err.message || "Couldn't start a room."; }
  busy($("hostBtn"), false, "Host");
};
$("codeIn").addEventListener("input", (e) => { e.target.value = e.target.value.toUpperCase().split("").filter((c) => CODE_CHARS.includes(c)).join("").slice(0, 4); });
$("codeIn").addEventListener("keydown", (e) => { if (e.key === "Enter") $("joinBtn").click(); });
$("nameIn").value = store.get("name", "");
$("nameIn").addEventListener("input", (e) => store.set("name", e.target.value.trim().slice(0, 30)));
mineOnly = store.get("mineOnly", !(Math.min(innerWidth, innerHeight) >= 600 || innerWidth >= 900));
// A link like …/#K7QX fills the code in.
const fromLink = location.hash.replace("#", "").toUpperCase();
if (/^[A-HJ-NP-Z2-9]{4}$/.test(fromLink)) $("codeIn").value = fromLink;
else $("codeIn").value = store.get("lastCode", "") || "";
// Android phones can hand the room to the ManaFold app (same room, host's settings come across). Other devices keep this page.
const onAndroid = /Android/i.test(navigator.userAgent);
function appLink() {
  const c = $("codeIn").value;
  const ok = onAndroid && /^[A-HJ-NP-Z2-9]{4}$/.test(c);
  $("appBtn").classList.toggle("hide", !ok); $("appHint").classList.toggle("hide", !ok);
  if (ok) $("appBtn").href = "manafold://room/" + c;
}
$("codeIn").addEventListener("input", appLink);
appLink();

// ---------- Keep the screen on, toasts, offline ----------
async function keepAwake() {
  try { if ("wakeLock" in navigator && document.visibilityState === "visible" && code) wake = await navigator.wakeLock.request("screen"); } catch {}
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && code) keepAwake(); });
function toast(msg) {
  const d = document.createElement("div"); d.className = "toast"; d.textContent = msg; document.body.appendChild(d);
  setTimeout(() => d.remove(), 3000);
}
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
