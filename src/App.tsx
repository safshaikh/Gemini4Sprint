/**
 * Phase 5/6 mobile-first frontend for Tarca (Tarang + ORCA) marine safety agent.
 * Features inline SVG branding logo, ocean gradient background with animated layered waves
 * and fishing boat silhouette, frosted-glass cards, progressive loading steps, stage timings,
 * LOW RISK badge with illustrative threshold note, and multilingual support (English, Hindi, Marathi).
 */

import { useState, useRef, useEffect } from "react";
import type { FormEvent } from "react";

interface ToolTraceEntry {
  readonly tool: string;
  readonly args: unknown;
  readonly result?: unknown;
  readonly error?: string;
  readonly duration_ms: number;
}

interface VerdictDataUsed {
  readonly max_wave_m: number | null;
  readonly max_gust_kmh: number | null;
  readonly thunderstorm: boolean | null;
  readonly max_swell_m?: number | null;
  readonly max_wind_kmh?: number | null;
}

interface StageTimings {
  readonly model_turn_1_ms: number;
  readonly tools_ms: number;
  readonly model_turn_2_ms: number;
}

interface AgentAskResponse {
  readonly answer: string;
  readonly verdict: "SAFE" | "CAUTION" | "DO NOT GO" | null;
  readonly reasons: readonly string[];
  readonly data_used: VerdictDataUsed | null;
  readonly trace: readonly ToolTraceEntry[];
  readonly modelUsed: string;
  readonly fallbackTriggered: boolean;
  readonly latency_ms: number;
  readonly stage_timings?: StageTimings;
}

const PLACEHOLDER_HINTS = [
  "e.g. Can I go fishing from Ratnagiri today?",
  "उदा. क्या आज मुंबई में मछली पकड़ना सुरक्षित है?",
  "उदा. आज कोचीहून मासेमारीसाठी जाऊ शकतो का?",
  "उदा. क्या आज मंगलुरु से मछली पकड़ना सुरक्षित है?",
];

const LOADING_STEPS = [
  "Finding location…",
  "Fetching sea data…",
  "Writing advice…",
];

/**
 * Renders the inline SVG logo mark for Tarca.
 */
function TarcaLogo() {
  return (
    <svg className="h-11 w-11 shrink-0 shadow-lg rounded-full" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <circle cx="32" cy="32" r="30" fill="#00202E"/>
      <path d="M12 36 Q 22 22, 32 28 Q 42 34, 52 20 C 46 20, 38 24, 34 14 C 32 20, 24 28, 12 36 Z" fill="#ffffff"/>
      <circle cx="34" cy="14" r="3" fill="#7FD1E0"/>
      <path d="M14 44 Q 24 34, 34 40 Q 44 46, 50 36" stroke="#2E8BA3" strokeWidth="2.5" strokeLinecap="round"/>
      <path d="M16 50 Q 26 40, 36 46 Q 46 52, 52 42" stroke="#7FD1E0" strokeWidth="1.5" strokeLinecap="round" opacity="0.8"/>
    </svg>
  );
}

/**
 * Renders the mobile-first Tarca Marine Safety Assistant interface.
 */
