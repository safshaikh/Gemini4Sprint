/**
 * Phase 1 Gemini connectivity endpoint feature for ORCA / Tarang (POST /api/ping-gemini).
 * Validates incoming { text } payloads, invokes the real Gemini API through the fallback wrapper,
 * and returns { reply, modelUsed, fallbackTriggered }.
 */

import type { Request, Response } from "express";
import { CONFIG } from "./config.ts";
import { pingGemini } from "./geminiClient.ts";
import { logFunctionCall } from "./logger.ts";

/**
 * Express route handler for POST /api/ping-gemini.
 * Accepts JSON { text: string } and responds with { reply, modelUsed, fallbackTriggered }.
 */
export async function handlePingGemini(req: Request, res: Response): Promise<void> {
  const startMs = Date.now();
  const rawText: unknown = req.body?.text;
  const text = typeof rawText === "string" ? rawText.trim() : "";

  if (!text) {
    const errorPayload = { error: 'Request body must include a non-empty "text" string.' };
    logFunctionCall({
      fn: "handlePingGemini",
      args: { rawBodyKeys: req.body && typeof req.body === "object" ? Object.keys(req.body) : [] },
      output: errorPayload,
      durationMs: Date.now() - startMs,
      error: errorPayload.error,
    });
    res.status(400).json(errorPayload);
    return;
  }

  if (text.length > CONFIG.maxInputChars) {
    const errorPayload = {
      error: `Input "text" exceeds maximum allowed length of ${CONFIG.maxInputChars} characters.`,
    };
    logFunctionCall({
      fn: "handlePingGemini",
      args: { textLength: text.length },
      output: errorPayload,
      durationMs: Date.now() - startMs,
      error: errorPayload.error,
    });
    res.status(400).json(errorPayload);
    return;
  }

  try {
    const result = await pingGemini(text);
    logFunctionCall({
      fn: "handlePingGemini",
      args: { text },
      output: result,
      durationMs: Date.now() - startMs,
    });
    res.status(200).json(result);
  } catch (err: unknown) {
    const status =
      typeof err === "object" &&
      err !== null &&
      "status" in err &&
      typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 502;
    const httpStatus = status >= 400 && status < 600 ? status : 502;
    const message =
      httpStatus === 401 || httpStatus === 403
        ? "Gemini API authentication failed. Check GEMINI_API_KEY in Settings > Secrets."
        : httpStatus === 429
          ? "Gemini API rate limit exceeded across all configured models."
          : err instanceof Error
            ? err.message
            : "Gemini API call failed.";

    logFunctionCall({
      fn: "handlePingGemini",
      args: { text },
      durationMs: Date.now() - startMs,
      error: message,
    });

    res.status(httpStatus).json({ error: message });
  }
}
