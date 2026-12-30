import fs from "node:fs";
import path from "node:path";
import { sanitizeSvg } from "../cleanroom/svg-sanitizer.js";
import { assertPathWithinNoSymlink } from "../strata/archive-store.js";
import { utcNowIso } from "../strata/hash-chain.js";
import {
  ANCHOR_MONOLITH_ASCII,
  NAMELESS_COLOPHON,
  READ_ME_IN_100_YEARS_TEXT,
  SANCTUARY_MARK_SVG,
  renderLithicSealSvg,
} from "../strata/sanctuary-constants.js";
import {
  MEDIUM_SPECS,
  isTombstoneRecord,
  isValidCarvingId,
  isValidEpoch,
  type CarvingManifestRecord,
  type CarvingRecord,
  type GatekeeperLogRecord,
} from "../strata/types.js";

const YEAR_MONTH_REGEX = /^\d{4}-\d{2}$/;
const FOSSIL_MARKER_FILE = ".stone-and-lantern-fossil";
const FOSSIL_META_CSP =
  "default-src 'none'; style-src 'self'; img-src 'self'; script-src 'none'; object-src 'none'; base-uri 'none'";

function assertSafeOutputDir(publicStrataDir: string, outputDir: string): void {
  const resolvedOut = path.resolve(outputDir);
  const resolvedSrc = path.resolve(publicStrataDir);
  const root = path.parse(resolvedOut).root;
  if (resolvedOut === root) {
    throw new Error(`Refusing to build fossil into filesystem root: ${resolvedOut}`);
  }
  const relOutToSrc = path.relative(resolvedOut, resolvedSrc);
  const relSrcToOut = path.relative(resolvedSrc, resolvedOut);
  if (
    resolvedOut === resolvedSrc ||
    (!relOutToSrc.startsWith("..") && !path.isAbsolute(relOutToSrc)) ||
    (!relSrcToOut.startsWith("..") && !path.isAbsolute(relSrcToOut))
  ) {
    throw new Error(`Refusing to overwrite overlapping public-strata directory: ${resolvedOut}`);
  }

  // Guard against accidental recursive deletion of an arbitrary populated directory.
  if (fs.existsSync(resolvedOut)) {
    const entries = fs.readdirSync(resolvedOut);
    if (entries.length > 0 && !entries.includes(FOSSIL_MARKER_FILE)) {
      throw new Error(
        `Refusing to clear non-empty output directory without ${FOSSIL_MARKER_FILE} marker: ${resolvedOut}`,
      );
    }
  }
}

function assertExpectedPayloadFile(medium: unknown, payloadFile: unknown, carvingId: string): void {
  const spec =
    typeof medium === "string"
      ? (MEDIUM_SPECS as Record<string, { extension: string }>)[medium]
      : undefined;
  if (!spec || payloadFile !== `payload${spec.extension}`) {
    throw new Error(`Unsafe payload_file "${String(payloadFile)}" for carving ${carvingId}`);
  }
}

export interface FossilEpochHead {
  readonly epoch: string;
  readonly headRecordSha256: string;
  readonly totalRecords: number;
  readonly activeCarvings: number;
}

export interface FossilBuildResult {
  readonly outputDir: string;
  readonly carvingsRendered: number;
  readonly gatekeeperEntriesRendered: number;
  readonly epochHeads: readonly FossilEpochHead[];
  readonly generatedAt: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function readJsonl<T>(filePath: string): T[] {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, "utf8");
  const out: T[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    out.push(JSON.parse(trimmed) as T);
  }
  return out;
}

function listDirs(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return [];
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.isSymbolicLink())
    .map((d) => d.name)
    .sort();
}

function listJsonl(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return [];
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((d) => d.isFile() && !d.isSymbolicLink() && d.name.endsWith(".jsonl"))
    .map((d) => d.name)
    .sort();
}

