export interface Phase {
  id: string;
  title: string;
  objective: string;
  exercises: ReadonlyArray<readonly [title: string, directions: string]>;
  checkpoint: string;
}

export interface VersionTrack {
  id: string;
  title: string;
  summary: string;
  phases: readonly Phase[];
}

export const phases: readonly Phase[] = [
  {
    id: "foundation",
    title: "Full-stack foundation",
    objective: "Trace a prompt from FastAPI through the Agents SDK to Ollama, then explain what happens when a request fails.",
    exercises: [
      ["Start the local stack", "Run Vite, FastAPI, and Ollama. Identify which process serves each part of the app."],
      ["Connect React and FastAPI", "Trace the Vite health check to GET /api/health. Find where FastAPI allows requests from the frontend origin."],
      ["Send a prompt in Swagger", "Call POST /api/chat. Follow the request from validation to the agent and the model response."],
    ],
    checkpoint: "Reproduce HTTP 200, 422, and 503. Explain why the backend can stay healthy while Ollama is unavailable.",
  },
  {
    id: "agent-engineering",
    title: "Agent engineering",
    objective: "Let one agent choose read-only GitHub tools and support its answer with the code it read.",
    exercises: [
      ["Read a public repository", "Use the GitHub REST API to list files and read a file at a pinned commit."],
      ["Expose typed tools", "Give the agent the repository functions with clear inputs and descriptions."],
      ["Inspect the tool calls", "Ask a file-specific question. Check the tool, its arguments, and the source the answer cites."],
    ],
    checkpoint: "Show a correct answer with a source link at the pinned commit, then try a question the repository cannot answer.",
  },
  {
    id: "application-engineering",
    title: "Application engineering",
    objective: "Make repository exploration a usable browser workflow with visible agent activity and recoverable history.",
    exercises: [
      ["Build the explorer and chat", "Select a repository, browse its tree, and open sources cited by an answer."],
      ["Stream activity and save sessions", "Show tool and response events as they arrive. Persist completed conversations in SQLite."],
      ["Add Groq", "Reuse the chat interface with a second server-side inference provider."],
    ],
    checkpoint: "Ask a question, watch its tool activity, open a source, and reload to recover the conversation.",
  },
  {
    id: "evaluation",
    title: "Evaluation and optimization",
    objective: "Measure whether changes improve grounded answers using a repeatable benchmark.",
    exercises: [
      ["Write 20 evaluation questions", "Record expected facts and source paths for a pinned commit, including unanswerable questions."],
      ["Measure a baseline", "Compare local and cloud runs on correctness, citation support, latency, and available token usage."],
      ["Change one variable", "Try caching or context pruning and rerun the same questions with the provider held fixed."],
    ],
    checkpoint: "Show the before-and-after scores and explain two failures using the source evidence.",
  },
  {
    id: "production",
    title: "Production deployment",
    objective: "Understand how the app behaves under shared usage and how to diagnose issues across services.",
    exercises: [
      ["Set limits", "Bound request time, tool calls, and file reads. Keep repository access read-only."],
      ["Trace a failure", "Use a request log to identify a controlled GitHub or inference failure."],
      ["Verify the hosted flow", "Deploy the UI to Vercel and API to Render when ready. Verify inference and document how hosted history persists."],
    ],
    checkpoint: "Repeat a repository question end to end and explain how you would diagnose and recover from a failed run.",
  },
];

