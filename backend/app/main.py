from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from openai import APIConnectionError, APIStatusError, AsyncOpenAI
from pydantic import BaseModel, StringConstraints

from app.agents.repo_agent import ask_agent, create_agent
from app.config import Settings


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = Settings()
    async with AsyncOpenAI(
        base_url=settings.llm_base_url,
        api_key=settings.llm_api_key,
        timeout=120.0,
        max_retries=0,
    ) as client:
        app.state.repo_agent = create_agent(client, settings.llm_model)
        yield


app = FastAPI(title="RepoLens API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


class ChatRequest(BaseModel):
    message: Annotated[str, StringConstraints(min_length=1, max_length=4000)]


class ChatResponse(BaseModel):
    answer: str


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "healthy"}


@app.post("/api/chat")
async def chat(payload: ChatRequest, request: Request) -> ChatResponse:
    message = payload.message.strip()
    if not message:
        raise HTTPException(status_code=422, detail="Message must contain text.")

    try:
        answer = await ask_agent(request.app.state.repo_agent, message)
    except (APIConnectionError, APIStatusError) as error:
        raise HTTPException(
            status_code=503,
            detail="Local inference unavailable. Check that Ollama is running and the configured model is installed.",
        ) from error

    if not isinstance(answer, str) or not answer.strip():
        raise HTTPException(status_code=503, detail="The local model returned an empty answer.")

    return ChatResponse(answer=answer.strip())
