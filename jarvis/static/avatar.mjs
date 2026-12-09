// Jarvis's 3D face: a TalkingHead avatar that lip-syncs to Jarvis's voice.
//
// With Azure Speech configured on the server, speech comes from Azure neural voices
// (Indian English + Hindi) and the mouth follows Azure's viseme timings, which is accurate
// for both languages. Without it, the browser's own voice speaks and the mouth follows
// visemes estimated from the text, which is close but not exact.

import * as THREE from "three";
import { TalkingHead } from "./vendor/talkinghead/talkinghead.mjs";

const AVATAR = {
  url: "/static/avatar/jarvis.glb",
  body: "F",
  avatarMood: "happy",
  lipsyncLang: "en",
  baseline: { headRotateX: -0.05, eyeBlinkLeft: 0.02, eyeBlinkRight: 0.02 },
};

// Azure viseme IDs (0-21) to the Oculus visemes TalkingHead uses.
const AZURE_TO_OCULUS = [
  "sil", "aa", "aa", "O", "E", "E", "I", "U", "O", "aa", "O",
  "I", "kk", "RR", "nn", "SS", "SS", "TH", "FF", "DD", "kk", "PP",
];

export function isHindi(text) {
  const deva = (text.match(/[ऀ-ॿ]/g) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  return deva > 0 && deva >= latin * 0.5;
}

// ---- rough text -> viseme estimate (fallback when there's no Azure) ---------

const LATIN = { a: "aa", e: "E", i: "I", o: "O", u: "U", y: "I", p: "PP", b: "PP", m: "PP", f: "FF", v: "FF", w: "U",
  t: "DD", d: "DD", n: "nn", l: "nn", k: "kk", g: "kk", c: "kk", q: "kk", s: "SS", z: "SS", x: "SS", r: "RR", j: "CH", h: "" };
const DEVA = {
  "अ": "aa", "आ": "aa", "ा": "aa", "इ": "I", "ई": "I", "ि": "I", "ी": "I", "उ": "U", "ऊ": "U", "ु": "U", "ू": "U",
  "ए": "E", "ऐ": "E", "े": "E", "ै": "E", "ओ": "O", "औ": "O", "ो": "O", "ौ": "O", "ऋ": "RR", "ृ": "RR",
  "प": "PP", "फ": "FF", "ब": "PP", "भ": "PP", "म": "PP", "व": "FF", "क": "kk", "ख": "kk", "ग": "kk", "घ": "kk", "ङ": "nn",
  "च": "CH", "छ": "CH", "ज": "CH", "झ": "CH", "ञ": "nn", "ट": "DD", "ठ": "DD", "ड": "DD", "ढ": "DD", "ण": "nn",
  "त": "DD", "थ": "TH", "द": "DD", "ध": "TH", "न": "nn", "य": "I", "र": "RR", "ल": "nn", "श": "SS", "ष": "SS",
  "स": "SS", "ह": "", "ं": "nn", "ँ": "nn", "क़": "kk", "ख़": "kk", "ग़": "kk", "ज़": "SS", "फ़": "FF", "ड़": "RR", "ढ़": "RR",
};
const DEVA_CONSONANT = /[क-हक़-य़]/;
const DEVA_SIGN = /[ा-्ंँ]/;

export function estimateVisemes(text, totalMs) {
  const seq = [];
  const chars = [...text.toLowerCase()];
  chars.forEach((ch, i) => {
    if (DEVA[ch] !== undefined) {
      if (DEVA[ch]) seq.push(DEVA[ch]);
      // a bare Devanagari consonant carries an inherent "a" sound
      if (DEVA_CONSONANT.test(ch) && !DEVA_SIGN.test(chars[i + 1] || "")) seq.push("aa");
    } else if (LATIN[ch] !== undefined) {
      if (LATIN[ch]) seq.push(LATIN[ch]);
    } else if (/[\s,.;:!?।]/.test(ch)) {
      seq.push(null); // short pause
    }
  });
  const units = seq.length || 1;
  const step = totalMs / units;
  const out = { visemes: [], vtimes: [], vdurations: [] };
  seq.forEach((v, i) => {
    if (!v) return;
    out.visemes.push(v);
    out.vtimes.push(Math.round(i * step));
    out.vdurations.push(Math.round(step * 1.1));
  });
  return out;
}

// ---- a futuristic headset, built in code and attached to the head bone ------

function addHeadset(head) {
  const bone = head.armature?.getObjectByName("Head");
  if (!bone) return;
  const glow = new THREE.MeshStandardMaterial({ color: 0x7fd6ff, emissive: 0x3ab8ff, emissiveIntensity: 1.6, roughness: 0.3 });
  const shell = new THREE.MeshStandardMaterial({ color: 0x3a4250, metalness: 0.85, roughness: 0.28 });
  const group = new THREE.Group();
  group.name = "JarvisHeadset";
  const s = 0.01; // the avatar's head bone works in metres

  // band over the top of the head
  const band = new THREE.Mesh(new THREE.TorusGeometry(11.2 * s, 0.55 * s, 12, 48, Math.PI), shell);
  band.rotation.z = 0;
  band.position.set(0, 9.0 * s, 0.4 * s);
  group.add(band);
  const bandGlow = new THREE.Mesh(new THREE.TorusGeometry(11.2 * s, 0.16 * s, 8, 48, Math.PI), glow);
  bandGlow.position.set(0, 9.0 * s, 1.0 * s);
  group.add(bandGlow);

  // ear cups with glowing rings
  for (const side of [-1, 1]) {
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(3.2 * s, 3.2 * s, 1.6 * s, 32), shell);
    cup.rotation.z = Math.PI / 2;
    cup.position.set(side * 10.8 * s, 9.0 * s, 0.4 * s);
    group.add(cup);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.4 * s, 0.25 * s, 8, 32), glow);
    ring.rotation.y = Math.PI / 2;
    ring.position.set(side * 11.65 * s, 9.0 * s, 0.4 * s);
    group.add(ring);
  }

  // microphone boom towards the mouth on her right
  const boomCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-11.2 * s, 8.2 * s, 1.5 * s),
    new THREE.Vector3(-9.4 * s, 4.0 * s, 6.5 * s),
    new THREE.Vector3(-4.2 * s, 1.6 * s, 9.6 * s),
  ]);
  group.add(new THREE.Mesh(new THREE.TubeGeometry(boomCurve, 24, 0.28 * s, 8), shell));
  const mic = new THREE.Mesh(new THREE.SphereGeometry(0.75 * s, 16, 16), glow);
  mic.position.set(-4.0 * s, 1.5 * s, 9.8 * s);
  group.add(mic);

  bone.add(group);
  return { group, glow };
}

