"use strict";

const $ = (sel) => document.querySelector(sel);
const state = { conv: null, mode: "jarvis", config: null, busy: false, speak: false };

// ---------- tiny, safe markdown renderer (escapes all HTML first) ----------
function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function inline(s) {
  return s
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}
function markdown(src) {
  const lines = esc(src).split("\n");
  const out = [];
  let list = null, para = [], code = null, table = null;
  const flushPara = () => { if (para.length) { out.push("<p>" + inline(para.join("<br>")) + "</p>"); para = []; } };
  const flushList = () => { if (list) { out.push(`<${list.tag}>` + list.items.map((i) => `<li>${inline(i)}</li>`).join("") + `</${list.tag}>`); list = null; } };
  const flushTable = () => {
    if (!table) return;
    const rows = table.filter((r) => !/^\|?\s*:?-{2,}/.test(r));
    const cells = (r) => r.replace(/^\||\|$/g, "").split("|").map((c) => inline(c.trim()));
    out.push("<table>" + rows.map((r, i) => "<tr>" + cells(r).map((c) => (i === 0 ? `<th>${c}</th>` : `<td>${c}</td>`)).join("") + "</tr>").join("") + "</table>");
    table = null;
  };
  const flushAll = () => { flushPara(); flushList(); flushTable(); };
  for (const line of lines) {
    if (code !== null) {
      if (line.startsWith("```")) { out.push("<pre><code>" + code.join("\n") + "</code></pre>"); code = null; }
      else code.push(line);
      continue;
    }
    if (line.startsWith("```")) { flushAll(); code = []; continue; }
    let m;
    if ((m = line.match(/^(#{1,4})\s+(.*)/))) { flushAll(); const n = Math.min(m[1].length + 2, 6); out.push(`<h${n}>${inline(m[2])}</h${n}>`); continue; }
    if (line.trim().startsWith("|")) { flushPara(); flushList(); (table = table || []).push(line.trim()); continue; }
    flushTable();
    if ((m = line.match(/^\s*[-*•]\s+(.*)/))) { flushPara(); if (!list || list.tag !== "ul") { flushList(); list = { tag: "ul", items: [] }; } list.items.push(m[1]); continue; }
    if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) { flushPara(); if (!list || list.tag !== "ol") { flushList(); list = { tag: "ol", items: [] }; } list.items.push(m[1]); continue; }
    if (!line.trim()) { flushAll(); continue; }
    flushList();
    para.push(line);
  }
  if (code !== null) out.push("<pre><code>" + code.join("\n") + "</code></pre>");
  flushAll();
  return out.join("");
}

// ---------- API ----------
async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  if (res.status === 401) { location.href = "/login"; throw new Error("Signed out"); }
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json();
}

// ---------- rendering ----------
function addMessage(role, text, activity = []) {
  const el = document.createElement("div");
  el.className = `msg ${role}`;
  if (role === "user") el.textContent = text;
  else {
    el.innerHTML = '<div class="body"></div><div class="chips"></div>';
    el.querySelector(".body").innerHTML = markdown(text || "");
    setChips(el, activity);
  }
  $("#messages").appendChild(el);
  scrollDown();
  return el;
}
function setChips(el, activity) {
  const box = el.querySelector(".chips");
  box.innerHTML = "";
  [...new Set(activity)].forEach((a) => { const c = document.createElement("span"); c.className = "chip"; c.textContent = a; box.appendChild(c); });
}
function scrollDown() { const m = $("#messages"); m.scrollTop = m.scrollHeight; }

function showEmpty() {
  const name = state.config?.user_name && state.config.user_name !== "there" ? `, ${state.config.user_name}` : "";
  $("#messages").innerHTML = `<div class="empty"><h2>Hi${esc(name)}. What's on your mind?</h2>
    <p>Ask for help with anything: a decision, a plan, your money, your career, something you want to learn, or just how today is going.</p>
    <div class="starters"></div></div>`;
  const starters = [
    "Help me plan my week around what matters most",
    "I want to build a stronger financial cushion. Where do I start?",
    "Let's map out my next career move",
    "I'm feeling stuck and unmotivated lately",
  ];
  const box = $(".starters");
  starters.forEach((s) => { const b = document.createElement("button"); b.textContent = s; b.onclick = () => { $("#input").value = s; send(); }; box.appendChild(b); });
}

async function loadConversations() {
  const list = await api("/api/conversations");
  const nav = $("#conversations");
  nav.innerHTML = "";
  list.forEach((c) => {
    const a = document.createElement("a");
    a.href = "#"; a.textContent = c.title; a.title = c.title;
    if (state.conv && c.id === state.conv.id) a.className = "active";
    a.onclick = (e) => { e.preventDefault(); openConversation(c.id); $("#sidebar").classList.remove("open"); };
    nav.appendChild(a);
  });
  return list;
}

async function openConversation(id) {
  const conv = await api(`/api/conversations/${id}`);
  state.conv = conv;
  state.mode = conv.mode;
  $("#mode").value = conv.mode;
  $("#title").textContent = conv.title;
  $("#messages").innerHTML = "";
  if (!conv.messages.length) showEmpty();
  conv.messages.forEach((m) => addMessage(m.role, m.display_text, m.activity));
  loadConversations();
}

async function newConversation() {
  const conv = await api("/api/conversations", { method: "POST", body: JSON.stringify({ mode: $("#mode").value || "jarvis" }) });
  await openConversation(conv.id);
}

// ---------- chat ----------
async function send() {
  const input = $("#input");
  const text = input.value.trim();
  if (!text || state.busy) return;
  if (!state.conv) await newConversation();
  if ($(".empty")) $("#messages").innerHTML = "";
  input.value = ""; autosize();
  state.busy = true; $("#send").disabled = true;

  addMessage("user", text);
  const el = addMessage("assistant", "");
  const body = el.querySelector(".body");
  const status = document.createElement("div");
  status.className = "status"; status.textContent = "Thinking…";
  el.appendChild(status);
  let reply = "", activity = [];

  try {
    const res = await fetch(`/api/conversations/${state.conv.id}/chat`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text, mode: $("#mode").value }),
    });
    if (res.status === 401) { location.href = "/login"; return; }
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        if (!chunk.startsWith("data: ")) continue;
        const ev = JSON.parse(chunk.slice(6));
        if (ev.type === "text") { reply += ev.text; body.innerHTML = markdown(reply); status.textContent = ""; scrollDown(); }
        else if (ev.type === "status") status.textContent = ev.text;
        else if (ev.type === "activity") { activity.push(ev.text); setChips(el, activity); }
        else if (ev.type === "retry") { reply = ""; body.innerHTML = ""; }
        else if (ev.type === "error") { const e = document.createElement("div"); e.className = "error"; e.textContent = ev.text; el.appendChild(e); }
        else if (ev.type === "done") { state.conv.title = ev.title; state.conv.mode = $("#mode").value; $("#title").textContent = ev.title; }
      }
    }
  } catch (err) {
    const e = document.createElement("div"); e.className = "error"; e.textContent = "Couldn't reach Jarvis: " + err.message; el.appendChild(e);
  } finally {
    status.remove();
    state.busy = false; $("#send").disabled = false;
    if (state.speak && reply) speak(reply);
    loadConversations();
    input.focus();
  }
}

