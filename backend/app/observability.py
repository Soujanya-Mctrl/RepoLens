import json
import logging
import time
from contextvars import ContextVar
from datetime import UTC, datetime
from typing import Any

from agents import Agent, RunContextWrapper, RunHooks, Tool

request_id_var: ContextVar[str] = ContextVar("request_id", default="-")

_logger = logging.getLogger("repolens.trace")
if not _logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(message)s"))
    _logger.addHandler(_handler)
    _logger.setLevel(logging.INFO)
    _logger.propagate = False


def log_trace(stage: str, event: str, **fields: Any) -> None:
    """Emit a single-line JSON trace record correlated by the active request_id."""
    payload: dict[str, Any] = {
        "ts": datetime.now(UTC).isoformat(),
        "request_id": request_id_var.get(),
        "stage": stage,
        "event": event,
    }
    for key, value in fields.items():
        if value is not None:
            payload[key] = value
    _logger.info(json.dumps(payload, default=str))


class RepoLensRunHooks(RunHooks[Any]):
    """Agents SDK lifecycle hooks that log agent and tool spans with request_id."""

    def __init__(self) -> None:
        self._agent_starts: dict[str, float] = {}
        self._tool_starts: dict[str, float] = {}

    async def on_agent_start(
        self, context: RunContextWrapper[Any], agent: Agent[Any]
    ) -> None:
        self._agent_starts[agent.name] = time.perf_counter()
        log_trace("agent", "agent_start", agent=agent.name)

    async def on_agent_end(
        self, context: RunContextWrapper[Any], agent: Agent[Any], output: Any
    ) -> None:
        started = self._agent_starts.pop(agent.name, None)
        duration_ms = (
            round((time.perf_counter() - started) * 1000) if started is not None else None
        )
        log_trace("agent", "agent_end", agent=agent.name, duration_ms=duration_ms)

    async def on_tool_start(
        self, context: RunContextWrapper[Any], agent: Agent[Any], tool: Tool
    ) -> None:
        key = f"{agent.name}:{tool.name}"
        self._tool_starts[key] = time.perf_counter()
        log_trace("tool", "tool_start", agent=agent.name, tool=tool.name)

    async def on_tool_end(
        self, context: RunContextWrapper[Any], agent: Agent[Any], tool: Tool, result: str
    ) -> None:
        key = f"{agent.name}:{tool.name}"
        started = self._tool_starts.pop(key, None)
        duration_ms = (
            round((time.perf_counter() - started) * 1000) if started is not None else None
        )
        log_trace(
            "tool",
            "tool_end",
            agent=agent.name,
            tool=tool.name,
            duration_ms=duration_ms,
            result_chars=len(result),
        )
