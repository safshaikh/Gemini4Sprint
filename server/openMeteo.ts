/**
 * Open-Meteo data client for ORCA / Tarang (Phase 2).
 * Provides India-only place geocoding (geocodePlace) and morning sea/weather conditions
 * (getSeaConditions) using plain fetch with a 10-second timeout, 1 retry, up to 3 westward
 * 0.2-degree longitude shifts when marine wave data is null, strict null preservation
 * (never coercing missing values to 0), and structured JSON logging for every call.
 */

import { CONFIG } from "./config.ts";
import { logFunctionCall } from "./logger.ts";

const GEOCODING_API_URL = "https://geocoding-api.open-meteo.com/v1/search";
const MARINE_API_URL = "https://marine-api.open-meteo.com/v1/marine";
const FORECAST_API_URL = "https://api.open-meteo.com/v1/forecast";

/**
 * Domain error thrown when a tool lookup fails deterministically (e.g., "place not found" or "no marine data").
 */
export class ToolError extends Error {
  /**
   * Constructs a ToolError with an exact machine/human-readable message.
   */
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

export interface GeocodedPlace {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly latitude: number;
  readonly longitude: number;
  readonly admin1: string | null;
  readonly country_code: "IN";
  readonly timezone: string | null;
}

export interface CoordinatesUsed {
  readonly lat: number;
  readonly lon: number;
  readonly marine_grid_lat: number | null;
  readonly marine_grid_lon: number | null;
}

export interface SeaConditions {
  readonly max_wave_m: number;
  readonly max_swell_m: number | null;
  readonly max_wave_period_s: number | null;
  readonly max_gust_kmh: number;
  readonly max_wind_kmh: number;
  readonly thunderstorm: boolean;
  readonly sea_point_shifted: boolean;
  readonly sea_point_shift_steps: number;
  readonly coordinates_used: CoordinatesUsed;
  readonly requested_coordinates: {
    readonly lat: number;
    readonly lon: number;
  };
  readonly date: string;
  readonly hours_window: "04:00-12:00";
  readonly timezone: "Asia/Kolkata";
  readonly source: "Open-Meteo";
  readonly fetched_at: string;
}

interface OpenMeteoGeocodingItem {
  readonly name?: string;
  readonly latitude?: number;
  readonly longitude?: number;
  readonly country_code?: string;
  readonly admin1?: string;
  readonly timezone?: string;
}

interface OpenMeteoGeocodingResponse {
  readonly results?: ReadonlyArray<OpenMeteoGeocodingItem>;
  readonly error?: boolean;
  readonly reason?: string;
}

interface OpenMeteoMarineResponse {
  readonly latitude?: number;
  readonly longitude?: number;
  readonly error?: boolean;
  readonly reason?: string;
  readonly hourly?: {
    readonly time?: ReadonlyArray<string>;
    readonly wave_height?: ReadonlyArray<number | null>;
    readonly wave_period?: ReadonlyArray<number | null>;
    readonly swell_wave_height?: ReadonlyArray<number | null>;
  };
}

interface OpenMeteoForecastResponse {
  readonly latitude?: number;
  readonly longitude?: number;
  readonly error?: boolean;
  readonly reason?: string;
  readonly hourly?: {
    readonly time?: ReadonlyArray<string>;
    readonly wind_speed_10m?: ReadonlyArray<number | null>;
    readonly wind_gusts_10m?: ReadonlyArray<number | null>;
    readonly weather_code?: ReadonlyArray<number | null>;
  };
}

/**
 * Formats an unknown thrown value into a concise string message.
 */
function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Performs a single HTTP GET returning parsed JSON with a hard AbortController timeout.
 */
async function fetchJsonOnce<T>(
  url: string,
  timeoutMs: number
): Promise<{ readonly status: number; readonly data: T }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });

    const data = (await response.json().catch(() => ({}))) as T;
    if (!response.ok) {
      const apiReason =
        typeof data === "object" &&
        data !== null &&
        "reason" in data &&
        typeof (data as { reason?: unknown }).reason === "string"
          ? (data as { reason: string }).reason
          : `HTTP ${response.status}`;
      const httpErr = new Error(`Open-Meteo HTTP ${response.status}: ${apiReason}`) as Error & {
        status?: number;
      };
      httpErr.status = response.status;
      throw httpErr;
    }

    return { status: response.status, data };
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "AbortError") {
      const timeoutErr = new Error(`Open-Meteo request timed out after ${timeoutMs}ms`) as Error & {
        status?: number;
      };
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches JSON from Open-Meteo with a 10-second timeout and at most one retry on transient failures,
 * logging every HTTP attempt as structured JSON.
 */
async function fetchJsonWithRetry<T>(url: string, operation: string): Promise<T> {
  const maxAttempts = 1 + CONFIG.openMeteoMaxRetries;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const attemptStartMs = Date.now();
    try {
      const { status, data } = await fetchJsonOnce<T>(url, CONFIG.openMeteoTimeoutMs);
      logFunctionCall({
        fn: "fetchJsonWithRetry",
        args: { operation, url, attempt },
        output: { status },
        durationMs: Date.now() - attemptStartMs,
      });
      return data;
    } catch (err: unknown) {
      lastError = err;
      const status =
        typeof err === "object" &&
        err !== null &&
        "status" in err &&
        typeof (err as { status?: unknown }).status === "number"
          ? (err as { status: number }).status
          : undefined;

      logFunctionCall({
        fn: "fetchJsonWithRetry",
        args: { operation, url, attempt },
        durationMs: Date.now() - attemptStartMs,
        error: formatError(err),
      });

      // Do not retry deterministic 4xx client errors (other than 429 rate limit).
      if (status !== undefined && status >= 400 && status < 500 && status !== 429) {
        if (status === 400) {
          throw new ToolError(formatError(err));
        }
        throw err;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(formatError(lastError));
}

/**
 * Returns indices in an Open-Meteo hourly time array that fall within 04:00-12:00 inclusive on targetDate.
 */
function getMorningWindowIndices(
  times: ReadonlyArray<string> | undefined,
  targetDate: string
): number[] {
  if (!Array.isArray(times)) {
    return [];
  }
  const indices: number[] = [];
  const prefix = `${targetDate}T`;
  for (let i = 0; i < times.length; i += 1) {
    const entry = times[i];
    if (typeof entry === "string" && entry.startsWith(prefix)) {
      const hour = Number(entry.slice(prefix.length, prefix.length + 2));
      if (
        Number.isInteger(hour) &&
        hour >= CONFIG.fishingWindowStartHour &&
        hour <= CONFIG.fishingWindowEndHour
      ) {
        indices.push(i);
      }
    }
  }
  return indices;
}

/**
 * Computes the maximum across finite numeric values at the specified indices.
 * Returns null if all values are null, undefined, or non-finite. Never coerces null to 0.
 */
function maxFiniteAtIndices(
  series: ReadonlyArray<number | null> | undefined,
  indices: ReadonlyArray<number>
): number | null {
  if (!Array.isArray(series) || indices.length === 0) {
    return null;
  }
  let maxVal: number | null = null;
  for (const idx of indices) {
    const val = series[idx];
    if (typeof val === "number" && Number.isFinite(val)) {
      if (maxVal === null || val > maxVal) {
        maxVal = val;
      }
    }
  }
  return maxVal;
}

/**
 * Checks whether any WMO weather code at the specified indices falls in the thunderstorm range (95-99).
 */
function hasThunderstormAtIndices(
  weatherCodes: ReadonlyArray<number | null> | undefined,
  indices: ReadonlyArray<number>
): boolean {
  if (!Array.isArray(weatherCodes) || indices.length === 0) {
    return false;
  }
  const [minCode, maxCode] = CONFIG.safetyThresholds.doNotGoThunderstormCodeRange;
  for (const idx of indices) {
    const code = weatherCodes[idx];
    if (typeof code === "number" && Number.isFinite(code) && code >= minCode && code <= maxCode) {
      return true;
    }
  }
  return false;
}

/**
 * Validates that a date string has strict YYYY-MM-DD calendar format.
 */
function assertValidIsoDate(date: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new ToolError("invalid date: expected YYYY-MM-DD");
  }
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new ToolError("invalid date: expected valid calendar YYYY-MM-DD");
  }
}

/**
 * Validates latitude and longitude bounds.
 */
function assertValidCoordinates(lat: number, lon: number): void {
  if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new ToolError("invalid latitude");
  }
  if (typeof lon !== "number" || !Number.isFinite(lon) || lon < -180 || lon > 180) {
    throw new ToolError("invalid longitude");
  }
}

