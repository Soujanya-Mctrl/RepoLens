# RepoLens learning roadmap

Build a tool that answers questions about a public GitHub repository and points readers to the code behind each answer. Use the project to learn where an AI application succeeds or fails across the browser, API, agent, tools, and model.

For each phase, make one change yourself, run the checkpoint, and write a short lab note. Record what you expected, what you observed, and what evidence supports your explanation. Use the same repository and question when comparing behavior across changes.

> **UI Mapping:** On the `/learn` page (`curriculum.ts`), Phases 0–6 are grouped into 5 V1 build phases: `01 Full-stack foundation` (Phase 0), `02 Agent engineering` (Phases 1–2), `03 Application engineering` (Phase 3), `04 Evaluation and optimization` (Phases 4–5), and `05 Production deployment` (Phase 6), followed by **V2–V10**.

## Phase 0 · Trace the working app (`/learn` 01 · Full-stack foundation)

**Objective.** Explain how React, FastAPI, the Agents SDK, and Ollama communicate. Understand how validation, CORS, and provider availability affect a request.

**Exercise.** Start the app with the README commands. Open the Prompt Workbench (`/`), inspect the `/architecture` diagrams, and track progress in `/learn`. Follow the frontend health check from `BackendStatus.tsx` (`lib/api.ts`) to `main.py`, then send prompts and edge cases (`422` blank/over-limit, `503` with Ollama stopped) through `repo_agent.py` to Ollama. Restore the working configuration afterward.

**Checkpoint.** Show an HTTP 200 with a real answer, HTTP 422 for invalid input, and HTTP 503 for unavailable inference. Explain why the Vite page can show a healthy backend when chat returns 503.

**Status.** The baseline has already been built and verified (single-turn `Agent` + `Runner.run(..., max_turns=1)` with no tools yet — see [`docs/agents-sdk.md`](./agents-sdk.md)). The exercise is your starting point.

## Phase 1 · Retrieve repository evidence (`/learn` 02 · Agent engineering)

**Objective.** Use the GitHub REST API and understand why a repository answer needs a branch or commit, a path, and the relevant source lines.

**Exercise.** Work with a small public repository you know. Resolve its default branch to a commit, list its tree, and retrieve a text file at that commit. Build these as ordinary backend functions first. Add fixtures for an unknown repository or path, a truncated tree, and a GitHub rate-limit response.

**Checkpoint.** Demonstrate a real tree and file read, then open the exact GitHub source link for the same commit. Explain how the functions report incomplete results and provider failures.

**Status.** Complete and verified — implemented in [`backend/app/services/github.py`](../backend/app/services/github.py) (`parse_repo_slug`, `resolve_default_branch_commit`, `fetch_repo_tree`, `fetch_repo_file`), exposed via `GET /api/repos/tree` and `GET /api/repos/file`, tested with mocked fixtures in [`backend/tests/test_github.py`](../backend/tests/test_github.py), and wired to Workbench presets `06`–`07`.

## Phase 2 · Let the agent choose tools (`/learn` 02 · Agent engineering)

**Objective.** Explain the tool-calling loop and judge whether a model chose the right tool with valid arguments.

**Exercise.** Expose the tree and file reads as typed, read-only agent tools scoped to the selected repository. Start with a prompt whose answer requires reading a specific file. Try a second prompt that requires the model to discover a path. Inspect the ordered tool calls and verify the answer against the files it read.

**Checkpoint.** Show one answer with verified source links and one answer that acknowledges missing evidence. Capture a failed or unhelpful tool choice and explain whether the likely cause was the prompt, schema, tool output, or model.

**Status.** Complete and verified — `list_repo_files`, `search_repo_file`, and `read_repo_file` are exposed via `@function_tool` and `RunContextWrapper[RepoContext]` in [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py), wired to `POST /api/chat` and live SSE `POST /api/chat/stream` in [`backend/app/main.py`](../backend/app/main.py), tested in [`backend/tests/test_repo_agent.py`](../backend/tests/test_repo_agent.py), and surfaced with **Experiment knobs** and expandable tool outputs in [`frontend/src/features/workbench/WorkbenchPage.tsx`](../frontend/src/features/workbench/WorkbenchPage.tsx). See [`docs/learned-so-far.md`](./learned-so-far.md) for recorded lessons.

## Phase 3 · Make the app usable (`/learn` 03 · Application engineering)

**Objective.** Connect UI state, streamed events, and persisted conversation history to the same agent run.

**Exercise.** Add a repository picker and tree, a chat panel with source links, and a tool activity view. First use the existing request-response pattern, then add server-sent events for text, tool activity, completion, and errors. Persist completed turns in local SQLite.

