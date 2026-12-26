"""Structured logging with short request IDs and stage timing helper."""

from __future__ import annotations

import logging
import time
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Iterator

request_id_var: ContextVar[str] = ContextVar("request_id", default="-")


class _RequestIdFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.request_id = request_id_var.get()
        return True


def configure_logging(level: str = "INFO") -> None:
    root = logging.getLogger()
    root.setLevel(level.upper())
    if not root.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(
            logging.Formatter(
                fmt="%(asctime)s %(levelname)s [rid=%(request_id)s] %(name)s: %(message)s",
                datefmt="%Y-%m-%dT%H:%M:%S",
            )
        )
        root.addHandler(handler)
    for handler in root.handlers:
        if not any(isinstance(f, _RequestIdFilter) for f in handler.filters):
            handler.addFilter(_RequestIdFilter())


def new_request_id() -> str:
    return uuid.uuid4().hex[:8]


@contextmanager
def log_stage(logger: logging.Logger, stage: str, **fields: object) -> Iterator[None]:
    """Log elapsed milliseconds for a named operation."""
    start = time.perf_counter()
    try:
        yield
    finally:
        elapsed_ms = (time.perf_counter() - start) * 1000.0
        extra = " ".join(f"{k}={v}" for k, v in fields.items())
        suffix = f" {extra}" if extra else ""
        logger.info("stage=%s ms=%.1f%s", stage, elapsed_ms, suffix)
