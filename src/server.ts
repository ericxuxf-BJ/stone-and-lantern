import { serve } from "@hono/node-server";
import type http from "node:http";
import { createStoneAndLanternApp } from "./app.js";
import { loadConfig } from "./config/index.js";

function main(): void {
  const config = loadConfig();
  const instance = createStoneAndLanternApp(config);

  const server = serve(
    {
      fetch: instance.app.fetch,
      hostname: config.host,
      port: config.port,
    },
    (info) => {
      console.log(
        `Stone & Lantern listening quietly on http://${info.address}:${info.port} (mode=${config.caveMode}, epoch=${config.currentEpoch})`,
      );
    },
  ) as http.Server;

  // Conservative timeouts to shield the low-footprint server against slow-loris holds.
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;

  server.on("error", (err) => {
    console.error("Stone & Lantern server error:", err.message);
    instance.close();
    process.exit(1);
  });

  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;

    const forceTimer = setTimeout(() => {
      if (typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
      instance.close();
      process.exit(0);
    }, 5_000);
    forceTimer.unref();

    server.close(() => {
      clearTimeout(forceTimer);
      instance.close();
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main();
