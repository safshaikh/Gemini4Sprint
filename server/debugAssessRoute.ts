/**
 * Phase 3 deterministic end-to-end assessment debug endpoint for ORCA / Tarang (POST /api/debug/assess).
 * Chains geocodePlace(place) -> getSeaConditions(lat, lon, date) -> computeVerdict(conditions)
 * with zero AI involvement, returning all three results together and logging structured JSON.
 */

import type { Request, Response } from "express";
import { logFunctionCall } from "./logger.ts";
import {
  geocodePlace,
  getForecastFallbackConditions,
  getSeaConditions,
  ToolError,
} from "./openMeteo.ts";
import type { GeocodedPlace, PartialSeaConditions, SeaConditions } from "./openMeteo.ts";
import { computeVerdict } from "./safetyEngine.ts";
import type { SafetyVerdictResult } from "./safetyEngine.ts";

export interface DeterministicAssessmentResult {
  readonly place: GeocodedPlace;
  readonly conditions: SeaConditions | PartialSeaConditions;
  readonly verdict: SafetyVerdictResult;
}

/**
 * Runs the deterministic non-AI assessment pipeline: geocodePlace -> getSeaConditions -> computeVerdict.
 * If marine wave data remains null after 3 westward shifts (ToolError("no marine data")),
 * retrieves wind/gust/thunderstorm forecast fields with max_wave_m: null so computeVerdict
 * evaluates DO NOT GO wind/storm rules or returns CAUTION with insufficient_data: true.
 */
export async function runDeterministicAssessment(
  placeName: string,
  date: string
): Promise<DeterministicAssessmentResult> {
  const startMs = Date.now();
  try {
    const place = await geocodePlace(placeName);

    let conditions: SeaConditions | PartialSeaConditions;
    try {
      conditions = await getSeaConditions(place.lat, place.lon, date);
    } catch (err: unknown) {
      if (err instanceof ToolError && err.message === "no marine data") {
        conditions = await getForecastFallbackConditions(place.lat, place.lon, date);
      } else {
        throw err;
      }
    }

    const verdict = computeVerdict(conditions);
    const output: DeterministicAssessmentResult = {
      place,
      conditions,
      verdict,
    };

    logFunctionCall({
      fn: "runDeterministicAssessment",
      args: { place: placeName, date },
      output,
      durationMs: Date.now() - startMs,
    });

    return output;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logFunctionCall({
      fn: "runDeterministicAssessment",
      args: { place: placeName, date },
      durationMs: Date.now() - startMs,
      error: message,
    });
    throw err;
  }
}

/**
 * Express route handler for POST /api/debug/assess.
 * Expects JSON { place: string, date: "YYYY-MM-DD" } and returns { place, conditions, verdict }.
 */
export async function handleDebugAssess(req: Request, res: Response): Promise<void> {
  const startMs = Date.now();
  const rawPlace: unknown = req.body?.place;
  const rawDate: unknown = req.body?.date;

  if (
    typeof rawPlace !== "string" ||
    rawPlace.trim().length === 0 ||
    typeof rawDate !== "string" ||
    rawDate.trim().length === 0
  ) {
    const message =
      'Request body must include non-empty "place" and "date" (YYYY-MM-DD) strings.';
    logFunctionCall({
      fn: "handleDebugAssess",
      args: { place: rawPlace, date: rawDate },
      durationMs: Date.now() - startMs,
      error: message,
    });
    res.status(400).json({ error: message });
    return;
  }

  try {
    const result = await runDeterministicAssessment(rawPlace.trim(), rawDate.trim());
    logFunctionCall({
      fn: "handleDebugAssess",
      args: { place: rawPlace.trim(), date: rawDate.trim() },
      output: {
        resolvedPlace: result.place.name,
        verdict: result.verdict.verdict,
        insufficient_data: result.verdict.insufficient_data,
      },
      durationMs: Date.now() - startMs,
    });
    res.status(200).json(result);
  } catch (err: unknown) {
    const statusCode =
      err instanceof ToolError
        ? err.message === "place not found"
          ? 404
          : err.message.startsWith("invalid ") || err.message.startsWith("Open-Meteo HTTP 400")
            ? 400
            : 422
        : 502;
    const message = err instanceof Error ? err.message : "Deterministic assessment failed.";
    logFunctionCall({
      fn: "handleDebugAssess",
      args: { place: rawPlace.trim(), date: rawDate.trim() },
      durationMs: Date.now() - startMs,
      error: message,
    });
    res.status(statusCode).json({ error: message });
  }
}
