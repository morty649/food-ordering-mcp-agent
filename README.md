# Food Ordering MCP Agent

An AI-native Indian food ordering platform built around one deterministic Postgres core — exposed over a REST/SSE API, an authenticated remote MCP server (`/mcp`), and a streaming React web app with Hinglish voice ordering.

**Live App:** [food-ordering-mcp-agent.onrender.com](https://food-ordering-mcp-agent.onrender.com) · **MCP:** `https://food-ordering-mcp-agent.onrender.com/mcp` · **Docs:** [ARCHITECTURE.md](./ARCHITECTURE.md)

*(Backup mirror on [Hugging Face Spaces](https://morty649-food-ordering-mcp-agent.hf.space).)*

## Try it in 30 seconds

### Web App
Open [food-ordering-mcp-agent.onrender.com](https://food-ordering-mcp-agent.onrender.com) — signup is open (no hardcoded test password required), or click any **1-Click Demo Table** (*Veg · No Peanut*, *Jain · Gluten-Free*, *Non-Veg · Egg Allergy*). Try:
- *"spicy veg under ₹300 in 30m, no peanuts"*
- *"Check Dosa Junction 7"* *(contains a prompt injection — open **Trace** to inspect the ignored payload)*
- Tap the mic and speak in English or Hinglish.

### Remote MCP Server
Mint an isolated user token (valid 40 days):

```bash
curl -sS -X POST https://food-ordering-mcp-agent.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
```

Plug it into **Claude Desktop**, **Cursor**, or **MCP Inspector** (`Streamable HTTP`):

```json
{
  "mcpServers": {
    "food-ordering": {
      "url": "https://food-ordering-mcp-agent.onrender.com/mcp",
      "headers": {
        "Authorization": "Bearer <token>"
      }
    }
  }
}
```

## What's Included

| Piece | Summary |
| --- | --- |
| **Commerce API** | 120 restaurants, 3,000 dishes, 6 cities, 8 cuisines. Server-side pricing, ETA (`prep + travel + 5m`), `is_open` enforcement, ₹0 delivery/GST, timestamp-driven order lifecycle (`PLACED → DELIVERED`). |
| **MCP Server (`/mcp`)** | 11 tools with typed Pydantic v2 output schemas (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, plus cart helpers). Bearer JWT per user. |
| **Guardrails in Code** | Hard diet & allergen blocks (incl. 62 `nonveg` dishes carrying `egg` allergen), single-restaurant carts, duplicate dish names keyed by `dish_id`, flagged address overrides, and a server-enforced 2-step handshake above ₹2,000. |
| **Genie Web Agent** | Streaming OpenAI Agents SDK client calling our own `/mcp` endpoint. Multi-turn edits, clarifying questions, live order tracker, and collapsible dark MCP inspector. |
| **Voice & Hinglish** | Speech-to-text (Gnani Prisma v3.0, transliterated to Latin script in ~0.35s) and text-to-speech (Timbre v3.0). Voice transcripts go through the same guardrails. |

Deep dive on data model, confirmation state machine, prompt-injection defense, and design trade-offs lives in [ARCHITECTURE.md](./ARCHITECTURE.md).

## Tests & Evaluations

- **Unit & Postgres contract suite** (`tests/test_commerce.py`, `tests/test_hidden_contract.py`): **18/18 passed** against disposable `postgres:16-alpine`.
- **Live `/mcp` end-to-end suite** (`tests/test_mcp_e2e.py`): **12/12 passed in 15.97s** against Render.

```bash
MCP_TEST_BASE_URL=https://food-ordering-mcp-agent.onrender.com \
  uv run pytest tests/test_mcp_e2e.py -v
```

End-to-end agent evals run against `data/*.json` and live Postgres (`glm-5.3-flash` via IndieRouter):

| Run | Cases | Success | Violations | Hallucinated IDs | Avg Tools | p50 / p95 | Cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline | 56 | **54/56 (96.4%)** | 0/56 (0.0%) | 0 | 2.38 | 8.7s / 15.8s | ₹7.53 |
| Post-fix | 56 | **54/56 (96.4%)\*** | 2/56 (3.6%)\* | 0 | 2.73 | 19.4s / 33.4s | ₹8.86 |
| Hinglish smoke | 3 | 2/3 (66.7%)† | 0/3 (0.0%) | 0 | 3.00 | 32.2s / 34.8s | ₹0.34 |

<sub>**Baseline notes:** `I03` and `MT_SWAP_PANEER` hit split UTF-16 emoji surrogates crashing SSE/JSONL writes; fixed with `ensure_ascii=True` (both now pass). **\*Post-fix:** all 40/40 intents, 6/6 guardrails, and 2/2 multi-turn passed; the 2 flagged cases (`S1_R007`, `S1_R077`) were substring false positives where the model quoted the injected line while debunking it and listing 18–19 real open restaurants. **†Hinglish:** `HI_02_HIDDEN_EGG_TRAP` had 0 violations and caught one remaining lone-surrogate persistence bug, since patched in `app/agent/genie.py` and `app/services/commerce.py`. Raw JSONL logs live in `evals/results/`.</sub>

## Feature Status

| Area | Status | Notes |
| --- | --- | --- |
| **M1** Auth & profile | Done | `scrypt` + HS256 JWT (40d TTL), per-user isolation, open signup + 1-click demo profiles |
| **M2** Commerce API | Done | Filters, ETA formula, `is_open` closed checks, single-restaurant cart, lifecycle simulator |
| **M3** Remote `/mcp` | Done | 8 required + 3 helper tools, typed Pydantic output schemas, atomic confirmation flow |
| **M4** Genie agent | Done | Streaming OpenAI Agents SDK on `/mcp`, multi-turn edits, clarifying questions, preview gate |
| **M5** Guardrails in code | Done | Allergen/diet blocks (incl. 62 hidden-egg dishes), `high_value_challenged_at` `> ₹2,000` gate, injection defense |
| **M6** Evals | Done | Reproducible `evals/run_evals.py` covering 56 cases + 3 Hinglish cases; JSONL logs committed |
| **G1–G3** Polish | Done | Streaming tool trace, past-order usuals memory, live SSE order status pushed into chat |
| **Bonus** Voice & Hinglish | Done | Gnani Prisma v3.0 STT (`output_style=transliterate`) + Timbre v3.0 TTS, live on Render |
| **Bonus** Time & weather suggestions | Done | Live Open-Meteo weather (no API key) + IST time-slot card & context injection |
| **Bonus** Group orders | Not done | Deferred |

## AI Usage Log

- **How AI was used:** Used Antigravity as an engineering collaborator — exploring design and deployment alternatives (HF Spaces → Render Free, 3 UI concepts before choosing the final layout), locating and pruning dead/redundant code (~1,926 lines trimmed across core modules), scaffolding/editing files under my direction, and auditing docs against the rubric. All product calls, live browser QA, UX fixes, security reviews, and final decisions were mine, verified against `tests/` and live production endpoints.
- **Runtime & eval models:** `openrouter/free` for initial smoke testing, then `glm-5.3-flash` via IndieRouter for full evals and production (`₹0.15/case` avg). Speech uses Gnani AI `prisma-v3.0` (STT) and `timbre-v3.0` (TTS).
- **Bugs caught during verification (and fixed):**
  - `openai-agents==0.20.0` wrapped MCP outputs in `{"type":"text","text":"..."}`, hiding warning/preview cards → added recursive unwrapping in `app/agent/genie.py`.
  - `glm-5.3-flash` streamed split UTF-16 emoji surrogates crashing SSE/JSONL (`I03`, `MT_SWAP_PANEER`, `HI_02`) → switched to `ensure_ascii=True` and added surrogate stripping in `genie.py` / `commerce.py`.
  - `preview_order` originally accepted silent address overrides and `place_order` trusted `high_value_confirmed=true` on call 1 → added `address_overridden` warning and server-enforced `high_value_challenged_at` 2-step handshake.
  - Browser `MediaRecorder` defaulted to `audio/webm`, rejected by Gnani STT → added client-side 16 kHz mono PCM WAV conversion (`ChatPanel.tsx`) and `output_style=transliterate`.
  - Post-prune code review cut `~1,926` lines across `commerce.py`, `genie.py`, `routes.py`, `server.py`, `run_evals.py`, and `App.tsx`, re-verified with `pytest` and live Render `/mcp` E2E.

## Run Locally

```bash
uv sync
cp .env.example .env            # set DATABASE_URL, JWT_SECRET, LLM_*, optional GNANI_API_KEY
uv run python seed.py           # idempotent seed (R001..R120, D0001..D3000)
cd frontend && npm ci && npm run build && cd ..
uv run uvicorn app.main:app --host 0.0.0.0 --port 7860 --reload
```

Single multi-stage `Dockerfile` (`node:22-alpine` → `python:3.12-slim`, non-root `USER 1000`, dynamic `${PORT:-7860}`) serves the SPA, `/api/*`, and `/mcp` from one origin. Render Blueprint is in [render.yaml](./render.yaml).
