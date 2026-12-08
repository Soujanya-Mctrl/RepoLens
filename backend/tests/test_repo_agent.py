import base64
from types import SimpleNamespace

import httpx
import pytest
from agents import ToolCallItem, ToolCallOutputItem
from agents.exceptions import MaxTurnsExceeded

from app.agents import repo_agent
from app.agents.repo_agent import (
    RepoContext,
    ToolCallTrace,
    _list_repo_files_impl,
    _read_repo_file_impl,
    _search_repo_file_impl,
    ask_repo_agent,
    create_repo_agent,
    create_repo_agents_by_architecture,
)


def _mock_client(handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        base_url="https://api.github.com",
        transport=httpx.MockTransport(handler),
    )


@pytest.mark.anyio
async def test_list_repo_files_filters_by_prefix():
    sha = "abc123"

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == f"/repos/octo/demo/git/trees/{sha}":
            return httpx.Response(
                200,
                json={
                    "truncated": False,
                    "tree": [
                        {"path": "README.md", "type": "blob", "size": 10},
                        {"path": "src/app.py", "type": "blob", "size": 20},
                        {"path": "src/util.py", "type": "blob", "size": 30},
                    ],
                },
            )
        return httpx.Response(404)

    async with _mock_client(handler) as client:
        rc = RepoContext(
            github_client=client,
            owner="octo",
            repo="demo",
            commit_sha=sha,
        )
        output = await _list_repo_files_impl(rc, path_prefix="src/", limit=10)
        assert "Showing 2 of 2 matching entries" in output
        assert "src/app.py" in output
        assert "README.md" not in output


@pytest.mark.anyio
async def test_read_repo_file_respects_max_file_lines_and_records_citation():
    sha = "deadbeef"
    content = "\n".join(f"line {i}" for i in range(1, 11))
    encoded = base64.b64encode(content.encode("utf-8")).decode("ascii")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/repos/octo/demo/contents/src/app.py":
            return httpx.Response(
                200,
                json={
                    "type": "file",
                    "size": len(content),
                    "encoding": "base64",
                    "content": encoded,
                },
            )
        return httpx.Response(404)

    async with _mock_client(handler) as client:
        rc = RepoContext(
            github_client=client,
            owner="octo",
            repo="demo",
            commit_sha=sha,
            max_file_lines=3,
        )
        output = await _read_repo_file_impl(rc, path="src/app.py", start_line=2)
        assert "2: line 2" in output
        assert "4: line 4" in output
        assert "5: line 5" not in output
        assert "[Showing lines 2-4 of 10]" in output
        assert rc.citations == [f"https://github.com/octo/demo/blob/{sha}/src/app.py"]


@pytest.mark.anyio
async def test_read_repo_file_returns_recoverable_error_on_missing_file():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={"message": "Not Found"})

    async with _mock_client(handler) as client:
        rc = RepoContext(
            github_client=client,
            owner="octo",
            repo="demo",
            commit_sha="abc",
        )
        output = await _read_repo_file_impl(rc, path="missing.py")
        assert output.startswith("[Tool error]")


@pytest.mark.anyio
async def test_ask_repo_agent_extracts_tool_calls_and_handles_max_turns(monkeypatch):
    async with httpx.AsyncClient() as gh_client:
        openai_client = repo_agent.AsyncOpenAI(api_key="test", base_url="http://localhost:11434/v1")
        agent = create_repo_agent(openai_client, "qwen3:4b-instruct")
        ctx = RepoContext(
            github_client=gh_client,
            owner="octo",
            repo="demo",
            commit_sha="abc123",
            citations=["https://github.com/octo/demo/blob/abc123/README.md"],
        )

        call_item = ToolCallItem(
            agent=agent,
            raw_item=SimpleNamespace(
                name="read_repo_file",
                arguments='{"path":"README.md"}',
                call_id="call_1",
            ),
        )
        output_item = ToolCallOutputItem(
            agent=agent,
            raw_item={"call_id": "call_1", "output": "1: # Demo"},
            output="1: # Demo",
        )

        async def fake_run(*_args, **_kwargs):
            return SimpleNamespace(
                new_items=[call_item, output_item],
                final_output="Demo repo.",
            )

        monkeypatch.setattr(repo_agent.Runner, "run", fake_run)
        res = await ask_repo_agent(agent, "What is this?", ctx, max_turns=4, temperature=0.1)
        assert res.answer == "Demo repo."
        assert res.commit_sha == "abc123"
        assert res.citations == ["https://github.com/octo/demo/blob/abc123/README.md"]
        assert res.tool_calls == [
            ToolCallTrace(
                name="read_repo_file",
                arguments='{"path":"README.md"}',
                output_preview="1: # Demo",
                output="1: # Demo",
            )
        ]

        async def fake_max_turns(*_args, **_kwargs):
            raise MaxTurnsExceeded("limit")

        monkeypatch.setattr(repo_agent.Runner, "run", fake_max_turns)
        limited = await ask_repo_agent(agent, "What is this?", ctx, max_turns=1)
        assert "max_turns=1" in limited.answer
        assert limited.citations == ["https://github.com/octo/demo/blob/abc123/README.md"]


