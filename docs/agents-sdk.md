# OpenAI Agents SDK in RepoLens

RepoLens uses the **OpenAI Agents SDK** (`openai-agents`) in [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py) to connect FastAPI to local or cloud OpenAI-compatible inference.

## Current utilization (Phase 0–2 complete + Phase 3 streaming)

RepoLens now uses the core tool-calling, context, configuration, and streaming primitives of `openai-agents` in [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py):

- **`Agent` & `OpenAIChatCompletionsModel`**: Both a general chat agent (`create_agent`) and a tool-enabled repo agent (`create_repo_agent`) backed by local Ollama (`qwen3:4b-instruct`).
- **`@function_tool` + `RunContextWrapper[RepoContext]`**: Read-only tools (`list_repo_files`, `search_repo_file`, `read_repo_file`) scoped to a pinned `commit_sha` without leaking client/repo plumbing into prompts.
- **`Runner.run()` & `Runner.run_streamed()`**: Multi-turn execution (`max_turns` knob, `MaxTurnsExceeded` handling), `ToolCallItem` / `ToolCallOutputItem` trace extraction, and live SSE streaming (`RawResponsesStreamEvent`, `RunItemStreamEvent`) via `POST /api/chat/stream`.
- **`RunConfig` & `ModelSettings`**: Runtime `temperature` knob and live `instructions` override via `agent.clone(...)`.
- **`set_tracing_disabled(True)`**: Disables cloud tracing for local-only runs.

## Remaining capabilities to unlock (Phases 3–6)

| SDK Capability | What it enables | RepoLens Roadmap Phase |
| --- | --- | --- |
| `output_type` | Validated Pydantic structured outputs (e.g., answer + `{ path, start_line, end_line }` citations) | Phase 3+ · Structured citations |
| Sessions (`SQLiteSession`) | Persistent multi-turn conversation memory across API calls | Phase 3 · Persisted turns |
| `handoffs` & `agent.as_tool()` | Multi-agent routing or specialist sub-agents (e.g., code search vs. diff analysis) | V2+ experiments |
| `input_guardrails` / `output_guardrails` | Parallel/pre/post checks for prompt injection in untrusted repo files or citation verification | Phase 6 · Practice operating the app |
| `TracingProcessor` | Custom local or Arize Phoenix spans for LLM calls, tool executions, and latency | Follow-up experiments |
| `mcp_servers` | Connecting external Model Context Protocol (MCP) servers directly to an `Agent` | Follow-up experiments |
