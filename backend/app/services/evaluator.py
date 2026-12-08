import json
import re
from typing import Annotated

from agents import (
    Agent,
    ModelSettings,
    OpenAIChatCompletionsModel,
    RunConfig,
    Runner,
    set_tracing_disabled,
)
from agents.exceptions import AgentsException
from openai import APIStatusError, AsyncOpenAI
from pydantic import BaseModel, Field


class JudgeVerdict(BaseModel):
    factual_correctness: Annotated[int, Field(ge=1, le=5)]
    citation_support: Annotated[int, Field(ge=1, le=5)]
    hallucination_detected: bool
    rationale: str


class BertScoreResult(BaseModel):
    precision: float
    recall: float
    f1: float
    method: str = "bert_score"


class EvaluatedCandidate(BaseModel):
    id: str
    verdict: JudgeVerdict | None = None
    bert_score: BertScoreResult | None = None
    judge_error: str | None = None


_JUDGE_INSTRUCTIONS = (
    "You are an impartial software engineering evaluator (LLM-as-a-Judge). "
    "Score the candidate answer strictly against the retrieved repository evidence and optional reference answer.\n"
    "Return ONLY valid JSON with these exact keys:\n"
    '{"factual_correctness": 1..5, "citation_support": 1..5, "hallucination_detected": true|false, "rationale": "1-2 concise sentences"}\n'
    "Scoring guide: 5 = fully accurate and grounded in cited evidence; 1 = fabricated or contradicts evidence."
)


def _parse_verdict_fallback(raw: object) -> JudgeVerdict:
    if isinstance(raw, JudgeVerdict):
        return raw
    text = str(raw).strip()
    match = re.search(r"\{.*\}", text, flags=re.DOTALL)
    payload = json.loads(match.group(0) if match else text)
    return JudgeVerdict(
        factual_correctness=max(1, min(5, int(payload.get("factual_correctness", 3)))),
        citation_support=max(1, min(5, int(payload.get("citation_support", 3)))),
        hallucination_detected=bool(payload.get("hallucination_detected", False)),
        rationale=str(payload.get("rationale", "Parsed judge verdict.")).strip(),
    )


async def judge_answer(
    client: AsyncOpenAI,
    model: str,
    *,
    question: str,
    candidate_answer: str,
    citations: list[str],
    evidence_text: str = "",
    reference_answer: str | None = None,
) -> JudgeVerdict:
    """Evaluate a candidate answer using an OpenAI Agents SDK LLM judge."""
    set_tracing_disabled(True)
    llm = OpenAIChatCompletionsModel(model=model, openai_client=client)
    prompt_parts = [
        f"Question: {question}",
        f"Candidate answer:\n{candidate_answer or '(empty)'}",
        f"Citations ({len(citations)}): {', '.join(citations) if citations else 'none'}",
    ]
    if evidence_text.strip():
        prompt_parts.append(f"Retrieved tool evidence:\n{evidence_text[:3000]}")
    if reference_answer and reference_answer.strip():
        prompt_parts.append(f"Reference answer:\n{reference_answer.strip()}")

    prompt = "\n\n".join(prompt_parts)
    run_config = RunConfig(model_settings=ModelSettings(temperature=0.0))

    # Try structured output_type first; fall back to plain JSON parsing if local model rejects json_schema
    try:
        structured_judge = Agent(
            name="RepoLens-Judge",
            instructions=_JUDGE_INSTRUCTIONS,
            model=llm,
            output_type=JudgeVerdict,
        )
        res = await Runner.run(structured_judge, prompt, max_turns=1, run_config=run_config)
        return _parse_verdict_fallback(res.final_output)
    except (AgentsException, APIStatusError, ValueError, TypeError, KeyError):
        plain_judge = Agent(
            name="RepoLens-Judge-JSON",
            instructions=_JUDGE_INSTRUCTIONS,
            model=llm,
        )
        res = await Runner.run(plain_judge, prompt, max_turns=1, run_config=run_config)
        return _parse_verdict_fallback(res.final_output)


def _compute_token_f1(candidate_answer: str, reference_text: str) -> BertScoreResult:
    cand_tokens = re.findall(r"[a-z0-9_]+", candidate_answer.lower())
    ref_tokens = re.findall(r"[a-z0-9_]+", reference_text.lower())
    if not cand_tokens or not ref_tokens:
        return BertScoreResult(precision=0.0, recall=0.0, f1=0.0, method="token_f1")

    cand_set = set(cand_tokens)
    ref_set = set(ref_tokens)
    overlap = len(cand_set & ref_set)
    precision = overlap / len(cand_set)
    recall = overlap / len(ref_set)
    f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) > 0 else 0.0
    return BertScoreResult(
        precision=round(precision, 4),
        recall=round(recall, 4),
        f1=round(f1, 4),
        method="token_f1",
    )


def compute_bert_score(
    candidate_answer: str,
    reference_text: str,
) -> BertScoreResult | None:
    """Compute BERTScore (P/R/F1) if bert-score is installed; otherwise compute Token F1."""
    if not candidate_answer.strip() or not reference_text.strip():
        return None
    try:
        from bert_score import score as bert_score_fn  # type: ignore[import-not-found]
    except ImportError:
        return _compute_token_f1(candidate_answer, reference_text)

    p_tensor, r_tensor, f1_tensor = bert_score_fn(
        [candidate_answer],
        [reference_text],
        lang="en",
        verbose=False,
    )
    return BertScoreResult(
        precision=round(float(p_tensor[0].item()), 4),
        recall=round(float(r_tensor[0].item()), 4),
        f1=round(float(f1_tensor[0].item()), 4),
        method="bert_score",
    )
