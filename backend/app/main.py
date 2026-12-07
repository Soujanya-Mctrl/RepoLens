import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

import httpx
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from openai import APIConnectionError, APIStatusError, AsyncOpenAI
from pydantic import BaseModel, Field, StringConstraints

from app.agents.repo_agent import (
    RepoContext,
    ToolArchitecture,
    ToolCallTrace,
    ask_agent,
    ask_repo_agent,
    create_agent,
    create_repo_agents_by_architecture,
    stream_agent_events,
)
from app.config import Settings
from app.services.github import (
    GitHubError,
    GitHubRateLimitError,
    GitHubUpstreamError,
    InvalidRepoInputError,
    RepoFileResult,
    RepoNotFoundError,
    RepoTreeResult,
    UnsupportedFileError,
    fetch_repo_file,
    fetch_repo_tree,
    parse_repo_slug,
    resolve_default_branch_commit,
)


def _github_headers(token: str | None) -> dict[str, str]:
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "RepoLens",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = Settings()
    app.state.settings = settings
    async with (
        AsyncOpenAI(
            base_url=settings.llm_base_url,
            api_key=settings.llm_api_key,
            timeout=120.0,
            max_retries=0,
        ) as client,
        httpx.AsyncClient(
            base_url=settings.github_api_base_url,
            headers=_github_headers(settings.github_token),
            timeout=settings.github_timeout_seconds,
        ) as github_client,
    ):
        app.state.repo_agent = create_agent(client, settings.llm_model)
        app.state.repo_agents = create_repo_agents_by_architecture(client, settings.llm_model)
        app.state.repo_tools_agent = app.state.repo_agents["single_agent"]
        app.state.github_client = github_client
        yield


app = FastAPI(title="RepoLens API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


class ChatRequest(BaseModel):
    message: Annotated[str, StringConstraints(min_length=1, max_length=4000)]
    repo: Annotated[str | None, StringConstraints(max_length=200)] = None
    commit: Annotated[str | None, StringConstraints(max_length=64)] = None
    architecture: ToolArchitecture = "single_agent"
    approved_plan: Annotated[str | None, StringConstraints(max_length=4000)] = None
    max_turns: Annotated[int, Field(ge=1, le=12)] = 6
    temperature: Annotated[float, Field(ge=0.0, le=1.0)] = 0.2
    max_file_lines: Annotated[int, Field(ge=20, le=400)] = 200
    instructions: Annotated[str | None, StringConstraints(max_length=2000)] = None


class ChatResponse(BaseModel):
    answer: str
    commit_sha: str | None = None
    architecture: ToolArchitecture | None = None
    plan: str | None = None
    awaiting_approval: bool = False
    tool_calls: list[ToolCallTrace] = []
    citations: list[str] = []


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "healthy"}


@app.post("/api/chat")
async def chat(payload: ChatRequest, request: Request) -> ChatResponse:
    message = payload.message.strip()
    if not message:
        raise HTTPException(status_code=422, detail="Message must contain text.")

    repo_slug = (payload.repo or "").strip()
    if repo_slug:
        try:
            owner, name = parse_repo_slug(repo_slug)
            pinned_sha = (payload.commit or "").strip()
            if not pinned_sha:
                _, pinned_sha = await resolve_default_branch_commit(
                    request.app.state.github_client,
                    owner,
                    name,
                )
        except GitHubError as error:
            _raise_for_github_error(error)

        context = RepoContext(
            github_client=request.app.state.github_client,
            owner=owner,
            repo=name,
            commit_sha=pinned_sha,
            max_file_bytes=request.app.state.settings.github_max_file_bytes,
            max_file_lines=payload.max_file_lines,
        )
        try:
            is_two_stage = payload.architecture in ("plan_execute", "hitl")
            selected_agent = (
                request.app.state.repo_agents["executor"]
                if is_two_stage
                else request.app.state.repo_agents[payload.architecture]
            )
            if is_two_stage:
                result = await ask_repo_agent(
                    selected_agent,
                    message,
                    context,
                    max_turns=payload.max_turns,
                    temperature=payload.temperature,
                    instructions=payload.instructions,
                    planner_agent=request.app.state.repo_agents["planner"],
                    pause_after_plan=(
                        payload.architecture == "hitl"
                        and not (payload.approved_plan and payload.approved_plan.strip())
                    ),
                    approved_plan=payload.approved_plan,
                )
            else:
                result = await ask_repo_agent(
                    selected_agent,
                    message,
                    context,
                    max_turns=payload.max_turns,
                    temperature=payload.temperature,
                    instructions=payload.instructions,
                )
        except (APIConnectionError, APIStatusError) as error:
            raise HTTPException(
                status_code=503,
                detail="Local inference unavailable. Check that Ollama is running and the configured model is installed.",
            ) from error

        if not result.answer.strip():
            raise HTTPException(
                status_code=503,
                detail="The local model returned an empty answer.",
            )

        return ChatResponse(
            answer=result.answer.strip(),
            commit_sha=result.commit_sha,
            architecture=payload.architecture,
            plan=result.plan,
            awaiting_approval=result.awaiting_approval,
            tool_calls=result.tool_calls,
            citations=result.citations,
        )

    try:
        if payload.temperature != 0.2 or (payload.instructions and payload.instructions.strip()):
            answer = await ask_agent(
                request.app.state.repo_agent,
                message,
                temperature=payload.temperature,
                instructions=payload.instructions,
            )
        else:
            answer = await ask_agent(request.app.state.repo_agent, message)
    except (APIConnectionError, APIStatusError) as error:
        raise HTTPException(
            status_code=503,
            detail="Local inference unavailable. Check that Ollama is running and the configured model is installed.",
        ) from error

    if not isinstance(answer, str) or not answer.strip():
        raise HTTPException(status_code=503, detail="The local model returned an empty answer.")

    return ChatResponse(answer=answer.strip())


