import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";
import type { TrustedProxyMode } from "../config/index.js";
import { normalizeClientOriginForRateLimit } from "../strata/ops-store.js";

/**
 * Resolves the canonical normalized client origin string for transient rate-limiting
 * and auth throttling without ever persisting raw IP addresses to disk.
 */
export function resolveClientOrigin(c: Context, mode: TrustedProxyMode): string {
  let raw = "loopback-visitor";
  if (mode === "cloudflare") {
    const cfIp = c.req.header("cf-connecting-ip")?.trim();
    if (cfIp) {
      raw = cfIp;
    } else {
      raw = readSocketRemoteOrFallback(c);
    }
  } else if (mode === "reverse_proxy_rightmost") {
    const xff = c.req.header("x-forwarded-for");
    if (xff) {
      const parts = xff
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
      const rightmost = parts[parts.length - 1];
      raw = rightmost || readSocketRemoteOrFallback(c);
    } else {
      raw = readSocketRemoteOrFallback(c);
    }
  } else {
    raw = readSocketRemoteOrFallback(c);
  }
  return normalizeClientOriginForRateLimit(raw);
}

function readSocketRemoteOrFallback(c: Context): string {
  try {
    const info = getConnInfo(c);
    if (info.remote.address) {
      return info.remote.address;
    }
  } catch {
    // In-process `app.request()` unit tests have no socket; fall through safely.
  }
  return "loopback-visitor";
}

/**
 * Applies Strict-Transport-Security only when the canonical public origin is HTTPS
 * and the incoming request arrived over HTTPS (either directly or via reverse proxy/tunnel).
 */
export function shouldEmitHsts(req: Request, publicBaseUrl: string): boolean {
  if (!publicBaseUrl.toLowerCase().startsWith("https://")) {
    return false;
  }
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwardedProto === "https") {
    return true;
  }
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

export const HSTS_HEADER_VALUE = "max-age=31536000; includeSubDomains";
