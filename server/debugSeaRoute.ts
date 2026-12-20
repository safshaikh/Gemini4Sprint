/**
 * Phase 2 debug sea conditions endpoint feature for ORCA / Tarang (POST /api/debug/sea).
 * Accepts { lat, lon, date } and returns Open-Meteo marine + forecast conditions for 04:00-12:00 IST.
 */

import type { Request, Response } from "express";
import { logFunctionCall } from "./logger.ts";
import { getSeaConditions, ToolError } from "./openMeteo.ts";

/**
 * Express route handler for POST /api/debug/sea.
 * Expects JSON { lat: number, lon: number, date: "YYYY-MM-DD" } and responds with SeaConditions.
 */
export async function handleDebugSea(req: Request, res: Response): Promise<void> {
  const startMs = Date.now();
  const rawLat: unknown = req.body?.lat;
  const rawLon: unknown = req.body?.lon;
  const rawDate: unknown = req.body?.date;

  if (
    typeof rawLat !== "number" ||
    !Number.isFinite(rawLat) ||
    typeof rawLon !== "number" ||
    !Number.isFinite(rawLon) ||
    typeof rawDate !== "string" ||
    rawDate.trim().length === 0
  ) {
    const message =
      'Request body must include finite numeric "lat" and "lon" and a "date" string (YYYY-MM-DD).';
    logFunctionCall({
      fn: "handleDebugSea",
      args: { lat: rawLat, lon: rawLon, date: rawDate },
      durationMs: Date.now() - startMs,
      error: message,
    });
    res.status(400).json({ error: message });
    return;
  }

  try {
    const conditions = await getSeaConditions(rawLat, rawLon, rawDate.trim());
    logFunctionCall({
      fn: "handleDebugSea",
      args: { lat: rawLat, lon: rawLon, date: rawDate.trim() },
      output: conditions,
      durationMs: Date.now() - startMs,
    });
    res.status(200).json(conditions);
  } catch (err: unknown) {
    const statusCode =
      err instanceof ToolError
        ? err.message.startsWith("invalid ") || err.message.startsWith("Open-Meteo HTTP 400")
          ? 400
          : 422
        : 502;
    const message = err instanceof Error ? err.message : "Sea conditions lookup failed.";
    logFunctionCall({
      fn: "handleDebugSea",
      args: { lat: rawLat, lon: rawLon, date: rawDate.trim() },
      durationMs: Date.now() - startMs,
      error: message,
    });
    res.status(statusCode).json({ error: message });
  }
}