// Warmer skin and dark hair and eyes, closer to the South Asian look in the brief.
function localiseLook(head) {
  head.armature?.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      const n = (m.name || "").toLowerCase();
      if (!m.color) continue;
      if (n === "head" || n === "body") m.color.setRGB(0.86, 0.63, 0.48);
      else if (n.includes("hair")) m.color.setRGB(0.09, 0.06, 0.05);
      else if (n === "eyes") m.color.setRGB(0.4, 0.28, 0.2);
    }
  });
}

// Studio lighting and richer materials: a warm key light on the face, cool
// blue rim lights from behind to match the sci-fi scene, physically based
// skin with a soft sheen, wet-looking eyes and finer hair edges.
function studioLook(head) {
  const r = head.renderer, scene = head.scene;
  r.toneMapping = THREE.ACESFilmicToneMapping;
  r.toneMappingExposure = 1.08;
  if ("environmentIntensity" in scene) scene.environmentIntensity = 0.55;
  head.lightAmbient.color.set(0xcfe6ff);
  head.lightAmbient.intensity = 0.9;
  head.lightDirect.visible = false;
  head.lightSpot.visible = false;

  const target = head.armature.getObjectByName("Head") || head.armature;
  const add = (color, intensity, x, y, z) => {
    const l = new THREE.DirectionalLight(color, intensity);
    l.position.set(x, y, z);
    l.target = target;
    scene.add(l);
    return l;
  };
  add(0xffdcc0, 3.4, 0.9, 2.3, 2.2);    // key: warm, front-left of camera
  add(0xbfdcff, 1.1, -1.4, 1.6, 1.8);   // fill: soft and cool
  const rimL = add(0x4fc3ff, 5.5, -1.6, 2.1, -1.6);  // rims: sci-fi blue edges
  const rimR = add(0x7f9bff, 4.5, 1.6, 2.0, -1.6);
  const top = add(0xffffff, 1.4, 0, 3.5, -0.4);      // hair light
  head.rims = [rimL, rimR, top];

  head.armature.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const m = o.material;
    const n = (m.name || "").toLowerCase();
    if (n === "head" || n === "body") {
      const skin = new THREE.MeshPhysicalMaterial();
      THREE.MeshStandardMaterial.prototype.copy.call(skin, m);
      skin.roughness = 0.62;
      skin.metalness = 0;
      skin.metalnessMap = null;
      skin.sheen = 0.35;
      skin.sheenRoughness = 0.5;
      skin.sheenColor = new THREE.Color(0xffc9a8);
      skin.specularIntensity = 0.45;
      skin.envMapIntensity = 0.6;
      o.material = skin;
    } else if (n === "eyes") {
      m.roughness = 0.08;
      m.metalness = 0;
      m.metalnessMap = null;
      m.envMapIntensity = 1.6;
    } else if (n === "teeth") {
      m.roughness = 0.35;
      m.metalness = 0;
      m.metalnessMap = null;
    } else if (n.includes("hair")) {
      m.roughness = 0.6;
      m.metalness = 0;
      m.envMapIntensity = 0.7;
    } else if (n.includes("look")) {
      m.envMapIntensity = 0.7;
    }
    o.material.needsUpdate = true;
  });
}

