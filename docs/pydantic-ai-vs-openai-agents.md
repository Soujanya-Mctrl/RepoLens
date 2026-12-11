# Pydantic AI vs. OpenAI Agents SDK in RepoLens

RepoLens implements **both** the **OpenAI Agents SDK** (`engine="openai_agents"`) and **Pydantic AI** (`engine="pydantic_ai"`) behind the exact same API, GitHub tool layer, and `/eval` benchmark contract so you can compare them empirically.

---

## 1. What Is Pydantic AI?

**Pydantic AI** (`pydantic-ai`) is a Python agent framework built by the Pydantic team. Its core idea is to bring **FastAPI-style static type safety and Pydantic validation** to LLM agents:

- **Typed Dependencies (`deps_type` + `RunContext[T]`):** You declare a dataclass/model (in RepoLens, `RepoDeps` in [`backend/app/agents/pydantic_repo_agent.py`](../backend/app/agents/pydantic_repo_agent.py)) and inject it into every `@agent.tool` via `ctx: RunContext[RepoDeps]`. Type checkers (`mypy` / `pyright`) verify tool access at edit time.
- **Structured Outputs (`output_type`) + Automatic Retries:** Instead of relying solely on a provider's native `response_format=json_schema`, Pydantic AI supports:
  - `ToolOutput(InvestigationPlan)` — extracts structured output via a synthetic final-result tool call (works even when tools are attached on endpoints that reject `response_format` + `tools`).
  - `PromptedOutput(InvestigationPlan)` — embeds the JSON schema in the prompt and validates the response with Pydantic.
  - **`retries=N`:** If the model returns invalid JSON or misses a required field, Pydantic AI catches the `ValidationError`, sends the exact error back to the LLM, and retries automatically.
- **Model-Agnostic Adapters:** Native model wrappers (`OpenAIChatModel` + `OpenAIProvider`, Anthropic, Gemini, Groq, etc.) with unified `usage` accounting and `UsageLimits(request_limit=...)`.
- **Built-in Deterministic Testing:** Ships with `TestModel`, `FunctionModel`, and `agent.override(...)` so you can test tool loops and `InvestigationPlan` parsing without calling a live LLM.

---

## 2. Pydantic AI vs. OpenAI Agents SDK (Side-by-Side)

| Dimension | OpenAI Agents SDK (`repo_agent.py`) | Pydantic AI (`pydantic_repo_agent.py`) |
| --- | --- | --- |
| **Runtime loop** | `Runner.run()` / `Runner.run_streamed()` | `agent.run()` / `agent.run_stream()` |
| **Dependency injection** | `RunContextWrapper[RepoContext]` + closures | Typed `deps_type=RepoDeps` + `RunContext[RepoDeps]` |
| **Structured output (`InvestigationPlan`)** | `output_type=InvestigationPlan` sends `response_format=json_schema` | `ToolOutput(InvestigationPlan)` → `PromptedOutput(InvestigationPlan)` → `str` |
| **Ollama + tools behavior** | Ollama returns `400 - Cannot use response_format or json_schema with tools`, forcing fallback to `output_type=None` (plain text) | `ToolOutput` / `PromptedOutput` avoids `response_format` and still validates `InvestigationPlan` with `retries=2` |
| **Turn / request budget** | `max_turns` (`MaxTurnsExceeded`) | `UsageLimits(request_limit=...)` (`UsageLimitExceeded`) |
| **Guardrails & hooks** | Built-in `@input_guardrail`, `@output_guardrail`, `RunHooks` | Dynamic `@agent.instructions`, `@agent.output_validator` (`ModelRetry` on missing citations or unopened file mentions), + `log_trace` |
| **Multi-agent patterns** | Native `agent.as_tool()` and `handoffs=[...]` | Composition via `deps` / nested `agent.run()` calls |
| **Unit testing** | Mock `Runner.run` / `AsyncOpenAI` | Native `TestModel`, `FunctionModel`, `agent.override()` |

---

## 3. Pros & Cons

### OpenAI Agents SDK
**Pros:**
- First-class multi-agent primitives out of the box (`agents_as_tools`, `handoffs`, `RunHooks`).
- Built-in `@input_guardrail` and `@output_guardrail` tripwires.
- Clean SSE event stream (`raw_response_event`, `run_item_stream_event`) via `Runner.run_streamed()`.

**Cons:**
- Tightly coupled to OpenAI's API semantics; local Ollama servers reject `output_type` (`json_schema`) whenever `tools` are attached.
- Less built-in validation-retry ergonomics when a small model returns slightly malformed JSON.
- Requires manual mocking in tests (`TestModel` equivalent is not built in).

### Pydantic AI
**Pros:**
- Strongest **structured output reliability** (`ToolOutput` / `PromptedOutput` + `ValidationError` auto-retry), especially valuable on small/local models like `qwen3:4b-instruct`.
- End-to-end static type safety (`deps_type`, `output_type`, `RunContext[RepoDeps]`).
- Built-in `TestModel` and `FunctionModel` make deterministic CI tests fast and clean.
- Truly model-agnostic across OpenAI, Ollama, Groq, Anthropic, and Gemini.

**Cons:**
- Fewer out-of-the-box multi-agent orchestration primitives (`handoffs`, `RunHooks` tripwires) compared to OpenAI Agents SDK — you wire those patterns yourself.
- Validation retries add extra LLM round-trips (higher latency) when a weak 4B model repeatedly struggles with a schema.

---

## 4. When to Use Which

- **Choose OpenAI Agents SDK when:**
  - You want built-in **multi-agent orchestration** (`agents_as_tools`, `handoffs`), `RunHooks` lifecycle telemetry, or `@input_guardrail` / `@output_guardrail` tripwires.
  - Your target model/provider natively supports `response_format=json_schema` alongside tools (e.g., OpenAI GPT models).
- **Choose Pydantic AI when:**
  - **Schema-valid structured outputs** (`InvestigationPlan`, extraction, classification) matter most, especially on **local models (Ollama)** or mixed providers where `response_format` + `tools` fails.
  - You want strict **type-checked dependency injection** (`deps_type`) and **deterministic unit tests** (`TestModel` / `FunctionModel`).

---

## 5. How to Compare Them Live in RepoLens

1. **Side-by-Side Comparison Board (`/compare`):**
   - Select **OpenAI vs Pydantic AI**, **output_type (true vs false)**, or **ModelRetry (true vs false)**, pick a provider (`ollama` or `groq`) and architecture (`single_agent` or `plan_execute`), and run the same prompt side by side.
   - Note: `ModelRetry` in `@agent.output_validator` (`_validate_grounded_citations`) checks both that read files have GitHub citation URLs and that any file paths mentioned in the answer (outside negative-existence statements) were actually opened via `read_repo_file` / `search_repo_file`—catching pretraining-memory hallucinations even when other files were cited.
2. **Full 20-Question Benchmark (`/eval` → `Before vs. After`):**
   - Run `click_20q.json` once with `engine=openai_agents` and once with `engine=pydantic_ai`, then compare **Factual Score**, **Citation Score**, and **Avg / P95 Latency**.
3. **Architecture Diagram (`/architecture`):**
   - Inspect the **OpenAI Agents SDK vs. Pydantic AI** diagram for a node-by-node breakdown.
