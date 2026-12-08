# OpenAI Agents SDK in RepoLens

RepoLens uses the **OpenAI Agents SDK** (`openai-agents`) in [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py) to connect FastAPI to local or cloud OpenAI-compatible inference.

## Current utilization (Phases 0–4 complete)

RepoLens now uses ~75–80% of the core `openai-agents` primitives across [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py), [`backend/app/services/evaluator.py`](../backend/app/services/evaluator.py), and [`backend/app/main.py`](../backend/app/main.py):

- **`Agent` & `OpenAIChatCompletionsModel`**: General chat (`create_agent`), 5 repo-tool architectures (`create_repo_agents_by_architecture`), and an evaluation judge (`RepoLens-Judge`), runnable against local Ollama or cloud Groq (`provider: "ollama" | "groq"`).
- **`@function_tool` + `RunContextWrapper[RepoContext]`**: Read-only tools (`list_repo_files`, `search_repo_file`, `read_repo_file`) scoped to a pinned `commit_sha`.
- **Multi-Agent Orchestration**: `single_agent`, `plan_execute` (Planner → Executor), `agents_as_tools` (`Agent.as_tool()`), `handoffs` (`Agent(handoffs=[...])` + `handoff_description`), and `hitl` (Human-in-the-Loop pause/edit/resume).
- **`Runner.run()`, `Runner.run_streamed()` & `Usage`**: Multi-turn execution (`max_turns` knob, `MaxTurnsExceeded`), `ToolCallItem` / `ToolCallOutputItem` trace extraction, `AgentUpdatedStreamEvent` handoff tracking, live SSE streaming, `ttft_ms`, and `result.context_wrapper.usage` token metrics.
- **`output_type` (Structured Outputs)**: `Agent(output_type=JudgeVerdict)` in [`evaluator.py`](../backend/app/services/evaluator.py) with a JSON-parse fallback for smaller local models.
- **`RunConfig` & `ModelSettings`**: Runtime `temperature` knob, live `instructions` override via `agent.clone(...)`, and conversation `history` injection from SQLite sessions.

## Remaining capabilities to unlock (Phases 5–6)

| SDK Capability | What it enables | RepoLens Roadmap Phase |
| --- | --- | --- |
| Sessions (`SQLiteSession`) | Native SDK session adapter (currently using custom SQLite tables in `sessions.py`) | Optional refactor |
| `handoffs` & `agent.as_tool()` | Deeper multi-agent experiments (V2–V4) | V2+ experiments |
| `input_guardrails` / `output_guardrails` | Parallel/pre/post checks for prompt injection in untrusted repo files or citation verification | Phase 6 · Practice operating the app |
| `RunHooks` / `TracingProcessor` | Per-turn LLM vs. tool timing hooks and Arize Phoenix spans | Follow-up experiments |
| `mcp_servers` | Connecting external Model Context Protocol (MCP) servers directly to an `Agent` | Follow-up experiments |