export class JarvisAvatar {
  constructor(container, { onState } = {}) {
    this.container = container;
    this.onState = onState || (() => {});
    this.head = null;
    this.azure = null;       // { region, voices } when the server has Azure Speech
    this.sdk = null;
    this.token = null;
    this.tokenAt = 0;
    this.glow = null;
    this.speaking = false;
    this.cancelled = false;
  }

  static supported() {
    try {
      const c = document.createElement("canvas");
      return !!(window.WebGL2RenderingContext && c.getContext("webgl2"));
    } catch (_) { return false; }
  }

  async load(onprogress) {
    this.head = new TalkingHead(this.container, {
      ttsEndpoint: "none",
      lipsyncModules: ["en"],
      cameraView: "upper",
      // Render at 1.5-2x on every screen (supersampled on laptops) for sharp detail.
      modelPixelRatio: Math.min(2, Math.max(1.5, window.devicePixelRatio || 1)) / (window.devicePixelRatio || 1),
      modelFPS: 60,
      cameraRotateEnable: false,
      cameraZoomEnable: false,
      cameraPanEnable: false,
      avatarIdleEyeContact: 0.6,
      avatarSpeakingEyeContact: 0.8,
      lightAmbientColor: 0xbfe6ff,
      lightAmbientIntensity: 2.2,
      lightDirectColor: 0x9fd8ff,
      lightDirectIntensity: 26,
      lightSpotIntensity: 0,
    });
    await this.head.showAvatar(AVATAR, (ev) => {
      if (ev.lengthComputable && onprogress) onprogress(ev.loaded / ev.total);
    });
    localiseLook(this.head);
    studioLook(this.head);
    const hs = addHeadset(this.head);
    this.glow = hs?.glow || null;
    try {
      const res = await fetch("/api/speech");
      if (res.ok) {
        const cfg = await res.json();
        if (cfg.azure) this.azure = cfg;
      }
    } catch (_) { /* no Azure: browser voices */ }
  }

  setState(state) {
    if (!this.head) return;
    if (this.glow) this.glow.emissiveIntensity = { listening: 3, thinking: 2.2, speaking: 2.6 }[state] || 1.6;
    if (state === "listening") this.head.lookAtCamera(800);
    if (state === "thinking") this.head.lookAhead?.(1200);
  }

  pause() { try { this.head?.stop(); } catch (_) {} }
  resume() { try { this.head?.start(); } catch (_) {} }

  greet() { try { this.head?.playGesture("namaste", 2.5); } catch (_) {} }

  stop() {
    this.cancelled = true;
    try { this.head?.stopSpeaking(); } catch (_) {}
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    this.speaking = false;
  }

  // Speaks the chunks one after another; resolves when done or stopped.
  async speak(chunks, browserVoiceFor) {
    if (!this.head) return;
    this.cancelled = false;
    this.speaking = true;
    try { await this.head.audioCtx?.resume(); } catch (_) {}
    try {
      if (this.azure) await this.speakAzure(chunks);
      else await this.speakBrowser(chunks, browserVoiceFor);
    } finally {
      this.speaking = false;
    }
  }

  // ---- Azure: real voice + exact visemes ----------------------------------