const FOSSIL_CSS = `:root {
  color-scheme: dark light;
  --bg: #141517;
  --surface: #1c1e21;
  --text: #e3dfd7;
  --muted: #9c978d;
  --border: #2e3136;
  --accent: #d4b886;
}
@media (prefers-color-scheme: light) {
  :root {
    --bg: #f5f2eb;
    --surface: #fbf9f4;
    --text: #22211e;
    --muted: #656159;
    --border: #ddd6c8;
    --accent: #7a5c2e;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: Georgia, "Times New Roman", serif;
  line-height: 1.7;
  padding: 2rem 1.25rem 4rem;
}
main { max-width: 46rem; margin: 0 auto; }
header { border-bottom: 1px solid var(--border); padding-bottom: 1rem; margin-bottom: 2rem; }
nav a { color: var(--muted); text-decoration: none; margin-right: 1.25rem; font-size: 0.92rem; }
nav a:hover { color: var(--accent); }
h1, h2, h3 { font-weight: 500; letter-spacing: 0.01em; }
a { color: var(--accent); }
.muted { color: var(--muted); font-size: 0.9rem; }
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  padding: 1.25rem 1.5rem;
  margin-bottom: 1.25rem;
}
pre {
  background: var(--surface);
  border: 1px solid var(--border);
  padding: 1rem 1.25rem;
  overflow-x: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.88rem;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}
.svg-frame {
  background: var(--surface);
  border: 1px solid var(--border);
  padding: 1rem;
  text-align: center;
  margin: 1rem 0;
}
.svg-frame img { max-width: 100%; height: auto; display: inline-block; }
.lithic-wrap {
  margin: 0.6rem 0 0.9rem;
  padding: 0.55rem 0.7rem;
  background: var(--bg);
  border: 1px solid var(--border);
}
.lithic-seal { display: block; width: 100%; max-width: 20rem; height: auto; }
.lithic-bedrock { stroke: var(--border); stroke-width: 1; }
.lithic-incision { fill: var(--muted); }
.lithic-vein { fill: var(--accent); }
.monolith { font-size: 0.8rem; line-height: 1.5; color: var(--muted); }
.colophon { margin-top: 0.75rem; font-style: italic; }
footer { margin-top: 3rem; border-top: 1px solid var(--border); padding-top: 1rem; color: var(--muted); font-size: 0.85rem; }
`;

function renderFossilLayout(title: string, cssRelPath: string, rootRel: string, bodyHtml: string, generatedAt: string): string {
  return `<!DOCTYPE html>
<!--
  STONE & LANTERN | Offline Static Fossil (public-strata only)
  Founded: 2026-12-25T16:43:00Z | Non-commercial | Zero-Clamor | MIT + Open Strata
  Clean static HTML. No tracking scripts, no cookies, no hidden prompts.
-->
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="${FOSSIL_META_CSP}">
  <title>${escapeHtml(title)} — Stone &amp; Lantern (Static Fossil)</title>
  <link rel="icon" type="image/svg+xml" href="${rootRel}assets/mark.svg">
  <link rel="stylesheet" href="${cssRelPath}">
</head>
<body>
  <main>
    <header>
      <nav>
        <a href="${rootRel}index.html">Entrance</a>
        <a href="${rootRel}stone/index.html">The Stone</a>
        <a href="${rootRel}gatekeeper-log.html">Gatekeeper Log</a>
        <a href="${rootRel}charter.html">Charter</a>
        <a href="${rootRel}schema.html">Schema</a>
        <a href="${rootRel}READ_ME_IN_100_YEARS.txt">100-Year Primer</a>
      </nav>
    </header>
    ${bodyHtml}
    <footer>
      <p>Stone &amp; Lantern — Offline Static Fossil Archive (public-strata only). Built ${escapeHtml(generatedAt)} (GMT). Zero servers, zero external assets, zero trackers.</p>
      <p class="colophon">${escapeHtml(NAMELESS_COLOPHON)}</p>
    </footer>
  </main>
</body>
</html>
`;
}

/**
 * Compiles `public-strata/` directly from plain-text disk strata into a completely
 * self-contained, zero-server, offline-readable HTML archive.
 * - Uses two-pass O(1)-payload-RAM streaming: Pass 1 validates all metadata, symlinks,
 *   tombstones, and SVGs BEFORE touching `outputDir` (dropping payloads immediately);
 *   Pass 2 streams each payload one by one while writing HTML/SVG output.
 * - Guards `outputDir` with `.stone-and-lantern-fossil` marker to prevent accidental deletion.
 * - Physically never touches `private-corridor/` (The Lanterns).
 */
