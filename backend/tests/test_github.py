import base64

import httpx
import pytest

from app.services.github import (
    GitHubRateLimitError,
    InvalidRepoInputError,
    RepoNotFoundError,
    UnsupportedFileError,
    fetch_repo_file,
    fetch_repo_tree,
    parse_repo_slug,
    resolve_default_branch_commit,
)


def _mock_client(handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        base_url="https://api.github.com",
        transport=httpx.MockTransport(handler),
    )


def test_parse_repo_slug_accepts_slug_and_url():
    assert parse_repo_slug("pallets/click") == ("pallets", "click")
    assert parse_repo_slug("https://github.com/pallets/click") == ("pallets", "click")
    assert parse_repo_slug("https://github.com/pallets/click.git/") == ("pallets", "click")


@pytest.mark.parametrize("bad_input", ["", "   ", "onlyone", "a/b/c", "https://gitlab.com/a/b"])
def test_parse_repo_slug_rejects_invalid_inputs(bad_input):
    with pytest.raises(InvalidRepoInputError):
        parse_repo_slug(bad_input)


@pytest.mark.anyio
async def test_resolve_default_branch_and_fetch_tree():
    sha = "abc123def456"

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/repos/octo/demo":
            return httpx.Response(200, json={"default_branch": "main"})
        if request.url.path == "/repos/octo/demo/commits/main":
            return httpx.Response(200, json={"sha": sha})
        if request.url.path == f"/repos/octo/demo/git/trees/{sha}":
            assert request.url.params["recursive"] == "1"
            return httpx.Response(
                200,
                json={
                    "truncated": True,
                    "tree": [
                        {"path": "README.md", "type": "blob", "size": 42},
                        {"path": "src", "type": "tree"},
                    ],
                },
            )
        return httpx.Response(404)

    async with _mock_client(handler) as client:
        branch, resolved_sha = await resolve_default_branch_commit(client, "octo", "demo")
        assert branch == "main"
        assert resolved_sha == sha

        tree = await fetch_repo_tree(client, "octo", "demo")
        assert tree.default_branch == "main"
        assert tree.commit_sha == sha
        assert tree.truncated is True
        assert [entry.path for entry in tree.entries] == ["README.md", "src"]
        assert tree.github_url == f"https://github.com/octo/demo/tree/{sha}"


@pytest.mark.anyio
async def test_fetch_repo_file_decodes_utf8_and_builds_permalink():
    sha = "deadbeef1234"
    encoded = base64.b64encode(b"# Demo\nHello\n").decode("ascii")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/repos/octo/demo/contents/docs/README.md":
            assert request.url.params["ref"] == sha
            return httpx.Response(
                200,
                json={
                    "type": "file",
                    "size": 13,
                    "encoding": "base64",
                    "content": encoded,
                },
            )
        return httpx.Response(404)

    async with _mock_client(handler) as client:
        file_result = await fetch_repo_file(
            client, "octo", "demo", "/docs/README.md", commit_sha=sha
        )
        assert file_result.path == "docs/README.md"
        assert file_result.commit_sha == sha
        assert file_result.content == "# Demo\nHello\n"
        assert (
            file_result.github_url
            == f"https://github.com/octo/demo/blob/{sha}/docs/README.md"
        )


@pytest.mark.anyio
async def test_unknown_repo_or_path_raises_not_found():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={"message": "Not Found"})

    async with _mock_client(handler) as client:
        with pytest.raises(RepoNotFoundError):
            await fetch_repo_tree(client, "octo", "missing")


@pytest.mark.anyio
@pytest.mark.parametrize(
    ("status_code", "headers"),
    [
        (403, {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "1700000000"}),
        (429, {}),
    ],
)
async def test_rate_limit_raises_explicit_error(status_code, headers):
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code, headers=headers, json={"message": "API rate limit exceeded"})

    async with _mock_client(handler) as client:
        with pytest.raises(GitHubRateLimitError):
            await fetch_repo_tree(client, "octo", "demo", commit_sha="abc")


@pytest.mark.anyio
async def test_directory_binary_and_oversized_files_raise_unsupported():
    binary_b64 = base64.b64encode(b"\xff\xfe\x00\x80").decode("ascii")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/src"):
            return httpx.Response(200, json=[{"name": "main.py"}])
        if request.url.path.endswith("/logo.bin"):
            return httpx.Response(
                200,
                json={"type": "file", "size": 4, "encoding": "base64", "content": binary_b64},
            )
        if request.url.path.endswith("/huge.txt"):
            return httpx.Response(
                200,
                json={"type": "file", "size": 500, "encoding": "base64", "content": ""},
            )
        return httpx.Response(404)

    async with _mock_client(handler) as client:
        with pytest.raises(UnsupportedFileError, match="directory"):
            await fetch_repo_file(client, "octo", "demo", "src", commit_sha="abc")
        with pytest.raises(UnsupportedFileError, match="UTF-8"):
            await fetch_repo_file(client, "octo", "demo", "logo.bin", commit_sha="abc")
        with pytest.raises(UnsupportedFileError, match="exceeding"):
            await fetch_repo_file(
                client, "octo", "demo", "huge.txt", commit_sha="abc", max_file_bytes=100
            )
