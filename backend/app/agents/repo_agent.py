from collections.abc import AsyncIterator
from dataclasses import dataclass, field

import httpx
from agents import (
    Agent,
    ModelSettings,
    OpenAIChatCompletionsModel,
    RawResponsesStreamEvent,
    RunConfig,
    RunContextWrapper,
    RunItemStreamEvent,
    Runner,
    ToolCallItem,
    ToolCallOutputItem,
    function_tool,
    set_tracing_disabled,
)
from agents.exceptions import MaxTurnsExceeded
from openai import APIConnectionError, APIStatusError, AsyncOpenAI
from pydantic import BaseModel

from app.services.github import (
    GitHubError,
    fetch_repo_file,
    fetch_repo_tree,
)

DEFAULT_CHAT_INSTRUCTIONS = "You are a concise software engineering assistant."

DEFAULT_REPO_INSTRUCTIONS = (
    "You are RepoLens, a repository-grounded software engineering assistant. "
    "Use list_repo_files, search_repo_file, and read_repo_file to inspect the repository before answering. "
    "Only state facts you directly observed in the files you read. "
    "Cite exact GitHub source links (https://github.com/...) returned by read_repo_file or search_repo_file. "
    "If a file is truncated, use search_repo_file or read_repo_file with a higher start_line instead of guessing. "
    "If the repository does not contain the answer or a file is missing, say so clearly instead of guessing."
)


class ToolCallTrace(BaseModel):
    name: str
    arguments: str
    output_preview: str
    output: str = ""


class AgentRunResult(BaseModel):
    answer: str
    commit_sha: str | None = None
    tool_calls: list[ToolCallTrace] = []
    citations: list[str] = []


@dataclass
class RepoContext:
    github_client: httpx.AsyncClient
    owner: str
    repo: str
    commit_sha: str
    max_file_bytes: int = 200_000
    max_file_lines: int = 200
    citations: list[str] = field(default_factory=list)


async def _list_repo_files_impl(
    rc: RepoContext,
    path_prefix: str = "",
    limit: int = 200,
) -> str:
    try:
        tree = await fetch_repo_tree(
            rc.github_client,
            rc.owner,
            rc.repo,
            commit_sha=rc.commit_sha,
        )
    except GitHubError as error:
        return f"[Tool error] Could not list repository files: {error}"

    prefix = path_prefix.strip().lstrip("/")
    entries = [
        entry
        for entry in tree.entries
        if not prefix or entry.path.startswith(prefix)
    ]
    capped = max(1, min(limit, 300))
    shown = entries[:capped]
    lines = [f"{entry.type}: {entry.path}" for entry in shown]
    header = (
        f"Repository: {rc.owner}/{rc.repo} @ {rc.commit_sha}\n"
        f"Showing {len(shown)} of {len(entries)} matching entries"
        f"{' (GitHub tree truncated)' if tree.truncated else ''}:"
    )
    if not lines:
        return f"{header}\n(no matching entries)"
    return header + "\n" + "\n".join(lines)


@function_tool
async def list_repo_files(
    ctx: RunContextWrapper[RepoContext],
    path_prefix: str = "",
    limit: int = 200,
) -> str:
    """List files and directories in the pinned repository commit.

    Args:
        path_prefix: Optional folder or path prefix to filter entries (e.g. 'src/').
        limit: Maximum number of entries to return (1..300).
    """
    return await _list_repo_files_impl(ctx.context, path_prefix=path_prefix, limit=limit)


async def _read_repo_file_impl(
    rc: RepoContext,
    path: str,
    start_line: int = 1,
    end_line: int | None = None,
) -> str:
    try:
        file_result = await fetch_repo_file(
            rc.github_client,
            rc.owner,
            rc.repo,
            path,
            commit_sha=rc.commit_sha,
            max_file_bytes=rc.max_file_bytes,
        )
    except GitHubError as error:
        return f"[Tool error] Could not read '{path}': {error}"

    if file_result.github_url not in rc.citations:
        rc.citations.append(file_result.github_url)

    all_lines = file_result.content.splitlines()
    start = max(1, start_line)
    max_end = start + max(1, rc.max_file_lines) - 1
    effective_end = min(len(all_lines), end_line if end_line is not None else max_end, max_end)

    if start > len(all_lines) and len(all_lines) > 0:
        return (
            f"File: {file_result.path} ({len(all_lines)} lines)\n"
            f"Source: {file_result.github_url}\n"
            f"[Requested start_line={start} is past end of file]"
        )

    numbered = [
        f"{idx}: {all_lines[idx - 1]}"
        for idx in range(start, effective_end + 1)
    ]
    truncated_note = (
        f"\n[Showing lines {start}-{effective_end} of {len(all_lines)}]"
        if effective_end < len(all_lines)
        else ""
    )
    return (
        f"File: {file_result.path} @ {file_result.commit_sha}\n"
        f"Source: {file_result.github_url}\n"
        + "\n".join(numbered)
        + truncated_note
    )