  async ensureSdk() {
    if (!window.SpeechSDK) {
      await new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "/static/vendor/speech-sdk/microsoft.cognitiveservices.speech.sdk.bundle-min.js";
        s.onload = resolve; s.onerror = reject;
        document.head.appendChild(s);
      });
    }
    if (!this.token || Date.now() - this.tokenAt > 8 * 60 * 1000) {
      const res = await fetch("/api/speech/token", { method: "POST" });
      if (!res.ok) throw new Error("speech token " + res.status);
      const t = await res.json();
      this.token = t.token; this.tokenAt = Date.now();
    }
    return window.SpeechSDK;
  }

  synthesize(sdk, text) {
    const hindi = isHindi(text);
    const voice = hindi ? this.azure.voices.hi : this.azure.voices.en;
    const lang = hindi ? "hi-IN" : "en-IN";
    const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'><voice name='${voice}'>${esc}</voice></speak>`;
    const config = sdk.SpeechConfig.fromAuthorizationToken(this.token, this.azure.region);
    config.speechSynthesisOutputFormat = sdk.SpeechSynthesisOutputFormat.Raw22050Hz16BitMonoPcm;
    const synth = new sdk.SpeechSynthesizer(config, null);
    const r = { audio: [], words: [], wtimes: [], wdurations: [], visemes: [], vtimes: [], vdurations: [] };
    synth.visemeReceived = (_s, e) => {
      const t = e.audioOffset / 10000;
      if (r.vtimes.length) r.vdurations[r.vdurations.length - 1] = Math.max(20, t - r.vtimes[r.vtimes.length - 1]);
      const v = AZURE_TO_OCULUS[e.visemeId] || "sil";
      if (v === "sil") { r.vtimes.push(t); r.visemes.push(null); r.vdurations.push(0); return; }
      r.visemes.push(v); r.vtimes.push(t); r.vdurations.push(80);
    };
    synth.wordBoundary = (_s, e) => {
      if (e.boundaryType === "WordBoundary") {
        r.words.push(e.text); r.wtimes.push(e.audioOffset / 10000); r.wdurations.push(e.duration / 10000);
      }
    };
    return new Promise((resolve, reject) => {
      synth.speakSsmlAsync(ssml, (result) => {
        synth.close();
        if (result.reason === sdk.ResultReason.SynthesizingAudioCompleted) {
          r.audio.push(result.audioData);
          // drop the silence markers
          const keep = r.visemes.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
          r.visemes = keep.map((i) => r.visemes[i]);
          r.vtimes = keep.map((i) => r.vtimes[i]);
          r.vdurations = keep.map((i) => r.vdurations[i]);
          resolve(r);
        } else reject(new Error(result.errorDetails || "synthesis failed"));
      }, (err) => { synth.close(); reject(err); });
    });
  }

  async speakAzure(chunks) {
    const sdk = await this.ensureSdk();
    // Synthesize the next chunk while the current one plays.
    let next = this.synthesize(sdk, chunks[0]);
    for (let i = 0; i < chunks.length && !this.cancelled; i++) {
      const r = await next;
      if (i + 1 < chunks.length) next = this.synthesize(sdk, chunks[i + 1]);
      if (this.cancelled) break;
      const durMs = r.audio.reduce((n, a) => n + a.byteLength / 2, 0) / 22050 * 1000;
      this.head.speakAudio(r, { lipsyncLang: "en" });
      await this.waitWhileSpeaking(durMs);
    }
  }

  // ---- browser voices: estimated visemes ---------------------------------

  speakBrowser(chunks, browserVoiceFor) {
    if (!("speechSynthesis" in window)) return Promise.resolve();
    speechSynthesis.cancel();
    return new Promise((resolve) => {
      chunks.forEach((chunk, i) => {
        const u = new SpeechSynthesisUtterance(chunk);
        const hindi = isHindi(chunk);
        const voice = browserVoiceFor(hindi);
        if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = hindi ? "hi-IN" : "en-IN";
        u.pitch = 1.05;
        u.onstart = () => {
          if (this.cancelled) return;
          // ~13 characters a second at normal rate
          const ms = Math.max(400, chunk.length / 13 * 1000);
          const silent = this.head.audioCtx.createBuffer(1, Math.ceil(ms / 1000 * 22050), 22050);
          const est = estimateVisemes(chunk, ms);
          this.head.speakAudio({ audio: silent, words: [], wtimes: [], wdurations: [], ...est });
        };
        u.onend = u.onerror = () => {
          try { this.head.stopSpeaking(); } catch (_) {}
          if (i === chunks.length - 1) resolve();
        };
        speechSynthesis.speak(u);
      });
    });
  }

  waitWhileSpeaking(maxMs) {
    return new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        if (this.cancelled || Date.now() - started > maxMs + 600 || (Date.now() - started > 300 && !this.head.isSpeaking)) resolve();
        else setTimeout(tick, 100);
      };
      tick();
    });
  }
}
