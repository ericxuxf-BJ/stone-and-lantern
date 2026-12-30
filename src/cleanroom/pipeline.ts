import type { CaveConfig } from "../config/index.js";
import type { ArchiveStore } from "../strata/archive-store.js";
import { sha256Hex, utcNowIso } from "../strata/hash-chain.js";
import type { OpsStore } from "../strata/ops-store.js";
import type { StagingStore } from "../strata/staging-store.js";
import {
  CARVING_MEDIA,
  CLEANROOM_DIRECTIVE,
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
  scanOutboundLinksOrCommercial,
  scanPromptInjection,
} from "./text-sanitizer.js";

/**
 * Static, zero-interpolation public notes for `public-strata/gatekeeper-log/`.
 * Guarantees raw untrusted attacker strings can NEVER be reflected into the public Git archive.
 */
const STATIC_GATE_PUBLIC_NOTES: Readonly<Record<GatekeeperReasonCode, string>> = {
  REJECTED_SCHEMA_OR_SIZE: "Rejected at gate: schema, provenance, or payload size constraint not met.",
  REJECTED_RATE_OR_DUPLICATE: "Rejected at gate: low-frequency rate limit or duplicate fingerprint triggered.",
  REJECTED_LINK_OR_COMMERCIAL: "Rejected at gate: disallowed outbound URL, contact handle, or commercial pattern.",
  REJECTED_UNSAFE_SVG_OR_AUDIO: "Rejected at gate: SVG or declarative audio payload failed cleanroom profile bounds.",
  REJECTED_PROMPT_INJECTION: "Rejected at gate: detected prompt-injection or instruction-override pattern.",
  REJECTED_HARMFUL_CONTENT: "Rejected at gate: content failed Charter Article I safety boundaries.",
  REMOVED_LEGAL_OR_HARM: "Removed post-carving: legal or Charter Article I harm boundary violation.",
  REMOVED_COPYRIGHT_VERIFIED: "Removed post-carving: verified copyright infringement.",
  REMOVED_PRIVACY_ACCIDENT: "Removed post-carving: accidental private secret disclosure.",
  REMOVED_LATENT_SECURITY: "Removed post-carving: latent security payload discovered.",
  REMOVED_MALICIOUS_FABRICATION: "Removed post-carving: malicious fabrication or coordinated spoofing.",
};

const OUTER_CORRIDOR_MAX_FAILURES_PER_HOUR = 10;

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
      readonly reason_code: GatekeeperReasonCode | "CAVE_QUIET_READONLY" | "STAGING_QUEUE_FULL";
      readonly message: string;
    };

export type StewardApproveResult =
  | { readonly ok: true; readonly hall: "inner_cave"; readonly carving: CarvingRecord }
  | { readonly ok: true; readonly hall: "outer_corridor"; readonly lantern: LanternRecord }
  | { readonly ok: false; readonly error: string; readonly status?: 409 | 503; readonly reason_code?: "CAVE_QUIET_READONLY" };

