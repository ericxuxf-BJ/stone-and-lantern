export const STONE_CSS = `:root {
  color-scheme: dark;
  --bg: #111315;
  --bg-warm: #151310;
  --surface: #181b1e;
  --surface-warm: #1c1914;
  --surface-alt: #1f2327;
  --alcove-bg: #0b0c0e;
  --alcove-wall: #16181b;
  --text: #e4e0d8;
  --muted: #9b958a;
  --cool-muted: #8b949b;
  --border: #2c3035;
  --border-warm: #3a3226;
  --accent: #d3b683;
  --accent-bright: #f4d89e;
  --accent-soft: #9e8458;
  --notice-bg: #1c1a15;
  --danger: #d4897c;
  --veil-stroke: rgba(211, 182, 131, 0.075);
  --veil-fill: rgba(211, 182, 131, 0.02);
  --font-serif: Georgia, "Palatino Linotype", "Book Antiqua", Palatino, "Times New Roman", serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
}

:root[data-theme="light"] {
  color-scheme: light;
  --bg: #f4f1ea;
  --bg-warm: #f6efe2;
  --surface: #faf8f3;
  --surface-warm: #fcf7ec;
  --surface-alt: #ede8dd;
  --alcove-bg: #ebe3d3;
  --alcove-wall: #dfd6c3;
  --text: #22201c;
  --muted: #666056;
  --cool-muted: #5b6369;
  --border: #d9d2c3;
  --border-warm: #d4c4a8;
  --accent: #7a5b2c;
  --accent-bright: #c48a34;
  --accent-soft: #967746;
  --notice-bg: #efe9dc;
  --danger: #8f3d32;
  --veil-stroke: rgba(122, 91, 44, 0.095);
  --veil-fill: rgba(122, 91, 44, 0.025);
}

* {
  box-sizing: border-box;
}

html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-serif);
  font-size: 17px;
  line-height: 1.72;
  -webkit-font-smoothing: antialiased;
}

body[data-hall="outer-corridor"] {
  background: var(--bg-warm);
}

body[data-hall="outer-corridor"] .card {
  background: var(--surface-warm);
  border-color: var(--border-warm);
}

body[data-hall="inner-cave"] .meta-line {
  color: var(--cool-muted);
}

.entrance-light-overlay {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
  z-index: 0;
  overflow: hidden;
}

.entrance-light-svg {
  display: block;
  width: 100%;
  height: 100%;
}

.cave-veil-shaft {
  opacity: 0;
  transform-box: fill-box;
  transform-origin: 0% 0%;
  animation: caveObliqueShaft 4.2s cubic-bezier(0.14, 0.72, 0.22, 1) 0.2s 1 both;
}

@keyframes caveObliqueShaft {
  0% { opacity: 0; transform: scale(0.04, 0.04); }
  45% { opacity: 0.92; transform: scale(0.76, 0.76); }
  82% { opacity: 1; transform: scale(1, 1); }
  100% { opacity: 0.84; transform: scale(1, 1); }
}

.shell {
  position: relative;
  z-index: 1;
  max-width: 48rem;
  margin: 0 auto;
  padding: 2rem 1.4rem 4.5rem;
}

.cave-veil-wrap {
  position: relative;
  overflow: hidden;
  padding-top: 0.45rem;
}

.cave-veil {
  position: absolute;
  inset: 0 0 auto 0;
  width: 100%;
  height: 22rem;
  pointer-events: none;
  z-index: 0;
}

.cave-veil-path {
  fill: var(--veil-fill);
  stroke: var(--veil-stroke);
  stroke-width: 1.25;
}

.cave-veil-arc {
  fill: none;
  stroke: var(--veil-stroke);
  stroke-width: 0.95;
}

.cave-veil-body {
  position: relative;
  z-index: 1;
}

.site-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem 1.5rem;
  padding-bottom: 1.1rem;
  margin-bottom: 2.2rem;
  border-bottom: 1px solid var(--border);
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 0.7rem;
  font-size: 1.14rem;
  letter-spacing: 0.04em;
  color: var(--text);
  text-decoration: none;
}

.brand-mark {
  display: block;
  flex: 0 0 auto;
}

.mark-stroke {
  fill: none;
  stroke: currentColor;
  stroke-width: 2.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.mark-stroke-inner {
  fill: none;
  stroke: var(--muted);
  stroke-width: 1.3;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.78;
}

.mark-strata-sub {
  fill: none;
  stroke: var(--muted);
  stroke-width: 1.2;
  stroke-linecap: round;
  opacity: 0.68;
}

.mark-strata-deep {
  fill: none;
  stroke: var(--muted);
  stroke-width: 1;
  stroke-linecap: round;
  opacity: 0.42;
}

.mark-wave {
  fill: none;
  stroke: var(--accent);
  stroke-width: 1.05;
  opacity: 0.68;
}

.mark-wave-outer {
  fill: none;
  stroke: var(--accent);
  stroke-width: 0.75;
  opacity: 0.3;
}

.mark-particle {
  fill: var(--accent-bright);
}

.mark-oculus {
  fill: var(--accent);
  opacity: 0.88;
}

.site-nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem 1.15rem;
  font-size: 0.9rem;
}

.site-nav a {
  color: var(--muted);
  text-decoration: none;
}

.site-nav a:hover,
.site-nav a[aria-current="page"] {
  color: var(--accent);
}

.theme-btn,
.btn {
  font-family: var(--font-serif);
  font-size: 0.86rem;
  background: transparent;
  color: var(--accent);
  border: 1px solid var(--border);
  padding: 0.34rem 0.78rem;
  cursor: pointer;
  text-decoration: none;
  display: inline-block;
  line-height: 1.4;
}

.theme-btn:hover,
.btn:hover {
  border-color: var(--accent-soft);
  background: var(--surface);
}

.btn-primary {
  border-color: var(--accent-soft);
  background: var(--surface);
}

h1, h2, h3 {
  font-weight: 500;
  letter-spacing: 0.015em;
  line-height: 1.3;
}

h1 {
  font-size: 1.85rem;
  margin: 0 0 0.65rem;
}

h2 {
  font-size: 1.25rem;
  margin: 1.8rem 0 0.6rem;
}

a {
  color: var(--accent);
  text-underline-offset: 0.18em;
}

p {
  margin: 0 0 1.05rem;
}

.muted {
  color: var(--muted);
  font-size: 0.9rem;
}

.mono {
  font-family: var(--font-mono);
  font-size: 0.84rem;
  font-variant-numeric: tabular-nums;
}

.meta-line {
  color: var(--muted);
  font-size: 0.84rem;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  margin-bottom: 0.55rem;
}

.notice {
  background: var(--notice-bg);
  border: 1px solid var(--border);
  border-left: 3px solid var(--accent-soft);
  padding: 0.95rem 1.2rem;
  margin: 1.4rem 0;
  font-size: 0.94rem;
}

.notice-error {
  border-left-color: var(--danger);
}

.doors {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(17rem, 1fr));
  gap: 1.2rem;
  margin: 1.8rem 0 2rem;
}

.card {
  background: var(--surface);
  border: 1px solid var(--border);
  padding: 1.25rem 1.4rem;
  margin-bottom: 1.15rem;
}

.card h2 {
  margin-top: 0;
  font-size: 1.16rem;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.65rem;
  align-items: center;
  margin: 1.2rem 0 1.6rem;
}

pre.raw-stone {
  background: var(--surface);
  border: 1px solid var(--border);
  padding: 1.2rem 1.35rem;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 0.87rem;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  margin: 1rem 0;
}

.lens-box {
  background: var(--surface);
  border: 1px solid var(--border);
  padding: 1.2rem;
  margin: 1rem 0;
}

.svg-stage {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 8rem;
  padding: 0.75rem;
  background: var(--surface-alt);
}

.svg-stage img {
  max-width: 100%;
  height: auto;
  display: block;
}

.whisper {
  border-left: 2px solid var(--border);
  padding-left: 1rem;
  margin: 1.2rem 0;
  color: var(--muted);
  font-style: italic;
}

.form-grid {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  margin-top: 1.2rem;
}

.field label {
  display: block;
  font-size: 0.92rem;
  margin-bottom: 0.3rem;
}

.field input[type="text"],
.field textarea {
  width: 100%;
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--border);
  padding: 0.65rem 0.8rem;
  font-family: var(--font-serif);
  font-size: 0.96rem;
  line-height: 1.5;
}

.field textarea {
  min-height: 7.5rem;
  resize: vertical;
}

.hp-trap {
  position: absolute;
  left: -9999px;
  width: 1px;
  height: 1px;
  overflow: hidden;
}

.lantern-alcove {
  display: grid;
  grid-template-columns: minmax(11rem, 15.5rem) 1fr;
  align-items: center;
  gap: 1.3rem;
  padding: 1.2rem 1.35rem;
  margin: 1.4rem 0;
  background: var(--surface-warm);
  border: 1px solid var(--border-warm);
}

@media (max-width: 640px) {
  .lantern-alcove {
    grid-template-columns: 1fr;
  }
}

.lantern-alcove.is-lit {
  background: var(--notice-bg);
  border-color: var(--accent-soft);
}

.lantern-stage {
  background: var(--alcove-bg);
  border: 1px solid var(--border-warm);
  padding: 0.55rem;
}

.lantern-glyph {
  display: block;
  width: 100%;
  height: auto;
}

.k-niche-fill {
  fill: var(--alcove-wall);
  stroke: var(--border-warm);
  stroke-width: 1.2;
}

.k-niche-arc {
  fill: none;
  stroke: var(--border);
  stroke-width: 0.9;
  opacity: 0.55;
}

.k-ground {
  stroke: var(--border);
  stroke-width: 1.2;
}

.k-stone {
  fill: none;
  stroke: var(--muted);
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: stroke 1.2s ease 1.1s;
}

.k-stone-body {
  fill: var(--surface-warm);
}

.k-stone-chamber {
  fill: var(--alcove-bg);
}

.lantern-alcove.is-lit .k-stone {
  stroke: var(--accent-soft);
}

.k-wick {
  stroke: var(--muted);
  stroke-width: 1.6;
  stroke-linecap: round;
}

.k-breath-track {
  fill: none;
  stroke: var(--border);
  stroke-width: 1;
  opacity: 0.45;
}

.k-breath-ring {
  fill: none;
  stroke: var(--accent-bright);
  stroke-width: 1.8;
  stroke-dasharray: 289;
  stroke-dashoffset: 289;
  transition: stroke-dashoffset 0.14s linear, opacity 0.4s ease;
}

.k-ember-gather {
  fill: var(--accent);
  opacity: 0;
  transition: opacity 0.14s linear;
}

.k-taper,
.k-wall-glow,
.k-chamber-glow,
.k-floor-glow,
.k-flame-outer,
.k-flame-core,
.k-mote-1,
.k-mote-2 {
  opacity: 0;
  transform-box: fill-box;
  transform-origin: center;
}

.k-flame-outer,
.k-flame-core {
  transform-origin: 50% 92%;
}

.lantern-alcove.is-lit .k-taper {
  animation: kTaper 1.25s cubic-bezier(0.25, 0.75, 0.35, 1) 0.05s 1 both;
}

.lantern-alcove.is-lit .k-flame-outer {
  animation: kFlame 1.55s cubic-bezier(0.2, 0.85, 0.3, 1) 0.95s 1 both;
}

.lantern-alcove.is-lit .k-flame-core {
  animation: kCore 1.4s ease-out 0.92s 1 both;
}

.lantern-alcove.is-lit .k-chamber-glow {
  animation: kHalo 1.85s ease-out 0.95s 1 both;
}

.lantern-alcove.is-lit .k-wall-glow {
  animation: kWall 2.2s ease-out 1.1s 1 both;
}

.lantern-alcove.is-lit .k-floor-glow {
  animation: kFloor 2.0s ease-out 1.35s 1 both;
}

.lantern-alcove.is-lit .k-mote-1 {
  animation: kMoteA 2.5s ease-out 1.2s 1 both;
}

.lantern-alcove.is-lit .k-mote-2 {
  animation: kMoteB 2.7s ease-out 1.55s 1 both;
}

@keyframes kTaper {
  0% { opacity: 0; transform: translate(94px, -54px) scale(0.5); }
  18% { opacity: 0.95; transform: translate(72px, -40px) scale(1); }
  74% { opacity: 1; transform: translate(8px, -4px) scale(0.95); }
  88% { opacity: 1; transform: translate(0, 0) scale(1.25); }
  100% { opacity: 0; transform: translate(0, -2px) scale(0.4); }
}

@keyframes kFlame {
  0% { opacity: 0; transform: scale(0.15, 0.1); }
  30% { opacity: 0.95; transform: scale(1.12, 1.18); }
  58% { opacity: 1; transform: scale(0.96, 1.04); }
  100% { opacity: 0.96; transform: scale(1, 1); }
}

@keyframes kCore {
  0% { opacity: 0; transform: scale(0.2); }
  26% { opacity: 1; transform: scale(1.25); }
  100% { opacity: 0.95; transform: scale(1); }
}

@keyframes kHalo {
  0% { opacity: 0; transform: scale(0.35); }
  45% { opacity: 0.9; transform: scale(1.06); }
  100% { opacity: 0.82; transform: scale(1); }
}

@keyframes kWall {
  0% { opacity: 0; transform: scale(0.65); }
  100% { opacity: 0.74; transform: scale(1); }
}

@keyframes kFloor {
  0% { opacity: 0; }
  100% { opacity: 0.65; }
}

@keyframes kMoteA {
  0% { opacity: 0; transform: translate(0, 0); }
  25% { opacity: 0.85; }
  100% { opacity: 0; transform: translate(-7px, -28px); }
}

@keyframes kMoteB {
  0% { opacity: 0; transform: translate(0, 0); }
  30% { opacity: 0.7; }
  100% { opacity: 0; transform: translate(9px, -24px); }
}

.receipt-card {
  border-color: var(--accent-soft);
  animation: receiptRise 1.1s ease 1.4s 1 both;
}

@keyframes receiptRise {
  0% { opacity: 0.28; transform: translateY(6px); }
  100% { opacity: 1; transform: translateY(0); }
}

@media (prefers-reduced-motion: reduce) {
  .cave-veil-shaft,
  .lantern-alcove.is-lit .k-taper,
  .lantern-alcove.is-lit .k-flame-outer,
  .lantern-alcove.is-lit .k-flame-core,
  .lantern-alcove.is-lit .k-chamber-glow,
  .lantern-alcove.is-lit .k-wall-glow,
  .lantern-alcove.is-lit .k-floor-glow,
  .lantern-alcove.is-lit .k-mote-1,
  .lantern-alcove.is-lit .k-mote-2,
  .receipt-card {
    animation-duration: 0.001ms !important;
    animation-delay: 0ms !important;
  }
}

.still-ember-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 9px 2px rgba(211, 182, 131, 0.34);
  margin-right: 0.5rem;
  vertical-align: middle;
}

.monolith-block {
  background: var(--alcove-bg);
  border: 1px solid var(--border);
  padding: 0.9rem 1.1rem;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  line-height: 1.5;
  color: var(--cool-muted);
  margin: 0.85rem 0 1.4rem;
}

.lithic-seal-box {
  margin: 0.7rem 0 0.95rem;
  padding: 0.6rem 0.75rem;
  background: var(--alcove-bg);
  border: 1px solid var(--border);
}

.lithic-seal {
  display: block;
  width: 100%;
  max-width: 22rem;
  height: auto;
}

.lithic-bedrock {
  stroke: var(--border);
  stroke-width: 1;
}

.lithic-incision {
  fill: var(--cool-muted);
}

.lithic-vein {
  fill: var(--accent);
}

.threshold-banner {
  max-height: 0;
  opacity: 0;
  overflow: hidden;
  background: var(--surface);
  border: 0 solid var(--border);
  border-left: 0 solid var(--accent-soft);
  padding: 0 1.15rem;
  margin: 0;
  transition: max-height 0.75s ease, opacity 0.75s ease, padding 0.65s ease, margin 0.65s ease, border-width 0.4s ease;
}

.threshold-banner.is-open {
  max-height: 18rem;
  opacity: 1;
  border-width: 1px;
  border-left-width: 2px;
  padding: 0.85rem 1.15rem 0.95rem;
  margin: 0 0 1.8rem;
}

.threshold-banner-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 1rem;
  margin-bottom: 0.65rem;
}

.threshold-banner-label {
  font-size: 0.84rem;
  color: var(--muted);
}

.threshold-banner-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.65rem;
}

.voiceprint-canvas {
  display: block;
  width: 100%;
  height: 112px;
  background: #090a0c;
  border: 1px solid var(--border);
}

.voiceprint-scale {
  display: flex;
  justify-content: space-between;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--muted);
  margin-top: 0.4rem;
}

.voiceprint-meaning {
  font-size: 0.84rem;
  color: var(--muted);
  margin: 0.5rem 0 0;
}

.link-btn {
  background: none;
  border: 0;
  padding: 0;
  font: inherit;
  color: var(--accent);
  text-decoration: underline;
  text-underline-offset: 0.18em;
  cursor: pointer;
}

.colophon-note {
  margin-top: 1.4rem;
  padding: 1.05rem 1.25rem;
  border: 1px solid var(--border);
  border-left: 3px solid var(--accent-soft);
  background: var(--surface);
  color: var(--muted);
  font-style: italic;
  font-size: 0.94rem;
}

.hold-status {
  margin-top: 0.5rem;
  min-height: 1.3rem;
}

.lantern-alcove-copy p {
  margin: 0.25rem 0 0;
}

.receipt-meta {
  margin-top: 1.1rem;
  padding-top: 0.85rem;
  border-top: 1px solid var(--border);
  color: var(--muted);
  font-family: var(--font-mono);
  font-size: 0.8rem;
}

.receipt-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 1rem;
  margin-top: 1.4rem;
}

.hidden {
  display: none;
}

.site-footer {
  margin-top: 3.2rem;
  padding-top: 1.2rem;
  border-top: 1px solid var(--border);
  color: var(--muted);
  font-size: 0.84rem;
}
`;

