/**
 * Phase 4 primary agent endpoint feature for ORCA / Tarang (POST /api/ask).
 * Enforces the 10-requests-per-minute-per-IP rate limit and 300-character question limit,
 * invokes runTarangAgent, and translates upstream Gemini 429/503/timeout failures into
 * friendly JSON error responses.
 */

import type { Request, Response } from "express";
import { runTarangAgent } from "./agent.ts";
import type { CreateModelInteractionFn } from "./agent.ts";
import { CONFIG } from "./config.ts";
import { logFunctionCall } from "./logger.ts";
import { checkIpRateLimit, extractClientIp } from "./rateLimiter.ts";

/**
 * Maps an upstream Gemini or timeout error into an HTTP status code and friendly user message.
 */
function toFriendlyAgentError(err: unknown): {
  readonly statusCode: number;
  readonly error: string;
} {
  const status =
    typeof err === "object" &&
    err !== null &&
    "status" in err &&
    typeof (err as { status?: unknown }).status === "number"
      ? (err as { status: number }).status
      : undefined;

  const rawMessage = err instanceof Error ? err.message : String(err);
  const isTimeout =
    status === 504 || /timed?\s*out|exceeded overall 25s/i.test(rawMessage);

  if (isTimeout) {
    return {
      statusCode: 504,
      error: "The marine safety check timed out (25s limit). Please try asking again.",
    };
  }
  if (status === 429 || /\b429\b|rate\s*limit|resource_exhausted/i.test(rawMessage)) {
    return {
      statusCode: 429,
      error:
        "The AI service is currently rate-limited due to high demand. Please wait a moment and try again.",
    };
  }
  if (status === 503 || /\b503\b|unavailable|overloaded/i.test(rawMessage)) {
    return {
      statusCode: 503,
      error:
        "The AI service is temporarily overloaded or unavailable. Please try again in a few seconds.",
    };
  }
  if (status === 401 || status === 403) {
    return {
      statusCode: status,
      error: "Server Gemini API authentication failed. Please verify GEMINI_API_KEY configuration.",
    };
  }
  return {
    statusCode: 502,
    error: "Unable to complete the marine safety request right now. Please try again shortly.",
  };
}

/**
 * Creates an Express route handler for POST /api/ask (allowing optional dependency injection in tests).
 */
export function createAskHandler(deps?: {
  readonly createInteractionFn?: CreateModelInteractionFn;
  readonly nowFn?: () => Date;
}) {
  /**
   * Express handler for POST /api/ask { question, session_id? }.
   */
  return async function handleAsk(req: Request, res: Response): Promise<void> {
    const startMs = Date.now();
    const clientIp = extractClientIp(req);
    const rateCheck = checkIpRateLimit(clientIp, startMs);

    if (!rateCheck.allowed) {
      res.setHeader("Retry-After", String(rateCheck.retryAfterSeconds));
      const message = `Rate limit exceeded (max ${CONFIG.rateLimitMaxRequests} requests per minute). Please wait ${rateCheck.retryAfterSeconds}s and try again.`;
      logFunctionCall({
        fn: "handleAsk",
        args: { clientIp },
        durationMs: Date.now() - startMs,
        error: message,
      });
      res.status(429).json({ error: message });
      return;
    }

    const rawQuestion: unknown = req.body?.question;
    const rawSessionId: unknown = req.body?.session_id;

    if (typeof rawQuestion !== "string" || rawQuestion.trim().length === 0) {
      const message = 'Request body must include a non-empty "question" string.';
      logFunctionCall({
        fn: "handleAsk",
        args: { hasQuestion: Boolean(rawQuestion) },
        durationMs: Date.now() - startMs,
        error: message,
      });
      res.status(400).json({ error: message });
      return;
    }

    const question = rawQuestion.trim();
    if (question.length > CONFIG.maxQuestionChars) {
      const message = `Question must be ${CONFIG.maxQuestionChars} characters or fewer (received ${question.length}).`;
      logFunctionCall({
        fn: "handleAsk",
        args: { questionLength: question.length },
        durationMs: Date.now() - startMs,
        error: message,
      });
      res.status(400).json({ error: message });
      return;
    }

    if (rawSessionId !== undefined && typeof rawSessionId !== "string") {
      const message = '"session_id" must be a string when provided.';
      logFunctionCall({
        fn: "handleAsk",
        args: { sessionIdType: typeof rawSessionId },
        durationMs: Date.now() - startMs,
        error: message,
      });
      res.status(400).json({ error: message });
      return;
    }

    const sessionId =
      typeof rawSessionId === "string" && rawSessionId.trim().length > 0
        ? rawSessionId.trim().slice(0, 128)
        : undefined;

    try {
      const result = await runTarangAgent({
        question,
        sessionId,
        now: deps?.nowFn ? deps.nowFn() : undefined,
        createInteractionFn: deps?.createInteractionFn,
      });

      logFunctionCall({
        fn: "handleAsk",
        args: { question, sessionId: sessionId ?? null, clientIp },
        output: {
          verdict: result.verdict,
          modelUsed: result.modelUsed,
          fallbackTriggered: result.fallbackTriggered,
          latency_ms: result.latency_ms,
        },
        durationMs: Date.now() - startMs,
      });

      res.status(200).json(result);
    } catch (err: unknown) {
      const friendly = toFriendlyAgentError(err);
      logFunctionCall({
        fn: "handleAsk",
        args: { question, sessionId: sessionId ?? null, clientIp },
        durationMs: Date.now() - startMs,
        error: err instanceof Error ? err.message : String(err),
      });
      res.status(friendly.statusCode).json({ error: friendly.error });
    }
  };
}

export const handleAsk = createAskHandler();
