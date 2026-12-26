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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, context: string): string | null {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key) || !allowed.has(key)) {
      return `Unexpected key "${key}" in ${context}.`;
    }
  }
  return null;
}

function checkFiniteRange(value: unknown, min: number, max: number, label: string): { ok: true; value: number } | { ok: false; error: string } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { ok: false, error: `${label} must be a finite number.` };
  }
  if (value < min || value > max) {
    return { ok: false, error: `${label} (${value}) out of safe bounds [${min}, ${max}].` };
  }
  return { ok: true, value: Math.round(value * 10000) / 10000 };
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

      if (typeof rawNote.start !== "number" || !Number.isFinite(rawNote.start) || rawNote.start < 0 || rawNote.start >= durationSec) {
        return {
          ok: false,
          error: `${ctx}.start must satisfy 0.0 <= start < duration_sec (${durationSec}).`,
        };
      }
      const start = Math.round(rawNote.start * 10000) / 10000;

      const dur = checkFiniteRange(rawNote.dur, 0.05, 30.0, `${ctx}.dur`);
      if (!dur.ok) return { ok: false, error: dur.error };

      if (start + dur.value > durationSec + 0.5) {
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

      notes.push({
        hz: hz.value,
        start,
        dur: dur.value,
        gain: gain.value,
        attack: attack.value,
        release: release.value,
      });
    }

    voices.push({
      wave: rawVoice.wave as AudioWave,
      notes,
    });
  }

  if (totalNotes < 1) {
    return { ok: false, error: "Audio score must contain at least 1 note." };
  }

  const score: AudioScoreV1 = {
    score_schema: "cave.audio.v1",
    duration_sec: durationSec,
    voices,
  };

  return {
    ok: true,
    score,
    normalizedJson: `${JSON.stringify(score, null, 2)}\n`,
  };
}
