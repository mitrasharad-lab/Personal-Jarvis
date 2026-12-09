// Animated sci-fi command-deck backdrop for the talk screen.
// One full-bleed 2D canvas: nebula sky, drifting stars, a neon grid floor
// running to a glowing horizon, data rain, and HUD rings behind the face
// that react to Jarvis's state (idle, listening, thinking, speaking).

const COLORS = {
  idle: [94, 194, 255],
  listening: [110, 240, 210],
  thinking: [150, 150, 255],
  speaking: [120, 210, 255],
};
const GLYPHS = "01アイウエオカキクケコサシスセソ<>/\\#=+*ABCDEF0123456789जआइउ";

export class SciFiScene {
  constructor(host) {
    this.host = host;
    this.canvas = document.createElement("canvas");
    this.canvas.id = "scifi-canvas";
    this.canvas.setAttribute("aria-hidden", "true");
    host.prepend(this.canvas);
    this.ctx = this.canvas.getContext("2d");
    this.state = "idle";
    this.color = [...COLORS.idle];
    this.energy = 0; // eases toward 1 while speaking/listening
    this.running = false;
    this.t0 = performance.now();
    this.reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.resize = this.resize.bind(this);
    this.frame = this.frame.bind(this);
    new ResizeObserver(this.resize).observe(host);
    document.addEventListener("visibilitychange", () => (document.hidden ? this.stop() : this.start()));
    this.resize();
  }

  setState(state) { this.state = COLORS[state] ? state : "idle"; }

  // Where the HUD rings centre: behind the face (or orb) if one is shown.
  focus() {
    const el = this.host.querySelector("#avatar-stage:not([hidden])") || this.host.querySelector("#orb");
    const hr = this.host.getBoundingClientRect();
    if (el && el.offsetParent) {
      const r = el.getBoundingClientRect();
      const face = el.id === "avatar-stage";
      return { x: r.left - hr.left + r.width / 2, y: r.top - hr.top + r.height * (face ? 0.34 : 0.5),
        r: Math.min(r.width, r.height) * (face ? 0.36 : 0.62) };
    }
    return { x: this.w / 2, y: this.h * 0.35, r: Math.min(this.w, this.h) * 0.25 };
  }

  resize() {
    const r = this.host.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.w = r.width; this.h = r.height;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.makeSky();
    const n = Math.round(Math.min(220, (this.w * this.h) / 5000));
    this.stars = Array.from({ length: n }, () => ({
      x: Math.random() * this.w, y: Math.random() * this.h * 0.7,
      z: 0.2 + Math.random() * 0.8, p: Math.random() * Math.PI * 2,
    }));
    const cols = Math.max(6, Math.round(this.w / 46));
    this.rain = Array.from({ length: cols }, (_, i) => ({
      x: (i + 0.5) * (this.w / cols) + (Math.random() - 0.5) * 12,
      y: Math.random() * this.h, v: 18 + Math.random() * 40,
      len: 6 + Math.floor(Math.random() * 10), seed: Math.random() * 1000,
      on: Math.random() < 0.45,
    }));
    if (this.reduced) this.draw(0);
  }