def _format_sse(event: str, data: dict[str, object]) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


@app.post("/api/chat/stream")
async def chat_stream(payload: ChatRequest, request: Request) -> StreamingResponse:
    message = payload.message.strip()
    if not message:
        raise HTTPException(status_code=422, detail="Message must contain text.")

    repo_slug = (payload.repo or "").strip()
    context: RepoContext | None = None
    active_agent = request.app.state.repo_agent

    if repo_slug:
        try:
            owner, name = parse_repo_slug(repo_slug)
            pinned_sha = (payload.commit or "").strip()
            if not pinned_sha:
                _, pinned_sha = await resolve_default_branch_commit(
                    request.app.state.github_client,
                    owner,
                    name,
                )
        except GitHubError as error:
            _raise_for_github_error(error)

        context = RepoContext(
            github_client=request.app.state.github_client,
            owner=owner,
            repo=name,
            commit_sha=pinned_sha,
            max_file_bytes=request.app.state.settings.github_max_file_bytes,
            max_file_lines=payload.max_file_lines,
        )
        is_two_stage = payload.architecture in ("plan_execute", "hitl")
        active_agent = (
            request.app.state.repo_agents["executor"]
            if is_two_stage
            else request.app.state.repo_agents[payload.architecture]
        )
        planner_agent = (
            request.app.state.repo_agents["planner"]
            if is_two_stage
            else None
        )
        pause_after_plan = (
            payload.architecture == "hitl"
            and not (payload.approved_plan and payload.approved_plan.strip())
        )
    else:
        planner_agent = None
        pause_after_plan = False

    async def event_generator() -> AsyncIterator[str]:
        async for event_name, event_data in stream_agent_events(
            active_agent,
            message,
            context=context,
            max_turns=payload.max_turns,
            temperature=payload.temperature,
            instructions=payload.instructions,
            planner_agent=planner_agent,
            architecture=payload.architecture,
            pause_after_plan=pause_after_plan,
            approved_plan=payload.approved_plan,
        ):
            yield _format_sse(event_name, event_data)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


def _raise_for_github_error(error: GitHubError) -> None:
    if isinstance(error, (InvalidRepoInputError, UnsupportedFileError)):
        raise HTTPException(status_code=422, detail=str(error)) from error
    if isinstance(error, RepoNotFoundError):
        raise HTTPException(status_code=404, detail=str(error)) from error
    if isinstance(error, GitHubRateLimitError):
        raise HTTPException(status_code=429, detail=str(error)) from error
    if isinstance(error, GitHubUpstreamError):
        raise HTTPException(status_code=502, detail=str(error)) from error
    raise HTTPException(status_code=502, detail=str(error)) from error


@app.get("/api/repos/tree")
async def repo_tree(
    request: Request,
    repo: Annotated[str, Query(min_length=1, max_length=200)],
    commit: Annotated[str | None, Query(max_length=64)] = None,
) -> RepoTreeResult:
    try:
        owner, name = parse_repo_slug(repo)
        return await fetch_repo_tree(
            request.app.state.github_client,
            owner,
            name,
            commit_sha=commit,
        )
    except GitHubError as error:
        _raise_for_github_error(error)


@app.get("/api/repos/file")
async def repo_file(
    request: Request,
    repo: Annotated[str, Query(min_length=1, max_length=200)],
    path: Annotated[str, Query(min_length=1, max_length=500)],
    commit: Annotated[str | None, Query(max_length=64)] = None,
) -> RepoFileResult:
    try:
        owner, name = parse_repo_slug(repo)
        return await fetch_repo_file(
            request.app.state.github_client,
            owner,
            name,
            path,
            commit_sha=commit,
            max_file_bytes=request.app.state.settings.github_max_file_bytes,
        )
    except GitHubError as error:
        _raise_for_github_error(error)
