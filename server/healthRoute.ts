/**
 * Health check endpoint feature for ORCA / Tarang (GET /api/health).
 * Reports service liveness, active phase, configured model chain, and supported languages.
 */

import type { Request, Response } from "express";
import { CONFIG } from "./config.ts";
import { logFunctionCall } from "./logger.ts";

/**
 * Express route handler for GET /api/health.
 * Returns HTTP 200 with structured health and active model chain metadata.
 */
export function handleHealthCheck(_req: Request, res: Response): void {
  const startMs = Date.now();
  const body = {
    status: "ok",
    service: "orca-tarang",
    phase: 4,
    models: {
      primary: CONFIG.primaryModel,
      fallback: CONFIG.fallbackModel,
      lastResort: CONFIG.lastResortModel,
    },
    supportedLanguages: CONFIG.supportedLanguages,
    timestamp: new Date().toISOString(),
  };

  logFunctionCall({
    fn: "handleHealthCheck",
    args: {},
    output: body,
    durationMs: Date.now() - startMs,
  });

  res.status(200).json(body);
}
