export const ALLOWED_AUDIO_WAVES = ["sine", "triangle", "sawtooth", "square"] as const;
export type AudioWave = (typeof ALLOWED_AUDIO_WAVES)[number];

export interface AudioNote {
  readonly hz: number;
  readonly start: number;
  readonly dur: number;
  readonly gain: number;
  readonly attack: number;
  readonly release: number;
}

export interface AudioVoice {
  readonly wave: AudioWave;
  readonly notes: readonly AudioNote[];
}

export interface AudioScoreV1 {
  readonly score_schema: "cave.audio.v1";
  readonly duration_sec: number;
  readonly voices: readonly AudioVoice[];
}

export interface AudioValidationResult {
  readonly ok: boolean;
  readonly normalizedJson?: string;
  readonly score?: AudioScoreV1;
  readonly error?: string;
}

const ALLOWED_ROOT_KEYS = new Set(["score_schema", "duration_sec", "voices"]);
const ALLOWED_VOICE_KEYS = new Set(["wave", "notes"]);
const ALLOWED_NOTE_KEYS = new Set(["hz", "start", "dur", "gain", "attack", "release"]);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_CONCURRENT_POLYPHONY = 16;
const MAX_CONCURRENT_SUMMED_GAIN = 1.2;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, context: string): string | null {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key) || !allowed.has(key)) {
      return `Unexpected key in ${context}.`;
    }
  }
  return null;
}

function round4(n: number): number {
  const r = Math.round(n * 10000) / 10000;
  return Object.is(r, -0) ? 0 : r;
}

function checkFiniteRange(
  value: unknown,
  min: number,
  max: number,
  label: string,
): { ok: true; value: number } | { ok: false; error: string } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { ok: false, error: `${label} must be a finite number.` };
  }
  const rounded = round4(value);
  if (rounded < min || rounded > max) {
    return { ok: false, error: `${label} (${rounded}) out of safe bounds [${min}, ${max}].` };
  }
  return { ok: true, value: rounded };
}

/**
 * Compact readable serializer (~80 bytes/note) so even full 256-note scores remain
 * comfortably below the 32 KB SCHEMA.md Section 2.1 limit.
 */
function formatCompactScoreJson(score: AudioScoreV1): string {
  const voiceLines = score.voices.map((voice) => {
    const noteLines = voice.notes.map((n) => `        ${JSON.stringify(n)}`).join(",\n");
    return `    {\n      "wave": ${JSON.stringify(voice.wave)},\n      "notes": [\n${noteLines}\n      ]\n    }`;
  });
  return `{\n  "score_schema": "cave.audio.v1",\n  "duration_sec": ${score.duration_sec},\n  "voices": [\n${voiceLines.join(",\n")}\n  ]\n}\n`;
}

function checkPolyphonyLimits(allNotes: readonly AudioNote[]): string | null {
  interface SweepEvent {
    time: number;
    deltaNotes: number;
    deltaGain: number;
  }
  const events: SweepEvent[] = [];
  for (const note of allNotes) {
    events.push({ time: note.start, deltaNotes: 1, deltaGain: note.gain });
    events.push({ time: round4(note.start + note.dur), deltaNotes: -1, deltaGain: -note.gain });
  }
  // End events (-1) sorted before start events (+1) at identical timestamps.
  events.sort((a, b) => (a.time !== b.time ? a.time - b.time : a.deltaNotes - b.deltaNotes));

  let activeNotes = 0;
  let activeGain = 0;
  for (const ev of events) {
    activeNotes += ev.deltaNotes;
    activeGain = Math.max(0, round4(activeGain + ev.deltaGain));
    if (activeNotes > MAX_CONCURRENT_POLYPHONY) {
      return `Concurrent polyphony (${activeNotes}) exceeds ear-safe limit of ${MAX_CONCURRENT_POLYPHONY} simultaneous notes.`;
    }
    if (activeGain > MAX_CONCURRENT_SUMMED_GAIN) {
      return `Summed concurrent gain (${activeGain}) exceeds ear-safe limit of ${MAX_CONCURRENT_SUMMED_GAIN}.`;
    }
  }
  return null;
}

/**
 * Enforces every hardware-safe acoustic bound from SCHEMA.md Section 3 (`cave.audio.v1`).
 */