/**
 * Geocodes a place name strictly within India (country_code === "IN") via Open-Meteo Geocoding API.
 * Throws ToolError("place not found") when no Indian location matches.
 */
export async function geocodePlace(name: string): Promise<GeocodedPlace> {
  const startMs = Date.now();
  const trimmed = typeof name === "string" ? name.trim() : "";

  if (!trimmed) {
    const err = new ToolError("place not found");
    logFunctionCall({
      fn: "geocodePlace",
      args: { name },
      durationMs: Date.now() - startMs,
      error: err.message,
    });
    throw err;
  }

  const params = new URLSearchParams({
    name: trimmed,
    count: "10",
    language: "en",
    format: "json",
    countryCode: "IN",
  });
  const url = `${GEOCODING_API_URL}?${params.toString()}`;

  try {
    const data = await fetchJsonWithRetry<OpenMeteoGeocodingResponse>(url, "geocodePlace");
    const indianMatches = (data.results ?? []).filter(
      (item): item is OpenMeteoGeocodingItem & { name: string; latitude: number; longitude: number } =>
        item.country_code === "IN" &&
        typeof item.name === "string" &&
        typeof item.latitude === "number" &&
        Number.isFinite(item.latitude) &&
        typeof item.longitude === "number" &&
        Number.isFinite(item.longitude)
    );

    if (indianMatches.length === 0) {
      throw new ToolError("place not found");
    }

    const best = indianMatches[0];
    const result: GeocodedPlace = {
      name: best.name,
      lat: best.latitude,
      lon: best.longitude,
      latitude: best.latitude,
      longitude: best.longitude,
      admin1: typeof best.admin1 === "string" ? best.admin1 : null,
      country_code: "IN",
      timezone: typeof best.timezone === "string" ? best.timezone : null,
    };

    logFunctionCall({
      fn: "geocodePlace",
      args: { name: trimmed },
      output: result,
      durationMs: Date.now() - startMs,
    });

    return result;
  } catch (err: unknown) {
    logFunctionCall({
      fn: "geocodePlace",
      args: { name: trimmed },
      durationMs: Date.now() - startMs,
      error: formatError(err),
    });
    throw err;
  }
}

