import asyncio
import json
import re
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path
from typing import Annotated, Literal

import httpx
from agents import (
    Agent,
    ModelSettings,
    OpenAIChatCompletionsModel,
    RunConfig,
    Runner,
    set_tracing_disabled,
)
from agents.exceptions import (
    AgentsException,
    InputGuardrailTripwireTriggered,
    OutputGuardrailTripwireTriggered,
)
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from openai import APIConnectionError, APIStatusError, AsyncOpenAI
from pydantic import BaseModel, Field, StringConstraints

from app.agents.pydantic_repo_agent import (
    ask_pydantic_repo_agent,
    build_pydantic_model,
    build_pydantic_repo_agents,
    stream_pydantic_agent_events,
)
from app.agents.repo_agent import (
    InvestigationPlan,
    RepoContext,
    ToolArchitecture,
    ToolCallTrace,
    UsageMetrics,
    _parse_plan_output,
    ask_agent,
    ask_repo_agent,
    create_agent,
    create_repo_agents_by_architecture,
    stream_agent_events,
)
from app.config import Settings
from app.observability import log_trace, request_id_var
from app.services.benchmark import (
    BenchmarkRunDetail,
    BenchmarkRunSummary,
    EvalDataset,
    QuestionEvalResult,
    delete_benchmark_run,
    get_benchmark_run,
    init_benchmark_table,
    list_benchmark_runs,
    load_eval_dataset,
    save_benchmark_run,
    score_question_deterministic,
    update_benchmark_run_notes,
)
from app.services.evaluator import (
    EvaluatedCandidate,
    compute_bert_score,
    judge_answer,
)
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
from app.services.sessions import (
    SessionDetail,
    SessionSummary,
    append_turn,
    create_session,
    delete_session,
    get_session_with_turns,
    init_db,
    list_sessions,
)

Provider = Literal["ollama", "groq"]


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
    init_db(settings.sqlite_db_path)
    init_benchmark_table(settings.sqlite_db_path)

    async with AsyncExitStack() as stack:
        ollama_client = await stack.enter_async_context(
            AsyncOpenAI(
                base_url=settings.llm_base_url,
                api_key=settings.llm_api_key,
                timeout=120.0,
                max_retries=0,
            )
        )
        github_client = await stack.enter_async_context(
            httpx.AsyncClient(
                base_url=settings.github_api_base_url,
                headers=_github_headers(settings.github_token),
                timeout=settings.github_timeout_seconds,
            )
        )
        ollama_chat = create_agent(ollama_client, settings.llm_model)
        ollama_repo_agents = create_repo_agents_by_architecture(
            ollama_client, settings.llm_model
        )
        ollama_pydantic_agents = build_pydantic_repo_agents(
            build_pydantic_model(ollama_client, settings.llm_model)
        )
        providers: dict[str, dict[str, object]] = {
            "ollama": {
                "client": ollama_client,
                "model": settings.llm_model,
                "chat": ollama_chat,
                "repo_agents": ollama_repo_agents,
                "pydantic_repo_agents": ollama_pydantic_agents,
            }
        }

        if settings.groq_api_key and settings.groq_api_key.strip():
            groq_client = await stack.enter_async_context(
                AsyncOpenAI(
                    base_url=settings.groq_base_url,
                    api_key=settings.groq_api_key.strip(),
                    timeout=60.0,
                    max_retries=0,
                )
            )
            providers["groq"] = {
                "client": groq_client,
                "model": settings.groq_model,
                "chat": create_agent(groq_client, settings.groq_model),
                "repo_agents": create_repo_agents_by_architecture(
                    groq_client, settings.groq_model
                ),
                "pydantic_repo_agents": build_pydantic_repo_agents(
                    build_pydantic_model(groq_client, settings.groq_model)
                ),
            }

        app.state.providers = providers
        app.state.repo_agent = ollama_chat
        app.state.repo_agents = ollama_repo_agents
        app.state.repo_tools_agent = ollama_repo_agents["single_agent"]
        app.state.github_client = github_client
        yield


app = FastAPI(title="RepoLens API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["Content-Type", "X-Request-ID"],
    expose_headers=["X-Request-ID"],
)


@app.middleware("http")
async def trace_request_middleware(request: Request, call_next):
    req_id = request.headers.get("X-Request-ID") or uuid.uuid4().hex[:10]
    token = request_id_var.set(req_id)
    started = time.perf_counter()
    log_trace("api", "request_start", method=request.method, path=request.url.path)
    try:
        response = await call_next(request)
    except Exception as error:
        log_trace(
            "api",
            "request_error",
            method=request.method,
            path=request.url.path,
            duration_ms=round((time.perf_counter() - started) * 1000),
            error=str(error),
        )
        request_id_var.reset(token)
        raise
    duration_ms = round((time.perf_counter() - started) * 1000)
    log_trace(
        "api",
        "request_end",
        method=request.method,
        path=request.url.path,
        status=response.status_code,
        duration_ms=duration_ms,
    )
    response.headers["X-Request-ID"] = req_id
    request_id_var.reset(token)
    return response


@app.exception_handler(InputGuardrailTripwireTriggered)
async def handle_input_guardrail(
    _request: Request, exc: InputGuardrailTripwireTriggered
) -> JSONResponse:
    info = getattr(exc.guardrail_result.output, "output_info", None)
    reason = info.get("reason") if isinstance(info, dict) else "Prompt blocked by input guardrail."
    return JSONResponse(status_code=400, content={"detail": str(reason)})


@app.exception_handler(OutputGuardrailTripwireTriggered)
async def handle_output_guardrail(
    _request: Request, exc: OutputGuardrailTripwireTriggered
) -> JSONResponse:
    info = getattr(exc.guardrail_result.output, "output_info", None)
    reason = info.get("reason") if isinstance(info, dict) else "Response blocked by output guardrail."
    return JSONResponse(status_code=400, content={"detail": str(reason)})


class CreateSessionRequest(BaseModel):
    repo: Annotated[str, StringConstraints(min_length=1, max_length=200)]
    commit: Annotated[str | None, StringConstraints(max_length=64)] = None
    architecture: ToolArchitecture = "single_agent"
    provider: Provider = "ollama"
    title: Annotated[str | None, StringConstraints(max_length=120)] = None


AgentEngine = Literal["openai_agents", "pydantic_ai"]


class ChatRequest(BaseModel):
    message: Annotated[str, StringConstraints(min_length=1, max_length=4000)]
    repo: Annotated[str | None, StringConstraints(max_length=200)] = None
    commit: Annotated[str | None, StringConstraints(max_length=64)] = None
    session_id: Annotated[str | None, StringConstraints(max_length=64)] = None
    provider: Provider = "ollama"
    architecture: ToolArchitecture = "single_agent"
    engine: AgentEngine = "openai_agents"
    approved_plan: Annotated[str | None, StringConstraints(max_length=4000)] = None
    max_turns: Annotated[int, Field(ge=1, le=12)] = 6
    temperature: Annotated[float, Field(ge=0.0, le=1.0)] = 0.2
    max_file_lines: Annotated[int, Field(ge=20, le=400)] = 200
    instructions: Annotated[str | None, StringConstraints(max_length=2000)] = None
    structured_output: bool = True


class ChatResponse(BaseModel):
    answer: str
    commit_sha: str | None = None
    architecture: ToolArchitecture | None = None
    engine: AgentEngine = "openai_agents"
    provider: Provider | None = None
    session_id: str | None = None
    plan: str | None = None
    plan_structured: InvestigationPlan | None = None
    awaiting_approval: bool = False
    ttft_ms: int | None = None
    usage: UsageMetrics | None = None
    tool_calls: list[ToolCallTrace] = []
    citations: list[str] = []