export default function App() {
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<AgentAskResponse | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [placeholderIdx, setPlaceholderIdx] = useState(0);
  const [traceOpen, setTraceOpen] = useState(false);

  // In-memory session ID generated once per browser session for follow-ups
  const sessionIdRef = useRef<string>(
    "session_" + Math.random().toString(36).substring(2, 11)
  );

  // Rotate loading progress steps while request runs
  useEffect(() => {
    if (!loading) {
      setStepIndex(0);
      return;
    }
    const timer = setInterval(() => {
      setStepIndex((prev) => (prev + 1) % LOADING_STEPS.length);
    }, 900);
    return () => clearInterval(timer);
  }, [loading]);

  // Rotate placeholder hints when input is empty
  useEffect(() => {
    if (question.trim() !== "") return;
    const timer = setInterval(() => {
      setPlaceholderIdx((prev) => (prev + 1) % PLACEHOLDER_HINTS.length);
    }, 3500);
    return () => clearInterval(timer);
  }, [question]);

  async function handleAskSubmit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || loading) return;

    setLoading(true);
    setError("");

    try {
      const response = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: trimmed,
          session_id: sessionIdRef.current,
        }),
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        setError(data.error || `Request failed with status ${response.status}`);
        return;
      }

      setResult(data as AgentAskResponse);
    } catch {
      setError("Unable to connect to the marine safety assistant. Please check your network and try again.");
    } finally {
      setLoading(false);
    }
  }

  function renderVerdictBadge(verdict: "SAFE" | "CAUTION" | "DO NOT GO" | null) {
    if (verdict === "SAFE") {
      return (
        <div className="inline-flex items-center gap-2 rounded-full bg-emerald-100 px-4 py-1.5 text-sm font-bold text-emerald-800 border border-emerald-300 shadow-sm">
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-600 animate-pulse" />
          LOW RISK
        </div>
      );
    }
    if (verdict === "CAUTION") {
      return (
        <div className="inline-flex items-center gap-2 rounded-full bg-amber-100 px-4 py-1.5 text-sm font-bold text-amber-800 border border-amber-300 shadow-sm">
          <span className="h-2.5 w-2.5 rounded-full bg-amber-600 animate-pulse" />
          CAUTION ADVISED
        </div>
      );
    }
    if (verdict === "DO NOT GO") {
      return (
        <div className="inline-flex items-center gap-2 rounded-full bg-red-100 px-4 py-1.5 text-sm font-bold text-red-800 border border-red-300 shadow-sm">
          <span className="h-2.5 w-2.5 rounded-full bg-red-600 animate-pulse" />
          DO NOT GO
        </div>
      );
    }
    return (
      <div className="inline-flex items-center gap-2 rounded-full bg-slate-200 px-4 py-1.5 text-sm font-medium text-slate-700">
        VERDICT UNAVAILABLE
      </div>
    );
  }

  return (
    <div className="min-h-screen text-slate-950 flex flex-col items-center p-4 sm:p-6 font-sans relative overflow-x-hidden">
      {/* Custom CSS animations for waves, boat bobbing, and bubbles */}
      <style>{`
        @keyframes waveSlow {
          0% { transform: translateX(0); }
          50% { transform: translateX(-40px); }
          100% { transform: translateX(0); }
        }
        @keyframes waveMedium {
          0% { transform: translateX(0); }
          50% { transform: translateX(-60px); }
          100% { transform: translateX(0); }
        }
        @keyframes waveFast {
          0% { transform: translateX(0); }
          50% { transform: translateX(-30px); }
          100% { transform: translateX(0); }
        }
        @keyframes boatBob {
          0%, 100% { transform: translateY(0) rotate(0deg); }
          50% { transform: translateY(-5px) rotate(-2deg); }
        }
        @keyframes bubbleRise {
          0% { transform: translateY(0) scale(1); opacity: 0.15; }
          50% { opacity: 0.4; }
          100% { transform: translateY(-140px) scale(1.2); opacity: 0; }
        }
        .animate-wave-1 { animation: waveSlow 24s ease-in-out infinite; }
        .animate-wave-2 { animation: waveMedium 16s ease-in-out infinite; }
        .animate-wave-3 { animation: waveFast 10s ease-in-out infinite; }
        .animate-boat { animation: boatBob 4s ease-in-out infinite; }
        .animate-bubble-1 { animation: bubbleRise 9s ease-in-out infinite; }
        .animate-bubble-2 { animation: bubbleRise 13s ease-in-out infinite 2s; }
        .animate-bubble-3 { animation: bubbleRise 11s ease-in-out infinite 4s; }
        @media (prefers-reduced-motion: reduce) {
          .animate-wave-1, .animate-wave-2, .animate-wave-3, .animate-boat, .animate-bubble-1, .animate-bubble-2, .animate-bubble-3 {
            animation: none !important;
          }
        }
      `}</style>

      {/* Background Ocean Gradient & Animated Waves */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden -z-10 bg-gradient-to-b from-[#00202E] via-[#0b384a] to-[#145369]">
        {/* Subtle Bubbles */}
        <div className="absolute left-[15%] bottom-12 w-2 h-2 rounded-full bg-[#7FD1E0]/30 animate-bubble-1" />
        <div className="absolute left-[50%] bottom-24 w-3 h-3 rounded-full bg-[#7FD1E0]/20 animate-bubble-2" />
        <div className="absolute left-[82%] bottom-10 w-2.5 h-2.5 rounded-full bg-[#7FD1E0]/25 animate-bubble-3" />

        {/* Back Wave */}
        <div className="absolute bottom-0 left-0 right-0 h-40 opacity-25 animate-wave-1">
          <svg viewBox="0 0 1200 120" preserveAspectRatio="none" className="w-full h-full fill-[#2E8BA3]">
            <path d="M0,20 C150,100 350,-20 500,40 C650,100 900,0 1200,30 L1200,120 L0,120 Z"></path>
          </svg>
        </div>

        {/* Mid Wave */}
        <div className="absolute bottom-0 left-0 right-0 h-28 opacity-45 animate-wave-2">
          <svg viewBox="0 0 1200 120" preserveAspectRatio="none" className="w-full h-full fill-[#38A3A5]">
            <path d="M0,40 C200,120 400,0 600,50 C800,100 1000,10 1200,40 L1200,120 L0,120 Z"></path>
          </svg>
        </div>

        {/* Front Wave & Fishing Boat */}
        <div className="absolute bottom-0 left-0 right-0 h-20 opacity-80 animate-wave-3">
          <svg viewBox="0 0 1200 120" preserveAspectRatio="none" className="w-full h-full fill-[#7FD1E0]/60">
            <path d="M0,50 C300,130 600,10 900,70 C1050,100 1150,40 1200,60 L1200,120 L0,120 Z"></path>
          </svg>
          <div className="absolute left-[70%] bottom-5 animate-boat">
            <svg width="34" height="22" viewBox="0 0 34 22" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M3 15 L31 15 C29 19, 25 21, 17 21 C9 21, 5 19, 3 15 Z" fill="#00202E"/>
              <path d="M17 15 L17 3 L26 11 L17 15 Z" fill="#00202E"/>
              <line x1="17" y1="3" x2="17" y2="1" stroke="#00202E" strokeWidth="1.5"/>
            </svg>
          </div>
        </div>
      </div>

      <div className="w-full max-w-lg space-y-5">
        {/* Header with Logo & Tarca Branding */}
        <header className="text-center space-y-1.5 pt-2">
          <div className="flex items-center justify-center gap-3">
            <TarcaLogo />
            <div className="text-left">
              <h1 className="text-2xl font-black tracking-tight text-white drop-shadow-sm">
                Tarca
              </h1>
              <p className="text-xs font-medium text-teal-200">
                Tarang + ORCA · Marine safety AI for Indian fishers
              </p>
            </div>
          </div>
          <p className="text-xs text-slate-300 font-medium italic pt-0.5">
            Safe seas, smart guidance.
          </p>
        </header>

        {/* Input Form Card (Frosted Glass) */}
        <form onSubmit={handleAskSubmit} className="space-y-3 bg-white/92 backdrop-blur-md p-4 sm:p-5 rounded-2xl shadow-xl border border-white/40">
          <div>
            <label htmlFor="question-input" className="block text-xs font-semibold text-slate-700 mb-1">
              Ask about sea & weather conditions
            </label>
            <textarea
              id="question-input"
              rows={3}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={PLACEHOLDER_HINTS[placeholderIdx]}
              disabled={loading}
              maxLength={300}
              className="w-full rounded-xl border border-slate-300/80 bg-white/90 p-3 text-sm text-slate-900 outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/20 disabled:opacity-60 font-sans shadow-inner"
            />
            <div className="flex justify-between items-center mt-1.5">
              <span className="text-[11px] text-slate-500 font-medium">
                {question.length}/300 chars
              </span>
              <button
                type="submit"
                disabled={loading || !question.trim()}
                className="rounded-xl bg-[#00202E] px-6 py-3 text-sm font-semibold text-white shadow-md transition hover:bg-[#0b384a] active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {loading ? "Asking…" : "Ask"}
              </button>
            </div>
          </div>
        </form>

        {/* Loading State with Progress Steps */}
        {loading && (
          <div className="flex flex-col items-center justify-center py-9 space-y-3 bg-white/92 backdrop-blur-md rounded-2xl shadow-xl border border-white/40">
            <div className="h-9 w-9 animate-spin rounded-full border-3 border-[#00202E] border-t-transparent" />
            <p className="text-sm font-semibold text-slate-800 animate-pulse">
              {LOADING_STEPS[stepIndex]}
            </p>
          </div>
        )}

        {/* Error State */}
        {error && !loading && (
          <div
            role="alert"
            className="rounded-2xl border border-red-200 bg-red-50/95 backdrop-blur-md p-4 text-sm text-red-800 shadow-xl"
          >
            <p className="font-semibold mb-0.5">Notice</p>
            {error}
          </div>
        )}

        {/* Result Card (Frosted Glass) */}
        {result && !loading && (
          <div className="space-y-4 rounded-2xl bg-white/92 backdrop-blur-md p-5 sm:p-6 shadow-xl border border-white/40">
            {/* 1. Large Verdict Badge & Explanatory Note */}
            <div className="text-center pb-3 border-b border-slate-200/60 space-y-2">
              <div>{renderVerdictBadge(result.verdict)}</div>
              <p className="text-[11px] text-slate-600 italic leading-relaxed">
                Forecast only, thresholds are illustrative. Always check local warnings.
              </p>
            </div>

            {/* 2. Short Answer */}
            <div className="space-y-1">
              <h2 className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                Assessment
              </h2>
              <p className="text-sm leading-relaxed text-slate-900 whitespace-pre-wrap font-sans">
                {result.answer}
              </p>
            </div>

            {/* 3. Key Numbers Row */}
            {result.data_used && (
              <div className="rounded-xl bg-slate-100/80 p-3.5 space-y-2 border border-slate-200/80">
                <h3 className="text-xs font-bold text-slate-700">
                  Key Metrics (Morning Forecast 04:00–12:00 IST)
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="bg-white/90 p-2.5 rounded-lg border border-slate-200 shadow-sm">
                    <span className="block text-slate-500 text-[10px] font-medium">Max Wave</span>
                    <span className="font-bold text-slate-900">
                      {result.data_used.max_wave_m !== null
                        ? `${result.data_used.max_wave_m} m`
                        : "Unavailable"}
                    </span>
                  </div>
                  <div className="bg-white/90 p-2.5 rounded-lg border border-slate-200 shadow-sm">
                    <span className="block text-slate-500 text-[10px] font-medium">Wind Gust</span>
                    <span className="font-bold text-slate-900">
                      {result.data_used.max_gust_kmh !== null
                        ? `${result.data_used.max_gust_kmh} km/h`
                        : "Unavailable"}
                    </span>
                  </div>
                  <div className="bg-white/90 p-2.5 rounded-lg border border-slate-200 shadow-sm">
                    <span className="block text-slate-500 text-[10px] font-medium">Thunderstorm</span>
                    <span className="font-bold text-slate-900">
                      {result.data_used.thunderstorm === true
                        ? "Yes"
                        : result.data_used.thunderstorm === false
                        ? "No"
                        : "Unavailable"}
                    </span>
                  </div>
                  <div className="bg-white/90 p-2.5 rounded-lg border border-slate-200 shadow-sm">
                    <span className="block text-slate-500 text-[10px] font-medium">Source</span>
                    <span className="font-bold text-slate-900">Open-Meteo</span>
                  </div>
                </div>
              </div>
            )}

            {/* Reasons if any */}
            {result.reasons && result.reasons.length > 0 && (
              <div className="space-y-1">
                <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                  Safety Rule Triggers
                </h3>
                <ul className="list-disc list-inside text-xs text-slate-700 space-y-1 font-medium">
                  {result.reasons.map((reason, idx) => (
                    <li key={idx}>{reason}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* 4. Collapsible "What the agent did" panel with Stage Timings */}
            <div className="border-t border-slate-200/60 pt-3">
              <button
                type="button"
                onClick={() => setTraceOpen(!traceOpen)}
                className="flex w-full items-center justify-between text-xs font-bold text-teal-900 hover:text-teal-950 py-1"
              >
                <span>What the agent did ({result.trace.length} steps, {result.latency_ms}ms total)</span>
                <span>{traceOpen ? "▲ Hide Trace" : "▼ Show Trace"}</span>
              </button>

              {traceOpen && (
                <div className="mt-2 space-y-3 rounded-xl bg-slate-900 text-slate-100 p-3.5 font-mono text-[11px] overflow-x-auto shadow-inner">
                  {result.stage_timings && (
                    <div className="border-b border-slate-800 pb-2 text-slate-300 space-y-1">
                      <div className="text-[10px] uppercase font-semibold text-slate-400">Timing Breakdown</div>
                      <div className="grid grid-cols-3 gap-2">
                        <div>Model Turn 1: <strong className="text-teal-400">{result.stage_timings.model_turn_1_ms}ms</strong></div>
                        <div>Tools: <strong className="text-teal-400">{result.stage_timings.tools_ms}ms</strong></div>
                        <div>Model Turn 2: <strong className="text-teal-400">{result.stage_timings.model_turn_2_ms}ms</strong></div>
                      </div>
                    </div>
                  )}

                  <div className="text-[10px] uppercase font-semibold text-slate-400">Execution Trace</div>
                  {result.trace.map((step, idx) => (
                    <div key={idx} className="border-b border-slate-800 pb-2 last:border-b-0 last:pb-0">
                      <div className="flex justify-between text-slate-400">
                        <span>Step {idx + 1}: <strong className="text-teal-300">{step.tool}</strong></span>
                        <span>{step.duration_ms}ms</span>
                      </div>
                      <div className="mt-1 text-slate-300">
                        <span className="text-slate-500">Args:</span> {JSON.stringify(step.args)}
                      </div>
                      {step.result !== undefined && (
                        <div className="mt-0.5 text-teal-200">
                          <span className="text-slate-500">Result:</span> {JSON.stringify(step.result)}
                        </div>
                      )}
                      {step.error && (
                        <div className="mt-0.5 text-red-400">
                          <span className="text-slate-500">Error:</span> {step.error}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
