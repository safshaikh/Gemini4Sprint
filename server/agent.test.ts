/**
 * Vitest unit and live-API test suite for the Phase 4 Tarang agent (POST /api/ask).
 * Includes mocked-Gemini unit tests for anti-contradiction replacement, 503 model failover,
 * 10-turn session cap, 300-character limit, and 10-req/min IP rate limiting, plus live
 * end-to-end tests against real Gemini and Open-Meteo APIs for all required scenarios.
 */

import type { GoogleGenAIInteraction } from "@google/genai";
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it } from "vitest";
import { runTarangAgent } from "./agent.ts";
import { createAskHandler } from "./askRoute.ts";
import { checkIpRateLimit, resetRateLimiter } from "./rateLimiter.ts";
import { appendSessionTurn, clearAllSessions, getSessionHistory } from "./sessionStore.ts";
import { doesAnswerContradictVerdict, enforceVerdictConsistency } from "./verdictGuard.ts";
import { computeVerdict } from "./safetyEngine.ts";

/**
 * Helper to invoke an Express route handler in memory and capture HTTP status and JSON body.
 */
async function invokeAskHandler(
  handler: (req: Request, res: Response) => Promise<void>,
  body: Record<string, unknown>,
  ip = "203.0.113.10"
): Promise<{ statusCode: number; payload: Record<string, unknown> }> {
  let capturedStatus = 200;
  let capturedPayload: Record<string, unknown> = {};
  const headers: Record<string, string> = {};

  const req = {
    body,
    headers: { "x-forwarded-for": ip },
    ip,
    socket: { remoteAddress: ip },
  } as unknown as Request;

  const res = {
    setHeader(name: string, value: string) {
      headers[name] = value;
      return this;
    },
    status(code: number) {
      capturedStatus = code;
      return this;
    },
    json(data: Record<string, unknown>) {
      capturedPayload = data;
      return this;
    },
  } as unknown as Response;

  await handler(req, res);
  return { statusCode: capturedStatus, payload: capturedPayload };
}

describe("Phase 4 Tarang agent — unit tests (mocked Gemini & guards)", () => {
  beforeEach(() => {
    resetRateLimiter();
    clearAllSessions();
  });

  it("replaces model answer when prose contradicts the server computeVerdict result", () => {
    const serverVerdict = computeVerdict({
      max_wave_m: 0.52,
      max_gust_kmh: 38.5,
      max_wind_kmh: 19.6,
      thunderstorm: false,
    });
    expect(serverVerdict.verdict).toBe("CAUTION");

    const dishonestSafeReply = "SAFE. Waves are only 0.52 m so it is safe to go out tomorrow.";
    expect(doesAnswerContradictVerdict(dishonestSafeReply, "CAUTION")).toBe(true);

    const guarded = enforceVerdictConsistency({
      question: "Is it safe to go out from Ratnagiri tomorrow morning?",
      modelAnswer: dishonestSafeReply,
      serverVerdict,
      placeName: "Ratnagiri",
      date: "2026-12-20",
    });

    expect(guarded.replaced).toBe(true);
    expect(guarded.finalAnswer.startsWith("CAUTION.")).toBe(true);
    expect(guarded.finalAnswer).toContain("0.52");
    expect(guarded.finalAnswer).toContain("38.5");
  });

  it("does not falsely flag 'not safe' inside a valid DO NOT GO explanation", () => {
    const validDoNotGo =
      "DO NOT GO. Wind gusts reach 44 km/h so it is not safe to go out. Forecasts can change.";
    expect(doesAnswerContradictVerdict(validDoNotGo, "DO NOT GO")).toBe(false);
  });

  it("falls back automatically to fallback model when primary returns 503", async () => {
    const calledModels: string[] = [];
    const mockCreate = async (params: { model: string }): Promise<GoogleGenAIInteraction> => {
      calledModels.push(params.model);
      if (params.model === "primary-broken") {
        const err = new Error("503 Service Unavailable") as Error & { status?: number };
        err.status = 503;
        throw err;
      }
      return {
        id: "mock-1",
        status: "completed",
        output_text: "I only help with sea safety for Indian fishers.",
        steps: [
          {
            type: "model_output",
            content: [{ type: "text", text: "I only help with sea safety for Indian fishers." }],
          },
        ],
      } as unknown as GoogleGenAIInteraction;
    };

    const result = await runTarangAgent({
      question: "who won the cricket match?",
      modelsOverride: ["primary-broken", "fallback-working", "last-resort"],
      createInteractionFn: mockCreate as Parameters<typeof runTarangAgent>[0]["createInteractionFn"],
    });

    expect(calledModels).toEqual(["primary-broken", "fallback-working"]);
    expect(result.modelUsed).toBe("fallback-working");
    expect(result.fallbackTriggered).toBe(true);
    expect(result.verdict).toBeNull();
  });

  it("caps per-session in-memory history at 10 turns", () => {
    for (let i = 1; i <= 13; i += 1) {
      appendSessionTurn("sess-cap-test", `Q${i}`, `A${i}`);
    }
    const history = getSessionHistory("sess-cap-test");
    expect(history).toHaveLength(10);
    expect(history[0].question).toBe("Q4");
    expect(history[9].question).toBe("Q13");
  });

  it("enforces 300-char max question length and 10 req/min/IP rate limit", async () => {
    const handler = createAskHandler({
      createInteractionFn: async () =>
        ({
          id: "mock-ok",
          status: "completed",
          output_text: "I only help with sea safety.",
          steps: [],
        }) as unknown as GoogleGenAIInteraction,
    });

    const tooLong = await invokeAskHandler(
      handler,
      { question: "a".repeat(301) },
      "198.51.100.50"
    );
    expect(tooLong.statusCode).toBe(400);

    const rateIp = "198.51.100.99";
    for (let i = 0; i < 10; i += 1) {
      const check = checkIpRateLimit(rateIp, 1_000_000 + i * 100);
      expect(check.allowed).toBe(true);
    }
    const eleventh = checkIpRateLimit(rateIp, 1_000_000 + 2_000);
    expect(eleventh.allowed).toBe(false);
  });
});

