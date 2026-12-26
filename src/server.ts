import { serve } from "@hono/node-server";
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
  );

  const shutdown = (): void => {
    server.close(() => {
      instance.close();
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main();
