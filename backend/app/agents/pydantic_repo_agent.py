from __future__ import annotations

import contextlib
import json
import re
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any

from agents.exceptions import (
    InputGuardrailTripwireTriggered,
    OutputGuardrailTripwireTriggered,
)
from agents.guardrail import GuardrailFunctionOutput
from openai import APIConnectionError, APIStatusError, AsyncOpenAI
from pydantic_ai import (
    Agent,
    ModelHTTPError,
    ModelRetry,
    ModelSettings,
    PromptedOutput,
    RunContext,
    ToolOutput,
    UnexpectedModelBehavior,
    UsageLimitExceeded,
    UsageLimits,
)
from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.providers.openai import OpenAIProvider

from app.agents.repo_agent import (
    DEFAULT_REPO_INSTRUCTIONS,
    EXECUTOR_INSTRUCTIONS,
    PLANNER_INSTRUCTIONS,
    _INJECTION_RE,
    _SECRET_RE,
    AgentRunResult,
    InvestigationPlan,
    RepoContext,
    ToolArchitecture,
    ToolCallTrace,
    UsageMetrics,
    _format_message_with_history,
    _list_repo_files_impl,
    _parse_plan_output,
    _read_repo_file_impl,
    _search_repo_file_impl,
)
from app.observability import log_trace


@dataclass
class RepoDeps:
    """Typed dependency bundle injected into Pydantic AI tools via RunContext[RepoDeps]."""

    repo: RepoContext
    tool_calls: list[ToolCallTrace] = field(default_factory=list)
    on_tool_call: Any = None
    allow_output_retry: bool = True


def build_pydantic_model(client: AsyncOpenAI, model_name: str) -> OpenAIChatModel:
    """Wrap an AsyncOpenAI client (Ollama or Groq) in a Pydantic AI OpenAIChatModel."""
    return OpenAIChatModel(model_name, provider=OpenAIProvider(openai_client=client))


def _check_input_guardrail(text: str) -> None:
    if len(text) > 8000:
        log_trace("guardrail", "input_blocked", engine="pydantic_ai", reason="prompt_too_long")
        raise InputGuardrailTripwireTriggered(
            GuardrailFunctionOutput(
                output_info={"reason": "Prompt exceeds 8000 characters."},
                tripwire_triggered=True,
            )  # type: ignore[arg-type]
        )
    if _INJECTION_RE.search(text):
        log_trace("guardrail", "input_blocked", engine="pydantic_ai", reason="prompt_injection")
        raise InputGuardrailTripwireTriggered(
            GuardrailFunctionOutput(
                output_info={"reason": "Prompt appears to contain instruction-override text."},
                tripwire_triggered=True,
            )  # type: ignore[arg-type]
        )


def _check_output_guardrail(text: str) -> None:
    if _SECRET_RE.search(text):
        log_trace("guardrail", "output_blocked", engine="pydantic_ai", reason="secret_pattern")
        raise OutputGuardrailTripwireTriggered(
            GuardrailFunctionOutput(
                output_info={"reason": "Response contained a secret-like token pattern."},
                tripwire_triggered=True,
            )  # type: ignore[arg-type]
        )


def _record_tool_call(deps: RepoDeps, name: str, arguments: dict[str, object], output: str) -> None:
    preview = output if len(output) <= 220 else output[:220] + "..."
    trace = ToolCallTrace(
        name=name,
        arguments=json.dumps(arguments, ensure_ascii=False),
        output_preview=preview,
        output=output,
    )
    deps.tool_calls.append(trace)
    if deps.on_tool_call is not None:
        deps.on_tool_call(trace)