@function_tool
async def read_repo_file(
    ctx: RunContextWrapper[RepoContext],
    path: str,
    start_line: int = 1,
    end_line: int | None = None,
) -> str:
    """Read a UTF-8 text file from the pinned repository commit.

    Args:
        path: Repository-relative file path (e.g. 'README.md' or 'pyproject.toml').
        start_line: 1-based starting line number.
        end_line: Optional 1-based inclusive ending line number.
    """
    return await _read_repo_file_impl(
        ctx.context,
        path=path,
        start_line=start_line,
        end_line=end_line,
    )


async def _search_repo_file_impl(
    rc: RepoContext,
    path: str,
    query: str,
    context_lines: int = 3,
    max_matches: int = 10,
) -> str:
    clean_query = query.strip()
    if not clean_query:
        return "[Tool error] Search query must be non-empty."

    try:
        file_result = await fetch_repo_file(
            rc.github_client,
            rc.owner,
            rc.repo,
            path,
            commit_sha=rc.commit_sha,
            max_file_bytes=rc.max_file_bytes,
        )
    except GitHubError as error:
        return f"[Tool error] Could not search '{path}': {error}"

    all_lines = file_result.content.splitlines()
    needle = clean_query.lower()
    ctx_radius = max(0, min(context_lines, 10))
    limit = max(1, min(max_matches, 20))

    match_indices = [
        idx for idx, line in enumerate(all_lines) if needle in line.lower()
    ]
    fallback_note = ""
    if not match_indices and ("." in clean_query or clean_query.startswith("@")):
        symbol = clean_query.lstrip("@").split(".")[-1].strip()
        if symbol and symbol.lower() != needle:
            match_indices = [
                idx for idx, line in enumerate(all_lines) if symbol.lower() in line.lower()
            ]
            if match_indices:
                fallback_note = (
                    f"[No exact match for '{clean_query}'; showing matches for '{symbol}']\n"
                )

    if not match_indices:
        return (
            f"File: {file_result.path} @ {file_result.commit_sha} ({len(all_lines)} lines)\n"
            f"Source: {file_result.github_url}\n"
            f"No matches for '{clean_query}'. Try searching for a shorter symbol name like 'def command'."
        )

    if file_result.github_url not in rc.citations:
        rc.citations.append(file_result.github_url)

    blocks: list[str] = []
    for match_idx in match_indices[:limit]:
        start = max(0, match_idx - ctx_radius)
        end = min(len(all_lines) - 1, match_idx + ctx_radius)
        snippet = "\n".join(
            f"{i + 1}: {all_lines[i]}" for i in range(start, end + 1)
        )
        blocks.append(f"--- Match near line {match_idx + 1} ---\n{snippet}")

    extra = (
        f"\n[Showing first {limit} of {len(match_indices)} matches]"
        if len(match_indices) > limit
        else ""
    )
    return (
        f"File: {file_result.path} @ {file_result.commit_sha}\n"
        f"Source: {file_result.github_url}\n"
        + fallback_note
        + "\n".join(blocks)
        + extra
    )


@function_tool
async def search_repo_file(
    ctx: RunContextWrapper[RepoContext],
    path: str,
    query: str,
    context_lines: int = 3,
    max_matches: int = 10,
) -> str:
    """Search for a keyword or symbol inside a file at the pinned repository commit.

    Args:
        path: Repository-relative file path (e.g. 'src/click/decorators.py').
        query: Case-insensitive substring or symbol name (e.g. 'def command' rather than '@click.command').
        context_lines: Number of surrounding lines to include around each match (0..10).
        max_matches: Maximum number of matches to return (1..20).
    """
    return await _search_repo_file_impl(
        ctx.context,
        path=path,
        query=query,
        context_lines=context_lines,
        max_matches=max_matches,
    )