**Checkpoint.** In the browser, select a public repository, ask a question, observe real tool activity, and open a cited source. Reload to recover the conversation. Interrupt a stream and confirm the UI shows its actual state and the session can accept another question.

**Status.** Complete and verified — SQLite persistence is implemented in [`backend/app/services/sessions.py`](../backend/app/services/sessions.py) (`GET/POST /api/sessions`, `GET/DELETE /api/sessions/{session_id}`), multi-turn history + optional Groq provider routing are wired in [`backend/app/main.py`](../backend/app/main.py), and the chat-first Repository Explorer & Source Viewer UI is live at `/explorer` in [`frontend/src/features/explorer/ExplorerPage.tsx`](../frontend/src/features/explorer/ExplorerPage.tsx). Tested in [`backend/tests/test_sessions.py`](../backend/tests/test_sessions.py) and [`backend/tests/test_api.py`](../backend/tests/test_api.py).

## Phase 4 · Compare local and cloud inference (`/learn` 04 · Evaluation and optimization)

**Objective.** Distinguish provider compatibility, model behavior, and machine or network performance.

**Exercise.** Add Groq as a server-side provider alongside Ollama. Run a few identical prompts against the same repository commit with the same instructions and tools. Record model, time to first text, total latency, tool calls, errors, and token usage where available. Record Ollama cold-start timing separately from warm runs.

**Checkpoint.** Switch providers from the app and produce a small comparison table. Explain a concrete tradeoff using your observations. Label unavailable measurements so the comparison stays interpretable.

**Status.** Complete and verified — `ttft_ms` and `UsageMetrics` are captured in [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py), `POST /api/chat/compare` and `/compare/stream` support **Ollama vs. Groq** comparisons in [`backend/app/main.py`](../backend/app/main.py), LLM-as-a-Judge + BERTScore/Token F1 live in [`backend/app/services/evaluator.py`](../backend/app/services/evaluator.py), and `/compare` renders TTFT, Tokens (`N/A` when unreported), cold/warm tags, Judge/F1 scores, and Markdown table export in [`frontend/src/features/compare/ComparePage.tsx`](../frontend/src/features/compare/ComparePage.tsx). See [`docs/learned-so-far.md`](./learned-so-far.md).

## Phase 5 · Measure answer quality and improve it (`/learn` 04 · Evaluation and optimization)

**Objective.** Use repeatable evaluations to decide whether a change improves grounded answers.

**Exercise.** Build a 20-question evaluation set with expected facts and source paths at pinned commits. Include direct file questions, questions spanning several files, and questions the repository cannot answer. Score factual correctness and citation support separately. Save a baseline, then test one change such as context pruning or caching while keeping the evaluation set and provider fixed.

**Checkpoint.** Report the score and latency before and after the change. Walk through two failures and identify which evidence the agent missed or misinterpreted. Preserve the baseline even if your experiment performs worse.

**Status.** Complete and verified — 20-question pinned-commit dataset in [`backend/app/evals/click_20q.json`](../backend/app/evals/click_20q.json) (`7` direct, `8` multi-file, `5` unanswerable), separate factual/citation scoring + GitHub evidence caching + SQLite `benchmark_runs` preservation in [`backend/app/services/benchmark.py`](../backend/app/services/benchmark.py), endpoints in [`backend/app/main.py`](../backend/app/main.py), and the **Before vs. After** `/eval` UI in [`frontend/src/features/eval/EvalPage.tsx`](../frontend/src/features/eval/EvalPage.tsx). Tested in [`backend/tests/test_benchmark.py`](../backend/tests/test_benchmark.py).

## Phase 6 · Practice operating the app (`/learn` 05 · Production deployment)

**Objective.** Explain the difference between running on your laptop and operating a service with shared usage, external limits, and observable failures.

**Exercise.** Add request timeouts, limits on agent runs and file reads, and enough error logging to follow a run across the API, model, and GitHub. Treat repository content as untrusted input and keep tool permissions restricted to public reads. If you choose to deploy, use the planned Vercel frontend and Render backend with cloud inference. Choose a persistence strategy before relying on hosted history, and check the available quotas before enabling public traffic.

**Checkpoint.** Demonstrate a healthy request and diagnose a controlled failure from the logs. If you deploy, repeat the repository question on the hosted app and verify its actual history behavior across a restart.

