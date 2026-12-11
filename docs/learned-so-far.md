# What I Learned So Far

A running engineering log of the concepts, failure modes, and architecture decisions practiced in **RepoLens**, linked to the exact files in this repository.

---

## Phase 0 · Full-Stack Foundation & Local Inference

1. **Separating server health from model availability**
   - `GET /api/health` returns `{"status": "healthy"}` directly from FastAPI without calling Ollama, so the frontend stays `Backend: healthy` even when `POST /api/chat` returns `503`.
   - Files: [`backend/app/main.py`](../backend/app/main.py), [`frontend/src/components/BackendStatus.tsx`](../frontend/src/components/BackendStatus.tsx)

2. **Defense-in-depth input validation (`422` gates)**
   - Pydantic `StringConstraints(min_length=1, max_length=4000)` rejects empty or oversized messages, while `.strip()` catches whitespace-only prompts before wasting an LLM call.
   - Files: [`backend/app/main.py`](../backend/app/main.py), [`backend/tests/test_api.py`](../backend/tests/test_api.py)

3. **Observing the request path visually**
   - Replaced Swagger UI with an interactive Workbench, live **Architecture path** SVG diagram, and dedicated `/learn` and `/architecture` routes.
   - Files: [`frontend/src/App.tsx`](../frontend/src/App.tsx), [`frontend/src/features/workbench/WorkbenchPage.tsx`](../frontend/src/features/workbench/WorkbenchPage.tsx), [`frontend/src/components/RequestFlowDiagram.tsx`](../frontend/src/components/RequestFlowDiagram.tsx), [`frontend/src/features/architecture/ArchitecturePage.tsx`](../frontend/src/features/architecture/ArchitecturePage.tsx)

---

## Phase 1 · Retrieve Repository Evidence

1. **Pinning to immutable commit SHAs**
   - Branch names move; resolving `default_branch` → `commit_sha` first ensures that `fetch_repo_tree`, `fetch_repo_file`, and `https://github.com/<owner>/<repo>/blob/<sha>/<path>` permalinks all refer to the exact same snapshot.
   - Files: [`backend/app/services/github.py`](../backend/app/services/github.py)

2. **Explicit failure boundaries & mocked unit tests**
   - Mapped GitHub REST API edge cases to distinct domain errors and HTTP status codes: `404` (`RepoNotFoundError`), `422` (`InvalidRepoInputError`, `UnsupportedFileError` for directories/binary/oversized files), `429` (`GitHubRateLimitError`), and `502` (`GitHubUpstreamError`), plus `truncated=True` tree detection.
   - Tested all failure paths deterministically without live network calls using `httpx.MockTransport`.
   - Files: [`backend/app/services/github.py`](../backend/app/services/github.py), [`backend/tests/test_github.py`](../backend/tests/test_github.py), [`backend/app/config.py`](../backend/app/config.py)

3. **GitHub rate limits & token reloading**
   - Unauthenticated requests are capped at 60 req/hr; a read-only `GITHUB_TOKEN` in `backend/.env` raises this to 5,000 req/hr. Because `httpx.AsyncClient` is created in FastAPI's `lifespan`, `.env` changes require restarting `uvicorn` (e.g., via `nodemon --watch .env`).
   - Files: [`backend/.env.example`](../backend/.env.example), [`backend/app/main.py`](../backend/app/main.py)

---

## Phase 2 · Let the Agent Choose Tools (+ Live SSE Streaming)

1. **Typed `@function_tool` wrappers & `RunContextWrapper`**
   - Exposed `list_repo_files`, `search_repo_file`, and `read_repo_file` as read-only tools scoped to the pinned `commit_sha` via `RepoContext`. Returning recoverable `[Tool error]` strings (instead of crashing) lets the agent adapt when a path is missing.
   - Files: [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py), [`backend/tests/test_repo_agent.py`](../backend/tests/test_repo_agent.py)

