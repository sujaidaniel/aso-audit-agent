# ASO Audit Agent

TypeScript chat app built with Next.js and Mastra. Paste an Apple App Store URL, confirm the listing, and receive a full ASO audit streamed back in real time.

## Setup

```bash
npm install
cp .env.example .env   # then fill in your NVIDIA NIM API key
npm run dev
```

Open `http://localhost:3000`.

## Environment variables

| Variable | Description |
|---|---|
| `NVIDIA_NIM_API_KEY` | NVIDIA NIM API key (`nvapi-...`) |
| `NIM_BASE_URL` | NIM inference endpoint (default shown in `.env.example`) |
| `NIM_MODEL_ID` | Model to use — `meta/llama-3.1-70b-instruct` required for reliable instruction following |

## Flow

1. User pastes an App Store URL.
2. Server extracts the app id + storefront country, calls the iTunes Lookup API, and replies with the app name, subtitle, developer, rating, and icon — asking "Is this the app you meant?"
3. On confirmation, the server fetches the top 3 competitor apps from the iTunes Search API, then streams a full ASO audit back token by token.
4. Audit covers 10 weighted dimensions (title, subtitle, keyword field, description, screenshots, preview video, ratings, icon, conversion signals, competitive position) and outputs a score card, quick wins, high-impact changes, strategic recommendations, and a competitor comparison table.

## Architecture

```
app/
  page.tsx               — chat UI (streaming NDJSON reader, auto-scroll, state machine)
  api/chat/route.ts      — request router: URL → confirmation → streamed audit

src/
  lib/appstore.ts        — iTunes Lookup + Search API wrappers, URL parsing
  mastra/
    agents/asoAuditAgent.ts   — Mastra Agent wrapping the NIM model
    tools/appStoreTools.ts    — Mastra Tools (extract URL, fetch listing)
    workflows/asoAuditWorkflow.ts  — Mastra Workflow (fetch → audit, non-streaming path)
    skills/asoAuditSkill.ts   — reusable audit system prompt
```

## Decisions

**iTunes API + Firecrawl for complete listing data.** The iTunes Lookup API returns structured JSON (title, rating, description) but omits `trackSubtitle` for many apps and returns empty `screenshotUrls` arrays for others (e.g. ChatGPT, YouTube) even when both are visibly set in the App Store. The App Store page is heavily JavaScript-rendered, so a plain fetch only sees server-side HTML — not the screenshot gallery or the subtitle in the rendered DOM. Firecrawl renders the page fully and uses LLM extraction to pull the subtitle and screenshot counts reliably. iTunes API values are preferred when present; Firecrawl fills the gaps.

**Competitor search by brand name, not category.** The iTunes Search API is called with the app's core brand name (e.g. "ChatGPT" extracted from "ChatGPT: AI tools for daily tasks"), not the category. Searching by category ("Productivity") returns unrelated apps; searching by brand name surfaces the actual competing apps. The top 3 results are serialized into the prompt so the model produces a grounded competitor comparison table rather than hallucinating names or ratings.

**Screenshot data gap handling.** When both iTunes and Firecrawl return no screenshot count, the audit scores screenshots 0 with a "data unavailable" rationale and the overall score denominator drops from 100 to 85 so the app is not penalised for a data gap.

**Stateless confirmation via request body.** The pending listing is round-tripped through the client (`state.pendingListing`) instead of a server session. This keeps the backend stateless and eliminates a database or Redis dependency for what is fundamentally a single-turn handshake.

**Mastra primitives used idiomatically.**
- `Tool` — URL extraction and listing fetch, so the agent could call these itself if given a raw URL.
- `Agent` — wraps the LLM for both the streaming audit path and the workflow's generate call.
- `Workflow` — deterministic two-step pipeline (fetch → audit) used for the non-streaming fallback.
- `Skill` — the audit system prompt is a standalone export so it stays decoupled from the agent instantiation and can be composed or overridden.

**Tools defined but not registered on the agent.** The two Mastra tools (`extractAppStoreUrl`, `fetchAppListing`) in `src/mastra/tools/` are defined using `createTool` and used directly in the workflow steps and route layer. They are intentionally not registered on the agent because the NIM-hosted models used here do not have function calling enabled (`--enable-auto-tool-choice` is not set server-side), and because the route always pre-fetches listing data before the agent runs — so the agent never needs to call tools autonomously. The tool definitions remain the right abstraction for swapping in a function-calling capable model later.

**Always-streaming audit path.** Audit generation is slow (30–90 s). Streaming the response token by token gives the user immediate visual feedback. The non-streaming workflow path is kept as a fallback but the UI always requests `stream: true` on confirmation.

**Competitor data in the prompt.** Before starting the LLM stream, the route calls the iTunes Search API using the app's core brand name (e.g. "ChatGPT" from "ChatGPT: AI tools for daily tasks"), not the category. Searching by category ("Productivity") returns unrelated apps; searching by brand name surfaces the actual competing apps. The top 3 results (excluding the audited app) are serialized into the prompt so the model produces a grounded competitor comparison table rather than hallucinating names or ratings.

**Stream always closes cleanly.** The server emits a `{ type: "done" }` NDJSON event in both the success and error paths. The client resets its stage to `idle` from either the event or the stream-end `finally` block — whichever fires first.

**webpack over Turbopack for dev.** `next dev` defaults to Turbopack in Next.js 16, but zod 3.25+ introduced a `@zod/source` export condition (pointing to TypeScript source files) that Turbopack resolves instead of the compiled output, causing a `Cannot find module` crash at runtime. The `--webpack` flag makes the dev experience consistent with the production build (which uses webpack and passes cleanly).