def _attach_repo_tools(
    agent: Agent[RepoDeps, Any],
    *,
    include_list: bool = True,
    include_search: bool = True,
    include_read: bool = True,
) -> None:
    """Register RepoLens GitHub tools onto a Pydantic AI agent."""
    if include_list:

        @agent.tool
        async def list_repo_files(
            ctx: RunContext[RepoDeps],
            path_prefix: str = "",
            limit: int = 200,
        ) -> str:
            """List files and directories in the pinned repository commit."""
            out = await _list_repo_files_impl(
                ctx.deps.repo, path_prefix=path_prefix, limit=limit
            )
            _record_tool_call(
                ctx.deps,
                "list_repo_files",
                {"path_prefix": path_prefix, "limit": limit},
                out,
            )
            return out

    if include_search:

        @agent.tool
        async def search_repo_file(
            ctx: RunContext[RepoDeps],
            path: str,
            query: str,
            context_lines: int = 3,
            max_matches: int = 10,
        ) -> str:
            """Search for a keyword inside a repository file and return matching lines."""
            out = await _search_repo_file_impl(
                ctx.deps.repo,
                path=path,
                query=query,
                context_lines=context_lines,
                max_matches=max_matches,
            )
            _record_tool_call(
                ctx.deps,
                "search_repo_file",
                {"path": path, "query": query},
                out,
            )
            return out

    if include_read:

        @agent.tool
        async def read_repo_file(
            ctx: RunContext[RepoDeps],
            path: str,
            start_line: int = 1,
            end_line: int | None = None,
        ) -> str:
            """Read a UTF-8 text file from the pinned repository commit."""
            out = await _read_repo_file_impl(
                ctx.deps.repo,
                path=path,
                start_line=start_line,
                end_line=end_line,
            )
            _record_tool_call(
                ctx.deps,
                "read_repo_file",
                {"path": path, "start_line": start_line, "end_line": end_line},
                out,
            )
            return out


def _attach_dynamic_repo_instructions(agent: Agent[RepoDeps, Any]) -> None:
    """Inject pinned repository metadata dynamically from RunContext[RepoDeps]."""

    @agent.instructions
    def _repo_context_instructions(ctx: RunContext[RepoDeps]) -> str:
        rc = ctx.deps.repo
        return (
            f"Pinned target: {rc.owner}/{rc.repo} @ {rc.commit_sha} "
            f"(max_file_lines={rc.max_file_lines}). "
            f"When citing files you read, use exact URLs starting with "
            f"https://github.com/{rc.owner}/{rc.repo}/blob/{rc.commit_sha}/"
        )


_URL_RE = re.compile(r"https?://\S+")
_FILE_EXTS = (
    "py|toml|yaml|yml|json|md|txt|cfg|ini|ts|tsx|js|jsx|rs|go|java|rb|sh|ps1|sql|html|css|lock|env|xml"
)
_FILE_MENTION_RE = re.compile(
    rf"(?<![\w/.-])((?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]+\.(?:{_FILE_EXTS}))(?![\w.-])"
)
_ABSENCE_LINE_RE = re.compile(
    r"\b(?:no|not found|not present|doesn't exist|does not exist|does not contain|do not contain|missing|absent|without)\b",
    re.IGNORECASE,
)


def _collect_opened_paths(deps: RepoDeps) -> set[str]:
    """Collect normalized repository-relative paths already read, searched, or cited."""
    opened: set[str] = set()
    for tc in deps.tool_calls:
        if tc.name in {"read_repo_file", "search_repo_file"}:
            try:
                args = json.loads(tc.arguments)
            except (TypeError, ValueError):
                args = {}
            raw = str(args.get("path", "")).strip().lstrip("./")
            if raw:
                opened.add(raw)
    marker = f"/blob/{deps.repo.commit_sha}/"
    for url in deps.repo.citations:
        if marker in url:
            rel = url.split(marker, 1)[1].split("#", 1)[0].strip().lstrip("./")
            if rel:
                opened.add(rel)
    return opened


def _is_path_opened(mentioned: str, opened_paths: set[str]) -> bool:
    norm = mentioned.strip().lstrip("./")
    return any(p == norm or p.endswith("/" + norm) for p in opened_paths)


def _find_unopened_file_mentions(output: str, opened_paths: set[str]) -> list[str]:
    """Return file paths mentioned in output that were never opened via tools."""
    unopened: list[str] = []
    for line in output.splitlines():
        if _ABSENCE_LINE_RE.search(line):
            continue
        cleaned = _URL_RE.sub(" ", line)
        for match in _FILE_MENTION_RE.finditer(cleaned):
            candidate = match.group(1).lstrip("./")
            if not _is_path_opened(candidate, opened_paths) and candidate not in unopened:
                unopened.append(candidate)
    return unopened


