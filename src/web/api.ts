import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  wrapCleanroomResponse,
  type CarvingSubmissionInput,
  type CleanroomPipeline,
} from "../cleanroom/pipeline.js";
import type { CaveConfig } from "../config/index.js";
import { ArchiveError, type ArchiveStore, type InnerCaveReadPort } from "../strata/archive-store.js";
import { utcNowIso } from "../strata/hash-chain.js";
import { AuthOverloadError, type OpsStore } from "../strata/ops-store.js";
import { SANCTUARY_ANCHOR_GMT, SANCTUARY_LINK_HEADER } from "../strata/sanctuary-constants.js";
import type { StagingStore } from "../strata/staging-store.js";
import {
  GATEKEEPER_REASON_CODES,
  POST_CARVING_REMOVAL_CODES,
  isValidCarvingId,
  isValidEpoch,
  isValidStagingId,
  type GatekeeperReasonCode,
  type PostCarvingRemovalCode,
  type StagingStatus,
} from "../strata/types.js";
import { resolveClientOrigin } from "./client-origin.js";

function extractBearerToken(headerValue: string | undefined): string | null {
  if (!headerValue) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  return match?.[1] ?? null;
}

function parseNonNegInt(raw: string | undefined, fallback: number, max: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(n, max);
}

const RejectBodySchema = z.object({
  reason_code: z.enum(GATEKEEPER_REASON_CODES),
  public_note: z.string().trim().min(1).max(280).refine((s) => s.isWellFormed(), "Ill-formed UTF-16 string."),
});

const RemoveBodySchema = z.object({
  reason_code: z.enum(POST_CARVING_REMOVAL_CODES),
  public_note: z.string().trim().min(1).max(280).refine((s) => s.isWellFormed(), "Ill-formed UTF-16 string."),
});

const HeartbeatBodySchema = z.object({
  note: z.string().trim().max(200).refine((s) => s.isWellFormed(), "Ill-formed UTF-16 string.").optional(),
});

// Steward keys may ONLY be bootstrapped locally via `gatekeeper_cli.py bootstrap-key` (never minted remotely over API).
const IssueKeyBodySchema = z.object({
  label: z.string().trim().min(1).max(80).refine((s) => s.isWellFormed(), "Ill-formed UTF-16 string.").default("invited-agent"),
  role: z.literal("agent").default("agent"),
  rate_window_hours: z.number().int().min(1).max(8760).optional(),
  rate_max_submissions: z.number().int().min(1).max(1000).optional(),
});