class CompareRequest(BaseModel):
    message: Annotated[str, StringConstraints(min_length=1, max_length=4000)]
    repo: Annotated[str, StringConstraints(min_length=1, max_length=200)]
    commit: Annotated[str | None, StringConstraints(max_length=64)] = None
    providers: Annotated[list[Provider], Field(min_length=1, max_length=2)] = ["ollama"]
    architectures: Annotated[list[ToolArchitecture], Field(min_length=1, max_length=5)] = [
        "single_agent",
        "plan_execute",
        "agents_as_tools",
        "handoffs",
    ]
    engines: Annotated[list[AgentEngine], Field(min_length=1, max_length=2)] = ["openai_agents"]
    structured_outputs: Annotated[list[bool], Field(min_length=1, max_length=2)] = [True]
    output_retries: Annotated[list[bool], Field(min_length=1, max_length=2)] = [True]
    max_turns: Annotated[int, Field(ge=1, le=12)] = 6
    temperature: Annotated[float, Field(ge=0.0, le=1.0)] = 0.2
    max_file_lines: Annotated[int, Field(ge=20, le=400)] = 200
    parallel: bool = True


class CompareResultItem(BaseModel):
    architecture: ToolArchitecture
    engine: AgentEngine = "openai_agents"
    structured_output: bool = True
    output_retry: bool = True
    provider: Provider = "ollama"
    model: str = ""
    status: str
    latency_ms: int
    ttft_ms: int | None = None
    usage: UsageMetrics | None = None
    tool_call_count: int
    citation_count: int
    answer_chars: int
    has_citations: bool
    answer: str
    plan: str | None = None
    tool_calls: list[ToolCallTrace] = []
    citations: list[str] = []
    error: str | None = None


class JudgeCandidateInput(BaseModel):
    id: str
    answer: str
    citations: list[str] = []
    evidence_text: str = ""


class JudgeRequest(BaseModel):
    question: Annotated[str, StringConstraints(min_length=1, max_length=4000)]
    reference_answer: str | None = None
    judge_provider: Provider = "ollama"
    candidates: Annotated[list[JudgeCandidateInput], Field(min_length=1, max_length=10)]


class JudgeResponse(BaseModel):
    judge_provider: Provider
    judge_model: str
    bert_available: bool
    results: list[EvaluatedCandidate]


class BenchmarkRunRequest(BaseModel):
    label: Annotated[str, StringConstraints(min_length=1, max_length=80)] = "baseline"
    provider: Provider = "ollama"
    architecture: ToolArchitecture = "single_agent"
    cache_enabled: bool = False
    max_file_lines: Annotated[int, Field(ge=20, le=400)] = 150
    max_turns: Annotated[int, Field(ge=1, le=12)] = 6
    temperature: Annotated[float, Field(ge=0.0, le=1.0)] = 0.0
    limit: Annotated[int, Field(ge=1, le=20)] = 20
    use_llm_judge: bool = False
    judge_provider: Provider = "ollama"
    structured_output: bool = True
    engine: AgentEngine = "openai_agents"


class CompareResponse(BaseModel):
    repo: str
    commit_sha: str
    parallel: bool
    total_wall_ms: int
    results: list[CompareResultItem]


def _get_provider_agents(request: Request, provider: Provider) -> tuple[object, dict]:
    if provider == "ollama":
        return request.app.state.repo_agent, request.app.state.repo_agents
    bundle = request.app.state.providers.get(provider)
    if bundle is None:
        raise HTTPException(
            status_code=503,
            detail="Groq provider is not configured. Set GROQ_API_KEY in backend/.env.",
        )
    return bundle["chat"], bundle["repo_agents"]  # type: ignore[return-value]


def _get_pydantic_repo_agents(request: Request, provider: Provider) -> dict:
    bundle = request.app.state.providers.get(provider)
    if bundle is None:
        raise HTTPException(
            status_code=503,
            detail=f"Provider '{provider}' is not configured.",
        )
    existing = bundle.get("pydantic_repo_agents")
    if isinstance(existing, dict):
        return existing
    built = build_pydantic_repo_agents(
        build_pydantic_model(bundle["client"], str(bundle["model"]))  # type: ignore[arg-type]
    )
    bundle["pydantic_repo_agents"] = built
    return built


@app.get("/api/health")
async def health(request: Request) -> dict[str, object]:
    providers = request.app.state.providers
    return {
        "status": "healthy",
        "providers": sorted(providers.keys()),
        "models": {
            name: bundle.get("model")
            for name, bundle in providers.items()
        },
    }


@app.get("/api/sessions")
async def api_list_sessions(request: Request) -> list[SessionSummary]:
    return list_sessions(request.app.state.settings.sqlite_db_path)


@app.post("/api/sessions")
async def api_create_session(
    payload: CreateSessionRequest, request: Request
) -> SessionSummary:
    try:
        owner, name = parse_repo_slug(payload.repo)
        pinned_sha = (payload.commit or "").strip()
        if not pinned_sha:
            _, pinned_sha = await resolve_default_branch_commit(
                request.app.state.github_client,
                owner,
                name,
            )
    except GitHubError as error:
        _raise_for_github_error(error)

    return create_session(
        request.app.state.settings.sqlite_db_path,
        repo=f"{owner}/{name}",
        commit_sha=pinned_sha,
        architecture=payload.architecture,
        provider=payload.provider,
        title=payload.title,
    )