def _attach_citation_validator(agent: Agent[RepoDeps, str]) -> None:
    """Validate that answers cite read files, never leak secrets, and don't cite unread files."""

    @agent.output_validator
    def _validate_grounded_citations(ctx: RunContext[RepoDeps], output: str) -> str:
        _check_output_guardrail(output)

        opened_paths = _collect_opened_paths(ctx.deps)
        unopened = _find_unopened_file_mentions(output, opened_paths)
        if unopened:
            if ctx.deps.allow_output_retry and ctx.retry < 2:
                log_trace(
                    "pydantic_ai",
                    "output_validator_retry",
                    reason="unopened_file_mentioned",
                    attempt=ctx.retry + 1,
                    unopened=unopened[:3],
                )
                raise ModelRetry(
                    "You mentioned file(s) you have not opened yet: "
                    f"{', '.join(unopened[:3])}. "
                    "Call `read_repo_file` on each of those files to verify their actual contents "
                    "and cite their GitHub URLs before answering."
                )
            log_trace(
                "pydantic_ai",
                "output_validator_exhausted" if ctx.deps.allow_output_retry else "output_validator_stream_pass",
                reason="unopened_file_mentioned",
                unopened=unopened[:3],
            )

        citations = ctx.deps.repo.citations
        if not citations:
            return output
        if "https://github.com/" not in output:
            if ctx.deps.allow_output_retry and ctx.retry < 2:
                log_trace(
                    "pydantic_ai",
                    "output_validator_retry",
                    reason="missing_citation",
                    attempt=ctx.retry + 1,
                    available=len(citations),
                )
                raise ModelRetry(
                    "You read repository files but omitted source citations. "
                    f"Include at least one exact GitHub URL from: {', '.join(citations[:3])}"
                )
            log_trace(
                "pydantic_ai",
                "output_validator_exhausted" if ctx.deps.allow_output_retry else "output_validator_stream_pass",
                reason="missing_citation",
                available=len(citations),
            )
        return output


def build_pydantic_repo_agents(model: Any) -> dict[str, Agent[RepoDeps, Any]]:
    """Build single-agent and two-stage (Planner -> Executor) Pydantic AI agents."""
    single: Agent[RepoDeps, str] = Agent(
        model,
        deps_type=RepoDeps,
        name="RepoLens-Pydantic-Tools",
        instructions=DEFAULT_REPO_INSTRUCTIONS,
        retries=2,
    )
    _attach_repo_tools(single, include_list=True, include_search=True, include_read=True)
    _attach_dynamic_repo_instructions(single)
    _attach_citation_validator(single)

    planner_tool: Agent[RepoDeps, InvestigationPlan] = Agent(
        model,
        deps_type=RepoDeps,
        name="RepoLens-Pydantic-Planner",
        instructions=PLANNER_INSTRUCTIONS,
        output_type=ToolOutput(InvestigationPlan),
        retries=2,
    )
    _attach_repo_tools(planner_tool, include_list=True, include_search=False, include_read=False)
    _attach_dynamic_repo_instructions(planner_tool)

    planner_prompted: Agent[RepoDeps, InvestigationPlan] = Agent(
        model,
        deps_type=RepoDeps,
        name="RepoLens-Pydantic-Planner-Prompted",
        instructions=PLANNER_INSTRUCTIONS,
        output_type=PromptedOutput(InvestigationPlan),
        retries=2,
    )
    _attach_repo_tools(planner_prompted, include_list=True, include_search=False, include_read=False)
    _attach_dynamic_repo_instructions(planner_prompted)

    planner_plain: Agent[RepoDeps, str] = Agent(
        model,
        deps_type=RepoDeps,
        name="RepoLens-Pydantic-Planner-Plain",
        instructions=PLANNER_INSTRUCTIONS,
        output_type=str,
        retries=2,
    )
    _attach_repo_tools(planner_plain, include_list=True, include_search=False, include_read=False)
    _attach_dynamic_repo_instructions(planner_plain)

    executor: Agent[RepoDeps, str] = Agent(
        model,
        deps_type=RepoDeps,
        name="RepoLens-Pydantic-Executor",
        instructions=EXECUTOR_INSTRUCTIONS,
        retries=2,
    )
    _attach_repo_tools(executor, include_list=False, include_search=True, include_read=True)
    _attach_dynamic_repo_instructions(executor)
    _attach_citation_validator(executor)

    return {
        "single": single,
        "planner_tool": planner_tool,
        "planner_prompted": planner_prompted,
        "planner_plain": planner_plain,
        "executor": executor,
    }


def _extract_pydantic_usage(usage_obj: Any) -> UsageMetrics | None:
    if usage_obj is None:
        return None
    req = getattr(usage_obj, "requests", 0) or 0
    in_tok = getattr(usage_obj, "input_tokens", None)
    out_tok = getattr(usage_obj, "output_tokens", None)
    tot_tok = getattr(usage_obj, "total_tokens", None)
    if tot_tok is None and in_tok is not None and out_tok is not None:
        tot_tok = in_tok + out_tok
    if req == 0 and in_tok is None and out_tok is None and tot_tok is None:
        return None
    return UsageMetrics(
        requests=int(req),
        input_tokens=in_tok,
        output_tokens=out_tok,
        total_tokens=tot_tok,
    )


