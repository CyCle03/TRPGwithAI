# `trpg-with-ai` (`ai-gm-dungeon-world`) Agent Guide

## Turn-0 Environment & Coordinates
- **Stack:** Node.js, Express 5, Socket.IO 4, `@anthropic-ai/sdk`, `@google/genai`.
- **Dependencies:** `node_modules/` is pre-installed in `/home/ubuntu/trpg-with-ai`. Do not run `npm install` unprompted.
- **Key Paths:**
  - `server/index.js` (entry), `server/aiGM.js`, `server/auth.js`, `server/gameSession.js`, `server/rulesEngine.js`, `server/urlGuard.js`, `server/providers/`
  - `public/` (client), `data/`, `test/openai-language.test.js`, `test/url-guard.test.js`
  - `BRIEF.md`, `README.md`

## Verification Gate
- Run all unit tests: `npm test` (`node --test test/*.test.js`)

## Execution Rules
- Batch independent `read_file` calls in one turn; use a single script for cross-file audits.
- Use **TDD Fail-First** for bugfixes and new rules/guards (`node --test` failure first → fix → `npm test`).
- Never read, print, or commit `.env` API keys (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, etc.); run a read-only cross-model review on `server/auth.js` or `server/urlGuard.js` changes.
