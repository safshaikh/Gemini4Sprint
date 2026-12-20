/**
 * Central configuration module for ORCA / Tarang.
 * Holds all Gemini model identifiers (with environment variable overrides),
 * agent turn/retry/timeout caps, rate-limit and session limits, Open-Meteo settings,
 * marine coordinate fallback rules, supported languages, illustrative small-boat
 * safety thresholds, and fail-fast startup validation.
 */

export interface SafetyThresholds {
  /** Wave height (meters) above which verdict is DO NOT GO (illustrative, not official IMD). */
  readonly doNotGoMaxWaveM: number;
  /** Wind gust (km/h) above which verdict is DO NOT GO (illustrative, not official IMD). */
  readonly doNotGoMaxGustKmh: number;
  /** Inclusive WMO weather code range for thunderstorms triggering DO NOT GO (illustrative, not official IMD). */
  readonly doNotGoThunderstormCodeRange: readonly [number, number];
  /** Wave height (meters) above which verdict is CAUTION (illustrative, not official IMD). */
  readonly cautionMaxWaveM: number;
  /** Wind gust (km/h) above which verdict is CAUTION (illustrative, not official IMD). */
  readonly cautionMaxGustKmh: number;
}

export interface AppConfig {
  readonly port: number;
  readonly nodeEnv: string;
  readonly isProduction: boolean;
  readonly primaryModel: string;
  readonly fallbackModel: string;
  readonly lastResortModel: string;
  readonly modelChain: readonly string[];
  readonly thinkingLevel: "low" | "medium" | "high";
  readonly geminiTimeoutMs: number;
  readonly agentOverallTimeoutMs: number;
  readonly maxFallbackAttempts: number;
  readonly maxAgentTurns: number;
  readonly maxInputChars: number;
  readonly maxQuestionChars: number;
  readonly maxSessionTurns: number;
  readonly rateLimitWindowMs: number;
  readonly rateLimitMaxRequests: number;
  readonly openMeteoTimeoutMs: number;
  readonly openMeteoMaxRetries: number;
  readonly openMeteoTimezone: "Asia/Kolkata";
  readonly fishingWindowStartHour: number;
  readonly fishingWindowEndHour: number;
  readonly marineWestShiftDegrees: number;
  readonly marineWestShiftMaxRetries: number;
  readonly supportedLanguages: readonly ["English", "Hindi", "Marathi"];
  readonly safetyThresholds: SafetyThresholds;
}

/**
 * Reads a trimmed non-empty string from an environment variable or returns the fallback default.
 */
function readEnvString(envVarName: string, defaultValue: string): string {
  const raw = process.env[envVarName];
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim();
  }
  return defaultValue;
}

const primaryModel = readEnvString("GEMINI_PRIMARY_MODEL", "gemini-3.8-flash");
const fallbackModel = readEnvString("GEMINI_FALLBACK_MODEL", "gemini-4-neon");
const lastResortModel = readEnvString("GEMINI_LAST_RESORT_MODEL", "gemini-4-carbon");

/**
 * Illustrative small-boat marine safety thresholds for hackathon demonstration.
 * NOTE: These are illustrative thresholds ONLY and are NOT official India Meteorological
 * Department (IMD) or INCOIS operational advisories.
 * Rules (strict greater-than):
 * - DO NOT GO: max_wave_m > 2.5 m OR max_gust_kmh > 40 km/h OR thunderstorm (WMO code 95..99)
 * - CAUTION:   max_wave_m > 1.5 m OR max_gust_kmh > 30 km/h
 * - SAFE:      otherwise (provided all required marine/weather fields are present)
 */
export const ILLUSTRATIVE_SAFETY_THRESHOLDS: SafetyThresholds = {
  doNotGoMaxWaveM: 2.5,
  doNotGoMaxGustKmh: 40,
  doNotGoThunderstormCodeRange: [95, 99],
  cautionMaxWaveM: 1.5,
  cautionMaxGustKmh: 30,
};

export const CONFIG: AppConfig = {
  port: Number(process.env.PORT) || 3000,
  nodeEnv: process.env.NODE_ENV || "development",
  isProduction: process.env.NODE_ENV === "production",
  primaryModel,
  fallbackModel,
  lastResortModel,
  modelChain: [primaryModel, fallbackModel, lastResortModel],
  thinkingLevel: "low",
  geminiTimeoutMs: 25_000,
  agentOverallTimeoutMs: 25_000,
  maxFallbackAttempts: 2,
  maxAgentTurns: 4,
  maxInputChars: 2_000,
  maxQuestionChars: 300,
  maxSessionTurns: 10,
  rateLimitWindowMs: 60_000,
  rateLimitMaxRequests: 10,
  openMeteoTimeoutMs: 10_000,
  openMeteoMaxRetries: 1,
  openMeteoTimezone: "Asia/Kolkata",
  fishingWindowStartHour: 4,
  fishingWindowEndHour: 12,
  marineWestShiftDegrees: 0.2,
  marineWestShiftMaxRetries: 3,
  supportedLanguages: ["English", "Hindi", "Marathi"],
  safetyThresholds: ILLUSTRATIVE_SAFETY_THRESHOLDS,
};

/**
 * Returns the server-side Gemini API key from the environment, throwing if absent.
 * Never logs or exposes the secret value.
 */
export function getRequiredGeminiApiKey(): string {
  const key = process.env.GEMINI_API_KEY;
  if (typeof key !== "string" || key.trim().length === 0) {
    throw new Error(
      "FATAL: GEMINI_API_KEY environment variable is missing or empty. Refusing to start server."
    );
  }
  return key.trim();
}

/**
 * Validates required runtime configuration at server boot.
 * Terminates startup if GEMINI_API_KEY is missing.
 */
export function assertRequiredConfig(): void {
  getRequiredGeminiApiKey();
}
