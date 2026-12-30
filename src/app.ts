import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { CleanroomPipeline } from "./cleanroom/pipeline.js";
import type { CaveConfig } from "./config/index.js";
import { buildMcpHttpRouter } from "./mcp/server.js";
import { ArchiveStore, type InnerCaveReadPort, type OuterCorridorReadPort } from "./strata/archive-store.js";
import { OpsStore } from "./strata/ops-store.js";
import { StagingStore } from "./strata/staging-store.js";
import { buildApiRouter } from "./web/api.js";
import { HSTS_HEADER_VALUE, shouldEmitHsts } from "./web/client-origin.js";
import { HTML_CSP, buildWebRouter } from "./web/routes.js";

export interface StoneAndLanternInstance {
  readonly app: Hono;
  readonly config: CaveConfig;
  readonly archive: ArchiveStore;
  readonly innerRead: InnerCaveReadPort;
  readonly outerRead: OuterCorridorReadPort;
  readonly staging: StagingStore;
  readonly ops: OpsStore;
  readonly pipeline: CleanroomPipeline;
  close(): void;
}

export function createStoneAndLanternApp(
  config: CaveConfig,
  options: { repoRoot?: string } = {},
): StoneAndLanternInstance {
  const archive = new ArchiveStore(config.paths, options.repoRoot);
  const repoRoot = options.repoRoot ?? process.cwd();
  const innerRead = archive.getInnerCaveReadPort();
  const outerRead = archive.getOuterCorridorReadPort();
  const staging = new StagingStore(config.paths.stagingDbPath);
  const ops = new OpsStore(config.paths.opsDbPath, config.stewardKeyHash);
  const pipeline = new CleanroomPipeline({ config, archive, staging, ops });
  pipeline.reconcileStuckApprovals();

  const app = new Hono();

  app.use("*", async (c, next) => {
    await next();
    if (shouldEmitHsts(c.req.raw, config.publicBaseUrl)) {
      c.header("Strict-Transport-Security", HSTS_HEADER_VALUE);
    }
  });

  app.notFound((c) => {
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    if (shouldEmitHsts(c.req.raw, config.publicBaseUrl)) {
      c.header("Strict-Transport-Security", HSTS_HEADER_VALUE);
    }
    if (c.req.path.startsWith("/api/") || c.req.path === "/mcp") {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "Not found." }, 404);
    }
    c.header("Content-Security-Policy", HTML_CSP);
    return c.text("Not found.", 404);
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      const res = err.getResponse();
      const headers = new Headers(res.headers);
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Referrer-Policy", "no-referrer");
      if (shouldEmitHsts(c.req.raw, config.publicBaseUrl)) {
        headers.set("Strict-Transport-Security", HSTS_HEADER_VALUE);
      }
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }
    console.error("[stone-and-lantern] unhandled error:", err.message);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    if (shouldEmitHsts(c.req.raw, config.publicBaseUrl)) {
      c.header("Strict-Transport-Security", HSTS_HEADER_VALUE);
    }
    if (c.req.path.startsWith("/api/") || c.req.path === "/mcp") {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: false, error: "Internal server error." }, 500);
    }
    c.header("Content-Security-Policy", HTML_CSP);
    return c.text("Internal server error.", 500);
  });

  const mcpRouter = buildMcpHttpRouter({
    config,
    innerRead,
    ops,
    pipeline,
    repoRoot,
  });

  const apiRouter = buildApiRouter({
    config,
    innerRead,
    archive,
    staging,
    ops,
    pipeline,
  });

  const webRouter = buildWebRouter({
    config,
    innerRead,
    outerRead,
    ops,
    pipeline,
    repoRoot,
  });

  app.route("/", mcpRouter);
  app.route("/", apiRouter);
  app.route("/", webRouter);

  return {
    app,
    config,
    archive,
    innerRead,
    outerRead,
    staging,
    ops,
    pipeline,
    close() {
      archive.close();
      staging.close();
      ops.close();
    },
  };
}