  // Static nebula sky, drawn once per resize into an offscreen canvas.
  makeSky() {
    const c = document.createElement("canvas");
    c.width = this.canvas.width; c.height = this.canvas.height;
    const g = c.getContext("2d");
    g.scale(this.dpr, this.dpr);
    const { w, h } = this;
    const base = g.createLinearGradient(0, 0, 0, h);
    base.addColorStop(0, "#02040b");
    base.addColorStop(0.55, "#061428");
    base.addColorStop(1, "#01030a");
    g.fillStyle = base; g.fillRect(0, 0, w, h);
    const blob = (x, y, r, col) => {
      const rg = g.createRadialGradient(x, y, 0, x, y, r);
      rg.addColorStop(0, col); rg.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = rg; g.fillRect(0, 0, w, h);
    };
    blob(w * 0.18, h * 0.2, Math.max(w, h) * 0.45, "rgba(60,40,160,0.28)");
    blob(w * 0.85, h * 0.28, Math.max(w, h) * 0.4, "rgba(0,140,200,0.22)");
    blob(w * 0.5, h * 0.62, Math.max(w, h) * 0.5, "rgba(0,90,170,0.25)");
    blob(w * 0.62, h * 0.08, Math.max(w, h) * 0.25, "rgba(170,60,200,0.12)");
    // faint hex lattice
    g.strokeStyle = "rgba(94,194,255,0.045)"; g.lineWidth = 1;
    const s = 26, hh = s * Math.sqrt(3) / 2;
    for (let y = 0, row = 0; y < h * 0.66; y += hh, row++) {
      for (let x = (row % 2) * s * 1.5; x < w + s; x += s * 3) {
        g.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = Math.PI / 3 * k;
          g[k ? "lineTo" : "moveTo"](x + s * Math.cos(a), y + s * Math.sin(a));
        }
        g.closePath(); g.stroke();
      }
    }
    this.sky = c;
  }

  start() {
    if (this.running || this.reduced || document.hidden) return;
    this.running = true;
    requestAnimationFrame(this.frame);
  }

  stop() { this.running = false; }

  frame(now) {
    if (!this.running) return;
    if (!this.host.hidden && this.w) this.draw((now - this.t0) / 1000);
    requestAnimationFrame(this.frame);
  }

  draw(t) {
    const { ctx, w, h } = this;
    const target = COLORS[this.state];
    for (let i = 0; i < 3; i++) this.color[i] += (target[i] - this.color[i]) * 0.06;
    const active = this.state === "speaking" || this.state === "listening" ? 1 : this.state === "thinking" ? 0.6 : 0;
    this.energy += (active - this.energy) * 0.05;
    const [r, g, b] = this.color.map(Math.round);
    const rgba = (a) => `rgba(${r},${g},${b},${a})`;

    ctx.drawImage(this.sky, 0, 0, w, h);

    // stars
    for (const s of this.stars) {
      const tw = 0.45 + 0.55 * Math.sin(t * (1 + s.z * 2) + s.p);
      s.x -= s.z * 0.08; if (s.x < -2) s.x = w + 2;
      ctx.fillStyle = `rgba(200,230,255,${(0.25 + 0.6 * s.z) * tw})`;
      ctx.fillRect(s.x, s.y, s.z * 1.8, s.z * 1.8);
    }

    // data rain
    ctx.font = "11px ui-monospace, monospace";
    ctx.textAlign = "center";
    for (const d of this.rain) {
      if (!d.on) continue;
      d.y += d.v / 60;
      if (d.y - d.len * 13 > h * 0.72) { d.y = -10; d.on = Math.random() < 0.5; d.seed = Math.random() * 1000; }
      for (let k = 0; k < d.len; k++) {
        const yy = d.y - k * 13;
        if (yy < 0 || yy > h * 0.72) continue;
        const ch = GLYPHS[Math.floor(d.seed + k * 7 + t * 3 * (k === 0)) % GLYPHS.length];
        ctx.fillStyle = k === 0 ? "rgba(210,245,255,0.5)" : rgba(0.16 * (1 - k / d.len));
        ctx.fillText(ch, d.x, yy);
      }
    }
    if (!this.reduced) this.rain.forEach((d) => { if (!d.on && Math.random() < 0.002) d.on = true; });

    // horizon glow + perspective grid floor
    const hy = h * 0.72;
    const hg = ctx.createLinearGradient(0, hy - 60, 0, hy + 30);
    hg.addColorStop(0, "rgba(0,0,0,0)");
    hg.addColorStop(0.7, rgba(0.22 + this.energy * 0.12));
    hg.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = hg; ctx.fillRect(0, hy - 60, w, 90);
    const fl = ctx.createLinearGradient(0, hy, 0, h);
    fl.addColorStop(0, "rgba(4,18,36,0.9)"); fl.addColorStop(1, "rgba(1,4,10,1)");
    ctx.fillStyle = fl; ctx.fillRect(0, hy, w, h - hy);
    ctx.lineWidth = 1;
    const vx = w / 2, lines = 22;
    for (let i = -lines; i <= lines; i++) {
      const x = vx + i * (w / lines) * 1.6;
      const a = 0.28 * (1 - Math.abs(i) / (lines + 2));
      ctx.strokeStyle = rgba(a);
      ctx.beginPath(); ctx.moveTo(vx + i * 6, hy); ctx.lineTo(x, h); ctx.stroke();
    }
    const scroll = (t * (0.35 + this.energy * 0.5)) % 1;
    for (let k = 0; k < 14; k++) {
      const z = (k + scroll) / 14;
      const y = hy + (h - hy) * z * z;
      ctx.strokeStyle = rgba(0.06 + 0.3 * z);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }

    // HUD rings behind the face
    const f = this.focus();
    ctx.save();
    ctx.translate(f.x, f.y);
    const pulse = 1 + this.energy * 0.04 * Math.sin(t * 9);
    const R = f.r * pulse;
    const halo = ctx.createRadialGradient(0, 0, R * 0.3, 0, 0, R * 1.9);
    halo.addColorStop(0, rgba(0.16 + this.energy * 0.12));
    halo.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(0, 0, R * 1.9, 0, Math.PI * 2); ctx.fill();
    const speed = 0.25 + this.energy * 0.9 + (this.state === "thinking" ? 1.2 : 0);
    const ring = (rad, width, alpha, rot, arcs) => {
      ctx.save(); ctx.rotate(rot); ctx.strokeStyle = rgba(alpha); ctx.lineWidth = width;
      for (const [a0, a1] of arcs) { ctx.beginPath(); ctx.arc(0, 0, rad, a0, a1); ctx.stroke(); }
      ctx.restore();
    };
    ring(R * 1.18, 1, 0.35, 0, [[0, Math.PI * 2]]);
    ring(R * 1.3, 3, 0.55, t * speed, [[0, 1.1], [2.2, 3.0], [3.9, 5.4]]);
    ring(R * 1.45, 1.5, 0.35, -t * speed * 0.6, [[0.4, 2.6], [3.4, 4.2], [4.8, 6.0]]);
    ring(R * 1.62, 6, 0.12, t * speed * 0.3, [[0, 0.5], [1.6, 2.4], [3.2, 3.5], [4.6, 5.6]]);
    // tick marks
    ctx.save(); ctx.rotate(-t * speed * 0.2); ctx.strokeStyle = rgba(0.45); ctx.lineWidth = 1;
    for (let k = 0; k < 72; k++) {
      const a = (k / 72) * Math.PI * 2, long = k % 6 === 0;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * R * 1.52, Math.sin(a) * R * 1.52);
      ctx.lineTo(Math.cos(a) * R * (long ? 1.58 : 1.55), Math.sin(a) * R * (long ? 1.58 : 1.55));
      ctx.stroke();
    }
    ctx.restore();
    // voice bars around the ring while active
    if (this.energy > 0.05) {
      ctx.strokeStyle = rgba(0.6 * this.energy); ctx.lineWidth = 2;
      for (let k = 0; k < 48; k++) {
        const a = (k / 48) * Math.PI * 2;
        const amp = (0.5 + 0.5 * Math.sin(t * 11 + k * 1.7) * Math.sin(t * 4.3 + k * 0.6)) * R * 0.14 * this.energy;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * R * 1.2, Math.sin(a) * R * 1.2);
        ctx.lineTo(Math.cos(a) * (R * 1.2 + amp + 2), Math.sin(a) * (R * 1.2 + amp + 2));
        ctx.stroke();
      }
    }
    ctx.restore();

    // light beam rising from the floor under the face
    const beam = ctx.createLinearGradient(0, hy - h * 0.5, 0, hy + 20);
    beam.addColorStop(0, "rgba(0,0,0,0)"); beam.addColorStop(1, rgba(0.1 + this.energy * 0.08));
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(f.x - f.r * 0.6, hy - h * 0.5); ctx.lineTo(f.x + f.r * 0.6, hy - h * 0.5);
    ctx.lineTo(f.x + f.r * 1.4, hy + 20); ctx.lineTo(f.x - f.r * 1.4, hy + 20); ctx.fill();
    ctx.strokeStyle = rgba(0.5); ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.ellipse(f.x, hy + 8, f.r * 1.4, f.r * 0.18, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = rgba(0.25);
    ctx.beginPath(); ctx.ellipse(f.x, hy + 8, f.r * 1.75, f.r * 0.24, 0, 0, Math.PI * 2); ctx.stroke();

    // scanlines + vignette
    ctx.fillStyle = "rgba(0,0,0,0.12)";
    for (let y = (t * 20) % 4; y < h; y += 4) ctx.fillRect(0, y, w, 1);
    const vg = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.75);
    vg.addColorStop(0, "rgba(0,0,0,0)"); vg.addColorStop(1, "rgba(0,0,0,0.65)");
    ctx.fillStyle = vg; ctx.fillRect(0, 0, w, h);
  }
}

