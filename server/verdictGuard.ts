/**
 * Anti-contradiction guard and deterministic fallback message builder for ORCA / Tarang (Phase 4).
 * Ensures the LLM prose never contradicts or softens the deterministic verdict computed
 * in plain code by computeVerdict(conditions). Supports English, Hindi, and Marathi templates.
 */

import { logFunctionCall } from "./logger.ts";
import type { SafetyVerdictLevel, SafetyVerdictResult } from "./safetyEngine.ts";

export type SupportedReplyLanguage = "en" | "hi" | "mr";

/**
 * Detects whether a user question is written in Marathi, Hindi, or English (default).
 */
export function detectQuestionLanguage(question: string): SupportedReplyLanguage {
  const hasDevanagari = /[\u0900-\u097F]/.test(question);
  if (!hasDevanagari) {
    return "en";
  }
  const marathiMarkers =
    /(?:आहे|नाही|उद्या|आज|सकाळी|रत्नागिरी|समुद्रात|मासेमारी|जाणे|जाऊ|का\b|कसे|धोका|वाऱ्याचा|लाटा)/u;
  if (marathiMarkers.test(question)) {
    return "mr";
  }
  return "hi";
}

/**
 * Checks whether the model's generated text omits, softens, or contradicts the server's code verdict.
 */
