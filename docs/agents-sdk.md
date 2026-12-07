# OpenAI Agents SDK in RepoLens

RepoLens uses the **OpenAI Agents SDK** (`openai-agents`) in [`backend/app/agents/repo_agent.py`](../backend/app/agents/repo_agent.py) to connect FastAPI to local or cloud OpenAI-compatible inference.

## Current utilization (Phase 0 baseline, Phase 1 repo service ready)

Right now, RepoLens uses only the minimal core (~10–15% of the SDK) to prove end-to-end plumbing, while Phase 1's GitHub REST API functions (`fetch_repo_tree`, `fetch_repo_file` in [`backend/app/services/github.py`](../backend/app/services/github.py)) are built and tested as plain Python functions ready to be wrapped as `@function_tool`s in Phase 2:

- **`Agent`**: Single agent (`name="RepoLens"`) with a static `instructions` string.
- **`OpenAIChatCompletionsModel`**: Adapts an `AsyncOpenAI` client pointing to local Ollama (`http://localhost:11434/v1`, `qwen3:4b-instruct`).
- **`Runner.run(..., max_turns=1)`**: Executes a single-turn completion and returns `result.final_output`.
- **`set_tracing_disabled(True)`**: Disables SDK tracing for local-only runs.

## Capabilities to unlock across Phases 1–6

| SDK Capability | What it enables | RepoLens Roadmap Phase |
| --- | --- | --- |
| `@function_tool` + higher `max_turns` | Typed Python functions (`list_tree`, `read_file`) with auto-generated JSON schemas and multi-turn tool-calling loops | Phase 2 · Let the agent choose tools |
| `Runner.run_streamed()` | Real-time token deltas and tool-call events (`RunItemStreamEvent`) for Server-Sent Events (SSE) | Phase 3 · Make the app usable |
| `output_type` | Validated Pydantic structured outputs (e.g., answer + `{ path, start_line, end_line }` citations) | Phase 2–3 · Grounded answers |
| `RunContextWrapper` | Dependency injection of `httpx.AsyncClient`, `owner/repo`, and pinned commit SHA into tools without prompt bloat | Phase 2–3 · Scoped repo tools |
| Sessions (`SQLiteSession`) | Persistent multi-turn conversation memory across API calls | Phase 3 · Persisted turns |
| `handoffs` & `agent.as_tool()` | Multi-agent routing or specialist sub-agents (e.g., code search vs. diff analysis) | V2+ experiments |
| `input_guardrails` / `output_guardrails` | Parallel/pre/post checks for prompt injection in untrusted repo files or citation verification | Phase 6 · Practice operating the app |
| `TracingProcessor` | Custom local or Arize Phoenix spans for LLM calls, tool executions, and latency | Follow-up experiments |
| `mcp_servers` | Connecting external Model Context Protocol (MCP) servers directly to an `Agent` | Follow-up experiments |