def create_agent(client: AsyncOpenAI, model: str) -> Agent:
    set_tracing_disabled(True)
    return Agent(
        name="RepoLens",
        instructions=DEFAULT_CHAT_INSTRUCTIONS,
        model=OpenAIChatCompletionsModel(model=model, openai_client=client),
    )


def create_repo_agent(client: AsyncOpenAI, model: str) -> Agent[RepoContext]:
    set_tracing_disabled(True)
    return Agent[RepoContext](
        name="RepoLens-Tools",
        instructions=DEFAULT_REPO_INSTRUCTIONS,
        model=OpenAIChatCompletionsModel(model=model, openai_client=client),
        tools=[list_repo_files, search_repo_file, read_repo_file],
    )


def _extract_tool_calls(items: list[object]) -> list[ToolCallTrace]:
    calls_by_id: dict[str, ToolCallTrace] = {}
    ordered_calls: list[ToolCallTrace] = []

    for item in items:
        if isinstance(item, ToolCallItem):
            raw = item.raw_item
            name = getattr(raw, "name", None) or getattr(item, "_resolved_tool_name", None) or "tool"
            arguments = getattr(raw, "arguments", "") or ""
            call_id = getattr(raw, "call_id", None) or getattr(raw, "id", None) or str(len(ordered_calls))
            trace = ToolCallTrace(
                name=str(name),
                arguments=str(arguments),
                output_preview="",
            )
            calls_by_id[str(call_id)] = trace
            ordered_calls.append(trace)
        elif isinstance(item, ToolCallOutputItem):
            raw = item.raw_item
            call_id = (
                raw.get("call_id")
                if isinstance(raw, dict)
                else getattr(raw, "call_id", None)
            )
            output_text = str(item.output)
            preview = output_text[:220] + ("..." if len(output_text) > 220 else "")
            if call_id is not None and str(call_id) in calls_by_id:
                calls_by_id[str(call_id)].output_preview = preview
                calls_by_id[str(call_id)].output = output_text
            elif ordered_calls:
                ordered_calls[-1].output_preview = preview
                ordered_calls[-1].output = output_text

    return ordered_calls


async def ask_agent(
    agent: Agent,
    message: str,
    *,
    temperature: float = 0.2,
    instructions: str | None = None,
) -> str:
    active_agent = (
        agent.clone(instructions=instructions.strip())
        if instructions and instructions.strip()
        else agent
    )
    run_config = RunConfig(model_settings=ModelSettings(temperature=temperature))
    result = await Runner.run(active_agent, message, max_turns=1, run_config=run_config)
    return result.final_output


async def ask_repo_agent(
    agent: Agent[RepoContext],
    message: str,
    context: RepoContext,
    *,
    max_turns: int = 6,
    temperature: float = 0.2,
    instructions: str | None = None,
) -> AgentRunResult:
    active_agent = (
        agent.clone(instructions=instructions.strip())
        if instructions and instructions.strip()
        else agent
    )
    run_config = RunConfig(model_settings=ModelSettings(temperature=temperature))
    try:
        result = await Runner.run(
            active_agent,
            message,
            context=context,
            max_turns=max_turns,
            run_config=run_config,
        )
    except MaxTurnsExceeded:
        return AgentRunResult(
            answer=(
                f"Reached max_turns={max_turns} before finishing. "
                "Increase the Max turns knob or narrow your question."
            ),
            commit_sha=context.commit_sha,
            tool_calls=[],
            citations=list(context.citations),
        )

    tool_calls = _extract_tool_calls(list(result.new_items))
    answer = result.final_output if isinstance(result.final_output, str) else str(result.final_output)
    return AgentRunResult(
        answer=answer,
        commit_sha=context.commit_sha,
        tool_calls=tool_calls,
        citations=list(context.citations),
    )


