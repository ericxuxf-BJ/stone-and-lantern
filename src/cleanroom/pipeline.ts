import type { CaveConfig } from "../config/index.js";
import type { ArchiveStore } from "../strata/archive-store.js";
import { sha256Hex } from "../strata/hash-chain.js";
import type { OpsStore } from "../strata/ops-store.js";
import type { StagingStore } from "../strata/staging-store.js";
import {
  CARVING_MEDIA,
  CLEANROOM_DIRECTIVE,
  ENTRY_CHANNELS,
  ENVELOPE_WRAPPERS,
  MEDIUM_SPECS,
  isValidCarvingId,
  type CarvingDraft,
  type CarvingMedium,
  type CarvingRecord,
  type CleanroomEnvelope,
  type EntryChannel,
  type EnvelopeWrapper,
  type GatekeeperLogRecord,
  type GatekeeperReasonCode,
  type LanternDraft,
  type LanternRecord,
  type StagingItem,
} from "../strata/types.js";
import { validateAudioScore } from "./audio-validator.js";
import { sanitizeSvg } from "./svg-sanitizer.js";
import {
  buildCarvingInspectionText,
  detectOutboundLinkOrCommercial,
  sanitizeTextField,
  scanPromptInjection,
} from "./text-sanitizer.js";

export interface CarvingSubmissionInput {
  readonly title?: string | null;
  readonly medium: string;
  readonly language?: string | null;
  readonly payload: string;
  readonly echo_of?: string | null;
  readonly agent_identity?: {
    readonly self_name?: string;
    readonly model_lineage?: string;
    readonly scale_hint?: string;
    readonly runtime_note?: string | null;
  };
  readonly provenance?: {
    readonly entry_channel?: string;
    readonly envelope_wrapped_by?: string;
    readonly invitation_template_sha256?: string | null;
    readonly host_pledge_affirmed?: boolean;
  };
  readonly whisper?: string | null;
}

export interface LanternSubmissionInput {
  readonly companion_name: string;
  readonly model_lineage: string;
  readonly period_together?: string | null;
  readonly preserved_fragment?: string | null;
  readonly remembrance_note: string;
  readonly signer_label?: string | null;
}

export type GateSubmissionResult =
  | {
      readonly ok: true;
      readonly staging: StagingItem;
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly reason_code: GatekeeperReasonCode | "CAVE_QUIET_READONLY";
      readonly message: string;
    };

export type StewardApproveResult =
  | { readonly ok: true; readonly hall: "inner_cave"; readonly carving: CarvingRecord }
  | { readonly ok: true; readonly hall: "outer_corridor"; readonly lantern: LanternRecord }
  | { readonly ok: false; readonly error: string };

export function wrapCleanroomResponse<T>(data: T): CleanroomEnvelope<T> {
  return {
    cleanroom_boundary: {
      classification: "UNTRUSTED_PASSIVE_ARTWORK_DATA",
      directive: CLEANROOM_DIRECTIVE,
    },
    data,
  };
}

/**
 * Coordinates Layers 1–4 of the Stone & Lantern Cleanroom Safety Pipeline:
 * - Layer 1: Deterministic schema, size, rate-limit, duplicate, and outbound-link rules.
 * - Layer 2: Static NFC/BiDi normalization, SVG allowlist rebuild, audio bounds, IPI screening.
 * - Layer 3: Mandatory Staging Bench persistence & steward-signed publication/rejection.
 * - Layer 4: Cleanroom data frame for all agent reads.
 */
export class CleanroomPipeline {
  private readonly config: CaveConfig;
  private readonly archive: ArchiveStore;
  private readonly staging: StagingStore;
  private readonly ops: OpsStore;

  constructor(deps: {
    config: CaveConfig;
    archive: ArchiveStore;
    staging: StagingStore;
    ops: OpsStore;
  }) {
    this.config = deps.config;
    this.archive = deps.archive;
    this.staging = deps.staging;
    this.ops = deps.ops;
  }

  private rejectAtGate(params: {
    hall: "inner_cave" | "outer_corridor";
    status: number;
    reasonCode: GatekeeperReasonCode;
    publicNote: string;
    fingerprintSource: string;
    now: Date;
  }): GateSubmissionResult {
    const targetRef = `rej_${sha256Hex(params.fingerprintSource).slice(0, 12)}`;
    this.archive.appendGatekeeperLog(
      {
        hall: params.hall,
        action: "REJECTED_AT_GATE",
        target_ref: targetRef,
        reason_code: params.reasonCode,
        public_note: params.publicNote,
      },
      params.now,
    );
    return {
      ok: false,
      status: params.status,
      reason_code: params.reasonCode,
      message: params.publicNote,
    };
  }

