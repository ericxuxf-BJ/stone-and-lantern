import path from "node:path";
import { loadConfig } from "../config/index.js";
import { verifyPublicStrataChainFromDir } from "../strata/archive-store.js";
import { buildStaticFossil } from "./generator.js";

function parseCliArgs(argv: readonly string[]): { strataDir: string; outputDir: string } {
  let strataDir: string | null = null;
  let outputDir: string | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--strata") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("Missing directory value after --strata.");
      }
      strataDir = path.resolve(next);
      i += 1;
      continue;
    }
    if (arg === "--out") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("Missing directory value after --out.");
      }
      outputDir = path.resolve(next);
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}. Usage: fossil:build [--strata <dir>] [--out <dir> | <outputDir>]`);
    }
    if (outputDir !== null) {
      throw new Error(`Unexpected extra argument: ${arg}`);
    }
    outputDir = path.resolve(arg);
  }

  return {
    strataDir: strataDir ?? loadConfig().paths.publicStrataDir,
    outputDir: outputDir ?? path.resolve("./fossil-dist"),
  };
}

function main(): void {
  const { strataDir, outputDir } = parseCliArgs(process.argv.slice(2));

  // Strictly read-only verification over public-strata/ (never touches SQLite or private-corridor/).
  const verification = verifyPublicStrataChainFromDir(strataDir);
  if (!verification.ok) {
    console.error("Static fossil build aborted: public-strata SHA-256 chain failed verification:");
    for (const err of verification.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const result = buildStaticFossil(strataDir, outputDir);
  console.log(
    `Static fossil built at ${result.outputDir} (${result.carvingsRendered} carvings, ${result.gatekeeperEntriesRendered} gatekeeper entries, GMT ${result.generatedAt}).`,
  );
  for (const eh of result.epochHeads) {
    console.log(
      `  Epoch head anchor [${eh.epoch}] (${eh.totalRecords} records, ${eh.activeCarvings} active): ${eh.headRecordSha256}`,
    );
  }
}

main();
