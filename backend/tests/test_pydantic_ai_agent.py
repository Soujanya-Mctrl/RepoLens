from __future__ import annotations

from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel

from app.agents.pydantic_repo_agent import (
    ask_pydantic_repo_agent,
    build_pydantic_repo_agents,
)
from app.agents.repo_agent import RepoContext
from app.services.benchmark import (
    EvalDataset,
    EvalQuestion,
    QuestionEvalResult,
    get_benchmark_run,
    init_benchmark_table,
    save_benchmark_run,
)
from app.services.github import RepoFileResult, RepoTreeResult, TreeEntry


def _make_context() -> RepoContext:
    return RepoContext(
        github_client=httpx.AsyncClient(),
        owner="pallets",
        repo="click",
        commit_sha="08b803cf32ceb2ae6a772c62d5da42757a897d44",
    )


@pytest.mark.anyio
async def test_pydantic_single_agent_runs_with_test_model() -> None:
    agents = build_pydantic_repo_agents(TestModel(custom_output_text="Click uses flit_core."))
    ctx = _make_context()
    tree = RepoTreeResult(
        owner="pallets",
        repo="click",
        commit_sha=ctx.commit_sha,
        entries=[TreeEntry(path="pyproject.toml", type="blob", size=120)],
        truncated=False,
        github_url=f"https://github.com/pallets/click/tree/{ctx.commit_sha}",
    )
    file_res = RepoFileResult(
        owner="pallets",
        repo="click",
        commit_sha=ctx.commit_sha,
        path="pyproject.toml",
        content='[build-system]\nbuild-backend = "flit_core.buildapi"\n',
        size=52,
        github_url=f"https://github.com/pallets/click/blob/{ctx.commit_sha}/pyproject.toml",
    )
    with (
        patch("app.agents.repo_agent.fetch_repo_tree", new=AsyncMock(return_value=tree)),
        patch("app.agents.repo_agent.fetch_repo_file", new=AsyncMock(return_value=file_res)),
    ):
        result = await ask_pydantic_repo_agent(
            agents,
            "What build backend does pyproject.toml use?",
            ctx,
            architecture="single_agent",
        )
    await ctx.github_client.aclose()
    assert "flit_core" in result.answer
    assert len(result.tool_calls) >= 1


@pytest.mark.anyio
async def test_pydantic_plan_execute_and_hitl_with_function_model() -> None:
    def planner_fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        # First call: return structured InvestigationPlan via the final_result tool
        tool_name = info.output_tools[0].name if info.output_tools else "final_result"
        return ModelResponse(
            parts=[
                ToolCallPart(
                    tool_name=tool_name,
                    args={
                        "goal": "Inspect pyproject.toml for build backend",
                        "steps": [
                            {
                                "target_path": "pyproject.toml",
                                "search_query": "build-backend",
                                "reason": "Check build system configuration",
                            }
                        ],
                        "expected_files": ["pyproject.toml"],
                    },
                )
            ]
        )

    def executor_fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        return ModelResponse(
            parts=[
                TextPart(
                    content=(
                        "Build backend is flit_core.buildapi. "
                        "https://github.com/pallets/click/blob/08b803cf32ceb2ae6a772c62d5da42757a897d44/pyproject.toml"
                    )
                )
            ]
        )

    agents = build_pydantic_repo_agents(FunctionModel(planner_fn))
    ctx = _make_context()
    with (
        agents["planner_tool"].override(model=FunctionModel(planner_fn)),
        agents["executor"].override(model=FunctionModel(executor_fn)),
    ):
        paused = await ask_pydantic_repo_agent(
            agents,
            "What build backend is configured?",
            ctx,
            architecture="hitl",
            pause_after_plan=True,
        )
        assert paused.awaiting_approval is True
        assert paused.plan_structured is not None
        assert paused.plan_structured.steps[0].target_path == "pyproject.toml"

        resumed = await ask_pydantic_repo_agent(
            agents,
            "What build backend is configured?",
            ctx,
            architecture="hitl",
            approved_plan=paused.plan,
        )
    await ctx.github_client.aclose()
    assert resumed.awaiting_approval is False
    assert "flit_core.buildapi" in resumed.answer