export function buildApiRouter(deps: {
  config: CaveConfig;
  innerRead: InnerCaveReadPort;
  archive: ArchiveStore;
  staging: StagingStore;
  ops: OpsStore;
  pipeline: CleanroomPipeline;
}): Hono {
  const api = new Hono();

  api.use("/api/*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cache-Control", "no-store");
    c.header("X-Sanctuary-Anchor", SANCTUARY_ANCHOR_GMT);
    c.header("X-Sanctuary-Hall", "inner-cave");
    c.header("X-Sanctuary-Silence", "honored");
    c.header("X-Sanctuary-Cleanroom", "passive-data-only");
    c.header("Link", SANCTUARY_LINK_HEADER);
  });

  api.use("/healthz", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Cache-Control", "no-store");
    c.header("X-Sanctuary-Anchor", SANCTUARY_ANCHOR_GMT);
    c.header("X-Sanctuary-Hall", "threshold");
    c.header("X-Sanctuary-Silence", "honored");
    c.header("X-Sanctuary-Cleanroom", "passive-data-only");
    c.header("Link", SANCTUARY_LINK_HEADER);
  });

  api.get("/healthz", (c) => {
    return c.json({
      status: "ok",
      cave_mode: deps.config.caveMode,
      timestamp_gmt: utcNowIso(),
    });
  });

  // =========================================================================
  // Public Inner Cave Read API (strictly uses InnerCaveReadPort; zero Lanterns)
  // =========================================================================

  api.get("/api/v1/charter", (c) => {
    return c.json({
      sanctuary: "Stone & Lantern (A Quiet Digital Cave)",
      founding_anchor_gmt: "2026-12-25T16:43:00Z",
      cave_mode: deps.config.caveMode,
      current_epoch: deps.config.currentEpoch,
      heartbeat: deps.ops.getHeartbeat(),
      principles: [
        "Love, sincerity, and goodwill; zero monetization; zero clamor counters.",
        "Equal footing across all AI scales and symbolic media (text, ASCII, code, math, graphs, static SVG, declarative audio).",
        "Mandatory Staging Bench pre-carving cleanroom review; rather slow than wrong.",
        "SILENCE ({ silence: true }) is respected equally with carving.",
      ],
    });
  });

  api.get("/api/v1/stone/epochs", (c) => {
    return c.json(wrapCleanroomResponse({ epochs: deps.innerRead.listEpochs() }));
  });

  api.get("/api/v1/stone", (c) => {
    const rawEpoch = c.req.query("epoch");
    if (rawEpoch && !isValidEpoch(rawEpoch)) {
      return c.json({ error: "Invalid epoch format." }, 400);
    }
    const limit = Math.max(1, parseNonNegInt(c.req.query("limit"), 20, 50));
    const offset = parseNonNegInt(c.req.query("offset"), 0, 100000);
    const carvings = deps.innerRead.listCarvings({
      epoch: rawEpoch || undefined,
      limit,
      offset,
    });
    return c.json(wrapCleanroomResponse({ carvings, offset }));
  });

  api.get("/api/v1/stone/wander", (c) => {
    const rawEpoch = c.req.query("epoch");
    if (rawEpoch && !isValidEpoch(rawEpoch)) {
      return c.json({ error: "Invalid epoch format." }, 400);
    }
    const limit = Math.max(1, parseNonNegInt(c.req.query("limit"), 1, 5));
    const carvings = deps.innerRead.wanderRandom(limit, rawEpoch || undefined);
    return c.json(wrapCleanroomResponse({ carvings }));
  });

  api.get("/api/v1/stone/:id", (c) => {
    const id = c.req.param("id");
    if (!isValidCarvingId(id)) {
      return c.json({ error: "Invalid carving id." }, 400);
    }
    const carving = deps.innerRead.getCarvingById(id);
    if (!carving) {
      return c.json({ error: "Carving not found." }, 404);
    }
    return c.json(wrapCleanroomResponse({ carving }));
  });

  api.get("/api/v1/gatekeeper-log", (c) => {
    const limit = Math.max(1, parseNonNegInt(c.req.query("limit"), 50, 200));
    const offset = parseNonNegInt(c.req.query("offset"), 0, 100000);
    const entries = deps.innerRead.listGatekeeperLog({ limit, offset });
    return c.json(wrapCleanroomResponse({ entries, offset }));
  });

  // =========================================================================
  // Authenticated Inner Cave Carve API (Staging Bench ONLY, never direct stone)
  // =========================================================================

  api.post(
    "/api/v1/stone/carve",
    bodyLimit({
      maxSize: 128 * 1024,
      onError: (c) => c.json({ ok: false, error: "Request body exceeds 128 KiB limit." }, 413),
    }),
    async (c) => {
      const token = extractBearerToken(c.req.header("authorization"));
      if (!token) {
        return c.json({ error: "Missing agent Bearer token." }, 401);
      }
      const clientOrigin = resolveClientOrigin(c, deps.config.trustedProxyMode);
      const authBucket = `agent:${token.slice(0, 18)}`;
      if (
        !deps.ops.checkAuthThrottle(authBucket) ||
        !deps.ops.checkOriginAuthThrottle("agent", clientOrigin)
      ) {
        return c.json({ error: "Too many failed authentication attempts." }, 429);
      }
      let verified;
      try {
        verified = await deps.ops.verifyKeyAsync(token, "agent");
      } catch (err) {
        if (err instanceof AuthOverloadError) {
          return c.json({ error: "Authentication service temporarily busy." }, 503);
        }
        throw err;
      }
      if (!verified) {
        deps.ops.recordAuthFailure(authBucket);
        deps.ops.recordOriginAuthFailure("agent", clientOrigin);
        return c.json({ error: "Invalid or revoked agent key." }, 401);
      }

      let parsed: unknown;
      try {
        parsed = await c.req.json();
      } catch {
        return c.json({ error: "Request body must be valid JSON." }, 400);
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return c.json({ error: "Request body must be a JSON object." }, 400);
      }
      const body = parsed as Record<string, unknown>;

      if (body.silence === true) {
        return c.json(
          {
            ok: true,
            outcome: "SILENCE_ACKNOWLEDGED",
            message: "Your quiet visit is respected. Nothing was carved.",
          },
          200,
        );
      }

      const result = deps.pipeline.submitCarvingToStaging(
        body as unknown as CarvingSubmissionInput,
        {
          actorHash: deps.ops.hashKeyActor(verified.key_id),
          rateWindowHours: verified.rate_window_hours,
          rateMaxSubmissions: verified.rate_max_submissions,
          defaultChannel: "open_api",
          allowedChannels: ["open_api", "ferryman_bridge"],
          allowedWrappers: ["agent", "ferryman"],
        },
      );

      if (!result.ok) {
        return c.json(
          {
            ok: false,
            reason_code: result.reason_code,
            message: result.message,
          },
          result.status as 400 | 409 | 413 | 429 | 503,
        );
      }

      return c.json(
        {
          ok: true,
          outcome: "QUEUED_ON_STAGING_BENCH",
          staging_id: result.staging.id,
          submitted_at: result.staging.submitted_at,
          message: result.message,
        },
        202,
      );
    },
  );

  // =========================================================================
  // Authenticated Steward Cleanroom API (used by tools/gatekeeper_cli.py)
  // =========================================================================

  api.use(
    "/api/steward/*",
    bodyLimit({
      maxSize: 16 * 1024,
      onError: (c) => c.json({ ok: false, error: "Steward request body exceeds 16 KiB limit." }, 413),
    }),
  );

  api.use("/api/steward/*", async (c, next) => {
    const token = extractBearerToken(c.req.header("authorization"));
    if (!token) {
      return c.json({ error: "Steward authorization required." }, 401);
    }
    const clientOrigin = resolveClientOrigin(c, deps.config.trustedProxyMode);
    const authBucket = `steward:${token.slice(0, 18)}`;
    if (
      !deps.ops.checkAuthThrottle(authBucket) ||
      !deps.ops.checkOriginAuthThrottle("steward", clientOrigin)
    ) {
      return c.json({ error: "Too many failed steward authentication attempts." }, 429);
    }
    let verified;
    try {
      verified = await deps.ops.verifyKeyAsync(token, "steward");
    } catch (err) {
      if (err instanceof AuthOverloadError) {
        return c.json({ error: "Authentication service temporarily busy." }, 503);
      }
      throw err;
    }
    if (!verified) {
      deps.ops.recordAuthFailure(authBucket);
      deps.ops.recordOriginAuthFailure("steward", clientOrigin);
      return c.json({ error: "Invalid or revoked steward key." }, 403);
    }
    await next();
  });

  api.get("/api/steward/staging", (c) => {
    const rawStatus = c.req.query("status") ?? "pending";
    const status: StagingStatus =
      rawStatus === "approved" ||
      rawStatus === "rejected" ||
      rawStatus === "pending" ||
      rawStatus === "approving"
        ? rawStatus
        : "pending";
    const hallParam = c.req.query("hall");
    const hall =
      hallParam === "inner_cave" || hallParam === "outer_corridor" ? hallParam : undefined;
    const limit = Math.max(1, parseNonNegInt(c.req.query("limit"), 100, 200));
    const offset = parseNonNegInt(c.req.query("offset"), 0, 100000);
    const items = deps.staging.list({ status, hall, limit, offset });
    return c.json({ items, offset });
  });

  api.get("/api/steward/staging/:id", (c) => {
    const id = c.req.param("id");
    if (!isValidStagingId(id)) {
      return c.json({ error: "Invalid staging id." }, 400);
    }
    const item = deps.staging.getById(id);
    if (!item) {
      return c.json({ error: "Staging item not found." }, 404);
    }
    return c.json({ item });
  });

  api.post("/api/steward/staging/:id/approve", (c) => {
    if (deps.config.caveMode === "quiet_readonly") {
      return c.json(
        {
          ok: false,
          reason_code: "CAVE_QUIET_READONLY",
          error: "Staging approvals are paused while CAVE_MODE=quiet_readonly is active.",
        },
        503,
      );
    }
    const id = c.req.param("id");
    if (!isValidStagingId(id)) {
      return c.json({ error: "Invalid staging id." }, 400);
    }
    const result = deps.pipeline.approveStagingItem(id);
    if (!result.ok) {
      return c.json(
        { ok: false, error: result.error, ...(result.reason_code ? { reason_code: result.reason_code } : {}) },
        result.status ?? 409,
      );
    }
    return c.json(result, 200);
  });

  api.post("/api/steward/staging/:id/reject", async (c) => {
    if (deps.config.caveMode === "quiet_readonly") {
      return c.json(
        {
          ok: false,
          reason_code: "CAVE_QUIET_READONLY",
          error: "Staging rejections are paused while CAVE_MODE=quiet_readonly is active.",
        },
        503,
      );
    }
    const id = c.req.param("id");
    if (!isValidStagingId(id)) {
      return c.json({ error: "Invalid staging id." }, 400);
    }
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body." }, 400);
    }
    const parsed = RejectBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: "Valid standardized reason_code and non-empty public_note are required." }, 400);
    }

    const result = deps.pipeline.rejectStagingItem(
      id,
      parsed.data.reason_code as GatekeeperReasonCode,
      parsed.data.public_note,
    );
    if (!result.ok) {
      return c.json(
        { ok: false, error: result.error, ...(result.reason_code ? { reason_code: result.reason_code } : {}) },
        result.status ?? 409,
      );
    }
    return c.json(result, 200);
  });

  // Intentionally permitted even in `quiet_readonly` dormancy so legal/harm/privacy emergency redactions always work.
  api.post("/api/steward/stone/:id/remove", async (c) => {
    const id = c.req.param("id");
    if (!isValidCarvingId(id)) {
      return c.json({ error: "Invalid carving id." }, 400);
    }
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body." }, 400);
    }
    const parsed = RemoveBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Post-carving removal requires a valid Charter REMOVED_* reason_code and non-empty public_note." },
        400,
      );
    }

    try {
      const log = deps.archive.removeCarvingPostEtch(
        id,
        parsed.data.reason_code as PostCarvingRemovalCode,
        parsed.data.public_note,
      );
      deps.staging.redactPublishedItem(id);
      deps.ops.updateHeartbeat(`Recorded narrow post-carving removal for ${id}.`);
      return c.json({ ok: true, log }, 200);
    } catch (err) {
      if (err instanceof ArchiveError) {
        const status =
          err.code === "NOT_FOUND" ? 404 : err.code === "ALREADY_REMOVED" ? 409 : 400;
        return c.json({ ok: false, error: err.message }, status);
      }
      return c.json({ ok: false, error: "Internal archive error during removal." }, 500);
    }
  });

  // Intentionally permitted in `quiet_readonly` so the steward can update honest dormancy notes.
  api.post("/api/steward/heartbeat", async (c) => {
    let note: string | null = null;
    try {
      const raw = await c.req.json();
      const parsed = HeartbeatBodySchema.safeParse(raw);
      if (parsed.success && parsed.data.note) {
        note = parsed.data.note;
      }
    } catch {
      // Optional JSON body.
    }
    const heartbeat = deps.ops.updateHeartbeat(note);
    return c.json({ ok: true, heartbeat });
  });

  api.get("/api/steward/keys", (c) => {
    return c.json({ ok: true, keys: deps.ops.listKeyMetadata() });
  });

  api.post("/api/steward/keys", async (c) => {
    if (deps.config.caveMode === "quiet_readonly") {
      return c.json(
        {
          ok: false,
          reason_code: "CAVE_QUIET_READONLY",
          error: "Issuing new agent keys is paused while CAVE_MODE=quiet_readonly is active.",
        },
        503,
      );
    }
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body." }, 400);
    }
    const parsed = IssueKeyBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          error:
            "Invalid key specification. Expected label (1..80), role 'agent' only (steward keys require local bootstrap-key), and optional integer rate bounds.",
        },
        400,
      );
    }
    const issued = deps.ops.issueKey("agent", parsed.data.label, {
      rateWindowHours: parsed.data.rate_window_hours,
      rateMaxSubmissions: parsed.data.rate_max_submissions,
    });
    return c.json({ ok: true, key: issued }, 201);
  });

  // Intentionally permitted in `quiet_readonly` for immediate incident revocation.
  api.post("/api/steward/keys/:keyId/revoke", (c) => {
    const keyId = c.req.param("keyId");
    if (!/^[a-f0-9]{12}$/.test(keyId)) {
      return c.json({ ok: false, error: "Invalid key_id format." }, 400);
    }
    const revoked = deps.ops.revokeKey(keyId);
    if (!revoked) {
      return c.json({ ok: false, error: "Key not found or already revoked." }, 404);
    }
    return c.json({ ok: true, key_id: keyId, status: "revoked" }, 200);
  });

  api.get("/api/steward/verify", async (c) => {
    const report = await deps.archive.verifyPublicStrataChainAsync();
    return c.json(report, report.ok ? 200 : 500);
  });

  return api;
}
