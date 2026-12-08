from types import SimpleNamespace

import pytest
from openai import AsyncOpenAI

from app.services import evaluator
from app.services.evaluator import JudgeVerdict, compute_bert_score, judge_answer


def test_compute_bert_score_returns_none_when_optional_pkg_missing(monkeypatch):
    import builtins

    real_import = builtins.__import__

    def fake_import(name, *args, **kwargs):
        if name == "bert_score":
            raise ImportError("No module named 'bert_score'")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", fake_import)
    res = compute_bert_score("Click uses flit_core.", "flit_core")
    assert res is not None
    assert res.method == "token_f1"
    assert res.f1 > 0.0


@pytest.mark.anyio
async def test_judge_answer_parses_structured_verdict(monkeypatch):
    expected = JudgeVerdict(
        factual_correctness=5,
        citation_support=5,
        hallucination_detected=False,
        rationale="Grounded in pyproject.toml.",
    )

    async def fake_run(*_args, **_kwargs):
        return SimpleNamespace(final_output=expected)

    monkeypatch.setattr(evaluator.Runner, "run", fake_run)
    client = AsyncOpenAI(api_key="test", base_url="http://localhost:11434/v1")
    verdict = await judge_answer(
        client,
        "qwen3:4b-instruct",
        question="What build backend?",
        candidate_answer="flit_core",
        citations=["https://github.com/pallets/click/blob/abc/pyproject.toml"],
    )
    assert verdict == expected
