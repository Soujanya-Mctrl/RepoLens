# RepoLens

RepoLens is a local AI engineering project. This first milestone connects a Vite status page to FastAPI and serves answers from Qwen3 through the OpenAI Agents SDK. Use the API docs to send your first prompt.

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

The backend defaults to local Ollama. To change its settings, copy `backend/.env.example` to `backend/.env` and edit the values there.

Open a second PowerShell window at the repository root and start Vite.

```powershell
$env:COREPACK_HOME = Join-Path $PWD '.corepack'
$repoLensStore = Join-Path $PWD '.pnpm-store'
Set-Location frontend
corepack pnpm install --frozen-lockfile --store-dir $repoLensStore
corepack pnpm dev
```

Open the [RepoLens page](http://localhost:5173) and look for `Backend status: healthy`. In the [API docs](http://localhost:8000/docs), expand `POST /api/chat`, select **Try it out**, and execute this request.

```json
{"message": "Explain ASGI in one sentence."}
```

Expect HTTP 200 and a JSON object with an `answer` string. The first model response may take longer while Ollama loads Qwen3. If chat returns HTTP 503, verify that Ollama is running and that `ollama list` shows the configured model.

## Checks

- From `backend/`, run `uv run --locked pytest` and `uv run --locked ruff check .`.
- From `frontend/`, run `corepack pnpm build`.
