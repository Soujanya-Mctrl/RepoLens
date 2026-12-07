from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

import httpx
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from openai import APIConnectionError, APIStatusError, AsyncOpenAI
from pydantic import BaseModel, StringConstraints

from app.agents.repo_agent import ask_agent, create_agent
from app.config import Settings
from app.services.github import (
    GitHubError,
    GitHubRateLimitError,
    GitHubUpstreamError,
    InvalidRepoInputError,
    RepoFileResult,
    RepoNotFoundError,
    RepoTreeResult,
    UnsupportedFileError,
    fetch_repo_file,
    fetch_repo_tree,
    parse_repo_slug,
)


def _github_headers(token: str | None) -> dict[str, str]:
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "RepoLens",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = Settings()
    app.state.settings = settings
    async with (
        AsyncOpenAI(
            base_url=settings.llm_base_url,
            api_key=settings.llm_api_key,
            timeout=120.0,
            max_retries=0,
        ) as client,
        httpx.AsyncClient(
            base_url=settings.github_api_base_url,
            headers=_github_headers(settings.github_token),
            timeout=settings.github_timeout_seconds,
        ) as github_client,
    ):
        app.state.repo_agent = create_agent(client, settings.llm_model)
        app.state.github_client = github_client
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


def _raise_for_github_error(error: GitHubError) -> None:
    if isinstance(error, (InvalidRepoInputError, UnsupportedFileError)):
        raise HTTPException(status_code=422, detail=str(error)) from error
    if isinstance(error, RepoNotFoundError):
        raise HTTPException(status_code=404, detail=str(error)) from error
    if isinstance(error, GitHubRateLimitError):
        raise HTTPException(status_code=429, detail=str(error)) from error
    if isinstance(error, GitHubUpstreamError):
        raise HTTPException(status_code=502, detail=str(error)) from error
    raise HTTPException(status_code=502, detail=str(error)) from error


@app.get("/api/repos/tree")
async def repo_tree(
    request: Request,
    repo: Annotated[str, Query(min_length=1, max_length=200)],
    commit: Annotated[str | None, Query(max_length=64)] = None,
) -> RepoTreeResult:
    try:
        owner, name = parse_repo_slug(repo)
        return await fetch_repo_tree(
            request.app.state.github_client,
            owner,
            name,
            commit_sha=commit,
        )
    except GitHubError as error:
        _raise_for_github_error(error)


@app.get("/api/repos/file")
async def repo_file(
    request: Request,
    repo: Annotated[str, Query(min_length=1, max_length=200)],
    path: Annotated[str, Query(min_length=1, max_length=500)],
    commit: Annotated[str | None, Query(max_length=64)] = None,
) -> RepoFileResult:
    try:
        owner, name = parse_repo_slug(repo)
        return await fetch_repo_file(
            request.app.state.github_client,
            owner,
            name,
            path,
            commit_sha=commit,
            max_file_bytes=request.app.state.settings.github_max_file_bytes,
        )
    except GitHubError as error:
        _raise_for_github_error(error)