def test_benchmark_persists_pydantic_ai_engine(tmp_path: Path) -> None:
    db_path = tmp_path / "bench.db"
    init_benchmark_table(db_path)
    dataset = EvalDataset(
        name="click_20q",
        repo="pallets/click",
        commit_sha="08b803cf32ceb2ae6a772c62d5da42757a897d44",
        questions=[
            EvalQuestion(
                id="q01",
                category="direct_file",
                question="What build backend?",
                expected_facts=["flit_core"],
                expected_paths=["pyproject.toml"],
            )
        ],
    )
    saved = save_benchmark_run(
        db_path,
        label="pydantic-test",
        dataset=dataset,
        provider="ollama",
        model="qwen3:4b-instruct",
        architecture="plan_execute",
        engine="pydantic_ai",
        cache_enabled=True,
        max_file_lines=150,
        structured_output=True,
        results=[
            QuestionEvalResult(
                id="q01",
                category="direct_file",
                question="What build backend?",
                expected_facts=["flit_core"],
                expected_paths=["pyproject.toml"],
                answer="flit_core.buildapi",
                citations=[],
                tool_call_count=2,
                cache_hits=1,
                latency_ms=420,
                factual_score=1.0,
                citation_score=1.0,
            )
        ],
    )
    loaded = get_benchmark_run(db_path, saved.summary.id)
    assert loaded is not None
    assert loaded.summary.engine == "pydantic_ai"


@pytest.mark.anyio
async def test_pydantic_dynamic_instructions_and_output_validator_retry() -> None:
    ctx = _make_context()
    citation_url = f"https://github.com/pallets/click/blob/{ctx.commit_sha}/pyproject.toml"
    ctx.citations.append(citation_url)
    seen_instructions: list[str] = []
    attempts = 0

    def model_fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        nonlocal attempts
        attempts += 1
        for msg in messages:
            instr = getattr(msg, "instructions", None)
            if instr:
                seen_instructions.append(str(instr))
        if attempts == 1:
            return ModelResponse(parts=[TextPart(content="Build backend is flit_core.")])
        return ModelResponse(
            parts=[TextPart(content=f"Build backend is flit_core. Source: {citation_url}")]
        )

    agents = build_pydantic_repo_agents(FunctionModel(model_fn))
    with agents["single"].override(model=FunctionModel(model_fn)):
        result = await ask_pydantic_repo_agent(
            agents,
            "What build backend does pyproject.toml use?",
            ctx,
            architecture="single_agent",
        )
    await ctx.github_client.aclose()

    assert attempts == 2
    assert any(f"Pinned target: pallets/click @ {ctx.commit_sha}" in s for s in seen_instructions)
    assert citation_url in result.answer


@pytest.mark.anyio
async def test_pydantic_output_validator_retries_on_unopened_file_mention() -> None:
    ctx = _make_context()
    dec_url = f"https://github.com/pallets/click/blob/{ctx.commit_sha}/src/click/decorators.py"
    pyproject_url = f"https://github.com/pallets/click/blob/{ctx.commit_sha}/pyproject.toml"
    ctx.citations.append(dec_url)
    attempts = 0
    retry_prompts: list[str] = []

    def model_fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        nonlocal attempts
        attempts += 1
        for msg in messages:
            for part in getattr(msg, "parts", []):
                content = getattr(part, "content", None)
                if isinstance(content, str) and "not opened yet" in content:
                    retry_prompts.append(content)
        if attempts == 1:
            return ModelResponse(
                parts=[
                    TextPart(
                        content=(
                            f"`@click.command` is in `src/click/decorators.py` ({dec_url}), "
                            "and `pyproject.toml` specifies `requires-python = '>=3.7'`."
                        )
                    )
                ]
            )
        ctx.citations.append(pyproject_url)
        return ModelResponse(
            parts=[
                TextPart(
                    content=(
                        f"`@click.command` is in `src/click/decorators.py` ({dec_url}), "
                        f"and `pyproject.toml` specifies `requires-python = '>=3.11'` ({pyproject_url})."
                    )
                )
            ]
        )

    agents = build_pydantic_repo_agents(FunctionModel(model_fn))
    with agents["single"].override(model=FunctionModel(model_fn)):
        result = await ask_pydantic_repo_agent(
            agents,
            "Where is @click.command and what Python version is in pyproject.toml?",
            ctx,
            architecture="single_agent",
        )
    await ctx.github_client.aclose()

    assert attempts == 2
    assert any("pyproject.toml" in prompt for prompt in retry_prompts)
    assert "3.11" in result.answer


@pytest.mark.anyio
async def test_pydantic_output_validator_allows_negative_existence_statement() -> None:
    ctx = _make_context()
    attempts = 0

    def model_fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        nonlocal attempts
        attempts += 1
        return ModelResponse(
            parts=[
                TextPart(
                    content="This repository does not contain a Dockerfile or deployment.yaml."
                )
            ]
        )

    agents = build_pydantic_repo_agents(FunctionModel(model_fn))
    with agents["single"].override(model=FunctionModel(model_fn)):
        result = await ask_pydantic_repo_agent(
            agents,
            "Does this repository contain a Dockerfile or Kubernetes deployment YAML?",
            ctx,
            architecture="single_agent",
        )
    await ctx.github_client.aclose()

    assert attempts == 1
    assert "does not contain" in result.answer