**Status.** Core operational hardening complete and verified locally — correlated `X-Request-ID` middleware + structured JSON logging (`log_trace`) + `RepoLensRunHooks` in [`backend/app/observability.py`](../backend/app/observability.py) and [`backend/app/main.py`](../backend/app/main.py), GitHub retries + traversal validation in [`backend/app/services/github.py`](../backend/app/services/github.py), `@input_guardrail`/`@output_guardrail` + `<untrusted_repo_content>` isolation in [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py), tested in [`backend/tests/test_guardrails_tracing.py`](../backend/tests/test_guardrails_tracing.py). Remaining optional step: hosted deployment (Vercel + Render + Postgres/Neon).

## V2–V10 · Evidence-Driven Next Phases

V1 (Phases 0–6) is complete locally. Move into **V2–V10** one experiment at a time while preserving the existing `/api/*` browser contract and the 20-question eval set (`backend/app/evals/click_20q.json`) so every change is measurable in `/eval`:

### V2 · Structured Outputs & Typed Dependencies (`output_type` / Pydantic AI)
- **Objective.** Enforce schema-valid structured outputs (e.g., investigation plans, citations, and judge verdicts) instead of parsing free-form text.
- **Exercise.** Add `output_type` on `RepoLens-Planner` or the LLM Judge, and benchmark a Pydantic AI agent implementation against the existing OpenAI Agents SDK baseline on the 20-question eval set.
- **Checkpoint.** Compare schema reliability, factual/citation scores, and latency in `/eval` (`Before vs. After`).

### V3 · Multi-Agent Code Analysis (CrewAI)
- **Objective.** Compare role-based multi-agent collaboration against RepoLens's `agents_as_tools` and `handoffs` architectures.
- **Exercise.** Implement a CrewAI flow (`Navigator` + `CodeAnalyst` + `Reviewer`) behind the same `ToolArchitecture` / `/api/compare` contract.
- **Checkpoint.** Run `/compare` side-by-side and record tool-call count, TTFT, and citation accuracy.

### V4 · Stateful Execution Graphs (LangGraph)
- **Objective.** Model branching, retry loops, and human-in-the-loop checkpoints as an explicit state graph.
- **Exercise.** Build a LangGraph state machine for `plan -> retrieve -> verify_citations -> answer` with conditional re-retrieval when citations are missing.
- **Checkpoint.** Demonstrate recovery on a multi-file question (`q10`–`q14`) and compare against `single_agent`.

### V5 · Semantic Code Retrieval (RAG)
- **Objective.** Compare embedding/vector retrieval against tool-based file/tree search on large repositories.
- **Exercise.** Index a pinned repo snapshot into a local vector store, expose a semantic search tool, and run the 20-question eval set.
- **Checkpoint.** Compare recall, `multi_file` accuracy, and latency in `/eval` against tool-only search.

### V6 · Standardized Repository Tools (MCP)
- **Objective.** Decouple RepoLens's read-only repository tools so any MCP-compatible client or agent can reuse them.
- **Exercise.** Expose `list_repo_files`, `search_repo_file`, and `read_repo_file` over an MCP server (`MCPServerStdio` / `MCPServerSse`) and connect RepoLens via the Agents SDK MCP client.
- **Checkpoint.** Verify identical answers and citations on the smoke eval set over MCP.

### V7 · Tracing & Evaluation (Arize Phoenix / OpenTelemetry)
- **Objective.** Upgrade from one-line local JSON logs (`observability.py`) to full distributed span trees and eval dashboards.
- **Exercise.** Register an OpenAI Agents SDK `TracingProcessor` / OpenTelemetry exporter pointing at a local Arize Phoenix instance.
- **Checkpoint.** Inspect a multi-turn or multi-agent failure trace in Phoenix and link it back to the `X-Request-ID`.

### V8 · Low-Level Inference Optimization (`llama.cpp`)
- **Objective.** Understand KV-cache, context length, batch size, and GPU offload tradeoffs beneath Ollama.
- **Exercise.** Run `qwen3:4b-instruct` (or equivalent GGUF) via `llama.cpp` server with its OpenAI-compatible endpoint and benchmark TTFT and tokens/sec in `/compare`.

### V9 · Quantization Benchmarks
- **Objective.** Measure memory footprint vs. answer/citation quality across quantizations (`Q4_K_M`, `Q5_K_M`, `Q8_0`).
- **Exercise.** Run the same 20-question eval set across two quantizations and archive both runs in `docs/eval_runs/`.

### V10 · Task-Specific Fine-Tuning (LoRA)
- **Objective.** Isolate a measurable failure mode (e.g., strict `blob/` citation formatting or `__init__.py` export hops) and test whether LoRA fine-tuning beats prompting alone.
- **Checkpoint.** Only attempt after isolating a repeatable gap on `/eval` and compare fine-tuned vs. base model in `Before vs. After`.
