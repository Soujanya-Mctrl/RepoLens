# RepoLens

RepoLens is a local AI engineering project. This first milestone connects a Vite + React frontend to FastAPI and serves answers from Qwen3 through the OpenAI Agents SDK (`Agent` + `Runner.run(..., max_turns=1)`). Use the built-in **Prompt Workbench** to test prompts, edge cases, and failure modes.

## Frontend views

- **`/` (API & Agent Workbench):** Interactive console replacing Swagger UI for testing `POST /api/chat`, `POST /api/chat/stream` (live SSE), `GET /api/health`, `GET /api/repos/tree`, and `GET /api/repos/file`, with 8 preset experiments (`200`, `422`, `503`, GitHub tree/file, repo Q&A with tools), 5 selectable **Tool-calling architectures** (`single_agent`, `plan_execute`, `agents_as_tools`, `handoffs`, `hitl`), adjustable **Experiment knobs**, a live **Architecture path** flow diagram, expandable tool outputs, curl export, and session history.
- **`/explorer` (Repository Explorer):** Chat-first multi-turn workspace backed by local SQLite (`backend/.repolens.db`) with saved sessions, filterable pinned file tree, line-numbered **Source viewer** (clicking chat citations opens files inline), Ollama/Groq provider switching, and clean stream abort recovery.
- **`/compare` (Parallel Evaluation & Compare):** Runs multiple tool-calling architectures or **Ollama vs. Groq** against the same pinned commit (`POST /api/chat/compare/stream`) with live SSE cards, **TTFT**, **Tokens**, Chart.js line & radar charts, **LLM-as-a-Judge & BERTScore/Token F1** (`POST /api/eval/judge`), searchable **FAQ & Glossary**, and one-click Markdown table export.
- **`/eval` (20-Question Benchmark & Observability):** Streams the pinned-commit 20-question evaluation set (`POST /api/eval/run/stream`), visualizes per-question accuracy/latency line charts and **Category Progress Rows**, separates **Before vs. After** comparisons by timestamp, exports JSON/Markdown, and saves AI-analyzed or manual root-cause notes to SQLite and [`docs/eval_runs/`](docs/eval_runs/README.md).
- **`/learn` (Learning Roadmap):** Interactive `V1`–`V10` versioned phases, exercise checklists persisted in `localStorage`, and checkpoints.
- **`/architecture` (System Architecture):** Interactive SVG diagrams of the current request flow, HTTP status/failure gates, V1–V6 target stack, and all 5 tool-calling architectures.

Follow the [RepoLens learning roadmap](docs/learning-roadmap.md) for exercises and checkpoints from the first local request through repository exploration, evaluation, and deployment.

## Run on Windows

Install Git, [uv](https://docs.astral.sh/uv/getting-started/installation/), Node.js 22.12 or newer in the 22.x series with Corepack, and [Ollama for Windows](https://docs.ollama.com/windows). The app uses Python 3.12 and pnpm 10.11.0.

Start Ollama from the Windows Start menu and pull the model once. If you have the standalone CLI, start its server with `ollama serve` in a separate PowerShell window.

```powershell
ollama pull qwen3:4b-instruct
```

### Quick start (all services in parallel with timestamps)

From the repository root, run `npm run dev` (or [`start-dev.ps1`](start-dev.ps1)) to start **Ollama**, **FastAPI**, and **Vite** in parallel with timestamped logs (use `npm run dev:nodemon` to also watch `backend/.env`):

```powershell
npm run dev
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

The backend defaults to local Ollama and unauthenticated GitHub REST API reads (60 req/hr). To change settings, add an optional `GITHUB_TOKEN` (5,000 req/hr), or enable Groq (`GROQ_API_KEY`), copy `backend/.env.example` to `backend/.env` and edit the values there.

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

- [Learning Roadmap](docs/learning-roadmap.md) — V1/Phase 0–6 build phases and follow-up experiments.
- [What I Learned So Far](docs/learned-so-far.md) — Running log of concepts, failure modes, relative file links, and remaining v2 steps.
- [Eval Runs Archive](docs/eval_runs/README.md) — Archived benchmark reports with root-cause notes.
- [OpenAI Agents SDK in RepoLens](docs/agents-sdk.md) — SDK primitives unlocked so far (`@function_tool`, `RunContextWrapper`, `Runner.run_streamed()`, `RunHooks`, `@input_guardrail`, `@output_guardrail`, `Usage`, `RunConfig`).
- [Pydantic AI vs. OpenAI Agents SDK](docs/pydantic-ai-vs-openai-agents.md) — What Pydantic AI is, side-by-side comparison, pros & cons, and when to use which.

## Recent Updates & Fixes

- **V2 Phase 03 (Pydantic AI Parity)**: Added `engine="pydantic_ai"` (`backend/app/agents/pydantic_repo_agent.py`) alongside `"openai_agents"` with typed `RepoDeps` (`RunContext[RepoDeps]`), `ToolOutput(InvestigationPlan)` / `PromptedOutput` validation retries, SQLite `engine` persistence in `benchmark_runs`, Engine selectors on `/` and `/eval`, and a side-by-side diagram on `/architecture`.
- **V2 Structured Outputs (`output_type`)**: Added Pydantic `InvestigationPlan` on `RepoLens-Planner` and `EvalAnalysisReport` on `POST /api/eval/runs/{run_id}/analyze`, with automatic fallback to `output_type=None` in both `ask_repo_agent` and `stream_agent_events` (`POST /api/chat/stream`) when local Ollama models reject `json_schema` alongside tools.
- **Structured vs. Unstructured Toggle**: Retained both modes via the `structured_output` knob on `/eval` and `/` (`plan_execute` / `hitl`) for side-by-side Before vs. After benchmarking.
- **2-Stage `plan_execute` Fix**: Updated `RepoLens-Planner` and `RepoLens-Executor` instructions so Stage 1 outputs concrete target paths for Stage 2's `read_repo_file` / `search_repo_file` tools instead of claiming files can't be read.
- **Phase 6 Ops & Guardrails**: Added `X-Request-ID` tracing middleware + JSON logs (`observability.py`), `RepoLensRunHooks`, GitHub retry/backoff + path traversal checks (`github.py`), `<untrusted_repo_content>` wrapping, `@input_guardrail` / `@output_guardrail`, and `React.lazy()` route splitting.
- **Eval & UI Polish**: Widened desktop layout, added eval topbar, separate timestamped **Before vs. After** tab, Chart.js line/radar charts + **Category Progress Rows**, searchable **FAQ & Glossary**, JSON/Markdown export, SQLite-backed run notes, and fixed `click_20q.json` `q02` (`3.11`) + unanswerable negation scoring.

## Checks

- From `backend/`, run `uv run --locked pytest` and `uv run --locked ruff check .`.
- From `frontend/`, run `corepack pnpm build`.
