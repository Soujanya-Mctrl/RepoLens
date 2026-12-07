# RepoLens

RepoLens is a local AI engineering project. This first milestone connects a Vite + React frontend to FastAPI and serves answers from Qwen3 through the OpenAI Agents SDK (`Agent` + `Runner.run(..., max_turns=1)`). Use the built-in **Prompt Workbench** to test prompts, edge cases, and failure modes.

## Frontend views

- **`/` (API & Agent Workbench):** Interactive console replacing Swagger UI for testing `POST /api/chat`, `POST /api/chat/stream` (live SSE), `GET /api/health`, `GET /api/repos/tree`, and `GET /api/repos/file`, with 8 preset experiments (`200`, `422`, `503`, GitHub tree/file, repo Q&A with tools), adjustable **Experiment knobs** (`Temperature`, `Max turns`, `Max file lines`, `System instructions`), a live **Architecture path** flow diagram, expandable tool outputs, curl export, and session history.
- **`/learn` (Learning Roadmap):** Interactive V1 build phases, exercise checklist, and V2–V10 experiment catalog.
- **`/architecture` (System Architecture):** Interactive SVG diagrams of the current request flow, HTTP status/failure gates, and the V1–V6 target stack.

Follow the [RepoLens learning roadmap](docs/learning-roadmap.md) for exercises and checkpoints from the first local request through repository exploration, evaluation, and deployment.

## Run on Windows

Install Git, [uv](https://docs.astral.sh/uv/getting-started/installation/), Node.js 22.12 or newer in the 22.x series with Corepack, and [Ollama for Windows](https://docs.ollama.com/windows). The app uses Python 3.12 and pnpm 10.11.0.

Start Ollama from the Windows Start menu and pull the model once. If you have the standalone CLI, start its server with `ollama serve` in a separate PowerShell window.

```powershell
ollama pull qwen3:4b-instruct
```

From the repository root, start the backend in PowerShell.

```powershell
$env:UV_CACHE_DIR = Join-Path $PWD '.uv-cache'
$env:UV_PYTHON_INSTALL_DIR = Join-Path $PWD '.uv-python'
Set-Location backend
uv python install 3.12
uv sync --locked
uv run --locked uvicorn app.main:app --reload --port 8000
```

The backend defaults to local Ollama and unauthenticated GitHub REST API reads (60 req/hr). To change settings or add an optional `GITHUB_TOKEN` (5,000 req/hr), copy `backend/.env.example` to `backend/.env` and edit the values there.

Open a second PowerShell window at the repository root and start Vite.

```powershell
$env:COREPACK_HOME = Join-Path $PWD '.corepack'
$repoLensStore = Join-Path $PWD '.pnpm-store'
Set-Location frontend
corepack pnpm install --frozen-lockfile --store-dir $repoLensStore
corepack pnpm dev
```

Open the [RepoLens Prompt Workbench](http://localhost:5173) and look for `Backend: healthy` in the header. Select the **Explain ASGI** preset (or enter your own prompt) and click **Send POST /api/chat**.

Expect HTTP `200 OK` and a JSON object with an `answer` string. The first model response may take longer while Ollama loads Qwen3. If chat returns HTTP `503`, verify that Ollama is running and that `ollama list` shows the configured model. (FastAPI's OpenAPI docs remain available at `http://localhost:8000/docs` if needed.)

## Docs

- [Learning Roadmap](docs/learning-roadmap.md) — V1 build phases (Phase 0–6) and follow-up experiments.
- [What I Learned So Far](docs/learned-so-far.md) — Running log of concepts, failure modes, and relative file links across Phases 0–2.
- [OpenAI Agents SDK in RepoLens](docs/agents-sdk.md) — SDK primitives unlocked so far (`@function_tool`, `RunContextWrapper`, `Runner.run_streamed()`, `RunConfig`) and remaining capabilities.

## Checks

- From `backend/`, run `uv run --locked pytest` and `uv run --locked ruff check .`.
- From `frontend/`, run `corepack pnpm build`.
