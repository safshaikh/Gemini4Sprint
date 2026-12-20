/**
 * Express server entry point for ORCA / Tarang.
 * Enforces fail-fast startup validation when GEMINI_API_KEY is missing, mounts
 * Phase 1–4 backend routes (/api/health, /api/ping-gemini, /api/debug/geocode,
 * /api/debug/sea, /api/debug/verdict, /api/debug/assess, and /api/ask),
 * and serves Vite in development or the compiled static frontend bundle in production.
 */

import "dotenv/config";
import express from "express";
import type { Request, Response } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleAsk } from "./server/askRoute.ts";
import { assertRequiredConfig, CONFIG } from "./server/config.ts";
import { handleDebugAssess } from "./server/debugAssessRoute.ts";
import { handleDebugGeocode } from "./server/debugGeocodeRoute.ts";
import { handleDebugSea } from "./server/debugSeaRoute.ts";
import { handleDebugVerdict } from "./server/debugVerdictRoute.ts";
import { handleHealthCheck } from "./server/healthRoute.ts";
import { logFunctionCall, logSystemEvent } from "./server/logger.ts";
import { handlePingGemini } from "./server/pingGeminiRoute.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Builds and configures the Express application with all API routes (exported for testing).
 */
export function createExpressApp(): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);
  app.use(express.json({ limit: "256kb" }));

  app.get("/api/health", handleHealthCheck);
  app.post("/api/ping-gemini", handlePingGemini);
  app.post("/api/debug/geocode", handleDebugGeocode);
  app.post("/api/debug/sea", handleDebugSea);
  app.post("/api/debug/verdict", handleDebugVerdict);
  app.post("/api/debug/assess", handleDebugAssess);
  app.post("/api/ask", handleAsk);

  return app;
}

/**
 * Validates required configuration, mounts Express API routes and frontend middleware,
 * and starts listening on 0.0.0.0:PORT.
 */
async function startServer(): Promise<void> {
  const bootStartMs = Date.now();
  assertRequiredConfig();

  const app = createExpressApp();

  if (!CONFIG.isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("*", (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(CONFIG.port, "0.0.0.0", () => {
    logSystemEvent("info", "server_started", {
      port: CONFIG.port,
      nodeEnv: CONFIG.nodeEnv,
      primaryModel: CONFIG.primaryModel,
      fallbackModel: CONFIG.fallbackModel,
      lastResortModel: CONFIG.lastResortModel,
      bootDurationMs: Date.now() - bootStartMs,
    });
    logFunctionCall({
      fn: "startServer",
      args: { port: CONFIG.port, nodeEnv: CONFIG.nodeEnv },
      output: { listening: true },
      durationMs: Date.now() - bootStartMs,
    });
  });
}

// Only bind network port when executed as the main entry script (not when imported by Vitest).
const isMainModule =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  startServer().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    logSystemEvent("error", "server_startup_failed", { error: message });
    process.exit(1);
  });
}
