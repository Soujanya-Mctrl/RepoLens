import { useState } from "react";

interface DiagramNodeInfo {
  id: string;
  label: string;
  location: string;
  role: string;
  failureMode: string;
}

interface DiagramSpec {
  id: string;
  title: string;
  subtitle: string;
  summary: string;
  nodes: DiagramNodeInfo[];
}

const diagrams: DiagramSpec[] = [
  {
    id: "request-flow",
    title: "Current request flow",
    subtitle: "V1 baseline · Browser -> FastAPI -> Agents SDK -> Ollama",
    summary:
      "End-to-end path of a prompt from the Vite frontend (or curl) through FastAPI and the OpenAI Agents SDK to local Qwen3 inference.",
    nodes: [
      {
        id: "browser",
        label: "React + Vite (:5173)",
        location: "frontend/src/lib/api.ts",
        role: "Sends GET /api/health on load and POST /api/chat { message } from the Workbench.",
        failureMode:
          "If FastAPI is down or CORS rejects the origin, fetch throws a Network Error.",
      },
      {
        id: "fastapi",
        label: "FastAPI (:8000)",
        location: "backend/app/main.py",
        role: "Enforces CORS for localhost:5173, validates ChatRequest (1..4000 chars + .strip()), and dispatches to ask_agent().",
        failureMode:
          "Returns HTTP 422 on empty, whitespace-only, or >4000-char messages before touching the model.",
      },
      {
        id: "agents-sdk",
        label: "OpenAI Agents SDK",
        location: "backend/app/agents/repo_agent.py",
        role: "Wraps AsyncOpenAI in OpenAIChatCompletionsModel and executes Runner.run(agent, message, max_turns=1).",
        failureMode:
          "Propagates APIConnectionError / APIStatusError when the OpenAI-compatible server fails.",
      },
      {
        id: "ollama",
        label: "Ollama (:11434/v1)",
        location: "qwen3:4b-instruct (local)",
        role: "Runs local chat completions and returns final_output text back up the stack.",
        failureMode:
          "If Ollama is stopped or the model tag is missing, FastAPI catches the error and returns HTTP 503.",
      },
    ],
  },
  {
    id: "status-gates",
    title: "Status & failure gates",
    subtitle: "Why /api/health stays 200 while /api/chat returns 422 or 503",
    summary:
      "Each request passes through distinct boundaries. Health checks stop at FastAPI; chat requests must clear validation and local model inference.",
    nodes: [
      {
        id: "health-route",
        label: "GET /api/health",
        location: "backend/app/main.py#L44-L46",
        role: "Returns { status: 'healthy' } immediately from FastAPI without calling Ollama.",
        failureMode:
          "Only unavailable if uvicorn itself is stopped or unreachable.",
      },
      {
        id: "validation-gate",
        label: "Validation gate (422)",
        location: "backend/app/main.py#L36-L54",
        role: "Pydantic StringConstraints(min_length=1, max_length=4000) plus explicit .strip() check.",
        failureMode:
          "Rejects '', '   ', or 4001+ char strings with HTTP 422 Unprocessable Content.",
      },
      {
        id: "inference-gate",
        label: "Inference gate (503)",
        location: "backend/app/main.py#L55-L65",
        role: "Calls ask_agent() and verifies the returned answer is a non-empty string.",
        failureMode:
          "Returns HTTP 503 if Ollama is down, times out (120s), or returns an empty string.",
      },
      {
        id: "success-gate",
        label: "Chat response (200)",
        location: "backend/app/main.py#L66",
        role: "Returns ChatResponse { answer } with trimmed model output.",
        failureMode: "Only reached when FastAPI, Agents SDK, and Ollama all succeed.",
      },
    ],
  },
  {
    id: "target-roadmap",
    title: "Target agentic stack",
    subtitle: "V1–V6 roadmap · Repository tools, SSE streaming, SQLite & evals",
    summary:
      "How RepoLens evolves from a single-turn chat endpoint into a repository-grounded, measurable AI application.",
    nodes: [
      {
        id: "ui-v3",
        label: "Repo UI + SSE Stream",
        location: "Phase 3 · frontend/src",
        role: "Repository picker, file tree, live tool activity feed, and clickable source citations.",
        failureMode:
          "Stream interruption must leave UI state recoverable for the next turn.",
      },
      {
        id: "api-v3",
        label: "FastAPI + SQLite",
        location: "Phase 3 & 6 · backend/app",
        role: "Streams SSE events (text, tool_call, done, error), enforces timeouts/limits, and persists turns.",
        failureMode:
          "Provider timeouts or rate limits are surfaced cleanly in logs and UI.",
      },
      {
        id: "tools-v2",
        label: "Read-only Repo Tools",
        location: "Phase 1 & 2 · GitHub REST API",
        role: "Resolves branch -> commit SHA, lists trees, and reads files at pinned commits as typed agent tools.",
        failureMode:
          "Must handle unknown repos, truncated trees, and GitHub rate limits explicitly.",
      },
      {
        id: "providers-v4",
        label: "Ollama / Groq + Evals",
        location: "Phase 4 & 5 · Local & Cloud",
        role: "Compares local Ollama vs cloud Groq on a 20-question pinned-commit evaluation set.",
        failureMode:
          "Separates cold-start latency, tool-choice errors, and citation accuracy.",
      },
    ],
  },
  {
    id: "tool-architectures",
    title: "Tool-calling architectures",
    subtitle: "4 selectable orchestration patterns in backend/app/agents/repo_agent.py",
    summary:
      "Compare single-agent loops, two-stage plan-execute pipelines, coordinator + sub-agents (as_tool), and router handoffs on the exact same repo question.",
    nodes: [
      {
        id: "arch-single",
        label: "single_agent",
        location: "create_repo_agents_by_architecture()['single_agent']",
        role: "One Agent holds list_repo_files, search_repo_file, and read_repo_file in a single loop.",
        failureMode:
          "Lowest latency on simple lookups, but small 4B models can lose focus on multi-file tasks.",
      },
      {
        id: "arch-plan",
        label: "plan_execute",
        location: "RepoLens-Planner -> RepoLens-Executor",
        role: "Stage 1 lists files and writes a short investigation plan; Stage 2 searches, reads, and cites.",
        failureMode:
          "Adds an extra planning turn, but prevents guessing paths before checking the tree.",
      },
      {
        id: "arch-tools",
        label: "agents_as_tools",
        location: "Coordinator + navigate_repo / read_code (as_tool)",
        role: "Coordinator delegates to RepoNavigator (list + search) and CodeReader (read) sub-agents.",
        failureMode:
          "Smaller toolsets per sub-agent boost tool accuracy on 4B models, at the cost of nested LLM calls.",
      },
      {
        id: "arch-handoffs",
        label: "handoffs",
        location: "RepoLens-Router -> Overview / Symbol Specialist",
        role: "Triage router transfers control to either RepoOverviewSpecialist or SymbolLookupSpecialist.",
        failureMode:
          "Tailors instructions per task type, though an extra routing step can fail if the router answers directly.",
      },
      {
        id: "arch-hitl",
        label: "hitl",
        location: "Planner -> Human Gate -> Executor",
        role: "Planner proposes a plan and pauses (awaiting_approval=true) until the human approves or edits it.",
        failureMode:
          "Adds a human latency step, but prevents wasted tool calls or wrong-file exploration before execution.",
      },
    ],
  },
  {
    id: "pydantic-vs-openai",
    title: "OpenAI Agents SDK vs. Pydantic AI",
    subtitle: "V2 Phase 03 · Side-by-side runtime & structured output comparison",
    summary:
      "Both engines share the same FastAPI contract, GitHub cache, and Eval benchmark, but handle dependency injection, structured InvestigationPlan output, and validation retries differently.",
    nodes: [
      {
        id: "oa-runner",
        label: "OpenAI Agents SDK",
        location: "backend/app/agents/repo_agent.py",
        role: "Uses Runner.run() with RepoContext closures and native response_format=json_schema for InvestigationPlan.",
        failureMode:
          "Ollama returns HTTP 400 when json_schema is combined with tools, triggering automatic fallback to plain text (output_type=None).",
      },
      {
        id: "pa-deps",
        label: "Pydantic AI (deps_type)",
        location: "backend/app/agents/pydantic_repo_agent.py",
        role: "Injects typed RepoDeps via RunContext[RepoDeps] into @agent.tool functions with static type safety.",
        failureMode:
          "Misaligned tool signatures or missing deps fields are caught before runtime and cleanly isolated for TestModel.",
      },
      {
        id: "pa-output",
        label: "ToolOutput + Auto-Retry",
        location: "RepoLens-Pydantic-Planner (retries=2)",
        role: "Uses ToolOutput(InvestigationPlan) -> PromptedOutput fallback so ValidationError feeds back to the LLM to self-correct.",
        failureMode:
          "Retries add latency on weak models if schema errors persist, before falling back to plain text after UsageLimits.",
      },
      {
        id: "eval-parity",
        label: "Shared /eval Parity",
        location: "backend/app/services/benchmark.py",
        role: "Persists engine ('openai_agents' | 'pydantic_ai') in SQLite so Before vs. After compares accuracy, citations, and latency.",
        failureMode:
          "Always run both engines on the same commit SHA and question limit for an apples-to-apples comparison.",
      },
    ],
  },
];

