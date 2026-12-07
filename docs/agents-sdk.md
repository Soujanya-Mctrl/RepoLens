# OpenAI Agents SDK in RepoLens

RepoLens uses the **OpenAI Agents SDK** (`openai-agents`) in [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py) to connect FastAPI to local or cloud OpenAI-compatible inference.

## Current utilization (Phases 0–3 complete)

RepoLens now uses ~65–70% of the core `openai-agents` primitives across [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py) and [`backend/app/main.py`](../backend/app/main.py):

- **`Agent` & `OpenAIChatCompletionsModel`**: General chat (`create_agent`) and 5 repo-tool architectures (`create_repo_agents_by_architecture`), runnable against either local Ollama or cloud Groq (`provider: "ollama" | "groq"`).
- **`@function_tool` + `RunContextWrapper[RepoContext]`**: Read-only tools (`list_repo_files`, `search_repo_file`, `read_repo_file`) scoped to a pinned `commit_sha`.
- **Multi-Agent Orchestration**: `single_agent`, `plan_execute` (Planner → Executor), `agents_as_tools` (`Agent.as_tool()`), `handoffs` (`Agent(handoffs=[...])` + `handoff_description`), and `hitl` (Human-in-the-Loop pause/edit/resume).
- **`Runner.run()` & `Runner.run_streamed()`**: Multi-turn execution (`max_turns` knob, `MaxTurnsExceeded`), `ToolCallItem` / `ToolCallOutputItem` trace extraction, `AgentUpdatedStreamEvent` handoff tracking, and live SSE streaming (`POST /api/chat/stream` & `POST /api/chat/compare/stream`).
- **`RunConfig` & `ModelSettings`**: Runtime `temperature` knob, live `instructions` override via `agent.clone(...)`, and conversation `history` injection from SQLite sessions.

## Remaining capabilities to unlock (Phases 3–6)

| SDK Capability | What it enables | RepoLens Roadmap Phase |
| --- | --- | --- |
| `output_type` | Validated Pydantic structured outputs (e.g., answer + `{ path, start_line, end_line }` citations) | Phase 3+ · Structured citations |
| Sessions (`SQLiteSession`) | Persistent multi-turn conversation memory across API calls | Phase 3 · Persisted turns |
| `handoffs` & `agent.as_tool()` | Multi-agent routing or specialist sub-agents (e.g., code search vs. diff analysis) | V2+ experiments |
| `input_guardrails` / `output_guardrails` | Parallel/pre/post checks for prompt injection in untrusted repo files or citation verification | Phase 6 · Practice operating the app |
| `TracingProcessor` | Custom local or Arize Phoenix spans for LLM calls, tool executions, and latency | Follow-up experiments |
| `mcp_servers` | Connecting external Model Context Protocol (MCP) servers directly to an `Agent` | Follow-up experiments |