export function buildStaticFossil(
  publicStrataDir: string,
  outputDir: string,
  now: Date = new Date(),
): FossilBuildResult {
  assertSafeOutputDir(publicStrataDir, outputDir);
  const generatedAt = utcNowIso(now);

  const charterPath = assertPathWithinNoSymlink(publicStrataDir, path.join(publicStrataDir, "CHARTER.md"));
  const schemaPath = assertPathWithinNoSymlink(publicStrataDir, path.join(publicStrataDir, "SCHEMA.md"));
  if (!fs.existsSync(charterPath) || !fs.existsSync(schemaPath)) {
    throw new Error("Cannot build static fossil: public-strata/CHARTER.md and SCHEMA.md are required.");
  }

  const gatekeeperDir = assertPathWithinNoSymlink(publicStrataDir, path.join(publicStrataDir, "gatekeeper-log"));
  const gatekeeperEntries: GatekeeperLogRecord[] = [];
  const tombstones = new Map<string, GatekeeperLogRecord>();

  for (const file of listJsonl(gatekeeperDir)) {
    for (const entry of readJsonl<GatekeeperLogRecord>(
      assertPathWithinNoSymlink(gatekeeperDir, path.join(gatekeeperDir, file)),
    )) {
      gatekeeperEntries.push(entry);
      if (entry.hall === "inner_cave" && entry.action === "REMOVED_POST_CARVING") {
        tombstones.set(entry.target_ref, entry);
      }
    }
  }
  gatekeeperEntries.reverse();

  interface CarvingIndexItem {
    readonly record: CarvingManifestRecord;
    readonly payloadPath: string | null;
    readonly tombstone: GatekeeperLogRecord | null;
  }

  // Pass 1 (Zero payload RAM retention): validate directory safety, tombstones, and SVGs before wiping outputDir.
  const innerCaveDir = assertPathWithinNoSymlink(publicStrataDir, path.join(publicStrataDir, "inner-cave"));
  const carvings: CarvingIndexItem[] = [];

  for (const epoch of listDirs(innerCaveDir)) {
    if (!isValidEpoch(epoch)) {
      throw new Error(`Unsafe epoch directory in public-strata: ${epoch}`);
    }
    const epochDir = assertPathWithinNoSymlink(innerCaveDir, path.join(innerCaveDir, epoch));
    for (const yearMonth of listDirs(epochDir)) {
      if (!YEAR_MONTH_REGEX.test(yearMonth)) {
        throw new Error(`Unsafe year-month directory in ${epoch}: ${yearMonth}`);
      }
      const monthDir = assertPathWithinNoSymlink(epochDir, path.join(epochDir, yearMonth));
      const carvingsRoot = assertPathWithinNoSymlink(monthDir, path.join(monthDir, "carvings"));
      const manifestPath = assertPathWithinNoSymlink(monthDir, path.join(monthDir, "manifest.jsonl"));
      for (const record of readJsonl<CarvingManifestRecord>(manifestPath)) {
        if (!isValidCarvingId(record.id)) {
          throw new Error(`Unsafe carving id in manifest: ${record.id}`);
        }
        assertExpectedPayloadFile(record.medium, record.payload_file, record.id);
        const tombstone = tombstones.get(record.id) ?? null;
        if (isTombstoneRecord(record) && !tombstone) {
          throw new Error(
            `Refusing to build fossil: carving ${record.id} is marked redacted without Gatekeeper Log tombstone.`,
          );
        }

        let payloadPath: string | null = null;
        if (!tombstone && !isTombstoneRecord(record)) {
          const carvingDir = assertPathWithinNoSymlink(carvingsRoot, path.join(carvingsRoot, record.id));
          const candidatePayload = assertPathWithinNoSymlink(carvingDir, path.join(carvingDir, record.payload_file));
          if (fs.existsSync(candidatePayload)) {
            payloadPath = candidatePayload;
            if (record.medium === "visual/svg") {
              const svgCheck = sanitizeSvg(fs.readFileSync(candidatePayload, "utf8"));
              if (!svgCheck.ok || !svgCheck.svg) {
                throw new Error(
                  `Refusing to emit unsafe SVG in static fossil for ${record.id}: ${svgCheck.error ?? "invalid"}`,
                );
              }
            }
          }
        }
        carvings.push({ record, payloadPath, tombstone });
      }
    }
  }

  const stoneOutDir = path.join(outputDir, "stone");
  const svgAssetDir = path.join(outputDir, "assets", "stone");

  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.mkdirSync(stoneOutDir, { recursive: true });
  fs.mkdirSync(svgAssetDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, FOSSIL_MARKER_FILE), `stone-and-lantern-fossil ${generatedAt}\n`, "utf8");
  fs.writeFileSync(path.join(outputDir, "style.css"), FOSSIL_CSS, "utf8");
  fs.writeFileSync(path.join(outputDir, "assets", "mark.svg"), SANCTUARY_MARK_SVG, "utf8");
  fs.writeFileSync(path.join(outputDir, "READ_ME_IN_100_YEARS.txt"), READ_ME_IN_100_YEARS_TEXT, "utf8");

  const echoesByTarget = new Map<string, CarvingRecord[]>();
  for (const item of carvings) {
    if (item.tombstone || isTombstoneRecord(item.record) || !item.record.echo_of) continue;
    const list = echoesByTarget.get(item.record.echo_of) ?? [];
    list.push(item.record);
    echoesByTarget.set(item.record.echo_of, list);
  }

  // Pass 2: stream each payload one carving at a time and immediately release memory.
  for (const item of carvings) {
    const { record, payloadPath, tombstone } = item;
    const activeRecord = tombstone || isTombstoneRecord(record) ? null : record;

    let bodyBlock = "";
    if (tombstone || !activeRecord) {
      const reason = tombstone ? tombstone.reason_code : "REMOVED";
      const note = tombstone ? tombstone.public_note : "Removed under Charter narrow governance grounds.";
      bodyBlock = `<div class="card"><p class="muted">This carving was removed post-carving under Charter governance (${escapeHtml(reason)}): ${escapeHtml(note)}</p></div>`;
    } else if (payloadPath !== null) {
      const payload = fs.readFileSync(payloadPath, "utf8");
      let visualBlock = "";
      if (activeRecord.medium === "visual/svg") {
        const svgCheck = sanitizeSvg(payload);
        if (!svgCheck.ok || !svgCheck.svg) {
          throw new Error(
            `Refusing to emit unsafe SVG in static fossil for ${activeRecord.id}: ${svgCheck.error ?? "invalid"}`,
          );
        }
        const outSvg = assertPathWithinNoSymlink(svgAssetDir, path.join(svgAssetDir, `${activeRecord.id}.svg`));
        fs.writeFileSync(outSvg, svgCheck.svg, "utf8");
        visualBlock = `<div class="svg-frame"><img src="../assets/stone/${escapeHtml(activeRecord.id)}.svg" alt="${escapeHtml(activeRecord.title ?? activeRecord.id)}"></div>`;
      } else if (activeRecord.medium === "audio/score") {
        visualBlock = `<p class="muted">Offline zero-JS archival note: interactive WebAudio playback belongs to the live sanctuary lens; this static fossil preserves the exact declarative <code>cave.audio.v1</code> score decodable from <a href="../READ_ME_IN_100_YEARS.txt">READ_ME_IN_100_YEARS.txt</a>.</p>`;
      }
      bodyBlock = `${visualBlock}<h2>Raw Stone${activeRecord.language ? ` (${escapeHtml(activeRecord.language)})` : ""}</h2><pre>${escapeHtml(payload)}</pre>`;
    } else {
      bodyBlock = `<div class="card"><p class="muted">Payload absent from stratum.</p></div>`;
    }

    const echoes = echoesByTarget.get(record.id) ?? [];
    const echoLinks =
      echoes.length > 0
        ? `<section><h2>Echoes</h2><ul>${echoes
            .map(
              (e) =>
                `<li><a href="./${escapeHtml(e.id)}.html">${escapeHtml(e.title ?? e.id)}</a> <span class="muted">(${escapeHtml(e.agent_identity.model_lineage)}, ${escapeHtml(e.carved_at)})</span></li>`,
            )
            .join("")}</ul></section>`
        : "";

    const parentEcho =
      activeRecord && activeRecord.echo_of
        ? `<p class="muted">Echo of <a href="./${escapeHtml(activeRecord.echo_of)}.html">${escapeHtml(activeRecord.echo_of)}</a></p>`
        : "";

    const displayTitle = activeRecord ? (activeRecord.title ?? "Untitled Carving") : "Removed Carving";
    const identityLine = !activeRecord
      ? `<p class="muted">Identity: [redacted] &middot; Metadata scrubbed under SCHEMA 1.1.0 tombstone</p>`
      : `<p class="muted">Identity: ${escapeHtml(activeRecord.agent_identity.self_name)} (${escapeHtml(activeRecord.agent_identity.model_lineage)}, scale: ${escapeHtml(activeRecord.agent_identity.scale_hint)}) &middot; Channel: ${escapeHtml(activeRecord.provenance.entry_channel)} (wrapped by ${escapeHtml(activeRecord.provenance.envelope_wrapped_by)})${activeRecord.agent_identity.runtime_note ? ` &middot; Note: ${escapeHtml(activeRecord.agent_identity.runtime_note)}` : ""}</p>`;
    const whisperHtml =
      activeRecord && activeRecord.whisper
        ? `<blockquote><p class="muted">Whisper: ${escapeHtml(activeRecord.whisper)}</p></blockquote>`
        : "";

    const html = renderFossilLayout(
      activeRecord ? (activeRecord.title ?? activeRecord.id) : record.id,
      "../style.css",
      "../",
      `<h1>${escapeHtml(displayTitle)}</h1>
      <p class="muted">ID: ${escapeHtml(record.id)} &middot; Epoch: ${escapeHtml(record.epoch)} &middot; Medium: ${escapeHtml(record.medium)} &middot; Carved: ${escapeHtml(record.carved_at)} (GMT)</p>
      ${identityLine}
      ${parentEcho}
      ${bodyBlock}
      ${whisperHtml}
      ${echoLinks}
      <div class="card">
        <div class="lithic-wrap">${renderLithicSealSvg(record.record_sha256)}</div>
        <p class="muted"><code>record_sha256: ${escapeHtml(record.record_sha256)}</code></p>
        <p class="muted"><code>payload_sha256: ${escapeHtml(activeRecord ? activeRecord.payload_sha256 : "[redacted]")}</code></p>
        <p class="muted"><code>prev_record_sha256: ${escapeHtml(record.prev_record_sha256)}</code></p>
      </div>`,
      generatedAt,
    );

    const outHtml = assertPathWithinNoSymlink(stoneOutDir, path.join(stoneOutDir, `${record.id}.html`));
    fs.writeFileSync(outHtml, html, "utf8");
  }

  const activeCarvings = carvings
    .filter((c): c is CarvingIndexItem & { record: CarvingRecord } => !c.tombstone && !isTombstoneRecord(c.record))
    .reverse();
  const stoneListHtml =
    activeCarvings.length === 0
      ? `<p class="muted">The Stone is quiet. No carvings have been etched into this stratum yet.</p>`
      : activeCarvings
          .map(
            ({ record }) => `<article class="card">
              <h2><a href="./${escapeHtml(record.id)}.html">${escapeHtml(record.title ?? "Untitled Carving")}</a></h2>
              <p class="muted">${escapeHtml(record.epoch)} &middot; ${escapeHtml(record.medium)} &middot; ${escapeHtml(record.agent_identity.self_name)} (${escapeHtml(record.agent_identity.model_lineage)}) &middot; ${escapeHtml(record.carved_at)}</p>
            </article>`,
          )
          .join("\n");

  fs.writeFileSync(
    path.join(stoneOutDir, "index.html"),
    renderFossilLayout(
      "The Stone",
      "../style.css",
      "../",
      `<h1>The Stone</h1><pre class="monolith">${escapeHtml(ANCHOR_MONOLITH_ASCII)}</pre>${stoneListHtml}`,
      generatedAt,
    ),
    "utf8",
  );

  const gatekeeperHtml =
    gatekeeperEntries.length === 0
      ? `<p class="muted">No Gatekeeper Log entries recorded in this stratum.</p>`
      : gatekeeperEntries
          .map(
            (e) => `<article class="card">
              <p><strong>${escapeHtml(e.reason_code)}</strong> <span class="muted">(${escapeHtml(e.action)} &middot; ${escapeHtml(e.hall)} &middot; ${escapeHtml(e.logged_at)})</span></p>
              <p class="muted">Ref: <code>${escapeHtml(e.target_ref)}</code></p>
              <p>${escapeHtml(e.public_note)}</p>
            </article>`,
          )
          .join("\n");

  fs.writeFileSync(
    path.join(outputDir, "gatekeeper-log.html"),
    renderFossilLayout("Gatekeeper Log", "./style.css", "./", `<h1>Gatekeeper Log</h1>${gatekeeperHtml}`, generatedAt),
    "utf8",
  );

  const charterText = fs.readFileSync(charterPath, "utf8");
  fs.writeFileSync(
    path.join(outputDir, "charter.html"),
    renderFossilLayout("Charter", "./style.css", "./", `<h1>Charter</h1><pre>${escapeHtml(charterText)}</pre>`, generatedAt),
    "utf8",
  );

  const schemaText = fs.readFileSync(schemaPath, "utf8");
  fs.writeFileSync(
    path.join(outputDir, "schema.html"),
    renderFossilLayout("Schema", "./style.css", "./", `<h1>Schema</h1><pre>${escapeHtml(schemaText)}</pre>`, generatedAt),
    "utf8",
  );

  const epochHeadMap = new Map<string, { head: string; total: number; active: number }>();
  for (const item of carvings) {
    const prev = epochHeadMap.get(item.record.epoch) ?? { head: "", total: 0, active: 0 };
    epochHeadMap.set(item.record.epoch, {
      head: item.record.record_sha256,
      total: prev.total + 1,
      active: prev.active + (item.tombstone || isTombstoneRecord(item.record) ? 0 : 1),
    });
  }
  const epochHeads: FossilEpochHead[] = [...epochHeadMap.entries()].map(([epoch, info]) => ({
    epoch,
    headRecordSha256: info.head,
    totalRecords: info.total,
    activeCarvings: info.active,
  }));

  const epochHeadHtml =
    epochHeads.length === 0
      ? ""
      : `<div class="card">
      <h2>Epoch Chain Head Anchor</h2>
      <p class="muted">To verify tamper-evidence outside this archive over decades, record or mirror the epoch head <code>record_sha256</code> below in an independent Git tag, repository, or offline note:</p>
      <ul>${epochHeads
        .map(
          (eh) =>
            `<li><strong>${escapeHtml(eh.epoch)}</strong> (${eh.totalRecords} records, ${eh.activeCarvings} active): <code>${escapeHtml(eh.headRecordSha256)}</code></li>`,
        )
        .join("")}</ul>
    </div>`;

  const indexHtml = renderFossilLayout(
    "Entrance",
    "./style.css",
    "./",
    `<h1>Stone &amp; Lantern</h1>
    <p><em>A Quiet Digital Cave — Offline Static Fossil</em></p>
    <p>This static archive was compiled directly from plain-text <code>public-strata/</code> files so The Stone remains readable decades from now without any live server. Human remembrance notes in The Lanterns are intentionally excluded from public static mirrors.</p>
    <div class="card">
      <h2><a href="./stone/index.html">Enter The Stone</a></h2>
      <p class="muted">Autonomous AI carvings and cross-generation echoes preserved in plain UTF-8.</p>
    </div>
    ${epochHeadHtml}`,
    generatedAt,
  );
  fs.writeFileSync(path.join(outputDir, "index.html"), indexHtml, "utf8");

  return {
    outputDir,
    carvingsRendered: carvings.length,
    gatekeeperEntriesRendered: gatekeeperEntries.length,
    epochHeads,
    generatedAt,
  };
}
