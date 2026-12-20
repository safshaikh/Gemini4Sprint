/**
 * In-memory conversational session store for ORCA / Tarang (Phase 4).
 * NOTE: Google Cloud Run instances are stateless and ephemeral (requests may route
 * across different container instances or cold starts), so this in-memory Map provides
 * best-effort session continuity capped at CONFIG.maxSessionTurns (10 turns) per session.
 */

import { CONFIG } from "./config.ts";
import { logFunctionCall } from "./logger.ts";

export interface SessionTurn {
  readonly question: string;
  readonly answer: string;
  readonly timestamp: string;
}

// Note: Cloud Run is stateless; this in-memory session Map is best-effort per container instance.
const sessions = new Map<string, SessionTurn[]>();
const MAX_TRACKED_SESSIONS = 1_000;

/**
 * Retrieves prior conversational turns for a session_id (up to CONFIG.maxSessionTurns).
 */
export function getSessionHistory(sessionId: string | undefined): readonly SessionTurn[] {
  const startMs = Date.now();
  if (!sessionId || !sessionId.trim()) {
    return [];
  }
  const key = sessionId.trim();
  const turns = sessions.get(key) ?? [];
  logFunctionCall({
    fn: "getSessionHistory",
    args: { sessionId: key },
    output: { turnCount: turns.length },
    durationMs: Date.now() - startMs,
  });
  return turns;
}

/**
 * Appends a completed (question, answer) turn to the session's history, trimming
 * older turns so at most CONFIG.maxSessionTurns (10) turns are retained.
 */
export function appendSessionTurn(
  sessionId: string | undefined,
  question: string,
  answer: string
): void {
  const startMs = Date.now();
  if (!sessionId || !sessionId.trim()) {
    return;
  }
  const key = sessionId.trim();

  if (!sessions.has(key) && sessions.size >= MAX_TRACKED_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (typeof oldestKey === "string") {
      sessions.delete(oldestKey);
    }
  }

  const existing = sessions.get(key) ?? [];
  const updated = [
    ...existing,
    {
      question,
      answer,
      timestamp: new Date().toISOString(),
    },
  ].slice(-CONFIG.maxSessionTurns);

  sessions.set(key, updated);

  logFunctionCall({
    fn: "appendSessionTurn",
    args: { sessionId: key },
    output: { turnCount: updated.length, maxTurns: CONFIG.maxSessionTurns },
    durationMs: Date.now() - startMs,
  });
}

/**
 * Clears all stored sessions (used by automated tests).
 */
export function clearAllSessions(): void {
  sessions.clear();
}