def _sum_usage(first: UsageMetrics | None, second: UsageMetrics | None) -> UsageMetrics | None:
    if first is None:
        return second
    if second is None:
        return first
    return UsageMetrics(
        requests=first.requests + second.requests,
        input_tokens=(
            (first.input_tokens or 0) + (second.input_tokens or 0)
            if first.input_tokens is not None or second.input_tokens is not None
            else None
        ),
        output_tokens=(
            (first.output_tokens or 0) + (second.output_tokens or 0)
            if first.output_tokens is not None or second.output_tokens is not None
            else None
        ),
        total_tokens=(
            (first.total_tokens or 0) + (second.total_tokens or 0)
            if first.total_tokens is not None or second.total_tokens is not None
            else None
        ),
    )


async def _run_pydantic_planner(
    agents: dict[str, Agent[RepoDeps, Any]],
    effective_message: str,
    deps: RepoDeps,
    *,
    plan_turns: int,
    model_settings: ModelSettings,
    structured_output: bool,
) -> tuple[str, InvestigationPlan | None, UsageMetrics | None]:
    candidates: list[tuple[str, Agent[RepoDeps, Any]]] = (
        [
            ("tool_output", agents["planner_tool"]),
            ("prompted_output", agents["planner_prompted"]),
            ("plain_text", agents["planner_plain"]),
        ]
        if structured_output
        else [("plain_text", agents["planner_plain"])]
    )

    last_error: Exception | None = None
    for mode_name, planner in candidates:
        try:
            res = await planner.run(
                effective_message,
                deps=deps,
                model_settings=model_settings,
                usage_limits=UsageLimits(request_limit=plan_turns),
            )
            formatted, structured = _parse_plan_output(res.output)
            log_trace(
                "pydantic_ai",
                "planner_complete",
                mode=mode_name,
                structured=structured is not None,
                steps=len(structured.steps) if structured else 0,
            )
            return formatted, structured, _extract_pydantic_usage(res.usage)
        except (ModelHTTPError, UnexpectedModelBehavior, UsageLimitExceeded, ValueError) as err:
            last_error = err
            log_trace(
                "pydantic_ai",
                "planner_mode_fallback",
                failed_mode=mode_name,
                error=str(err),
            )
            continue

    assert last_error is not None
    raise last_error


async def ask_pydantic_repo_agent(
    agents: dict[str, Agent[RepoDeps, Any]],
    message: str,
    context: RepoContext,
    *,
    architecture: ToolArchitecture = "single_agent",
    max_turns: int = 6,
    temperature: float = 0.2,
    instructions: str | None = None,
    pause_after_plan: bool = False,
    approved_plan: str | None = None,
    history: list[dict[str, str]] | None = None,
    structured_output: bool = True,
    allow_output_retry: bool = True,
) -> AgentRunResult:
    """Run RepoLens using Pydantic AI (single-stage or Plan -> Execute)."""
    effective_message = _format_message_with_history(message, history)
    _check_input_guardrail(effective_message)

    deps = RepoDeps(repo=context, allow_output_retry=allow_output_retry)
    model_settings = ModelSettings(temperature=temperature)
    is_two_stage = architecture in ("plan_execute", "hitl")
    plan_output: str | None = approved_plan.strip() if approved_plan and approved_plan.strip() else None
    plan_structured: InvestigationPlan | None = None
    plan_usage: UsageMetrics | None = None
    prompt_for_executor = effective_message

    try:
        if is_two_stage:
            if plan_output is not None:
                prompt_for_executor = (
                    f"User question: {effective_message}\n\n"
                    f"Human-approved investigation plan:\n{plan_output}"
                )
            else:
                plan_turns = max(4, min(6, max_turns))
                plan_output, plan_structured, plan_usage = await _run_pydantic_planner(
                    agents,
                    effective_message,
                    deps,
                    plan_turns=plan_turns,
                    model_settings=model_settings,
                    structured_output=structured_output,
                )
                if pause_after_plan:
                    return AgentRunResult(
                        answer="Awaiting human approval of the investigation plan.",
                        commit_sha=context.commit_sha,
                        plan=plan_output,
                        plan_structured=plan_structured,
                        awaiting_approval=True,
                        tool_calls=list(deps.tool_calls),
                        citations=list(context.citations),
                        usage=plan_usage,
                    )
                prompt_for_executor = (
                    f"User question: {effective_message}\n\n"
                    f"Investigation plan:\n{plan_output}"
                )

        active_agent = agents["executor"] if is_two_stage else agents["single"]
        exec_turns = max(4, max_turns)

        if instructions and instructions.strip():
            with active_agent.override(instructions=instructions.strip()):
                result = await active_agent.run(
                    prompt_for_executor,
                    deps=deps,
                    model_settings=model_settings,
                    usage_limits=UsageLimits(request_limit=exec_turns),
                )
        else:
            result = await active_agent.run(
                prompt_for_executor,
                deps=deps,
                model_settings=model_settings,
                usage_limits=UsageLimits(request_limit=exec_turns),
            )
    except UsageLimitExceeded:
        return AgentRunResult(
            answer=(
                f"Reached max_turns={max_turns} before finishing. "
                "Increase the Max turns knob or narrow your question."
            ),
            commit_sha=context.commit_sha,
            plan=plan_output,
            plan_structured=plan_structured,
            tool_calls=list(deps.tool_calls),
            citations=list(context.citations),
            usage=plan_usage,
        )

    answer = str(result.output).strip()
    _check_output_guardrail(answer)
    total_usage = _sum_usage(plan_usage, _extract_pydantic_usage(result.usage))
    return AgentRunResult(
        answer=answer,
        commit_sha=context.commit_sha,
        plan=plan_output,
        plan_structured=plan_structured,
        tool_calls=list(deps.tool_calls),
        citations=list(context.citations),
        usage=total_usage,
    )


