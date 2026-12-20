/**
 * Deterministic marine safety verdict engine for ORCA / Tarang (Phase 3).
 * Implements computeVerdict(conditions) as a pure synchronous function with
 * zero network I/O and zero AI calls, applying illustrative thresholds from
 * server/config.ts (strict greater-than comparisons) and strict missing-data rules
 * that never coerce null, undefined, or NaN to 0.
 */

import { CONFIG } from "./config.ts";
import { logFunctionCall } from "./logger.ts";

export type SafetyVerdictLevel = "SAFE" | "CAUTION" | "DO NOT GO";

export interface VerdictInputConditions {
  readonly max_wave_m?: number | null;
  readonly max_swell_m?: number | null;
  readonly max_wave_period_s?: number | null;
  readonly max_gust_kmh?: number | null;
  readonly max_wind_kmh?: number | null;
  readonly thunderstorm?: boolean | null;
}

export interface VerdictDataUsed {
  readonly max_wave_m: number | null;
  readonly max_gust_kmh: number | null;
  readonly thunderstorm: boolean | null;
  readonly max_swell_m: number | null;
  readonly max_wind_kmh: number | null;
  readonly max_wave_period_s: number | null;
  readonly thresholds_applied: {
    readonly do_not_go_max_wave_m: number;
    readonly do_not_go_max_gust_kmh: number;
    readonly caution_max_wave_m: number;
    readonly caution_max_gust_kmh: number;
  };
}

export interface SafetyVerdictResult {
  readonly verdict: SafetyVerdictLevel;
  readonly reasons: readonly string[];
  readonly insufficient_data: boolean;
  readonly confidence: "model-forecast";
  readonly data_used: VerdictDataUsed;
}

/**
 * Checks whether an unknown value is a finite number (rejecting null, undefined, NaN, Infinity, and non-numbers).
 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Checks whether an unknown value is strictly a boolean.
 */
function isBooleanValue(value: unknown): value is boolean {
  return typeof value === "boolean";
}

/**
 * Normalizes an optional numeric input to a finite number or null without ever coercing missing values to 0.
 */
function normalizeOptionalNumber(value: unknown): number | null {
  return isFiniteNumber(value) ? value : null;
}

/**
 * Computes the deterministic safety verdict (SAFE / CAUTION / DO NOT GO) from sea and wind metrics.
 * Uses illustrative thresholds from CONFIG.safetyThresholds (not official IMD values):
 * - DO NOT GO if max_wave_m > 2.5 OR max_gust_kmh > 40 OR thunderstorm === true
 * - CAUTION if max_wave_m > 1.5 OR max_gust_kmh > 30
 * - SAFE otherwise
 * Evaluates all available fields first so DO NOT GO always wins; if no DO NOT GO rule fires and any
 * required field (max_wave_m, max_gust_kmh, thunderstorm) is missing/NaN, returns CAUTION with
 * insufficient_data: true and reason "insufficient marine data".
 */
export function computeVerdict(
  conditions: VerdictInputConditions | null | undefined
): SafetyVerdictResult {
  const startMs = Date.now();

  // Illustrative thresholds from central config (not official IMD / INCOIS thresholds).
  const thresholds = CONFIG.safetyThresholds;

  const waveM = normalizeOptionalNumber(conditions?.max_wave_m);
  const gustKmh = normalizeOptionalNumber(conditions?.max_gust_kmh);
  const thunderstorm = isBooleanValue(conditions?.thunderstorm) ? conditions.thunderstorm : null;

  const swellM = normalizeOptionalNumber(conditions?.max_swell_m);
  const windKmh = normalizeOptionalNumber(conditions?.max_wind_kmh);
  const wavePeriodS = normalizeOptionalNumber(conditions?.max_wave_period_s);

  const insufficientData = waveM === null || gustKmh === null || thunderstorm === null;

  const doNotGoReasons: string[] = [];
  const cautionReasons: string[] = [];

  // Evaluate wave height rules if waveM is available (strict greater-than).
  if (waveM !== null) {
    if (waveM > thresholds.doNotGoMaxWaveM) {
      doNotGoReasons.push(
        `max_wave_m (${waveM} m) > ${thresholds.doNotGoMaxWaveM} m DO NOT GO threshold`
      );
    } else if (waveM > thresholds.cautionMaxWaveM) {
      cautionReasons.push(
        `max_wave_m (${waveM} m) > ${thresholds.cautionMaxWaveM} m CAUTION threshold`
      );
    }
  }

  // Evaluate wind gust rules if gustKmh is available (strict greater-than).
  if (gustKmh !== null) {
    if (gustKmh > thresholds.doNotGoMaxGustKmh) {
      doNotGoReasons.push(
        `max_gust_kmh (${gustKmh} km/h) > ${thresholds.doNotGoMaxGustKmh} km/h DO NOT GO threshold`
      );
    } else if (gustKmh > thresholds.cautionMaxGustKmh) {
      cautionReasons.push(
        `max_gust_kmh (${gustKmh} km/h) > ${thresholds.cautionMaxGustKmh} km/h CAUTION threshold`
      );
    }
  }

  // Evaluate thunderstorm rule if thunderstorm boolean is available.
  if (thunderstorm === true) {
    const [minCode, maxCode] = thresholds.doNotGoThunderstormCodeRange;
    doNotGoReasons.push(
      `thunderstorm (${thunderstorm}) === true (WMO code ${minCode}-${maxCode} DO NOT GO threshold)`
    );
  }

  let verdict: SafetyVerdictLevel;
  let reasons: string[];

  if (doNotGoReasons.length > 0) {
    verdict = "DO NOT GO";
    reasons = [...doNotGoReasons, ...cautionReasons];
  } else if (insufficientData) {
    verdict = "CAUTION";
    reasons = [...cautionReasons, "insufficient marine data"];
  } else if (cautionReasons.length > 0) {
    verdict = "CAUTION";
    reasons = [...cautionReasons];
  } else {
    verdict = "SAFE";
    reasons = [];
  }

  const result: SafetyVerdictResult = {
    verdict,
    reasons,
    insufficient_data: insufficientData,
    confidence: "model-forecast",
    data_used: {
      max_wave_m: waveM,
      max_gust_kmh: gustKmh,
      thunderstorm,
      max_swell_m: swellM,
      max_wind_kmh: windKmh,
      max_wave_period_s: wavePeriodS,
      thresholds_applied: {
        do_not_go_max_wave_m: thresholds.doNotGoMaxWaveM,
        do_not_go_max_gust_kmh: thresholds.doNotGoMaxGustKmh,
        caution_max_wave_m: thresholds.cautionMaxWaveM,
        caution_max_gust_kmh: thresholds.cautionMaxGustKmh,
      },
    },
  };

  logFunctionCall({
    fn: "computeVerdict",
    args: { conditions: conditions ?? null },
    output: result,
    durationMs: Date.now() - startMs,
  });

  return result;
}