2. **Context-window limits & local model tool-choice failure modes**
   - **Ollama `4096`-token limit:** Tree listings + file reads + tool schemas easily exceed Ollama's default 4,096-token context; raising `OLLAMA_CONTEXT_LENGTH=16384` (or lowering `max_file_lines`) resolves `400` context-overflow errors.
   - **Decorator search mismatch (`@click.command` vs `def command`):** Small models sometimes search for call-site syntax (`@click.command`) inside definition files; adding a trailing-symbol fallback in `search_repo_file` and expandable **Full tool output** in the UI makes tool behavior transparent and debuggable.
   - Files: [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py), [`frontend/src/features/workbench/WorkbenchPage.tsx`](../frontend/src/features/workbench/WorkbenchPage.tsx)

3. **Experiment knobs & live SSE streaming (`Runner.run_streamed()`)**
   - Wired `Temperature` (`ModelSettings` via `RunConfig`), `Max turns` (`MaxTurnsExceeded`), `Max file lines`, and `System instructions` overrides from the Workbench into `POST /api/chat` and `POST /api/chat/stream`.
   - Streamed `status`, `tool_call`, `tool_output`, `text_delta`, and `done` events in real time so every turn is visible as it executes.
   - Files: [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py), [`backend/app/main.py`](../backend/app/main.py), [`frontend/src/lib/api.ts`](../frontend/src/lib/api.ts)

---

## Phase 2.5 · Tool-Calling Architectures & Parallel Evaluation

1. **Comparing 5 orchestration patterns on the same codebase**
   - Implemented `single_agent`, `plan_execute` (Planner → Executor), `agents_as_tools` (Coordinator + `RepoNavigator` / `CodeReader` via `Agent.as_tool()`), `handoffs` (Router → `RepoOverviewSpecialist` / `SymbolLookupSpecialist`), and `hitl` (Human-in-the-Loop pause, editable plan approval, and resume).
   - Files: [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py), [`frontend/src/components/RequestFlowDiagram.tsx`](../frontend/src/components/RequestFlowDiagram.tsx), [`frontend/src/features/architecture/ArchitecturePage.tsx`](../frontend/src/features/architecture/ArchitecturePage.tsx)

2. **Parallel evaluation, `asyncio.Queue` SSE multiplexing & safety-refusal lessons**
   - Built `POST /api/chat/compare` and `POST /api/chat/compare/stream` using `asyncio.gather` + `asyncio.Queue` so `/compare` streams latency, tool calls, citations, and SVG bar charts live.
   - Observed that prompts containing sensitive keywords (e.g., `"production database password"`) can trigger a model's safety refusal *before* any tool is called (`0 tools · 0 citations`), and that single-GPU Ollama queues concurrent parallel requests sequentially unless `parallel=false`.
   - Files: [`backend/app/main.py`](../backend/app/main.py), [`frontend/src/features/compare/ComparePage.tsx`](../frontend/src/features/compare/ComparePage.tsx)

---

## Phase 3 · Make the App Usable

1. **SQLite session persistence & clean stream interruption**
   - Stored sessions and completed turns in local SQLite (`backend/.repolens.db`) using Python's built-in `sqlite3`. Only `done` turns are persisted; clicking **Abort** mid-stream restores the prompt in the UI and leaves SQLite history uncorrupted.
   - Files: [`backend/app/services/sessions.py`](../backend/app/services/sessions.py), [`backend/tests/test_sessions.py`](../backend/tests/test_sessions.py), [`backend/app/main.py`](../backend/app/main.py)

2. **Explorer UX, CSS specificity & multi-provider routing**
   - Built `/explorer` with a chat-first layout, optimistic user turns, starter prompt chips, filterable pinned file tree, auto-scrolling Source viewer (clicking a chat citation opens the file inline), and optional `GROQ_API_KEY` cloud provider switching alongside local Ollama.
   - Learned to isolate sidebar button styles inside `.explorer-layout` so shared `.phases button` grid rules from `/learn` don't squeeze file paths into `2ch` columns.
   - Files: [`frontend/src/features/explorer/ExplorerPage.tsx`](../frontend/src/features/explorer/ExplorerPage.tsx), [`frontend/src/style.css`](../frontend/src/style.css), [`backend/app/config.py`](../backend/app/config.py)

