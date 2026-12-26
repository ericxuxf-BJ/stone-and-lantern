export const STONE_CSS = `:root {
  color-scheme: dark;
  --bg: #111315;
  --surface: #181b1e;
  --surface-alt: #1f2327;
  --text: #e4e0d8;
  --muted: #9b958a;
  --border: #2c3035;
  --accent: #d3b683;
  --accent-soft: #9e8458;
  --notice-bg: #1c1a15;
  --danger: #d4897c;
  --font-serif: Georgia, "Palatino Linotype", "Book Antiqua", Palatino, "Times New Roman", serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
}

:root[data-theme="light"] {
  color-scheme: light;
  --bg: #f4f1ea;
  --surface: #faf8f3;
  --surface-alt: #ede8dd;
  --text: #22201c;
  --muted: #666056;
  --border: #d9d2c3;
  --accent: #7a5b2c;
  --accent-soft: #967746;
  --notice-bg: #efe9dc;
  --danger: #8f3d32;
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

.shell {
  max-width: 48rem;
  margin: 0 auto;
  padding: 2rem 1.4rem 4.5rem;
}

.site-header {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.75rem 1.5rem;
  padding-bottom: 1.1rem;
  margin-bottom: 2.2rem;
  border-bottom: 1px solid var(--border);
}

.brand {
  font-size: 1.12rem;
  letter-spacing: 0.04em;
  color: var(--text);
  text-decoration: none;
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

.meta-line {
  color: var(--muted);
  font-size: 0.84rem;
  font-family: var(--font-mono);
  margin-bottom: 0.55rem;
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
  display: flex;
  align-items: center;
  gap: 1.15rem;
  padding: 1.1rem 1.25rem;
  margin: 1.35rem 0;
  background: var(--surface);
  border: 1px solid var(--border);
}

.lantern-alcove.is-lit {
  background: var(--notice-bg);
  border-color: var(--accent-soft);
}

.lantern-glyph {
  flex: 0 0 auto;
  display: block;
}

.lantern-stone {
  fill: none;
  stroke: var(--muted);
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.lantern-alcove.is-lit .lantern-stone {
  stroke: var(--accent-soft);
}

.lantern-wick {
  stroke: var(--border);
  stroke-width: 1.5;
  stroke-linecap: round;
}

.lantern-halo {
  fill: var(--accent);
  fill-opacity: 0.22;
  animation: lanternKindle 1.6s ease-out 1 both;
}

.lantern-flame {
  fill: var(--accent);
  animation: lanternKindle 1.6s ease-out 1 both;
}

@keyframes lanternKindle {
  0% {
    opacity: 0.15;
  }
  100% {
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .lantern-halo,
  .lantern-flame {
    animation: none;
  }
}

.lantern-alcove-copy p {
  margin: 0.25rem 0 0;
}

.receipt-card {
  border-color: var(--accent-soft);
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
`;
