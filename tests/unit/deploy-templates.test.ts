import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveRepoRoot(): string {
  const candidates = [
    path.resolve(__dirname, "..", ".."),
    path.resolve(__dirname, "..", "..", ".."),
    process.cwd(),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "CHARTER.md")) && fs.existsSync(path.join(dir, "deploy"))) {
      return dir;
    }
  }
  return process.cwd();
}

const REPO_ROOT = resolveRepoRoot();

function readRepoFile(relPath: string): string {
  const fullPath = path.join(REPO_ROOT, relPath);
  assert.equal(fs.existsSync(fullPath), true, `Expected file to exist: ${relPath}`);
  const text = fs.readFileSync(fullPath, "utf8");
  assert.equal(text.includes("\r\n"), false, `Expected pure LF endings in ${relPath}`);
  return text;
}

describe("Stage 3A: zero-secret production deployment templates and runbook", () => {
  it("ships complete hardened systemd units and daily GMT timers", () => {
    const appUnit = readRepoFile("deploy/systemd/stone-and-lantern.service");
    assert.match(appUnit, /^User=stone-lantern$/m);
    assert.match(appUnit, /^EnvironmentFile=\/etc\/stone-and-lantern\/env$/m);
    assert.match(appUnit, /^ExecStart=\/usr\/bin\/node --no-warnings=ExperimentalWarning /m);
    assert.match(appUnit, /^MemoryMax=256M$/m);
    assert.match(appUnit, /^UMask=0077$/m);
    assert.match(appUnit, /^NoNewPrivileges=true$/m);
    assert.match(appUnit, /^ProtectSystem=strict$/m);
    assert.match(appUnit, /^ProtectHome=true$/m);
    assert.match(appUnit, /^ReadWritePaths=\/var\/lib\/stone-and-lantern$/m);
    assert.doesNotMatch(appUnit, /^MemoryDenyWriteExecute=true$/m);

    const backupUnit = readRepoFile("deploy/systemd/stone-and-lantern-backup.service");
    assert.match(backupUnit, /ReadOnlyPaths=\/var\/lib\/stone-and-lantern\/private-corridor/);
    assert.match(
      backupUnit,
      /ReadWritePaths=\/var\/lib\/stone-and-lantern\/private-runtime \/var\/backups\/stone-and-lantern/,
    );

    for (const name of ["mirror", "backup", "fossil"]) {
      const svc = readRepoFile(`deploy/systemd/stone-and-lantern-${name}.service`);
      assert.match(svc, /^ProtectSystem=strict$/m);
      assert.match(svc, /^NoNewPrivileges=true$/m);
      const timer = readRepoFile(`deploy/systemd/stone-and-lantern-${name}.timer`);
      assert.match(timer, /^OnCalendar=.* UTC$/m);
      assert.match(timer, /^Persistent=true$/m);
    }
  });

  it("enforces coexistence safety, Zero-PII logging, /mcp unbuffered proxy, and proxy-trust separation in nginx templates", () => {
    const cfConf = readRepoFile("deploy/nginx/stone-and-lantern-cloudflare.conf");
    const directConf = readRepoFile("deploy/nginx/stone-and-lantern-direct.conf");

    for (const [label, conf] of [
      ["cloudflare", cfConf],
      ["direct", directConf],
    ] as const) {
      const directivesOnly = conf
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("#"))
        .join("\n");
      assert.doesNotMatch(
        directivesOnly,
        /\bdefault_server\b/,
        `${label} nginx template must not claim default_server`,
      );
      assert.match(conf, /\baccess_log off;/, `${label} nginx template must enforce Zero-PII logging`);
      assert.match(conf, /\bserver_tokens off;/);
      assert.match(conf, /\bclient_max_body_size 256k;/);
      assert.match(conf, /Strict-Transport-Security/);
      assert.match(conf, /location = \/mcp \{[\s\S]*?proxy_buffering off;/);
      assert.match(conf, /server 127\.0\.0\.1:8780;/);
    }

    assert.match(cfConf, /include \/etc\/nginx\/snippets\/stone-and-lantern-cloudflare-ips\.conf;/);
    assert.match(cfConf, /\bdeny all;/);
    assert.match(directConf, /proxy_set_header CF-Connecting-IP "";/);
    assert.match(directConf, /proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;/);
  });

  it("enforces asymmetric privacy boundaries, SHA-256 verification, GMT commits, and age public-key-only encryption in operational scripts", () => {
    const envExample = readRepoFile("deploy/env.example");
    assert.match(envExample, /^HOST=127\.0\.0\.1$/m);
    assert.match(envExample, /^PORT=8780$/m);
    assert.match(envExample, /^STEWARD_KEY_HASH=$/m);
    assert.match(envExample, /^AGE_RECIPIENT=$/m);

    const mirrorScript = readRepoFile("deploy/scripts/mirror-public-strata.sh");
    assert.match(mirrorScript, /private-corridor/);
    assert.match(mirrorScript, /private-runtime/);
    assert.match(mirrorScript, /verifyPublicStrataChainFromDir/);
    assert.match(mirrorScript, /git write-tree/);
    assert.match(mirrorScript, /git archive/);
    assert.match(mirrorScript, /-type l/);
    assert.doesNotMatch(mirrorScript, /\|\|\s*git add --all/);
    assert.doesNotMatch(mirrorScript, /-maxdepth 4/);
    assert.match(mirrorScript, /GIT_AUTHOR_DATE="\$GIT_GMT"/);
    assert.match(mirrorScript, /GIT_COMMITTER_DATE="\$GIT_GMT"/);
    assert.match(mirrorScript, /\+0000/);

    const backupScript = readRepoFile("deploy/scripts/backup-private-encrypted.sh");
    assert.match(backupScript, /AGE-SECRET-KEY-/);
    assert.match(backupScript, /age -r "\$AGE_RECIPIENT"/);
    assert.match(backupScript, /src_conn\.backup\(dst_conn\)/);
    assert.match(backupScript, /trap 'rm -rf "\$WORK_DIR"' EXIT/);

    const cfUpdater = readRepoFile("deploy/scripts/update-cloudflare-ips.sh");
    assert.match(cfUpdater, /ipaddress\.IPv4Network/);
    assert.match(cfUpdater, /ipaddress\.IPv6Network/);
    assert.match(cfUpdater, /nginx -t/);

    const fossilScript = readRepoFile("deploy/scripts/build-fossil.sh");
    assert.match(fossilScript, /dist\/src\/fossil\/cli\.js/);
    assert.match(fossilScript, /--strata "\$STRATA_DIR"/);
    assert.match(fossilScript, /os\.walk\(out_root, topdown=False\)/);
    assert.doesNotMatch(fossilScript, /find "\$FOSSIL_OUT_DIR" -mindepth 1 -maxdepth 1 -exec rm -rf/);

    const verifyScript = readRepoFile("deploy/scripts/verify-live.sh");
    assert.match(verifyScript, /2026-12-25T16:43:00Z/);
    assert.match(verifyScript, /x-robots-tag: \*noindex, noarchive, noai, noimageai/);
    assert.match(verifyScript, /tdm-reservation: \*1/);
    assert.match(verifyScript, /UNTRUSTED_PASSIVE_ARTWORK_DATA/);
    assert.match(verifyScript, /charter_verbatim/);

    const runbook = readRepoFile("docs/DEPLOYMENT.md");
    assert.match(runbook, /Node\.js:\*\* \*\*`>= 22\.14\.0`/);
    assert.match(runbook, /CAVE_MODE=quiet_readonly/);
    assert.match(runbook, /age-keygen/);
    assert.match(runbook, /stone-and-lantern-strata/);
  });
});
