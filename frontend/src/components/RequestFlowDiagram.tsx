import { type ApiExchange, type ToolArchitecture } from "../lib/api";

export type WorkbenchMode = "chat" | "health" | "repo-tree" | "repo-file" | "repo-chat";

interface RequestFlowDiagramProps {
  mode: WorkbenchMode;
  architecture?: ToolArchitecture;
  activeAgent?: string;
  isSending: boolean;
  latest: ApiExchange | null;
  onOpenArchitecture: () => void;
}

type NodeTone = "idle" | "active" | "ok" | "warn" | "error" | "dim";

interface FlowNode {
  id: string;
  title: string;
  sub: string;
  tone: NodeTone;
}

function getSimpleModeNodes(
  mode: Exclude<WorkbenchMode, "repo-chat">,
  isSending: boolean,
  latest: ApiExchange | null,
): { nodes: FlowNode[]; caption: string } {
  const matchesMode =
    latest !== null &&
    ((mode === "chat" &&
      (latest.endpoint === "/api/chat" || latest.endpoint === "/api/chat/stream")) ||
      (mode === "health" && latest.endpoint === "/api/health") ||
      (mode === "repo-tree" && latest.endpoint === "/api/repos/tree") ||
      (mode === "repo-file" && latest.endpoint === "/api/repos/file"));

  const status = matchesMode ? latest.status : null;
  const networkError = matchesMode ? Boolean(latest.networkError) : false;
  const detailText =
    matchesMode &&
    typeof latest.body === "object" &&
    latest.body !== null &&
    "detail" in latest.body &&
    typeof (latest.body as { detail?: unknown }).detail === "string"
      ? (latest.body as { detail: string }).detail
      : "";
  const isRouteMissing404 = status === 404 && detailText === "Not Found";

  if (mode === "health") {
    const fastapiTone: NodeTone = isSending
      ? "active"
      : networkError
        ? "error"
        : status === 200
          ? "ok"
          : "idle";
    return {
      nodes: [
        { id: "browser", title: "Browser", sub: "Vite :5173", tone: isSending || status === 200 ? "ok" : "idle" },
        { id: "fastapi", title: "FastAPI", sub: "GET /api/health", tone: fastapiTone },
        { id: "ollama", title: "Ollama", sub: "Not called", tone: "dim" },
      ],
      caption:
        status === 200
          ? "200 OK returned directly by FastAPI — Ollama is never contacted."
          : networkError
            ? "Network error — FastAPI at :8000 is unreachable."
            : "Health check stops at FastAPI, so it stays healthy even if Ollama is down.",
    };
  }

  if (mode === "repo-tree" || mode === "repo-file") {
    const endpointLabel = mode === "repo-tree" ? "/api/repos/tree" : "/api/repos/file";
    let fastapiTone: NodeTone = "idle";
    let githubTone: NodeTone = "idle";
    let caption = "FastAPI resolves a pinned commit SHA and fetches read-only evidence from GitHub.";

    if (isSending) {
      fastapiTone = "active";
      githubTone = "active";
      caption = "Requesting repository data from GitHub REST API...";
    } else if (networkError) {
      fastapiTone = "error";
      githubTone = "dim";
      caption = "Network error — FastAPI at :8000 is unreachable.";
    } else if (status === 422) {
      fastapiTone = "warn";
      githubTone = "dim";
      caption = "Stopped at FastAPI (422) — invalid repository slug or unsupported file.";
    } else if (isRouteMissing404) {
      fastapiTone = "error";
      githubTone = "dim";
      caption = `FastAPI returned 404 ("Not Found") — restart uvicorn so ${endpointLabel} is loaded.`;
    } else if (status === 404 || status === 429 || status === 502) {
      fastapiTone = "ok";
      githubTone = status === 404 || status === 429 ? "warn" : "error";
      caption =
        status === 404
          ? "GitHub returned 404 — repository, commit, or path not found."
          : status === 429
            ? "GitHub returned 429 — rate limit exceeded (set GITHUB_TOKEN in backend/.env)."
            : "GitHub upstream error (502).";
    } else if (status === 200) {
      fastapiTone = "ok";
      githubTone = "ok";
      caption = "200 OK — pinned commit SHA and source permalink returned from GitHub.";
    }

    return {
      nodes: [
        { id: "browser", title: "Browser", sub: "Vite :5173", tone: isSending || status === 200 ? "ok" : "idle" },
        { id: "fastapi", title: "FastAPI", sub: endpointLabel, tone: fastapiTone },
        { id: "github", title: "GitHub REST", sub: "Pinned commit", tone: githubTone },
      ],
      caption,
    };
  }

  let fastapiTone: NodeTone = "idle";
  let sdkTone: NodeTone = "idle";
  let ollamaTone: NodeTone = "idle";
  let caption = "Prompt flows from Browser -> FastAPI validation -> OpenAI Agents SDK -> Ollama.";

  if (isSending) {
    fastapiTone = "ok";
    sdkTone = "active";
    ollamaTone = "active";
    caption = "In flight — Agents SDK is waiting for local Qwen3 inference from Ollama...";
  } else if (networkError) {
    fastapiTone = "error";
    sdkTone = "dim";
    ollamaTone = "dim";
    caption = "Network error — FastAPI at :8000 is unreachable.";
  } else if (status === 422) {
    fastapiTone = "warn";
    sdkTone = "dim";
    ollamaTone = "dim";
    caption = "Stopped at FastAPI (422) — invalid message rejected before Agents SDK or Ollama.";
  } else if (status === 503) {
    fastapiTone = "ok";
    sdkTone = "ok";
    ollamaTone = "error";
    caption = "Stopped at Ollama (503) — FastAPI is healthy, but local inference is unavailable.";
  } else if (status === 200) {
    fastapiTone = "ok";
    sdkTone = "ok";
    ollamaTone = "ok";
    caption = "200 OK — full pipeline succeeded from Browser through Ollama and back.";
  }

  return {
    nodes: [
      { id: "browser", title: "Browser", sub: "Vite :5173", tone: isSending || status === 200 ? "ok" : "idle" },
      { id: "fastapi", title: "FastAPI", sub: "Validate (422)", tone: fastapiTone },
      { id: "sdk", title: "Agents SDK", sub: "repo_agent.py", tone: sdkTone },
      { id: "ollama", title: "Ollama", sub: "Qwen3 (503)", tone: ollamaTone },
    ],
    caption,
  };
}

