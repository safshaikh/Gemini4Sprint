/**
 * Gemini function-calling tool declarations and server-side executor for ORCA / Tarang (Phase 4).
 * Declares geocode_place and get_sea_conditions, executes them against real implementations,
 * automatically computes and appends the safety verdict server-side upon get_sea_conditions execution
 * (cutting the separate compute_verdict model round trip), records every execution (including
 * server-computed verdict steps) in the structured trace, and passes ToolErrors back to Gemini.
 */

import type { Interactions } from "@google/genai";
import { logFunctionCall } from "./logger.ts";
import { geocodePlace, getSeaConditions, ToolError } from "./openMeteo.ts";
import type { GeocodedPlace, SeaConditions } from "./openMeteo.ts";
import { computeVerdict } from "./safetyEngine.ts";
import type { SafetyVerdictResult } from "./safetyEngine.ts";

export interface ToolTraceEntry {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly result: unknown | null;
  readonly error: string | null;
  readonly duration_ms: number;
}

export const TARANG_TOOL_DECLARATIONS: Interactions.Tool[] = [
  {
    type: "function",
    name: "geocode_place",
    description:
      "Geocode an Indian coastal town, village, or harbor name to latitude and longitude (India only, country_code IN).",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description:
            "Place name in English (transliterate Hindi/Marathi place names to English, e.g. 'Ratnagiri', 'Mumbai', 'Chennai').",
        },
      },
      required: ["name"],
    },
  },
  {
    type: "function",
    name: "get_sea_conditions",
    description:
      "Fetch morning (04:00-12:00 Asia/Kolkata) wave, swell, wind, gust, and thunderstorm forecast from Open-Meteo for coordinates and YYYY-MM-DD date.",
    parameters: {
      type: "object",
      properties: {
        lat: {
          type: "number",
          description: "Latitude in decimal degrees from geocode_place.",
        },
        lon: {
          type: "number",
          description: "Longitude in decimal degrees from geocode_place.",
        },
        date: {
          type: "string",
          description: "Target date in YYYY-MM-DD format (Asia/Kolkata).",
        },
      },
      required: ["lat", "lon", "date"],
    },
  },
];

export interface ToolExecutionSession {
  /** Executes a single model function call, appends to trace, and returns serialized JSON result. */
  executeCall(toolName: string, rawArgs: unknown): Promise<string>;
  /** Returns a copy of all tool trace entries recorded in the current model attempt. */
  getTrace(): ToolTraceEntry[];
  /** Resets trace and per-attempt state before falling back to another model, while preserving HTTP cache. */
  resetForModelFallback(): void;
  /** Returns the latest real SeaConditions returned by get_sea_conditions, if any. */
  getLatestSeaConditions(): SeaConditions | null;
  /** Returns true if get_sea_conditions was called and threw ToolError("no marine data"). */
  hadMissingMarineDataError(): boolean;
  /** Returns the latest geocoded Indian place, if any. */
  getLatestPlace(): GeocodedPlace | null;
  /** Returns the latest queried YYYY-MM-DD date, if any. */
  getLatestDate(): string | null;
}

/**
 * Normalizes unknown tool arguments into a plain key-value record.
 */
function normalizeToolArgs(rawArgs: unknown): Record<string, unknown> {
  if (typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs)) {
    return rawArgs as Record<string, unknown>;
  }
  return {};
}

/**
 * Creates an isolated per-request tool execution context with trace recording and
 * request-scoped Open-Meteo memoization so fallback model retries do not duplicate external fetches.
 */
