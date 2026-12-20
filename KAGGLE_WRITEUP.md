# Tarca (Tarang + ORCA) — Kaggle Writeup & Submission Guide

## Title & Subtitle
- **Title:** Tarca: An AI-Powered Marine Safety Assistant for Indian Coastal Fishers
- **Subtitle:** Safe seas, smart guidance combining Google Gemini Interactions API and Open-Meteo forecast data with deterministic safety rules.

---

## 1. Project Overview & Problem Statement
Indian coastal fishers face volatile weather, high wave action, sudden squalls, and thunderstorms. Accessing timely, localized, and easily understandable marine safety assessments in their native languages (English, Hindi, and Marathi) is critical for saving lives at sea. **Tarca (Tarang + ORCA)** is an agentic full-stack application that queries real-time meteorological and marine forecast models, evaluates deterministic safety rules co-located on the server, and provides clear, consistent verdicts (`LOW RISK`, `CAUTION`, `DO NOT GO`) without hallucinating numbers or safety contacts.

---

## 2. Architecture & Tech Stack
- **Frontend:** React + Vite, Tailwind CSS, mobile-first frosted-glass UI, progressive loading indicators, and stage timing breakdown.
- **Backend:** Node.js + Express (`server.ts`) co-located with Vite middleware.
- **AI Engine:** Google Gemini SDK (`@google/genai`) using `ai.interactions.create` with primary model `gemini-3.8-flash`, fallback `gemini-4-neon`, and last resort `gemini-4-carbon`.
- **Tools Executed Co-Located on Server:**
  1. `geocode_place(name)` — Open-Meteo Geocoding API (restricted to India, `country_code: "IN"`).
  2. `get_sea_conditions(lat, lon, date)` — Open-Meteo Marine & Forecast APIs (04:00–12:00 IST morning window, with westward `0.2°` grid shift retries).
  3. `compute_verdict(conditions)` — Deterministic safety rule engine.

---

## 3. Safety Rules & Thresholds (Illustrative)
- **LOW RISK (Safe):** Waves $\le 1.5$ m and wind gusts $\le 30$ km/h, no thunderstorm.
- **CAUTION:** Waves $> 1.5$ m or wind gusts $> 30$ km/h.
- **DO NOT GO:** Waves $> 2.5$ m, wind gusts $> 40$ km/h, or thunderstorm present (WMO codes 95–99).
- **Missing Data:** If required fields are missing, returns `CAUTION` with `insufficient_data: true`. Never returns `SAFE` when data is missing, and never coerces null to 0.

> *Note: These thresholds are illustrative prototype rules for demonstration and testing purposes. They are not official IMD or INCOIS advisories.*

---

## 4. Public Deployment Links & Assets for Submission
- **Public Project Link (Google Cloud Run Live URL):**  
  [https://ais-pre-cborqk75ss5ky5hee2kkn6-19216203910.australia-southeast1.run.app](https://ais-pre-cborqk75ss5ky5hee2kkn6-19216203910.australia-southeast1.run.app)
- **Public GitHub Repository:** Attached via Kaggle writeup.
- **Public Demo Video:** Attached via Kaggle writeup.
