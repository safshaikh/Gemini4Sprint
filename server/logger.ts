/**
 * Structured JSON logging utility for ORCA / Tarang.
 * Emits single-line JSON log records for all function calls, Gemini API calls
 * (including model, prompt, config, output, latency, and errors), and server lifecycle events.
 * Secrets are never accepted or written to logs.
 */

export interface FunctionCallLogPayload {
  readonly fn: string;
  readonly args?: unknown;
  readonly output?: unknown;
  readonly durationMs?: number;
  readonly error?: string;
  readonly isDomainError?: boolean;
}

export interface GeminiCallLogPayload {
  readonly operation: string;
  readonly model: string;
  readonly attemptIndex: number;
  readonly prompt: unknown;
  readonly config: Record<string, unknown>;
  readonly output?: unknown;
  readonly durationMs: number;
  readonly error?: string;
  readonly status?: number;
}

/**
 * Writes a single-line structured JSON object to stdout or stderr.
 */
function writeStructuredJson(
  level: "info" | "warn" | "error",
  eventType: "function_call" | "gemini_call" | "system",
  payload: Record<string, unknown>
): void {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    eventType,
    ...payload,
  };
  const serialized = JSON.stringify(entry, (key, value) =>
    key === "error" && value === null ? undefined : value
  );
  if (level === "error") {
    console.error(serialized);
  } else {
    console.log(serialized);
  }
}

/**
 * Logs an application function call (entry/exit, input args, return output, or error) as structured JSON.
 * Expected domain errors (e.g. "place not found", "no marine data") are logged at "info" level
 * to prevent false alarms in error monitoring.
 */
export function logFunctionCall(payload: FunctionCallLogPayload): void {
  const isDomain =
    payload.isDomainError ||
    (payload.error &&
      (payload.error.includes("place not found") ||
        payload.error.includes("no marine data") ||
        payload.error.includes("invalid latitude") ||
        payload.error.includes("invalid longitude") ||
        payload.error.includes("invalid date")));
  const level = payload.error && !isDomain ? "error" : "info";
  writeStructuredJson(level, "function_call", {
    fn: payload.fn,
    args: payload.args ?? null,
    output: payload.output ?? null,
    durationMs: payload.durationMs ?? null,
    ...(payload.error ? { error: payload.error } : {}),
  });
}

/**
 * Logs a Gemini API invocation (model, prompt, config, output, duration, and any error) as structured JSON.
 */
export function logGeminiCall(payload: GeminiCallLogPayload): void {
  const level = payload.error ? "error" : "info";
  writeStructuredJson(level, "gemini_call", {
    operation: payload.operation,
    model: payload.model,
    attemptIndex: payload.attemptIndex,
    prompt: payload.prompt,
    config: payload.config,
    output: payload.output ?? null,
    durationMs: payload.durationMs,
    ...(payload.status !== undefined ? { status: payload.status } : {}),
    ...(payload.error ? { error: payload.error } : {}),
  });
}

/**
 * Logs a server lifecycle or HTTP system event as structured JSON.
 */
export function logSystemEvent(
  level: "info" | "warn" | "error",
  event: string,
  details: Record<string, unknown> = {}
): void {
  writeStructuredJson(level, "system", {
    event,
    ...details,
  });
}