@app.get("/api/sessions/{session_id}")
async def api_get_session(session_id: str, request: Request) -> SessionDetail:
    detail = get_session_with_turns(request.app.state.settings.sqlite_db_path, session_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Session not found.")
    return detail


@app.delete("/api/sessions/{session_id}")
async def api_delete_session(session_id: str, request: Request) -> dict[str, bool]:
    deleted = delete_session(request.app.state.settings.sqlite_db_path, session_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Session not found.")
    return {"deleted": True}


class RevisePlanRequest(BaseModel):
    message: Annotated[str, StringConstraints(min_length=1, max_length=4000)]
    current_plan: Annotated[str, StringConstraints(min_length=1, max_length=6000)]
    instruction: Annotated[str, StringConstraints(min_length=1, max_length=2000)]
    provider: Provider = "ollama"
    structured_output: bool = True


@app.post("/api/chat/revise-plan")
async def revise_plan(
    payload: RevisePlanRequest, request: Request
) -> dict[str, object]:
    bundle = request.app.state.providers.get(payload.provider)
    if bundle is None:
        raise HTTPException(
            status_code=503,
            detail=f"Provider '{payload.provider}' is not configured.",
        )

    client: AsyncOpenAI = bundle["client"]  # type: ignore[assignment]
    model = str(bundle["model"])
    set_tracing_disabled(True)
    llm = OpenAIChatCompletionsModel(model=model, openai_client=client)
    run_config = RunConfig(model_settings=ModelSettings(temperature=0.1))
    sys_instructions = (
        "You are Stage 1 (Planner) of RepoLens. Revise the existing investigation plan according to the user's "
        "revision instruction while keeping it concise, actionable, and grounded in target file paths for Stage 2 (Executor)."
    )
    prompt = (
        f"Original question:\n{payload.message.strip()}\n\n"
        f"Current investigation plan:\n{payload.current_plan.strip()}\n\n"
        f"User revision instruction:\n{payload.instruction.strip()}"
    )
    try:
        try:
            reviser = Agent(
                name="RepoLens-PlanReviser",
                instructions=sys_instructions,
                model=llm,
                output_type=InvestigationPlan if payload.structured_output else None,
            )
            res = await Runner.run(reviser, prompt, max_turns=1, run_config=run_config)
        except (APIStatusError, AgentsException):
            if not payload.structured_output:
                raise
            plain_reviser = Agent(
                name="RepoLens-PlanReviser-Plain",
                instructions=sys_instructions,
                model=llm,
            )
            res = await Runner.run(plain_reviser, prompt, max_turns=1, run_config=run_config)

        formatted, structured = _parse_plan_output(res.final_output)
        return {
            "plan": formatted,
            "plan_structured": structured.model_dump() if structured else None,
        }
    except (APIConnectionError, APIStatusError, AgentsException, ValueError, RuntimeError) as error:
        raise HTTPException(
            status_code=502, detail=f"Plan revision failed: {error}"
        ) from error


@app.post("/api/chat")
async def chat(payload: ChatRequest, request: Request) -> ChatResponse:
    message = payload.message.strip()
    if not message:
        raise HTTPException(status_code=422, detail="Message must contain text.")

    chat_agent, repo_agents = _get_provider_agents(request, payload.provider)
    history: list[dict[str, str]] | None = None
    session_id = (payload.session_id or "").strip() or None
    if session_id:
        detail = get_session_with_turns(request.app.state.settings.sqlite_db_path, session_id)
        if detail is None:
            raise HTTPException(status_code=404, detail="Session not found.")
        history = [{"role": t.role, "content": t.content} for t in detail.turns]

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
        started = time.perf_counter()
        try:
            is_two_stage = payload.architecture in ("plan_execute", "hitl")
            pause_after_plan = (
                payload.architecture == "hitl"
                and not (payload.approved_plan and payload.approved_plan.strip())
            )
            if payload.engine == "pydantic_ai":
                pydantic_agents = _get_pydantic_repo_agents(request, payload.provider)
                result = await ask_pydantic_repo_agent(
                    pydantic_agents,
                    message,
                    context,
                    architecture=payload.architecture,
                    max_turns=payload.max_turns,
                    temperature=payload.temperature,
                    instructions=payload.instructions,
                    pause_after_plan=pause_after_plan,
                    approved_plan=payload.approved_plan,
                    history=history,
                    structured_output=payload.structured_output,
                )
            else:
                selected_agent = (
                    repo_agents["executor"]
                    if is_two_stage
                    else repo_agents[payload.architecture]
                )
                if is_two_stage or history is not None:
                    result = await ask_repo_agent(
                        selected_agent,
                        message,
                        context,
                        max_turns=payload.max_turns,
                        temperature=payload.temperature,
                        instructions=payload.instructions,
                        planner_agent=repo_agents["planner"] if is_two_stage else None,
                        pause_after_plan=pause_after_plan,
                        approved_plan=payload.approved_plan,
                        history=history,
                        structured_output=payload.structured_output,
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

        elapsed_ms = round((time.perf_counter() - started) * 1000)
        if session_id and not result.awaiting_approval:
            db_path = request.app.state.settings.sqlite_db_path
            append_turn(db_path, session_id, role="user", content=message, commit_sha=pinned_sha)
            append_turn(
                db_path,
                session_id,
                role="assistant",
                content=result.answer.strip(),
                plan=result.plan,
                tool_calls=[c.model_dump() for c in result.tool_calls],
                citations=result.citations,
                latency_ms=elapsed_ms,
                commit_sha=pinned_sha,
            )

        return ChatResponse(
            answer=result.answer.strip(),
            commit_sha=result.commit_sha,
            architecture=payload.architecture,
            engine=payload.engine,
            provider=payload.provider,
            session_id=session_id,
            plan=result.plan,
            plan_structured=result.plan_structured,
            awaiting_approval=result.awaiting_approval,
            ttft_ms=result.ttft_ms,
            usage=result.usage,
            tool_calls=result.tool_calls,
            citations=result.citations,
        )

    try:
        if payload.temperature != 0.2 or (payload.instructions and payload.instructions.strip()):
            answer = await ask_agent(
                chat_agent,  # type: ignore[arg-type]
                message,
                temperature=payload.temperature,
                instructions=payload.instructions,
            )
        else:
            answer = await ask_agent(chat_agent, message)  # type: ignore[arg-type]
    except (APIConnectionError, APIStatusError) as error:
        raise HTTPException(
            status_code=503,
            detail="Local inference unavailable. Check that Ollama is running and the configured model is installed.",
        ) from error

    if not isinstance(answer, str) or not answer.strip():
        raise HTTPException(status_code=503, detail="The local model returned an empty answer.")

    return ChatResponse(answer=answer.strip(), provider=payload.provider, session_id=session_id)


def _format_sse(event: str, data: dict[str, object]) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


@app.post("/api/chat/stream")
async def chat_stream(payload: ChatRequest, request: Request) -> StreamingResponse:
    message = payload.message.strip()
    if not message:
        raise HTTPException(status_code=422, detail="Message must contain text.")

    chat_agent, repo_agents = _get_provider_agents(request, payload.provider)
    history: list[dict[str, str]] | None = None
    session_id = (payload.session_id or "").strip() or None
    if session_id:
        detail = get_session_with_turns(request.app.state.settings.sqlite_db_path, session_id)
        if detail is None:
            raise HTTPException(status_code=404, detail="Session not found.")
        history = [{"role": t.role, "content": t.content} for t in detail.turns]

    repo_slug = (payload.repo or "").strip()
    context: RepoContext | None = None
    active_agent = chat_agent
    pinned_sha: str | None = None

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
            repo_agents["executor"]
            if is_two_stage
            else repo_agents[payload.architecture]
        )
        planner_agent = repo_agents["planner"] if is_two_stage else None
        pause_after_plan = (
            payload.architecture == "hitl"
            and not (payload.approved_plan and payload.approved_plan.strip())
        )
    else:
        planner_agent = None
        pause_after_plan = False

    async def event_generator() -> AsyncIterator[str]:
        started = time.perf_counter()
        try:
            event_iter = (
                stream_pydantic_agent_events(
                    _get_pydantic_repo_agents(request, payload.provider),
                    message,
                    context=context,
                    architecture=payload.architecture,
                    max_turns=payload.max_turns,
                    temperature=payload.temperature,
                    instructions=payload.instructions,
                    pause_after_plan=pause_after_plan,
                    approved_plan=payload.approved_plan,
                    history=history,
                    structured_output=payload.structured_output,
                )
                if context is not None and payload.engine == "pydantic_ai"
                else stream_agent_events(
                    active_agent,  # type: ignore[arg-type]
                    message,
                    context=context,
                    max_turns=payload.max_turns,
                    temperature=payload.temperature,
                    instructions=payload.instructions,
                    planner_agent=planner_agent,
                    architecture=payload.architecture,
                    pause_after_plan=pause_after_plan,
                    approved_plan=payload.approved_plan,
                    history=history,
                    structured_output=payload.structured_output,
                )
            )
            async for event_name, event_data in event_iter:
                if (
                    event_name == "done"
                    and session_id
                    and not event_data.get("awaiting_approval")
                ):
                    elapsed_ms = round((time.perf_counter() - started) * 1000)
                    db_path = request.app.state.settings.sqlite_db_path
                    append_turn(
                        db_path,
                        session_id,
                        role="user",
                        content=message,
                        commit_sha=pinned_sha,
                    )
                    append_turn(
                        db_path,
                        session_id,
                        role="assistant",
                        content=str(event_data.get("answer", "")),
                        plan=event_data.get("plan") if isinstance(event_data.get("plan"), str) else None,
                        tool_calls=event_data.get("tool_calls") if isinstance(event_data.get("tool_calls"), list) else [],  # type: ignore[arg-type]
                        citations=event_data.get("citations") if isinstance(event_data.get("citations"), list) else [],  # type: ignore[arg-type]
                        latency_ms=elapsed_ms,
                        commit_sha=pinned_sha,
                    )
                yield _format_sse(event_name, event_data)
        except (InputGuardrailTripwireTriggered, OutputGuardrailTripwireTriggered) as exc:
            info = getattr(exc.guardrail_result.output, "output_info", None)
            reason = info.get("reason") if isinstance(info, dict) else "Blocked by guardrail."
            yield _format_sse("error", {"detail": str(reason)})
        except Exception as exc:
            log_trace("sse", "stream_unhandled_error", error=str(exc))
            yield _format_sse("error", {"status": 500, "detail": f"Stream failed: {exc}"})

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


def _build_compare_targets(
    payload: CompareRequest,
) -> list[tuple[Provider, ToolArchitecture, AgentEngine, bool, bool]]:
    unique_providers: list[Provider] = []
    for p in payload.providers:
        if p not in unique_providers:
            unique_providers.append(p)
    unique_archs: list[ToolArchitecture] = []
    for arch in payload.architectures:
        if arch not in unique_archs:
            unique_archs.append(arch)
    unique_engines: list[AgentEngine] = []
    for eng in payload.engines:
        if eng not in unique_engines:
            unique_engines.append(eng)
    unique_structured: list[bool] = []
    for so in payload.structured_outputs:
        if so not in unique_structured:
            unique_structured.append(so)
    unique_retries: list[bool] = []
    for rt in payload.output_retries:
        if rt not in unique_retries:
            unique_retries.append(rt)

    if len(unique_retries) > 1:
        return [
            (unique_providers[0], unique_archs[0], unique_engines[0], unique_structured[0], rt)
            for rt in unique_retries
        ]
    if len(unique_structured) > 1:
        return [
            (unique_providers[0], unique_archs[0], unique_engines[0], so, unique_retries[0])
            for so in unique_structured
        ]
    if len(unique_engines) > 1:
        return [
            (unique_providers[0], unique_archs[0], eng, unique_structured[0], unique_retries[0])
            for eng in unique_engines
        ]
    if len(unique_providers) > 1:
        return [
            (p, unique_archs[0], unique_engines[0], unique_structured[0], unique_retries[0])
            for p in unique_providers
        ]
    return [
        (unique_providers[0], arch, unique_engines[0], unique_structured[0], unique_retries[0])
        for arch in unique_archs
    ]


async def _run_compare_single(
    provider: Provider,
    arch: ToolArchitecture,
    eng: AgentEngine,
    structured_output: bool,
    output_retry: bool,
    request: Request,
    message: str,
    owner: str,
    repo_name: str,
    pinned_sha: str,
    payload: CompareRequest,
) -> CompareResultItem:
    started = time.perf_counter()
    bundle = request.app.state.providers.get(provider)
    if bundle is None and provider == "ollama":
        bundle = {
            "model": request.app.state.settings.llm_model,
            "repo_agents": request.app.state.repo_agents,
        }
    if bundle is None:
        return CompareResultItem(
            architecture=arch,
            engine=eng,
            structured_output=structured_output,
            output_retry=output_retry,
            provider=provider,
            model="",
            status="error",
            latency_ms=0,
            tool_call_count=0,
            citation_count=0,
            answer_chars=0,
            has_citations=False,
            answer="",
            error=f"Provider '{provider}' is not configured. Set GROQ_API_KEY in backend/.env.",
        )

    model_name = str(bundle.get("model", ""))
    repo_agents = bundle["repo_agents"]  # type: ignore[index]
    context = RepoContext(
        github_client=request.app.state.github_client,
        owner=owner,
        repo=repo_name,
        commit_sha=pinned_sha,
        max_file_bytes=request.app.state.settings.github_max_file_bytes,
        max_file_lines=payload.max_file_lines,
    )
    is_two_stage = arch in ("plan_execute", "hitl")
    selected_agent = (
        repo_agents["executor"]
        if is_two_stage
        else repo_agents[arch]
    )
    planner = repo_agents["planner"] if is_two_stage else None

    try:
        if eng == "pydantic_ai":
            result = await ask_pydantic_repo_agent(
                _get_pydantic_repo_agents(request, provider),
                message,
                context,
                architecture=arch,
                max_turns=payload.max_turns,
                temperature=payload.temperature,
                structured_output=structured_output,
                allow_output_retry=output_retry,
            )
        else:
            result = await ask_repo_agent(
                selected_agent,
                message,
                context,
                max_turns=payload.max_turns,
                temperature=payload.temperature,
                planner_agent=planner,
                structured_output=structured_output,
            )
        elapsed_ms = round((time.perf_counter() - started) * 1000)
        answer = result.answer.strip()
        return CompareResultItem(
            architecture=arch,
            engine=eng,
            structured_output=structured_output,
            output_retry=output_retry,
            provider=provider,
            model=model_name,
            status="ok",
            latency_ms=elapsed_ms,
            ttft_ms=result.ttft_ms,
            usage=result.usage,
            tool_call_count=len(result.tool_calls),
            citation_count=len(result.citations),
            answer_chars=len(answer),
            has_citations=len(result.citations) > 0,
            answer=answer,
            plan=result.plan,
            tool_calls=result.tool_calls,
            citations=result.citations,
        )
    except (APIConnectionError, APIStatusError, GitHubError, RuntimeError, ValueError) as error:
        elapsed_ms = round((time.perf_counter() - started) * 1000)
        return CompareResultItem(
            architecture=arch,
            engine=eng,
            structured_output=structured_output,
            output_retry=output_retry,
            provider=provider,
            model=model_name,
            status="error",
            latency_ms=elapsed_ms,
            tool_call_count=0,
            citation_count=len(context.citations),
            answer_chars=0,
            has_citations=len(context.citations) > 0,
            answer="",
            citations=list(context.citations),
            error=str(error),
        )


@app.post("/api/chat/compare")
async def chat_compare(payload: CompareRequest, request: Request) -> CompareResponse:
    message = payload.message.strip()
    if not message:
        raise HTTPException(status_code=422, detail="Message must contain text.")

    try:
        owner, name = parse_repo_slug(payload.repo)
        pinned_sha = (payload.commit or "").strip()
        if not pinned_sha:
            _, pinned_sha = await resolve_default_branch_commit(
                request.app.state.github_client,
                owner,
                name,
            )
    except GitHubError as error:
        _raise_for_github_error(error)

    targets = _build_compare_targets(payload)

    wall_start = time.perf_counter()
    if payload.parallel:
        results = list(
            await asyncio.gather(
                *[
                    _run_compare_single(
                        prov, arch, eng, so, rt, request, message, owner, name, pinned_sha, payload
                    )
                    for prov, arch, eng, so, rt in targets
                ]
            )
        )
    else:
        results = []
        for prov, arch, eng, so, rt in targets:
            results.append(
                await _run_compare_single(
                    prov, arch, eng, so, rt, request, message, owner, name, pinned_sha, payload
                )
            )

    total_wall_ms = round((time.perf_counter() - wall_start) * 1000)
    return CompareResponse(
        repo=f"{owner}/{name}",
        commit_sha=pinned_sha,
        parallel=payload.parallel,
        total_wall_ms=total_wall_ms,
        results=results,
    )


@app.post("/api/chat/compare/stream")
async def chat_compare_stream(
    payload: CompareRequest, request: Request
) -> StreamingResponse:
    message = payload.message.strip()
    if not message:
        raise HTTPException(status_code=422, detail="Message must contain text.")

    try:
        owner, name = parse_repo_slug(payload.repo)
        pinned_sha = (payload.commit or "").strip()
        if not pinned_sha:
            _, pinned_sha = await resolve_default_branch_commit(
                request.app.state.github_client,
                owner,
                name,
            )
    except GitHubError as error:
        _raise_for_github_error(error)

    targets = _build_compare_targets(payload)

    retry_compare_mode = len({t[4] for t in targets}) > 1

    async def event_generator() -> AsyncIterator[str]:
        wall_start = time.perf_counter()
        def _target_id(prov: Provider, arch: ToolArchitecture, eng: AgentEngine, so: bool, rt: bool) -> str:
            if retry_compare_mode:
                return f"{prov}:{arch}:{eng}:{'retry' if rt else 'no-retry'}"
            if len({t[3] for t in targets}) > 1:
                return f"{prov}:{arch}:{eng}:{'structured' if so else 'plain'}"
            if eng != "openai_agents" or len({t[2] for t in targets}) > 1:
                return f"{prov}:{arch}:{eng}"
            return f"{prov}:{arch}"

        yield _format_sse(
            "start",
            {
                "repo": f"{owner}/{name}",
                "commit_sha": pinned_sha,
                "parallel": payload.parallel,
                "targets": [
                    {
                        "id": _target_id(prov, arch, eng, so, rt),
                        "provider": prov,
                        "architecture": arch,
                        "engine": eng,
                        "structured_output": so,
                        "output_retry": rt,
                        "model": str(
                            (request.app.state.providers.get(prov) or {}).get("model", "")
                        ),
                    }
                    for prov, arch, eng, so, rt in targets
                ],
            },
        )

        queue: asyncio.Queue[tuple[str, dict[str, object]] | None] = asyncio.Queue()

        async def run_one(
            prov: Provider, arch: ToolArchitecture, eng: AgentEngine, so: bool, rt: bool
        ) -> None:
            started = time.perf_counter()
            target_id = _target_id(prov, arch, eng, so, rt)
            bundle = request.app.state.providers.get(prov)
            if bundle is None and prov == "ollama":
                bundle = {
                    "model": request.app.state.settings.llm_model,
                    "repo_agents": request.app.state.repo_agents,
                }
            if bundle is None:
                await queue.put(
                    (
                        "arch_event",
                        {
                            "target_id": target_id,
                            "provider": prov,
                            "architecture": arch,
                            "engine": eng,
                            "structured_output": so,
                            "output_retry": rt,
                            "kind": "error",
                            "elapsed_ms": 0,
                            "payload": {
                                "status": 503,
                                "detail": f"Provider '{prov}' is not configured. Set GROQ_API_KEY in backend/.env.",
                            },
                        },
                    )
                )
                return

            repo_agents = bundle["repo_agents"]  # type: ignore[index]
            context = RepoContext(
                github_client=request.app.state.github_client,
                owner=owner,
                repo=name,
                commit_sha=pinned_sha,
                max_file_bytes=request.app.state.settings.github_max_file_bytes,
                max_file_lines=payload.max_file_lines,
            )
            is_two_stage = arch in ("plan_execute", "hitl")
            selected_agent = (
                repo_agents["executor"]
                if is_two_stage
                else repo_agents[arch]
            )
            planner = repo_agents["planner"] if is_two_stage else None

            try:
                if eng == "pydantic_ai" and retry_compare_mode:
                    await queue.put(
                        (
                            "arch_event",
                            {
                                "target_id": target_id,
                                "provider": prov,
                                "architecture": arch,
                                "engine": eng,
                                "structured_output": so,
                                "output_retry": rt,
                                "kind": "status",
                                "elapsed_ms": 0,
                                "payload": {"stage": "running", "agent": "RepoLens-Pydantic"},
                            },
                        )
                    )
                    res = await ask_pydantic_repo_agent(
                        _get_pydantic_repo_agents(request, prov),
                        message,
                        context,
                        architecture=arch,
                        max_turns=payload.max_turns,
                        temperature=payload.temperature,
                        structured_output=so,
                        allow_output_retry=rt,
                    )
                    elapsed_ms = round((time.perf_counter() - started) * 1000)
                    if res.plan:
                        await queue.put(
                            (
                                "arch_event",
                                {
                                    "target_id": target_id,
                                    "provider": prov,
                                    "architecture": arch,
                                    "engine": eng,
                                    "structured_output": so,
                                    "output_retry": rt,
                                    "kind": "plan",
                                    "elapsed_ms": elapsed_ms,
                                    "payload": {"plan": res.plan},
                                },
                            )
                        )
                    for idx, tc in enumerate(res.tool_calls, start=1):
                        await queue.put(
                            (
                                "arch_event",
                                {
                                    "target_id": target_id,
                                    "provider": prov,
                                    "architecture": arch,
                                    "engine": eng,
                                    "structured_output": so,
                                    "output_retry": rt,
                                    "kind": "tool_call",
                                    "elapsed_ms": elapsed_ms,
                                    "payload": {"index": idx, "name": tc.name, "arguments": tc.arguments},
                                },
                            )
                        )
                        await queue.put(
                            (
                                "arch_event",
                                {
                                    "target_id": target_id,
                                    "provider": prov,
                                    "architecture": arch,
                                    "engine": eng,
                                    "structured_output": so,
                                    "output_retry": rt,
                                    "kind": "tool_output",
                                    "elapsed_ms": elapsed_ms,
                                    "payload": {
                                        "index": idx,
                                        "name": tc.name,
                                        "output_preview": tc.output_preview,
                                        "output": tc.output,
                                    },
                                },
                            )
                        )
                    await queue.put(
                        (
                            "arch_event",
                            {
                                "target_id": target_id,
                                "provider": prov,
                                "architecture": arch,
                                "engine": eng,
                                "structured_output": so,
                                "output_retry": rt,
                                "kind": "done",
                                "elapsed_ms": elapsed_ms,
                                "payload": {
                                    "answer": res.answer,
                                    "plan": res.plan,
                                    "tool_calls": [c.model_dump() for c in res.tool_calls],
                                    "citations": res.citations,
                                    "ttft_ms": elapsed_ms,
                                    "usage": res.usage.model_dump() if res.usage else None,
                                },
                            },
                        )
                    )
                    return

                ev_iter = (
                    stream_pydantic_agent_events(
                        _get_pydantic_repo_agents(request, prov),
                        message,
                        context=context,
                        architecture=arch,
                        max_turns=payload.max_turns,
                        temperature=payload.temperature,
                        structured_output=so,
                    )
                    if eng == "pydantic_ai"
                    else stream_agent_events(
                        selected_agent,
                        message,
                        context=context,
                        max_turns=payload.max_turns,
                        temperature=payload.temperature,
                        planner_agent=planner,
                        architecture=arch,
                        structured_output=so,
                    )
                )
                async for ev_name, ev_data in ev_iter:
                    elapsed_ms = round((time.perf_counter() - started) * 1000)
                    await queue.put(
                        (
                            "arch_event",
                            {
                                "target_id": target_id,
                                "provider": prov,
                                "architecture": arch,
                                "engine": eng,
                                "structured_output": so,
                                "output_retry": rt,
                                "kind": ev_name,
                                "elapsed_ms": elapsed_ms,
                                "payload": ev_data,
                            },
                        )
                    )
            except (
                APIConnectionError,
                APIStatusError,
                GitHubError,
                RuntimeError,
                ValueError,
            ) as error:
                elapsed_ms = round((time.perf_counter() - started) * 1000)
                await queue.put(
                    (
                        "arch_event",
                        {
                            "target_id": target_id,
                            "provider": prov,
                            "architecture": arch,
                            "engine": eng,
                            "structured_output": so,
                            "output_retry": rt,
                            "kind": "error",
                            "elapsed_ms": elapsed_ms,
                            "payload": {"status": 503, "detail": str(error)},
                        },
                    )
                )

        async def orchestrate() -> None:
            if payload.parallel:
                await asyncio.gather(
                    *(run_one(prov, arch, eng, so, rt) for prov, arch, eng, so, rt in targets)
                )
            else:
                for prov, arch, eng, so, rt in targets:
                    await run_one(prov, arch, eng, so, rt)
            await queue.put(None)

        task = asyncio.create_task(orchestrate())
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                ev_name, ev_data = item
                yield _format_sse(ev_name, ev_data)
        finally:
            if not task.done():
                task.cancel()

        total_wall_ms = round((time.perf_counter() - wall_start) * 1000)
        yield _format_sse("compare_done", {"total_wall_ms": total_wall_ms})

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/api/eval/judge")
async def eval_judge(payload: JudgeRequest, request: Request) -> JudgeResponse:
    bundle = request.app.state.providers.get(payload.judge_provider)
    if bundle is None:
        raise HTTPException(
            status_code=503,
            detail=f"Judge provider '{payload.judge_provider}' is not configured.",
        )

    client = bundle["client"]  # type: ignore[index]
    model = str(bundle["model"])

    async def eval_one(cand: JudgeCandidateInput) -> EvaluatedCandidate:
        verdict = None
        judge_err: str | None = None
        try:
            verdict = await judge_answer(
                client,  # type: ignore[arg-type]
                model,
                question=payload.question,
                candidate_answer=cand.answer,
                citations=cand.citations,
                evidence_text=cand.evidence_text,
                reference_answer=payload.reference_answer,
            )
        except (APIConnectionError, APIStatusError, ValueError, TypeError, RuntimeError) as error:
            judge_err = str(error)

        ref_for_bert = (payload.reference_answer or "").strip() or cand.evidence_text.strip()
        bert = compute_bert_score(cand.answer, ref_for_bert) if ref_for_bert else None
        return EvaluatedCandidate(
            id=cand.id,
            verdict=verdict,
            bert_score=bert,
            judge_error=judge_err,
        )

    results = list(await asyncio.gather(*(eval_one(c) for c in payload.candidates)))
    bert_available = any(r.bert_score is not None for r in results)
    return JudgeResponse(
        judge_provider=payload.judge_provider,
        judge_model=model,
        bert_available=bert_available,
        results=results,
    )


@app.get("/api/eval/dataset")
async def api_eval_dataset() -> EvalDataset:
    return load_eval_dataset()


@app.get("/api/eval/runs")
async def api_eval_runs(request: Request) -> list[BenchmarkRunSummary]:
    return list_benchmark_runs(request.app.state.settings.sqlite_db_path)


@app.get("/api/eval/runs/{run_id}")
async def api_eval_run_detail(run_id: str, request: Request) -> BenchmarkRunDetail:
    detail = get_benchmark_run(request.app.state.settings.sqlite_db_path, run_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Benchmark run not found.")
    return detail


@app.delete("/api/eval/runs/{run_id}")
async def api_eval_run_delete(run_id: str, request: Request) -> dict[str, bool]:
    deleted = delete_benchmark_run(request.app.state.settings.sqlite_db_path, run_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Benchmark run not found.")
    return {"deleted": True}


class AnalyzeRunRequest(BaseModel):
    provider: Provider = "ollama"


class EvalRootCause(BaseModel):
    category: Literal["network_error", "agent_tool_use", "dataset_scoring", "other"]
    question_ids: list[str] = Field(default_factory=list)
    summary: str
    next_action: str


class EvalAnalysisReport(BaseModel):
    headline: str
    root_causes: list[EvalRootCause] = Field(default_factory=list)


def _format_eval_analysis(report: EvalAnalysisReport) -> str:
    lines = [f"**{report.headline.strip()}**", ""]
    for item in report.root_causes:
        q_list = ", ".join(item.question_ids) if item.question_ids else "general"
        lines.append(
            f"- **{item.category}** (`{q_list}`): {item.summary.strip()}\n"
            f"  - *Next:* {item.next_action.strip()}"
        )
    return "\n".join(lines).strip()


class ArchiveRunRequest(BaseModel):
    notes: str = Field(default="", max_length=12000)
    analysis_mode: Literal["manual", "ai"] = "manual"


def _eval_archive_dir() -> Path:
    return Path(__file__).resolve().parents[2] / "docs" / "eval_runs"


@app.post("/api/eval/runs/{run_id}/analyze")
async def api_eval_run_analyze(
    run_id: str, payload: AnalyzeRunRequest, request: Request
) -> dict[str, str]:
    detail = get_benchmark_run(request.app.state.settings.sqlite_db_path, run_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Benchmark run not found.")

    bundle = request.app.state.providers.get(payload.provider)
    if bundle is None:
        raise HTTPException(
            status_code=503,
            detail=f"Provider '{payload.provider}' is not configured.",
        )

    misses = [
        r
        for r in detail.results
        if r.factual_score < 1.0 or r.citation_score < 1.0 or r.error
    ]
    if not misses:
        s = detail.summary
        text = (
            f"- **100% pass rate** across all {s.question_count} questions "
            f"(avg latency {s.avg_latency_ms} ms, {s.total_cache_hits} cache hits).\n"
            "- **Next check:** Compare against `max_file_lines` or a different architecture for latency/cost gains."
        )
        update_benchmark_run_notes(
            request.app.state.settings.sqlite_db_path, run_id, text, "ai"
        )
        return {"analysis": text}

    miss_lines = []
    for r in misses[:12]:
        miss_lines.append(
            f"- {r.id} ({r.category}) | Factual={round(r.factual_score * 100)}% "
            f"Citation={round(r.citation_score * 100)}% | Q: {r.question}\n"
            f"  Expected facts={r.expected_facts}, paths={r.expected_paths}\n"
            f"  Output: {(r.error or r.answer)[:450]}"
        )

    s = detail.summary
    prompt = (
        "You are an AI eval engineer. Group the misses below into concise Markdown root-cause bullets "
        "(e.g. GitHub/network errors, agent tool-use/prompting gaps, or dataset/scoring quirks) and include "
        "a concrete next-step action for each group. Keep it under 220 words.\n\n"
        f"Run: {s.label} ({s.id}) | {s.provider}/{s.model} | {s.architecture} | "
        f"Factual={round(s.avg_factual_score * 100)}% Citation={round(s.avg_citation_score * 100)}%\n\n"
        + "\n".join(miss_lines)
    )

    client: AsyncOpenAI = bundle["client"]  # type: ignore[assignment]
    model = str(bundle["model"])
    set_tracing_disabled(True)
    llm = OpenAIChatCompletionsModel(model=model, openai_client=client)
    run_config = RunConfig(model_settings=ModelSettings(temperature=0.0))
    instructions = (
        "You are an AI eval engineer. Group the missed questions by root cause "
        "(network_error, agent_tool_use, dataset_scoring, other) with exact question IDs "
        "and a concrete next_action for each group."
    )
    try:
        try:
            analyzer = Agent(
                name="RepoLens-EvalAnalyzer",
                instructions=instructions,
                model=llm,
                output_type=EvalAnalysisReport,
            )
            res = await Runner.run(analyzer, prompt, max_turns=1, run_config=run_config)
        except (APIStatusError, AgentsException):
            plain_analyzer = Agent(
                name="RepoLens-EvalAnalyzer-Plain",
                instructions=instructions,
                model=llm,
            )
            res = await Runner.run(plain_analyzer, prompt, max_turns=1, run_config=run_config)

        raw_out = res.final_output
        if isinstance(raw_out, EvalAnalysisReport):
            text = _format_eval_analysis(raw_out)
        else:
            text = str(raw_out or "").strip()
    except (APIConnectionError, APIStatusError, AgentsException, ValueError, RuntimeError) as error:
        raise HTTPException(
            status_code=502, detail=f"AI analysis failed: {error}"
        ) from error

    analysis_text = text or "No analysis returned."
    update_benchmark_run_notes(
        request.app.state.settings.sqlite_db_path, run_id, analysis_text, "ai"
    )
    return {"analysis": analysis_text}


@app.post("/api/eval/runs/{run_id}/archive")
async def api_eval_run_archive(
    run_id: str, payload: ArchiveRunRequest, request: Request
) -> dict[str, object]:
    db_path = request.app.state.settings.sqlite_db_path
    detail = get_benchmark_run(db_path, run_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Benchmark run not found.")

    update_benchmark_run_notes(
        db_path, run_id, payload.notes.strip(), payload.analysis_mode
    )

    s = detail.summary
    slug = re.sub(r"[^a-z0-9-_]+", "-", (s.label or s.id).lower()).strip("-") or "run"
    filename = f"{s.id}_{slug}.md"
    archive_dir = _eval_archive_dir()
    archived_path: str | None = None
    try:
        archive_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        return {
            "stored_in_db": True,
            "path": None,
            "filename": filename,
        }

    latencies = sorted(r.latency_ms for r in detail.results)
    p95 = latencies[min(len(latencies) - 1, int(0.95 * (len(latencies) - 1)))] if latencies else 0
    total_tools = sum(r.tool_call_count for r in detail.results)
    notes_body = payload.notes.strip() or "_No notes recorded._"
    mode_label = "AI-assisted" if payload.analysis_mode == "ai" else "Manual"

    lines = [
        f"# RepoLens Eval: {s.label} (`{s.id}`)",
        "",
        f"- **Run ID:** `{s.id}`",
        f"- **Provider / Model:** {s.provider} (`{s.model}`)",
        f"- **Architecture:** `{s.architecture}`",
        f"- **Config:** cache={str(s.cache_enabled).lower()} · max_file_lines={s.max_file_lines}",
        f"- **Questions:** {s.question_count}",
        f"- **Factual Score:** {round(s.avg_factual_score * 100)}%",
        f"- **Citation Score:** {round(s.avg_citation_score * 100)}%",
        f"- **Avg / P95 Latency:** {s.avg_latency_ms} ms / {p95} ms",
        f"- **Tools / Cache Hits:** {total_tools} / {s.total_cache_hits}",
        "",
        f"## Root-Cause Analysis & Notes ({mode_label})",
        "",
        notes_body,
        "",
        "## Summary",
        "",
        "| ID | Category | Factual | Citation | Tools | Cache | Latency |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for r in detail.results:
        lines.append(
            f"| {r.id} | {r.category} | {round(r.factual_score * 100)}% | "
            f"{round(r.citation_score * 100)}% | {r.tool_call_count} | {r.cache_hits} | {r.latency_ms} ms |"
        )

    misses = [
        r
        for r in detail.results
        if r.factual_score < 1.0 or r.citation_score < 1.0 or r.error
    ]
    if misses:
        lines.extend(["", "## Missed / Partial Questions", ""])
        for r in misses:
            lines.extend(
                [
                    f"### {r.id} ({r.category}) — {r.question}",
                    "",
                    f"- **Factual:** {round(r.factual_score * 100)}% · **Citation:** {round(r.citation_score * 100)}%",
                    f"- **Expected facts:** {', '.join(r.expected_facts) or '(none)'}",
                    f"- **Expected paths:** {', '.join(r.expected_paths) or '(none)'}",
                    "",
                    r.error or r.answer,
                    "",
                ]
            )

    (archive_dir / filename).write_text("\n".join(lines) + "\n", encoding="utf-8")
    archived_path = f"docs/eval_runs/{filename}"

    readme_path = archive_dir / "README.md"
    row_line = (
        f"| `{s.id}` | {s.label} | `{s.provider} ({s.model})` | `{s.architecture}` | "
        f"`{str(s.cache_enabled).lower()}` | {round(s.avg_factual_score * 100)}% | "
        f"{round(s.avg_citation_score * 100)}% | {s.avg_latency_ms} ms | [{filename}]({filename}) |"
    )
    if readme_path.exists():
        existing = readme_path.read_text(encoding="utf-8").splitlines()
        filtered = [ln for ln in existing if not ln.startswith(f"| `{s.id}` |")]
        filtered.append(row_line)
        readme_path.write_text("\n".join(filtered) + "\n", encoding="utf-8")
    else:
        readme_path.write_text(
            "\n".join(
                [
                    "# RepoLens Eval Archive",
                    "",
                    "| Run ID | Label | Model | Arch | Cache | Factual | Citation | Avg Latency | Report |",
                    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
                    row_line,
                ]
            )
            + "\n",
            encoding="utf-8",
        )

    return {
        "stored_in_db": True,
        "path": archived_path,
        "filename": filename,
    }


@app.post("/api/eval/run")
async def api_eval_run(
    payload: BenchmarkRunRequest, request: Request
) -> BenchmarkRunDetail:
    _, repo_agents = _get_provider_agents(request, payload.provider)
    bundle = request.app.state.providers.get(payload.provider)
    model_name = str((bundle or {}).get("model", request.app.state.settings.llm_model))

    judge_client = None
    judge_model = ""
    if payload.use_llm_judge:
        j_bundle = request.app.state.providers.get(payload.judge_provider)
        if j_bundle is None:
            raise HTTPException(
                status_code=503,
                detail=f"Judge provider '{payload.judge_provider}' is not configured.",
            )
        judge_client = j_bundle["client"]
        judge_model = str(j_bundle["model"])

    dataset = load_eval_dataset()
    owner, repo_name = parse_repo_slug(dataset.repo)
    shared_cache: dict[tuple[str, ...], object] | None = (
        {} if payload.cache_enabled else None
    )

    is_two_stage = payload.architecture in ("plan_execute", "hitl")
    selected_agent = (
        repo_agents["executor"]
        if is_two_stage
        else repo_agents[payload.architecture]
    )
    planner = repo_agents["planner"] if is_two_stage else None

    results: list[QuestionEvalResult] = []
    for q in dataset.questions[: payload.limit]:
        context = RepoContext(
            github_client=request.app.state.github_client,
            owner=owner,
            repo=repo_name,
            commit_sha=dataset.commit_sha,
            max_file_bytes=request.app.state.settings.github_max_file_bytes,
            max_file_lines=payload.max_file_lines,
            cache=shared_cache,
        )
        started = time.perf_counter()
        try:
            if payload.engine == "pydantic_ai":
                agent_res = await ask_pydantic_repo_agent(
                    _get_pydantic_repo_agents(request, payload.provider),
                    q.question,
                    context,
                    architecture=payload.architecture,
                    max_turns=payload.max_turns,
                    temperature=payload.temperature,
                    structured_output=payload.structured_output,
                )
            else:
                agent_res = await ask_repo_agent(
                    selected_agent,
                    q.question,
                    context,
                    max_turns=payload.max_turns,
                    temperature=payload.temperature,
                    planner_agent=planner,
                    structured_output=payload.structured_output,
                )
            elapsed_ms = round((time.perf_counter() - started) * 1000)
            answer = agent_res.answer.strip()
            factual, citation = score_question_deterministic(
                q, answer, agent_res.citations
            )
            j_factual: int | None = None
            j_citation: int | None = None
            j_rationale: str | None = None
            if payload.use_llm_judge and judge_client is not None:
                try:
                    verdict = await judge_answer(
                        judge_client,  # type: ignore[arg-type]
                        judge_model,
                        question=q.question,
                        candidate_answer=answer,
                        citations=agent_res.citations,
                        evidence_text="\n".join(
                            c.output_preview for c in agent_res.tool_calls
                        ),
                        reference_answer=", ".join(q.expected_facts),
                    )
                    j_factual = verdict.factual_correctness
                    j_citation = verdict.citation_support
                    j_rationale = verdict.rationale
                except (
                    APIConnectionError,
                    APIStatusError,
                    ValueError,
                    TypeError,
                    RuntimeError,
                ):
                    j_rationale = "Judge failed for this question."

            results.append(
                QuestionEvalResult(
                    id=q.id,
                    category=q.category,
                    question=q.question,
                    expected_facts=q.expected_facts,
                    expected_paths=q.expected_paths,
                    answer=answer,
                    citations=agent_res.citations,
                    tool_call_count=len(agent_res.tool_calls),
                    cache_hits=context.cache_hits,
                    latency_ms=elapsed_ms,
                    factual_score=factual,
                    citation_score=citation,
                    judge_factual=j_factual,
                    judge_citation=j_citation,
                    judge_rationale=j_rationale,
                )
            )
        except (
            APIConnectionError,
            APIStatusError,
            GitHubError,
            RuntimeError,
            ValueError,
        ) as error:
            elapsed_ms = round((time.perf_counter() - started) * 1000)
            results.append(
                QuestionEvalResult(
                    id=q.id,
                    category=q.category,
                    question=q.question,
                    expected_facts=q.expected_facts,
                    expected_paths=q.expected_paths,
                    answer="",
                    citations=list(context.citations),
                    tool_call_count=0,
                    cache_hits=context.cache_hits,
                    latency_ms=elapsed_ms,
                    factual_score=0.0,
                    citation_score=0.0,
                    error=str(error),
                )
            )

    return save_benchmark_run(
        request.app.state.settings.sqlite_db_path,
        label=payload.label,
        dataset=dataset,
        provider=payload.provider,
        model=model_name,
        architecture=payload.architecture,
        engine=payload.engine,
        cache_enabled=payload.cache_enabled,
        max_file_lines=payload.max_file_lines,
        structured_output=payload.structured_output,
        results=results,
    )


@app.post("/api/eval/run/stream")
async def api_eval_run_stream(
    payload: BenchmarkRunRequest, request: Request
) -> StreamingResponse:
    _, repo_agents = _get_provider_agents(request, payload.provider)
    bundle = request.app.state.providers.get(payload.provider)
    model_name = str((bundle or {}).get("model", request.app.state.settings.llm_model))

    judge_client = None
    judge_model = ""
    if payload.use_llm_judge:
        j_bundle = request.app.state.providers.get(payload.judge_provider)
        if j_bundle is None:
            raise HTTPException(
                status_code=503,
                detail=f"Judge provider '{payload.judge_provider}' is not configured.",
            )
        judge_client = j_bundle["client"]
        judge_model = str(j_bundle["model"])

    dataset = load_eval_dataset()
    owner, repo_name = parse_repo_slug(dataset.repo)
    questions = dataset.questions[: payload.limit]
    shared_cache: dict[tuple[str, ...], object] | None = (
        {} if payload.cache_enabled else None
    )
    is_two_stage = payload.architecture in ("plan_execute", "hitl")
    selected_agent = (
        repo_agents["executor"]
        if is_two_stage
        else repo_agents[payload.architecture]
    )
    planner = repo_agents["planner"] if is_two_stage else None

    async def event_generator() -> AsyncIterator[str]:
        yield _format_sse(
            "eval_start",
            {
                "label": payload.label,
                "dataset_name": dataset.name,
                "repo": dataset.repo,
                "commit_sha": dataset.commit_sha,
                "provider": payload.provider,
                "model": model_name,
                "architecture": payload.architecture,
                "engine": payload.engine,
                "cache_enabled": payload.cache_enabled,
                "max_file_lines": payload.max_file_lines,
                "structured_output": payload.structured_output,
                "total": len(questions),
            },
        )

        results: list[QuestionEvalResult] = []
        for idx, q in enumerate(questions, start=1):
            yield _format_sse(
                "question_start",
                {
                    "index": idx,
                    "total": len(questions),
                    "id": q.id,
                    "category": q.category,
                    "question": q.question,
                },
            )
            context = RepoContext(
                github_client=request.app.state.github_client,
                owner=owner,
                repo=repo_name,
                commit_sha=dataset.commit_sha,
                max_file_bytes=request.app.state.settings.github_max_file_bytes,
                max_file_lines=payload.max_file_lines,
                cache=shared_cache,
            )
            started = time.perf_counter()
            try:
                if payload.engine == "pydantic_ai":
                    agent_res = await ask_pydantic_repo_agent(
                        _get_pydantic_repo_agents(request, payload.provider),
                        q.question,
                        context,
                        architecture=payload.architecture,
                        max_turns=payload.max_turns,
                        temperature=payload.temperature,
                        structured_output=payload.structured_output,
                    )
                else:
                    agent_res = await ask_repo_agent(
                        selected_agent,
                        q.question,
                        context,
                        max_turns=payload.max_turns,
                        temperature=payload.temperature,
                        planner_agent=planner,
                        structured_output=payload.structured_output,
                    )
                elapsed_ms = round((time.perf_counter() - started) * 1000)
                answer = agent_res.answer.strip()
                factual, citation = score_question_deterministic(
                    q, answer, agent_res.citations
                )
                j_factual: int | None = None
                j_citation: int | None = None
                j_rationale: str | None = None
                if payload.use_llm_judge and judge_client is not None:
                    try:
                        verdict = await judge_answer(
                            judge_client,  # type: ignore[arg-type]
                            judge_model,
                            question=q.question,
                            candidate_answer=answer,
                            citations=agent_res.citations,
                            evidence_text="\n".join(
                                c.output_preview for c in agent_res.tool_calls
                            ),
                            reference_answer=", ".join(q.expected_facts),
                        )
                        j_factual = verdict.factual_correctness
                        j_citation = verdict.citation_support
                        j_rationale = verdict.rationale
                    except (
                        APIConnectionError,
                        APIStatusError,
                        ValueError,
                        TypeError,
                        RuntimeError,
                    ):
                        j_rationale = "Judge failed for this question."

                item = QuestionEvalResult(
                    id=q.id,
                    category=q.category,
                    question=q.question,
                    expected_facts=q.expected_facts,
                    expected_paths=q.expected_paths,
                    answer=answer,
                    citations=agent_res.citations,
                    tool_call_count=len(agent_res.tool_calls),
                    cache_hits=context.cache_hits,
                    latency_ms=elapsed_ms,
                    factual_score=factual,
                    citation_score=citation,
                    judge_factual=j_factual,
                    judge_citation=j_citation,
                    judge_rationale=j_rationale,
                )
            except (
                APIConnectionError,
                APIStatusError,
                GitHubError,
                RuntimeError,
                ValueError,
            ) as error:
                elapsed_ms = round((time.perf_counter() - started) * 1000)
                item = QuestionEvalResult(
                    id=q.id,
                    category=q.category,
                    question=q.question,
                    expected_facts=q.expected_facts,
                    expected_paths=q.expected_paths,
                    answer="",
                    citations=list(context.citations),
                    tool_call_count=0,
                    cache_hits=context.cache_hits,
                    latency_ms=elapsed_ms,
                    factual_score=0.0,
                    citation_score=0.0,
                    error=str(error),
                )

            results.append(item)
            yield _format_sse(
                "question_done",
                {
                    "index": idx,
                    "total": len(questions),
                    "result": item.model_dump(),
                },
            )

        detail = save_benchmark_run(
            request.app.state.settings.sqlite_db_path,
            label=payload.label,
            dataset=dataset,
            provider=payload.provider,
            model=model_name,
            architecture=payload.architecture,
            engine=payload.engine,
            cache_enabled=payload.cache_enabled,
            max_file_lines=payload.max_file_lines,
            structured_output=payload.structured_output,
            results=results,
        )
        yield _format_sse("eval_done", detail.model_dump())

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
