from app.services.sessions import (
    append_turn,
    create_session,
    delete_session,
    get_session_with_turns,
    init_db,
    list_sessions,
)


def test_sqlite_session_lifecycle(tmp_path):
    db_path = tmp_path / "test.db"
    init_db(db_path)

    session = create_session(
        db_path,
        repo="pallets/click",
        commit_sha="abc123",
        architecture="single_agent",
        provider="ollama",
        title="Click exploration",
    )
    assert session.repo == "pallets/click"
    assert session.turn_count == 0

    append_turn(db_path, session.id, role="user", content="What is Click?")
    append_turn(
        db_path,
        session.id,
        role="assistant",
        content="A Python CLI toolkit.",
        tool_calls=[{"name": "read_repo_file", "arguments": '{"path":"README.md"}', "output_preview": "1: # Click"}],
        citations=["https://github.com/pallets/click/blob/abc123/README.md"],
        latency_ms=420,
    )

    sessions = list_sessions(db_path)
    assert len(sessions) == 1
    assert sessions[0].turn_count == 2

    detail = get_session_with_turns(db_path, session.id)
    assert detail is not None
    assert len(detail.turns) == 2
    assert detail.turns[1].citations == ["https://github.com/pallets/click/blob/abc123/README.md"]
    assert detail.turns[1].latency_ms == 420

    assert delete_session(db_path, session.id) is True
    assert get_session_with_turns(db_path, session.id) is None
