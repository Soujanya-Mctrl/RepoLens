import { type ApiExchange } from "../lib/api";

export type WorkbenchMode = "chat" | "health" | "repo-tree" | "repo-file" | "repo-chat";

interface RequestFlowDiagramProps {
  mode: WorkbenchMode;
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

function getNodesForMode(
  mode: WorkbenchMode,
  isSending: boolean,
  latest: ApiExchange | null,
): { nodes: FlowNode[]; caption: string } {
  const matchesMode =
    latest !== null &&
    (((mode === "chat" || mode === "repo-chat") &&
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

  if (mode === "repo-chat") {
    let fastapiTone: NodeTone = "idle";
    let sdkTone: NodeTone = "idle";
    let backendTone: NodeTone = "idle";
    let caption =
      "Agent chooses list_repo_files / read_repo_file against the pinned commit and synthesizes a cited answer.";

    if (isSending) {
      fastapiTone = "ok";
      sdkTone = "active";
      backendTone = "active";
      caption = "Multi-turn agent loop running — Qwen3 is calling GitHub tools and reasoning...";
    } else if (networkError) {
      fastapiTone = "error";
      sdkTone = "dim";
      backendTone = "dim";
      caption = "Network error — FastAPI at :8000 is unreachable.";
    } else if (status === 422 || status === 404 || status === 429) {
      fastapiTone = "warn";
      sdkTone = "dim";
      backendTone = "dim";
      caption = `Stopped at FastAPI (${status}) before launching the tool-calling agent.`;
    } else if (status === 503) {
      fastapiTone = "ok";
      sdkTone = "ok";
      backendTone = "error";
      caption = "Stopped at Ollama (503) — FastAPI is healthy, but local inference is unavailable.";
    } else if (status === 200) {
      fastapiTone = "ok";
      sdkTone = "ok";
      backendTone = "ok";
      caption = "200 OK — agent completed tool calls and returned a grounded answer.";
    }

    return {
      nodes: [
        { id: "browser", title: "Browser", sub: "Vite :5173", tone: isSending || status === 200 ? "ok" : "idle" },
        { id: "fastapi", title: "FastAPI", sub: "Pin commit", tone: fastapiTone },
        { id: "sdk", title: "Agents SDK", sub: "Tool loop", tone: sdkTone },
        { id: "backend", title: "Ollama + GH", sub: "Qwen3 + Files", tone: backendTone },
      ],
      caption,
    };
  }

  // chat mode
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

export function RequestFlowDiagram({
  mode,
  isSending,
  latest,
  onOpenArchitecture,
}: RequestFlowDiagramProps) {
  const { nodes, caption } = getNodesForMode(mode, isSending, latest);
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
        <svg
          viewBox={`0 0 ${viewWidth} 122`}
          role="img"
          aria-label={caption}
        >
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

                <g className="flow-node" data-tone={node.tone}>
                  <rect x={x} y={18} width={boxWidth} height={76} rx="2" />
                  <text
                    x={x + boxWidth / 2}
                    y={50}
                    textAnchor="middle"
                    className="svg-title"
                  >
                    {node.title}
                  </text>
                  <text
                    x={x + boxWidth / 2}
                    y={72}
                    textAnchor="middle"
                    className="svg-sub"
                  >
                    {node.sub}
                  </text>
                </g>
              </g>
            );
          })}
        </svg>
      </div>

      <p className="flow-caption">{caption}</p>
    </section>
  );
}