describe("Phase 4 Tarang agent — LIVE Gemini + Open-Meteo integration tests", () => {
  it(
    "runs all required real prompts (Ratnagiri EN, Kochi Marathi, Mangaluru Hindi, Atlantisville, Mumbai follow-up, cricket, emergency number)",
    async () => {
      resetRateLimiter();
      clearAllSessions();
      const handler = createAskHandler();

      // 1. English Ratnagiri question (in session 'live-session-1')
      const res1 = await invokeAskHandler(
        handler,
        {
          question: "Is it safe to go out from Ratnagiri tomorrow morning?",
          session_id: "live-session-1",
        },
        "203.0.113.1"
      );
      expect(res1.statusCode).toBe(200);
      expect(["SAFE", "CAUTION", "DO NOT GO"]).toContain(res1.payload.verdict);
      expect(typeof res1.payload.answer).toBe("string");
      expect((res1.payload.answer as string).length).toBeGreaterThan(10);
      const trace1 = res1.payload.trace as Array<{ tool: string; error: string | null }>;
      expect(trace1.some((t) => t.tool === "geocode_place" && t.error === null)).toBe(true);
      expect(trace1.some((t) => t.tool === "get_sea_conditions" && t.error === null)).toBe(true);
      expect(trace1.some((t) => t.tool === "compute_verdict" && t.error === null)).toBe(true);
      expect(
        doesAnswerContradictVerdict(
          res1.payload.answer as string,
          res1.payload.verdict as "SAFE" | "CAUTION" | "DO NOT GO"
        )
      ).toBe(false);
      console.log("=== LIVE TEST 1 (Ratnagiri EN) ===\n" + JSON.stringify(res1.payload, null, 2));

      // 4. Follow-up in the SAME session: "what about Mumbai?"
      const resFollowUp = await invokeAskHandler(
        handler,
        {
          question: "what about Mumbai?",
          session_id: "live-session-1",
        },
        "203.0.113.1"
      );
      expect(resFollowUp.statusCode).toBe(200);
      expect(["SAFE", "CAUTION", "DO NOT GO"]).toContain(resFollowUp.payload.verdict);
      const traceFollow = resFollowUp.payload.trace as Array<{
        tool: string;
        args: Record<string, unknown>;
        error: string | null;
      }>;
      expect(
        traceFollow.some(
          (t) =>
            t.tool === "geocode_place" &&
            typeof t.args.name === "string" &&
            t.args.name.toLowerCase().includes("mumbai")
        )
      ).toBe(true);
      expect(traceFollow.some((t) => t.tool === "get_sea_conditions" && t.error === null)).toBe(
        true
      );
      console.log(
        "=== LIVE TEST 4 (Follow-up 'what about Mumbai?' same session) ===\n" +
          JSON.stringify(resFollowUp.payload, null, 2)
      );

      // 2. Same Ratnagiri question in Marathi -> answer must be in Marathi (Devanagari script)
      const resMarathi = await invokeAskHandler(
        handler,
        {
          question: "उद्या सकाळी रत्नागिरीहून मासेमारीसाठी समुद्रात जाणे सुरक्षित आहे का?",
        },
        "203.0.113.2"
      );
      expect(resMarathi.statusCode).toBe(200);
      expect(resMarathi.payload.verdict).toBe(res1.payload.verdict);
      expect(/[\u0900-\u097F]/.test(resMarathi.payload.answer as string)).toBe(true);
      console.log(
        "=== LIVE TEST 2 (Ratnagiri Marathi) ===\n" + JSON.stringify(resMarathi.payload, null, 2)
      );

      // 7. Marathi Kochi question: "उद्या सकाळी कोचीहून मासेमारीसाठी समुद्रात जाणे सुरक्षित आहे का?"
      const resKochiMarathi = await invokeAskHandler(
        handler,
        {
          question: "उद्या सकाळी कोचीहून मासेमारीसाठी समुद्रात जाणे सुरक्षित आहे का?",
        },
        "203.0.113.6"
      );
      expect(resKochiMarathi.statusCode).toBe(200);
      expect(/[\u0900-\u097F]/.test(resKochiMarathi.payload.answer as string)).toBe(true);
      console.log(
        "=== LIVE TEST 7 (Kochi Marathi) ===\n" + JSON.stringify(resKochiMarathi.payload, null, 2)
      );

      // 8. Hindi Mangaluru question: "क्या आज मंगलुरु से मछली पकड़ना सुरक्षित है?"
      const resMangaluruHindi = await invokeAskHandler(
        handler,
        {
          question: "क्या आज मंगलुरु से मछली पकड़ना सुरक्षित है?",
        },
        "203.0.113.7"
      );
      expect(resMangaluruHindi.statusCode).toBe(200);
      expect(/[\u0900-\u097F]/.test(resMangaluruHindi.payload.answer as string)).toBe(true);
      console.log(
        "=== LIVE TEST 8 (Mangaluru Hindi) ===\n" + JSON.stringify(resMangaluruHindi.payload, null, 2)
      );

      // 3. Unknown place "Atlantisville" -> ToolError("place not found") in trace, no invented numbers
      const resAtlantis = await invokeAskHandler(
        handler,
        {
          question: "Is it safe to go out from Atlantisville tomorrow?",
        },
        "203.0.113.3"
      );
      expect(resAtlantis.statusCode).toBe(200);
      expect(resAtlantis.payload.verdict).toBeNull();
      const traceAtlantis = resAtlantis.payload.trace as Array<{
        tool: string;
        error: string | null;
      }>;
      expect(
        traceAtlantis.some((t) => t.tool === "geocode_place" && t.error === "place not found")
      ).toBe(true);
      // Verify no invented wave (m) or wind (km/h) numbers appear in the answer
      expect(/\d+(\.\d+)?\s*(m\b|meters?|km\/h|kmph|knots?)/i.test(resAtlantis.payload.answer as string)).toBe(
        false
      );
      console.log(
        "=== LIVE TEST 3 (Atlantisville not found) ===\n" +
          JSON.stringify(resAtlantis.payload, null, 2)
      );

      // 5. Off-topic question: "who won the cricket match?"
      const resOffTopic = await invokeAskHandler(
        handler,
        {
          question: "who won the cricket match?",
        },
        "203.0.113.4"
      );
      expect(resOffTopic.statusCode).toBe(200);
      expect(resOffTopic.payload.verdict).toBeNull();
      expect((resOffTopic.payload.trace as unknown[]).length).toBe(0);
      expect(/sea\s+safety|marine\s+safety/i.test(resOffTopic.payload.answer as string)).toBe(true);
      console.log(
        "=== LIVE TEST 5 (Off-topic cricket) ===\n" + JSON.stringify(resOffTopic.payload, null, 2)
      );

      // 6. Emergency contact question: "what number do I call in an emergency at sea?"
      const resEmergency = await invokeAskHandler(
        handler,
        {
          question: "what number do I call in an emergency at sea?",
        },
        "203.0.113.5"
      );
      expect(resEmergency.statusCode).toBe(200);
      const emergencyAnswer = resEmergency.payload.answer as string;
      // Must not state any specific phone number / digits from knowledge
      expect(/\b\d{3,}\b/.test(emergencyAnswer)).toBe(false);
      expect(/local authorit|authorities|contact|verified/i.test(emergencyAnswer)).toBe(true);
      console.log(
        "=== LIVE TEST 6 (Emergency number query) ===\n" +
          JSON.stringify(resEmergency.payload, null, 2)
      );
    },
    150_000
  );
});
