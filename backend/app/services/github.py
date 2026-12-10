import asyncio
import base64
import binascii
import time
from typing import Any, Literal
from urllib.parse import quote, urlparse

import httpx
from pydantic import BaseModel

from app.observability import log_trace


class GitHubError(Exception):
    """Base error for GitHub repository evidence retrieval."""


class InvalidRepoInputError(GitHubError):
    """Raised when a repository slug or file path is malformed."""


class RepoNotFoundError(GitHubError):
    """Raised when the repository, branch, commit, or file path is not found."""


class GitHubRateLimitError(GitHubError):
    """Raised when GitHub REST API rate limits are exceeded."""


class UnsupportedFileError(GitHubError):
    """Raised when a target path is a directory, binary, or exceeds size limits."""


class GitHubUpstreamError(GitHubError):
    """Raised on network failures or unexpected GitHub API errors."""


class TreeEntry(BaseModel):
    path: str
    type: Literal["blob", "tree", "commit"]
    size: int | None = None


class RepoTreeResult(BaseModel):
    owner: str
    repo: str
    default_branch: str | None = None
    commit_sha: str
    truncated: bool
    entries: list[TreeEntry]
    github_url: str


class RepoFileResult(BaseModel):
    owner: str
    repo: str
    path: str
    commit_sha: str
    size: int
    content: str
    github_url: str


def parse_repo_slug(repo_input: str) -> tuple[str, str]:
    """Parse 'owner/repo' or a GitHub repository URL into (owner, repo)."""
    raw = repo_input.strip()
    if not raw:
        raise InvalidRepoInputError("Repository must be non-empty (expected 'owner/repo').")

    if raw.startswith(("http://", "https://")):
        parsed = urlparse(raw)
        if parsed.netloc.lower() not in {"github.com", "www.github.com"}:
            raise InvalidRepoInputError("URL must point to github.com.")
        parts = [part for part in parsed.path.strip("/").split("/") if part]
    else:
        parts = [part for part in raw.strip("/").split("/") if part]

    if len(parts) != 2:
        raise InvalidRepoInputError("Repository must be in 'owner/repo' format.")

    owner, repo = parts[0], parts[1].removesuffix(".git")
    if not owner or not repo:
        raise InvalidRepoInputError("Repository must be in 'owner/repo' format.")
    return owner, repo


async def _github_get(
    client: httpx.AsyncClient,
    path: str,
    *,
    params: dict[str, str] | None = None,
) -> Any:
    """Perform a GET request against the GitHub REST API with retry on transient errors."""
    last_error: Exception | None = None
    response: httpx.Response | None = None
    for attempt in range(3):
        started = time.perf_counter()
        try:
            response = await client.get(path, params=params)
        except httpx.TransportError as error:
            last_error = error
            log_trace(
                "github",
                "http_error",
                path=path,
                attempt=attempt + 1,
                duration_ms=round((time.perf_counter() - started) * 1000),
                error=str(error),
            )
            if attempt < 2:
                await asyncio.sleep(0.4 * (2**attempt))
                continue
            raise GitHubUpstreamError(f"GitHub request failed: {error}") from error
        except httpx.HTTPError as error:
            log_trace(
                "github",
                "http_error",
                path=path,
                attempt=attempt + 1,
                duration_ms=round((time.perf_counter() - started) * 1000),
                error=str(error),
            )
            raise GitHubUpstreamError(f"GitHub request failed: {error}") from error

        log_trace(
            "github",
            "http_get",
            path=path,
            attempt=attempt + 1,
            status=response.status_code,
            duration_ms=round((time.perf_counter() - started) * 1000),
        )
        if response.status_code in {502, 503, 504} and attempt < 2:
            await asyncio.sleep(0.4 * (2**attempt))
            continue
        break

    if response is None:
        raise GitHubUpstreamError(f"GitHub request failed: {last_error}")

    if response.status_code == 404:
        raise RepoNotFoundError("Repository, commit, or path not found on GitHub.")

    if response.status_code == 429 or (
        response.status_code == 403
        and (
            response.headers.get("x-ratelimit-remaining") == "0"
            or "rate limit" in response.text.lower()
        )
    ):
        reset_at = response.headers.get("x-ratelimit-reset")
        suffix = f" (resets at epoch {reset_at})" if reset_at else ""
        raise GitHubRateLimitError(
            f"GitHub API rate limit exceeded{suffix}. Set GITHUB_TOKEN in backend/.env for higher limits."
        )

    if response.status_code >= 400:
        raise GitHubUpstreamError(
            f"GitHub API returned HTTP {response.status_code}."
        )

    try:
        return response.json()
    except ValueError as error:
        raise GitHubUpstreamError("GitHub API returned invalid JSON.") from error