function getRepoChatState(
  architecture: ToolArchitecture,
  activeAgent: string,
  isSending: boolean,
  latest: ApiExchange | null,
) {
  const matches =
    latest !== null &&
    (latest.endpoint === "/api/chat" || latest.endpoint === "/api/chat/stream");
  const status = matches ? latest.status : null;
  const networkError = matches ? Boolean(latest.networkError) : false;
  const awaitingApproval =
    matches &&
    typeof latest.body === "object" &&
    latest.body !== null &&
    "awaiting_approval" in latest.body &&
    Boolean((latest.body as { awaiting_approval?: unknown }).awaiting_approval);

  let entryTone: NodeTone = isSending || status === 200 ? "ok" : "idle";
  let primaryTone: NodeTone = "idle";
  let secondaryTone: NodeTone = "idle";
  let toolsTone: NodeTone = "idle";
  let gateTone: NodeTone = "idle";
  let caption = "";

  if (architecture === "single_agent") {
    caption =
      "Single Agent holds all 3 GitHub tools and loops with Ollama up to max_turns before answering.";
  } else if (architecture === "plan_execute") {
    caption =
      "Stage 1 (Planner) lists files and writes an investigation plan; Stage 2 (Executor) searches, reads, and answers.";
  } else if (architecture === "agents_as_tools") {
    caption =
      "Coordinator stays in control and invokes RepoNavigator and CodeReader as nested sub-agent tools.";
  } else if (architecture === "hitl") {
    caption =
      "Human-in-the-Loop: Planner proposes a plan and pauses at the Human Gate until you approve or edit it.";
  } else {
    caption =
      "Router classifies the question and hands off control to either RepoOverviewSpecialist or SymbolLookupSpecialist.";
  }

  if (isSending) {
    primaryTone = "active";
    secondaryTone = "active";
    toolsTone = "active";
    gateTone = "ok";
    caption = activeAgent
      ? `Running ${activeAgent} (${architecture}) — streaming tool calls & tokens...`
      : `Running ${architecture} — multi-turn tool loop in progress...`;
  } else if (networkError) {
    entryTone = "error";
    primaryTone = "dim";
    secondaryTone = "dim";
    toolsTone = "dim";
    gateTone = "dim";
    caption = "Network error — FastAPI at :8000 is unreachable.";
  } else if (status === 422 || status === 404 || status === 429) {
    entryTone = "warn";
    primaryTone = "dim";
    secondaryTone = "dim";
    toolsTone = "dim";
    gateTone = "dim";
    caption = `Stopped at FastAPI (${status}) before launching ${architecture}.`;
  } else if (status === 503) {
    entryTone = "ok";
    primaryTone = "error";
    secondaryTone = "error";
    toolsTone = "dim";
    gateTone = "dim";
    caption = "Stopped at Ollama (503) — FastAPI is healthy, but local inference is unavailable.";
  } else if (awaitingApproval) {
    entryTone = "ok";
    primaryTone = "ok";
    gateTone = "warn";
    secondaryTone = "dim";
    toolsTone = "dim";
    caption = "Paused at Human Gate — review or edit the plan below, then click Approve & Execute.";
  } else if (status === 200) {
    entryTone = "ok";
    primaryTone = "ok";
    secondaryTone = "ok";
    toolsTone = "ok";
    gateTone = "ok";
    caption = `200 OK — ${architecture} completed and returned a grounded answer.`;
  }

  return { entryTone, primaryTone, secondaryTone, toolsTone, gateTone, caption };
}