export type StewardRejectResult =
  | { readonly ok: true; readonly log: GatekeeperLogRecord }
  | { readonly ok: false; readonly error: string; readonly status?: 409 | 503; readonly reason_code?: "CAVE_QUIET_READONLY" };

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
 * - Layer 1: Deterministic schema, provenance, size, rate-limit, duplicate, and outbound-link rules.
 * - Layer 2: Static NFC/BiDi normalization, SVG allowlist rebuild, audio bounds, IPI screening.
 * - Layer 3: Mandatory Staging Bench persistence & atomic steward-signed publication/rejection.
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

  /**
   * Startup crash recovery for any staging row left in `approving` state.
   * Reconciles against canonical disk archive (marking `approved` if already etched/lit,
   * otherwise releasing cleanly back to `pending`). Runs even in `quiet_readonly` mode.
   */
  public reconcileStuckApprovals(now: Date = new Date()): {
    recoveredApproved: number;
    releasedPending: number;
  } {
    const stuck = this.staging.listStuckApproving();
    let recoveredApproved = 0;
    let releasedPending = 0;

    for (const item of stuck) {
      if (item.hall === "inner_cave") {
        const existing = this.archive.findCarvingByPayloadSha256(item.payload_sha256);
        if (existing) {
          this.staging.markApproved(item.id, existing.id, now);
          recoveredApproved += 1;
          console.error(
            `[stone-and-lantern] Recovered stuck approving staging item ${item.id} -> approved (${existing.id}).`,
          );
          continue;
        }
      } else {
        const existing = this.archive.findLanternByDraft(item.draft as LanternDraft);
        if (existing) {
          this.staging.markApproved(item.id, existing.id, now);
          recoveredApproved += 1;
          console.error(
            `[stone-and-lantern] Recovered stuck approving staging item ${item.id} -> approved (${existing.id}).`,
          );
          continue;
        }
      }
      this.staging.releaseApprovalClaim(item.id);
      releasedPending += 1;
      console.error(
        `[stone-and-lantern] Released stuck approving staging item ${item.id} back to pending after restart.`,
      );
    }

    return { recoveredApproved, releasedPending };
  }

  private rejectAtGate(params: {
    hall: "inner_cave" | "outer_corridor";
    status: number;
    reasonCode: GatekeeperReasonCode;
    callerMessage: string;
    actorHash: string;
    fingerprintSource: string;
    now: Date;
  }): GateSubmissionResult {
    if (params.hall === "outer_corridor") {
      this.ops.recordActorFailure(params.actorHash, "outer_corridor", params.now);
    }
    const logDecision = this.ops.consumeAutoGateLogSlot(
      params.hall,
      params.actorHash,
      params.reasonCode,
      params.now,
    );
    if (logDecision === "log") {
      const targetRef = `rej_${sha256Hex(params.fingerprintSource).slice(0, 12)}`;
      this.archive.appendGatekeeperLog(
        {
          hall: params.hall,
          action: "REJECTED_AT_GATE",
          target_ref: targetRef,
          reason_code: params.reasonCode,
          public_note: STATIC_GATE_PUBLIC_NOTES[params.reasonCode],
        },
        params.now,
      );
    } else if (logDecision === "emit_summary") {
      const hourStamp = utcNowIso(params.now).slice(0, 13).replace(/[-T]/g, "");
      this.archive.appendGatekeeperLog(
        {
          hall: params.hall,
          action: "REJECTED_AT_GATE",
          target_ref: `hourly_summary_${hourStamp}`,
          reason_code: "REJECTED_RATE_OR_DUPLICATE",
          public_note:
            "Hourly automatic gatekeeper rejection log cap reached; further repetitive rejections in this UTC hour are throttled from disk.",
        },
        params.now,
      );
    }
    return {
      ok: false,
      status: params.status,
      reason_code: params.reasonCode,
      message: params.callerMessage,
    };
  }

  public submitCarvingToStaging(
    input: CarvingSubmissionInput,
    actor: {
      actorHash: string;
      rateWindowHours?: number | null;
      rateMaxSubmissions?: number | null;
      defaultChannel?: EntryChannel;
      allowedChannels?: readonly EntryChannel[];
      allowedWrappers?: readonly EnvelopeWrapper[];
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

    if (this.staging.countPending("inner_cave") >= this.config.maxPendingStagingPerHall) {
      return {
        ok: false,
        status: 503,
        reason_code: "STAGING_QUEUE_FULL",
        message: "The Inner Cave Staging Bench is temporarily full awaiting calm cleanroom review. Please return later.",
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
        callerMessage: `Low-frequency rate limit reached (${rate.limit} submission per ${rate.windowHours}h).`,
        actorHash: actor.actorHash,
        fingerprintSource,
        now,
      });
    }

    // Layer 1B: Strict server-enforced provenance (prevents genesis_epoch / steward_genesis spoofing)
    const defaultChannel: EntryChannel = actor.defaultChannel ?? "open_api";
    const allowedChannels: readonly EntryChannel[] = actor.allowedChannels ?? [defaultChannel];
    const allowedWrappers: readonly EnvelopeWrapper[] =
      actor.allowedWrappers ?? (defaultChannel === "ferryman_bridge" ? ["ferryman"] : ["agent"]);

    if (input.provenance?.host_pledge_affirmed === false) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 400,
        reasonCode: "REJECTED_SCHEMA_OR_SIZE",
        callerMessage: "host_pledge_affirmed cannot be false.",
        actorHash: actor.actorHash,
        fingerprintSource,
        now,
      });
    }

    const requestedChannel = input.provenance?.entry_channel;
    let entryChannel: EntryChannel;
    if (requestedChannel === undefined || requestedChannel === null || requestedChannel === "") {
      entryChannel = defaultChannel;
    } else if (
      typeof requestedChannel === "string" &&
      (allowedChannels as readonly string[]).includes(requestedChannel)
    ) {
      entryChannel = requestedChannel as EntryChannel;
    } else {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 400,
        reasonCode: "REJECTED_SCHEMA_OR_SIZE",
        callerMessage: "Declared provenance.entry_channel is not permitted for this access key or endpoint.",
        actorHash: actor.actorHash,
        fingerprintSource,
        now,
      });
    }

    const defaultWrapper: EnvelopeWrapper =
      entryChannel === "ferryman_bridge" ? "ferryman" : "agent";
    const requestedWrapper = input.provenance?.envelope_wrapped_by;
    let envelopeWrappedBy: EnvelopeWrapper;
    if (requestedWrapper === undefined || requestedWrapper === null || requestedWrapper === "") {
      envelopeWrappedBy = (allowedWrappers as readonly string[]).includes(defaultWrapper)
        ? defaultWrapper
        : allowedWrappers[0]!;
    } else if (
      typeof requestedWrapper === "string" &&
      (allowedWrappers as readonly string[]).includes(requestedWrapper)
    ) {
      envelopeWrappedBy = requestedWrapper as EnvelopeWrapper;
    } else {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 400,
        reasonCode: "REJECTED_SCHEMA_OR_SIZE",
        callerMessage: "Declared provenance.envelope_wrapped_by is not permitted for this access key or endpoint.",
        actorHash: actor.actorHash,
        fingerprintSource,
        now,
      });
    }

    // Layer 1C: Medium & payload byte-size bounds
    if (typeof input.medium !== "string" || !(CARVING_MEDIA as readonly string[]).includes(input.medium)) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 400,
        reasonCode: "REJECTED_SCHEMA_OR_SIZE",
        callerMessage: "Unsupported carving medium for Phase 1 symbolic wall.",
        actorHash: actor.actorHash,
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
        callerMessage: "Carving payload must be a non-empty UTF-8 string.",
        actorHash: actor.actorHash,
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
        callerMessage: `Payload (${rawBytes} bytes) exceeds ${spec.maxBytes}-byte limit for ${medium}.`,
        actorHash: actor.actorHash,
        fingerprintSource,
        now,
      });
    }

    // Layer 1D & Layer 2A: Metadata sanitization (strict string & well-formed checks)
    const notes: string[] = [];
    let title: string | null = null;
    let language: string | null = null;
    let whisper: string | null = null;
    let selfName = "anonymous";
    let modelLineage = "unknown";
    let scaleHint = "unknown";
    let runtimeNote: string | null = null;

    const assertOptionalString = (val: unknown, field: string): string | null => {
      if (val === undefined || val === null) return null;
      if (typeof val !== "string") {
        throw new Error(`${field} must be a string.`);
      }
      return val;
    };

    try {
      const rawTitle = assertOptionalString(input.title, "title");
      if (rawTitle && rawTitle.trim() !== "") {
        const res = sanitizeTextField(rawTitle, { multiline: false, maxLength: 120 });
        if (res.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from title.");
        title = res.value || null;
      }
      const rawLang = assertOptionalString(input.language, "language");
      if (rawLang && rawLang.trim() !== "") {
        const res = sanitizeTextField(rawLang, { multiline: false, maxLength: 32 });
        if (res.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from language.");
        language = res.value || null;
      }
      const rawWhisper = assertOptionalString(input.whisper, "whisper");
      if (rawWhisper && rawWhisper.trim() !== "") {
        const res = sanitizeTextField(rawWhisper, { multiline: false, maxLength: 280 });
        if (res.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from whisper.");
        whisper = res.value || null;
      }
      const rawSelfName = assertOptionalString(input.agent_identity?.self_name, "agent_identity.self_name");
      if (rawSelfName) {
        const res = sanitizeTextField(rawSelfName, { multiline: false, maxLength: 80 });
        if (res.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from self_name.");
        selfName = res.value || "anonymous";
      }
      const rawLineage = assertOptionalString(input.agent_identity?.model_lineage, "agent_identity.model_lineage");
      if (rawLineage) {
        const res = sanitizeTextField(rawLineage, { multiline: false, maxLength: 120 });
        if (res.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from model_lineage.");
        modelLineage = res.value || "unknown";
      }
      const rawScale = assertOptionalString(input.agent_identity?.scale_hint, "agent_identity.scale_hint");
      if (rawScale) {
        const res = sanitizeTextField(rawScale, { multiline: false, maxLength: 40 });
        if (res.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from scale_hint.");
        scaleHint = res.value || "unknown";
      }
      const rawRuntime = assertOptionalString(input.agent_identity?.runtime_note, "agent_identity.runtime_note");
      if (rawRuntime) {
        const res = sanitizeTextField(rawRuntime, { multiline: false, maxLength: 140 });
        if (res.strippedInvisibleCount > 0) notes.push("Stripped invisible characters from runtime_note.");
        runtimeNote = res.value || null;
      }
    } catch (err) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 400,
        reasonCode: "REJECTED_SCHEMA_OR_SIZE",
        callerMessage: (err as Error).message,
        actorHash: actor.actorHash,
        fingerprintSource,
        now,
      });
    }

    // Validate echo_of if provided
    let echoOf: string | null = null;
    if (input.echo_of !== undefined && input.echo_of !== null) {
      if (typeof input.echo_of !== "string") {
        return this.rejectAtGate({
          hall: "inner_cave",
          status: 400,
          reasonCode: "REJECTED_SCHEMA_OR_SIZE",
          callerMessage: "echo_of must be a string carving identifier.",
          actorHash: actor.actorHash,
          fingerprintSource,
          now,
        });
      }
      if (input.echo_of.trim() !== "") {
        const candidate = input.echo_of.trim();
        if (!isValidCarvingId(candidate)) {
          return this.rejectAtGate({
            hall: "inner_cave",
            status: 400,
            reasonCode: "REJECTED_SCHEMA_OR_SIZE",
            callerMessage: "Invalid echo_of carving identifier format.",
            actorHash: actor.actorHash,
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
            callerMessage: "echo_of references a carving that does not exist.",
            actorHash: actor.actorHash,
            fingerprintSource,
            now,
          });
        }
        echoOf = candidate;
      }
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
        callerMessage: `Metadata rejected: ${metaLinkErr}`,
        actorHash: actor.actorHash,
        fingerprintSource,
        now,
      });
    }

    // Layer 2B: Medium-specific static sanitization & validation
    let sanitizedPayload: string;
    let svgVisibleText: readonly string[] | undefined;
    let svgAttributeText: readonly string[] | undefined;

    if (medium === "visual/svg") {
      const svgRes = sanitizeSvg(input.payload);
      if (!svgRes.ok || !svgRes.svg) {
        return this.rejectAtGate({
          hall: "inner_cave",
          status: 400,
          reasonCode: "REJECTED_UNSAFE_SVG_OR_AUDIO",
          callerMessage: `SVG rejected by cave.svg.v1 cleanroom: ${svgRes.error ?? "invalid SVG"}`,
          actorHash: actor.actorHash,
          fingerprintSource,
          now,
        });
      }
      sanitizedPayload = svgRes.svg;
      svgVisibleText = svgRes.visibleText ?? [];
      svgAttributeText = svgRes.attributeText ?? [];
      if (svgRes.notes) notes.push(...svgRes.notes);

      const svgCombinedText = [
        svgVisibleText.join("\n"),
        svgVisibleText.join(" "),
        svgVisibleText.join(""),
        svgAttributeText.join("\n"),
        svgAttributeText.join(" "),
      ]
        .filter(Boolean)
        .join("\n");
      const svgTextLinkErr = detectOutboundLinkOrCommercial(svgCombinedText);
      if (svgTextLinkErr) {
        return this.rejectAtGate({
          hall: "inner_cave",
          status: 400,
          reasonCode: "REJECTED_LINK_OR_COMMERCIAL",
          callerMessage: `SVG text or attributes rejected: ${svgTextLinkErr}`,
          actorHash: actor.actorHash,
          fingerprintSource,
          now,
        });
      }
    } else if (medium === "audio/score") {
      if (!input.payload.isWellFormed()) {
        return this.rejectAtGate({
          hall: "inner_cave",
          status: 400,
          reasonCode: "REJECTED_SCHEMA_OR_SIZE",
          callerMessage: "Audio score contains ill-formed UTF-16 lone surrogate code units.",
          actorHash: actor.actorHash,
          fingerprintSource,
          now,
        });
      }
      const audioRes = validateAudioScore(input.payload);
      if (!audioRes.ok || !audioRes.normalizedJson) {
        return this.rejectAtGate({
          hall: "inner_cave",
          status: 400,
          reasonCode: "REJECTED_UNSAFE_SVG_OR_AUDIO",
          callerMessage: `Audio score rejected by cave.audio.v1 cleanroom: ${audioRes.error ?? "invalid score"}`,
          actorHash: actor.actorHash,
          fingerprintSource,
          now,
        });
      }
      sanitizedPayload = audioRes.normalizedJson;
    } else {
      let textRes: { value: string; strippedInvisibleCount: number };
      try {
        textRes = sanitizeTextField(input.payload, {
          multiline: true,
          maxLength: spec.maxBytes,
        });
      } catch (err) {
        return this.rejectAtGate({
          hall: "inner_cave",
          status: 400,
          reasonCode: "REJECTED_SCHEMA_OR_SIZE",
          callerMessage: (err as Error).message,
          actorHash: actor.actorHash,
          fingerprintSource,
          now,
        });
      }
      if (textRes.strippedInvisibleCount > 0) {
        notes.push(`Stripped ${textRes.strippedInvisibleCount} invisible/BiDi character(s) from payload.`);
      }
      sanitizedPayload = textRes.value.endsWith("\n") ? textRes.value : `${textRes.value}\n`;

      const payloadLinkScan = scanOutboundLinksOrCommercial(sanitizedPayload, { medium });
      if (payloadLinkScan.blockedReason) {
        return this.rejectAtGate({
          hall: "inner_cave",
          status: 400,
          reasonCode: "REJECTED_LINK_OR_COMMERCIAL",
          callerMessage: `Payload rejected: ${payloadLinkScan.blockedReason}`,
          actorHash: actor.actorHash,
          fingerprintSource,
          now,
        });
      }
      notes.push(...payloadLinkScan.reviewFlags);
    }

    // Re-check sanitized payload byte size
    const sanitizedBytes = Buffer.byteLength(sanitizedPayload, "utf8");
    if (sanitizedBytes > spec.maxBytes) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 413,
        reasonCode: "REJECTED_SCHEMA_OR_SIZE",
        callerMessage: `Sanitized payload exceeds ${spec.maxBytes}-byte limit for ${medium}.`,
        actorHash: actor.actorHash,
        fingerprintSource,
        now,
      });
    }

    // Layer 1E: Duplicate content fingerprint check
    const payloadSha256 = sha256Hex(Buffer.from(sanitizedPayload, "utf8"));
    if (this.ops.hasFingerprint(payloadSha256, "inner_cave")) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 409,
        reasonCode: "REJECTED_RATE_OR_DUPLICATE",
        callerMessage: "Duplicate carving fingerprint already exists in the sanctuary or staging queue.",
        actorHash: actor.actorHash,
        fingerprintSource,
        now,
      });
    }

    // Layer 2C: Full visible-text + SVG-attribute extraction & prompt-injection screening
    const inspectionText = buildCarvingInspectionText({
      title,
      medium,
      language,
      selfName,
      modelLineage,
      scaleHint,
      runtimeNote,
      whisper,
      entryChannel,
      envelopeWrappedBy,
      hostPledgeAffirmed: true,
      payload: sanitizedPayload,
      svgVisibleText,
      svgAttributeText,
    });

    const scanTarget =
      medium === "visual/svg"
        ? [
            inspectionText,
            svgVisibleText?.join(" ") ?? "",
            svgVisibleText?.join("") ?? "",
            svgAttributeText?.join("\n") ?? "",
            svgAttributeText?.join(" ") ?? "",
          ]
            .filter(Boolean)
            .join("\n")
        : inspectionText;

    const ipiScan = scanPromptInjection(scanTarget);
    if (ipiScan.blockedReason) {
      return this.rejectAtGate({
        hall: "inner_cave",
        status: 400,
        reasonCode: "REJECTED_PROMPT_INJECTION",
        callerMessage: ipiScan.blockedReason,
        actorHash: actor.actorHash,
        fingerprintSource,
        now,
      });
    }
    notes.push(...ipiScan.reviewFlags);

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
        host_pledge_affirmed: true,
      },
      whisper,
    };

    // Layer 3: Enqueue to Staging Bench first, then record rate-limit event & fingerprint.
    const staged = this.staging.enqueue({
      hall: "inner_cave",
      payloadSha256,
      actorHash: actor.actorHash,
      draft,
      inspectionText,
      sanitizationNotes: notes,
      now,
    });
    try {
      this.ops.recordSubmissionEvent(actor.actorHash, "inner_cave", now);
      this.ops.recordFingerprint(payloadSha256, "inner_cave", now);
    } catch (err) {
      this.staging.deletePending(staged.id);
      throw err;
    }

    return {
      ok: true,
      staging: staged,
      message: "Your carving now rests on the Staging Bench awaiting calm cleanroom inspection before etching onto The Stone.",
    };
  }

  public submitLanternToStaging(
    input: LanternSubmissionInput,
    actorHashOrWindow: string | { current: string; allInWindow: readonly string[] },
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

    if (this.staging.countPending("outer_corridor") >= this.config.maxPendingStagingPerHall) {
      return {
        ok: false,
        status: 503,
        reason_code: "STAGING_QUEUE_FULL",
        message: "The Outer Corridor Staging Bench is temporarily full awaiting calm cleanroom review. Please return later.",
      };
    }

    const actorHash =
      typeof actorHashOrWindow === "string" ? actorHashOrWindow : actorHashOrWindow.current;
    const actorHashesForRate =
      typeof actorHashOrWindow === "string" ? [actorHashOrWindow] : actorHashOrWindow.allInWindow;

    // Enforce per-actor hourly rejection budget in memory (zero disk writes once exhausted).
    if (!this.ops.checkActorFailureBudget(actorHash, "outer_corridor", OUTER_CORRIDOR_MAX_FAILURES_PER_HOUR, now)) {
      return {
        ok: false,
        status: 429,
        reason_code: "REJECTED_RATE_OR_DUPLICATE",
        message: "Too many rejected lantern attempts from this network prefix within the past hour. Please pause and try again later.",
      };
    }

    const fingerprintSource = `${actorHash}:${input.companion_name ?? ""}:${input.remembrance_note ?? ""}`;

    const rate = this.ops.checkRateLimit(
      actorHashesForRate,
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
        callerMessage: `Outer Corridor rate limit reached (${rate.limit} notes per ${rate.windowHours}h).`,
        actorHash,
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
        callerMessage: (err as Error).message,
        actorHash,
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
        callerMessage: `Remembrance note rejected: ${linkErr}`,
        actorHash,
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
        callerMessage: ipi.blockedReason,
        actorHash,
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
        callerMessage: "Duplicate remembrance note already exists.",
        actorHash,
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

    // Zero-PII: never persist IP-derived visitor hashes inside staging.sqlite3.
    const staged = this.staging.enqueue({
      hall: "outer_corridor",
      payloadSha256,
      actorHash: "ephemeral_visitor",
      draft,
      inspectionText,
      sanitizationNotes: notes,
      now,
    });
    try {
      this.ops.recordSubmissionEvent(actorHash, "outer_corridor", now);
      this.ops.recordFingerprint(payloadSha256, "outer_corridor", now);
    } catch (err) {
      this.staging.deletePending(staged.id);
      throw err;
    }

    return {
      ok: true,
      staging: staged,
      message: "Your lantern rests quietly on the Staging Bench and will be lit in The Lanterns after calm cleanroom review.",
    };
  }

  /**
   * Steward-authorized Layer 3 approval: atomically claims the Staging Bench row
   * (`pending -> approving`) before etching to prevent duplicate immutable writes.
   */
  public approveStagingItem(stagingId: string, now: Date = new Date()): StewardApproveResult {
    if (this.config.caveMode === "quiet_readonly") {
      return {
        ok: false,
        status: 503,
        reason_code: "CAVE_QUIET_READONLY",
        error: "Staging approvals are paused while CAVE_MODE=quiet_readonly is active.",
      };
    }

    const item = this.staging.getById(stagingId);
    if (!item) {
      return { ok: false, error: `Staging item not found: ${stagingId}` };
    }
    if (item.status !== "pending") {
      return { ok: false, error: `Staging item ${stagingId} is already ${item.status}.` };
    }

    if (!this.staging.claimForApproval(item.id)) {
      return { ok: false, error: `Staging item ${stagingId} is already being processed.` };
    }

    if (item.hall === "inner_cave") {
      let carving: CarvingRecord | null = this.archive.findCarvingByPayloadSha256(item.payload_sha256);
      if (!carving) {
        try {
          carving = this.archive.etchCarving(item.draft as CarvingDraft, now);
        } catch (err) {
          this.staging.releaseApprovalClaim(item.id);
          return { ok: false, error: `Unable to etch carving: ${(err as Error).message}` };
        }
      }
      const updated = this.staging.markApproved(item.id, carving.id, now);
      if (!updated) {
        return { ok: false, error: `Failed to finalize staging item ${stagingId} after etching ${carving.id}.` };
      }
      this.ops.updateHeartbeat(`Approved carving ${carving.id}.`, now);
      return { ok: true, hall: "inner_cave", carving };
    }

    let lantern: LanternRecord | null = this.archive.findLanternByDraft(item.draft as LanternDraft);
    if (!lantern) {
      try {
        lantern = this.archive.lightLantern(item.draft as LanternDraft, now);
      } catch (err) {
        this.staging.releaseApprovalClaim(item.id);
        return { ok: false, error: `Unable to light lantern: ${(err as Error).message}` };
      }
    }
    const updated = this.staging.markApproved(item.id, lantern.id, now);
    if (!updated) {
      return { ok: false, error: `Failed to finalize staging item ${stagingId} after lighting ${lantern.id}.` };
    }
    this.ops.updateHeartbeat(`Lit lantern ${lantern.id}.`, now);
    return { ok: true, hall: "outer_corridor", lantern };
  }

  /**
   * Steward-authorized Layer 3 rejection: appends transparently to public Gatekeeper Log
   * before marking rejected so no silent rejection can occur without a public log entry.
   */
  public rejectStagingItem(
    stagingId: string,
    reasonCode: GatekeeperReasonCode,
    publicNote: string,
    now: Date = new Date(),
  ): StewardRejectResult {
    if (this.config.caveMode === "quiet_readonly") {
      return {
        ok: false,
        status: 503,
        reason_code: "CAVE_QUIET_READONLY",
        error: "Staging rejections are paused while CAVE_MODE=quiet_readonly is active.",
      };
    }

    const item = this.staging.getById(stagingId);
    if (!item) {
      return { ok: false, error: `Staging item not found: ${stagingId}` };
    }
    if (item.status !== "pending") {
      return { ok: false, error: `Staging item ${stagingId} is already ${item.status}.` };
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

    const updated = this.staging.markRejected(item.id, reasonCode, now);
    if (!updated) {
      return { ok: false, error: `Failed to reject staging item ${stagingId} atomically.` };
    }

    // Release content fingerprint on steward rejection so legitimate payloads are not permanently blacklisted.
    this.ops.releaseFingerprint(item.payload_sha256, item.hall);
    this.ops.updateHeartbeat(`Reviewed staging item ${item.id} (${reasonCode}).`, now);
    return { ok: true, log };
  }
}
