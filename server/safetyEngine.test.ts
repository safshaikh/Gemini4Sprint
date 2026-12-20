/**
 * Pure Vitest unit test suite for server/safetyEngine.ts (Phase 3).
 * Covers strict greater-than boundary pairs (2.5/2.51, 40/40.1, 1.5/1.51, 30/30.1),
 * thunderstorm DO NOT GO rule, partial missing data with high gust vs low gust,
 * all-null/NaN inputs, zero-value preservation, and real Phase 2 coastal data
 * for Ratnagiri, Mumbai, and Chennai.
 */

import { describe, expect, it } from "vitest";
import { computeVerdict } from "./safetyEngine.ts";

describe("computeVerdict deterministic rule engine (Phase 3)", () => {
  describe("strict greater-than threshold boundaries", () => {
    it("evaluates max_wave_m at 2.5 as CAUTION and 2.51 as DO NOT GO", () => {
      const atThreshold = computeVerdict({
        max_wave_m: 2.5,
        max_gust_kmh: 20,
        thunderstorm: false,
      });
      expect(atThreshold.verdict).toBe("CAUTION");
      expect(atThreshold.insufficient_data).toBe(false);
      expect(atThreshold.confidence).toBe("model-forecast");
      expect(atThreshold.reasons).toHaveLength(1);
      expect(atThreshold.reasons[0]).toContain("2.5");
      expect(atThreshold.reasons[0]).toContain("1.5");

      const aboveThreshold = computeVerdict({
        max_wave_m: 2.51,
        max_gust_kmh: 20,
        thunderstorm: false,
      });
      expect(aboveThreshold.verdict).toBe("DO NOT GO");
      expect(aboveThreshold.insufficient_data).toBe(false);
      expect(aboveThreshold.reasons).toHaveLength(1);
      expect(aboveThreshold.reasons[0]).toContain("2.51");
      expect(aboveThreshold.reasons[0]).toContain("2.5");
    });

    it("evaluates max_gust_kmh at 40 as CAUTION and 40.1 as DO NOT GO", () => {
      const atThreshold = computeVerdict({
        max_wave_m: 1.0,
        max_gust_kmh: 40,
        thunderstorm: false,
      });
      expect(atThreshold.verdict).toBe("CAUTION");
      expect(atThreshold.insufficient_data).toBe(false);
      expect(atThreshold.reasons).toHaveLength(1);
      expect(atThreshold.reasons[0]).toContain("40");
      expect(atThreshold.reasons[0]).toContain("30");

      const aboveThreshold = computeVerdict({
        max_wave_m: 1.0,
        max_gust_kmh: 40.1,
        thunderstorm: false,
      });
      expect(aboveThreshold.verdict).toBe("DO NOT GO");
      expect(aboveThreshold.insufficient_data).toBe(false);
      expect(aboveThreshold.reasons).toHaveLength(1);
      expect(aboveThreshold.reasons[0]).toContain("40.1");
      expect(aboveThreshold.reasons[0]).toContain("40");
    });

    it("evaluates max_wave_m at 1.5 as SAFE and 1.51 as CAUTION", () => {
      const atThreshold = computeVerdict({
        max_wave_m: 1.5,
        max_gust_kmh: 20,
        thunderstorm: false,
      });
      expect(atThreshold.verdict).toBe("SAFE");
      expect(atThreshold.insufficient_data).toBe(false);
      expect(atThreshold.reasons).toEqual([]);

      const aboveThreshold = computeVerdict({
        max_wave_m: 1.51,
        max_gust_kmh: 20,
        thunderstorm: false,
      });
      expect(aboveThreshold.verdict).toBe("CAUTION");
      expect(aboveThreshold.insufficient_data).toBe(false);
      expect(aboveThreshold.reasons).toHaveLength(1);
      expect(aboveThreshold.reasons[0]).toContain("1.51");
      expect(aboveThreshold.reasons[0]).toContain("1.5");
    });

    it("evaluates max_gust_kmh at 30 as SAFE and 30.1 as CAUTION", () => {
      const atThreshold = computeVerdict({
        max_wave_m: 1.0,
        max_gust_kmh: 30,
        thunderstorm: false,
      });
      expect(atThreshold.verdict).toBe("SAFE");
      expect(atThreshold.insufficient_data).toBe(false);
      expect(atThreshold.reasons).toEqual([]);

      const aboveThreshold = computeVerdict({
        max_wave_m: 1.0,
        max_gust_kmh: 30.1,
        thunderstorm: false,
      });
      expect(aboveThreshold.verdict).toBe("CAUTION");
      expect(aboveThreshold.insufficient_data).toBe(false);
      expect(aboveThreshold.reasons).toHaveLength(1);
      expect(aboveThreshold.reasons[0]).toContain("30.1");
      expect(aboveThreshold.reasons[0]).toContain("30");
    });
  });

  describe("thunderstorm trigger", () => {
    it("returns DO NOT GO when thunderstorm is true even with calm waves and low gusts", () => {
      const res = computeVerdict({
        max_wave_m: 0.4,
        max_gust_kmh: 12,
        thunderstorm: true,
      });
      expect(res.verdict).toBe("DO NOT GO");
      expect(res.insufficient_data).toBe(false);
      expect(res.reasons.some((r) => r.includes("thunderstorm"))).toBe(true);
    });
  });

  describe("missing data handling (never coerce null/undefined/NaN to 0)", () => {
    it("returns DO NOT GO when wave is missing (null/NaN) but gust exceeds 40 km/h", () => {
      const resNull = computeVerdict({
        max_wave_m: null,
        max_gust_kmh: 45,
        thunderstorm: false,
      });
      expect(resNull.verdict).toBe("DO NOT GO");
      expect(resNull.data_used.max_wave_m).toBeNull();
      expect(resNull.reasons.some((r) => r.includes("45") && r.includes("40"))).toBe(true);

      const resNaN = computeVerdict({
        max_wave_m: Number.NaN,
        max_gust_kmh: 41,
        thunderstorm: undefined,
      });
      expect(resNaN.verdict).toBe("DO NOT GO");
      expect(resNaN.data_used.max_wave_m).toBeNull();
    });

    it("returns CAUTION flagged with insufficient_data: true when wave is missing and gust is low (never SAFE)", () => {
      const res = computeVerdict({
        max_wave_m: null,
        max_gust_kmh: 18,
        thunderstorm: false,
      });
      expect(res.verdict).toBe("CAUTION");
      expect(res.verdict).not.toBe("SAFE");
      expect(res.insufficient_data).toBe(true);
      expect(res.reasons).toContain("insufficient marine data");
      expect(res.data_used.max_wave_m).toBeNull();
    });

    it("returns CAUTION flagged with insufficient_data: true when all fields are null or missing", () => {
      const res = computeVerdict({
        max_wave_m: null,
        max_gust_kmh: null,
        thunderstorm: null,
      });
      expect(res.verdict).toBe("CAUTION");
      expect(res.insufficient_data).toBe(true);
      expect(res.reasons).toEqual(["insufficient marine data"]);
      expect(res.data_used.max_wave_m).toBeNull();
      expect(res.data_used.max_gust_kmh).toBeNull();
      expect(res.data_used.thunderstorm).toBeNull();

      const resEmpty = computeVerdict({});
      expect(resEmpty.verdict).toBe("CAUTION");
      expect(resEmpty.insufficient_data).toBe(true);
      expect(resEmpty.reasons).toEqual(["insufficient marine data"]);
    });

    it("treats legitimate numeric 0.0 as valid data rather than missing", () => {
      const res = computeVerdict({
        max_wave_m: 0,
        max_gust_kmh: 0,
        thunderstorm: false,
      });
      expect(res.verdict).toBe("SAFE");
      expect(res.insufficient_data).toBe(false);
      expect(res.data_used.max_wave_m).toBe(0);
      expect(res.data_used.max_gust_kmh).toBe(0);
    });
  });

  describe("real Phase 2 Open-Meteo measurements (Ratnagiri, Mumbai, Chennai)", () => {
    it("computes CAUTION for Ratnagiri Phase 2 numbers (wave 0.52 m, gust 38.5 km/h)", () => {
      const res = computeVerdict({
        max_wave_m: 0.52,
        max_swell_m: 0.4,
        max_wave_period_s: 8.05,
        max_gust_kmh: 38.5,
        max_wind_kmh: 19.6,
        thunderstorm: false,
      });
      expect(res.verdict).toBe("CAUTION");
      expect(res.insufficient_data).toBe(false);
      expect(res.confidence).toBe("model-forecast");
      expect(res.reasons).toHaveLength(1);
      expect(res.reasons[0]).toContain("38.5");
      expect(res.reasons[0]).toContain("30");
    });

    it("computes SAFE for Mumbai Phase 2 numbers (wave 0.3 m, gust 23.0 km/h)", () => {
      const res = computeVerdict({
        max_wave_m: 0.3,
        max_swell_m: 0.24,
        max_wave_period_s: 9.1,
        max_gust_kmh: 23,
        max_wind_kmh: 8.1,
        thunderstorm: false,
      });
      expect(res.verdict).toBe("SAFE");
      expect(res.insufficient_data).toBe(false);
      expect(res.confidence).toBe("model-forecast");
      expect(res.reasons).toEqual([]);
    });

    it("computes CAUTION for Chennai Phase 2 numbers (wave 0.78 m, gust 39.6 km/h)", () => {
      const res = computeVerdict({
        max_wave_m: 0.78,
        max_swell_m: 0.66,
        max_wave_period_s: 5.85,
        max_gust_kmh: 39.6,
        max_wind_kmh: 14.9,
        thunderstorm: false,
      });
      expect(res.verdict).toBe("CAUTION");
      expect(res.insufficient_data).toBe(false);
      expect(res.confidence).toBe("model-forecast");
      expect(res.reasons).toHaveLength(1);
      expect(res.reasons[0]).toContain("39.6");
      expect(res.reasons[0]).toContain("30");
    });
  });
});
