# Tarang / ORCA — Marine Safety Assistant for Indian Coastal Fishers

## 1. The Problem
Indian coastal fishers frequently face hazardous sea conditions, high wave action, sudden squalls, and thunderstorms along the coast. Accessing timely, localized, and easily understandable marine safety assessments in their native languages (English, Hindi, and Marathi) can save lives. Tarang / ORCA provides an AI-powered marine safety assistant that queries real meteorological and marine forecast data, applies deterministic safety rules, and delivers clear safety verdicts.

---

## 2. Architecture Diagram (Text)

```
[ Browser / Mobile Client (React + Tailwind) ]
                     │  POST /api/ask { question, session_id }
                     ▼
[ Express Backend (server.ts) ]
  ├── Rate Limiter (10 req/min/IP) & Input Validation (max 300 chars)
  └── Tarang Agent Orchestrator (server/agent.ts)
        ├── Gemini Interactions API (@google/genai)
        │     ├── Primary: gemini-3.8-flash (Fallback: gemini-4-neon -> gemini-4-carbon)
        │     └── Tool Calling (Parallel execution up to 4 turns, 25s deadline)
        ├── Server-Side Tools (server/agentTools.ts)
        │     ├── geocode_place(name) ──► Open-Meteo Geocoding API (India only, country_code: "IN")
        │     ├── get_sea_conditions(lat, lon, date) ──► Open-Meteo Marine & Forecast APIs
        │     │                                       (04:00–12:00 IST window, westward 0.2° grid shift retry)
        │     └── compute_verdict(conditions) ──► Deterministic Safety Engine (server/safetyEngine.ts)
        ├── Anti-Contradiction Guard (server/verdictGuard.ts)
        │     └── Enforces consistency between model text and code verdict
        └── In-Memory Session Store (server/sessionStore.ts)
              └── Best-effort 10-turn conversation history per session_id
```

---

## 3. Tool List
1. **`geocode_place(name)`**: Resolves coastal place names (villages, towns, harbors) in India to latitude and longitude (`country_code: "IN"`). Throws `ToolError("place not found")` if unrecognized.
2. **`get_sea_conditions(lat, lon, date)`**: Fetches morning wave height, swell wave height, wave period, wind speed, wind gust, and weather code for the 04:00–12:00 IST window from Open-Meteo. Automatically shifts longitude `0.2°` west up to 3 times if marine wave data is null. Throws `ToolError("no marine data")` if unavailable.
3. **`compute_verdict(conditions)`**: Evaluates wave height, wind gust, and thunderstorm status deterministically to compute the safety verdict (`SAFE`, `CAUTION`, or `DO NOT GO`) along with explicit rule triggers and data usage.

---

## 4. Verdict Thresholds (Illustrative)
* **`DO NOT GO`**: If `max_wave_m > 2.5` OR `max_gust_kmh > 40` OR `thunderstorm` is `true`.
* **`CAUTION`**: If `max_wave_m > 1.5` OR `max_gust_kmh > 30` (and no DO NOT GO rule triggered).
* **`SAFE`**: Otherwise.
* **Missing Data Rule**: If any required field (`max_wave_m`, `max_gust_kmh`, `thunderstorm`) is missing, `CAUTION` with `insufficient_data: true` and `"insufficient marine data"` is returned. Never returns `SAFE` when data is missing. Never coerces null to 0.

> **Important Caveat**: These thresholds are illustrative prototype rules used for demonstration and testing purposes. They are **not** official operational advisories, warnings, or thresholds issued by the Indian Meteorological Department (IMD) or Indian National Centre for Ocean Information Services (INCOIS). Fishers must always consult official IMD/INCOIS bulletins before going to sea.

---

## 5. Data Source & Limits
- **Data Source**: Open-Meteo Marine API and Weather Forecast API.
- **Limits & Caveats**:
  - The data represents numerical weather prediction model forecasts, **not** real-time satellite observations, radar feeds, or local buoy sensor readings.
  - Forecasts can change rapidly; marine conditions may differ locally from grid point forecasts.

---

## 6. Supported Languages
- **English**, **Hindi** (हिन्दी), and **Marathi** (मराठी) only.
- The assistant replies in the user's language. If asked in an unsupported language, it replies in English stating support for English, Hindi, and Marathi only.

---

## 7. How to Run Locally
1. Install dependencies:
   ```bash
   npm install
   ```
2. Configure environment variables:
   ```bash
   cp .env.example .env
   # Add your GEMINI_API_KEY to .env
   ```
3. Run the development server:
   ```bash
   npm run dev
   ```
4. Run unit and integration tests:
   ```bash
   npm test
   ```

---

## 8. Live URL
- **Production URL**: [https://ais-pre-cborqk75ss5ky5hee2kkn6-19216203910.australia-southeast1.run.app](https://ais-pre-cborqk75ss5ky5hee2kkn6-19216203910.australia-southeast1.run.app)

---

## 9. Failure Modes & Limitations
1. **Model Hallucination / Anti-Contradiction Enforcement**: While the server enforces strict verdict consistency via `enforceVerdictConsistency()`, subtle stylistic divergences in model phrasing could occur if model output is unstructured.
2. **Open-Meteo Data Availability**: If Open-Meteo APIs experience downtime, rate limiting, or coastal grid gaps where wave data remains null after 3 westward shifts, the app correctly throws `ToolError` and returns `CAUTION` with insufficient data.
3. **Cloud Run Statelessness**: Session storage (`sessionStore.ts`) and rate limiting (`rateLimiter.ts`) are maintained in memory. Across multiple stateless container instances on Cloud Run, session history and rate limit counters are local to each container instance.
4. **Geocoding Ambiguity**: Place names with multiple matches across India resolve to the first matching `country_code: "IN"` result from Open-Meteo geocoding.