export function createToolExecutionSession(): ToolExecutionSession {
  let trace: ToolTraceEntry[] = [];
  let latestPlace: GeocodedPlace | null = null;
  let latestSeaConditions: SeaConditions | null = null;
  let fetchedSeaConditionsList: SeaConditions[] = [];
  let latestDate: string | null = null;
  let missingMarineDataError = false;

  const geocodeCache = new Map<string, Promise<GeocodedPlace>>();
  const seaCache = new Map<string, Promise<SeaConditions>>();

  /**
   * Executes geocode_place or get_sea_conditions, computes verdict server-side, and records trace entries.
   */
  async function executeCall(toolName: string, rawArgs: unknown): Promise<string> {
    const startMs = Date.now();
    const args = normalizeToolArgs(rawArgs);

    try {
      let result: unknown;

      if (toolName === "geocode_place") {
        const name = typeof args.name === "string" ? args.name : "";
        const cacheKey = name.trim().toLowerCase();
        let promise = geocodeCache.get(cacheKey);
        if (!promise) {
          promise = geocodePlace(name);
          geocodeCache.set(cacheKey, promise);
        }
        const place = await promise;
        latestPlace = place;
        result = place;

        const durationMs = Date.now() - startMs;
        trace.push({
          tool: toolName,
          args,
          result,
          error: null,
          duration_ms: durationMs,
        });

        logFunctionCall({
          fn: `agentTool.${toolName}`,
          args,
          output: result,
          durationMs,
        });

        return JSON.stringify(result);
      } else if (toolName === "get_sea_conditions") {
        const lat = typeof args.lat === "number" ? args.lat : Number.NaN;
        const lon = typeof args.lon === "number" ? args.lon : Number.NaN;
        const date = typeof args.date === "string" ? args.date : "";
        if (date) {
          latestDate = date;
        }
        const cacheKey = `${lat}:${lon}:${date}`;
        let promise = seaCache.get(cacheKey);
        if (!promise) {
          promise = getSeaConditions(lat, lon, date);
          seaCache.set(cacheKey, promise);
        }
        const sea = await promise;
        latestSeaConditions = sea;
        fetchedSeaConditionsList.push(sea);

        // Server-side computeVerdict execution (cutting model round trip for compute_verdict tool)
        const verdictResult: SafetyVerdictResult = computeVerdict(sea);

        result = {
          ...sea,
          safety_verdict: verdictResult,
        };

        const durationMs = Date.now() - startMs;

        // Record get_sea_conditions in trace
        trace.push({
          tool: toolName,
          args,
          result: sea,
          error: null,
          duration_ms: durationMs,
        });

        // Record server-computed verdict as a server step in trace
        trace.push({
          tool: "compute_verdict",
          args: { conditions: sea },
          result: verdictResult,
          error: null,
          duration_ms: 0,
        });

        logFunctionCall({
          fn: `agentTool.${toolName}`,
          args,
          output: result,
          durationMs,
        });

        logFunctionCall({
          fn: "agentTool.compute_verdict",
          args: { conditions: sea },
          output: verdictResult,
          durationMs: 0,
        });

        return JSON.stringify(result);
      } else {
        throw new ToolError(`unknown tool: ${toolName}`);
      }
    } catch (err: unknown) {
      const durationMs = Date.now() - startMs;
      const errorMessage = err instanceof Error ? err.message : String(err);

      if (toolName === "get_sea_conditions" && err instanceof ToolError && err.message === "no marine data") {
        missingMarineDataError = true;
      }

      trace.push({
        tool: toolName,
        args,
        result: null,
        error: errorMessage,
        duration_ms: durationMs,
      });

      // If get_sea_conditions failed, record a server compute_verdict fallback step in trace
      let fallbackVerdict: SafetyVerdictResult | null = null;
      if (toolName === "get_sea_conditions") {
        fallbackVerdict = computeVerdict({ max_wave_m: null, max_gust_kmh: null, thunderstorm: null });
        trace.push({
          tool: "compute_verdict",
          args: { conditions: { max_wave_m: null, max_gust_kmh: null, thunderstorm: null } },
          result: fallbackVerdict,
          error: null,
          duration_ms: 0,
        });
      }

      logFunctionCall({
        fn: `agentTool.${toolName}`,
        args,
        durationMs,
        error: errorMessage,
      });

      if (err instanceof ToolError) {
        return JSON.stringify({
          error: err.message,
          ...(fallbackVerdict ? { safety_verdict: fallbackVerdict } : {}),
        });
      }
      return JSON.stringify({
        error: errorMessage,
        ...(fallbackVerdict ? { safety_verdict: fallbackVerdict } : {}),
      });
    }
  }

  /**
   * Returns a shallow copy of the current tool trace list.
   */
  function getTrace(): ToolTraceEntry[] {
    return [...trace];
  }

  /**
   * Resets trace and attempt-scoped state prior to retrying the agent loop on a fallback model.
   */
  function resetForModelFallback(): void {
    trace = [];
    latestPlace = null;
    latestSeaConditions = null;
    fetchedSeaConditionsList = [];
    latestDate = null;
    missingMarineDataError = false;
  }

  /**
   * Returns the real SeaConditions captured from get_sea_conditions, or null if none succeeded.
   */
  function getLatestSeaConditions(): SeaConditions | null {
    return latestSeaConditions;
  }

  /**
   * Indicates whether get_sea_conditions failed with ToolError("no marine data").
   */
  function hadMissingMarineDataError(): boolean {
    return missingMarineDataError;
  }

  /**
   * Returns the latest geocoded place from geocode_place, or null.
   */
  function getLatestPlace(): GeocodedPlace | null {
    return latestPlace;
  }

  /**
   * Returns the latest queried date string from get_sea_conditions, or null.
   */
  function getLatestDate(): string | null {
    return latestDate;
  }

  return {
    executeCall,
    getTrace,
    resetForModelFallback,
    getLatestSeaConditions,
    hadMissingMarineDataError,
    getLatestPlace,
    getLatestDate,
  };
}
