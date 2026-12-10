from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient
from openai import APIStatusError, AsyncOpenAI

from app import main
from app.agents.repo_agent import (
    InvestigationPlan,
    InvestigationStep,
    RepoContext,
    _format_investigation_plan,
    _parse_plan_output,
    ask_repo_agent,
    create_repo_agents_by_architecture,
)
from app.services.benchmark import (
    EvalDataset,
    EvalQuestion,
    QuestionEvalResult,
    init_benchmark_table,
    save_benchmark_run,
)


def test_investigation_plan_formatting_and_agent_output_type():
    plan = InvestigationPlan(
        goal="Locate @click.command and default Command class",
        steps=[
            InvestigationStep(
                target_path="src/click/decorators.py",
                search_query="def command",
                reason="Find decorator overloads",
            ),
            InvestigationStep(
                target_path="src/click/core.py",
                reason="Inspect Command class",
            ),
        ],
        expected_files=["src/click/decorators.py", "src/click/core.py"],
    )
    formatted, structured = _parse_plan_output(plan)
    assert structured == plan
    assert "Goal: Locate @click.command and default Command class" in formatted
    assert "1. `src/click/decorators.py` (query: `def command`) — Find decorator overloads" in formatted
    assert "Expected files: src/click/decorators.py, src/click/core.py" in formatted

    client = AsyncOpenAI(api_key="test-key", base_url="http://localhost:11434/v1")
    agents_map = create_repo_agents_by_architecture(client, "qwen3:4b-instruct")
    assert agents_map["planner"].output_type is InvestigationPlan


@pytest.mark.anyio
async def test_ask_repo_agent_planner_falls_back_when_output_type_rejected(monkeypatch):
    client = AsyncOpenAI(api_key="test-key", base_url="http://localhost:11434/v1")
    agents_map = create_repo_agents_by_architecture(client, "qwen3:4b-instruct")

    calls = {"count": 0}

    async def fake_runner_run(agent, _msg, **_kwargs):
        calls["count"] += 1
        if calls["count"] == 1:
            req = httpx.Request("POST", "http://localhost:11434/v1/chat/completions")
            resp = httpx.Response(400, request=req)
            raise APIStatusError("json_schema unsupported", response=resp, body=None)
        return SimpleNamespace(
            final_output="1. Read pyproject.toml",
            new_items=[],
            context_wrapper=SimpleNamespace(usage=SimpleNamespace(requests=1, input_tokens=10, output_tokens=5, total_tokens=15)),
        )

    monkeypatch.setattr("app.agents.repo_agent.Runner.run", fake_runner_run)
    async with httpx.AsyncClient() as gh_client:
        rc = RepoContext(
            github_client=gh_client,
            owner="pallets",
            repo="click",
            commit_sha="abc123",
        )
        res = await ask_repo_agent(
            agents_map["executor"],
            "What build backend is used?",
            context=rc,
            planner_agent=agents_map["planner"],
            pause_after_plan=True,
        )

    assert calls["count"] == 2
    assert res.awaiting_approval is True
    assert res.plan == "1. Read pyproject.toml"
    assert res.plan_structured is None


def test_eval_analyze_uses_structured_report(monkeypatch, tmp_path):
    with TestClient(main.app) as client:
        db_path = tmp_path / "eval_struct.db"
        monkeypatch.setattr(client.app.state.settings, "sqlite_db_path", db_path)
        init_benchmark_table(db_path)

        ds = EvalDataset(
            name="test-ds",
            repo="pallets/click",
            commit_sha="abc123",
            questions=[
                EvalQuestion(
                    id="q10",
                    category="multi_file",
                    question="Where are exceptions exported?",
                    expected_facts=["ClickException"],
                    expected_paths=["src/click/exceptions.py", "src/click/__init__.py"],
                )
            ],
        )
        detail = save_benchmark_run(
            db_path,
            label="test-run",
            dataset=ds,
            provider="ollama",
            model="qwen3:4b-instruct",
            architecture="single_agent",
            cache_enabled=True,
            max_file_lines=150,
            results=[
                QuestionEvalResult(
                    id="q10",
                    category="multi_file",
                    question="Where are exceptions exported?",
                    answer="Defined in src/click/exceptions.py.",
                    expected_facts=["ClickException"],
                    expected_paths=["src/click/exceptions.py", "src/click/__init__.py"],
                    factual_score=1.0,
                    citation_score=0.5,
                    citations=["https://github.com/pallets/click/blob/abc123/src/click/exceptions.py"],
                    tool_call_count=1,
                    latency_ms=1000,
                )
            ],
        )

        async def fake_analyze_run(_agent, _prompt, **_kwargs):
            report = main.EvalAnalysisReport(
                headline="1 citation miss from skipped __init__.py inspection",
                root_causes=[
                    main.EvalRootCause(
                        category="agent_tool_use",
                        question_ids=["q10"],
                        summary="Stopped after reading exceptions.py without checking __init__.py.",
                        next_action="Inspect __init__.py on export questions.",
                    )
                ],
            )
            return SimpleNamespace(final_output=report)

        monkeypatch.setattr(main.Runner, "run", fake_analyze_run)
        res = client.post(
            f"/api/eval/runs/{detail.summary.id}/analyze",
            json={"provider": "ollama"},
        )
        assert res.status_code == 200
        analysis = res.json()["analysis"]
        assert "1 citation miss from skipped __init__.py inspection" in analysis
        assert "**agent_tool_use** (`q10`)" in analysis
