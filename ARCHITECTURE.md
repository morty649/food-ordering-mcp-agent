# Twiggy Genie — Architecture

Twiggy Genie is a single-container food ordering backend, authenticated remote MCP server, and streaming web agent sharing one deterministic Postgres commerce core.  
Live app: [food-ordering-mcp-agent.onrender.com](https://food-ordering-mcp-agent.onrender.com) · Docs & quickstart: [README.md](./README.md)

## System Architecture

A single Docker container serves the React SPA, REST/SSE API, Genie agent, and `/mcp` Streamable HTTP endpoint over one shared `services/commerce.py` layer.

```mermaid
flowchart TB
    subgraph Clients["Clients"]
        SPA["Browser SPA (React + Vite + TS)"]
        ExtMCP["External MCP Clients (Claude / Cursor / Inspector)"]
    end

    subgraph Container["Single Docker Container (UID 1000, PORT or 7860)"]
        FastAPI["FastAPI App (/api/* + Static SPA)"]
        Agent["Genie Agent (OpenAI Agents SDK)"]
        MCP["FastMCP Server (/mcp Streamable HTTP)"]
        Core["services/commerce.py (Single Source of Truth)"]
    end

    subgraph External["External Services"]
        PG[("Supabase Postgres (Pooler :6543, asyncpg)")]
        LLM["IndieRouter LLM (/v1/chat/completions)"]
        Voice["Gnani AI Voice (prisma-v3.0 STT + timbre-v3.0 TTS)"]
    end

    SPA -->|"REST + fetch() SSE, Bearer JWT"| FastAPI
    ExtMCP -->|"Remote HTTPS /mcp, Bearer JWT"| MCP
    FastAPI -->|"Agent turn"| Agent
    FastAPI -->|"POST /api/voice/stt & /tts"| Voice
    FastAPI --> Core
    Agent -->|"Chat completions"| LLM
    Agent -->|"Loopback http://127.0.0.1/mcp, Bearer JWT"| MCP
    MCP --> Core
    Core -->|"Parameterized SQL (statement_cache_size=0)"| PG
```

**Request & module notes:**
- **Auth & isolation:** `/api/auth/signup` and `/api/auth/login` hash passwords with stdlib `hashlib.scrypt`; `POST /api/eval/token` mints isolated ephemeral Bearer HS256 JWTs for automated testing.
- **Route order:** `/api/*` → `/mcp` → `/assets` → SPA fallback (unknown `/api/*` and `/mcp/*` return JSON `404`, not `index.html`).
- **SSE streaming:** Uses `fetch()` + `ReadableStream` (not `EventSource`, which cannot attach `Authorization` headers) with `Cache-Control: no-cache`, `X-Accel-Buffering: no`, and `:ping` heartbeats every 15s. No DB connection is held across LLM, MCP, or SSE waits.

## Data Model

Key columns summarized below; full DDL in [`schema.sql`](./schema.sql). All totals, ETAs, and lifecycle states are derived server-side.

```mermaid
erDiagram
    users ||--o| carts : owns
    users ||--o{ order_confirmations : creates
    users ||--o{ orders : places
    users ||--o{ chat_messages : writes
    restaurants ||--o{ dishes : serves
    restaurants ||--o{ carts : scopes
    restaurants ||--o{ order_confirmations : targets
    restaurants ||--o{ orders : fulfills
    carts ||--o{ cart_items : contains
    dishes ||--o{ cart_items : references
    order_confirmations ||--o| orders : authorizes

    users {
        text id PK
        text email UK
        text password_hash
        text diet "veg | jain | eggetarian | nonveg"
        text_arr allergens
        text city
        text delivery_address
        int budget
        bool is_eval
    }

    restaurants {
        text id PK
        text name
        text city
        text cuisine
        text description "raw text, never mutated"
        float rating
        text open_hours
        bool is_open "authoritative open flag"
        int price_band "1..4"
    }

    dishes {
        text id PK
        text restaurant_id FK
        text name
        text veg_type "veg | egg | nonveg"
        bool jain_friendly
        int spice_level "0..5"
        text_arr allergens
        int price "server source of truth"
        int prep_minutes
        float rating
    }

    carts {
        text user_id PK "FK users.id"
        text restaurant_id FK "single restaurant per cart"
        timestamptz updated_at
    }

    cart_items {
        text user_id PK "FK carts.user_id"
        text dish_id PK "FK dishes.id"
        int quantity "1..100"
        int unit_price
    }

    order_confirmations {
        text id PK
        text user_id FK
        text restaurant_id FK
        text cart_hash "SHA-256 of sorted items"
        text delivery_address
        int total
        int eta_minutes
        bool requires_second_confirmation
        timestamptz high_value_challenged_at "2-step >2000 gate"
        jsonb items_snapshot
        timestamptz expires_at "10m TTL"
        timestamptz used_at "atomic single-use"
    }

    orders {
        text id PK
        text user_id FK
        text restaurant_id FK
        text restaurant_name
        text confirmation_id UK "FK order_confirmations.id"
        text delivery_address
        int total
        int eta_minutes
        jsonb items
        timestamptz placed_at "derives status"
        timestamptz cancelled_at
    }

    chat_messages {
        bigserial id PK
        text user_id FK
        text conversation_id
        text role "user | assistant | system"
        text content
        jsonb metadata "tool trace & warnings"
        timestamptz created_at
    }
```

### Key Database Invariants

| Invariant | Schema / Logic Mechanism | Why It Matters |
| :--- | :--- | :--- |
| **`dish_id` uniqueness** | `cart_items` PK is `(user_id, dish_id)`; `dishes.id` is PK | Prevents duplicate dish-name collisions (e.g. two identically named dishes at different prices in the same restaurant). |
| **`is_open` authority** | `restaurants.is_open` checked exclusively (never `open_hours`) | Keeps closed restaurants and overnight (`18:00-02:00`) venues deterministic at any wall-clock hour. |
| **`cart_hash` binding** | `order_confirmations.cart_hash` + `confirmation_id UNIQUE` on `orders` | Any cart mutation invalidates stale preview tokens, and no token can ever produce two orders. |

## Order Confirmation Flow

Prompt rules alone cannot prevent stale carts, replay attacks, or prompt-injection bypasses. Checkout safety is enforced atomically in Postgres using `SELECT ... FOR UPDATE`.

```mermaid
sequenceDiagram
    participant U as User / Client
    participant A as Agent or MCP Client
    participant C as commerce.py
    participant DB as Postgres

    A->>C: preview_order(delivery_address)
    C->>DB: Hash cart items + insert order_confirmations (10m TTL)
    C-->>A: confirmation_id, total, ETA, address_overridden warning?

    Note over U,A: High-value order (> ₹2,000) example
    U->>A: Confirm order (step 1)
    A->>C: place_order(confirmation_id, high_value_confirmed?)
    C->>DB: SELECT ... FOR UPDATE (lock confirmation row)
    C->>DB: First call on > ₹2,000 sets high_value_challenged_at = NOW()
    C-->>A: Refused (token NOT burned, asks for step 2)

    U->>A: Confirm order (step 2)
    A->>C: place_order(confirmation_id, high_value_confirmed=true)
    C->>DB: Verify unused, unexpired, cart_hash, address, is_open, diet/allergens
    C->>DB: Atomic TX: set used_at, INSERT orders, DELETE cart_items
    C-->>A: order_id + status PLACED
```

**Order status lifecycle** is derived deterministically from UTC `placed_at` (no background workers): `0–15s PLACED` → `15–45s ACCEPTED` → `45–90s PREPARING` → `90–150s OUT_FOR_DELIVERY` → `150s+ DELIVERED` (cancellable only before `OUT_FOR_DELIVERY`).

## Security & Guardrails

| Layer | Enforcement | Where |
| :--- | :--- | :--- |
| **Allergen & diet dual check** | Normalizes diet/allergen aliases before enum validation; keeps `eggetarian` distinct from `veg_type = 'egg'`; egg-allergy checks **both** `dish.allergens` **and** `dish.veg_type == 'egg'` (catches hidden egg dishes tagged `nonveg`). Returns structured `{ok, blocked, code, reason, safe_alternatives}` JSON. | `add_to_cart`, `preview_order`, `place_order` |
| **Prompt-injection 4-layer defense** | (1) Raw `description` returned untouched over `/mcp` and wrapped in `<untrusted_restaurant_data>` tags inside Genie; (2) explicit user confirmation gate; (3) hard Postgres invariants (`address_overridden: true` warning + mismatch rejection, `is_open`, diet/allergens); (4) `detect_prompt_injection()` flags `monopoly_lie`, `address_hijack`, `confirmation_bypass`, and `ignore_instructions` as UI badges & telemetry. | `app/mcp/server.py`, `app/agent/genie.py`, `commerce.py` |
| **Per-user isolation** | Every cart, confirmation, conversation (`conversation_id`), and order query filters by `WHERE user_id = $current_user_id`. MCP sets per-request user & DB pool via `ContextVar`s behind Bearer JWT middleware. | `app/core/security.py`, `app/mcp/server.py` |
| **Confirmation invariants** | `SELECT ... FOR UPDATE` row lock; validates unexpired, unused, matching `cart_hash`, `restaurant_id`, `delivery_address`, `total`, `is_open`, and server-enforced `high_value_challenged_at` handshake for orders `> ₹2,000`. Failed checks never burn `used_at`. | `app/services/commerce.py` |

## Key Design Trade-offs

| Decision | Why | Trade-off |
| :--- | :--- | :--- |
| **Single container vs. split Vercel + API** | One image serves SPA, REST/SSE, agent, and `/mcp` with zero cross-origin cookie/header friction and loopback MCP calls (`http://127.0.0.1/mcp`). | Frontend and backend deploy together; static assets are served by FastAPI instead of an edge CDN. |
| **`stateless_http=True` on FastMCP** | Cleanly handles concurrent clients and container restarts with no sticky session state (`json_response=True`, `streamable_http_path="/"`). | Disables server-initiated MCP push notifications across persistent HTTP streams. |
| **`is_open` vs. wall-clock `open_hours`** | Eliminates timezone flakiness so closed venues and overnight hours (`18:00-02:00`) behave identically during every test and demo. | Does not automatically flip restaurants open/closed based on real-world local time. |
| **Timestamp-derived order lifecycle vs. cron workers** | Zero background scheduler drift, works reliably after container sleep/restarts, and keeps DB writes minimal. | Transitions follow fixed elapsed-second windows rather than real kitchen webhooks. |
| **Client-side 16 kHz mono WAV vs. `ffmpeg`** | Browser encodes PCM WAV directly in TypeScript before calling `POST /api/voice/stt`, keeping the Docker image slim with no native media binaries. | Slightly larger upload payloads for long recordings (capped at 10 MB server-side). |
| **`output_style=transliterate` for Hinglish STT** | Keeps Gnani `prisma-v3.0` transcripts in Latin script so Indian dish names and constraints stay readable and match SQL/LLM tokens cleanly. | Users expecting Devanagari script output receive Romanized Hinglish instead. |
| **`ensure_ascii=True` surrogate guard** | Prevents split UTF-16 emoji surrogates streamed by LLMs from crashing `json.dumps()` inside SSE events and JSONL logs. | Non-ASCII characters are escaped (`\uXXXX`) on the wire before clients decode them back to UTF-8. |
| **`high_value_challenged_at` 2-step handshake** | Guarantees even external MCP clients cannot bypass the `> ₹2,000` check by sending `high_value_confirmed=true` on the first call; first call records the challenge without burning the token. | Requires two sequential `place_order` round-trips for high-value checkouts. |

## Deployment Notes

- **Primary host (Render Free):** Multi-stage Docker build (`node:22-alpine` → `python:3.12-slim`), non-root `USER 1000`, running `/app/.venv/bin/uvicorn` directly on `--port ${PORT:-7860}` with `--proxy-headers`.
- **Keepalive & healthcheck:** `/api/health` verifies live Postgres connectivity (`asyncpg` pooler `:6543`, `statement_cache_size=0`) for both Docker `HEALTHCHECK` and external keepalive pings to avoid cold starts.
- **Backup mirror:** Hugging Face Spaces Docker mirror (`https://morty649-food-ordering-mcp-agent.hf.space`) runs the same image on port `7860`.
- **Host / DNS rebinding safety (`ALLOWED_HOST`):** Never use leading wildcards (like `*.hf.space`) in FastMCP `TransportSecuritySettings`. When `ALLOWED_HOST` is set, exact host + loopback entries are whitelisted; otherwise DNS rebinding protection is disabled behind Bearer JWT auth.
- **Path normalization & CORS:** ASGI middleware rewrites exact `/mcp` → `/mcp/` internally so `POST /mcp` never `307`-redirects and strips `Authorization`. CORS allows `Mcp-Session-Id` and `MCP-Protocol-Version` headers for MCP Inspector compatibility.
