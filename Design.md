# ORCA / Tarang — Design Document

ORCA / Tarang is a backend-first marine safety AI agent for Indian coastal fishers, built with TypeScript, Express, React + Vite, and the official `@google/genai` SDK (`ai.interactions.create`).

---

## Architectural Principles

1. **One File Per Feature:** Every configuration module, logging subsystem, SDK wrapper, data client, deterministic rule engine, tool registry, anti-contradiction guard, session store, rate limiter, and HTTP endpoint lives in its own single-purpose file with a header comment and JSDoc docstrings on all functions.
2. **Server-Only Secrets & Fail-Fast Boot:** `GEMINI_API_KEY` is read exclusively from `process.env.GEMINI_API_KEY` on the server (`server/config.ts`). If missing or empty at boot, `assertRequiredConfig()` throws and terminates server startup with exit code `1`. No secrets are hardcoded or exposed to browser bundles.
3. **Central Model & Threshold Configuration (`server/config.ts`):**
   - **Primary model:** `gemini-3.8-flash` (`GEMINI_PRIMARY_MODEL`)
   - **Fallback 1:** `gemini-4-neon` (`GEMINI_FALLBACK_MODEL`)
   - **Last resort (Fallback 2):** `gemini-4-carbon` (`GEMINI_LAST_RESORT_MODEL`)
   - **Thinking level:** `"low"`
   - **Caps:** `maxAgentTurns = 4`, `maxFallbackAttempts = 2` per request, `agentOverallTimeoutMs = 25_000` (25s), `maxQuestionChars = 300`, `rateLimitMaxRequests = 10` per `60_000` ms per IP, `maxSessionTurns = 10`.
   - **Open-Meteo HTTP settings:** `openMeteoTimeoutMs = 10_000` (10s), `openMeteoMaxRetries = 1`, `openMeteoTimezone = "Asia/Kolkata"`, window `04:00-12:00`.
   - **Supported languages:** English, Hindi, and Marathi only (replies match the user's language).
4. **Structured JSON Logging (`server/logger.ts`):**
   - Every function invocation logs single-line JSON (`eventType: "function_call"`) with `fn`, `args`, `output`, `durationMs` (plus `error` only on failures).
   - Every Gemini SDK call logs single-line JSON (`eventType: "gemini_call"`) with `operation`, `model`, `attemptIndex`, `prompt`, `config`, `output`, `durationMs` (plus `status` and `error` only on failures).
5. **Deterministic Safety Verdict & Anti-Contradiction Guard (`server/safetyEngine.ts`, `server/verdictGuard.ts`):**
   - Pure synchronous `computeVerdict(conditions)` with zero network I/O and zero AI calls using strict greater-than (`>`) against illustrative thresholds in `server/config.ts`:
     - `DO NOT GO`: `max_wave_m > 2.5` OR `max_gust_kmh > 40` OR `thunderstorm === true`
     - `CAUTION`: `max_wave_m > 1.5` OR `max_gust_kmh > 30`
     - `SAFE`: otherwise
   - In Phase 4, the server computes `verdict` directly from real `getSeaConditions` output and verifies the model's prose with `enforceVerdictConsistency()`. If the prose omits, softens, or contradicts the code verdict, the server replaces `answer` with a concise deterministic template in the user's language built from the code verdict and real numbers.

---

## Model Benchmark (`gemini-3.8-flash` vs `gemini-4-neon` vs `gemini-4-carbon`)

Verified live via `@google/genai` `ai.interactions.create` (`thinking_level: "low"`, `store: false`, 2-turn tool loop with `getMarineConditions` on *"Is it safe to take my small fishing boat out from Ratnagiri tomorrow morning?"*):

| Model | Phase 4 Role | Turn 1 (Tool Call) | Turn 2 (Final Reply) | Total Latency | Tool Called Correctly |
| :--- | :--- | :---: | :---: | :---: | :---: |
| `gemini-3.8-flash` | Primary | `2,095 ms` | `2,810 ms` | `4,905 ms` | Yes (`getMarineConditions({ locationName: "Ratnagiri" })`) |
| `gemini-4-neon` | Fallback 1 | `3,584 ms` | `5,241 ms` | `8,825 ms` | Yes (`getMarineConditions({ locationName: "Ratnagiri" })`) |
| `gemini-4-carbon` | Last Resort | `3,942 ms` | `4,935 ms` | `8,877 ms` | Yes (`getMarineConditions({ locationName: "Ratnagiri" })`) |

All three models reliably execute multi-step function-calling loops via `ai.interactions.create`.

---

## Feature Inventory

### Phase 1 — Core Infrastructure & Gemini Connectivity
1. **Central Configuration (`server/config.ts`)** — models, caps, limits, illustrative safety thresholds, and `assertRequiredConfig()`.
2. **Structured JSON Logger (`server/logger.ts`)** — `logFunctionCall()`, `logGeminiCall()`, and `logSystemEvent()`.
3. **Gemini Client & Fallback Wrapper (`server/geminiClient.ts`)** — `getGeminiClient()`, `createInteractionWithFallback()`, and `pingGemini(text)`.
4. **Health Check Endpoint (`server/healthRoute.ts`)** — **`GET /api/health`**.
5. **Gemini Ping Endpoint (`server/pingGeminiRoute.ts`)** — **`POST /api/ping-gemini`**.
6. **Minimal Frontend (`src/App.tsx`, `src/main.tsx`)** — unchanged across Phases 2–4.

### Phase 2 — Open-Meteo Data Client & Debug Endpoints
7. **Open-Meteo Client (`server/openMeteo.ts`)** — `ToolError`, `geocodePlace(name)`, `getSeaConditions(lat, lon, date)`, `getForecastFallbackConditions(lat, lon, date)`.
8. **Debug Geocode Endpoint (`server/debugGeocodeRoute.ts`)** — **`POST /api/debug/geocode`**.
9. **Debug Sea Conditions Endpoint (`server/debugSeaRoute.ts`)** — **`POST /api/debug/sea`**.
10. **Open-Meteo Live Integration Tests (`server/openMeteo.test.ts`)** — Ratnagiri, Mumbai, Chennai, India-only check, westward `0.2°` shift, and inland `ToolError("no marine data")`.

### Phase 3 — Deterministic Safety Verdict Engine & Assessment Pipeline
11. **Pure Safety Verdict Engine (`server/safetyEngine.ts`)** — `computeVerdict(conditions)`.
12. **Debug Verdict Endpoint (`server/debugVerdictRoute.ts`)** — **`POST /api/debug/verdict`**.
13. **Debug Deterministic Assess Endpoint (`server/debugAssessRoute.ts`)** — **`POST /api/debug/assess`**.
14. **Safety Engine Unit Tests (`server/safetyEngine.test.ts`)** — threshold boundaries, thunderstorm, partial/all-null missing data, zero preservation, and Phase 2 coastal data.

### Phase 4 — Tarang Function-Calling Marine Safety Agent (`POST /api/ask`)
15. **Best-Effort Session Store (`server/sessionStore.ts`)** — In-memory `Map` retaining up to 10 `(question, answer)` turns per `session_id` (documented as best-effort on stateless Cloud Run).
16. **Per-IP Rate Limiter (`server/rateLimiter.ts`)** — In-memory sliding window enforcing 10 requests/minute per IP (`429` with `Retry-After`).
17. **Agent Tool Declarations & Trace Executor (`server/agentTools.ts`)** — Declares `geocode_place(name)`, `get_sea_conditions(lat, lon, date)`, and `compute_verdict(conditions)`, executes real Phase 2/3 functions, forwards `ToolError` messages as JSON function results, and builds real `{ tool, args, result, error, duration_ms }` traces.
18. **Anti-Contradiction Guard (`server/verdictGuard.ts`)** — Detects any contradiction or softening between model prose and server `computeVerdict`, replacing divergent prose with a short deterministic template (English, Hindi, or Marathi) built from real numbers.
19. **Tarang Agent Loop (`server/agent.ts`)** — `runTarangAgent()` running `ai.interactions.create` (`thinking_level: "low"`, parallel tool calls via `Promise.all`, max 4 turns, max 2 fallback attempts, 25s overall deadline, dynamic `Asia/Kolkata` `Today is YYYY-MM-DD` system instruction).
20. **Ask Endpoint (`server/askRoute.ts`)** — **`POST /api/ask`** `{ question, session_id? }` returning `{ answer, verdict, reasons, data_used, trace, modelUsed, fallbackTriggered, latency_ms }` with 300-char input validation and friendly 429/503/504 JSON errors.
21. **Agent Unit & Live Integration Tests (`server/agent.test.ts`)** — Mocked Gemini unit tests (anti-contradiction override, 503 failover, rate limit, 300-char cap, 10-turn session cap) plus live Gemini + Open-Meteo tests for English Ratnagiri, Marathi Ratnagiri, unknown `"Atlantisville"`, same-session follow-up `"what about Mumbai?"`, and off-topic `"who won the cricket match?"`.