export function ArchitecturePage() {
  const [activeDiagramId, setActiveDiagramId] = useState<string>(diagrams[0].id);
  const [selectedNodeId, setSelectedNodeId] = useState<string>(
    diagrams[0].nodes[0].id,
  );

  const diagram =
    diagrams.find((item) => item.id === activeDiagramId) ?? diagrams[0];
  const activeNode =
    diagram.nodes.find((node) => node.id === selectedNodeId) ?? diagram.nodes[0];

  function handleSelectDiagram(next: DiagramSpec) {
    setActiveDiagramId(next.id);
    setSelectedNodeId(next.nodes[0].id);
  }

  return (
    <main className="frame">
      <div className="intro">
        <h1>System architecture</h1>
        <p>
          Interactive diagrams of the current RepoLens stack, failure boundaries,
          and V1–V6 roadmap.
        </p>
      </div>

      <div className="roadmap">
        <nav className="phases" aria-label="Architecture diagrams">
          <h2>Diagrams</h2>
          <ol>
            {diagrams.map((item, index) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-current={item.id === diagram.id ? "step" : undefined}
                  onClick={() => handleSelectDiagram(item)}
                >
                  <span className="phase-number" aria-hidden="true">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  {item.title}
                </button>
              </li>
            ))}
          </ol>

          <label className="phase-select">
            Architecture diagram
            <select
              value={diagram.id}
              onChange={(event) => {
                const chosen = diagrams.find((d) => d.id === event.target.value);
                if (chosen) handleSelectDiagram(chosen);
              }}
            >
              {diagrams.map((item, index) => (
                <option key={item.id} value={item.id}>
                  {index + 1}. {item.title}
                </option>
              ))}
            </select>
          </label>
        </nav>

        <div className="lessons">
          <section className="lesson" aria-labelledby="diagram-title">
            <div className="lesson-heading">
              <p className="lesson-position">{diagram.subtitle}</p>
              <h2 id="diagram-title">{diagram.title}</h2>
              <p className="objective">{diagram.summary}</p>
            </div>

            <div className="diagram-canvas">
              {diagram.id === "request-flow" && (
                <svg
                  viewBox="0 0 760 210"
                  role="img"
                  aria-label="Current request flow diagram from Browser to FastAPI, Agents SDK, and Ollama"
                >
                  <defs>
                    <marker
                      id="arrow-signal"
                      viewBox="0 0 10 10"
                      refX="8"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 10 5 L 0 9 z" fill="#c6ff4a" />
                    </marker>
                    <marker
                      id="arrow-muted"
                      viewBox="0 0 10 10"
                      refX="8"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 10 5 L 0 9 z" fill="#aeb3a6" />
                    </marker>
                  </defs>

                  <line
                    x1="175"
                    y1="82"
                    x2="212"
                    y2="82"
                    stroke="#c6ff4a"
                    strokeWidth="1.5"
                    markerEnd="url(#arrow-signal)"
                  />
                  <line
                    x1="362"
                    y1="82"
                    x2="399"
                    y2="82"
                    stroke="#c6ff4a"
                    strokeWidth="1.5"
                    markerEnd="url(#arrow-signal)"
                  />
                  <line
                    x1="549"
                    y1="82"
                    x2="586"
                    y2="82"
                    stroke="#c6ff4a"
                    strokeWidth="1.5"
                    markerEnd="url(#arrow-signal)"
                  />

                  <path
                    d="M 662 128 L 662 168 L 98 168 L 98 128"
                    fill="none"
                    stroke="#aeb3a6"
                    strokeDasharray="4 4"
                    strokeWidth="1.25"
                    markerEnd="url(#arrow-muted)"
                  />
                  <text x="380" y="186" textAnchor="middle" className="svg-caption">
                    HTTP 200 {"{ answer }"} · or 422 validation · or 503 Ollama unavailable
                  </text>

                  {[
                    { id: "browser", x: 20, title: "Browser", sub: "Vite :5173" },
                    { id: "fastapi", x: 214, title: "FastAPI", sub: ":8000 /api/*" },
                    { id: "agents-sdk", x: 401, title: "Agents SDK", sub: "repo_agent.py" },
                    { id: "ollama", x: 588, title: "Ollama", sub: "Qwen3 :11434" },
                  ].map((box) => {
                    const selected = activeNode.id === box.id;
                    return (
                      <g
                        key={box.id}
                        className="svg-node"
                        data-selected={selected}
                        tabIndex={0}
                        role="button"
                        aria-label={`Inspect ${box.title}`}
                        onClick={() => setSelectedNodeId(box.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedNodeId(box.id);
                          }
                        }}
                      >
                        <rect x={box.x} y="38" width="152" height="86" rx="2" />
                        <text x={box.x + 76} y="74" textAnchor="middle" className="svg-title">
                          {box.title}
                        </text>
                        <text x={box.x + 76} y="98" textAnchor="middle" className="svg-sub">
                          {box.sub}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              )}

              {diagram.id === "status-gates" && (
                <svg
                  viewBox="0 0 760 245"
                  role="img"
                  aria-label="Status and failure gates diagram showing 200, 422, and 503 paths"
                >
                  <defs>
                    <marker
                      id="arrow-gate"
                      viewBox="0 0 10 10"
                      refX="8"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 10 5 L 0 9 z" fill="#c6ff4a" />
                    </marker>
                  </defs>

                  <line
                    x1="175"
                    y1="62"
                    x2="230"
                    y2="62"
                    stroke="#c6ff4a"
                    strokeWidth="1.5"
                    markerEnd="url(#arrow-gate)"
                  />
                  <line
                    x1="175"
                    y1="168"
                    x2="230"
                    y2="168"
                    stroke="#c6ff4a"
                    strokeWidth="1.5"
                    markerEnd="url(#arrow-gate)"
                  />
                  <line
                    x1="395"
                    y1="168"
                    x2="442"
                    y2="168"
                    stroke="#c6ff4a"
                    strokeWidth="1.5"
                    markerEnd="url(#arrow-gate)"
                  />
                  <line
                    x1="600"
                    y1="168"
                    x2="635"
                    y2="168"
                    stroke="#c6ff4a"
                    strokeWidth="1.5"
                    markerEnd="url(#arrow-gate)"
                  />

                  <text x="95" y="57" textAnchor="middle" className="svg-sub">
                    GET /api/health
                  </text>
                  <text x="95" y="163" textAnchor="middle" className="svg-sub">
                    POST /api/chat
                  </text>

                  {[
                    {
                      id: "health-route",
                      x: 235,
                      y: 24,
                      w: 195,
                      h: 74,
                      title: "200 Healthy",
                      sub: "No Ollama call",
                      tone: "ok",
                    },
                    {
                      id: "validation-gate",
                      x: 235,
                      y: 130,
                      w: 160,
                      h: 76,
                      title: "Validate (422)",
                      sub: "1..4000 & strip()",
                      tone: "warn",
                    },
                    {
                      id: "inference-gate",
                      x: 446,
                      y: 130,
                      w: 152,
                      h: 76,
                      title: "Ollama (503)",
                      sub: "ask_agent()",
                      tone: "error",
                    },
                    {
                      id: "success-gate",
                      x: 639,
                      y: 130,
                      w: 105,
                      h: 76,
                      title: "200 OK",
                      sub: "{ answer }",
                      tone: "ok",
                    },
                  ].map((box) => {
                    const selected = activeNode.id === box.id;
                    return (
                      <g
                        key={box.id}
                        className="svg-node"
                        data-selected={selected}
                        data-tone={box.tone}
                        tabIndex={0}
                        role="button"
                        aria-label={`Inspect ${box.title}`}
                        onClick={() => setSelectedNodeId(box.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedNodeId(box.id);
                          }
                        }}
                      >
                        <rect
                          x={box.x}
                          y={box.y}
                          width={box.w}
                          height={box.h}
                          rx="2"
                        />
                        <text
                          x={box.x + box.w / 2}
                          y={box.y + 34}
                          textAnchor="middle"
                          className="svg-title"
                        >
                          {box.title}
                        </text>
                        <text
                          x={box.x + box.w / 2}
                          y={box.y + 56}
                          textAnchor="middle"
                          className="svg-sub"
                        >
                          {box.sub}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              )}

              {diagram.id === "target-roadmap" && (
                <svg
                  viewBox="0 0 760 220"
                  role="img"
                  aria-label="Target RepoLens architecture across V1 to V6"
                >
                  <defs>
                    <marker
                      id="arrow-road"
                      viewBox="0 0 10 10"
                      refX="8"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 10 5 L 0 9 z" fill="#c6ff4a" />
                    </marker>
                  </defs>

                  <line
                    x1="184"
                    y1="95"
                    x2="225"
                    y2="95"
                    stroke="#c6ff4a"
                    strokeWidth="1.5"
                    markerEnd="url(#arrow-road)"
                  />
                  <line
                    x1="396"
                    y1="72"
                    x2="452"
                    y2="58"
                    stroke="#c6ff4a"
                    strokeWidth="1.5"
                    markerEnd="url(#arrow-road)"
                  />
                  <line
                    x1="396"
                    y1="118"
                    x2="452"
                    y2="138"
                    stroke="#c6ff4a"
                    strokeWidth="1.5"
                    markerEnd="url(#arrow-road)"
                  />

                  {[
                    {
                      id: "ui-v3",
                      x: 20,
                      y: 52,
                      w: 162,
                      h: 86,
                      title: "Repo UI + SSE",
                      sub: "Tree & citations",
                    },
                    {
                      id: "api-v3",
                      x: 229,
                      y: 52,
                      w: 166,
                      h: 86,
                      title: "FastAPI + SQLite",
                      sub: "Streams & limits",
                    },
                    {
                      id: "tools-v2",
                      x: 456,
                      y: 18,
                      w: 274,
                      h: 74,
                      title: "GitHub Read-Only Tools",
                      sub: "Commit SHA · Tree · File read",
                    },
                    {
                      id: "providers-v4",
                      x: 456,
                      y: 112,
                      w: 274,
                      h: 74,
                      title: "Ollama / Groq + Eval Suite",
                      sub: "20-question benchmark",
                    },
                  ].map((box) => {
                    const selected = activeNode.id === box.id;
                    return (
                      <g
                        key={box.id}
                        className="svg-node"
                        data-selected={selected}
                        tabIndex={0}
                        role="button"
                        aria-label={`Inspect ${box.title}`}
                        onClick={() => setSelectedNodeId(box.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedNodeId(box.id);
                          }
                        }}
                      >
                        <rect
                          x={box.x}
                          y={box.y}
                          width={box.w}
                          height={box.h}
                          rx="2"
                        />
                        <text
                          x={box.x + box.w / 2}
                          y={box.y + 34}
                          textAnchor="middle"
                          className="svg-title"
                        >
                          {box.title}
                        </text>
                        <text
                          x={box.x + box.w / 2}
                          y={box.y + 56}
                          textAnchor="middle"
                          className="svg-sub"
                        >
                          {box.sub}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              )}

              {diagram.id === "tool-architectures" && (
                <svg
                  viewBox="0 0 760 296"
                  role="img"
                  aria-label="Five selectable tool-calling architectures: single_agent, plan_execute, agents_as_tools, handoffs, hitl"
                >
                  {[
                    {
                      id: "arch-single",
                      y: 12,
                      title: "1. single_agent",
                      flow: "Agent -> [list, search, read]",
                    },
                    {
                      id: "arch-plan",
                      y: 68,
                      title: "2. plan_execute",
                      flow: "Planner (list) -> Executor (search, read)",
                    },
                    {
                      id: "arch-tools",
                      y: 124,
                      title: "3. agents_as_tools",
                      flow: "Coordinator -> Navigator / Reader (as_tool)",
                    },
                    {
                      id: "arch-handoffs",
                      y: 180,
                      title: "4. handoffs",
                      flow: "Router -> Overview or Symbol Specialist",
                    },
                    {
                      id: "arch-hitl",
                      y: 236,
                      title: "5. hitl",
                      flow: "Planner -> Human Gate (Approve/Edit) -> Executor",
                    },
                  ].map((row) => {
                    const selected = activeNode.id === row.id;
                    return (
                      <g
                        key={row.id}
                        className="svg-node"
                        data-selected={selected}
                        tabIndex={0}
                        role="button"
                        aria-label={`Inspect ${row.title}`}
                        onClick={() => setSelectedNodeId(row.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedNodeId(row.id);
                          }
                        }}
                      >
                        <rect x="20" y={row.y} width="720" height="46" rx="2" />
                        <text x="40" y={row.y + 28} className="svg-title">
                          {row.title}
                        </text>
                        <text x="270" y={row.y + 28} className="svg-sub">
                          {row.flow}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              )}
            </div>

            <div className="node-pills" role="list" aria-label="Diagram components">
              {diagram.nodes.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  className="node-pill"
                  aria-pressed={activeNode.id === node.id}
                  onClick={() => setSelectedNodeId(node.id)}
                >
                  {node.label}
                </button>
              ))}
            </div>

            <div className="checkpoint">
              <h3>
                {activeNode.label} · <span>{activeNode.location}</span>
              </h3>
              <p>{activeNode.role}</p>
              <p className="answer-hint">
                <strong>Failure boundary:</strong> {activeNode.failureMode}
              </p>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