// Small HUD panels with live readouts. Wide screens show all four corners;
// phones show only the top two (CSS hides the rest).
export function mountHud(host, getMode) {
  const hud = document.createElement("div");
  hud.id = "hud";
  hud.setAttribute("aria-hidden", "true");
  hud.innerHTML = `
    <div class="hud-panel tl"><div class="hud-k">J.A.R.V.I.S</div><div class="hud-v" data-k="status">ONLINE</div><div class="hud-bar"><i></i></div></div>
    <div class="hud-panel tr"><div class="hud-k" data-k="date"></div><div class="hud-v" data-k="time"></div></div>
    <div class="hud-panel bl"><div class="hud-k">MODE</div><div class="hud-v" data-k="mode"></div><div class="hud-wave">${"<i></i>".repeat(16)}</div></div>
    <div class="hud-panel br"><div class="hud-k">LINK</div><div class="hud-v">SECURE · SYNCED</div><div class="hud-k" data-k="uptime"></div></div>`;
  host.prepend(hud);
  const q = (k) => hud.querySelector(`[data-k="${k}"]`);
  const started = Date.now();
  const tick = () => {
    const now = new Date();
    q("time").textContent = now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
    q("date").textContent = now.toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", year: "numeric" }).toUpperCase();
    q("mode").textContent = (getMode?.() || "Jarvis").toUpperCase();
    const s = Math.floor((Date.now() - started) / 1000);
    q("uptime").textContent = `SESSION ${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  };
  tick(); setInterval(tick, 1000);
  return {
    setState(state) {
      hud.dataset.state = state;
      q("status").textContent = { listening: "LISTENING", thinking: "PROCESSING", speaking: "RESPONDING" }[state] || "ONLINE";
    },
  };
}
