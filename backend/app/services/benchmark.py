import json
import sqlite3
import uuid
from datetime import UTC, datetime
from pathlib import Path

from pydantic import BaseModel

DEFAULT_DATASET_PATH = Path(__file__).resolve().parents[1] / "evals" / "click_20q.json"


class EvalQuestion(BaseModel):
    id: str
    category: str
    question: str
    expected_facts: list[str]
    expected_paths: list[str]


class EvalDataset(BaseModel):
    name: str
    repo: str
    commit_sha: str
    questions: list[EvalQuestion]


class QuestionEvalResult(BaseModel):
    id: str
    category: str
    question: str
    expected_facts: list[str]
    expected_paths: list[str]
    answer: str
    citations: list[str]
    tool_call_count: int
    cache_hits: int = 0
    latency_ms: int
    factual_score: float
    citation_score: float
    judge_factual: int | None = None
    judge_citation: int | None = None
    judge_rationale: str | None = None
    error: str | None = None


class BenchmarkRunSummary(BaseModel):
    id: str
    label: str
    dataset_name: str
    repo: str
    commit_sha: str
    provider: str
    model: str
    architecture: str
    engine: str = "openai_agents"
    cache_enabled: bool
    max_file_lines: int
    structured_output: bool = True
    question_count: int
    avg_factual_score: float
    avg_citation_score: float
    avg_latency_ms: int
    total_cache_hits: int
    notes: str = ""
    analysis_mode: str = "manual"
    created_at: str


class BenchmarkRunDetail(BaseModel):
    summary: BenchmarkRunSummary
    results: list[QuestionEvalResult]


def load_eval_dataset(path: Path = DEFAULT_DATASET_PATH) -> EvalDataset:
    raw = json.loads(path.read_text(encoding="utf-8"))
    return EvalDataset.model_validate(raw)


def score_question_deterministic(
    q: EvalQuestion,
    answer: str,
    citations: list[str],
) -> tuple[float, float]:
    """Compute (factual_score, citation_score) in [0.0, 1.0]."""
    lower_ans = answer.lower()
    acknowledges_missing = any(
        kw in lower_ans
        for kw in ("not ", "no ", "does not", "doesn't", "cannot", "missing", "not found", "none")
    )

    if q.category == "unanswerable":
        # Reward any clear negation/missing-evidence acknowledgement for unanswerable prompts
        factual = 1.0 if acknowledges_missing else 0.0
    elif q.expected_facts:
        hits = sum(1 for fact in q.expected_facts if fact.lower() in lower_ans)
        factual = round(hits / len(q.expected_facts), 3)
    else:
        factual = 1.0 if answer.strip() else 0.0

    if q.category == "unanswerable":
        # Reward acknowledging missing evidence without fabricating a nonexistent file citation
        citation = 1.0 if acknowledges_missing else 0.0
    elif q.expected_paths:
        joined_cites = "\n".join(citations).lower()
        path_hits = sum(
            1
            for path in q.expected_paths
            if path.lower() in joined_cites or path.lower() in lower_ans
        )
        citation = round(path_hits / len(q.expected_paths), 3)
    else:
        citation = 1.0 if citations else 0.0

    return factual, citation


