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
// hooks (used by the talk screen): onText(replySoFar), onStatus(text), onError(text), quiet (don't auto-speak)
async function send(override, hooks = {}) {
  const input = $("#input");
  const text = (override ?? input.value).trim();
  if (!text || state.busy) return { reply: "", error: "busy" };
  if (!state.conv) await newConversation();
  if ($(".empty")) $("#messages").innerHTML = "";
  if (override === undefined) { input.value = ""; autosize(); }
  state.busy = true; $("#send").disabled = true;

  addMessage("user", text);
  const el = addMessage("assistant", "");
  const body = el.querySelector(".body");
  const status = document.createElement("div");
  status.className = "status"; status.textContent = "Thinking…";
  el.appendChild(status);
  let reply = "", activity = [], failed = "";
  const fail = (msg) => { failed = msg; const e = document.createElement("div"); e.className = "error"; e.textContent = msg; el.appendChild(e); hooks.onError?.(msg); };

  try {
    const res = await fetch(`/api/conversations/${state.conv.id}/chat`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text, mode: $("#mode").value, voice_lang: hooks.voiceLang || null }),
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
        if (ev.type === "text") { reply += ev.text; body.innerHTML = markdown(reply); status.textContent = ""; scrollDown(); hooks.onText?.(reply); }
        else if (ev.type === "status") { status.textContent = ev.text; hooks.onStatus?.(ev.text); }
        else if (ev.type === "activity") { activity.push(ev.text); setChips(el, activity); }
        else if (ev.type === "retry") { reply = ""; body.innerHTML = ""; }
        else if (ev.type === "error") fail(ev.text);
        else if (ev.type === "done") { state.conv.title = ev.title; state.conv.mode = $("#mode").value; $("#title").textContent = ev.title; }
      }
    }
  } catch (err) {
    fail("Couldn't reach Jarvis: " + err.message);
  } finally {
    status.remove();
    state.busy = false; $("#send").disabled = false;
    if (state.speak && reply && !hooks.quiet) speak(reply);
    loadConversations();
    if (!document.body.classList.contains("talk") && matchMedia("(pointer: fine)").matches) input.focus();
  }
  return { reply, error: failed };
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
const HINDI_FEMALE = /swara|lekha|kalpana|aditi|kajal|google हिन्दी|google hindi|female/i;
const HINDI_MALE = /madhur|hemant|aarav|male/i;
function hindiVoice() {
  const saved = localStorage.getItem(VOICE_KEY + ".hi");
  const all = voices();
  if (saved) { const v = all.find((x) => x.voiceURI === saved); if (v) return v; }
  const score = (v) => {
    if (!/^hi[-_]IN/i.test(v.lang)) return -1;
    let n = 10;
    if (HINDI_FEMALE.test(v.name) && !HINDI_MALE.test(v.name.replace(/female/ig, ""))) n += 50;
    if (HINDI_MALE.test(v.name.replace(/female/ig, ""))) n -= 30;
    if (/natural|neural|enhanced|premium|online/i.test(v.name)) n += 10;
    return n;
  };
  return all.map((v) => [score(v), v]).filter(([n]) => n >= 0).sort((a, b) => b[0] - a[0])[0]?.[1] || null;
}
function isHindi(text) {
  const deva = (text.match(/[\u0900-\u097F]/g) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  return deva > 0 && deva >= latin * 0.5;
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
// Speaks text; resolves when it finishes (or is stopped).
function speak(text) {
  if (!("speechSynthesis" in window)) return Promise.resolve();
  speechSynthesis.cancel();
  const enVoice = bestVoice();
  const hiVoice = hindiVoice();
  const chunks = speechChunks(text);
  if (!chunks.length) return Promise.resolve();
  return new Promise((resolve) => {
    chunks.forEach((chunk, i) => {
      const u = new SpeechSynthesisUtterance(chunk);
      const hindi = isHindi(chunk);
      const voice = hindi ? hiVoice : enVoice;
      if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = hindi ? "hi-IN" : "en-IN";
      u.rate = 1; u.pitch = 1.05;
      if (i === chunks.length - 1) { u.onend = resolve; u.onerror = resolve; }
      speechSynthesis.speak(u);
    });
  });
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
  const hiAll = voices().filter((v) => /^hi[-_]IN/i.test(v.lang));
  const hiRow = document.createElement("div");
  hiRow.innerHTML = `<p class="sub">Voice for Hindi replies</p><div class="row"><select id="voice-select-hi" class="grow"></select><button id="voice-test-hi">Test</button></div>`;
  bodyEl.appendChild(hiRow);
  const hsel = hiRow.querySelector("select");
  const hauto = document.createElement("option"); hauto.value = ""; hauto.textContent = hiAll.length ? "Automatic (female Hindi)" : "No Hindi voice on this device"; hsel.appendChild(hauto);
  hiAll.forEach((v) => { const o = document.createElement("option"); o.value = v.voiceURI; o.textContent = `${v.name} (${v.lang})`; hsel.appendChild(o); });
  hsel.value = localStorage.getItem(VOICE_KEY + ".hi") || "";
  hsel.onchange = () => { if (hsel.value) localStorage.setItem(VOICE_KEY + ".hi", hsel.value); else localStorage.removeItem(VOICE_KEY + ".hi"); };
  hiRow.querySelector("button").onclick = () => speak("नमस्ते, मैं जार्विस हूँ। आज मैं आपकी क्या मदद कर सकती हूँ?");
  const faceRow = document.createElement("label");
  faceRow.className = "row";
  faceRow.innerHTML = '<input type="checkbox" id="face-toggle"> <span class="grow">Show Jarvis\'s 3D face on the talk screen (turn off to save battery)</span>';
  bodyEl.appendChild(faceRow);
  const ft = faceRow.querySelector("input");
  ft.checked = localStorage.getItem("jarvis.face") !== "off";
  ft.onchange = () => { localStorage.setItem("jarvis.face", ft.checked ? "on" : "off"); location.reload(); };
  const tip = document.createElement("p"); tip.className = "sub";
  tip.textContent = "Tip: to add an Indian English or Hindi voice, on iPhone go to Settings › Accessibility › Spoken Content › Voices › English › English (India), or Hindi; on Android, Settings › Text-to-speech › Google › Install voice data › English (India); on Windows, Settings › Time & language › Speech › Add voices › English (India). Microsoft Edge also offers the natural-sounding \"Neerja\" voice.";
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
    rec.lang = localStorage.getItem("jarvis.lang") || "en-IN";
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
  } else if (kind === "history") {
    $("#panel-title").textContent = "Past Claude chats";
    historyPanel(bodyEl);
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

// ---------- importing past Claude conversations ----------
let historyTimer = null;
const NOTE_LABELS = {
  profile: "Your profile", conversations: "Every conversation, by month", career: "Career and work",
  finance: "Money and finance", business: "Business and ventures", health: "Health, fitness and wellbeing",
  personal: "Personal life, family and relationships", learning: "Learning and skills",
  tech: "Tech, coding and projects", creative: "Writing and creative work", other: "Everything else",
};
function noteLabel(name) {
  if (name.startsWith("claude-memory/")) {
    return "Claude memory › " + name.slice(14).replace(/\.md$/, "").replace(/\/index$/, "").split("/").join(" › ");
  }
  const base = name.replace("topics/", "").replace(".md", "");
  return NOTE_LABELS[base] || base;
}

function uploadButton(bodyEl, text) {
  const wrap = document.createElement("div");
  const label = document.createElement("label"); label.className = "file primary";
  label.innerHTML = '<input type="file" multiple accept=".zip,.json,.jsonl,application/zip,application/json" hidden><span></span>';
  label.querySelector("span").textContent = text;
  const status = document.createElement("p"); status.className = "sub";
  label.querySelector("input").onchange = async (ev) => {
    const files = [...ev.target.files]; if (!files.length) return;
    const problems = [];
    for (const file of files) {
      status.textContent = `Uploading ${file.name} (${(file.size / 1048576).toFixed(1)} MB)…`;
      try {
        const res = await fetch("/api/import/upload", {
          method: "POST", body: file,
          headers: { "Content-Type": "application/octet-stream", "X-Filename": encodeURIComponent(file.name) },
        });
        if (res.status === 401) { location.href = "/login"; return; }
        if (!res.ok) problems.push((await res.json().catch(() => ({}))).detail || `${file.name}: ${res.statusText}`);
      } catch (err) { problems.push(`${file.name}: ${err.message}`); }
    }
    await historyPanel(bodyEl);
    if (problems.length) {
      const warn = document.createElement("div"); warn.className = "import";
      problems.forEach((m) => { const e = document.createElement("p"); e.className = "err"; e.textContent = m; warn.appendChild(e); });
      bodyEl.prepend(warn);
    }
  };
  wrap.appendChild(label); wrap.appendChild(status);
  return wrap;
}

async function historyPanel(bodyEl) {
  clearTimeout(historyTimer);
  if ($("#panel").hidden) return;
  const st = await api("/api/import");
  bodyEl.innerHTML = "";
  const box = document.createElement("div"); box.className = "import";
  const p = (html) => { const el = document.createElement("p"); el.innerHTML = html; box.appendChild(el); return el; };

  if (st.state === "running") {
    const pr = st.progress || {};
    p(`<b>Importing…</b> ${esc(pr.stage || "")} ${pr.total ? `(${pr.done} of ${pr.total})` : ""}`);
    const bar = document.createElement("div"); bar.className = "bar";
    bar.innerHTML = `<i style="width:${pr.total ? Math.max(3, Math.round(100 * pr.done / pr.total)) : 3}%"></i>`;
    box.appendChild(bar);
    p('<span class="sub">A big history takes a while. You can close this and keep talking to Jarvis.</span>');
    historyTimer = setTimeout(() => historyPanel(bodyEl), 4000);
  } else if (st.state === "ready" && st.estimate) {
    const e = st.estimate;
    if (st.files?.length) p(`<span class="sub">Ready: ${esc(st.files.join(", "))}</span>`);
    if (st.memory_result) p(`Claude's memory is already loaded (${st.memory_result.memories} key facts).`);
    p(`Found <b>${e.conversations}</b> conversations (${e.messages} messages)` + (e.first_date ? ` from ${esc(e.first_date)} to ${esc(e.last_date)}` : "") + "."
      + (e.extra_sources?.length ? `<br><span class="sub">Also: ${esc(e.extra_sources.join(", "))}</span>` : ""));
    if (st.error) p(`<span class="err">${esc(st.error)}</span>`);
    p(`Summarising them uses your Claude API credit: roughly <b>$${e.est_cost_usd}</b>, once.`);
    const row = document.createElement("div"); row.className = "actions";
    const go = document.createElement("button"); go.className = "primary"; go.textContent = "Start import";
    go.onclick = async () => { go.disabled = true; await api("/api/import/start", { method: "POST" }); historyPanel(bodyEl); };
    const reset = document.createElement("button"); reset.textContent = "Start over";
    reset.onclick = async () => { await api("/api/import/upload", { method: "DELETE" }); historyPanel(bodyEl); };
    row.appendChild(go); row.appendChild(reset);
    box.appendChild(row);
    box.appendChild(uploadButton(bodyEl, "Add another .zip"));
  } else {
    if (st.state === "done" && st.result?.kind === "memory") {
      const r = st.result;
      p(`<b>Loaded Claude's memory: ${r.files} files.</b> Jarvis now remembers ${r.memories} key facts from it, and can look up the notes below.`);
    } else if (st.state === "done" && st.result) {
      const r = st.result;
      p(`<b>Imported ${r.conversations} conversations.</b> Jarvis now remembers ${r.memories} key facts`
        + (r.goals_added ? ` and is tracking ${r.goals_added} goals from them` : "") + ", and can look up the notes below.");
    } else if (st.state === "error") {
      p(`<span class="err">${esc(st.error || "The import failed.")}</span>`);
    } else {
      p("Bring in everything you have talked about with Claude, so you don't have to repeat yourself. Jarvis turns it into notes by topic and remembers the key facts.");
    }
    p('<span class="sub"><b>Your whole history:</b> on claude.ai, open Settings → Privacy → Export data. The email links to a list of downloads: get <b>conversations-000.zip</b> (plus projects-000.zip and memories-000.zip) and choose them here, several at once is fine. <b>Claude\'s memory</b> (the claude-memory .zip of notes) works too: it loads instantly and costs nothing.</span>');
    box.appendChild(uploadButton(bodyEl, st.state === "done" ? "Import more .zip files" : "Choose the .zip files"));
  }
  bodyEl.appendChild(box);

  if (st.notes?.length) {
    const head = document.createElement("div"); head.className = "notes-head";
    head.innerHTML = '<h3>Your notes</h3><a href="/api/notes.zip" download>Download all (.zip)</a>';
    bodyEl.appendChild(head);
    st.notes.filter((n) => n !== "README.md").forEach((name) => {
      const row = document.createElement("div"); row.className = "row note";
      row.innerHTML = '<div class="grow"><div class="t"></div></div><span class="sub">Open ›</span>';
      row.querySelector(".t").textContent = noteLabel(name);
      row.onclick = () => openNote(bodyEl, name);
      bodyEl.appendChild(row);
    });
  }
}

async function openNote(bodyEl, name) {
  clearTimeout(historyTimer);
  const res = await fetch(`/api/notes/${encodeURI(name)}`);
  const text = await res.text();
  bodyEl.innerHTML = "";
  const back = document.createElement("button"); back.textContent = "‹ Back"; back.onclick = () => historyPanel(bodyEl);
  const doc = document.createElement("div"); doc.className = "msg note-doc";
  doc.innerHTML = `<div class="body">${markdown(text)}</div>`;
  bodyEl.appendChild(back); bodyEl.appendChild(doc);
}

// ---------- talk screen: the orb ----------
const VIEW_KEY = "jarvis.view.v2";  // v2: earlier versions saved "chat" as the laptop default
const talk = { rec: null, heard: "", handsfree: false, lang: localStorage.getItem("jarvis.lang") || "en-IN" };
function setOrb(stateName, label) {
  $("#talk").dataset.state = stateName;
  state.avatar?.setState(stateName);
  state.scene?.setState(stateName);
  state.hud?.setState(stateName);
  $("#talk-status").textContent = label ?? {
    idle: speechSupported() ? "Tap to talk" : "Tap to type",
    listening: "Listening…", thinking: "Thinking…", speaking: "Speaking… tap to stop",
  }[stateName];
}
function speechSupported() { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); }
function isTalkView() { return document.body.classList.contains("talk"); }

function setView(view) {
  const t = view === "talk";
  document.body.classList.toggle("talk", t);
  $("#talk").hidden = !t;
  $("#view-toggle").textContent = t ? "💬 Chat" : "◉ Talk";
  $("#view-toggle").title = t ? "Show the chat" : "Talk to Jarvis";
  localStorage.setItem(VIEW_KEY, view);
  if (!t) { stopTalk(); scrollDown(); state.avatar?.pause(); state.scene?.stop(); }
  else { state.avatar?.resume(); state.scene?.resize(); state.scene?.start(); }
}

function listen() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { showTalkForm(); return; }
  if (state.busy) return;
  speechSynthesis?.cancel();
  state.avatar?.stop();
  const rec = new SR();
  rec.lang = talk.lang; rec.interimResults = true; rec.continuous = false;
  talk.rec = rec; talk.heard = "";
  $("#talk-caption .you").textContent = ""; 
  rec.onresult = (e) => {
    talk.heard = [...e.results].map((r) => r[0].transcript).join("");
    $("#talk-caption .you").textContent = talk.heard;
  };
  rec.onerror = (e) => {
    talk.rec = null;
    if (e.error === "not-allowed" || e.error === "service-not-allowed") { setOrb("idle", "Microphone blocked. Allow it in settings, or tap Type."); }
  };
  rec.onend = () => {
    const text = talk.heard.trim();
    talk.rec = null;
    if (text) ask(text, talk.lang);
    else if ($("#talk").dataset.state === "listening") setOrb("idle", talk.handsfree ? "Didn't catch that. Tap to talk." : undefined);
  };
  setOrb("listening");
  try { rec.start(); } catch (_) { setOrb("idle"); }
}

async function ask(text, voiceLang) {
  $("#talk-caption .you").textContent = text;
  const cap = $("#talk-caption .jarvis");
  cap.classList.remove("greet");
  cap.innerHTML = "";
  setOrb("thinking");
  const { reply, error } = await send(text, {
    quiet: true,
    voiceLang,
    onText: (r) => { cap.innerHTML = markdown(r); $("#talk-caption").scrollTop = 1e6; },
    onStatus: (st) => setOrb("thinking", st),
  });
  if (error && !reply) { setOrb("idle", error === "busy" ? "One moment…" : error); return; }
  if (!isTalkView()) return;
  setOrb("speaking");
  await talkSpeak(reply);
  if ($("#talk").dataset.state !== "speaking") return;  // stopped by a tap
  if (talk.handsfree && isTalkView()) listen(); else setOrb("idle");
}

function stopTalk() {
  if (talk.rec) { try { talk.rec.abort(); } catch (_) {} talk.rec = null; }
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  state.avatar?.stop();
  if ($("#talk").dataset.state !== "thinking") setOrb("idle");
}

// Speak a reply on the talk screen: through the 3D face when it's loaded, otherwise plain voice.
function talkSpeak(text) {
  if (state.avatar) return state.avatar.speak(speechChunks(text), (hindi) => (hindi ? hindiVoice() : bestVoice()));
  return speak(text);
}

async function setupFace() {
  if (localStorage.getItem("jarvis.face") === "off") return;
  const faceNote = (msg) => { $("#talk-status").textContent = msg; console.warn(msg); };
  let mod;
  try { mod = await import("/static/avatar.mjs"); } catch (e) { faceNote("Couldn't load the 3D face (" + (e.message || e) + "). Showing the orb."); return; }
  if (!mod.JarvisAvatar.supported()) { faceNote("This browser has 3D graphics (WebGL 2) turned off, so Jarvis shows the orb. In Chrome, turn on Settings › System › Use graphics acceleration."); return; }
  const stage = $("#avatar-stage");
  stage.hidden = false;
  $("#talk").classList.add("has-face");
  const avatar = new mod.JarvisAvatar($("#avatar"));
  try {
    await avatar.load((p) => { $("#avatar-pct").textContent = Math.round(p * 100) + "%"; });
    $("#avatar-loading").remove();
    state.avatar = avatar;
    if (!isTalkView()) avatar.pause();
    else avatar.greet();
  } catch (e) {
    faceNote("The 3D face failed to load (" + (e.message || e) + "). Showing the orb.");
    stage.hidden = true;
    $("#talk").classList.remove("has-face");
  }
}

function onOrbTap() {
  const st = $("#talk").dataset.state;
  if (st === "listening") { talk.rec?.stop(); return; }
  if (st === "speaking") { speechSynthesis.cancel(); state.avatar?.stop(); setOrb("idle"); return; }
  if (st === "thinking") return;
  listen();
}

function showTalkForm() {
  $("#talk-form").hidden = false;
  $("#talk-input").focus();
}

async function setupScene() {
  try {
    const mod = await import("/static/scifi.mjs");
    state.hud = mod.mountHud($("#talk"), () => { const o = $("#mode").selectedOptions[0]; return o ? o.textContent : "Jarvis"; });
    state.scene = new mod.SciFiScene($("#talk"));
    $("#talk").classList.add("scifi");
    if (isTalkView()) state.scene.start();
  } catch (e) { console.warn("sci-fi backdrop unavailable", e); }
}

function setupTalk() {
  $("#orb").onclick = onOrbTap;
  $("#avatar-stage").onclick = onOrbTap;
  $("#avatar-stage").onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOrbTap(); } };
  $("#orb").onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOrbTap(); } };
  $("#view-toggle").onclick = () => setView(isTalkView() ? "chat" : "talk");
  $("#talk-type").onclick = () => { const f = $("#talk-form"); f.hidden ? showTalkForm() : (f.hidden = true); };
  $("#talk-form").onsubmit = (e) => { e.preventDefault(); const v = $("#talk-input").value.trim(); if (!v) return; $("#talk-input").value = ""; ask(v); };
  talk.handsfree = localStorage.getItem("jarvis.handsfree") === "1";
  const hf = $("#handsfree");
  hf.setAttribute("aria-pressed", String(talk.handsfree));
  const lb = $("#talk-lang");
  const showLang = () => { lb.textContent = talk.lang === "hi-IN" ? "हिंदी" : "English"; lb.title = "Language you speak in (tap to switch)"; };
  showLang();
  lb.hidden = !speechSupported();
  lb.onclick = () => { talk.lang = talk.lang === "hi-IN" ? "en-IN" : "hi-IN"; localStorage.setItem("jarvis.lang", talk.lang); showLang(); };
  hf.hidden = !speechSupported();
  hf.onclick = () => { talk.handsfree = !talk.handsfree; hf.setAttribute("aria-pressed", String(talk.handsfree)); localStorage.setItem("jarvis.handsfree", talk.handsfree ? "1" : "0"); };
  setOrb("idle");
  const tapWhat = localStorage.getItem("jarvis.face") === "off" ? "the orb" : "Jarvis";
  const name = state.config?.user_name && state.config.user_name !== "there" ? ` ${state.config.user_name}` : "";
  $("#talk-caption .jarvis").classList.add("greet");
  $("#talk-caption .jarvis").textContent = `Hi${name}. ${speechSupported() ? `Tap ${tapWhat} and tell me what's on your mind.` : `Tap ${tapWhat} and type what's on your mind.`}`;
  // Jarvis opens on the talk screen (the face) on every device; 💬 Chat switches to the transcript.
  setView(localStorage.getItem(VIEW_KEY) || "talk");
}