export function validateAudioScore(rawPayload: string): AudioValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawPayload);
  } catch {
    return { ok: false, error: "Audio score payload is not valid JSON." };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: "Audio score root must be a JSON object." };
  }
  const rootKeyErr = checkAllowedKeys(parsed, ALLOWED_ROOT_KEYS, "cave.audio.v1 root");
  if (rootKeyErr) return { ok: false, error: rootKeyErr };

  if (parsed.score_schema !== "cave.audio.v1") {
    return { ok: false, error: 'score_schema must equal "cave.audio.v1".' };
  }

  const durationCheck = checkFiniteRange(parsed.duration_sec, 0.5, 60.0, "duration_sec");
  if (!durationCheck.ok) return { ok: false, error: durationCheck.error };
  const durationSec = durationCheck.value;

  if (!Array.isArray(parsed.voices) || parsed.voices.length < 1 || parsed.voices.length > 4) {
    return { ok: false, error: "voices must be an array of 1..4 voice objects." };
  }

  let totalNotes = 0;
  const voices: AudioVoice[] = [];
  const flatNotes: AudioNote[] = [];

  for (let vIdx = 0; vIdx < parsed.voices.length; vIdx += 1) {
    const rawVoice = parsed.voices[vIdx];
    if (!isPlainObject(rawVoice)) {
      return { ok: false, error: `voices[${vIdx}] must be an object.` };
    }
    const voiceKeyErr = checkAllowedKeys(rawVoice, ALLOWED_VOICE_KEYS, `voices[${vIdx}]`);
    if (voiceKeyErr) return { ok: false, error: voiceKeyErr };

    if (typeof rawVoice.wave !== "string" || !(ALLOWED_AUDIO_WAVES as readonly string[]).includes(rawVoice.wave)) {
      return {
        ok: false,
        error: `voices[${vIdx}].wave must be one of sine, triangle, sawtooth, square.`,
      };
    }

    if (!Array.isArray(rawVoice.notes) || rawVoice.notes.length < 1) {
      return { ok: false, error: `voices[${vIdx}].notes must contain at least 1 note.` };
    }

    const notes: AudioNote[] = [];
    for (let nIdx = 0; nIdx < rawVoice.notes.length; nIdx += 1) {
      totalNotes += 1;
      if (totalNotes > 256) {
        return { ok: false, error: "Total notes across all voices must not exceed 256." };
      }

      const rawNote = rawVoice.notes[nIdx];
      const ctx = `voices[${vIdx}].notes[${nIdx}]`;
      if (!isPlainObject(rawNote)) {
        return { ok: false, error: `${ctx} must be an object.` };
      }
      const noteKeyErr = checkAllowedKeys(rawNote, ALLOWED_NOTE_KEYS, ctx);
      if (noteKeyErr) return { ok: false, error: noteKeyErr };

      const hz = checkFiniteRange(rawNote.hz, 40.0, 4000.0, `${ctx}.hz`);
      if (!hz.ok) return { ok: false, error: hz.error };

      if (typeof rawNote.start !== "number" || !Number.isFinite(rawNote.start)) {
        return { ok: false, error: `${ctx}.start must be a finite number.` };
      }
      const start = round4(rawNote.start);
      if (start < 0 || start >= durationSec) {
        return {
          ok: false,
          error: `${ctx}.start must satisfy 0.0 <= start < duration_sec (${durationSec}).`,
        };
      }

      const dur = checkFiniteRange(rawNote.dur, 0.05, 30.0, `${ctx}.dur`);
      if (!dur.ok) return { ok: false, error: dur.error };

      if (round4(start + dur.value) > round4(durationSec + 0.5)) {
        return {
          ok: false,
          error: `${ctx} exceeds score duration (start + dur <= duration_sec + 0.5).`,
        };
      }

      const gain = checkFiniteRange(rawNote.gain, 0.01, 0.3, `${ctx}.gain`);
      if (!gain.ok) return { ok: false, error: gain.error };

      const attack =
        rawNote.attack === undefined
          ? { ok: true as const, value: 0.05 }
          : checkFiniteRange(rawNote.attack, 0.01, 5.0, `${ctx}.attack`);
      if (!attack.ok) return { ok: false, error: attack.error };

      const release =
        rawNote.release === undefined
          ? { ok: true as const, value: 0.15 }
          : checkFiniteRange(rawNote.release, 0.01, 8.0, `${ctx}.release`);
      if (!release.ok) return { ok: false, error: release.error };

      const note: AudioNote = {
        hz: hz.value,
        start,
        dur: dur.value,
        gain: gain.value,
        attack: attack.value,
        release: release.value,
      };
      notes.push(note);
      flatNotes.push(note);
    }

    voices.push({
      wave: rawVoice.wave as AudioWave,
      notes,
    });
  }

  if (totalNotes < 1) {
    return { ok: false, error: "Audio score must contain at least 1 note." };
  }

  const polyphonyErr = checkPolyphonyLimits(flatNotes);
  if (polyphonyErr) {
    return { ok: false, error: polyphonyErr };
  }

  const score: AudioScoreV1 = {
    score_schema: "cave.audio.v1",
    duration_sec: durationSec,
    voices,
  };

  return {
    ok: true,
    score,
    normalizedJson: formatCompactScoreJson(score),
  };
}
