/**
 * Phase 3 debug verdict endpoint feature for ORCA / Tarang (POST /api/debug/verdict).
 * Accepts { conditions } and executes the pure deterministic computeVerdict(conditions)
 * engine with zero network calls and zero AI involvement.
 */

import type { Request, Response } from "express";
import { logFunctionCall } from "./logger.ts";
import { computeVerdict } from "./safetyEngine.ts";
import type { VerdictInputConditions } from "./safetyEngine.ts";

/**
 * Express route handler for POST /api/debug/verdict.
 * Expects JSON { conditions: object } and returns { verdict, reasons, insufficient_data, confidence, data_used }.
 */
export function handleDebugVerdict(req: Request, res: Response): void {
  const startMs = Date.now();
  const rawConditions: unknown = req.body?.conditions;

  if (typeof rawConditions !== "object" || rawConditions === null || Array.isArray(rawConditions)) {
    const message = 'Request body must include a non-null "conditions" object.';
    logFunctionCall({
      fn: "handleDebugVerdict",
      args: { hasConditions: Boolean(rawConditions) },
      durationMs: Date.now() - startMs,
      error: message,
    });
    res.status(400).json({ error: message });
    return;
  }

  const verdictResult = computeVerdict(rawConditions as VerdictInputConditions);

  logFunctionCall({
    fn: "handleDebugVerdict",
    args: { conditions: rawConditions },
    output: verdictResult,
    durationMs: Date.now() - startMs,
  });

  res.status(200).json(verdictResult);
}