async def stream_pydantic_agent_events(
    agents: dict[str, Agent[RepoDeps, Any]],
    message: str,
    context: RepoContext,
    *,
    architecture: ToolArchitecture = "single_agent",
    max_turns: int = 6,
    temperature: float = 0.2,
    instructions: str | None = None,
    pause_after_plan: bool = False,
    approved_plan: str | None = None,
    history: list[dict[str, str]] | None = None,
    structured_output: bool = True,
) -> AsyncIterator[tuple[str, dict[str, object]]]:
    """Stream SSE-compatible events from Pydantic AI execution."""
    effective_message = _format_message_with_history(message, history)
    _check_input_guardrail(effective_message)

    stream_start = time.perf_counter()
    ttft_ms: int | None = None
    deps = RepoDeps(repo=context, allow_output_retry=False)
    model_settings = ModelSettings(temperature=temperature)
    is_two_stage = architecture in ("plan_execute", "hitl")
    plan_output: str | None = approved_plan.strip() if approved_plan and approved_plan.strip() else None
    plan_structured: InvestigationPlan | None = None
    plan_usage: UsageMetrics | None = None
    prompt_for_executor = effective_message

    if is_two_stage:
        if plan_output is not None:
            yield ("plan", {"plan": plan_output})
            prompt_for_executor = (
                f"User question: {effective_message}\n\n"
                f"Human-approved investigation plan:\n{plan_output}"
            )
        else:
            yield (
                "status",
                {
                    "stage": "planning",
                    "agent": "RepoLens-Pydantic-Planner",
                    "commit_sha": context.commit_sha,
                    "max_turns": max_turns,
                    "architecture": architecture,
                },
            )
            plan_turns = max(4, min(6, max_turns))
            before_count = len(deps.tool_calls)
            plan_output, plan_structured, plan_usage = await _run_pydantic_planner(
                agents,
                effective_message,
                deps,
                plan_turns=plan_turns,
                model_settings=model_settings,
                structured_output=structured_output,
            )
            for idx, call in enumerate(deps.tool_calls[before_count:], start=before_count + 1):
                yield ("tool_call", {"index": idx, "name": call.name, "arguments": call.arguments})
                yield (
                    "tool_output",
                    {
                        "index": idx,
                        "name": call.name,
                        "output_preview": call.output_preview,
                        "output": call.output,
                    },
                )
            yield (
                "plan",
                {
                    "plan": plan_output,
                    "plan_structured": plan_structured.model_dump() if plan_structured else None,
                },
            )
            if pause_after_plan:
                yield (
                    "done",
                    {
                        "answer": "Awaiting human approval of the investigation plan.",
                        "commit_sha": context.commit_sha,
                        "plan": plan_output,
                        "plan_structured": plan_structured.model_dump() if plan_structured else None,
                        "awaiting_approval": True,
                        "tool_calls": [c.model_dump() for c in deps.tool_calls],
                        "citations": list(context.citations),
                        "ttft_ms": ttft_ms,
                        "usage": plan_usage.model_dump() if plan_usage else None,
                    },
                )
                return
            prompt_for_executor = (
                f"User question: {effective_message}\n\n"
                f"Investigation plan:\n{plan_output}"
            )

    active_agent = agents["executor"] if is_two_stage else agents["single"]
    exec_turns = max(4, max_turns)

    yield (
        "status",
        {
            "stage": "executing" if is_two_stage else "running",
            "agent": active_agent.name,
            "commit_sha": context.commit_sha,
            "max_turns": max_turns,
            "architecture": architecture,
        },
    )

    before_exec = len(deps.tool_calls)
    emitted_tools = before_exec
    answer_chunks: list[str] = []

    override_cm = (
        active_agent.override(instructions=instructions.strip())
        if instructions and instructions.strip()
        else contextlib.nullcontext()
    )
    try:
        with override_cm:
            async with active_agent.run_stream(
                prompt_for_executor,
                deps=deps,
                model_settings=model_settings,
                usage_limits=UsageLimits(request_limit=exec_turns),
            ) as stream:
                async for delta in stream.stream_text(delta=True):
                    while emitted_tools < len(deps.tool_calls):
                        call = deps.tool_calls[emitted_tools]
                        emitted_tools += 1
                        yield ("tool_call", {"index": emitted_tools, "name": call.name, "arguments": call.arguments})
                        yield (
                            "tool_output",
                            {
                                "index": emitted_tools,
                                "name": call.name,
                                "output_preview": call.output_preview,
                                "output": call.output,
                            },
                        )
                    if ttft_ms is None:
                        ttft_ms = int((time.perf_counter() - stream_start) * 1000)
                    answer_chunks.append(delta)
                    yield ("token", {"delta": delta})
            exec_usage = _extract_pydantic_usage(stream.usage())
    except UsageLimitExceeded:
        while emitted_tools < len(deps.tool_calls):
            call = deps.tool_calls[emitted_tools]
            emitted_tools += 1
            yield ("tool_call", {"index": emitted_tools, "name": call.name, "arguments": call.arguments})
            yield (
                "tool_output",
                {
                    "index": emitted_tools,
                    "name": call.name,
                    "output_preview": call.output_preview,
                    "output": call.output,
                },
            )
        fallback_msg = (
            f"Reached max_turns={max_turns} before finishing. "
            "Increase the Max turns knob or narrow your question."
        )
        yield ("token", {"delta": fallback_msg})
        yield (
            "done",
            {
                "answer": fallback_msg,
                "commit_sha": context.commit_sha,
                "plan": plan_output,
                "plan_structured": plan_structured.model_dump() if plan_structured else None,
                "awaiting_approval": False,
                "tool_calls": [c.model_dump() for c in deps.tool_calls],
                "citations": list(context.citations),
                "ttft_ms": ttft_ms,
                "usage": plan_usage.model_dump() if plan_usage else None,
            },
        )
        return
    except (ModelHTTPError, UnexpectedModelBehavior, APIConnectionError, APIStatusError) as err:
        log_trace("pydantic_ai", "stream_error", error=str(err))
        yield (
            "error",
            {
                "status": 503,
                "detail": f"Pydantic AI inference error: {err}",
            },
        )
        return

    while emitted_tools < len(deps.tool_calls):
        call = deps.tool_calls[emitted_tools]
        emitted_tools += 1
        yield ("tool_call", {"index": emitted_tools, "name": call.name, "arguments": call.arguments})
        yield (
            "tool_output",
            {
                "index": emitted_tools,
                "name": call.name,
                "output_preview": call.output_preview,
                "output": call.output,
            },
        )

    answer = "".join(answer_chunks).strip()
    _check_output_guardrail(answer)
    total_usage = _sum_usage(plan_usage, exec_usage)
    yield (
        "done",
        {
            "answer": answer,
            "commit_sha": context.commit_sha,
            "plan": plan_output,
            "plan_structured": plan_structured.model_dump() if plan_structured else None,
            "awaiting_approval": False,
            "tool_calls": [c.model_dump() for c in deps.tool_calls],
            "citations": list(context.citations),
            "ttft_ms": ttft_ms,
            "usage": total_usage.model_dump() if total_usage else None,
        },
    )