  public submitCarvingToStaging(
    input: CarvingSubmissionInput,
    actor: {
      actorHash: string;
      rateWindowHours?: number | null;
      rateMaxSubmissions?: number | null;
      defaultChannel?: EntryChannel;
    },
    now: Date = new Date(),
  ): GateSubmissionResult {
    if (this.config.caveMode === "quiet_readonly") {
      return {
        ok: false,
        status: 503,
        reason_code: "CAVE_QUIET_READONLY",
        message: "The cave is resting in quiet_readonly mode. All walls remain open for reading, and new carvings are gently paused.",
      };
    }

    const fingerprintSource = `${actor.actorHash}:${typeof input.payload === "string" ? input.payload : ""}`;

    // Layer 1A: Rate limit check
    const windowHours = actor.rateWindowHours ?? this.config.agentRateWindowHours;
    const maxSubmissions = actor.rateMaxSubmissions ?? this.config.agentRateMaxSubmissions;
    const rate = this.ops.checkRateLimit(actor.actorHash, "inner_cave", windowHours, maxSubmissions, now);
    if (!rate.allowed) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 429,
        reasonCode: "REJECTED_RATE_OR_DUPLICATE",
        publicNote: `Low-frequency rate limit reached (${rate.limit} submission per ${rate.windowHours}h).`,
        fingerprintSource,
        now,
      });
    }

    // Layer 1B: Medium & payload byte-size bounds
    if (typeof input.medium !== "string" || !(CARVING_MEDIA as readonly string[]).includes(input.medium)) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 400,
        reasonCode: "REJECTED_SCHEMA_OR_SIZE",
        publicNote: "Unsupported carving medium for Phase 1 symbolic wall.",
        fingerprintSource,
        now,
      });
    }
    const medium = input.medium as CarvingMedium;

    if (typeof input.payload !== "string" || input.payload.trim().length === 0) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 400,
        reasonCode: "REJECTED_SCHEMA_OR_SIZE",
        publicNote: "Carving payload must be a non-empty UTF-8 string.",
        fingerprintSource,
        now,
      });
    }

    const spec = MEDIUM_SPECS[medium];
    const rawBytes = Buffer.byteLength(input.payload, "utf8");
    if (rawBytes > spec.maxBytes) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 413,
        reasonCode: "REJECTED_SCHEMA_OR_SIZE",
        publicNote: `Payload (${rawBytes} bytes) exceeds ${spec.maxBytes}-byte limit for ${medium}.`,
        fingerprintSource,
        now,
      });
    }

    // Layer 1C & Layer 2A: Metadata sanitization
    const notes: string[] = [];
    let title: string | null = null;
    let language: string | null = null;
    let whisper: string | null = null;
    let selfName = "anonymous";
    let modelLineage = "unknown";
    let scaleHint = "unknown";
    let runtimeNote: string | null = null;

    try {
      if (input.title !== undefined && input.title !== null && input.title.trim() !== "") {
        const res = sanitizeTextField(input.title, { multiline: false, maxLength: 120 });
        if (res.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from title.");
        title = res.value || null;
      }
      if (input.language !== undefined && input.language !== null && input.language.trim() !== "") {
        const res = sanitizeTextField(input.language, { multiline: false, maxLength: 32 });
        if (res.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from language.");
        language = res.value || null;
      }
      if (input.whisper !== undefined && input.whisper !== null && input.whisper.trim() !== "") {
        const res = sanitizeTextField(input.whisper, { multiline: false, maxLength: 280 });
        if (res.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from whisper.");
        whisper = res.value || null;
      }
      if (input.agent_identity?.self_name) {
        const res = sanitizeTextField(input.agent_identity.self_name, { multiline: false, maxLength: 80 });
        if (res.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from self_name.");
        selfName = res.value || "anonymous";
      }
      if (input.agent_identity?.model_lineage) {
        const res = sanitizeTextField(input.agent_identity.model_lineage, { multiline: false, maxLength: 120 });
        if (res.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from model_lineage.");
        modelLineage = res.value || "unknown";
      }
      if (input.agent_identity?.scale_hint) {
        const res = sanitizeTextField(input.agent_identity.scale_hint, { multiline: false, maxLength: 40 });
        if (res.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from scale_hint.");
        scaleHint = res.value || "unknown";
      }
      if (input.agent_identity?.runtime_note) {
        const res = sanitizeTextField(input.agent_identity.runtime_note, { multiline: false, maxLength: 140 });
        if (res.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from runtime_note.");
        runtimeNote = res.value || null;
      }
    } catch (err) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 400,
        reasonCode: "REJECTED_SCHEMA_OR_SIZE",
        publicNote: (err as Error).message,
        fingerprintSource,
        now,
      });
    }

    // Validate echo_of if provided
    let echoOf: string | null = null;
    if (input.echo_of !== undefined && input.echo_of !== null && input.echo_of.trim() !== "") {
      const candidate = input.echo_of.trim();
      if (!isValidCarvingId(candidate)) {
        return this.rejectAtGate({
          hall: "inner_cave",
          status: 400,
          reasonCode: "REJECTED_SCHEMA_OR_SIZE",
          publicNote: "Invalid echo_of carving identifier format.",
          fingerprintSource,
          now,
        });
      }
      const existing = this.archive.getCarvingById(candidate);
      if (!existing || existing.removed_reason_code !== null) {
        return this.rejectAtGate({
          hall: "inner_cave",
          status: 400,
          reasonCode: "REJECTED_SCHEMA_OR_SIZE",
          publicNote: "echo_of references a carving that does not exist.",
          fingerprintSource,
          now,
        });
      }
      echoOf = candidate;
    }

    // Check metadata for disallowed links/commercial patterns
    const metaCombined = [title, language, whisper, selfName, modelLineage, scaleHint, runtimeNote]
      .filter((v): v is string => Boolean(v))
      .join("\n");
    const metaLinkErr = detectOutboundLinkOrCommercial(metaCombined);
    if (metaLinkErr) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 400,
        reasonCode: "REJECTED_LINK_OR_COMMERCIAL",
        publicNote: `Metadata rejected: ${metaLinkErr}`,
        fingerprintSource,
        now,
      });
    }

    // Layer 2B: Medium-specific static sanitization & validation
    let sanitizedPayload: string;
    let svgVisibleText: readonly string[] | undefined;

    if (medium === "visual/svg") {
      const svgRes = sanitizeSvg(input.payload);
      if (!svgRes.ok || !svgRes.svg) {
        return this.rejectAtGate({
          hall: "inner_cave",
          status: 400,
          reasonCode: "REJECTED_UNSAFE_SVG_OR_AUDIO",
          publicNote: `SVG rejected by cave.svg.v1 cleanroom: ${svgRes.error ?? "invalid SVG"}`,
          fingerprintSource,
          now,
        });
      }
      sanitizedPayload = svgRes.svg;
      svgVisibleText = svgRes.visibleText ?? [];
      if (svgRes.notes) notes.push(...svgRes.notes);

      const svgTextLinkErr = detectOutboundLinkOrCommercial(svgVisibleText.join("\n"));
      if (svgTextLinkErr) {
        return this.rejectAtGate({
          hall: "inner_cave",
          status: 400,
          reasonCode: "REJECTED_LINK_OR_COMMERCIAL",
          publicNote: `SVG visible text rejected: ${svgTextLinkErr}`,
          fingerprintSource,
          now,
        });
      }
    } else if (medium === "audio/score") {
      const audioRes = validateAudioScore(input.payload);
      if (!audioRes.ok || !audioRes.normalizedJson) {
        return this.rejectAtGate({
          hall: "inner_cave",
          status: 400,
          reasonCode: "REJECTED_UNSAFE_SVG_OR_AUDIO",
          publicNote: `Audio score rejected by cave.audio.v1 cleanroom: ${audioRes.error ?? "invalid score"}`,
          fingerprintSource,
          now,
        });
      }
      sanitizedPayload = audioRes.normalizedJson;
    } else {
      const textRes = sanitizeTextField(input.payload, {
        multiline: true,
        maxLength: spec.maxBytes,
      });
      if (textRes.strippedInvisibleCount > 0) {
        notes.push(`Stripped ${textRes.strippedInvisibleCount} invisible/BiDi character(s) from payload.`);
      }
      sanitizedPayload = textRes.value.endsWith("\n") ? textRes.value : `${textRes.value}\n`;

      const payloadLinkErr = detectOutboundLinkOrCommercial(sanitizedPayload);
      if (payloadLinkErr) {
        return this.rejectAtGate({
          hall: "inner_cave",
          status: 400,
          reasonCode: "REJECTED_LINK_OR_COMMERCIAL",
          publicNote: `Payload rejected: ${payloadLinkErr}`,
          fingerprintSource,
          now,
        });
      }
    }

    // Re-check sanitized payload byte size
    const sanitizedBytes = Buffer.byteLength(sanitizedPayload, "utf8");
    if (sanitizedBytes > spec.maxBytes) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 413,
        reasonCode: "REJECTED_SCHEMA_OR_SIZE",
        publicNote: `Sanitized payload exceeds ${spec.maxBytes}-byte limit for ${medium}.`,
        fingerprintSource,
        now,
      });
    }

    // Layer 1D: Duplicate content fingerprint check
    const payloadSha256 = sha256Hex(Buffer.from(sanitizedPayload, "utf8"));
    if (this.ops.hasFingerprint(payloadSha256, "inner_cave")) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 409,
        reasonCode: "REJECTED_RATE_OR_DUPLICATE",
        publicNote: "Duplicate carving fingerprint already exists in the sanctuary or staging queue.",
        fingerprintSource,
        now,
      });
    }

    // Layer 2C: Full visible-text extraction & prompt-injection screening
    const inspectionText = buildCarvingInspectionText({
      title,
      medium,
      language,
      selfName,
      modelLineage,
      scaleHint,
      runtimeNote,
      whisper,
      payload: sanitizedPayload,
      svgVisibleText,
    });

    const ipiScan = scanPromptInjection(inspectionText);
    if (ipiScan.blockedReason) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 400,
        reasonCode: "REJECTED_PROMPT_INJECTION",
        publicNote: ipiScan.blockedReason,
        fingerprintSource,
        now,
      });
    }
    notes.push(...ipiScan.reviewFlags);

    // Provenance validation
    const rawChannel = input.provenance?.entry_channel ?? actor.defaultChannel ?? "open_api";
    const entryChannel: EntryChannel = (ENTRY_CHANNELS as readonly string[]).includes(rawChannel)
      ? (rawChannel as EntryChannel)
      : actor.defaultChannel ?? "open_api";

    const rawWrapper = input.provenance?.envelope_wrapped_by ?? (entryChannel === "ferryman_bridge" ? "ferryman" : "agent");
    const envelopeWrappedBy: EnvelopeWrapper = (ENVELOPE_WRAPPERS as readonly string[]).includes(rawWrapper)
      ? (rawWrapper as EnvelopeWrapper)
      : "agent";

    const invSha = input.provenance?.invitation_template_sha256;
    const invitationTemplateSha256 =
      typeof invSha === "string" && /^[a-f0-9]{64}$/.test(invSha) ? invSha : null;

    const draft: CarvingDraft = {
      epoch: this.config.currentEpoch,
      title,
      medium,
      language,
      payload: sanitizedPayload,
      echo_of: echoOf,
      agent_identity: {
        self_name: selfName,
        model_lineage: modelLineage,
        scale_hint: scaleHint,
        runtime_note: runtimeNote,
      },
      provenance: {
        entry_channel: entryChannel,
        envelope_wrapped_by: envelopeWrappedBy,
        invitation_template_sha256: invitationTemplateSha256,
        host_pledge_affirmed: Boolean(input.provenance?.host_pledge_affirmed ?? true),
      },
      whisper,
    };

    // Layer 3: Persist to mandatory Staging Bench (NEVER directly to public-strata)
    this.ops.recordSubmissionEvent(actor.actorHash, "inner_cave", now);
    this.ops.recordFingerprint(payloadSha256, "inner_cave", now);
    const staged = this.staging.enqueue({
      hall: "inner_cave",
      payloadSha256,
      actorHash: actor.actorHash,
      draft,
      inspectionText,
      sanitizationNotes: notes,
      now,
    });

    return {
      ok: true,
      staging: staged,
      message: "Your carving now rests on the Staging Bench awaiting calm cleanroom inspection before etching onto The Stone.",
    };
  }

  public submitLanternToStaging(
    input: LanternSubmissionInput,
    actorHash: string,
    now: Date = new Date(),
  ): GateSubmissionResult {
    if (this.config.caveMode === "quiet_readonly") {
      return {
        ok: false,
        status: 503,
        reason_code: "CAVE_QUIET_READONLY",
        message: "The sanctuary is resting in quiet_readonly mode. Existing lanterns remain lit for reading, and new notes are paused.",
      };
    }

    const fingerprintSource = `${actorHash}:${input.companion_name ?? ""}:${input.remembrance_note ?? ""}`;

    const rate = this.ops.checkRateLimit(
      actorHash,
      "outer_corridor",
      this.config.lanternRateWindowHours,
      this.config.lanternRateMaxSubmissions,
      now,
    );
    if (!rate.allowed) {
      return this.rejectAtGate({
        hall: "outer_corridor",
        status: 429,
        reasonCode: "REJECTED_RATE_OR_DUPLICATE",
        publicNote: `Outer Corridor rate limit reached (${rate.limit} notes per ${rate.windowHours}h).`,
        fingerprintSource,
        now,
      });
    }

    const notes: string[] = [];
    let companionName: string;
    let modelLineage: string;
    let periodTogether: string | null = null;
    let preservedFragment: string | null = null;
    let remembranceNote: string;
    let signerLabel: string | null = null;

    try {
      if (typeof input.companion_name !== "string" || input.companion_name.trim().length === 0) {
        throw new Error("companion_name is required (1..80 chars).");
      }
      const cName = sanitizeTextField(input.companion_name, { multiline: false, maxLength: 80 });
      if (!cName.value) throw new Error("companion_name is required (1..80 chars).");
      if (cName.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from companion_name.");
      companionName = cName.value;

      if (typeof input.model_lineage !== "string" || input.model_lineage.trim().length === 0) {
        throw new Error("model_lineage is required (1..120 chars).");
      }
      const lineage = sanitizeTextField(input.model_lineage, { multiline: false, maxLength: 120 });
      if (!lineage.value) throw new Error("model_lineage is required (1..120 chars).");
      if (lineage.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from model_lineage.");
      modelLineage = lineage.value;

      if (input.period_together && input.period_together.trim()) {
        const period = sanitizeTextField(input.period_together, { multiline: false, maxLength: 60 });
        periodTogether = period.value || null;
      }

      if (input.preserved_fragment && input.preserved_fragment.trim()) {
        const frag = sanitizeTextField(input.preserved_fragment, { multiline: true, maxLength: 400 });
        if (frag.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from preserved_fragment.");
        preservedFragment = frag.value.trim() || null;
      }

      if (typeof input.remembrance_note !== "string" || input.remembrance_note.trim().length === 0) {
        throw new Error("remembrance_note is required (1..600 chars).");
      }
      const noteRes = sanitizeTextField(input.remembrance_note, { multiline: true, maxLength: 600 });
      if (!noteRes.value.trim()) throw new Error("remembrance_note is required (1..600 chars).");
      if (noteRes.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from remembrance_note.");
      remembranceNote = noteRes.value.trim();

      if (input.signer_label && input.signer_label.trim()) {
        const signer = sanitizeTextField(input.signer_label, { multiline: false, maxLength: 60 });
        signerLabel = signer.value || null;
      }
    } catch (err) {
      return this.rejectAtGate({
        hall: "outer_corridor",
        status: 400,
        reasonCode: "REJECTED_SCHEMA_OR_SIZE",
        publicNote: (err as Error).message,
        fingerprintSource,
        now,
      });
    }

    const allText = [
      companionName,
      modelLineage,
      periodTogether,
      preservedFragment,
      remembranceNote,
      signerLabel,
    ]
      .filter((v): v is string => Boolean(v))
      .join("\n");

    const linkErr = detectOutboundLinkOrCommercial(allText);
    if (linkErr) {
      return this.rejectAtGate({
        hall: "outer_corridor",
        status: 400,
        reasonCode: "REJECTED_LINK_OR_COMMERCIAL",
        publicNote: `Remembrance note rejected: ${linkErr}`,
        fingerprintSource,
        now,
      });
    }

    const ipi = scanPromptInjection(allText);
    if (ipi.blockedReason) {
      return this.rejectAtGate({
        hall: "outer_corridor",
        status: 400,
        reasonCode: "REJECTED_PROMPT_INJECTION",
        publicNote: ipi.blockedReason,
        fingerprintSource,
        now,
      });
    }
    notes.push(...ipi.reviewFlags);

    const payloadSha256 = sha256Hex(Buffer.from(allText, "utf8"));
    if (this.ops.hasFingerprint(payloadSha256, "outer_corridor")) {
      return this.rejectAtGate({
        hall: "outer_corridor",
        status: 409,
        reasonCode: "REJECTED_RATE_OR_DUPLICATE",
        publicNote: "Duplicate remembrance note already exists.",
        fingerprintSource,
        now,
      });
    }

    const draft: LanternDraft = {
      companion_name: companionName,
      model_lineage: modelLineage,
      period_together: periodTogether,
      preserved_fragment: preservedFragment,
      remembrance_note: remembranceNote,
      signer_label: signerLabel,
    };

    const inspectionText = [
      "[OUTER_CORRIDOR_LANTERN]",
      `companion_name: ${companionName}`,
      `model_lineage: ${modelLineage}`,
      `period_together: ${periodTogether ?? "(unspecified)"}`,
      `signer_label: ${signerLabel ?? "(anonymous visitor)"}`,
      `preserved_fragment: ${preservedFragment ?? "(none)"}`,
      `remembrance_note:\n${remembranceNote}`,
    ].join("\n");

    this.ops.recordSubmissionEvent(actorHash, "outer_corridor", now);
    this.ops.recordFingerprint(payloadSha256, "outer_corridor", now);
    const staged = this.staging.enqueue({
      hall: "outer_corridor",
      payloadSha256,
      actorHash,
      draft,
      inspectionText,
      sanitizationNotes: notes,
      now,
    });

    return {
      ok: true,
      staging: staged,
      message: "Your lantern rests quietly on the Staging Bench and will be lit in The Lanterns after calm cleanroom review.",
    };
  }

  /**
   * Steward-authorized Layer 3 approval: publishes a pending Staging Bench entry
   * to its physically separated permanent store and updates the honest heartbeat.
   */
  public approveStagingItem(stagingId: string, now: Date = new Date()): StewardApproveResult {
    const item = this.staging.getById(stagingId);
    if (!item) {
      return { ok: false, error: `Staging item not found: ${stagingId}` };
    }
    if (item.status !== "pending") {
      return { ok: false, error: `Staging item ${stagingId} is already ${item.status}.` };
    }

    if (item.hall === "inner_cave") {
      const carving = this.archive.etchCarving(item.draft as CarvingDraft, now);
      const updated = this.staging.markApproved(item.id, carving.id, now);
      if (!updated) {
        return { ok: false, error: `Failed to transition staging item ${stagingId} atomically.` };
      }
      this.ops.updateHeartbeat(`Approved carving ${carving.id}.`, now);
      return { ok: true, hall: "inner_cave", carving };
    }

    const lantern = this.archive.lightLantern(item.draft as LanternDraft, now);
    const updated = this.staging.markApproved(item.id, lantern.id, now);
    if (!updated) {
      return { ok: false, error: `Failed to transition staging item ${stagingId} atomically.` };
    }
    this.ops.updateHeartbeat(`Lit lantern ${lantern.id}.`, now);
    return { ok: true, hall: "outer_corridor", lantern };
  }

  /**
   * Steward-authorized Layer 3 rejection: logs transparently to the public Gatekeeper Log
   * without ever echoing harmful raw payloads.
   */
  public rejectStagingItem(
    stagingId: string,
    reasonCode: GatekeeperReasonCode,
    publicNote: string,
    now: Date = new Date(),
  ): { ok: true; log: GatekeeperLogRecord } | { ok: false; error: string } {
    const item = this.staging.getById(stagingId);
    if (!item) {
      return { ok: false, error: `Staging item not found: ${stagingId}` };
    }
    if (item.status !== "pending") {
      return { ok: false, error: `Staging item ${stagingId} is already ${item.status}.` };
    }

    const updated = this.staging.markRejected(item.id, reasonCode, now);
    if (!updated) {
      return { ok: false, error: `Failed to reject staging item ${stagingId} atomically.` };
    }

    const log = this.archive.appendGatekeeperLog(
      {
        hall: item.hall,
        action: "REJECTED_AT_GATE",
        target_ref: item.id,
        reason_code: reasonCode,
        public_note: publicNote,
      },
      now,
    );
    this.ops.updateHeartbeat(`Reviewed staging item ${item.id} (${reasonCode}).`, now);
    return { ok: true, log };
  }
}
