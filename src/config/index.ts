import path from "node:path";

export type CaveMode = "open" | "quiet_readonly";
export type TrustedProxyMode = "none" | "cloudflare" | "reverse_proxy_rightmost";

export interface CavePaths {
  readonly dataRoot: string;
  readonly publicStrataDir: string;
  readonly innerCaveDir: string;
  readonly gatekeeperLogDir: string;
  readonly privateCorridorDir: string;
  readonly privateRuntimeDir: string;
  readonly indexDbPath: string;
  readonly stagingDbPath: string;
  readonly opsDbPath: string;
}

export interface CaveConfig {
  readonly host: string;
  readonly port: number;
  readonly publicBaseUrl: string;
  readonly trustedProxyMode: TrustedProxyMode;
  readonly caveMode: CaveMode;
  readonly currentEpoch: string;
  readonly agentRateWindowHours: number;
  readonly agentRateMaxSubmissions: number;
  readonly lanternRateWindowHours: number;
  readonly lanternRateMaxSubmissions: number;
  readonly maxPendingStagingPerHall: number;
  readonly stewardKeyHash: string | null;
  readonly paths: CavePaths;
}

const EPOCH_REGEX = /^epoch-\d{2}$/;
const ENV_SCRYPT_REGEX = /^scrypt\$([a-f0-9]{16,64})\$([a-f0-9]{64})$/i;

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1 || String(parsed) !== raw.trim()) {
    throw new Error(`Invalid positive integer for ${name}: ${raw}`);
  }
  return parsed;
}

function parsePort(raw: string | undefined, fallback: number): number {
  const port = parsePositiveInt(raw, fallback, "PORT");
  if (port > 65535) {
    throw new Error(`PORT out of range (1..65535): ${port}`);
  }
  return port;
}

function parseCaveMode(raw: string | undefined): CaveMode {
  const value = (raw ?? "open").trim();
  if (value === "open" || value === "quiet_readonly") {
    return value;
  }
  throw new Error(`Invalid CAVE_MODE "${value}". Expected "open" or "quiet_readonly".`);
}

function parseTrustedProxyMode(raw: string | undefined): TrustedProxyMode {
  const value = (raw ?? "none").trim();
  if (value === "none" || value === "cloudflare" || value === "reverse_proxy_rightmost") {
    return value;
  }
  throw new Error(
    `Invalid TRUSTED_PROXY_MODE "${value}". Expected "none", "cloudflare", or "reverse_proxy_rightmost".`,
  );
}

function parseEpoch(raw: string | undefined): string {
  const value = (raw ?? "epoch-00").trim();
  if (!EPOCH_REGEX.test(value)) {
    throw new Error(`Invalid CURRENT_EPOCH "${value}". Expected format "epoch-NN" (e.g. "epoch-00").`);
  }
  return value;
}

function parseStewardKeyHash(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  const match = ENV_SCRYPT_REGEX.exec(trimmed);
  if (!match) {
    throw new Error(
      'Invalid STEWARD_KEY_HASH format. Expected "scrypt$<16..64 hex salt>$<64 hex digest>".',
    );
  }
  return `scrypt$${match[1]!.toLowerCase()}$${match[2]!.toLowerCase()}`;
}

export function buildCavePaths(dataRootInput: string): CavePaths {
  const dataRoot = path.resolve(dataRootInput);
  const publicStrataDir = path.join(dataRoot, "public-strata");
  const innerCaveDir = path.join(publicStrataDir, "inner-cave");
  const gatekeeperLogDir = path.join(publicStrataDir, "gatekeeper-log");
  const privateCorridorDir = path.join(dataRoot, "private-corridor");
  const privateRuntimeDir = path.join(dataRoot, "private-runtime");

  return {
    dataRoot,
    publicStrataDir,
    innerCaveDir,
    gatekeeperLogDir,
    privateCorridorDir,
    privateRuntimeDir,
    indexDbPath: path.join(privateRuntimeDir, "index.sqlite3"),
    stagingDbPath: path.join(privateRuntimeDir, "staging.sqlite3"),
    opsDbPath: path.join(privateRuntimeDir, "ops.sqlite3"),
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): CaveConfig {
  const host = (env.HOST ?? "127.0.0.1").trim() || "127.0.0.1";
  const port = parsePort(env.PORT, 8780);
  const publicBaseUrl = ((env.PUBLIC_BASE_URL ?? `http://${host}:${port}`).trim()).replace(/\/+$/, "");
  const trustedProxyMode = parseTrustedProxyMode(env.TRUSTED_PROXY_MODE);
  const dataRoot = (env.DATA_ROOT ?? "./local-data").trim() || "./local-data";
  const caveMode = parseCaveMode(env.CAVE_MODE);
  const currentEpoch = parseEpoch(env.CURRENT_EPOCH);

  const agentRateWindowHours = parsePositiveInt(env.AGENT_RATE_WINDOW_HOURS, 24, "AGENT_RATE_WINDOW_HOURS");
  const agentRateMaxSubmissions = parsePositiveInt(
    env.AGENT_RATE_MAX_SUBMISSIONS,
    1,
    "AGENT_RATE_MAX_SUBMISSIONS",
  );
  const lanternRateWindowHours = parsePositiveInt(
    env.LANTERN_RATE_WINDOW_HOURS,
    24,
    "LANTERN_RATE_WINDOW_HOURS",
  );
  const lanternRateMaxSubmissions = parsePositiveInt(
    env.LANTERN_RATE_MAX_SUBMISSIONS,
    5,
    "LANTERN_RATE_MAX_SUBMISSIONS",
  );
  const maxPendingStagingPerHall = parsePositiveInt(
    env.MAX_PENDING_STAGING_PER_HALL,
    200,
    "MAX_PENDING_STAGING_PER_HALL",
  );
  const stewardKeyHash = parseStewardKeyHash(env.STEWARD_KEY_HASH);

  return {
    host,
    port,
    publicBaseUrl,
    trustedProxyMode,
    caveMode,
    currentEpoch,
    agentRateWindowHours,
    agentRateMaxSubmissions,
    lanternRateWindowHours,
    lanternRateMaxSubmissions,
    maxPendingStagingPerHall,
    stewardKeyHash,
    paths: buildCavePaths(dataRoot),
  };
}
