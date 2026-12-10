import base64

import httpx
import pytest

from app.agents.repo_agent import RepoContext, _read_repo_file_impl
from app.services.benchmark import (
    QuestionEvalResult,
    delete_benchmark_run,
    get_benchmark_run,
    init_benchmark_table,
    list_benchmark_runs,
    load_eval_dataset,
    save_benchmark_run,
    score_question_deterministic,
)


def test_load_20_question_dataset():
    dataset = load_eval_dataset()
    assert dataset.repo == "pallets/click"
    assert len(dataset.questions) == 20
    categories = {q.category for q in dataset.questions}
    assert categories == {"direct_file", "multi_file", "unanswerable"}


def test_deterministic_scoring_for_direct_and_unanswerable():
    dataset = load_eval_dataset()
    q1 = dataset.questions[0]
    f1, c1 = score_question_deterministic(
        q1,
        "The package is click and uses flit_core.",
        ["https://github.com/pallets/click/blob/abc/pyproject.toml"],
    )
    assert f1 == 1.0
    assert c1 == 1.0

    q_unans = next(q for q in dataset.questions if q.category == "unanswerable")
    fu, cu = score_question_deterministic(
        q_unans,
        "This repository does not contain a Dockerfile.",
        [],
    )
    assert fu >= 0.5
    assert cu == 1.0


@pytest.mark.anyio
async def test_repo_context_cache_avoids_duplicate_fetches():
    calls = 0
    encoded = base64.b64encode(b"name = 'click'\n").decode("ascii")

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(
            200,
            json={"type": "file", "size": 15, "encoding": "base64", "content": encoded},
        )

    shared_cache: dict[tuple[str, ...], object] = {}
    async with httpx.AsyncClient(
        base_url="https://api.github.com",
        transport=httpx.MockTransport(handler),
    ) as client:
        rc1 = RepoContext(
            github_client=client,
            owner="pallets",
            repo="click",
            commit_sha="abc",
            cache=shared_cache,
        )
        await _read_repo_file_impl(rc1, "pyproject.toml")
        assert calls == 1
        assert rc1.cache_hits == 0

        rc2 = RepoContext(
            github_client=client,
            owner="pallets",
            repo="click",
            commit_sha="abc",
            cache=shared_cache,
        )
        await _read_repo_file_impl(rc2, "pyproject.toml")
        assert calls == 1
        assert rc2.cache_hits == 1


def test_benchmark_run_sqlite_persistence(tmp_path):
    db_path = tmp_path / "bench.db"
    init_benchmark_table(db_path)
    dataset = load_eval_dataset()

    saved = save_benchmark_run(
        db_path,
        label="baseline",
        dataset=dataset,
        provider="ollama",
        model="qwen3:4b-instruct",
        architecture="single_agent",
        cache_enabled=False,
        max_file_lines=150,
        results=[
            QuestionEvalResult(
                id="q01",
                category="direct_file",
                question=dataset.questions[0].question,
                expected_facts=dataset.questions[0].expected_facts,
                expected_paths=dataset.questions[0].expected_paths,
                answer="click with flit_core",
                citations=["https://github.com/pallets/click/blob/abc/pyproject.toml"],
                tool_call_count=1,
                cache_hits=0,
                latency_ms=300,
                factual_score=1.0,
                citation_score=1.0,
            )
        ],
    )
    assert saved.summary.avg_factual_score == 1.0
    runs = list_benchmark_runs(db_path)
    assert len(runs) == 1
    assert runs[0].label == "baseline"

    loaded = get_benchmark_run(db_path, saved.summary.id)
    assert loaded is not None
    assert len(loaded.results) == 1

    assert delete_benchmark_run(db_path, saved.summary.id) is True
    assert get_benchmark_run(db_path, saved.summary.id) is None
