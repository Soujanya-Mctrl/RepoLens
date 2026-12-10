import httpx
import pytest
from fastapi.testclient import TestClient
from openai import APIConnectionError

from app import main
from app.agents.repo_agent import AgentRunResult, ToolCallTrace
from app.services.github import (
    GitHubRateLimitError,
    RepoFileResult,
    RepoNotFoundError,
    RepoTreeResult,
    TreeEntry,
)


@pytest.fixture
def client():
    with TestClient(main.app) as test_client:
        yield test_client


def test_health_allows_local_frontend(client):
    origin = "http://localhost:5173"
    response = client.get("/api/health", headers={"Origin": origin})

    assert response.status_code == 200
    assert response.json()["status"] == "healthy"
    assert "ollama" in response.json()["providers"]
    assert response.headers["access-control-allow-origin"] == origin


@pytest.mark.parametrize("message", ["", "  ", "x" * 4001])
def test_chat_rejects_invalid_messages(client, message):
    response = client.post("/api/chat", json={"message": message})

    assert response.status_code == 422


def test_chat_returns_agent_answer(client, monkeypatch):
    async def answer(_agent, message):
        assert message == "What is ASGI?"
        return "An interface for asynchronous Python web applications."

    monkeypatch.setattr(main, "ask_agent", answer)
    response = client.post("/api/chat", json={"message": " What is ASGI? "})

    assert response.status_code == 200
    assert response.json()["answer"] == "An interface for asynchronous Python web applications."


def test_inference_outage_preserves_backend_health(client, monkeypatch):
    async def unavailable(_agent, _message):
        raise APIConnectionError(request=httpx.Request("POST", "http://localhost:11434/v1"))

    monkeypatch.setattr(main, "ask_agent", unavailable)
    response = client.post("/api/chat", json={"message": "What is ASGI?"})

    assert response.status_code == 503
    assert "Ollama" in response.json()["detail"]
    assert client.get("/api/health").status_code == 200


def test_repo_tree_endpoint_returns_tree(client, monkeypatch):
    async def fake_tree(_client, owner, repo, *, commit_sha=None):
        assert (owner, repo, commit_sha) == ("pallets", "click", None)
        return RepoTreeResult(
            owner=owner,
            repo=repo,
            default_branch="main",
            commit_sha="abc123",
            truncated=False,
            entries=[TreeEntry(path="README.md", type="blob", size=100)],
            github_url="https://github.com/pallets/click/tree/abc123",
        )

    monkeypatch.setattr(main, "fetch_repo_tree", fake_tree)
    response = client.get("/api/repos/tree", params={"repo": "pallets/click"})

    assert response.status_code == 200
    assert response.json()["commit_sha"] == "abc123"


def test_repo_file_endpoint_maps_not_found_and_rate_limit(client, monkeypatch):
    async def missing_file(_client, _owner, _repo, _path, *, commit_sha=None, max_file_bytes=200_000):
        raise RepoNotFoundError("Repository, commit, or path not found on GitHub.")

    monkeypatch.setattr(main, "fetch_repo_file", missing_file)
    not_found = client.get("/api/repos/file", params={"repo": "octo/demo", "path": "nope.py"})
    assert not_found.status_code == 404

    async def rate_limited(_client, _owner, _repo, _path, *, commit_sha=None, max_file_bytes=200_000):
        raise GitHubRateLimitError("GitHub API rate limit exceeded.")

    monkeypatch.setattr(main, "fetch_repo_file", rate_limited)
    limited = client.get("/api/repos/file", params={"repo": "octo/demo", "path": "README.md"})
    assert limited.status_code == 429


def test_repo_file_endpoint_returns_file_and_permalink(client, monkeypatch):
    async def fake_file(_client, owner, repo, path, *, commit_sha=None, max_file_bytes=200_000):
        return RepoFileResult(
            owner=owner,
            repo=repo,
            path=path,
            commit_sha=commit_sha or "abc123",
            size=12,
            content="print('hi')\n",
            github_url=f"https://github.com/{owner}/{repo}/blob/{commit_sha or 'abc123'}/{path}",
        )

    monkeypatch.setattr(main, "fetch_repo_file", fake_file)
    response = client.get(
        "/api/repos/file",
        params={"repo": "pallets/click", "path": "src/click/__init__.py", "commit": "abc123"},
    )
    assert response.status_code == 200
    assert response.json()["github_url"] == "https://github.com/pallets/click/blob/abc123/src/click/__init__.py"


