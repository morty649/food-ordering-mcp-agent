"""FastAPI entrypoint for Twiggy Genie.

Route order: /api/* -> /mcp -> /assets -> SPA catch-all (404 for unknown /api/* or /mcp/*).
Lifespan opens the asyncpg pool (statement_cache_size=0) and enters FastMCP's
session_manager.run() cleanly.
"""

from __future__ import annotations

import logging
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.types import ASGIApp, Receive, Scope, Send

from app.api.routes import router as api_router
from app.core.config import get_settings
from app.core.logging import configure_logging, new_request_id, request_id_var
from app.db.pool import DatabasePool

logger = logging.getLogger(__name__)
ROOT_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIST = ROOT_DIR / "frontend" / "dist"


class _RequestIdAndMcpPathMiddleware:
    """Pure ASGI middleware that:
    1. Attaches a short request_id to logs and X-Request-Id response header.
    2. Rewrites exact '/mcp' -> '/mcp/' internally so POST /mcp never 307-redirects.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            path = scope.get("path", "")
            if path == "/mcp":
                scope = dict(scope)
                scope["path"] = "/mcp/"
                if scope.get("raw_path") == b"/mcp":
                    scope["raw_path"] = b"/mcp/"

            rid = new_request_id()
            token = request_id_var.set(rid)

            async def send_with_rid(message: Any) -> None:
                if message["type"] == "http.response.start":
                    headers = list(message.get("headers", []))
                    headers.append((b"x-request-id", rid.encode("ascii")))
                    message = {**message, "headers": headers}
                await send(message)

            try:
                await self.app(scope, receive, send_with_rid)
            finally:
                request_id_var.reset(token)
        else:
            await self.app(scope, receive, send)


def _load_mcp_module() -> tuple[Any, Any] | tuple[None, None]:
    try:
        from app.mcp.server import build_mcp_asgi_app, mcp  # type: ignore[import-not-found]

        return mcp, build_mcp_asgi_app
    except ImportError as exc:
        logger.warning("app.mcp.server not available yet (%s); /mcp mount skipped.", exc)
        return None, None


def create_app() -> FastAPI:
    settings = get_settings()
    configure_logging(settings.log_level)

    mcp_instance, build_mcp_asgi_app = _load_mcp_module()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        async with AsyncExitStack() as stack:
            db_pool = DatabasePool(settings.database_url)
            await db_pool.connect()
            app.state.db_pool = db_pool
            logger.info("Connected to Postgres pool (statement_cache_size=0).")
            stack.push_async_callback(db_pool.close)

            if mcp_instance is not None and hasattr(mcp_instance, "session_manager"):
                await stack.enter_async_context(mcp_instance.session_manager.run())
                logger.info("FastMCP session_manager started.")

            yield

    app = FastAPI(
        title="Twiggy Genie API",
        version="0.1.0",
        lifespan=lifespan,
    )

    cors_origins = settings.cors_origin_list()
    allow_creds = "*" not in cors_origins
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=allow_creds,
        allow_methods=["*"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "Accept",
            "Mcp-Session-Id",
            "MCP-Protocol-Version",
        ],
        expose_headers=["Mcp-Session-Id", "X-Request-Id"],
    )
    app.add_middleware(_RequestIdAndMcpPathMiddleware)

    # 1. REST & SSE API routes (/api/*)
    app.include_router(api_router)

    # 2. Remote MCP server (/mcp)
    if build_mcp_asgi_app is not None:
        mcp_app = build_mcp_asgi_app(lambda: app.state.db_pool)
        app.mount("/mcp", mcp_app)

    # 3. Built SPA static assets (/assets)
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    # 4. SPA catch-all (return JSON 404 for unknown /api/* or /mcp/*)
    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa_fallback(full_path: str, request: Request) -> Any:
        if full_path.startswith("api/") or full_path == "api":
            return JSONResponse(status_code=404, content={"detail": "API endpoint not found."})
        if full_path.startswith("mcp/") or full_path == "mcp":
            return JSONResponse(status_code=404, content={"detail": "MCP endpoint not found."})

        if FRONTEND_DIST.is_dir():
            candidate = (FRONTEND_DIST / full_path).resolve()
            if (
                full_path
                and candidate.is_file()
                and FRONTEND_DIST.resolve() in candidate.parents
            ):
                return FileResponse(str(candidate))
            index_file = FRONTEND_DIST / "index.html"
            if index_file.is_file():
                return FileResponse(str(index_file))

        raise HTTPException(
            status_code=404,
            detail="Frontend build not found. Run 'npm run build' in frontend/.",
        )

    return app


app = create_app()
