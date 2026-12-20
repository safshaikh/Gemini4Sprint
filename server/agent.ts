/**
 * Tarang marine safety agent orchestrator for ORCA / Tarang (Phase 4/6).
 * Runs the Gemini Interactions API function-calling loop (up to 4 turns, parallel tool calls,
 * thinking_level "minimal", up to 2 model fallbacks across gemini-3.8-flash -> gemini-4-neon -> gemini-4-carbon,
 * and a 25-second overall request deadline), computes the authoritative verdict in plain code via
 * computeVerdict, enforces the anti-contradiction guard, records per-stage timings, and updates session history.
 */

import type { GoogleGenAIInteraction, Interactions } from "@google/genai";
import { createToolExecutionSession, TARANG_TOOL_DECLARATIONS } from "./agentTools.ts";
import type { ToolTraceEntry } from "./agentTools.ts";
import { CONFIG } from "./config.ts";
import { getGeminiClient } from "./geminiClient.ts";
import { logFunctionCall, logGeminiCall } from "./logger.ts";
import { computeVerdict } from "./safetyEngine.ts";
import type { SafetyVerdictLevel, SafetyVerdictResult, VerdictDataUsed } from "./safetyEngine.ts";
import { appendSessionTurn, getSessionHistory } from "./sessionStore.ts";
import { buildTemplatedVerdictAnswer, enforceVerdictConsistency } from "./verdictGuard.ts";

export interface AgentAskResponse {
  readonly answer: string;
  readonly verdict: SafetyVerdictLevel | null;
  readonly reasons: readonly string[];
  readonly data_used: VerdictDataUsed | null;
  readonly trace: readonly ToolTraceEntry[];
  readonly modelUsed: string;
  readonly fallbackTriggered: boolean;
  readonly latency_ms: number;
  readonly stage_timings: {
    readonly model_turn_1_ms: number;
    readonly tools_ms: number;
    readonly model_turn_2_ms: number;
  };
}

export type CreateModelInteractionFn = (
  params: Interactions.InteractionCreateParams.CreateModelInteractionParamsNonStreaming
) => Promise<GoogleGenAIInteraction>;

export interface RunTarangAgentOptions {
  readonly question: string;
  readonly sessionId?: string;
  readonly now?: Date;
  readonly createInteractionFn?: CreateModelInteractionFn;
  readonly modelsOverride?: readonly string[];
  readonly overallTimeoutMsOverride?: number;
}

/**
 * Formats a Date into YYYY-MM-DD in the Asia/Kolkata timezone.
 */
export function getTodayKolkataDate(now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: CONFIG.openMeteoTimezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(now);
}

/**
 * Builds the exact Phase 4 system instruction for Tarang with today's Asia/Kolkata YYYY-MM-DD date.
 */
export function buildTarangSystemInstruction(todayKolkataIsoDate: string): string {
  return (
    "You are Tarang, a marine safety assistant for Indian fishers. " +
    "Reply in the same language as the user's question: English, Hindi or Marathi. " +
    "If the user writes in another language, reply in English and say you support only English, Hindi and Marathi. " +
    "Get every wave, wind, gust or weather fact from tool results only. " +
    "Never state a number, phone number, harbor name or alert that did not come from a tool result. " +
    "Never state an emergency phone number, helpline, or contact from your own knowledge; if asked about emergency numbers, state you have no verified contact data and point to local authorities in general terms. " +
    "The verdict must come from compute_verdict and you must repeat it exactly; never decide or soften it yourself. " +
    "If a tool fails or data is insufficient, say the data is unavailable and do not guess. " +
    "Forecasts can change, so never claim certainty. " +
    "Use short simple sentences, verdict first, under 80 words. " +
    `Today is ${todayKolkataIsoDate}; resolve 'today' and 'tomorrow' to YYYY-MM-DD yourself. ` +
    "If the question is not about sea safety, say you only help with sea safety."
  );
}

/**
 * Races an async operation against a remaining deadline in milliseconds, throwing a 504 error on expiry.
 */
