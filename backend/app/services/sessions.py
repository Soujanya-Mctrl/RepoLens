import json
import sqlite3
import uuid
from datetime import UTC, datetime
from pathlib import Path

from pydantic import BaseModel


class SessionSummary(BaseModel):
    id: str
    repo: str
    commit_sha: str | None = None
    architecture: str = "single_agent"
    provider: str = "ollama"
    title: str
    created_at: str
    updated_at: str
    turn_count: int = 0


class SessionTurn(BaseModel):
    id: int
    session_id: str
    role: str
    content: str
    plan: str | None = None
    tool_calls: list[dict[str, object]] = []
    citations: list[str] = []
    latency_ms: int | None = None
    created_at: str


class SessionDetail(BaseModel):
    session: SessionSummary
    turns: list[SessionTurn]


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _connect(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db(db_path: Path) -> None:
    """Create SQLite tables for sessions and turns if they do not exist."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with _connect(db_path) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                repo TEXT NOT NULL,
                commit_sha TEXT,
                architecture TEXT NOT NULL DEFAULT 'single_agent',
                provider TEXT NOT NULL DEFAULT 'ollama',
                title TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS turns (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                plan TEXT,
                tool_calls_json TEXT NOT NULL DEFAULT '[]',
                citations_json TEXT NOT NULL DEFAULT '[]',
                latency_ms INTEGER,
                created_at TEXT NOT NULL
            )
            """
        )


def create_session(
    db_path: Path,
    *,
    repo: str,
    commit_sha: str | None = None,
    architecture: str = "single_agent",
    provider: str = "ollama",
    title: str | None = None,
) -> SessionSummary:
    session_id = uuid.uuid4().hex[:12]
    now = _utc_now()
    clean_title = (title or "").strip() or repo
    with _connect(db_path) as conn:
        conn.execute(
            """
            INSERT INTO sessions (id, repo, commit_sha, architecture, provider, title, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                session_id,
                repo,
                commit_sha,
                architecture,
                provider,
                clean_title,
                now,
                now,
            ),
        )
    return SessionSummary(
        id=session_id,
        repo=repo,
        commit_sha=commit_sha,
        architecture=architecture,
        provider=provider,
        title=clean_title,
        created_at=now,
        updated_at=now,
        turn_count=0,
    )


def list_sessions(db_path: Path, limit: int = 30) -> list[SessionSummary]:
    with _connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT s.*, COUNT(t.id) AS turn_count
            FROM sessions s
            LEFT JOIN turns t ON t.session_id = s.id
            GROUP BY s.id
            ORDER BY s.updated_at DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
    return [
        SessionSummary(
            id=row["id"],
            repo=row["repo"],
            commit_sha=row["commit_sha"],
            architecture=row["architecture"],
            provider=row["provider"],
            title=row["title"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            turn_count=int(row["turn_count"]),
        )
        for row in rows
    ]


def get_session_with_turns(db_path: Path, session_id: str) -> SessionDetail | None:
    with _connect(db_path) as conn:
        s_row = conn.execute(
            """
            SELECT s.*, COUNT(t.id) AS turn_count
            FROM sessions s
            LEFT JOIN turns t ON t.session_id = s.id
            WHERE s.id = ?
            GROUP BY s.id
            """,
            (session_id,),
        ).fetchone()
        if s_row is None:
            return None

        t_rows = conn.execute(
            """
            SELECT * FROM turns
            WHERE session_id = ?
            ORDER BY id ASC
            """,
            (session_id,),
        ).fetchall()

    session = SessionSummary(
        id=s_row["id"],
        repo=s_row["repo"],
        commit_sha=s_row["commit_sha"],
        architecture=s_row["architecture"],
        provider=s_row["provider"],
        title=s_row["title"],
        created_at=s_row["created_at"],
        updated_at=s_row["updated_at"],
        turn_count=int(s_row["turn_count"]),
    )
    turns = [
        SessionTurn(
            id=int(row["id"]),
            session_id=row["session_id"],
            role=row["role"],
            content=row["content"],
            plan=row["plan"],
            tool_calls=json.loads(row["tool_calls_json"] or "[]"),
            citations=json.loads(row["citations_json"] or "[]"),
            latency_ms=row["latency_ms"],
            created_at=row["created_at"],
        )
        for row in t_rows
    ]
    return SessionDetail(session=session, turns=turns)


def append_turn(
    db_path: Path,
    session_id: str,
    *,
    role: str,
    content: str,
    plan: str | None = None,
    tool_calls: list[dict[str, object]] | None = None,
    citations: list[str] | None = None,
    latency_ms: int | None = None,
    commit_sha: str | None = None,
) -> SessionTurn:
    now = _utc_now()
    tc_json = json.dumps(tool_calls or [])
    cit_json = json.dumps(citations or [])
    with _connect(db_path) as conn:
        cursor = conn.execute(
            """
            INSERT INTO turns (session_id, role, content, plan, tool_calls_json, citations_json, latency_ms, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (session_id, role, content, plan, tc_json, cit_json, latency_ms, now),
        )
        if commit_sha:
            conn.execute(
                "UPDATE sessions SET updated_at = ?, commit_sha = COALESCE(commit_sha, ?) WHERE id = ?",
                (now, commit_sha, session_id),
            )
        else:
            conn.execute(
                "UPDATE sessions SET updated_at = ? WHERE id = ?",
                (now, session_id),
            )
        turn_id = int(cursor.lastrowid or 0)

    return SessionTurn(
        id=turn_id,
        session_id=session_id,
        role=role,
        content=content,
        plan=plan,
        tool_calls=tool_calls or [],
        citations=citations or [],
        latency_ms=latency_ms,
        created_at=now,
    )


def delete_session(db_path: Path, session_id: str) -> bool:
    with _connect(db_path) as conn:
        cursor = conn.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
        return cursor.rowcount > 0