/**
 * Fetches morning (04:00-12:00 Asia/Kolkata) sea and wind conditions for a coordinate and date.
 * If marine wave_height data is null, retries up to 3 times shifting longitude 0.2° west each step.
 * Throws ToolError("no marine data") if wave data remains null. Never returns 0 for missing data.
 */
export async function getSeaConditions(
  lat: number,
  lon: number,
  date: string
): Promise<SeaConditions> {
  const startMs = Date.now();

  try {
    assertValidCoordinates(lat, lon);
    assertValidIsoDate(date);

    let resolvedWaveM: number | null = null;
    let resolvedSwellM: number | null = null;
    let resolvedWavePeriodS: number | null = null;
    let resolvedLon = lon;
    let resolvedShiftSteps = 0;
    let marineGridLat: number | null = null;
    let marineGridLon: number | null = null;

    const maxShiftSteps = CONFIG.marineWestShiftMaxRetries;

    for (let shiftStep = 0; shiftStep <= maxShiftSteps; shiftStep += 1) {
      const candidateLon = Number((lon - shiftStep * CONFIG.marineWestShiftDegrees).toFixed(6));
      const marineParams = new URLSearchParams({
        latitude: String(lat),
        longitude: String(candidateLon),
        hourly: "wave_height,wave_period,swell_wave_height",
        timezone: CONFIG.openMeteoTimezone,
        start_date: date,
        end_date: date,
      });
      const marineUrl = `${MARINE_API_URL}?${marineParams.toString()}`;
      const marineData = await fetchJsonWithRetry<OpenMeteoMarineResponse>(
        marineUrl,
        `getSeaConditions.marine(step=${shiftStep})`
      );

      const indices = getMorningWindowIndices(marineData.hourly?.time, date);
      const maxWave = maxFiniteAtIndices(marineData.hourly?.wave_height, indices);

      logFunctionCall({
        fn: "getSeaConditions.marineProbe",
        args: { lat, candidateLon, date, shiftStep },
        output: {
          morningSlotCount: indices.length,
          maxWave,
          marineGridLat: marineData.latitude ?? null,
          marineGridLon: marineData.longitude ?? null,
        },
      });

      if (maxWave !== null) {
        resolvedWaveM = maxWave;
        resolvedSwellM = maxFiniteAtIndices(marineData.hourly?.swell_wave_height, indices);
        resolvedWavePeriodS = maxFiniteAtIndices(marineData.hourly?.wave_period, indices);
        resolvedLon = candidateLon;
        resolvedShiftSteps = shiftStep;
        marineGridLat =
          typeof marineData.latitude === "number" && Number.isFinite(marineData.latitude)
            ? marineData.latitude
            : null;
        marineGridLon =
          typeof marineData.longitude === "number" && Number.isFinite(marineData.longitude)
            ? marineData.longitude
            : null;
        break;
      }
    }

    if (resolvedWaveM === null) {
      throw new ToolError("no marine data");
    }

    const forecastParams = new URLSearchParams({
      latitude: String(lat),
      longitude: String(resolvedLon),
      hourly: "wind_speed_10m,wind_gusts_10m,weather_code",
      wind_speed_unit: "kmh",
      timezone: CONFIG.openMeteoTimezone,
      start_date: date,
      end_date: date,
    });
    const forecastUrl = `${FORECAST_API_URL}?${forecastParams.toString()}`;
    const forecastData = await fetchJsonWithRetry<OpenMeteoForecastResponse>(
      forecastUrl,
      "getSeaConditions.forecast"
    );

    const forecastIndices = getMorningWindowIndices(forecastData.hourly?.time, date);
    const maxWindKmh = maxFiniteAtIndices(forecastData.hourly?.wind_speed_10m, forecastIndices);
    const maxGustKmh = maxFiniteAtIndices(forecastData.hourly?.wind_gusts_10m, forecastIndices);

    if (maxWindKmh === null || maxGustKmh === null) {
      throw new ToolError("no forecast data");
    }

    const thunderstorm = hasThunderstormAtIndices(
      forecastData.hourly?.weather_code,
      forecastIndices
    );

    const result: SeaConditions = {
      max_wave_m: resolvedWaveM,
      max_swell_m: resolvedSwellM,
      max_wave_period_s: resolvedWavePeriodS,
      max_gust_kmh: maxGustKmh,
      max_wind_kmh: maxWindKmh,
      thunderstorm,
      sea_point_shifted: resolvedShiftSteps > 0,
      sea_point_shift_steps: resolvedShiftSteps,
      coordinates_used: {
        lat,
        lon: resolvedLon,
        marine_grid_lat: marineGridLat,
        marine_grid_lon: marineGridLon,
      },
      requested_coordinates: {
        lat,
        lon,
      },
      date,
      hours_window: "04:00-12:00",
      timezone: "Asia/Kolkata",
      source: "Open-Meteo",
      fetched_at: new Date().toISOString(),
    };

    logFunctionCall({
      fn: "getSeaConditions",
      args: { lat, lon, date },
      output: result,
      durationMs: Date.now() - startMs,
    });

    return result;
  } catch (err: unknown) {
    logFunctionCall({
      fn: "getSeaConditions",
      args: { lat, lon, date },
      durationMs: Date.now() - startMs,
      error: formatError(err),
    });
    throw err;
  }
}

