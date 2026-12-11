# OpenAI Agents SDK in RepoLens

RepoLens uses the **OpenAI Agents SDK** (`openai-agents`) in [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py) as its primary agent runtime, alongside a **Pydantic AI** parity engine in [`backend/app/agents/pydantic_repo_agent.py`](../backend/app/agents/pydantic_repo_agent.py) (see [Pydantic AI vs. OpenAI Agents SDK](pydantic-ai-vs-openai-agents.md)).

## Current utilization (V1 Phases 0–6 + V2 complete)

RepoLens uses ~90% of the core `openai-agents` primitives across [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py), [`backend/app/observability.py`](../backend/app/observability.py), [`backend/app/services/evaluator.py`](../backend/app/services/evaluator.py), and [`backend/app/main.py`](../backend/app/main.py):

- **`Agent` & `OpenAIChatCompletionsModel`**: General chat (`create_agent`), 5 repo-tool architectures (`create_repo_agents_by_architecture`), `RepoLens-PlanReviser`, `RepoLens-EvalAnalyzer`, and `RepoLens-Judge`, runnable against local Ollama or cloud Groq (`provider: "ollama" | "groq"`).
- **`@function_tool` + `RunContextWrapper[RepoContext]`**: Read-only tools (`list_repo_files`, `search_repo_file`, `read_repo_file`) scoped to a pinned `commit_sha`, with `<untrusted_repo_content>` wrapping and path-traversal checks.
- **Multi-Agent Orchestration**: `single_agent`, `plan_execute` (Planner → Executor), `agents_as_tools` (`Agent.as_tool()`), `handoffs` (`Agent(handoffs=[...])` + `handoff_description`), and `hitl` (Human-in-the-Loop pause, manual edit, prompt-based revision, and re-run).
- **`Runner.run()`, `Runner.run_streamed()` & `Usage`**: Multi-turn execution (`max_turns` knob, `MaxTurnsExceeded`), `ToolCallItem` / `ToolCallOutputItem` trace extraction, `AgentUpdatedStreamEvent` handoff tracking, live SSE streaming, `ttft_ms`, and `result.context_wrapper.usage` token metrics.
- **`output_type` (Structured Outputs) + Fallback**: `InvestigationPlan` on `RepoLens-Planner` and `RepoLens-PlanReviser`, `EvalAnalysisReport` on `/api/eval/runs/{id}/analyze`, and `JudgeVerdict` in [`evaluator.py`](../backend/app/services/evaluator.py) — with automatic `output_type=None` fallback when local Ollama rejects `json_schema` alongside tools.
- **`@input_guardrail` & `@output_guardrail`**: `repo_input_guardrail` (prompt length + injection screening) and `repo_output_guardrail` (secret-token leak check) returning HTTP `400` or SSE `error` events.
- **`RunHooks` & Correlated Tracing**: `RepoLensRunHooks` in [`observability.py`](../backend/app/observability.py) (`on_agent_start`/`end`, `on_tool_start`/`end`) emitting one-line JSON traces correlated by `X-Request-ID`.
- **`RunConfig` & `ModelSettings`**: Runtime `temperature` knob, live `instructions` override via `agent.clone(...)`, and conversation `history` injection from SQLite sessions.

## Remaining capabilities to unlock (V4–V7)

| SDK Capability | What it enables | RepoLens Roadmap Phase |
| --- | --- | --- |
| Sessions (`SQLiteSession`) | Native SDK session adapter (currently using custom SQLite tables in `sessions.py`) | V4 · Stateful execution / optional refactor |
| `mcp_servers` | Connecting external Model Context Protocol (MCP) servers directly to an `Agent` | V6 · Standardized Tools via MCP |
| `TracingProcessor` | Exporting SDK spans to Arize Phoenix / OpenTelemetry | V7 · Arize Phoenix & OpenTelemetry |