---

## Phase 4 · Compare Local & Cloud Inference + LLM Judge / Similarity

1. **Streaming TTFT & token usage telemetry**
   - Captured **Time to First Token (`ttft_ms`)** on the first `text_delta` in `stream_agent_events()` and extracted `requests`, `input_tokens`, `output_tokens`, and `total_tokens` from `result.context_wrapper.usage`—explicitly preserving `None` (`N/A` in the UI) when a provider/stream does not report usage.
   - Files: [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py), [`backend/tests/test_repo_agent.py`](../backend/tests/test_repo_agent.py)

2. **Local Ollama vs. Cloud Groq tradeoffs & model discovery**
   - Wired `provider: "ollama" | "groq"` into `/explorer` and `/compare` (with `warm` vs. `cold-start` run tagging and one-click Markdown table export).
   - Learned to query `/openai/v1/models` on Groq when a default model returns `404` (`qwen/qwen3.8-27b` enabled on the key vs. `llama-3.3-70b-versatile`) and to isolate unconfigured-provider tests from real `.env` keys via `monkeypatch.delitem`.
   - Files: [`backend/app/main.py`](../backend/app/main.py), [`backend/.env.example`](../backend/.env.example), [`backend/tests/test_api.py`](../backend/tests/test_api.py), [`frontend/src/features/compare/ComparePage.tsx`](../frontend/src/features/compare/ComparePage.tsx)

3. **LLM-as-a-Judge & BERTScore / Token F1 fallback**
   - Built `POST /api/eval/judge` using an OpenAI Agents SDK judge (`output_type=JudgeVerdict` with JSON-parse fallback for smaller local models) scoring `factual_correctness` (`1–5`), `citation_support` (`1–5`), and `hallucination_detected`.
   - Added `compute_bert_score()` using optional `bert-score` (`[eval]` extra) with an automatic lightweight **Token F1** fallback (`method="token_f1"`) when `torch`/`bert-score` is not installed.
   - Files: [`backend/app/services/evaluator.py`](../backend/app/services/evaluator.py), [`backend/tests/test_evaluator.py`](../backend/tests/test_evaluator.py), [`backend/pyproject.toml`](../backend/pyproject.toml)

## Phase 5 · Measure Answer Quality & Improve It (Eval + Observability UI)

1. **Pinned-commit 20-question benchmark & error analysis**:
   - Split questions into `direct_file` (7), `multi_file` (8), and `unanswerable` (5) at a pinned commit (`08b803cf32`), scoring factual accuracy and citation support separately.
   - Exporting the full 20-question run ([`9c80d75efd_full-set.md`](eval_runs/9c80d75efd_full-set.md), `85% / 85%`) revealed 3 distinct failure classes: transient GitHub connection errors (`q13`–`q15`), agent prefix/export tool-use gaps (`q10`–`q12`), and stale/overly strict deterministic scoring (`q02` `3.10`→`3.11`, `q17` negation).
   - Files: [`backend/app/evals/click_20q.json`](../backend/app/evals/click_20q.json), [`backend/app/services/benchmark.py`](../backend/app/services/benchmark.py), [`backend/tests/test_benchmark.py`](../backend/tests/test_benchmark.py)
2. **Timestamped Before vs. After, Chart.js & SQLite-backed run notes**:
   - Streamed live per-question SSE progress (`POST /api/eval/run/stream`), rendered Chart.js line charts and **Category Progress Rows**, added a searchable sidebar **FAQ & Glossary**, and persisted manual or AI-analyzed (`POST /api/eval/runs/{id}/analyze`) root-cause notes in SQLite plus Git-ready Markdown archives (`docs/eval_runs/`).
   - Files: [`frontend/src/features/eval/EvalPage.tsx`](../frontend/src/features/eval/EvalPage.tsx), [`frontend/src/components/SidebarFaq.tsx`](../frontend/src/components/SidebarFaq.tsx), [`frontend/src/lib/charts.ts`](../frontend/src/lib/charts.ts), [`docs/eval_runs/README.md`](eval_runs/README.md)