@pytest.mark.anyio
async def test_search_repo_file_finds_matches_with_context():
    sha = "cafebabe"
    content = "import functools\n\n# decorator\ndef command(name=None):\n    return name\n"
    encoded = base64.b64encode(content.encode("utf-8")).decode("ascii")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/repos/octo/demo/contents/src/decorators.py":
            return httpx.Response(
                200,
                json={
                    "type": "file",
                    "size": len(content),
                    "encoding": "base64",
                    "content": encoded,
                },
            )
        return httpx.Response(404)

    async with _mock_client(handler) as client:
        rc = RepoContext(
            github_client=client,
            owner="octo",
            repo="demo",
            commit_sha=sha,
        )
        out = await _search_repo_file_impl(
            rc, path="src/decorators.py", query="def command", context_lines=1
        )
        assert "Match near line 4" in out
        assert "4: def command(name=None):" in out
        assert rc.citations == [f"https://github.com/octo/demo/blob/{sha}/src/decorators.py"]


@pytest.mark.anyio
async def test_search_repo_file_falls_back_from_qualified_decorator_name():
    sha = "cafebabe"
    content = "def command(name=None):\n    return name\n"
    encoded = base64.b64encode(content.encode("utf-8")).decode("ascii")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/repos/octo/demo/contents/src/decorators.py":
            return httpx.Response(
                200,
                json={
                    "type": "file",
                    "size": len(content),
                    "encoding": "base64",
                    "content": encoded,
                },
            )
        return httpx.Response(404)

    async with _mock_client(handler) as client:
        rc = RepoContext(
            github_client=client,
            owner="octo",
            repo="demo",
            commit_sha=sha,
        )
        out = await _search_repo_file_impl(
            rc, path="src/decorators.py", query="@click.command", context_lines=1
        )
        assert "showing matches for 'command'" in out
        assert "1: def command(name=None):" in out


@pytest.mark.anyio
async def test_create_repo_agents_by_architecture_builds_all_styles(monkeypatch):
    openai_client = repo_agent.AsyncOpenAI(api_key="test", base_url="http://localhost:11434/v1")
    agents_map = create_repo_agents_by_architecture(openai_client, "qwen3:4b-instruct")

    assert set(agents_map.keys()) == {
        "single_agent",
        "planner",
        "executor",
        "agents_as_tools",
        "handoffs",
    }
    assert [t.name for t in agents_map["agents_as_tools"].tools] == [
        "navigate_repo",
        "read_code",
    ]
    assert len(agents_map["handoffs"].handoffs) == 2

    async def fake_run(agent, message, **_kwargs):
        if agent.name == "RepoLens-Planner":
            return SimpleNamespace(new_items=[], final_output="1. Read README.md")
        assert "Investigation plan:" in message
        return SimpleNamespace(new_items=[], final_output="Grounded answer.")

    monkeypatch.setattr(repo_agent.Runner, "run", fake_run)
    async with httpx.AsyncClient() as gh_client:
        ctx = RepoContext(github_client=gh_client, owner="octo", repo="demo", commit_sha="abc")
        res = await ask_repo_agent(
            agents_map["executor"],
            "Explain demo",
            ctx,
            planner_agent=agents_map["planner"],
        )
        assert res.answer == "Grounded answer."
        assert res.plan == "1. Read README.md"


@pytest.mark.anyio
async def test_hitl_pauses_after_plan_and_resumes_with_approved_plan(monkeypatch):
    openai_client = repo_agent.AsyncOpenAI(api_key="test", base_url="http://localhost:11434/v1")
    agents_map = create_repo_agents_by_architecture(openai_client, "qwen3:4b-instruct")

    async def fake_run(agent, message, **_kwargs):
        if agent.name == "RepoLens-Planner":
            return SimpleNamespace(new_items=[], final_output="1. Check pyproject.toml")
        assert "Human-approved investigation plan:" in message
        assert "1. Check README.md instead" in message
        return SimpleNamespace(new_items=[], final_output="Executed approved plan.")

    monkeypatch.setattr(repo_agent.Runner, "run", fake_run)
    async with httpx.AsyncClient() as gh_client:
        ctx = RepoContext(github_client=gh_client, owner="octo", repo="demo", commit_sha="abc")

        paused = await ask_repo_agent(
            agents_map["executor"],
            "Explain demo",
            ctx,
            planner_agent=agents_map["planner"],
            pause_after_plan=True,
        )
        assert paused.awaiting_approval is True
        assert paused.plan == "1. Check pyproject.toml"

        resumed = await ask_repo_agent(
            agents_map["executor"],
            "Explain demo",
            ctx,
            planner_agent=agents_map["planner"],
            approved_plan="1. Check README.md instead",
        )
        assert resumed.awaiting_approval is False
        assert resumed.answer == "Executed approved plan."


@pytest.mark.anyio
async def test_ask_repo_agent_extracts_usage_metrics(monkeypatch):
    openai_client = repo_agent.AsyncOpenAI(api_key="test", base_url="http://localhost:11434/v1")
    agent = create_repo_agent(openai_client, "qwen3:4b-instruct")

    async def fake_run(*_args, **_kwargs):
        return SimpleNamespace(
            new_items=[],
            final_output="Done.",
            context_wrapper=SimpleNamespace(
                usage=SimpleNamespace(
                    requests=2,
                    input_tokens=150,
                    output_tokens=40,
                    total_tokens=190,
                )
            ),
        )

    monkeypatch.setattr(repo_agent.Runner, "run", fake_run)
    async with httpx.AsyncClient() as gh_client:
        ctx = RepoContext(github_client=gh_client, owner="octo", repo="demo", commit_sha="abc")
        res = await ask_repo_agent(agent, "Hi", ctx)
        assert res.usage is not None
        assert res.usage.requests == 2
        assert res.usage.input_tokens == 150
        assert res.usage.output_tokens == 40
        assert res.usage.total_tokens == 190
