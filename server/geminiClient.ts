/**
 * Gemini SDK client and automatic model fallback wrapper for ORCA / Tarang.
 * Initializes GoogleGenAI with the server-side GEMINI_API_KEY and executes
 * Interactions API requests across the configured model chain (primary -> fallback -> last resort),
 * capping fallback attempts at CONFIG.maxFallbackAttempts and logging every call as structured JSON.
 */

import { GoogleGenAI } from "@google/genai";
import type { GoogleGenAIInteraction, Interactions } from "@google/genai";
import { CONFIG, getRequiredGeminiApiKey } from "./config.ts";
import { logFunctionCall, logGeminiCall } from "./logger.ts";

export interface GeminiPingResult {
  readonly reply: string;
  readonly modelUsed: string;
  readonly fallbackTriggered: boolean;
}

export type NonStreamingModelRequest = Omit<
  Interactions.InteractionCreateParams.CreateModelInteractionParamsNonStreaming,
  "model" | "stream"
>;

let sharedAiClient: GoogleGenAI | null = null;

/**
 * Lazily returns the singleton server-side GoogleGenAI client initialized with GEMINI_API_KEY.
 */
export function getGeminiClient(): GoogleGenAI {
  const startMs = Date.now();
  if (!sharedAiClient) {
    const apiKey = getRequiredGeminiApiKey();
    sharedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { "User-Agent": "aistudio-build" },
      },
    });
  }
  logFunctionCall({
    fn: "getGeminiClient",
    args: {},
    output: { initialized: true },
    durationMs: Date.now() - startMs,
  });
  return sharedAiClient;
}

/**
 * Extracts an HTTP status code from an unknown SDK or network error if present.
 */
function extractErrorStatus(err: unknown): number | undefined {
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
 * Formats an unknown error value into a concise string message.
 */
function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

/**
 * Wraps a promise with a hard timeout so hung upstream model requests fail over cleanly.
 */
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const timeoutErr = new Error(`${label} timed out after ${timeoutMs}ms`);
      (timeoutErr as Error & { status?: number }).status = 504;
      reject(timeoutErr);
    }, timeoutMs);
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
 * Executes a non-streaming Gemini Interactions API request across the configured model chain,
 * retrying onto fallback models up to CONFIG.maxFallbackAttempts times when an upstream call fails.
 */
export async function createInteractionWithFallback(
  baseRequest: NonStreamingModelRequest
): Promise<{
  readonly interaction: GoogleGenAIInteraction;
  readonly modelUsed: string;
  readonly fallbackTriggered: boolean;
}> {
  const fnStartMs = Date.now();
  const ai = getGeminiClient();
  const modelsToTry = CONFIG.modelChain.slice(0, 1 + CONFIG.maxFallbackAttempts);
  let lastError: unknown = null;

  for (let attemptIndex = 0; attemptIndex < modelsToTry.length; attemptIndex += 1) {
    const model = modelsToTry[attemptIndex];
    const callStartMs = Date.now();
    const requestConfig: Record<string, unknown> = {
      store: baseRequest.store ?? false,
      system_instruction: baseRequest.system_instruction ?? null,
      generation_config: baseRequest.generation_config ?? null,
      tools: baseRequest.tools ?? null,
      response_format: baseRequest.response_format ?? null,
    };

    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          ...baseRequest,
          model,
          stream: false,
        }),
        CONFIG.geminiTimeoutMs,
        `Gemini call (${model})`
      );

      logGeminiCall({
        operation: "interactions.create",
        model,
        attemptIndex,
        prompt: baseRequest.input,
        config: requestConfig,
        output: {
          id: interaction.id ?? null,
          status: interaction.status ?? null,
          output_text: interaction.output_text ?? null,
          steps: interaction.steps ?? [],
        },
        durationMs: Date.now() - callStartMs,
      });

      const result = {
        interaction,
        modelUsed: model,
        fallbackTriggered: attemptIndex > 0,
      };

      logFunctionCall({
        fn: "createInteractionWithFallback",
        args: { modelsConfigured: modelsToTry },
        output: {
          modelUsed: result.modelUsed,
          fallbackTriggered: result.fallbackTriggered,
          attemptCount: attemptIndex + 1,
        },
        durationMs: Date.now() - fnStartMs,
      });

      return result;
    } catch (err: unknown) {
      lastError = err;
      const status = extractErrorStatus(err);
      const errorMessage = formatErrorMessage(err);

      logGeminiCall({
        operation: "interactions.create",
        model,
        attemptIndex,
        prompt: baseRequest.input,
        config: requestConfig,
        durationMs: Date.now() - callStartMs,
        status,
        error: errorMessage,
      });
    }
  }

  const finalErrorMessage = formatErrorMessage(lastError);
  logFunctionCall({
    fn: "createInteractionWithFallback",
    args: { modelsConfigured: modelsToTry },
    durationMs: Date.now() - fnStartMs,
    error: finalErrorMessage,
  });

  throw lastError instanceof Error ? lastError : new Error(finalErrorMessage);
}

/**
 * Sends a single-turn text prompt through the Gemini fallback wrapper and returns
 * the reply string, actual model used, and whether a fallback model was triggered.
 */
export async function pingGemini(text: string): Promise<GeminiPingResult> {
  const startMs = Date.now();
  try {
    const { interaction, modelUsed, fallbackTriggered } = await createInteractionWithFallback({
      input: text,
      system_instruction:
        "You are ORCA / Tarang, a concise marine safety assistant for Indian coastal fishers. " +
        "Support English, Hindi, and Marathi only, replying in the user's language.",
      generation_config: {
        thinking_level: CONFIG.thinkingLevel,
      },
      store: false,
    });

    const result: GeminiPingResult = {
      reply: interaction.output_text ?? "",
      modelUsed,
      fallbackTriggered,
    };

    logFunctionCall({
      fn: "pingGemini",
      args: { text },
      output: result,
      durationMs: Date.now() - startMs,
    });

    return result;
  } catch (err: unknown) {
    const errorMessage = formatErrorMessage(err);
    logFunctionCall({
      fn: "pingGemini",
      args: { text },
      durationMs: Date.now() - startMs,
      error: errorMessage,
    });
    throw err;
  }
}
