import path from "node:path";
import { loadConfig } from "../config/index.js";
import { ArchiveStore } from "../strata/archive-store.js";
import { buildStaticFossil } from "./generator.js";

function main(): void {
  const config = loadConfig();
  const outArg = process.argv[2] ?? "./fossil-dist";
  const outputDir = path.resolve(outArg);

  const archive = new ArchiveStore(config.paths);
  try {
    const verification = archive.verifyPublicStrataChain();
    if (!verification.ok) {
      console.error("Static fossil build aborted: public-strata SHA-256 chain failed verification:");
      for (const err of verification.errors) {
        console.error(`  - ${err}`);
      }
      process.exit(1);
    }

    const result = buildStaticFossil(config.paths.publicStrataDir, outputDir);
    console.log(
      `Static fossil built at ${result.outputDir} (${result.carvingsRendered} carvings, ${result.gatekeeperEntriesRendered} gatekeeper entries, GMT ${result.generatedAt}).`,
    );
  } finally {
    archive.close();
  }
}

main();