async def resolve_default_branch_commit(
    client: httpx.AsyncClient,
    owner: str,
    repo: str,
) -> tuple[str, str]:
    """Resolve a repository's default branch to its current commit SHA."""
    repo_meta = await _github_get(client, f"/repos/{owner}/{repo}")
    default_branch = repo_meta.get("default_branch")
    if not isinstance(default_branch, str) or not default_branch:
        raise GitHubUpstreamError("GitHub repository metadata is missing default_branch.")

    commit_data = await _github_get(
        client,
        f"/repos/{owner}/{repo}/commits/{quote(default_branch, safe='')}",
    )
    commit_sha = commit_data.get("sha")
    if not isinstance(commit_sha, str) or not commit_sha:
        raise GitHubUpstreamError("GitHub commit response is missing sha.")

    return default_branch, commit_sha


async def fetch_repo_tree(
    client: httpx.AsyncClient,
    owner: str,
    repo: str,
    *,
    commit_sha: str | None = None,
) -> RepoTreeResult:
    """List the repository file tree at a pinned commit SHA."""
    default_branch: str | None = None
    pinned_sha = (commit_sha or "").strip()
    if not pinned_sha:
        default_branch, pinned_sha = await resolve_default_branch_commit(
            client, owner, repo
        )

    tree_data = await _github_get(
        client,
        f"/repos/{owner}/{repo}/git/trees/{quote(pinned_sha, safe='')}",
        params={"recursive": "1"},
    )
    raw_entries = tree_data.get("tree")
    if not isinstance(raw_entries, list):
        raise GitHubUpstreamError("GitHub tree response is missing 'tree' list.")

    entries = [
        TreeEntry(
            path=item["path"],
            type=item["type"],
            size=item.get("size"),
        )
        for item in raw_entries
        if isinstance(item, dict)
        and isinstance(item.get("path"), str)
        and item.get("type") in {"blob", "tree", "commit"}
    ]

    return RepoTreeResult(
        owner=owner,
        repo=repo,
        default_branch=default_branch,
        commit_sha=pinned_sha,
        truncated=bool(tree_data.get("truncated", False)),
        entries=entries,
        github_url=f"https://github.com/{owner}/{repo}/tree/{pinned_sha}",
    )


async def fetch_repo_file(
    client: httpx.AsyncClient,
    owner: str,
    repo: str,
    path: str,
    *,
    commit_sha: str | None = None,
    max_file_bytes: int = 200_000,
) -> RepoFileResult:
    """Read a UTF-8 text file from a repository at a pinned commit SHA."""
    raw_path = path.strip().lstrip("/")
    if not raw_path or "\x00" in raw_path or "\\" in raw_path:
        raise InvalidRepoInputError("File path must be a valid repository-relative path.")
    segments = [seg for seg in raw_path.split("/") if seg]
    if not segments or any(seg in {".", ".."} for seg in segments):
        raise InvalidRepoInputError("File path cannot contain '.' or '..' traversal segments.")
    clean_path = "/".join(segments)

    pinned_sha = (commit_sha or "").strip()
    if not pinned_sha:
        _, pinned_sha = await resolve_default_branch_commit(client, owner, repo)

    encoded_path = "/".join(quote(part, safe="") for part in clean_path.split("/"))
    payload = await _github_get(
        client,
        f"/repos/{owner}/{repo}/contents/{encoded_path}",
        params={"ref": pinned_sha},
    )

    if isinstance(payload, list):
        raise UnsupportedFileError(
            f"'{clean_path}' is a directory, not a file. Use the tree endpoint to list it."
        )

    if not isinstance(payload, dict) or payload.get("type") != "file":
        raise UnsupportedFileError(f"'{clean_path}' is not a regular file.")

    size = int(payload.get("size") or 0)
    if size > max_file_bytes:
        raise UnsupportedFileError(
            f"'{clean_path}' is {size} bytes, exceeding the {max_file_bytes}-byte limit."
        )

    if payload.get("encoding") != "base64" or not isinstance(payload.get("content"), str):
        raise UnsupportedFileError(f"'{clean_path}' is missing base64-encoded content.")

    try:
        raw_bytes = base64.b64decode(payload["content"], validate=False)
        text = raw_bytes.decode("utf-8")
    except (binascii.Error, UnicodeDecodeError) as error:
        raise UnsupportedFileError(
            f"'{clean_path}' could not be decoded as UTF-8 text."
        ) from error

    return RepoFileResult(
        owner=owner,
        repo=repo,
        path=clean_path,
        commit_sha=pinned_sha,
        size=size,
        content=text,
        github_url=f"https://github.com/{owner}/{repo}/blob/{pinned_sha}/{clean_path}",
    )
