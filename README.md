# RealDeadline — When is it actually too late?

Official dates tell you when doors close. **RealDeadline** reconstructs hidden dependencies and backward-schedules when you actually need to start.

## What it does
- **Deterministic critical-path scheduling** (no AI required for date math): computes your *Advertised deadline*, *Last comfortable submission*, *Last day to request supporting documents*, *Last safe day to begin*, and *Time remaining to act*.
- **Supports calendar days or business days** (skipping weekends), customizable safety buffer, and cycle-checked prerequisite links.
- **7 built-in scenario templates**: Scholarship, Passport renewal, Conference paper, Travel / Visa, Grant, Insurance claim, and School admission.
- **Interactive SVG backward-schedule timeline** with dependency arrows, hatched buffer zone, `TODAY` line, and click-to-focus cards.
- **Optional multi-provider extraction** for messy announcements (`.txt`, `.eml`, `.md`, PDFs, screenshots):
  - **No AI (Local Rules)** — offline regex/heuristic parser (default).
  - **Browser Embedded AI** — Chrome Built-in AI (Prompt API / Gemini Nano) & WebLLM (WebGPU).
  - **Local AI Server** — Ollama (`/api/chat` & `/api/tags`) and OpenAI-compatible servers (LM Studio, llama.cpp, LocalAI).
  - **Cloud LLM APIs (BYOK)** — OpenAI, Google Gemini, Anthropic Claude, OpenRouter, and custom OpenAI-compatible endpoints (keys stay strictly in your browser's `localStorage`).
- **Offline-first PWA** with Service Worker caching, `.ics` calendar export, and JSON backup import/export.

## Run locally
No build step required. Serve the directory with any static server:
```bash
python3 -m http.server 4173
```
Then open `http://localhost:4173`.