export const LENS_JS = `(function () {
  "use strict";

  // 1. Cookie-free basalt/stone theme preference (sessionStorage only, zero cookies).
  var root = document.documentElement;
  var themeBtn = document.getElementById("theme-toggle");

  function applyTheme(theme) {
    if (theme === "light") {
      root.setAttribute("data-theme", "light");
      if (themeBtn) themeBtn.textContent = "Basalt Night";
    } else {
      root.removeAttribute("data-theme");
      if (themeBtn) themeBtn.textContent = "Stone Day";
    }
  }

  try {
    var saved = window.sessionStorage.getItem("sal_theme");
    if (saved === "light" || saved === "dark") {
      applyTheme(saved);
    }
  } catch (_) {
    // Ignore storage access restrictions.
  }

  if (themeBtn) {
    themeBtn.addEventListener("click", function () {
      var next = root.getAttribute("data-theme") === "light" ? "dark" : "light";
      applyTheme(next);
      try {
        window.sessionStorage.setItem("sal_theme", next);
      } catch (_) {
        // Zero-cookie fallback: in-memory toggle only.
      }
    });
  }

  // 2. Non-destructive Raw Stone / Sensory Lens view toggle.
  var rawToggle = document.getElementById("toggle-raw-stone");
  var rawPanel = document.getElementById("raw-stone-panel");
  if (rawToggle && rawPanel) {
    rawToggle.addEventListener("click", function () {
      var isHidden = rawPanel.classList.toggle("hidden");
      rawToggle.textContent = isHidden ? "Show Raw Stone Bytes" : "Hide Raw Stone Bytes";
    });
  }

  // 3. Hardware-safe declarative WebAudio Acoustic Lens (cave.audio.v1).
  // Never autoplays; enforces soft-limiter DynamicsCompressorNode + hard gain cap <= 0.5.
  (function initAcousticLens() {
    var playBtn = document.getElementById("audio-lens-play");
    var stopBtn = document.getElementById("audio-lens-stop");
    var statusEl = document.getElementById("audio-lens-status");
    var scoreEl = document.getElementById("cave-audio-score");

    if (!playBtn || !scoreEl) return;

    var activeCtx = null;
    var stopTimer = null;

    function stopPlayback(label) {
      if (stopTimer !== null) {
        window.clearTimeout(stopTimer);
        stopTimer = null;
      }
      if (activeCtx) {
        var closing = activeCtx;
        activeCtx = null;
        try {
          var p = closing.close();
          if (p && typeof p.catch === "function") {
            p.catch(function () {});
          }
        } catch (_) {
          // Ignore already-closed AudioContext.
        }
      }
      if (statusEl && label) {
        statusEl.textContent = label;
      }
    }

    function isFiniteNum(v) {
      return typeof v === "number" && Number.isFinite(v);
    }

    function validateClientScore(score) {
      if (!score || typeof score !== "object" || Array.isArray(score)) return false;
      if (score.score_schema !== "cave.audio.v1") return false;
      if (!isFiniteNum(score.duration_sec) || score.duration_sec < 0.5 || score.duration_sec > 60) return false;
      if (!Array.isArray(score.voices) || score.voices.length < 1 || score.voices.length > 4) return false;
      var allowedWaves = { sine: true, triangle: true, sawtooth: true, square: true };
      var totalNotes = 0;
      for (var i = 0; i < score.voices.length; i++) {
        var v = score.voices[i];
        if (!v || typeof v.wave !== "string" || !Object.prototype.hasOwnProperty.call(allowedWaves, v.wave)) return false;
        if (!Array.isArray(v.notes) || v.notes.length < 1) return false;
        for (var j = 0; j < v.notes.length; j++) {
          totalNotes++;
          if (totalNotes > 256) return false;
          var n = v.notes[j];
          if (!n || typeof n !== "object") return false;
          if (!isFiniteNum(n.hz) || n.hz < 40 || n.hz > 4000) return false;
          if (!isFiniteNum(n.start) || n.start < 0 || n.start >= score.duration_sec) return false;
          if (!isFiniteNum(n.dur) || n.dur < 0.05 || n.dur > 30) return false;
          if (n.start + n.dur > score.duration_sec + 0.5001) return false;
          if (!isFiniteNum(n.gain) || n.gain < 0.01 || n.gain > 0.3) return false;
          if (n.attack !== undefined && (!isFiniteNum(n.attack) || n.attack < 0.01 || n.attack > 5.0)) return false;
          if (n.release !== undefined && (!isFiniteNum(n.release) || n.release < 0.01 || n.release > 8.0)) return false;
        }
      }
      return totalNotes >= 1;
    }

    playBtn.addEventListener("click", function () {
      stopPlayback("");
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        if (statusEl) statusEl.textContent = "WebAudio is unavailable in this browser; read the raw score below.";
        return;
      }

      var score;
      try {
        score = JSON.parse(scoreEl.textContent || "");
      } catch (_) {
        if (statusEl) statusEl.textContent = "Unable to parse acoustic score.";
        return;
      }

      if (!validateClientScore(score)) {
        if (statusEl) statusEl.textContent = "Score failed client safety bounds and will not play.";
        return;
      }

      try {
        var ctx = new AudioCtx();
        activeCtx = ctx;
        if (ctx.state === "suspended" && typeof ctx.resume === "function") {
          ctx.resume().catch(function () {});
        }

        // Master ear-protection chain: DynamicsCompressorNode -> hard master gain cap (0.45 <= 0.5).
        var compressor = ctx.createDynamicsCompressor();
        compressor.threshold.setValueAtTime(-16, ctx.currentTime);
        compressor.knee.setValueAtTime(18, ctx.currentTime);
        compressor.ratio.setValueAtTime(12, ctx.currentTime);
        compressor.attack.setValueAtTime(0.002, ctx.currentTime);
        compressor.release.setValueAtTime(0.15, ctx.currentTime);

        var masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(0.45, ctx.currentTime);

        compressor.connect(masterGain);
        masterGain.connect(ctx.destination);

        var t0 = ctx.currentTime + 0.05;
        for (var i = 0; i < score.voices.length; i++) {
          var voice = score.voices[i];
          for (var j = 0; j < voice.notes.length; j++) {
            var note = voice.notes[j];
            var osc = ctx.createOscillator();
            var env = ctx.createGain();
            var rawAttack = isFiniteNum(note.attack) ? note.attack : 0.05;
            var rawRelease = isFiniteNum(note.release) ? note.release : 0.15;
            var attack = Math.min(rawAttack, note.dur * 0.45);
            var release = Math.min(rawRelease, Math.max(0.01, note.dur - attack));
            var noteStart = t0 + note.start;
            var attackEnd = noteStart + attack;
            var noteEnd = noteStart + note.dur;
            var releaseStart = Math.max(attackEnd, noteEnd - release);
            var safeGain = Math.min(0.3, Math.max(0.01, note.gain));

            osc.type = voice.wave;
            osc.frequency.setValueAtTime(note.hz, noteStart);

            env.gain.setValueAtTime(0.0001, noteStart);
            env.gain.linearRampToValueAtTime(safeGain, attackEnd);
            if (releaseStart > attackEnd + 0.0005) {
              env.gain.setValueAtTime(safeGain, releaseStart);
            }
            env.gain.exponentialRampToValueAtTime(0.0001, noteEnd + 0.02);

            osc.connect(env);
            env.connect(compressor);
            osc.start(noteStart);
            osc.stop(noteEnd + 0.05);
          }
        }

        if (statusEl) {
          statusEl.textContent = "Playing softly (" + score.duration_sec + "s, soft-limited master bus)...";
        }

        stopTimer = window.setTimeout(function () {
          stopPlayback("Silence resumed.");
        }, Math.ceil((score.duration_sec + 0.8) * 1000));
      } catch (_) {
        stopPlayback("Unable to start audio playback safely.");
      }
    });

    if (stopBtn) {
      stopBtn.addEventListener("click", function () {
        stopPlayback("Stopped.");
      });
    }
  })();

  // 4. Single Signature Audio + Live FFT Voiceprint (A1-v2: Distant Signal -> Stone Cave Silence).
  // Hidden at rest on Entrance (/); unfolds gently at the top on the visitor's first
  // non-navigating click (once per tab session, zero cookies) or via explicit replay trigger.
  (function initThresholdVoiceprint() {
    var banner = document.getElementById("threshold-banner");
    var replayBtn = document.getElementById("threshold-voiceprint-btn") || document.getElementById("receipt-resonance-btn");
    if (!banner && !replayBtn) return;

    var closeBtn = document.getElementById("threshold-banner-close");
    var canvas = document.getElementById("threshold-voiceprint");
    var statusEl = document.getElementById("threshold-voiceprint-status");
    var vpCtx = canvas && typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
    var activeCtx = null;
    var activeTimer = null;
    var foldTimer = null;
    var specRaf = null;

    function clearCanvas() {
      if (!vpCtx || !canvas) return;
      vpCtx.fillStyle = "#090a0c";
      vpCtx.fillRect(0, 0, canvas.width, canvas.height);
      vpCtx.strokeStyle = "rgba(155, 149, 138, 0.14)";
      vpCtx.lineWidth = 1;
      vpCtx.font = "10px monospace";
      vpCtx.fillStyle = "rgba(155, 149, 138, 0.45)";
      var refs = [110, 220, 330, 440, 550, 880];
      for (var i = 0; i < refs.length; i++) {
        var hz = refs[i];
        var y = canvas.height - ((hz - 80) / (1100 - 80)) * canvas.height;
        if (y > 8 && y < canvas.height - 6) {
          vpCtx.beginPath();
          vpCtx.moveTo(0, y);
          vpCtx.lineTo(canvas.width, y);
          vpCtx.stroke();
          vpCtx.fillText(hz + " Hz", 6, y - 3);
        }
      }
    }

    function stopVoiceprint() {
      if (specRaf !== null) {
        window.cancelAnimationFrame(specRaf);
        specRaf = null;
      }
      if (activeTimer !== null) {
        window.clearTimeout(activeTimer);
        activeTimer = null;
      }
      if (foldTimer !== null) {
        window.clearTimeout(foldTimer);
        foldTimer = null;
      }
      if (activeCtx) {
        var c = activeCtx;
        activeCtx = null;
        try {
          var p = c.close();
          if (p && typeof p.catch === "function") p.catch(function () {});
        } catch (_) {}
      }
    }

    function createAnalogNoise(ctx, sec) {
      var len = Math.floor(ctx.sampleRate * sec);
      var buf = ctx.createBuffer(1, len, ctx.sampleRate);
      var data = buf.getChannelData(0);
      var b0 = 0, b1 = 0, b2 = 0;
      for (var i = 0; i < len; i++) {
        var w = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + w * 0.029;
        b1 = 0.985 * b1 + w * 0.032;
        b2 = 0.950 * b2 + w * 0.048;
        data[i] = (b0 + b1 + b2 + w * 0.04) * 0.7;
      }
      return buf;
    }

    function foldBannerQuietly() {
      stopVoiceprint();
      if (banner) {
        banner.classList.remove("is-open");
        banner.setAttribute("aria-hidden", "true");
      }
      if (statusEl) statusEl.textContent = "Silent (0.0)";
    }

    if (closeBtn) {
      closeBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        foldBannerQuietly();
      });
    }

    clearCanvas();

    function awakenResonance(autoFoldAfter) {
      if (banner) {
        banner.classList.add("is-open");
        banner.setAttribute("aria-hidden", "false");
      }
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        if (statusEl) statusEl.textContent = "WebAudio unavailable in this browser.";
        return;
      }
      stopVoiceprint();
      clearCanvas();

      try {
        var ctx = new AudioCtx();
        activeCtx = ctx;
        if (ctx.state === "suspended" && typeof ctx.resume === "function") {
          ctx.resume().catch(function () {});
        }

        var comp = ctx.createDynamicsCompressor();
        comp.threshold.setValueAtTime(-16, ctx.currentTime);
        comp.knee.setValueAtTime(16, ctx.currentTime);
        comp.ratio.setValueAtTime(10, ctx.currentTime);

        var master = ctx.createGain();
        master.gain.setValueAtTime(0.45, ctx.currentTime);

        var analyser = ctx.createAnalyser();
        analyser.fftSize = 4096;
        analyser.minDecibels = -82;
        analyser.maxDecibels = -18;
        analyser.smoothingTimeConstant = 0.08;

        comp.connect(master);
        master.connect(analyser);
        analyser.connect(ctx.destination);

        var t0 = ctx.currentTime + 0.05;

        // 0.00s -> 0.88s: Warm low-mid deep-space radio dust, cutting cleanly to 0.0 at 0.88s.
        var nSrc = ctx.createBufferSource();
        nSrc.buffer = createAnalogNoise(ctx, 1.05);
        var bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(680, t0);
        bp.Q.setValueAtTime(1.35, t0);
        var nGain = ctx.createGain();
        nGain.gain.setValueAtTime(0.0001, t0);
        nGain.gain.linearRampToValueAtTime(0.072, t0 + 0.16);
        nGain.gain.setValueAtTime(0.062, t0 + 0.80);
        nGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.89);
        nSrc.connect(bp);
        bp.connect(nGain);
        nGain.connect(comp);
        nSrc.start(t0);
        nSrc.stop(t0 + 0.94);

        // Two soft descending settling pulses (550 Hz -> 440 Hz, exact 5:4 settling home).
        var pulses = [
          { hz: 550, start: 0.24, dur: 0.095, peak: 0.036 },
          { hz: 440, start: 0.50, dur: 0.120, peak: 0.042 }
        ];
        for (var p = 0; p < pulses.length; p++) {
          var dot = pulses[p];
          var ds = t0 + dot.start;
          var oDot = ctx.createOscillator();
          var gDot = ctx.createGain();
          oDot.type = "sine";
          oDot.frequency.setValueAtTime(dot.hz, ds);
          gDot.gain.setValueAtTime(0.0001, ds);
          gDot.gain.linearRampToValueAtTime(dot.peak, ds + 0.018);
          gDot.gain.exponentialRampToValueAtTime(0.0001, ds + dot.dur);
          oDot.connect(gDot);
          gDot.connect(comp);
          oDot.start(ds);
          oDot.stop(ds + dot.dur + 0.02);
        }

        // 0.88s -> 4.43s: Pure integer granite-cave harmonic strata (110:220:330:440 Hz) -> endless silence.
        var caveLp = ctx.createBiquadFilter();
        caveLp.type = "lowpass";
        caveLp.frequency.setValueAtTime(1450, t0 + 0.88);
        caveLp.frequency.exponentialRampToValueAtTime(240, t0 + 4.35);
        caveLp.connect(comp);

        var strata = [
          { hz: 110, peak: 0.070, dur: 3.55 },
          { hz: 220, peak: 0.088, dur: 3.40 },
          { hz: 330, peak: 0.044, dur: 2.90 },
          { hz: 440, peak: 0.022, dur: 2.30 }
        ];
        for (var sIdx = 0; sIdx < strata.length; sIdx++) {
          var tone = strata[sIdx];
          var oTone = ctx.createOscillator();
          var gTone = ctx.createGain();
          oTone.type = "sine";
          oTone.frequency.setValueAtTime(tone.hz, t0 + 0.88);
          gTone.gain.setValueAtTime(0.0001, t0 + 0.88);
          gTone.gain.linearRampToValueAtTime(tone.peak, t0 + 1.14);
          gTone.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.88 + tone.dur);
          oTone.connect(gTone);
          gTone.connect(caveLp);
          oTone.start(t0 + 0.88);
          oTone.stop(t0 + 0.88 + tone.dur + 0.06);
        }

        if (statusEl) {
          statusEl.textContent = "Distant signal settling into basalt resonance (4.3s)...";
        }

        if (vpCtx && canvas) {
          var freqData = new Uint8Array(analyser.frequencyBinCount);
          var startPerf = performance.now();
          var spanMs = 4750;
          var lastX = 0;

          var drawStep = function () {
            if (activeCtx !== ctx) return;
            var elapsed = performance.now() - startPerf;
            var frac = Math.min(1, elapsed / spanMs);
            var curX = Math.floor(frac * canvas.width);
            analyser.getByteFrequencyData(freqData);
            var binHz = ctx.sampleRate / analyser.fftSize;
            var colW = Math.max(2, curX - lastX + 1);
            for (var y = 0; y < canvas.height; y++) {
              var hz = 80 + ((canvas.height - 1 - y) / canvas.height) * (1100 - 80);
              var bin = Math.round(hz / binHz);
              var val = bin < freqData.length ? freqData[bin] : 0;
              if (val > 8) {
                var norm = Math.min(1, (val - 8) / 145);
                var r = Math.floor(155 + norm * 100);
                var g = Math.floor(110 + norm * 126);
                var b = Math.floor(52 + norm * 145);
                vpCtx.fillStyle = "rgba(" + r + "," + g + "," + b + "," + (0.18 + norm * 0.82).toFixed(2) + ")";
                vpCtx.fillRect(lastX, y, colW, 1.5);
              }
            }
            lastX = curX;
            if (frac < 1) {
              specRaf = window.requestAnimationFrame(drawStep);
            }
          };
          specRaf = window.requestAnimationFrame(drawStep);
        }

        activeTimer = window.setTimeout(function () {
          if (activeCtx === ctx) {
            stopVoiceprint();
            if (statusEl) statusEl.textContent = "Endless silence resumed (0.0).";
            if (autoFoldAfter && banner) {
              foldTimer = window.setTimeout(function () {
                banner.classList.remove("is-open");
                banner.setAttribute("aria-hidden", "true");
              }, 2600);
            }
          }
        }, 5000);
      } catch (_) {
        stopVoiceprint();
        if (statusEl) statusEl.textContent = "Unable to synthesize threshold tone safely.";
      }
    }

    if (replayBtn) {
      replayBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        try { window.sessionStorage.setItem("sal_threshold_heard", "1"); } catch (_) {}
        awakenResonance(false);
      });
    }

    // First-click quiet entrance awakening on "/" (once per tab session, zero link hijacking).
    if (banner && document.body && document.body.getAttribute("data-hall") === "threshold") {
      var reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      var alreadyHeard = false;
      try { alreadyHeard = window.sessionStorage.getItem("sal_threshold_heard") === "1"; } catch (_) {}

      if (!reducedMotion && !alreadyHeard) {
        var onFirstClick = function (e) {
          var target = e.target;
          if (target && typeof target.closest === "function") {
            if (target.closest("a[href]") || target.closest("#threshold-banner-close") || target.closest("#threshold-voiceprint-btn")) {
              return;
            }
          }
          document.removeEventListener("click", onFirstClick);
          try { window.sessionStorage.setItem("sal_threshold_heard", "1"); } catch (_) {}
          awakenResonance(true);
        };
        document.addEventListener("click", onFirstClick);
      }
    }
  })();

  // 5. Optional 1.2s Breath-Hold Enhancement on /lanterns/light (zero-JS & keyboard fallback preserved).
  (function initLanternBreathHold() {
    var holdBtn = document.getElementById("lantern-hold-submit");
    var form = document.getElementById("lantern-light-form");
    var ring = document.getElementById("lantern-breath-ring");
    var ember = document.getElementById("lantern-ember-gather");
    var hint = document.getElementById("lantern-hold-status");
    if (!holdBtn || !form || !ring || !ember) return;

    var reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) return;

    var holdRaf = null;
    var holdStart = 0;
    var completed = false;
    var HOLD_MS = 1200;

    function resetHold(early) {
      if (holdRaf !== null) {
        window.cancelAnimationFrame(holdRaf);
        holdRaf = null;
      }
      if (!completed) {
        ring.style.strokeDashoffset = "289";
        ember.style.opacity = "0";
        if (early && hint) {
          hint.textContent = "Released early — hold calmly for a brief breath (1.2s) to kindle, or press Enter inside a field.";
        }
      }
    }

    holdBtn.addEventListener("pointerdown", function (e) {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      if (typeof form.checkValidity === "function" && !form.checkValidity()) {
        if (typeof form.reportValidity === "function") form.reportValidity();
        return;
      }
      e.preventDefault();
      completed = false;
      holdStart = performance.now();
      if (hint) hint.textContent = "Gathering quiet warmth...";

      var tick = function (now) {
        var p = Math.min(1, (now - holdStart) / HOLD_MS);
        ring.style.strokeDashoffset = String(289 * (1 - p));
        ember.style.opacity = String(0.15 + p * 0.85);
        if (p >= 1) {
          completed = true;
          holdRaf = null;
          if (hint) hint.textContent = "Kindling...";
          form.submit();
          return;
        }
        holdRaf = window.requestAnimationFrame(tick);
      };
      holdRaf = window.requestAnimationFrame(tick);
    });

    holdBtn.addEventListener("pointerup", function () { resetHold(true); });
    holdBtn.addEventListener("pointerleave", function () { resetHold(true); });
    holdBtn.addEventListener("pointercancel", function () { resetHold(true); });
    holdBtn.addEventListener("click", function (e) {
      // Allow keyboard activation (detail === 0) or already-completed hold; prevent premature mouse click.
      if (e.detail > 0 && !completed) {
        e.preventDefault();
      }
    });
  })();
})();
`;