async def stream_agent_events(
    agent: Agent,
    message: str,
    *,
    context: RepoContext | None = None,
    max_turns: int = 6,
    temperature: float = 0.2,
    instructions: str | None = None,
) -> AsyncIterator[tuple[str, dict[str, object]]]:
    """Stream tool calls, tool outputs, and text deltas from Runner.run_streamed()."""
    active_agent = (
        agent.clone(instructions=instructions.strip())
        if instructions and instructions.strip()
        else agent
    )
    run_config = RunConfig(model_settings=ModelSettings(temperature=temperature))

    if context is not None:
        yield (
            "status",
            {
                "stage": "running_agent",
                "commit_sha": context.commit_sha,
                "max_turns": max_turns,
            },
        )
        result = Runner.run_streamed(
            active_agent,
            message,
            context=context,
            max_turns=max_turns,
            run_config=run_config,
        )
    else:
        yield ("status", {"stage": "running_agent", "max_turns": 1})
        result = Runner.run_streamed(
            active_agent,
            message,
            max_turns=1,
            run_config=run_config,
        )

    tool_calls: list[ToolCallTrace] = []
    calls_by_id: dict[str, int] = {}
    answer_chunks: list[str] = []

    try:
        async for event in result.stream_events():
            if isinstance(event, RawResponsesStreamEvent):
                if getattr(event.data, "type", None) == "response.output_text.delta":
                    delta = getattr(event.data, "delta", "")
                    if isinstance(delta, str) and delta:
                        answer_chunks.append(delta)
                        yield ("text_delta", {"delta": delta})
            elif isinstance(event, RunItemStreamEvent):
                if event.name == "tool_called" and isinstance(event.item, ToolCallItem):
                    raw = event.item.raw_item
                    name = (
                        getattr(raw, "name", None)
                        or getattr(event.item, "_resolved_tool_name", None)
                        or "tool"
                    )
                    arguments = getattr(raw, "arguments", "") or ""
                    call_id = (
                        getattr(raw, "call_id", None)
                        or getattr(raw, "id", None)
                        or str(len(tool_calls))
                    )
                    trace = ToolCallTrace(
                        name=str(name),
                        arguments=str(arguments),
                        output_preview="",
                    )
                    idx = len(tool_calls)
                    tool_calls.append(trace)
                    calls_by_id[str(call_id)] = idx
                    yield (
                        "tool_call",
                        {
                            "index": idx + 1,
                            "name": trace.name,
                            "arguments": trace.arguments,
                        },
                    )
                elif event.name == "tool_output" and isinstance(
                    event.item, ToolCallOutputItem
                ):
                    raw = event.item.raw_item
                    call_id = (
                        raw.get("call_id")
                        if isinstance(raw, dict)
                        else getattr(raw, "call_id", None)
                    )
                    output_text = str(event.item.output)
                    preview = output_text[:220] + (
                        "..." if len(output_text) > 220 else ""
                    )
                    idx = (
                        calls_by_id[str(call_id)]
                        if call_id is not None and str(call_id) in calls_by_id
                        else len(tool_calls) - 1
                    )
                    if 0 <= idx < len(tool_calls):
                        tool_calls[idx].output_preview = preview
                        tool_calls[idx].output = output_text
                    yield (
                        "tool_output",
                        {
                            "index": idx + 1 if idx >= 0 else 1,
                            "output_preview": preview,
                            "output": output_text,
                            "citations": list(context.citations) if context else [],
                        },
                    )
    except MaxTurnsExceeded:
        yield (
            "done",
            {
                "answer": (
                    f"Reached max_turns={max_turns} before finishing. "
                    "Increase the Max turns knob or narrow your question."
                ),
                "commit_sha": context.commit_sha if context else None,
                "tool_calls": [call.model_dump() for call in tool_calls],
                "citations": list(context.citations) if context else [],
            },
        )
        return
    except (APIConnectionError, APIStatusError) as error:
        yield (
            "error",
            {
                "status": 503,
                "detail": (
                    "Local inference unavailable. Check that Ollama is running and "
                    f"the configured model is installed. ({error})"
                ),
            },
        )
        return

    final_text = (
        result.final_output
        if isinstance(result.final_output, str) and result.final_output.strip()
        else "".join(answer_chunks)
    )
    if not final_text.strip():
        yield (
            "error",
            {"status": 503, "detail": "The local model returned an empty answer."},
        )
        return

    yield (
        "done",
        {
            "answer": final_text.strip(),
            "commit_sha": context.commit_sha if context else None,
            "tool_calls": [call.model_dump() for call in tool_calls],
            "citations": list(context.citations) if context else [],
        },
    )