async function withDeadline<T>(promise: Promise<T>, remainingMs: number, label: string): Promise<T> {
  if (remainingMs <= 0) {
    const expiredErr = new Error(`${label} exceeded overall 25s request timeout`) as Error & {
      status?: number;
    };
    expiredErr.status = 504;
    throw expiredErr;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const timeoutErr = new Error(`${label} timed out after ${remainingMs}ms`) as Error & {
        status?: number;
      };
      timeoutErr.status = 504;
      reject(timeoutErr);
    }, remainingMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Extracts an HTTP status code from an unknown error object if present.
 */
function extractStatus(err: unknown): number | undefined {
  if (
    typeof err === "object" &&
    err !== null &&
    "status" in err &&
    typeof (err as { status?: unknown }).status === "number"
  ) {
    return (err as { status: number }).status;
  }
  return undefined;
}

/**
 * Converts prior session (question, answer) pairs into stateless Interactions API input steps.
 */
function buildInitialInputSteps(
  priorTurns: ReadonlyArray<{ readonly question: string; readonly answer: string }>,
  currentQuestion: string
): Interactions.Step[] {
  const steps: Interactions.Step[] = [];
  for (const turn of priorTurns) {
    steps.push({
      type: "user_input",
      content: [{ type: "text", text: turn.question }],
    });
    steps.push({
      type: "model_output",
      content: [{ type: "text", text: turn.answer }],
    });
  }
  steps.push({
    type: "user_input",
    content: [{ type: "text", text: currentQuestion }],
  });
  return steps;
}

/**
 * Runs the full Tarang agent request: resolves session history, executes up to 4 Gemini tool turns
 * (with parallel tool execution and up to 2 fallback model attempts within the 25s overall deadline),
 * computes the authoritative server verdict via computeVerdict, enforces anti-contradiction, and returns
 * { answer, verdict, reasons, data_used, trace, modelUsed, fallbackTriggered, latency_ms, stage_timings }.
 */
export async function runTarangAgent(options: RunTarangAgentOptions): Promise<AgentAskResponse> {
  const requestStartMs = Date.now();
  const overallTimeoutMs = options.overallTimeoutMsOverride ?? CONFIG.agentOverallTimeoutMs;
  const deadlineEpochMs = requestStartMs + overallTimeoutMs;

  const todayKolkata = getTodayKolkataDate(options.now ?? new Date());
  const systemInstruction = buildTarangSystemInstruction(todayKolkata);
  const priorTurns = getSessionHistory(options.sessionId);

  const defaultCreateFn: CreateModelInteractionFn = (params) =>
    getGeminiClient().interactions.create(params);
  const createInteraction = options.createInteractionFn ?? defaultCreateFn;

  const candidateModels = (options.modelsOverride ?? CONFIG.modelChain).slice(
    0,
    1 + CONFIG.maxFallbackAttempts
  );

  const toolSession = createToolExecutionSession();
  let lastError: unknown = null;

  for (let modelAttempt = 0; modelAttempt < candidateModels.length; modelAttempt += 1) {
    const remainingBeforeAttempt = deadlineEpochMs - Date.now();
    if (remainingBeforeAttempt <= 0) {
      const deadlineErr = new Error("Overall 25s agent timeout exceeded") as Error & {
        status?: number;
      };
      deadlineErr.status = 504;
      throw deadlineErr;
    }

    const model = candidateModels[modelAttempt];
    toolSession.resetForModelFallback();

    let historySteps: Interactions.Step[] = buildInitialInputSteps(priorTurns, options.question);
    let modelRawAnswer = "";

    let modelTurn1Ms = 0;
    let toolsMs = 0;
    let modelTurn2Ms = 0;

    try {
      for (let turn = 1; turn <= CONFIG.maxAgentTurns; turn += 1) {
        const remainingMs = deadlineEpochMs - Date.now();
        const turnStartMs = Date.now();
        const requestConfig = {
          store: false,
          system_instruction: systemInstruction,
          generation_config: { thinking_level: CONFIG.thinkingLevel },
          tools: TARANG_TOOL_DECLARATIONS.map((t) => ("name" in t ? t.name : t.type)),
          turn,
        };

        let interaction: GoogleGenAIInteraction;
        try {
          interaction = await withDeadline(
            createInteraction({
              model,
              input: historySteps,
              system_instruction: systemInstruction,
              tools: TARANG_TOOL_DECLARATIONS,
              generation_config: { thinking_level: CONFIG.thinkingLevel },
              store: false,
              stream: false,
            }),
            remainingMs,
            `Tarang Gemini turn ${turn} (${model})`
          );

          const turnDuration = Date.now() - turnStartMs;
          if (turn === 1) {
            modelTurn1Ms = turnDuration;
          } else if (turn === 2) {
            modelTurn2Ms = turnDuration;
          }

          logGeminiCall({
            operation: "interactions.create",
            model,
            attemptIndex: modelAttempt,
            prompt: historySteps,
            config: requestConfig,
            output: {
              status: interaction.status ?? null,
              output_text: interaction.output_text ?? null,
              steps: interaction.steps ?? [],
            },
            durationMs: turnDuration,
          });
        } catch (turnErr: unknown) {
          const turnDuration = Date.now() - turnStartMs;
          logGeminiCall({
            operation: "interactions.create",
            model,
            attemptIndex: modelAttempt,
            prompt: historySteps,
            config: requestConfig,
            durationMs: turnDuration,
            status: extractStatus(turnErr),
            error: turnErr instanceof Error ? turnErr.message : String(turnErr),
          });
          throw turnErr;
        }

        const returnedSteps = (interaction.steps ?? []) as Interactions.Step[];
        historySteps = [...historySteps, ...returnedSteps];

        const functionCalls = returnedSteps.filter(
          (step): step is Extract<Interactions.Step, { type: "function_call" }> =>
            step.type === "function_call"
        );

        if (functionCalls.length === 0) {
          modelRawAnswer = interaction.output_text ?? "";
          break;
        }

        // Execute all requested tool calls in parallel as required.
        const toolStartMs = Date.now();
        const functionResultSteps: Interactions.Step[] = await withDeadline(
          Promise.all(
            functionCalls.map(async (call) => {
              const serializedResult = await toolSession.executeCall(call.name, call.arguments);
              return {
                type: "function_result" as const,
                call_id: call.id,
                name: call.name,
                result: serializedResult,
              };
            })
          ),
          deadlineEpochMs - Date.now(),
          `Tool execution turn ${turn}`
        );
        toolsMs += Date.now() - toolStartMs;

        historySteps = [...historySteps, ...functionResultSteps];

        // If the 4th turn still invoked tools without producing final prose, capture output_text if any.
        if (turn === CONFIG.maxAgentTurns) {
          modelRawAnswer = interaction.output_text ?? "";
        }
      }

      // Compute the authoritative verdict in plain server code from the real Open-Meteo conditions.
      const realSeaConditions = toolSession.getLatestSeaConditions();
      const hadMissingMarine = toolSession.hadMissingMarineDataError();
      const latestPlace = toolSession.getLatestPlace();
      const latestDate = toolSession.getLatestDate();

      let authoritativeVerdict: SafetyVerdictResult | null = null;
      if (realSeaConditions !== null) {
        authoritativeVerdict = computeVerdict(realSeaConditions);
      } else if (hadMissingMarine) {
        authoritativeVerdict = computeVerdict({
          max_wave_m: null,
          max_gust_kmh: null,
          thunderstorm: null,
        });
      }

      let finalAnswer = modelRawAnswer.trim();

      if (authoritativeVerdict !== null) {
        const guarded = enforceVerdictConsistency({
          question: options.question,
          modelAnswer: finalAnswer,
          serverVerdict: authoritativeVerdict,
          placeName: latestPlace?.name ?? null,
          date: latestDate,
        });
        finalAnswer = guarded.finalAnswer;
      } else if (!finalAnswer) {
        // Defensive fallback if 4 turns exhausted with no sea conditions and empty output_text.
        finalAnswer = buildTemplatedVerdictAnswer(
          options.question,
          computeVerdict({ max_wave_m: null, max_gust_kmh: null, thunderstorm: null }),
          latestPlace?.name ?? null,
          latestDate
        );
      }

      appendSessionTurn(options.sessionId, options.question, finalAnswer);

      const response: AgentAskResponse = {
        answer: finalAnswer,
        verdict: authoritativeVerdict ? authoritativeVerdict.verdict : null,
        reasons: authoritativeVerdict ? authoritativeVerdict.reasons : [],
        data_used: authoritativeVerdict ? authoritativeVerdict.data_used : null,
        trace: toolSession.getTrace(),
        modelUsed: model,
        fallbackTriggered: modelAttempt > 0,
        latency_ms: Date.now() - requestStartMs,
        stage_timings: {
          model_turn_1_ms: modelTurn1Ms,
          tools_ms: toolsMs,
          model_turn_2_ms: modelTurn2Ms,
        },
      };

      logFunctionCall({
        fn: "runTarangAgent",
        args: { question: options.question, sessionId: options.sessionId ?? null },
        output: {
          verdict: response.verdict,
          modelUsed: response.modelUsed,
          fallbackTriggered: response.fallbackTriggered,
          traceCount: response.trace.length,
          latency_ms: response.latency_ms,
          stage_timings: response.stage_timings,
        },
        durationMs: response.latency_ms,
      });

      return response;
    } catch (err: unknown) {
      lastError = err;
      const status = extractStatus(err);

      // If overall 25s request deadline has already expired, stop immediately rather than starting another model.
      if (Date.now() >= deadlineEpochMs) {
        const timeoutErr = new Error("Overall 25s agent timeout exceeded") as Error & {
          status?: number;
        };
        timeoutErr.status = 504;
        lastError = timeoutErr;
        break;
      }

      // Do not retry on invalid/unauthorized API key (401/403).
      if (status === 401 || status === 403) {
        break;
      }
    }
  }

  const finalMessage = lastError instanceof Error ? lastError.message : String(lastError);
  logFunctionCall({
    fn: "runTarangAgent",
    args: { question: options.question, sessionId: options.sessionId ?? null },
    durationMs: Date.now() - requestStartMs,
    error: finalMessage,
  });

  throw lastError instanceof Error ? lastError : new Error(finalMessage);
}