function SvgBox({
  x,
  y,
  w,
  h,
  title,
  sub,
  tone,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  sub: string;
  tone: NodeTone;
}) {
  return (
    <g className="flow-node" data-tone={tone}>
      <rect x={x} y={y} width={w} height={h} rx="2" />
      <text x={x + w / 2} y={y + h / 2 - 5} textAnchor="middle" className="svg-title">
        {title}
      </text>
      <text x={x + w / 2} y={y + h / 2 + 15} textAnchor="middle" className="svg-sub">
        {sub}
      </text>
    </g>
  );
}

export function RequestFlowDiagram({
  mode,
  architecture = "single_agent",
  activeAgent = "",
  isSending,
  latest,
  onOpenArchitecture,
}: RequestFlowDiagramProps) {
  if (mode === "repo-chat") {
    const { entryTone, primaryTone, secondaryTone, toolsTone, gateTone, caption } =
      getRepoChatState(architecture, activeAgent, isSending, latest);

    const overviewTone: NodeTone =
      activeAgent === "RepoOverviewSpecialist"
        ? "active"
        : activeAgent === "SymbolLookupSpecialist"
          ? "dim"
          : secondaryTone;
    const symbolTone: NodeTone =
      activeAgent === "SymbolLookupSpecialist"
        ? "active"
        : activeAgent === "RepoOverviewSpecialist"
          ? "dim"
          : secondaryTone;

    return (
      <section className="lesson flow-panel" aria-labelledby="flow-title">
        <div className="flow-header">
          <div>
            <p className="lesson-position">Live architecture · {architecture}</p>
            <h2 id="flow-title" className="flow-heading">
              Architecture path
            </h2>
          </div>
          <a
            href="/architecture"
            className="flow-link"
            onClick={(event) => {
              event.preventDefault();
              onOpenArchitecture();
            }}
          >
            Full diagrams -&gt;
          </a>
        </div>

        <div className="diagram-canvas compact">
          <svg viewBox="0 0 760 220" role="img" aria-label={caption}>
            <defs>
              <marker
                id="flow-arrow"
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
                id="flow-arrow-muted"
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

            {architecture === "single_agent" && (
              <>
                <line x1="158" y1="74" x2="212" y2="74" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <line x1="406" y1="54" x2="508" y2="54" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <path d="M 595 92 L 595 112 L 310 112 L 310 144" fill="none" stroke="#aeb3a6" strokeDasharray="4 4" strokeWidth="1.25" markerEnd="url(#flow-arrow-muted)" />
                <line x1="418" y1="176" x2="508" y2="176" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <text x="456" y="42" textAnchor="middle" className="svg-caption">
                  loop &lt;= max_turns
                </text>
                <text x="456" y="130" textAnchor="middle" className="svg-caption">
                  tool calls
                </text>

                <SvgBox x={16} y={40} w={140} h={68} title="FastAPI" sub="Pin commit_sha" tone={entryTone} />
                <SvgBox x={216} y={36} w={188} h={74} title="Single Agent" sub="RepoLens-Tools" tone={primaryTone} />
                <SvgBox x={512} y={20} w={228} h={68} title="Ollama Qwen3" sub="Reason & synthesize" tone={secondaryTone} />
                <SvgBox x={202} y={146} w={214} h={60} title="3 Repo Tools" sub="list · search · read" tone={toolsTone} />
                <SvgBox x={512} y={146} w={228} h={60} title="GitHub REST API" sub="Pinned SHA evidence" tone={toolsTone} />
              </>
            )}

            {architecture === "plan_execute" && (
              <>
                <line x1="154" y1="56" x2="206" y2="56" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <line x1="414" y1="56" x2="500" y2="56" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <path d="M 310 92 L 310 136" fill="none" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <line x1="414" y1="172" x2="500" y2="172" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <text x="405" y="118" textAnchor="middle" className="svg-caption">
                  Investigation Plan (paths + queries)
                </text>

                <SvgBox x={16} y={22} w={136} h={68} title="FastAPI" sub="Pin commit_sha" tone={entryTone} />
                <SvgBox x={210} y={20} w={202} h={70} title="1. Planner" sub="RepoLens-Planner" tone={primaryTone} />
                <SvgBox x={504} y={22} w={236} h={66} title="list_repo_files" sub="Discover tree paths" tone={toolsTone} />
                <SvgBox x={210} y={138} w={202} h={70} title="2. Executor" sub="RepoLens-Executor" tone={secondaryTone} />
                <SvgBox x={504} y={140} w={236} h={66} title="search + read" sub="Grounded citations" tone={toolsTone} />
              </>
            )}

            {architecture === "agents_as_tools" && (
              <>
                <line x1="150" y1="110" x2="198" y2="110" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <path d="M 382 88 L 460 54" fill="none" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <path d="M 382 132 L 460 166" fill="none" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <path d="M 462 76 L 384 104" fill="none" stroke="#aeb3a6" strokeDasharray="4 4" strokeWidth="1.2" markerEnd="url(#flow-arrow-muted)" />
                <path d="M 462 146 L 384 118" fill="none" stroke="#aeb3a6" strokeDasharray="4 4" strokeWidth="1.2" markerEnd="url(#flow-arrow-muted)" />

                <text x="422" y="50" textAnchor="middle" className="svg-caption">
                  as_tool()
                </text>
                <text x="422" y="182" textAnchor="middle" className="svg-caption">
                  as_tool()
                </text>

                <SvgBox x={16} y={76} w={132} h={68} title="FastAPI" sub="Pin commit" tone={entryTone} />
                <SvgBox x={202} y={72} w={178} h={76} title="Coordinator" sub="Synthesizes answer" tone={primaryTone} />
                <SvgBox x={464} y={20} w={276} h={68} title="RepoNavigator" sub="list_repo_files + search_repo_file" tone={secondaryTone} />
                <SvgBox x={464} y={132} w={276} h={68} title="CodeReader" sub="read_repo_file + citations" tone={toolsTone} />
              </>
            )}

            {architecture === "handoffs" && (
              <>
                <line x1="150" y1="110" x2="198" y2="110" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <path d="M 366 90 L 444 54" fill="none" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <path d="M 366 130 L 444 166" fill="none" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />

                <text x="404" y="54" textAnchor="middle" className="svg-caption">
                  handoff
                </text>
                <text x="404" y="176" textAnchor="middle" className="svg-caption">
                  handoff
                </text>

                <SvgBox x={16} y={76} w={132} h={68} title="FastAPI" sub="Pin commit" tone={entryTone} />
                <SvgBox x={202} y={72} w={162} h={76} title="Router" sub="Triage (no tools)" tone={primaryTone} />
                <SvgBox x={448} y={20} w={292} h={68} title="RepoOverviewSpecialist" sub="list_repo_files + read_repo_file" tone={overviewTone} />
                <SvgBox x={448} y={132} w={292} h={68} title="SymbolLookupSpecialist" sub="list + search + read_repo_file" tone={symbolTone} />
              </>
            )}

            {architecture === "hitl" && (
              <>
                <line x1="148" y1="56" x2="198" y2="56" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <line x1="398" y1="56" x2="480" y2="56" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <path d="M 596 92 L 596 116 L 310 116 L 310 138" fill="none" stroke="#c6ff4a" strokeDasharray="4 4" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />
                <line x1="418" y1="174" x2="496" y2="174" stroke="#c6ff4a" strokeWidth="1.5" markerEnd="url(#flow-arrow)" />

                <text x="454" y="110" textAnchor="middle" className="svg-caption">
                  approve / edit plan
                </text>

                <SvgBox x={16} y={22} w={130} h={68} title="FastAPI" sub="Pin commit" tone={entryTone} />
                <SvgBox x={202} y={20} w={194} h={70} title="1. Planner" sub="list_repo_files" tone={primaryTone} />
                <SvgBox x={484} y={20} w={256} h={70} title="Human Gate" sub="Pause: Approve or Edit" tone={gateTone} />
                <SvgBox x={202} y={140} w={214} h={68} title="2. Executor" sub="search + read" tone={secondaryTone} />
                <SvgBox x={500} y={140} w={240} h={68} title="Cited Answer" sub="Grounded response" tone={toolsTone} />
              </>
            )}
          </svg>
        </div>

        <p className="flow-caption">{caption}</p>
      </section>
    );
  }

  const { nodes, caption } = getSimpleModeNodes(mode, isSending, latest);
  const count = nodes.length;
  const viewWidth = 760;
  const boxWidth = count === 4 ? 152 : 204;
  const gap = (viewWidth - 40 - count * boxWidth) / (count - 1);

  return (
    <section className="lesson flow-panel" aria-labelledby="flow-title">
      <div className="flow-header">
        <div>
          <p className="lesson-position">Live request flow</p>
          <h2 id="flow-title" className="flow-heading">
            Architecture path
          </h2>
        </div>
        <a
          href="/architecture"
          className="flow-link"
          onClick={(event) => {
            event.preventDefault();
            onOpenArchitecture();
          }}
        >
          Full diagrams -&gt;
        </a>
      </div>

      <div className="diagram-canvas compact">
        <svg viewBox={`0 0 ${viewWidth} 122`} role="img" aria-label={caption}>
          <defs>
            <marker
              id="flow-arrow"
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
              id="flow-arrow-dim"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#36392f" />
            </marker>
          </defs>

          {nodes.map((node, index) => {
            const x = 20 + index * (boxWidth + gap);
            const nextNode = nodes[index + 1];
            const arrowDim = nextNode?.tone === "dim";

            return (
              <g key={node.id}>
                {nextNode && (
                  <line
                    x1={x + boxWidth + 2}
                    y1={56}
                    x2={x + boxWidth + gap - 4}
                    y2={56}
                    stroke={arrowDim ? "#36392f" : "#c6ff4a"}
                    strokeWidth="1.5"
                    strokeDasharray={arrowDim ? "4 4" : undefined}
                    markerEnd={
                      arrowDim ? "url(#flow-arrow-dim)" : "url(#flow-arrow)"
                    }
                  />
                )}

                <SvgBox
                  x={x}
                  y={18}
                  w={boxWidth}
                  h={76}
                  title={node.title}
                  sub={node.sub}
                  tone={node.tone}
                />
              </g>
            );
          })}
        </svg>
      </div>

      <p className="flow-caption">{caption}</p>
    </section>
  );
}