// ---------- install as an app ----------
let installEvent = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvent = e; $("#install").hidden = false; });
window.addEventListener("appinstalled", () => { $("#install").hidden = true; installEvent = null; });
function setupInstall() {
  $("#install").onclick = async () => { if (!installEvent) return; installEvent.prompt(); await installEvent.userChoice; installEvent = null; $("#install").hidden = true; };
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (ios && !standalone && localStorage.getItem("jarvis.iosHint") !== "done") {
    const hint = $("#install-hint");
    hint.innerHTML = 'Make Jarvis an app: tap <b>Share</b> <span aria-hidden="true">⬆︎</span> then <b>Add to Home Screen</b>.<button type="button">Got it</button>';
    hint.hidden = false;
    hint.querySelector("button").onclick = () => { hint.hidden = true; localStorage.setItem("jarvis.iosHint", "done"); };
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

// ---------- new versions apply on every device by themselves ----------
// The server reports a version hash; when it changes (a new deploy), reload once Jarvis is idle.
let loadedVersion = null, updatePending = false;
async function serverVersion() {
  try { const r = await fetch("/api/version", { cache: "no-store" }); return r.ok ? (await r.json()).version : null; } catch (_) { return null; }
}
function reloadWhenIdle() {
  updatePending = true;
  const idle = !state.busy && ($("#talk").hidden || $("#talk").dataset.state === "idle") && !$("#input").value.trim() && $("#talk-form").hidden;
  if (idle) location.reload();
}
async function checkForUpdate() {
  const v = await serverVersion();
  if (!v) return;
  if (!loadedVersion) { loadedVersion = v; return; }
  if (v !== loadedVersion) reloadWhenIdle();
}
function setupUpdates() {
  checkForUpdate();
  setInterval(() => (updatePending ? reloadWhenIdle() : checkForUpdate()), 5 * 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { checkForUpdate(); navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {}); } });
  if (!("serviceWorker" in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadController) reloadWhenIdle(); });
  navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).then((r) => r.update()).catch(() => {});
}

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
  setupTalk();
  setupScene();
  setupInstall();
  setupFace();
  if (state.config.auth) {
    $("#logout").hidden = false;
    $("#logout").onclick = async () => { await fetch("/api/logout", { method: "POST" }); location.href = "/login"; };
  }
  // One shared server means phone and laptop see the same history: refresh when you come back to the app.
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(); });
  setupUpdates();

  const list = await loadConversations();
  if (list.length) await openConversation(list[0].id);
  else showEmpty();
}
boot();