// ---------- voice ----------
// Prefer a female Indian English voice. Browsers don't expose a voice's gender, so we go by
// the names devices ship with (Windows/Edge: Neerja, Heera; Apple: Veena, Isha; Amazon/other:
// Aditi, Raveena, Kajal), then any other Indian English voice that isn't a known male one,
// then a female voice in another English accent. A voice you pick in the Voice panel wins.
const FEMALE = /neerja|heera|veena|isha|aditi|raveena|kajal|swara|lekha|ananya|priya|sangeeta|kalpana|female|samantha|serena|karen|moira|tessa|kate|zira|aria|jenny|sonia|libby|natasha/i;
const MALE = /ravi|rishi|prabhat|hemant|madhur|kunal|aarav|male|man\b|daniel|alex|fred|david|mark|guy|ryan|thomas|oliver/i;
const VOICE_KEY = "jarvis.voice";

function voices() { return "speechSynthesis" in window ? speechSynthesis.getVoices() : []; }
function isIndianEnglish(v) { return /^en[-_]IN/i.test(v.lang) || /india/i.test(v.name) && /^en/i.test(v.lang); }
function voiceScore(v) {
  const female = FEMALE.test(v.name) && !/\bmale\b/i.test(v.name.replace(/female/ig, ""));
  const male = MALE.test(v.name.replace(/female/ig, ""));
  let score = 0;
  if (isIndianEnglish(v)) score += 100;
  else if (/^hi[-_]IN/i.test(v.lang)) score += 40;      // Hindi voices read English with an Indian accent
  else if (/^en/i.test(v.lang)) score += 20;
  else return -1;
  if (female) score += 50;
  if (male) score -= 60;
  if (/natural|neural|enhanced|premium|online/i.test(v.name)) score += 10;  // better-sounding variants
  if (v.localService) score += 2;
  return score;
}
function bestVoice() {
  const all = voices();
  const saved = localStorage.getItem(VOICE_KEY);
  if (saved) { const v = all.find((x) => x.voiceURI === saved); if (v) return v; }
  return all.map((v) => [voiceScore(v), v]).filter(([s]) => s >= 0).sort((a, b) => b[0] - a[0])[0]?.[1] || null;
}
function speechChunks(text) {
  const plain = text.replace(/```[\s\S]*?```/g, " ").replace(/https?:\/\/\S+/g, "").replace(/[#*`>|_\[\]()]/g, "").replace(/\s+/g, " ").trim();
  // Short pieces avoid Chrome cutting off long speech and keep iOS responsive.
  return plain.match(/[^.!?।]+[.!?।]*\s*/g)?.reduce((acc, s) => {
    if (acc.length && (acc[acc.length - 1] + s).length < 220) acc[acc.length - 1] += s; else acc.push(s);
    return acc;
  }, []) || [];
}
function speak(text) {
  if (!("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  const voice = bestVoice();
  for (const chunk of speechChunks(text)) {
    const u = new SpeechSynthesisUtterance(chunk);
    if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = "en-IN";
    u.rate = 1; u.pitch = 1.05;
    speechSynthesis.speak(u);
  }
}
if ("speechSynthesis" in window) { speechSynthesis.getVoices(); speechSynthesis.onvoiceschanged = () => {}; }

function voicePanel(bodyEl) {
  const all = voices().filter((v) => voiceScore(v) >= 0).sort((a, b) => voiceScore(b) - voiceScore(a));
  if (!all.length) { bodyEl.innerHTML = '<p class="sub">This browser has no voices for reading aloud.</p>'; return; }
  const current = bestVoice();
  bodyEl.innerHTML = `<p class="sub">Jarvis picks a female Indian English voice when your device has one. Choose another here; it's saved on this device.</p>
    <div class="row"><select id="voice-select" class="grow"></select><button id="voice-test">Test</button></div>
    <p class="sub" id="voice-note"></p>`;
  const sel = bodyEl.querySelector("#voice-select");
  const auto = document.createElement("option"); auto.value = ""; auto.textContent = "Automatic (female, Indian English)"; sel.appendChild(auto);
  all.forEach((v) => { const o = document.createElement("option"); o.value = v.voiceURI; o.textContent = `${v.name} (${v.lang})`; sel.appendChild(o); });
  sel.value = localStorage.getItem(VOICE_KEY) || "";
  const note = () => {
    const v = bestVoice();
    bodyEl.querySelector("#voice-note").textContent = v ? `Using: ${v.name} (${v.lang})` : "Using the browser's default voice.";
    if (v && !isIndianEnglish(v) && !localStorage.getItem(VOICE_KEY))
      bodyEl.querySelector("#voice-note").textContent += " No Indian English voice is installed on this device; see the tip below.";
  };
  sel.onchange = () => { if (sel.value) localStorage.setItem(VOICE_KEY, sel.value); else localStorage.removeItem(VOICE_KEY); note(); };
  bodyEl.querySelector("#voice-test").onclick = () => speak(`Hi${state.config?.user_name && state.config.user_name !== "there" ? " " + state.config.user_name : ""}, this is Jarvis. How is your day going?`);
  note();
  const tip = document.createElement("p"); tip.className = "sub";
  tip.textContent = "Tip: to add an Indian English voice, on iPhone go to Settings › Accessibility › Spoken Content › Voices › English › English (India); on Android, Settings › Text-to-speech › Google › Install voice data › English (India); on Windows, Settings › Time & language › Speech › Add voices › English (India). Microsoft Edge also offers the natural-sounding \"Neerja\" voice.";
  bodyEl.appendChild(tip);
}

function setupMic() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = $("#mic");
  if (!SR) { mic.hidden = true; return; }
  const rec = new SR();
  rec.lang = "en-IN"; rec.interimResults = true; rec.continuous = false;
  let base = "";
  rec.onresult = (e) => {
    const t = [...e.results].map((r) => r[0].transcript).join("");
    $("#input").value = (base + " " + t).trim(); autosize();
  };
  rec.onend = () => mic.classList.remove("live");
  mic.onclick = () => {
    if (mic.classList.contains("live")) { rec.stop(); return; }
    base = $("#input").value; mic.classList.add("live"); rec.start();
  };
}

// ---------- side panels ----------
async function openPanel(kind) {
  $("#panel").hidden = false;
  const bodyEl = $("#panel-body");
  bodyEl.innerHTML = "";
  if (kind === "memory") {
    $("#panel-title").textContent = "What Jarvis remembers";
    const items = await api("/api/memories");
    if (!items.length) bodyEl.innerHTML = '<p class="sub">Nothing yet. Jarvis saves lasting facts as you talk.</p>';
    items.forEach((m) => {
      const row = document.createElement("div"); row.className = "row";
      row.innerHTML = `<div class="grow"><div class="tag">${esc(m.category)}</div><div class="txt"></div></div><button class="icon" title="Forget">🗑</button>`;
      row.querySelector(".txt").textContent = m.content;
      row.querySelector("button").onclick = async () => { await api(`/api/memories/${m.id}`, { method: "DELETE" }); row.remove(); };
      bodyEl.appendChild(row);
    });
  } else if (kind === "voice") {
    $("#panel-title").textContent = "Voice";
    voicePanel(bodyEl);
  } else {
    $("#panel-title").textContent = "Goals";
    const goals = await api("/api/goals?status=all");
    if (!goals.length) bodyEl.innerHTML = '<p class="sub">No goals yet. Tell Jarvis what you are working towards.</p>';
    goals.forEach((g) => {
      const row = document.createElement("div"); row.className = "row";
      row.innerHTML = `<div class="grow"><div class="tag"></div><div class="t"></div><div class="sub n"></div><div class="sub u"></div></div>`;
      row.querySelector(".tag").textContent = `${g.area} · ${g.status}${g.target_date ? " · by " + g.target_date : ""}`;
      row.querySelector(".t").textContent = g.title;
      row.querySelector(".n").textContent = g.next_step ? "Next: " + g.next_step : "";
      row.querySelector(".u").textContent = g.recent_updates?.[0] ? "Latest: " + g.recent_updates[0].note : "";
      bodyEl.appendChild(row);
    });
  }
}

// ---------- cross-device refresh ----------
async function refresh() {
  if (state.busy) return;
  try {
    await loadConversations();
    if (state.conv) {
      const conv = await api(`/api/conversations/${state.conv.id}`);
      const shown = document.querySelectorAll("#messages .msg").length;
      if (conv.messages.length !== shown) await openConversation(conv.id);
    }
  } catch (_) { /* offline: keep what is on screen */ }
}

// ---------- boot ----------
function autosize() { const i = $("#input"); i.style.height = "auto"; i.style.height = Math.min(i.scrollHeight, 200) + "px"; }

async function boot() {
  state.config = await api("/api/config");
  const sel = $("#mode");
  state.config.modes.forEach((m) => { const o = document.createElement("option"); o.value = m.id; o.textContent = m.label; sel.appendChild(o); });
  sel.value = state.config.default_mode;

  $("#composer").onsubmit = (e) => { e.preventDefault(); send(); };
  $("#input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
  $("#input").addEventListener("input", autosize);
  $("#new-chat").onclick = () => { newConversation(); $("#sidebar").classList.remove("open"); };
  $("#menu").onclick = () => $("#sidebar").classList.toggle("open");
  $("#speak").onclick = () => { state.speak = !state.speak; $("#speak").setAttribute("aria-pressed", String(state.speak)); $("#speak").textContent = state.speak ? "🔊" : "🔈"; if (!state.speak) speechSynthesis?.cancel(); };
  document.querySelectorAll("[data-panel]").forEach((b) => (b.onclick = () => openPanel(b.dataset.panel)));
  $("#panel-close").onclick = () => ($("#panel").hidden = true);
  $("#panel").onclick = (e) => { if (e.target.id === "panel") $("#panel").hidden = true; };
  setupMic();
  if (state.config.auth) {
    $("#logout").hidden = false;
    $("#logout").onclick = async () => { await fetch("/api/logout", { method: "POST" }); location.href = "/login"; };
  }
  // One shared server means phone and laptop see the same history: refresh when you come back to the app.
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(); });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

  const list = await loadConversations();
  if (list.length) await openConversation(list[0].id);
  else showEmpty();
}
boot();
