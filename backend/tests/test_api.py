import httpx
import pytest
from fastapi.testclient import TestClient
from openai import APIConnectionError

from app import main


@pytest.fixture
def client():
    with TestClient(main.app) as test_client:
        yield test_client


def test_health_allows_local_frontend(client):
    origin = "http://localhost:5173"
    response = client.get("/api/health", headers={"Origin": origin})

    assert response.status_code == 200
    assert response.json() == {"status": "healthy"}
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
    assert response.json() == {"answer": "An interface for asynchronous Python web applications."}


def test_inference_outage_preserves_backend_health(client, monkeypatch):
    async def unavailable(_agent, _message):
        raise APIConnectionError(request=httpx.Request("POST", "http://localhost:11434/v1"))

    monkeypatch.setattr(main, "ask_agent", unavailable)
    response = client.post("/api/chat", json={"message": "What is ASGI?"})

    assert response.status_code == 503
    assert "Ollama" in response.json()["detail"]
    assert client.get("/api/health").status_code == 200
