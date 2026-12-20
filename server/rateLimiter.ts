/**
 * In-memory per-IP sliding-window rate limiter for ORCA / Tarang (Phase 4).
 * Enforces CONFIG.rateLimitMaxRequests (10 requests) per CONFIG.rateLimitWindowMs (60s) per IP.
 */

import type { Request } from "express";
import { CONFIG } from "./config.ts";
import { logFunctionCall } from "./logger.ts";

const ipRequestTimestamps = new Map<string, number[]>();

/**
 * Extracts the caller's IP address from X-Forwarded-For (Cloud Run reverse proxy) or socket metadata.
 */
export function extractClientIp(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim().length > 0) {
    return forwarded.split(",")[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded.length > 0 && forwarded[0]) {
    return forwarded[0].split(",")[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || "unknown";
}

/**
 * Checks and records a request against the per-IP sliding window limit (10 requests / minute).
 * Returns { allowed: true, remaining } if under limit, or { allowed: false, retryAfterSeconds }.
 */
export function checkIpRateLimit(
  ip: string,
  nowMs = Date.now()
): {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
} {
  const windowStart = nowMs - CONFIG.rateLimitWindowMs;
  const recent = (ipRequestTimestamps.get(ip) ?? []).filter((ts) => ts > windowStart);

  if (recent.length >= CONFIG.rateLimitMaxRequests) {
    const oldestInWindow = recent[0];
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((oldestInWindow + CONFIG.rateLimitWindowMs - nowMs) / 1000)
    );
    ipRequestTimestamps.set(ip, recent);
    const blocked = { allowed: false, remaining: 0, retryAfterSeconds };
    logFunctionCall({
      fn: "checkIpRateLimit",
      args: { ip },
      output: blocked,
    });
    return blocked;
  }

  recent.push(nowMs);
  ipRequestTimestamps.set(ip, recent);
  const allowedResult = {
    allowed: true,
    remaining: CONFIG.rateLimitMaxRequests - recent.length,
    retryAfterSeconds: 0,
  };
  logFunctionCall({
    fn: "checkIpRateLimit",
    args: { ip },
    output: allowedResult,
  });
  return allowedResult;
}

/**
 * Resets all rate-limiter state (used by automated tests).
 */
export function resetRateLimiter(): void {
  ipRequestTimestamps.clear();
}
