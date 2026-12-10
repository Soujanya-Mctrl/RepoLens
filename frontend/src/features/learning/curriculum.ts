interface Phase {
  id: string;
  title: string;
  objective: string;
  exercises: ReadonlyArray<readonly [title: string, directions: string]>;
  checkpoint: string;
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

export const experiments = [
  ["V2", "Structured Outputs & Pydantic AI", "SDK output_type, typed dependencies, and schema validation"],
  ["V3", "CrewAI", "Multi-agent code analysis"],
  ["V4", "LangGraph", "Stateful execution graphs"],
  ["V5", "RAG", "Semantic code retrieval"],
  ["V6", "MCP", "Standardized repository tools"],
  ["V7", "Arize Phoenix", "Tracing and evaluation"],
  ["V8", "llama.cpp", "Low-level inference optimization"],
  ["V9", "Quantization", "Memory versus answer-quality benchmarks"],
  ["V10", "LoRA", "Task-specific fine-tuning"],
] as const;
