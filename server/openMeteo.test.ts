/**
 * Real-API Vitest integration test suite for server/openMeteo.ts (Phase 2).
 * Exercises geocodePlace and getSeaConditions against live Open-Meteo endpoints
 * for Ratnagiri, Mumbai, and Chennai, as well as India-only place filtering,
 * westward 0.2-degree sea-point coordinate shifting, and ToolError("no marine data").
 */

import { describe, expect, it } from "vitest";
import { geocodePlace, getSeaConditions, ToolError } from "./openMeteo.ts";

/**
 * Computes tomorrow's calendar date in Asia/Kolkata (YYYY-MM-DD) for live forecast queries.
 */
function getTomorrowKolkataDate(): string {
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(tomorrow);
}

describe("Open-Meteo live integration (Phase 2)", () => {
  const targetDate = getTomorrowKolkataDate();

  it.each(["Ratnagiri", "Mumbai", "Chennai"])(
    "geocodes %s in India and fetches morning sea + wind conditions",
    async (city) => {
      const place = await geocodePlace(city);
      expect(place.country_code).toBe("IN");
      expect(place.name.toLowerCase()).toContain(city.toLowerCase());
      expect(Number.isFinite(place.lat)).toBe(true);
      expect(Number.isFinite(place.lon)).toBe(true);

      const sea = await getSeaConditions(place.lat, place.lon, targetDate);
      expect(sea.source).toBe("Open-Meteo");
      expect(sea.date).toBe(targetDate);
      expect(sea.timezone).toBe("Asia/Kolkata");
      expect(sea.hours_window).toBe("04:00-12:00");
      expect(typeof sea.max_wave_m).toBe("number");
      expect(sea.max_wave_m).toBeGreaterThan(0);
      if (sea.max_swell_m !== null) {
        expect(sea.max_swell_m).toBeGreaterThanOrEqual(0);
      }
      expect(typeof sea.max_wind_kmh).toBe("number");
      expect(sea.max_wind_kmh).toBeGreaterThanOrEqual(0);
      expect(typeof sea.max_gust_kmh).toBe("number");
      expect(sea.max_gust_kmh).toBeGreaterThanOrEqual(sea.max_wind_kmh);
      expect(typeof sea.thunderstorm).toBe("boolean");
      expect(typeof sea.sea_point_shifted).toBe("boolean");
      expect(Number.isFinite(sea.coordinates_used.lat)).toBe(true);
      expect(Number.isFinite(sea.coordinates_used.lon)).toBe(true);
      expect(Number.isNaN(Date.parse(sea.fetched_at))).toBe(false);
    },
    30_000
  );

  it(
    'throws ToolError("place not found") for non-Indian or nonexistent locations',
    async () => {
      await expect(geocodePlace("London")).rejects.toThrowError(new ToolError("place not found"));
      await expect(geocodePlace("zzzz_nonexistent_indian_harbor_999")).rejects.toThrowError(
        new ToolError("place not found")
      );
    },
    20_000
  );

  it(
    "shifts longitude 0.2 degrees west when nearshore/inland point initially has null wave data",
    async () => {
      const sea = await getSeaConditions(17.0, 73.55, targetDate);
      expect(sea.sea_point_shifted).toBe(true);
      expect(sea.sea_point_shift_steps).toBeGreaterThanOrEqual(1);
      expect(sea.sea_point_shift_steps).toBeLessThanOrEqual(3);
      expect(sea.coordinates_used.lat).toBe(17.0);
      expect(sea.coordinates_used.lon).toBeCloseTo(
        73.55 - sea.sea_point_shift_steps * 0.2,
        5
      );
      expect(sea.max_wave_m).toBeGreaterThan(0);
    },
    30_000
  );

  it(
    'throws ToolError("no marine data") for deep inland coordinates instead of returning 0',
    async () => {
      await expect(getSeaConditions(28.6139, 77.209, targetDate)).rejects.toThrowError(
        new ToolError("no marine data")
      );
    },
    30_000
  );
});