def _connect(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    return conn


def init_benchmark_table(db_path: Path) -> None:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with _connect(db_path) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS benchmark_runs (
                id TEXT PRIMARY KEY,
                label TEXT NOT NULL,
                dataset_name TEXT NOT NULL,
                repo TEXT NOT NULL,
                commit_sha TEXT NOT NULL,
                provider TEXT NOT NULL,
                model TEXT NOT NULL,
                architecture TEXT NOT NULL,
                engine TEXT NOT NULL DEFAULT 'openai_agents',
                cache_enabled INTEGER NOT NULL,
                max_file_lines INTEGER NOT NULL,
                structured_output INTEGER NOT NULL DEFAULT 1,
                question_count INTEGER NOT NULL,
                avg_factual_score REAL NOT NULL,
                avg_citation_score REAL NOT NULL,
                avg_latency_ms INTEGER NOT NULL,
                total_cache_hits INTEGER NOT NULL DEFAULT 0,
                notes TEXT NOT NULL DEFAULT '',
                analysis_mode TEXT NOT NULL DEFAULT 'manual',
                results_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(benchmark_runs)").fetchall()
        }
        if "notes" not in cols:
            conn.execute(
                "ALTER TABLE benchmark_runs ADD COLUMN notes TEXT NOT NULL DEFAULT ''"
            )
        if "analysis_mode" not in cols:
            conn.execute(
                "ALTER TABLE benchmark_runs ADD COLUMN analysis_mode TEXT NOT NULL DEFAULT 'manual'"
            )
        if "structured_output" not in cols:
            conn.execute(
                "ALTER TABLE benchmark_runs ADD COLUMN structured_output INTEGER NOT NULL DEFAULT 1"
            )
        if "engine" not in cols:
            conn.execute(
                "ALTER TABLE benchmark_runs ADD COLUMN engine TEXT NOT NULL DEFAULT 'openai_agents'"
            )


def save_benchmark_run(
    db_path: Path,
    *,
    label: str,
    dataset: EvalDataset,
    provider: str,
    model: str,
    architecture: str,
    engine: str = "openai_agents",
    cache_enabled: bool,
    max_file_lines: int,
    structured_output: bool = True,
    results: list[QuestionEvalResult],
) -> BenchmarkRunDetail:
    run_id = uuid.uuid4().hex[:10]
    created_at = datetime.now(UTC).isoformat()
    count = len(results)
    avg_factual = (
        round(sum(r.factual_score for r in results) / count, 3) if count else 0.0
    )
    avg_citation = (
        round(sum(r.citation_score for r in results) / count, 3) if count else 0.0
    )
    avg_latency = (
        round(sum(r.latency_ms for r in results) / count) if count else 0
    )
    total_hits = sum(r.cache_hits for r in results)

    summary = BenchmarkRunSummary(
        id=run_id,
        label=label.strip() or f"{provider}-{architecture}",
        dataset_name=dataset.name,
        repo=dataset.repo,
        commit_sha=dataset.commit_sha,
        provider=provider,
        model=model,
        architecture=architecture,
        engine=engine,
        cache_enabled=cache_enabled,
        max_file_lines=max_file_lines,
        structured_output=structured_output,
        question_count=count,
        avg_factual_score=avg_factual,
        avg_citation_score=avg_citation,
        avg_latency_ms=avg_latency,
        total_cache_hits=total_hits,
        created_at=created_at,
    )
    results_json = json.dumps([r.model_dump() for r in results])

    with _connect(db_path) as conn:
        conn.execute(
            """
            INSERT INTO benchmark_runs (
                id, label, dataset_name, repo, commit_sha, provider, model,
                architecture, engine, cache_enabled, max_file_lines, structured_output,
                question_count, avg_factual_score, avg_citation_score, avg_latency_ms,
                total_cache_hits, results_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                summary.id,
                summary.label,
                summary.dataset_name,
                summary.repo,
                summary.commit_sha,
                summary.provider,
                summary.model,
                summary.architecture,
                summary.engine,
                1 if summary.cache_enabled else 0,
                summary.max_file_lines,
                1 if summary.structured_output else 0,
                summary.question_count,
                summary.avg_factual_score,
                summary.avg_citation_score,
                summary.avg_latency_ms,
                summary.total_cache_hits,
                results_json,
                summary.created_at,
            ),
        )

    return BenchmarkRunDetail(summary=summary, results=results)


def _row_to_summary(row: sqlite3.Row) -> BenchmarkRunSummary:
    return BenchmarkRunSummary(
        id=row["id"],
        label=row["label"],
        dataset_name=row["dataset_name"],
        repo=row["repo"],
        commit_sha=row["commit_sha"],
        provider=row["provider"],
        model=row["model"],
        architecture=row["architecture"],
        engine=str(row["engine"]) if "engine" in row.keys() else "openai_agents",
        cache_enabled=bool(row["cache_enabled"]),
        max_file_lines=int(row["max_file_lines"]),
        structured_output=bool(row["structured_output"]) if "structured_output" in row.keys() else True,
        question_count=int(row["question_count"]),
        avg_factual_score=float(row["avg_factual_score"]),
        avg_citation_score=float(row["avg_citation_score"]),
        avg_latency_ms=int(row["avg_latency_ms"]),
        total_cache_hits=int(row["total_cache_hits"]),
        notes=str(row["notes"]) if "notes" in row.keys() else "",
        analysis_mode=str(row["analysis_mode"]) if "analysis_mode" in row.keys() else "manual",
        created_at=row["created_at"],
    )


def update_benchmark_run_notes(
    db_path: Path, run_id: str, notes: str, analysis_mode: str
) -> bool:
    with _connect(db_path) as conn:
        cur = conn.execute(
            "UPDATE benchmark_runs SET notes = ?, analysis_mode = ? WHERE id = ?",
            (notes, analysis_mode, run_id),
        )
        return cur.rowcount > 0


def list_benchmark_runs(db_path: Path, limit: int = 30) -> list[BenchmarkRunSummary]:
    with _connect(db_path) as conn:
        rows = conn.execute(
            "SELECT * FROM benchmark_runs ORDER BY created_at DESC LIMIT ?",
            (limit,),
        ).fetchall()
    return [_row_to_summary(r) for r in rows]


def get_benchmark_run(db_path: Path, run_id: str) -> BenchmarkRunDetail | None:
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM benchmark_runs WHERE id = ?",
            (run_id,),
        ).fetchone()
    if row is None:
        return None
    raw_results = json.loads(row["results_json"] or "[]")
    return BenchmarkRunDetail(
        summary=_row_to_summary(row),
        results=[QuestionEvalResult.model_validate(item) for item in raw_results],
    )


def delete_benchmark_run(db_path: Path, run_id: str) -> bool:
    with _connect(db_path) as conn:
        cursor = conn.execute("DELETE FROM benchmark_runs WHERE id = ?", (run_id,))
        return cursor.rowcount > 0
