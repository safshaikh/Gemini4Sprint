/**
 * Phase 2 debug geocoding endpoint feature for ORCA / Tarang (POST /api/debug/geocode).
 * Accepts { name } and returns the India-only Open-Meteo geocoded coordinates or a ToolError status.
 */

import type { Request, Response } from "express";
import { logFunctionCall } from "./logger.ts";
import { geocodePlace, ToolError } from "./openMeteo.ts";

/**
 * Express route handler for POST /api/debug/geocode.
 * Expects JSON { name: string } and responds with the geocoded Indian place or an error payload.
 */
export async function handleDebugGeocode(req: Request, res: Response): Promise<void> {
  const startMs = Date.now();
  const rawName: unknown = req.body?.name;

  if (typeof rawName !== "string" || rawName.trim().length === 0) {
    const message = 'Request body must include a non-empty "name" string.';
    logFunctionCall({
      fn: "handleDebugGeocode",
      args: { rawName },
      durationMs: Date.now() - startMs,
      error: message,
    });
    res.status(400).json({ error: message });
    return;
  }

  try {
    const place = await geocodePlace(rawName);
    logFunctionCall({
      fn: "handleDebugGeocode",
      args: { name: rawName },
      output: place,
      durationMs: Date.now() - startMs,
    });
    res.status(200).json(place);
  } catch (err: unknown) {
    const statusCode =
      err instanceof ToolError ? (err.message === "place not found" ? 404 : 400) : 502;
    const message = err instanceof Error ? err.message : "Geocoding failed.";
    logFunctionCall({
      fn: "handleDebugGeocode",
      args: { name: rawName },
      durationMs: Date.now() - startMs,
      error: message,
    });
    res.status(statusCode).json({ error: message });
  }
}