export function doesAnswerContradictVerdict(
  answerText: string,
  expectedVerdict: SafetyVerdictLevel
): boolean {
  const trimmed = answerText.trim();
  if (!trimmed) {
    return true;
  }

  const mentionsDoNotGo =
    /\bDO\s+NOT\s+GO\b|\bDON['’]T\s+GO\b/i.test(trimmed) ||
    /(?:समुद्रात\s+जाऊ\s+नका|जाऊ\s+नका|समुद्र\s+में\s+न\s+जाएं|मत\s+जाएं|नहीं\s+जाना\s+चाहिए)/u.test(
      trimmed
    );

  const mentionsCautionHeadingOrUpper =
    /\bCAUTION\b/.test(trimmed) ||
    /(?:^|[\n\r*#]|verdict|निकाल|निर्णय)\s*[:\-–*]?\s*\*?\*?\s*(?:caution|सावधान|सतर्क|सावधानी)\b/imu.test(
      trimmed
    );

  const withoutNegatedSafe = trimmed.replace(
    /\b(?:not|never|hardly)\s+safe\b|\bunsafe\b|सुरक्षित\s+(?:नाही|नहीं)/giu,
    " "
  );

  const mentionsSafeVerdict =
    /\bSAFE\b/.test(withoutNegatedSafe) ||
    /(?:^|[\n\r*#]|verdict|निकाल|निर्णय)\s*[:\-–*]?\s*\*?\*?\s*(?:safe|सुरक्षित)\b/imu.test(
      withoutNegatedSafe
    ) ||
    /\bit\s+is\s+safe\s+to\s+go\b|जाणे\s+सुरक्षित\s+आहे|जाना\s+सुरक्षित\s+है/iu.test(
      withoutNegatedSafe
    );

  const mentionsNegatedSafe =
    /\b(?:not|never)\s+safe\b|\bunsafe\b|सुरक्षित\s+(?:नाही|नहीं)/iu.test(trimmed);

  if (expectedVerdict === "DO NOT GO") {
    if (mentionsSafeVerdict || mentionsCautionHeadingOrUpper) {
      return true;
    }
    return !mentionsDoNotGo;
  }

  if (expectedVerdict === "CAUTION") {
    if (mentionsDoNotGo || mentionsSafeVerdict) {
      return true;
    }
    const mentionsAnyCautionWord = /\bcaution\b|सावधान|सतर्क|सावधानी|काळजी/iu.test(trimmed);
    return !mentionsAnyCautionWord;
  }

  // expectedVerdict === "SAFE"
  if (mentionsDoNotGo || mentionsCautionHeadingOrUpper || mentionsNegatedSafe) {
    return true;
  }
  const mentionsAnySafeWord = /\bsafe\b|सुरक्षित/iu.test(withoutNegatedSafe);
  return !mentionsAnySafeWord;
}

/**
 * Builds a concise, under-80-word deterministic message from the server's code verdict
 * and real tool numbers when the model's answer contradicts the code verdict.
 */
export function buildTemplatedVerdictAnswer(
  question: string,
  verdictResult: SafetyVerdictResult,
  placeName?: string | null,
  date?: string | null
): string {
  const lang = detectQuestionLanguage(question);
  const { verdict, insufficient_data, data_used } = verdictResult;
  const wave = data_used.max_wave_m;
  const gust = data_used.max_gust_kmh;
  const wind = data_used.max_wind_kmh;
  const storm = data_used.thunderstorm;

  if (lang === "mr") {
    const locPart = placeName ? `${placeName} साठी ` : "";
    const datePart = date ? `(${date}) ` : "";
    if (insufficient_data && wave === null) {
      return `${verdict}. ${locPart}${datePart}समुद्रातील लाटांचा पूर्ण डेटा उपलब्ध नाही.${
        gust !== null ? ` वाऱ्याच्या झोतांचा कमाल वेग ${gust} किमी/तास आहे.` : ""
      } कृपया काळजी घ्या. हवामानाचा अंदाज बदलू शकतो.`;
    }
    const parts: string[] = [`${verdict}.`];
    if (locPart || datePart) {
      parts.push(`${locPart}${datePart}सकाळचा अंदाज:`.trim());
    }
    if (wave !== null) parts.push(`कमाल लाटा ${wave} मी.`);
    if (gust !== null) parts.push(`वाऱ्याचे झोत ${gust} किमी/तास.`);
    if (wind !== null) parts.push(`वाऱ्याचा वेग ${wind} किमी/तास.`);
    if (storm === true) parts.push("वादळाचा धोका आहे.");
    parts.push("हवामानाचा अंदाज बदलू शकतो.");
    return parts.join(" ");
  }

  if (lang === "hi") {
    const locPart = placeName ? `${placeName} के लिए ` : "";
    const datePart = date ? `(${date}) ` : "";
    if (insufficient_data && wave === null) {
      return `${verdict}. ${locPart}${datePart}समुद्री लहरों का पूरा डेटा उपलब्ध नहीं है।${
        gust !== null ? ` हवा के झोंकों की अधिकतम गति ${gust} किमी/घंटा है।` : ""
      } सावधानी बरतें। मौसम का पूर्वानुमान बदल सकता है।`;
    }
    const parts: string[] = [`${verdict}.`];
    if (locPart || datePart) {
      parts.push(`${locPart}${datePart}सुबह का पूर्वानुमान:`.trim());
    }
    if (wave !== null) parts.push(`अधिकतम लहरें ${wave} मी.`);
    if (gust !== null) parts.push(`हवा के झोंके ${gust} किमी/घंटा.`);
    if (wind !== null) parts.push(`हवा की गति ${wind} किमी/घंटा.`);
    if (storm === true) parts.push("आंधी-तूफान की आशंका है।");
    parts.push("पूर्वानुमान बदल सकता है।");
    return parts.join(" ");
  }

  const locClause = placeName ? ` for ${placeName}` : "";
  const dateClause = date ? ` on ${date} (04:00-12:00 IST)` : "";
  if (insufficient_data && wave === null) {
    return `${verdict}.${locClause || dateClause ? ` Marine wave data${locClause}${dateClause} is unavailable.` : " Marine wave data is unavailable."}${
      gust !== null ? ` Max wind gusts are ${gust} km/h.` : ""
    } Do not rely on incomplete data. Forecasts can change.`;
  }

  const sentences: string[] = [`${verdict}.`];
  const metrics: string[] = [];
  if (wave !== null) metrics.push(`max wave ${wave} m`);
  if (gust !== null) metrics.push(`max wind gusts ${gust} km/h`);
  if (wind !== null) metrics.push(`max wind ${wind} km/h`);
  if (storm === true) metrics.push("thunderstorm forecast");
  if (metrics.length > 0) {
    sentences.push(`Morning forecast${locClause}${dateClause}: ${metrics.join(", ")}.`);
  }
  sentences.push("Forecasts can change, so check local updates before leaving.");
  return sentences.join(" ");
}

/**
 * Enforces the anti-contradiction invariant: returns the model's answer if consistent with
 * the server's deterministic verdict, or replaces it with a deterministic template otherwise.
 */
export function enforceVerdictConsistency(params: {
  readonly question: string;
  readonly modelAnswer: string;
  readonly serverVerdict: SafetyVerdictResult;
  readonly placeName?: string | null;
  readonly date?: string | null;
}): { readonly finalAnswer: string; readonly replaced: boolean } {
  const contradicted = doesAnswerContradictVerdict(
    params.modelAnswer,
    params.serverVerdict.verdict
  );

  if (!contradicted) {
    logFunctionCall({
      fn: "enforceVerdictConsistency",
      args: { expectedVerdict: params.serverVerdict.verdict },
      output: { replaced: false },
    });
    return { finalAnswer: params.modelAnswer.trim(), replaced: false };
  }

  const templated = buildTemplatedVerdictAnswer(
    params.question,
    params.serverVerdict,
    params.placeName,
    params.date
  );

  logFunctionCall({
    fn: "enforceVerdictConsistency",
    args: {
      expectedVerdict: params.serverVerdict.verdict,
      originalPreview: params.modelAnswer.slice(0, 120),
    },
    output: { replaced: true, finalAnswer: templated },
  });

  return { finalAnswer: templated, replaced: true };
}