## Phase 6 · Production Operations (Guardrails, Tracing & Bundle Splitting)

1. **Correlated request tracing (`API → Agent → Tools → GitHub`)**:
   - Generated an `X-Request-ID` per request via FastAPI middleware and `contextvars.ContextVar`, emitting one-line JSON logs (`log_trace`) across HTTP, `RepoLensRunHooks` (`on_agent_start`/`end`, `on_tool_start`/`end`), and GitHub API retries.
   - Files: [`backend/app/observability.py`](../backend/app/observability.py), [`backend/app/main.py`](../backend/app/main.py), [`backend/app/services/github.py`](../backend/app/services/github.py)
2. **Untrusted repo input guardrails & route lazy loading**:
   - Wrapped `read_repo_file` and `search_repo_file` outputs in `<untrusted_repo_content>` tags, rejected path traversal (`..`, `\`, `\x00`), and attached `@input_guardrail` (prompt length + injection screening) and `@output_guardrail` (secret-token leak check).
   - Split heavy frontend routes with `React.lazy()` + `<Suspense>` so Chart.js loads on demand (`273 kB` main bundle).
   - Files: [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py), [`backend/tests/test_guardrails_tracing.py`](../backend/tests/test_guardrails_tracing.py), [`frontend/src/App.tsx`](../frontend/src/App.tsx)

## V2 · Structured Outputs & Pydantic AI Parity

1. **Structured Outputs (`output_type`) + Local Fallback**:
   - Added `InvestigationPlan` (`output_type`) on `RepoLens-Planner` and `EvalAnalysisReport` on `/api/eval/runs/{id}/analyze`, with graceful fallback to `output_type=None` when local Ollama rejects `json_schema` alongside tools.
   - Files: [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py), [`backend/tests/test_structured_outputs.py`](../backend/tests/test_structured_outputs.py)
2. **Pydantic AI Engine (`engine="pydantic_ai"`) & Side-by-Side Benchmarking**:
   - Implemented `RepoDeps` (`deps_type`), `RunContext[RepoDeps]` tools, dynamic `@agent.instructions`, `@agent.output_validator` (`ModelRetry` for missing citations or unopened file mentions), `ToolOutput(InvestigationPlan)` / `PromptedOutput` validation-retry fallback, and SSE streaming in `pydantic_repo_agent.py`.
   - Added `engine` (`openai_agents` vs `pydantic_ai`) selector in Workbench (`/`), `/eval`, SQLite `benchmark_runs`, and a side-by-side comparison diagram in `/architecture`.
   - Files: [`backend/app/agents/pydantic_repo_agent.py`](../backend/app/agents/pydantic_repo_agent.py), [`backend/tests/test_pydantic_ai_agent.py`](../backend/tests/test_pydantic_ai_agent.py), [`frontend/src/features/architecture/ArchitecturePage.tsx`](../frontend/src/features/architecture/ArchitecturePage.tsx)

## What's Left / Optional Next Steps

- **V3 · CrewAI Multi-Agent & Hybrid Explorer**: See [v3-crewai-and-hybrid-explorer-plan.md](v3-crewai-and-hybrid-explorer-plan.md) — build and benchmark pure CrewAI (`Navigator → CodeAnalyst → CitationReviewer`) against OpenAI Agents SDK & Pydantic AI first, then expand `/explorer` with hybrid workflows.
- **Re-run the 20-question Full Set** after the GitHub retry, agent prompt, and unanswerable scoring fixes to verify the `85% → ~95–100%` jump in **Before vs. After**.
- **Hosted deployment**: Deploy frontend to Vercel and backend to Render (with `Groq`), swapping local SQLite for Postgres/Neon and using GitHub Contents API (or **Download MD/JSON**) for archived reports.
- **v4–v10 experiments**: LangGraph stateful execution, Arize Phoenix / OpenTelemetry span export, RAG vs. tool-based retrieval comparison, or exposing repo tools via MCP.