export interface PartialSeaConditions {
  readonly max_wave_m: null;
  readonly max_swell_m: null;
  readonly max_wave_period_s: null;
  readonly max_gust_kmh: number | null;
  readonly max_wind_kmh: number | null;
  readonly thunderstorm: boolean | null;
  readonly sea_point_shifted: boolean;
  readonly sea_point_shift_steps: number;
  readonly coordinates_used: CoordinatesUsed;
  readonly requested_coordinates: {
    readonly lat: number;
    readonly lon: number;
  };
  readonly date: string;
  readonly hours_window: "04:00-12:00";
  readonly timezone: "Asia/Kolkata";
  readonly source: "Open-Meteo";
  readonly fetched_at: string;
}

/**
 * Fetches morning (04:00-12:00 Asia/Kolkata) wind, gust, and thunderstorm forecast fields
 * when marine wave data remained null after all westward coordinate retries, preserving null
 * for missing marine fields so computeVerdict can still evaluate DO NOT GO wind/storm rules
 * or flag CAUTION ("insufficient marine data").
 */
export async function getForecastFallbackConditions(
  lat: number,
  lon: number,
  date: string
): Promise<PartialSeaConditions> {
  const startMs = Date.now();
  try {
    assertValidCoordinates(lat, lon);
    assertValidIsoDate(date);

    const shiftedLon = Number(
      (lon - CONFIG.marineWestShiftMaxRetries * CONFIG.marineWestShiftDegrees).toFixed(6)
    );
    const forecastParams = new URLSearchParams({
      latitude: String(lat),
      longitude: String(lon),
      hourly: "wind_speed_10m,wind_gusts_10m,weather_code",
      wind_speed_unit: "kmh",
      timezone: CONFIG.openMeteoTimezone,
      start_date: date,
      end_date: date,
    });
    const forecastUrl = `${FORECAST_API_URL}?${forecastParams.toString()}`;
    const forecastData = await fetchJsonWithRetry<OpenMeteoForecastResponse>(
      forecastUrl,
      "getForecastFallbackConditions.forecast"
    );

    const forecastIndices = getMorningWindowIndices(forecastData.hourly?.time, date);
    const maxWindKmh = maxFiniteAtIndices(forecastData.hourly?.wind_speed_10m, forecastIndices);
    const maxGustKmh = maxFiniteAtIndices(forecastData.hourly?.wind_gusts_10m, forecastIndices);
    const hasAnyWeatherCode =
      Array.isArray(forecastData.hourly?.weather_code) &&
      forecastIndices.some((idx) => typeof forecastData.hourly?.weather_code?.[idx] === "number");
    const thunderstorm = hasAnyWeatherCode
      ? hasThunderstormAtIndices(forecastData.hourly?.weather_code, forecastIndices)
      : null;

    const result: PartialSeaConditions = {
      max_wave_m: null,
      max_swell_m: null,
      max_wave_period_s: null,
      max_gust_kmh: maxGustKmh,
      max_wind_kmh: maxWindKmh,
      thunderstorm,
      sea_point_shifted: true,
      sea_point_shift_steps: CONFIG.marineWestShiftMaxRetries,
      coordinates_used: {
        lat,
        lon: shiftedLon,
        marine_grid_lat: null,
        marine_grid_lon: null,
      },
      requested_coordinates: {
        lat,
        lon,
      },
      date,
      hours_window: "04:00-12:00",
      timezone: "Asia/Kolkata",
      source: "Open-Meteo",
      fetched_at: new Date().toISOString(),
    };

    logFunctionCall({
      fn: "getForecastFallbackConditions",
      args: { lat, lon, date },
      output: result,
      durationMs: Date.now() - startMs,
    });

    return result;
  } catch (err: unknown) {
    logFunctionCall({
      fn: "getForecastFallbackConditions",
      args: { lat, lon, date },
      durationMs: Date.now() - startMs,
      error: formatError(err),
    });
    throw err;
  }
}