def test_chat_with_repo_returns_tool_calls_and_citations(client, monkeypatch):
    async def fake_resolve(_client, owner, repo):
        assert (owner, repo) == ("pallets", "click")
        return "main", "pin123"

    async def fake_repo_agent(_agent, message, context, *, max_turns, temperature, instructions):
        assert message == "What is in pyproject?"
        assert context.commit_sha == "pin123"
        assert context.max_file_lines == 150
        assert max_turns == 4
        assert temperature == 0.5
        assert instructions == "Be extra brief."
        return AgentRunResult(
            answer="It uses flit_core.",
            commit_sha="pin123",
            tool_calls=[
                ToolCallTrace(
                    name="read_repo_file",
                    arguments='{"path": "pyproject.toml"}',
                    output_preview="1: [build-system]",
                )
            ],
            citations=["https://github.com/pallets/click/blob/pin123/pyproject.toml"],
        )

    monkeypatch.setattr(main, "resolve_default_branch_commit", fake_resolve)
    monkeypatch.setattr(main, "ask_repo_agent", fake_repo_agent)

    response = client.post(
        "/api/chat",
        json={
            "message": "What is in pyproject?",
            "repo": "pallets/click",
            "max_turns": 4,
            "temperature": 0.5,
            "max_file_lines": 150,
            "instructions": "Be extra brief.",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["answer"] == "It uses flit_core."
    assert body["commit_sha"] == "pin123"
    assert len(body["tool_calls"]) == 1
    assert body["citations"] == ["https://github.com/pallets/click/blob/pin123/pyproject.toml"]


def test_chat_with_invalid_architecture_returns_422(client):
    response = client.post(
        "/api/chat",
        json={"message": "Explain", "repo": "pallets/click", "architecture": "unknown_arch"},
    )
    assert response.status_code == 422


def test_chat_with_invalid_repo_returns_422(client):
    response = client.post(
        "/api/chat",
        json={"message": "Explain this repo", "repo": "not-a-valid-slug"},
    )
    assert response.status_code == 422


def test_chat_stream_emits_sse_events(client, monkeypatch):
    async def fake_resolve(_client, owner, repo):
        assert (owner, repo) == ("pallets", "click")
        return "main", "pin123"

    async def fake_stream(*_args, **_kwargs):
        yield ("status", {"stage": "running_agent", "commit_sha": "pin123", "max_turns": 6})
        yield ("tool_call", {"index": 1, "name": "read_repo_file", "arguments": '{"path":"README.md"}'})
        yield ("tool_output", {"index": 1, "output_preview": "1: # Click", "citations": ["https://github.com/pallets/click/blob/pin123/README.md"]})
        yield ("text_delta", {"delta": "Click is "})
        yield ("text_delta", {"delta": "a CLI library."})
        yield (
            "done",
            {
                "answer": "Click is a CLI library.",
                "commit_sha": "pin123",
                "tool_calls": [
                    {
                        "name": "read_repo_file",
                        "arguments": '{"path":"README.md"}',
                        "output_preview": "1: # Click",
                    }
                ],
                "citations": ["https://github.com/pallets/click/blob/pin123/README.md"],
            },
        )

    monkeypatch.setattr(main, "resolve_default_branch_commit", fake_resolve)
    monkeypatch.setattr(main, "stream_agent_events", fake_stream)

    response = client.post(
        "/api/chat/stream",
        json={"message": "What is Click?", "repo": "pallets/click"},
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    text = response.text
    assert "event: tool_call" in text
    assert "event: tool_output" in text
    assert "event: text_delta" in text
    assert "event: done" in text
    assert "Click is a CLI library." in text


def test_chat_compare_runs_multiple_architectures(client, monkeypatch):
    async def fake_resolve(_client, owner, repo):
        assert (owner, repo) == ("pallets", "click")
        return "main", "pin999"

    async def fake_ask_repo(agent, _message, context, **_kwargs):
        return AgentRunResult(
            answer=f"Answered by {agent.name}",
            commit_sha=context.commit_sha,
            tool_calls=[
                ToolCallTrace(
                    name="read_repo_file",
                    arguments='{"path":"pyproject.toml"}',
                    output_preview="1: [project]",
                )
            ],
            citations=["https://github.com/pallets/click/blob/pin999/pyproject.toml"],
        )

    monkeypatch.setattr(main, "resolve_default_branch_commit", fake_resolve)
    monkeypatch.setattr(main, "ask_repo_agent", fake_ask_repo)

    response = client.post(
        "/api/chat/compare",
        json={
            "message": "What build backend is used?",
            "repo": "pallets/click",
            "architectures": ["single_agent", "plan_execute"],
            "parallel": True,
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["commit_sha"] == "pin999"
    assert body["parallel"] is True
    assert len(body["results"]) == 2
    assert body["results"][0]["architecture"] == "single_agent"
    assert body["results"][1]["architecture"] == "plan_execute"
    assert body["results"][0]["citation_count"] == 1


def test_chat_compare_stream_emits_start_arch_events_and_done(client, monkeypatch):
    async def fake_resolve(_client, owner, repo):
        assert (owner, repo) == ("pallets", "click")
        return "main", "pin999"

    async def fake_stream(agent, _message, *, architecture="single_agent", **_kwargs):
        yield ("status", {"stage": "running_agent", "agent": agent.name})
        yield ("text_delta", {"delta": f"Hi from {architecture}"})
        yield (
            "done",
            {
                "answer": f"Hi from {architecture}",
                "commit_sha": "pin999",
                "architecture": architecture,
                "tool_calls": [],
                "citations": [],
            },
        )

    monkeypatch.setattr(main, "resolve_default_branch_commit", fake_resolve)
    monkeypatch.setattr(main, "stream_agent_events", fake_stream)

    response = client.post(
        "/api/chat/compare/stream",
        json={
            "message": "Explain",
            "repo": "pallets/click",
            "architectures": ["single_agent", "handoffs"],
            "parallel": True,
        },
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert "event: start" in response.text
    assert "event: arch_event" in response.text
    assert "event: compare_done" in response.text
    assert "Hi from single_agent" in response.text
    assert "Hi from handoffs" in response.text


def test_sessions_crud_and_chat_persistence(client, monkeypatch, tmp_path):
    monkeypatch.setattr(client.app.state.settings, "sqlite_db_path", tmp_path / "api.db")
    from app.services.sessions import init_db

    init_db(client.app.state.settings.sqlite_db_path)

    async def fake_resolve(_client, owner, repo):
        return "main", "pin555"

    monkeypatch.setattr(main, "resolve_default_branch_commit", fake_resolve)

    created = client.post("/api/sessions", json={"repo": "pallets/click"})
    assert created.status_code == 200
    sid = created.json()["id"]
    assert created.json()["commit_sha"] == "pin555"

    async def fake_repo_agent(_agent, message, context, **_kwargs):
        return AgentRunResult(
            answer=f"Answer to: {message}",
            commit_sha=context.commit_sha,
            tool_calls=[],
            citations=["https://github.com/pallets/click/blob/pin555/README.md"],
        )

    monkeypatch.setattr(main, "ask_repo_agent", fake_repo_agent)

    chat_res = client.post(
        "/api/chat",
        json={"message": "Explain Click", "repo": "pallets/click", "commit": "pin555", "session_id": sid},
    )
    assert chat_res.status_code == 200
    assert chat_res.json()["session_id"] == sid

    detail = client.get(f"/api/sessions/{sid}")
    assert detail.status_code == 200
    assert len(detail.json()["turns"]) == 2

    deleted = client.delete(f"/api/sessions/{sid}")
    assert deleted.status_code == 200
    assert client.get(f"/api/sessions/{sid}").status_code == 404


def test_unconfigured_groq_provider_returns_503(client, monkeypatch):
    monkeypatch.delitem(client.app.state.providers, "groq", raising=False)
    res = client.post(
        "/api/chat",
        json={"message": "Hello", "provider": "groq"},
    )
    assert res.status_code == 503
    assert "GROQ_API_KEY" in res.json()["detail"]


def test_chat_compare_providers_handles_unconfigured_groq(client, monkeypatch):
    monkeypatch.delitem(client.app.state.providers, "groq", raising=False)

    async def fake_resolve(_client, owner, repo):
        return "main", "pin999"

    async def fake_ask_repo(agent, _message, context, **_kwargs):
        return AgentRunResult(
            answer="Local answer",
            commit_sha=context.commit_sha,
            tool_calls=[],
            citations=[],
        )

    monkeypatch.setattr(main, "resolve_default_branch_commit", fake_resolve)
    monkeypatch.setattr(main, "ask_repo_agent", fake_ask_repo)

    res = client.post(
        "/api/chat/compare",
        json={
            "message": "Explain",
            "repo": "pallets/click",
            "providers": ["ollama", "groq"],
            "architectures": ["single_agent"],
            "parallel": True,
        },
    )
    assert res.status_code == 200
    items = res.json()["results"]
    assert len(items) == 2
    assert items[0]["provider"] == "ollama"
    assert items[0]["status"] == "ok"
    assert items[1]["provider"] == "groq"
    assert items[1]["status"] == "error"
    assert "GROQ_API_KEY" in items[1]["error"]


def test_eval_judge_endpoint(client, monkeypatch):
    from app.services.evaluator import JudgeVerdict

    async def fake_judge(*_args, **_kwargs):
        return JudgeVerdict(
            factual_correctness=4,
            citation_support=5,
            hallucination_detected=False,
            rationale="Accurate and cited.",
        )

    monkeypatch.setattr(main, "judge_answer", fake_judge)
    monkeypatch.setattr(main, "compute_bert_score", lambda *_a: None)

    res = client.post(
        "/api/eval/judge",
        json={
            "question": "What build backend?",
            "judge_provider": "ollama",
            "candidates": [
                {
                    "id": "ollama:single_agent",
                    "answer": "flit_core",
                    "citations": ["https://github.com/pallets/click/blob/abc/pyproject.toml"],
                }
            ],
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["judge_provider"] == "ollama"
    assert body["bert_available"] is False
    assert body["results"][0]["verdict"]["factual_correctness"] == 4


def test_eval_dataset_and_benchmark_run_endpoints(client, monkeypatch, tmp_path):
    monkeypatch.setattr(client.app.state.settings, "sqlite_db_path", tmp_path / "bench.db")
    from app.services.benchmark import init_benchmark_table

    init_benchmark_table(client.app.state.settings.sqlite_db_path)

    ds = client.get("/api/eval/dataset")
    assert ds.status_code == 200
    assert len(ds.json()["questions"]) == 20

    async def fake_ask_repo(_agent, _message, context, **_kwargs):
        return AgentRunResult(
            answer="click uses flit_core and requires Python 3.11.",
            commit_sha=context.commit_sha,
            tool_calls=[],
            citations=[f"https://github.com/pallets/click/blob/{context.commit_sha}/pyproject.toml"],
        )

    monkeypatch.setattr(main, "ask_repo_agent", fake_ask_repo)

    run_res = client.post(
        "/api/eval/run",
        json={
            "label": "smoke-baseline",
            "provider": "ollama",
            "architecture": "single_agent",
            "cache_enabled": True,
            "limit": 2,
        },
    )
    assert run_res.status_code == 200
    body = run_res.json()
    assert body["summary"]["label"] == "smoke-baseline"
    assert body["summary"]["question_count"] == 2
    assert body["summary"]["avg_factual_score"] == 1.0

    runs = client.get("/api/eval/runs")
    assert runs.status_code == 200
    assert len(runs.json()) == 1


def test_eval_run_stream_emits_question_events_and_saves(client, monkeypatch, tmp_path):
    monkeypatch.setattr(client.app.state.settings, "sqlite_db_path", tmp_path / "bench_stream.db")
    from app.services.benchmark import init_benchmark_table

    init_benchmark_table(client.app.state.settings.sqlite_db_path)

    async def fake_ask_repo(_agent, _message, context, **_kwargs):
        return AgentRunResult(
            answer="click uses flit_core and requires Python 3.11.",
            commit_sha=context.commit_sha,
            tool_calls=[],
            citations=[f"https://github.com/pallets/click/blob/{context.commit_sha}/pyproject.toml"],
        )

    monkeypatch.setattr(main, "ask_repo_agent", fake_ask_repo)

    res = client.post(
        "/api/eval/run/stream",
        json={"label": "stream-smoke", "limit": 2},
    )
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("text/event-stream")
    assert "event: eval_start" in res.text
    assert "event: question_start" in res.text
    assert "event: question_done" in res.text
    assert "event: eval_done" in res.text