export const versionTracks: readonly VersionTrack[] = [
  {
    id: "V1",
    title: "Core RepoLens Stack",
    summary: "Phases 01–05: FastAPI, Agents SDK tools, SSE Explorer, 20q Eval, and Guardrails/Tracing.",
    phases,
  },
  {
    id: "V2",
    title: "Structured Outputs & Pydantic AI",
    summary: "Enforce schema-valid outputs via SDK output_type and benchmark Pydantic AI.",
    phases: [
      {
        id: "v2-schemas",
        title: "Typed output schemas",
        objective: "Replace free-form planner and analyzer text with strict Pydantic models (InvestigationPlan, EvalAnalysisReport).",
        exercises: [
          ["Model InvestigationPlan", "Define target_path, search_query, and reason fields for RepoLens-Planner."],
          ["Model EvalAnalysisReport", "Group eval misses by category (network_error, agent_tool_use, dataset_scoring)."],
        ],
        checkpoint: "Verify schema validation catches malformed fields before reaching the executor or UI.",
      },
      {
        id: "v2-fallback",
        title: "Graceful local-model fallback",
        objective: "Handle local Ollama models that reject strict json_schema without breaking the user flow.",
        exercises: [
          ["Attach output_type with fallback", "Run structured Agent first, falling back to plain JSON/text if APIStatusError occurs."],
          ["Preserve HITL compatibility", "Format InvestigationPlan into Markdown bullets for the existing HITL plan editor."],
        ],
        checkpoint: "Confirm both Groq and local Ollama complete plan_execute and hitl runs cleanly.",
      },
      {
        id: "v2-pydantic-ai",
        title: "Pydantic AI parity & benchmark",
        objective: "Implement the same repo Q&A contract using Pydantic AI typed dependencies and compare in /eval.",
        exercises: [
          ["Build Pydantic AI runner", "Inject RepoContext as RunContext dependencies with the same 3 GitHub tools."],
          ["Run 20q Before vs. After", "Compare schema reliability, factual %, citation %, and latency in /eval."],
        ],
        checkpoint: "Archive the V2 comparison run in docs/eval_runs/.",
      },
    ],
  },
  {
    id: "V3",
    title: "CrewAI Multi-Agent",
    summary: "Compare role-based CrewAI workflows against agents_as_tools and handoffs.",
    phases: [
      {
        id: "v3-roles",
        title: "Role & task decomposition",
        objective: "Design Navigator, CodeAnalyst, and CitationReviewer roles with clear non-overlapping responsibilities.",
        exercises: [
          ["Define CrewAI agents", "Assign goals, backstories, and read-only repo tools per role."],
          ["Define sequential tasks", "Pass file paths from Navigator to CodeAnalyst and verify citations in Reviewer."],
        ],
        checkpoint: "Show a complete multi-file answer trace across all three CrewAI roles.",
      },
      {
        id: "v3-compare",
        title: "Compare & latency eval",
        objective: "Wire CrewAI into /api/compare and measure tool-call overhead vs. single_agent.",
        exercises: [
          ["Expose behind ToolArchitecture", "Add crewai adapter returning identical AgentRunResult metrics."],
          ["Benchmark TTFT & tokens", "Compare CrewAI vs. handoffs on the same multi-file questions."],
        ],
        checkpoint: "Document whether role separation improves multi_file accuracy enough to justify extra latency.",
      },
    ],
  },
  {
    id: "V4",
    title: "LangGraph Stateful Execution",
    summary: "Model branching, citation verification, and re-retrieval as an explicit state graph.",
    phases: [
      {
        id: "v4-graph",
        title: "Graph state & nodes",
        objective: "Represent repository investigation as typed GraphState transitions.",
        exercises: [
          ["Define GraphState", "Track question, plan, retrieved_files, citations, and attempt_count."],
          ["Build core nodes", "Implement plan, retrieve, and synthesize nodes using existing GitHub services."],
        ],
        checkpoint: "Run a single-file and multi-file query through the graph end-to-end.",
      },
      {
        id: "v4-loop",
        title: "Conditional citation re-retrieval",
        objective: "Automatically loop back to retrieve when an answer references a module without citing its file.",
        exercises: [
          ["Add verify_citations edge", "Route back to retrieve (up to 2 retries) if expected citations are missing."],
          ["Compare on q10-q14", "Test whether conditional re-retrieval fixes export/import misses."],
        ],
        checkpoint: "Show a graph trace recovering a missing __init__.py or testing.py citation.",
      },
    ],
  },
  {
    id: "V5",
    title: "Semantic Code Retrieval (RAG)",
    summary: "Compare embedding/vector search against tool-based file and tree navigation.",
    phases: [
      {
        id: "v5-index",
        title: "Chunking & embedding pipeline",
        objective: "Index a pinned commit snapshot into a local vector store with file/line metadata.",
        exercises: [
          ["Chunk source files", "Split Python/TS files by function/class or fixed line windows preserving line numbers."],
          ["Store embeddings locally", "Index chunks with commit_sha, path, and start_line metadata."],
        ],
        checkpoint: "Query the index and verify returned chunks carry exact GitHub blob line links.",
      },
      {
        id: "v5-eval",
        title: "Hybrid tool vs. RAG eval",
        objective: "Measure whether semantic search beats or complements list_repo_files + read_repo_file.",
        exercises: [
          ["Expose search_semantic tool", "Let the agent query vector chunks alongside exact file reads."],
          ["Run 20q benchmark", "Compare multi_file recall, tool count, and latency in /eval."],
        ],
        checkpoint: "Explain one case where RAG helped discovery and one case where exact grep/tree won.",
      },
    ],
  },
  {
    id: "V6",
    title: "Standardized Tools via MCP",
    summary: "Expose RepoLens's read-only GitHub tools as a reusable MCP server.",
    phases: [
      {
        id: "v6-server",
        title: "MCP server wrapper",
        objective: "Package list_repo_files, search_repo_file, and read_repo_file as standard MCP tools.",
        exercises: [
          ["Build MCP server", "Expose the 3 read-only tools with pinned repo/commit parameters."],
          ["Test via MCP inspector", "Verify tool schemas, error mapping, and <untrusted_repo_content> wrapping."],
        ],
        checkpoint: "Invoke all 3 tools from an external MCP client.",
      },
      {
        id: "v6-client",
        title: "Agents SDK MCP integration",
        objective: "Connect RepoLens's Agent to the MCP server via MCPServerStdio / MCPServerSse.",
        exercises: [
          ["Swap local tools for MCP", "Attach the MCP server to RepoLens-Tools."],
          ["Run smoke eval", "Verify identical answers and citations on q01-q05."],
        ],
        checkpoint: "Confirm zero accuracy regression when tools run over MCP.",
      },
    ],
  },
  {
    id: "V7",
    title: "Arize Phoenix & OpenTelemetry",
    summary: "Upgrade from JSON logs to full distributed span trees and trace inspection.",
    phases: [
      {
        id: "v7-otel",
        title: "OTel & TracingProcessor setup",
        objective: "Export Agents SDK and FastAPI spans to a local Arize Phoenix instance.",
        exercises: [
          ["Start Phoenix locally", "Run Phoenix collector and configure OTLP endpoint."],
          ["Register TracingProcessor", "Replace set_tracing_disabled(True) with a local Phoenix processor."],
        ],
        checkpoint: "See live agent, LLM, and tool spans appear in the Phoenix UI.",
      },
      {
        id: "v7-correlate",
        title: "Request-ID trace diagnosis",
        objective: "Correlate browser X-Request-ID headers with Phoenix span trees for debugging.",
        exercises: [
          ["Attach request_id attribute", "Tag root spans with request_id_var from observability.py."],
          ["Diagnose a controlled failure", "Trigger a timeout or guardrail block and inspect the span tree."],
        ],
        checkpoint: "Locate a failed tool span in Phoenix using only its X-Request-ID.",
      },
    ],
  },
  {
    id: "V8",
    title: "Low-Level Inference (llama.cpp)",
    summary: "Benchmark llama-server KV-cache, context sizing, and TTFT beneath Ollama.",
    phases: [
      {
        id: "v8-server",
        title: "GGUF & llama-server setup",
        objective: "Run an OpenAI-compatible llama.cpp server locally with explicit context and GPU settings.",
        exercises: [
          ["Launch llama-server", "Load Qwen3-4B-Instruct GGUF with explicit -c context and -ngl GPU layers."],
          ["Point RepoLens provider", "Route local provider requests to llama-server /v1."],
        ],
        checkpoint: "Complete a multi-tool Workbench request served by llama.cpp.",
      },
      {
        id: "v8-bench",
        title: "TTFT & throughput comparison",
        objective: "Compare llama.cpp vs. Ollama on cold/warm TTFT and tokens/sec.",
        exercises: [
          ["Run /compare benchmark", "Test identical prompts with temperature=0.0 across both servers."],
          ["Tune batch & context", "Measure how context size impacts TTFT and memory."],
        ],
        checkpoint: "Record concrete TTFT and stability tradeoffs.",
      },
    ],
  },
  {
    id: "V9",
    title: "Quantization Benchmarks",
    summary: "Measure VRAM/RAM footprint vs. tool-calling and citation accuracy.",
    phases: [
      {
        id: "v9-matrix",
        title: "Quantization test matrix",
        objective: "Evaluate Q4_K_M, Q5_K_M, and Q8_0 on the exact same 20-question eval set.",
        exercises: [
          ["Run 20q per quantization", "Keep prompts, cache, and max_file_lines fixed across runs."],
          ["Monitor memory & latency", "Record VRAM usage alongside avg/P95 latency."],
        ],
        checkpoint: "Archive all quantization runs in docs/eval_runs/.",
      },
      {
        id: "v9-analysis",
        title: "Quality vs. compression analysis",
        objective: "Identify which failure modes appear first under aggressive quantization.",
        exercises: [
          ["Compare Before vs. After", "Inspect tool-call JSON errors and citation drops between Q4 and Q8."],
        ],
        checkpoint: "Pick the optimal quantization for your hardware with evidence.",
      },
    ],
  },
  {
    id: "V10",
    title: "Task-Specific Fine-Tuning (LoRA)",
    summary: "Fix repeatable citation/tool-use failure modes with targeted LoRA fine-tuning.",
    phases: [
      {
        id: "v10-data",
        title: "Failure dataset curation",
        objective: "Build a clean training set from real /eval misses (e.g., __init__.py hops and blob/ citations).",
        exercises: [
          ["Export missed traces", "Collect tool-call trajectories and corrected answers from /eval runs."],
          ["Format chat pairs", "Validate JSON tool-call formatting and strict commit-pinned URLs."],
        ],
        checkpoint: "Curate a clean train/validation split with zero leakage from click_20q.json.",
      },
      {
        id: "v10-eval",
        title: "LoRA training & 20q verification",
        objective: "Train a LoRA adapter and prove it beats prompting alone on /eval.",
        exercises: [
          ["Train & serve adapter", "Fine-tune small model and load adapter locally."],
          ["Run 20q Before vs. After", "Verify factual/citation gains without regressing unanswerable refusal."],
        ],
        checkpoint: "Archive the base vs. LoRA comparison in docs/eval_runs/.",
      },
    ],
  },
];

export const experiments = versionTracks
  .filter((v) => v.id !== "V1")
  .map((v) => [v.id, v.title, v.summary] as const);
