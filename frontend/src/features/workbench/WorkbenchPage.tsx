import { useEffect, useRef, useState } from "react";
import { RequestFlowDiagram, type WorkbenchMode } from "../../components/RequestFlowDiagram";
import {
  type AgentEngine,
  type ApiExchange,
  type ChatStreamEvent,
  type ToolArchitecture,
  apiOrigin,
  executeChat,
  executeChatStream,
  executeHealthCheck,
  executeRepoRequest,
  reviseInvestigationPlan,
} from "../../lib/api";

interface PresetExperiment {
  id: string;
  title: string;
  expected: string;
  pipeline: string;
  description: string;
  mode: WorkbenchMode;
  architecture?: ToolArchitecture;
  message: string;
}

const presets: PresetExperiment[] = [
  {
    id: "asgi",
    title: "Ask the AI agent",
    expected: "POST /api/chat · 200",
    pipeline: "Browser -> FastAPI (validate) -> Agents SDK -> Ollama (qwen3:4b-instruct)",
    description:
      "Normal prompt from the README. Sends a question to your local Qwen3 model and returns its answer.",
    mode: "chat",
    message: "Explain ASGI in one sentence.",
  },
  {
    id: "agent-loop",
    title: "Compare agent vs LLM",
    expected: "POST /api/chat · 200",
    pipeline: "Browser -> FastAPI (validate) -> Agents SDK -> Ollama (qwen3:4b-instruct)",
    description:
      "Asks a multi-part engineering question so you can observe response formatting and model latency.",
    mode: "chat",
    message:
      "What is the difference between a single-turn LLM call and an agent loop? Answer in 3 bullet points.",
  },
  {
    id: "blank",
    title: "Test blank input",
    expected: "POST /api/chat · 422",
    pipeline: "Browser -> FastAPI (.strip() check) -> Rejected before Ollama",
    description:
      "Intentionally sends only spaces. FastAPI rejects it with HTTP 422 before calling the AI model.",
    mode: "chat",
    message: "   ",
  },
  {
    id: "too-long",
    title: "Test >4000 char limit",
    expected: "POST /api/chat · 422",
    pipeline: "Browser -> Pydantic StringConstraints(max_length=4000) -> Rejected",
    description:
      "Intentionally sends 4001 characters to verify schema length limits return HTTP 422.",
    mode: "chat",
    message: "x".repeat(4001),
  },
  {
    id: "health",
    title: "Check server health",
    expected: "GET /api/health · 200",
    pipeline: "Browser -> FastAPI /api/health (does not call Ollama)",
    description:
      "Verifies FastAPI is alive. Stays 200 OK even when Ollama is stopped and chat returns 503.",
    mode: "health",
    message: "",
  },
  {
    id: "repo-tree",
    title: "List GitHub repo files",
    expected: "GET /api/repos/tree · 200",
    pipeline: "Browser -> FastAPI -> GitHub REST API (resolve default branch -> commit SHA -> tree)",
    description:
      "Phase 1: Resolves a public repo's default branch to a pinned commit SHA and lists its files.",
    mode: "repo-tree",
    message: "",
  },
  {
    id: "repo-file",
    title: "Read GitHub file",
    expected: "GET /api/repos/file · 200",
    pipeline: "Browser -> FastAPI -> GitHub REST API (pinned commit -> UTF-8 decode + permalink)",
    description:
      "Phase 1: Fetches a file at a pinned commit SHA and builds the exact github.com source link.",
    mode: "repo-file",
    message: "",
  },
  {
    id: "repo-chat",
    title: "Ask about a GitHub repo",
    expected: "Phase 2 · Tools · 200",
    pipeline: "Browser -> FastAPI (pin commit) -> Agents SDK (list + search + read) -> Ollama",
    description:
      "Phase 2: Lets the agent choose read-only GitHub tools, search & read files, and cite pinned source links.",
    mode: "repo-chat",
    architecture: "single_agent",
    message: "What build backend and Python version does pyproject.toml specify?",
  },
  {
    id: "repo-plan-execute",
    title: "Plan -> Execute (2-stage)",
    expected: "V2 · Planner + Executor · 200",
    pipeline: "Browser -> FastAPI -> Stage 1 (RepoLens-Planner) -> Stage 2 (RepoLens-Executor)",
    description:
      "V2: Separates path discovery (Planner with output_type / fallback) from file reading and citation synthesis (Executor).",
    mode: "repo-chat",
    architecture: "plan_execute",
    message:
      "Where is @click.command defined and what class in core.py does it instantiate by default?",
  },
];

type ResponseView = "readable" | "raw";

function getStatusTone(exchange: ApiExchange): "ok" | "warn" | "error" {
  if (exchange.ok) return "ok";
  if (exchange.status === 422) return "warn";
  return "error";
}

interface ToolCallTrace {
  name: string;
  arguments: string;
  output_preview: string;
  output?: string;
}

interface ReadableExplanation {
  headline: string;
  body: string;
  hint?: string;
  githubUrl?: string;
  plan?: string;
  awaitingApproval?: boolean;
  toolCalls?: ToolCallTrace[];
  citations?: string[];
}

function getReadableExplanation(exchange: ApiExchange): ReadableExplanation {
  if (exchange.networkError) {
    return {
      headline: "FastAPI unreachable",
      body: exchange.networkError,
      hint: "Start the backend with: uv run --locked uvicorn app.main:app --reload --port 8000",
    };
  }

  if (exchange.endpoint === "/api/health" && exchange.ok) {
    return {
      headline: "Backend is healthy",
      body: "FastAPI responded to GET /api/health without calling Ollama.",
    };
  }

  if (
    exchange.endpoint === "/api/repos/tree" &&
    exchange.ok &&
    typeof exchange.body === "object" &&
    exchange.body !== null
  ) {
    const data = exchange.body as {
      owner?: string;
      repo?: string;
      commit_sha?: string;
      default_branch?: string;
      truncated?: boolean;
      entries?: Array<{ path: string; type: string }>;
      github_url?: string;
    };
    const preview = (data.entries ?? [])
      .slice(0, 25)
      .map((entry) => `${entry.type === "tree" ? "[dir]" : "[file]"} ${entry.path}`)
      .join("\n");
    return {
      headline: `${data.owner}/${data.repo} @ ${(data.commit_sha ?? "").slice(0, 10)}`,
      body: preview || "(empty tree)",
      hint: `${data.entries?.length ?? 0} entries · truncated=${String(Boolean(data.truncated))}${data.default_branch ? ` · default_branch=${data.default_branch}` : ""}`,
      githubUrl: data.github_url,
    };
  }

  if (
    exchange.endpoint === "/api/repos/file" &&
    exchange.ok &&
    typeof exchange.body === "object" &&
    exchange.body !== null
  ) {
    const data = exchange.body as {
      path?: string;
      commit_sha?: string;
      size?: number;
      content?: string;
      github_url?: string;
    };
    return {
      headline: `${data.path} @ ${(data.commit_sha ?? "").slice(0, 10)}`,
      body: data.content ?? "",
      hint: `${data.size ?? 0} bytes · UTF-8`,
      githubUrl: data.github_url,
    };
  }

  if (exchange.ok && typeof exchange.body === "object" && exchange.body !== null) {
    const data = exchange.body as {
      answer?: unknown;
      commit_sha?: unknown;
      plan?: unknown;
      awaiting_approval?: unknown;
      tool_calls?: unknown;
      citations?: unknown;
    };
    if (typeof data.answer === "string") {
      const plan = typeof data.plan === "string" && data.plan.trim() ? data.plan.trim() : undefined;
      const awaitingApproval = Boolean(data.awaiting_approval);
      const toolCalls = Array.isArray(data.tool_calls)
        ? (data.tool_calls as ToolCallTrace[])
        : [];
      const citations = Array.isArray(data.citations)
        ? data.citations.filter((c): c is string => typeof c === "string")
        : [];
      const shaHint =
        typeof data.commit_sha === "string" && data.commit_sha
          ? `Pinned commit: ${data.commit_sha.slice(0, 10)} · ${toolCalls.length} tool call(s)`
          : undefined;
      return {
        headline: awaitingApproval ? "Human approval required" : "Agent answer",
        body: data.answer,
        hint: shaHint,
        plan,
        awaitingApproval,
        toolCalls,
        citations,
      };
    }
  }

  if (exchange.status === 404 || exchange.status === 429 || exchange.status === 502) {
    let detailText = `HTTP ${exchange.status}`;
    if (typeof exchange.body === "object" && exchange.body !== null && "detail" in exchange.body) {
      const detail = (exchange.body as { detail: unknown }).detail;
      if (typeof detail === "string") detailText = detail;
    }
    if (exchange.status === 404 && detailText === "Not Found") {
      return {
        headline: "Backend route not loaded (404)",
        body: `FastAPI does not have ${exchange.endpoint} registered in the running process.`,
        hint: "Restart uvicorn in backend/ (`uv run --locked uvicorn app.main:app --reload --port 8000`) to load the Phase 1 endpoints.",
      };
    }
    return {
      headline:
        exchange.status === 404
          ? "Not found on GitHub (404)"
          : exchange.status === 429
            ? "GitHub rate limit (429)"
            : "Upstream error (502)",
      body: detailText,
      hint:
        exchange.status === 404
          ? "Verify the repo is public and spelled owner/repo (private repos require GITHUB_TOKEN in backend/.env)."
          : undefined,
    };
  }

  if (exchange.status === 422) {
    let detailText = "Request failed FastAPI / Pydantic validation.";
    if (typeof exchange.body === "object" && exchange.body !== null && "detail" in exchange.body) {
      const detail = (exchange.body as { detail: unknown }).detail;
      detailText =
        typeof detail === "string" ? detail : JSON.stringify(detail, null, 2);
    }
    return {
      headline: "Validation rejected (422)",
      body: detailText,
      hint: "FastAPI rejected this payload before invoking the agent or Ollama.",
    };
  }

  if (exchange.status === 503) {
    let detailText = "Local inference unavailable.";
    if (typeof exchange.body === "object" && exchange.body !== null && "detail" in exchange.body) {
      const detail = (exchange.body as { detail: unknown }).detail;
      if (typeof detail === "string") detailText = detail;
    }
    return {
      headline: "Inference unavailable (503)",
      body: detailText,
      hint: "FastAPI is still healthy, but Ollama is down or the configured model is not pulled. Check `ollama list`.",
    };
  }

  return {
    headline: `Unexpected response (${exchange.status ?? "unknown"})`,
    body: exchange.rawText || "Empty response body.",
  };
}

interface WorkbenchPageProps {
  onNavigate: (path: string) => void;
}

export function WorkbenchPage({ onNavigate }: WorkbenchPageProps) {
  const [selectedPresetId, setSelectedPresetId] = useState<string>(presets[0].id);
  const [message, setMessage] = useState<string>(presets[0].message);
  const [repoSlug, setRepoSlug] = useState<string>("pallets/click");
  const [filePath, setFilePath] = useState<string>("README.md");
  const [commitSha, setCommitSha] = useState<string>("");
  const [architecture, setArchitecture] = useState<ToolArchitecture>("single_agent");
  const [engine, setEngine] = useState<AgentEngine>("openai_agents");
  const [maxTurns, setMaxTurns] = useState<number>(6);
  const [temperature, setTemperature] = useState<number>(0.2);
  const [maxFileLines, setMaxFileLines] = useState<number>(200);
  const [structuredOutput, setStructuredOutput] = useState<boolean>(true);
  const [customInstructions, setCustomInstructions] = useState<string>("");
  const [streamLive, setStreamLive] = useState<boolean>(true);
  const [liveAnswer, setLiveAnswer] = useState<string>("");
  const [livePlan, setLivePlan] = useState<string>("");
  const [draftApprovedPlan, setDraftApprovedPlan] = useState<string>("");
  const [planRevisionPrompt, setPlanRevisionPrompt] = useState<string>("");
  const [isRevisingPlan, setIsRevisingPlan] = useState<boolean>(false);
  const [planRevisionError, setPlanRevisionError] = useState<string>("");
  const [liveTools, setLiveTools] = useState<
    Array<{ index: number; name: string; arguments: string; output_preview?: string; output?: string }>
  >([]);
  const [liveCitations, setLiveCitations] = useState<string[]>([]);
  const [liveCommitSha, setLiveCommitSha] = useState<string>("");
  const [liveAgent, setLiveAgent] = useState<string>("");
  const [isSending, setIsSending] = useState(false);
  const [latest, setLatest] = useState<ApiExchange | null>(null);
  const [history, setHistory] = useState<ApiExchange[]>([]);
  const [responseView, setResponseView] = useState<ResponseView>("readable");
  const [copiedCurl, setCopiedCurl] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const activePreset = presets.find((p) => p.id === selectedPresetId) ?? null;
  const mode: WorkbenchMode = activePreset?.mode ?? "chat";
  const isChatLike = mode === "chat" || mode === "repo-chat";
  const isRepoMode = mode === "repo-tree" || mode === "repo-file" || mode === "repo-chat";

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  function selectPreset(preset: PresetExperiment) {
    setSelectedPresetId(preset.id);
    if (preset.architecture) {
      setArchitecture(preset.architecture);
    }
    if (preset.mode === "chat" || preset.mode === "repo-chat") {
      setMessage(preset.message);
    }
  }

  function resetKnobs() {
    setArchitecture("single_agent");
    setMaxTurns(6);
    setTemperature(0.2);
    setMaxFileLines(200);
    setCustomInstructions("");
  }

  async function handleRevisePlan() {
    const planText = (draftApprovedPlan || livePlan).trim();
    const instruction = planRevisionPrompt.trim();
    if (!planText || !instruction || isRevisingPlan) return;
    setIsRevisingPlan(true);
    setPlanRevisionError("");
    const res = await reviseInvestigationPlan({
      message: message.trim() || "Investigate this repository",
      current_plan: planText,
      instruction,
      structured_output: structuredOutput,
    });
    setIsRevisingPlan(false);
    if (!res.ok) {
      setPlanRevisionError(res.detail);
    } else if (res.plan) {
      setDraftApprovedPlan(res.plan);
      setPlanRevisionPrompt("");
    }
  }

  async function runRequest(approvedPlanOverride?: string) {
    if (isSending) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsSending(true);
    setLiveAnswer("");
    setLivePlan("");
    if (!approvedPlanOverride) {
      setDraftApprovedPlan("");
    }
    setLiveTools([]);
    setLiveCitations([]);
    setLiveCommitSha("");
    setLiveAgent("");

    let result: ApiExchange;
    if (mode === "health") {
      result = await executeHealthCheck(controller.signal);
    } else if (mode === "repo-tree") {
      result = await executeRepoRequest(
        "/api/repos/tree",
        { repo: repoSlug, commit: commitSha },
        controller.signal,
      );
      if (
        result.ok &&
        typeof result.body === "object" &&
        result.body !== null &&
        "commit_sha" in result.body &&
        typeof (result.body as { commit_sha?: unknown }).commit_sha === "string"
      ) {
        setCommitSha((result.body as { commit_sha: string }).commit_sha);
      }
    } else if (mode === "repo-file") {
      result = await executeRepoRequest(
        "/api/repos/file",
        { repo: repoSlug, path: filePath, commit: commitSha },
        controller.signal,
      );
    } else if (streamLive) {
      const handleStreamEvent = (ev: ChatStreamEvent) => {
        if (ev.event === "status") {
          if (ev.data.commit_sha) setLiveCommitSha(ev.data.commit_sha);
          if (ev.data.agent) setLiveAgent(ev.data.agent);
        } else if (ev.event === "plan") {
          setLivePlan(ev.data.plan);
          setDraftApprovedPlan(ev.data.plan);
        } else if (ev.event === "tool_call") {
          setLiveTools((prev) => [
            ...prev,
            {
              index: ev.data.index,
              name: ev.data.name,
              arguments: ev.data.arguments,
            },
          ]);
        } else if (ev.event === "tool_output") {
          setLiveTools((prev) =>
            prev.map((item) =>
              item.index === ev.data.index
                ? { ...item, output_preview: ev.data.output_preview, output: ev.data.output }
                : item,
            ),
          );
          if (ev.data.citations) {
            setLiveCitations(ev.data.citations);
          }
        } else if (ev.event === "text_delta") {
          setLiveAnswer((prev) => prev + ev.data.delta);
        }
      };

      result = await executeChatStream(
        message,
        {
          repo: mode === "repo-chat" ? repoSlug : undefined,
          commit: mode === "repo-chat" ? commitSha : undefined,
          architecture: mode === "repo-chat" ? architecture : undefined,
          engine: mode === "repo-chat" ? engine : undefined,
          approved_plan: mode === "repo-chat" ? approvedPlanOverride : undefined,
          max_turns: maxTurns,
          temperature,
          max_file_lines: mode === "repo-chat" ? maxFileLines : undefined,
          instructions: customInstructions || undefined,
          structured_output: mode === "repo-chat" ? structuredOutput : undefined,
        },
        handleStreamEvent,
        controller.signal,
      );
    } else {
      result = await executeChat(
        message,
        {
          repo: mode === "repo-chat" ? repoSlug : undefined,
          commit: mode === "repo-chat" ? commitSha : undefined,
          architecture: mode === "repo-chat" ? architecture : undefined,
          engine: mode === "repo-chat" ? engine : undefined,
          approved_plan: mode === "repo-chat" ? approvedPlanOverride : undefined,
          max_turns: maxTurns,
          temperature,
          max_file_lines: mode === "repo-chat" ? maxFileLines : undefined,
          instructions: customInstructions || undefined,
          structured_output: mode === "repo-chat" ? structuredOutput : undefined,
        },
        controller.signal,
      );
    }

    if (abortRef.current === controller) {
      abortRef.current = null;
    }
    setIsSending(false);
    setLatest(result);
    if (
      result.ok &&
      typeof result.body === "object" &&
      result.body !== null &&
      "awaiting_approval" in result.body &&
      (result.body as { awaiting_approval?: unknown }).awaiting_approval &&
      "plan" in result.body &&
      typeof (result.body as { plan?: unknown }).plan === "string"
    ) {
      setDraftApprovedPlan((result.body as { plan: string }).plan);
    }
    setHistory((prev) => [result, ...prev].slice(0, 12));
  }

  function handleAbort() {
    abortRef.current?.abort();
  }

  function handleCopyCurl() {
    let command: string;
    if (mode === "health") {
      command = `curl -i ${apiOrigin}/api/health`;
    } else if (mode === "repo-tree") {
      const q = new URLSearchParams({ repo: repoSlug.trim() });
      if (commitSha.trim()) q.set("commit", commitSha.trim());
      command = `curl -i "${apiOrigin}/api/repos/tree?${q.toString()}"`;
    } else if (mode === "repo-file") {
      const q = new URLSearchParams({ repo: repoSlug.trim(), path: filePath.trim() });
      if (commitSha.trim()) q.set("commit", commitSha.trim());
      command = `curl -i "${apiOrigin}/api/repos/file?${q.toString()}"`;
    } else {
      const bodyObj: Record<string, unknown> = {
        message,
        temperature,
        max_turns: maxTurns,
      };
      if (mode === "repo-chat") {
        bodyObj.repo = repoSlug.trim();
        if (commitSha.trim()) bodyObj.commit = commitSha.trim();
        bodyObj.architecture = architecture;
        bodyObj.max_file_lines = maxFileLines;
      }
      if (customInstructions.trim()) {
        bodyObj.instructions = customInstructions.trim();
      }
      command = `curl -i -X POST ${apiOrigin}/api/chat -H "Content-Type: application/json" -d ${JSON.stringify(
        JSON.stringify(bodyObj),
      )}`;
    }
    void navigator.clipboard?.writeText(command).then(() => {
      setCopiedCurl(true);
      window.setTimeout(() => setCopiedCurl(false), 1800);
    });
  }

  const trimmedEmpty = isChatLike && message.trim().length === 0;
  const overLimit = isChatLike && message.length > 4000;
  const previewPayload: Record<string, unknown> = {
    message:
      message.length > 240
        ? `${message.slice(0, 120)}... (${message.length} chars)`
        : message,
    temperature,
    max_turns: maxTurns,
  };
  if (mode === "repo-chat") {
    previewPayload.repo = repoSlug.trim();
    if (commitSha.trim()) previewPayload.commit = commitSha.trim();
    previewPayload.architecture = architecture;
    previewPayload.max_file_lines = maxFileLines;
  }
  if (customInstructions.trim()) {
    previewPayload.instructions = customInstructions.trim();
  }
  const payloadPreview = JSON.stringify(previewPayload, null, 2);

  const readable = latest ? getReadableExplanation(latest) : null;

  return (
    <main className="frame">
      <div className="intro">
        <h1>API &amp; Agent Workbench</h1>
        <p>
          Test the local AI agent, server health, and GitHub repo reader—with
          plain-English explanations alongside live HTTP &amp; JSON details.
        </p>
      </div>

      <div className="roadmap">
        <nav className="phases" aria-label="Preset experiments">
          <h2>Experiments</h2>
          <ol>
            {presets.map((preset, index) => (
              <li key={preset.id}>
                <button
                  type="button"
                  aria-current={preset.id === selectedPresetId ? "step" : undefined}
                  onClick={() => selectPreset(preset)}
                >
                  <span className="phase-number" aria-hidden="true">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <span>
                    {preset.title}
                    <span className="preset-expected">{preset.expected}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>

          <label className="phase-select">
            Experiment preset
            <select
              value={selectedPresetId}
              onChange={(event) => {
                const chosen = presets.find((p) => p.id === event.target.value);
                if (chosen) selectPreset(chosen);
              }}
            >
              {presets.map((preset, index) => (
                <option key={preset.id} value={preset.id}>
                  {index + 1}. {preset.title} ({preset.expected})
                </option>
              ))}
            </select>
          </label>

          <div className="contract-box" aria-label="API contract">
            <h3>API Contract</h3>
            <dl>
              <div>
                <dt>POST /api/chat</dt>
                <dd>{"{ message: 1..4000 } -> { answer }"}</dd>
              </div>
              <div>
                <dt>GET /api/health</dt>
                <dd>{"-> { status: \"healthy\" }"}</dd>
              </div>
              <div>
                <dt>GET /api/repos/tree</dt>
                <dd>{"?repo=owner/repo -> pinned tree"}</dd>
              </div>
              <div>
                <dt>GET /api/repos/file</dt>
                <dd>{"?repo=&path= -> UTF-8 + permalink"}</dd>
              </div>
              <div>
                <dt>HTTP Statuses</dt>
                <dd>200 OK · 404 Missing · 422 Invalid · 429 Rate limit · 503 Ollama down</dd>
              </div>
            </dl>
          </div>
        </nav>

        <div className="lessons">
          <section className="lesson" aria-labelledby="composer-title">
            <div className="lesson-heading">
              <p className="lesson-position">
                {activePreset
                  ? activePreset.expected
                  : mode === "health"
                    ? "GET /api/health · Custom"
                    : mode === "repo-tree"
                      ? "GET /api/repos/tree · Custom"
                      : mode === "repo-file"
                        ? "GET /api/repos/file · Custom"
                        : "POST /api/chat · Custom"}
              </p>
              <h2 id="composer-title">
                {activePreset ? activePreset.title : "Custom prompt"}
              </h2>
              <p className="objective">
                {activePreset
                  ? activePreset.description
                  : "Send a custom message string to the FastAPI chat endpoint."}
              </p>
              <p className="pipeline-strip">
                <strong>Pipeline:</strong>{" "}
                <code>
                  {activePreset
                    ? activePreset.pipeline
                    : "Browser -> FastAPI (validate) -> Agents SDK -> Ollama (qwen3:4b-instruct)"}
                </code>
              </p>
            </div>

            {isRepoMode && (
              <div className="repo-inputs">
                <label>
                  Repository (owner/repo or GitHub URL)
                  <input
                    type="text"
                    value={repoSlug}
                    onChange={(e) => setRepoSlug(e.target.value)}
                    placeholder="pallets/click"
                  />
                </label>
                {mode === "repo-file" && (
                  <label>
                    File path
                    <input
                      type="text"
                      value={filePath}
                      onChange={(e) => setFilePath(e.target.value)}
                      placeholder="README.md"
                    />
                  </label>
                )}
                <label>
                  Pinned commit SHA (optional — auto-resolves default branch)
                  <input
                    type="text"
                    value={commitSha}
                    onChange={(e) => setCommitSha(e.target.value)}
                    placeholder="Leave blank to resolve HEAD commit"
                  />
                </label>
              </div>
            )}

            {isChatLike && (
              <div className="composer-field">
                <div className="composer-meta">
                  <label htmlFor="prompt-input">
                    {mode === "repo-chat" ? "Question about this repository" : "Message"}
                  </label>
                  <span
                    className={
                      overLimit || trimmedEmpty ? "char-count warn" : "char-count"
                    }
                  >
                    {message.length} / 4000 chars
                  </span>
                </div>
                <textarea
                  id="prompt-input"
                  rows={4}
                  value={message}
                  placeholder="Ask RepoLens a question, or test empty / >4000 char inputs..."
                  onChange={(event) => {
                    setMessage(event.target.value);
                    if (selectedPresetId !== "custom" && mode !== "repo-chat") {
                      setSelectedPresetId("custom");
                    }
                  }}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                      event.preventDefault();
                      void runRequest();
                    }
                  }}
                />
                {(trimmedEmpty || overLimit) && (
                  <p className="validation-hint" role="note">
                    {trimmedEmpty
                      ? "Message is blank after trimming — sending it will trigger HTTP 422 from FastAPI."
                      : "Message exceeds 4000 characters — sending it will trigger HTTP 422 from Pydantic."}
                  </p>
                )}
              </div>
            )}

            {isChatLike && (
              <div className="knobs-panel" aria-label="Experiment knobs">
                <div className="knobs-header">
                  <h3>Experiment knobs</h3>
                  <div className="knobs-header-actions">
                    <label className="stream-toggle">
                      <input
                        type="checkbox"
                        checked={streamLive}
                        onChange={(e) => setStreamLive(e.target.checked)}
                      />
                      Stream live (SSE)
                    </label>
                    <button type="button" className="knobs-reset" onClick={resetKnobs}>
                      Reset defaults
                    </button>
                  </div>
                </div>
                <div className="knobs-grid">
                  <label className="knob-item">
                    <span>
                      Temperature <strong>{temperature.toFixed(1)}</strong>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.1}
                      value={temperature}
                      onChange={(e) => setTemperature(Number(e.target.value))}
                    />
                  </label>

                  {mode === "repo-chat" && (
                    <>
                      <label className="knob-item knob-full">
                        <span>
                          Tool-calling architecture <strong>{architecture}</strong>
                        </span>
                        <select
                          className="knob-select"
                          value={architecture}
                          onChange={(e) =>
                            setArchitecture(e.target.value as ToolArchitecture)
                          }
                        >
                          <option value="single_agent">
                            Single Agent (1 loop, 3 tools)
                          </option>
                          <option value="plan_execute">
                            Plan -&gt; Execute (2-stage pipeline)
                          </option>
                          <option value="agents_as_tools">
                            Coordinator + Sub-Agents (as_tool)
                          </option>
                          <option value="handoffs">
                            Router + Specialist Handoffs
                          </option>
                          <option value="hitl">
                            Human-in-the-Loop (Planner -&gt; Human Gate -&gt; Executor)
                          </option>
                        </select>
                      </label>

                      <label className="knob-item knob-full">
                        <span>
                          Agent engine <strong>{engine}</strong>
                        </span>
                        <select
                          className="knob-select"
                          value={engine}
                          onChange={(e) => setEngine(e.target.value as AgentEngine)}
                        >
                          <option value="openai_agents">
                            OpenAI Agents SDK (default)
                          </option>
                          <option value="pydantic_ai">
                            Pydantic AI (V2 Phase 03 · deps_type + retry)
                          </option>
                        </select>
                      </label>

                      {(architecture === "plan_execute" || architecture === "hitl") && (
                        <label className="stream-toggle knob-full">
                          <input
                            type="checkbox"
                            checked={structuredOutput}
                            onChange={(e) => setStructuredOutput(e.target.checked)}
                          />
                          Structured planner output (output_type)
                        </label>
                      )}

                      <label className="knob-item">
                        <span>
                          Max turns <strong>{maxTurns}</strong>
                        </span>
                        <input
                          type="range"
                          min={1}
                          max={12}
                          step={1}
                          value={maxTurns}
                          onChange={(e) => setMaxTurns(Number(e.target.value))}
                        />
                      </label>

                      <label className="knob-item">
                        <span>
                          Max file lines <strong>{maxFileLines}</strong>
                        </span>
                        <input
                          type="range"
                          min={50}
                          max={400}
                          step={50}
                          value={maxFileLines}
                          onChange={(e) => setMaxFileLines(Number(e.target.value))}
                        />
                      </label>
                    </>
                  )}
                </div>

                <details className="payload-preview">
                  <summary>System instructions override (optional)</summary>
                  <textarea
                    className="instructions-input"
                    rows={2}
                    value={customInstructions}
                    onChange={(e) => setCustomInstructions(e.target.value)}
                    placeholder="Leave blank to use default RepoLens instructions..."
                  />
                </details>
              </div>
            )}

            <div className="composer-actions">
              <button
                className="btn-primary"
                type="button"
                disabled={isSending}
                onClick={() => void runRequest()}
              >
                {isSending
                  ? "Sending..."
                  : mode === "health"
                    ? "Run GET /api/health"
                    : mode === "repo-tree"
                      ? "Run GET /api/repos/tree"
                      : mode === "repo-file"
                        ? "Run GET /api/repos/file"
                        : "Send POST /api/chat"}
              </button>

              {isSending && (
                <button className="btn-secondary" type="button" onClick={handleAbort}>
                  Abort
                </button>
              )}

              {isChatLike && (
                <button
                  className="btn-secondary"
                  type="button"
                  disabled={isSending}
                  onClick={() => {
                    if (mode !== "repo-chat") setSelectedPresetId("custom");
                    setMessage("");
                  }}
                >
                  Clear
                </button>
              )}

              <button
                className="btn-secondary"
                type="button"
                onClick={handleCopyCurl}
              >
                {copiedCurl ? "Copied curl" : "Copy curl"}
              </button>

              {isChatLike && (
                <span className="shortcut-hint">Ctrl+Enter to send</span>
              )}
            </div>

            {isChatLike && (
              <details className="payload-preview">
                <summary>Request JSON body</summary>
                <pre>
                  <code>{payloadPreview}</code>
                </pre>
              </details>
            )}
          </section>

          {mode === "repo-chat" &&
            (architecture === "plan_execute" || architecture === "hitl") && (
              <section
                className="lesson response-panel"
                aria-labelledby="planner-section-title"
              >
                <div className="flow-header">
                  <div>
                    <p className="lesson-position">
                      Stage 1 · RepoLens-Planner (
                      {architecture === "plan_execute"
                        ? "Auto-approve ON"
                        : "Manual approval gate"}
                      )
                    </p>
                    <h2 id="planner-section-title" className="response-heading">
                      Investigation Plan
                    </h2>
                  </div>
                  <label className="stream-toggle">
                    <input
                      type="checkbox"
                      checked={architecture === "plan_execute"}
                      onChange={(e) =>
                        setArchitecture(e.target.checked ? "plan_execute" : "hitl")
                      }
                    />
                    Auto-approve &amp; execute
                  </label>
                </div>

                {readable?.awaitingApproval && (
                  <div className="checkpoint" data-tone="warn" style={{ marginTop: "0.85rem" }}>
                    <h3>Human approval required</h3>
                    <p>
                      Review or edit the Stage 1 plan below, then click{" "}
                      <strong>Approve &amp; Execute Plan</strong> to run Stage 2.
                    </p>
                  </div>
                )}

                <textarea
                  className="instructions-input"
                  rows={6}
                  style={{ marginTop: "0.85rem" }}
                  placeholder={
                    isSending
                      ? "Generating Stage 1 investigation plan..."
                      : "Send a prompt above to generate Stage 1's plan, or type/edit a plan to execute directly..."
                  }
                  value={draftApprovedPlan || livePlan}
                  onChange={(e) => setDraftApprovedPlan(e.target.value)}
                />

                <div className="knobs-panel" style={{ marginTop: "0.75rem" }}>
                  <div className="knobs-header" style={{ marginBottom: "0.45rem" }}>
                    <h3>Edit investigation plan with prompt</h3>
                  </div>
                  <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                    <input
                      type="text"
                      className="knob-select"
                      style={{ flex: "1 1 16rem" }}
                      placeholder="e.g. Also inspect src/click/__init__.py and cite line numbers..."
                      value={planRevisionPrompt}
                      onChange={(e) => setPlanRevisionPrompt(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleRevisePlan();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={
                        isRevisingPlan ||
                        isSending ||
                        !(draftApprovedPlan || livePlan).trim() ||
                        !planRevisionPrompt.trim()
                      }
                      onClick={() => void handleRevisePlan()}
                    >
                      {isRevisingPlan ? "Revising..." : "Revise Plan"}
                    </button>
                  </div>
                  {planRevisionError && (
                    <p className="tree-meta" style={{ marginTop: "0.4rem", color: "#ff6b6b" }}>
                      {planRevisionError}
                    </p>
                  )}
                </div>

                <div className="composer-actions">
                  {readable?.awaitingApproval ? (
                    <>
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={isSending || !draftApprovedPlan.trim()}
                        onClick={() => void runRequest(draftApprovedPlan)}
                      >
                        Approve &amp; Execute Plan
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={isSending}
                        onClick={() => {
                          setDraftApprovedPlan("");
                          setLatest(null);
                        }}
                      >
                        Reject / Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={isSending || !draftApprovedPlan.trim()}
                      onClick={() => void runRequest(draftApprovedPlan)}
                    >
                      Re-run Stage 2 with Edited Plan
                    </button>
                  )}
                </div>
              </section>
            )}

          <RequestFlowDiagram
            mode={mode}
            architecture={architecture}
            activeAgent={liveAgent}
            isSending={isSending}
            latest={latest}
            onOpenArchitecture={() => onNavigate("/architecture")}
          />

          <section className="lesson response-panel" aria-labelledby="response-title">
            <div className="response-header">
              <div>
                <p className="lesson-position">Response</p>
                <h2 id="response-title" className="response-heading">
                  {isSending
                    ? "Waiting for local model..."
                    : latest
                      ? `${latest.method} ${latest.endpoint}`
                      : "No request sent yet"}
                </h2>
              </div>

              {latest && !isSending && (
                <div className="response-meta">
                  <span
                    className="status-badge"
                    data-tone={getStatusTone(latest)}
                  >
                    {latest.status !== null
                      ? `${latest.status} ${latest.statusText}`
                      : latest.statusText}
                  </span>
                  <span className="latency">{latest.latencyMs} ms</span>
                  <span className="timestamp">{latest.timestamp}</span>
                </div>
              )}
            </div>

            {isSending && (
              <div className="live-stream-box">
                <p className="objective">
                  {streamLive && isChatLike
                    ? `Streaming live from ${apiOrigin}/api/chat/stream${liveCommitSha ? ` · commit ${liveCommitSha.slice(0, 10)}` : ""}...`
                    : `Dispatching request to ${apiOrigin}. The first Qwen3 response may take a few seconds while Ollama loads the model.`}
                </p>

                {streamLive && livePlan && (
                  <div className="trace-panel">
                    <h3>Investigation plan (Stage 1: Planner)</h3>
                    <p className="answer-body">{livePlan}</p>
                  </div>
                )}

                {streamLive && liveTools.length > 0 && (
                  <div className="trace-panel">
                    <h3>Live tool calls ({liveTools.length})</h3>
                    <ol className="trace-list">
                      {liveTools.map((call) => (
                        <li key={call.index}>
                          <div className="trace-top">
                            <strong>{call.index}. {call.name}</strong>
                            <code>{call.arguments || "{}"}</code>
                            {!call.output_preview && (
                              <span className="live-pill">running...</span>
                            )}
                          </div>
                          {call.output_preview && (
                            <p className="trace-preview">{call.output_preview}</p>
                          )}
                          {call.output && call.output.length > (call.output_preview?.length ?? 0) - 3 && (
                            <details className="payload-preview">
                              <summary>Full tool output ({call.output.length} chars)</summary>
                              <pre>
                                <code>{call.output}</code>
                              </pre>
                            </details>
                          )}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {streamLive && liveAnswer && (
                  <div className="checkpoint">
                    <h3>Generating answer...</h3>
                    <p className="answer-body">{liveAnswer}</p>
                  </div>
                )}

                {streamLive && liveCitations.length > 0 && (
                  <div className="trace-panel">
                    <h3>Sources discovered ({liveCitations.length})</h3>
                    <ul className="citation-list">
                      {liveCitations.map((url) => (
                        <li key={url}>
                          <a href={url} target="_blank" rel="noreferrer">
                            {url.replace("https://github.com/", "")}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {!isSending && !latest && (
              <p className="objective">
                Pick an experiment on the left (or edit the inputs above) and
                click the green button to see what happened in plain English
                alongside the exact HTTP status, latency, and raw JSON.
              </p>
            )}

            {!isSending && latest && readable && (
              <>
                <div className="view-tabs" role="tablist" aria-label="Response format">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={responseView === "readable"}
                    onClick={() => setResponseView("readable")}
                  >
                    Readable
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={responseView === "raw"}
                    onClick={() => setResponseView("raw")}
                  >
                    Raw JSON
                  </button>
                </div>

                {responseView === "readable" ? (
                  <>
                    <div
                      className="checkpoint"
                      data-tone={getStatusTone(latest)}
                    >
                      <h3>{readable.headline}</h3>
                      <p className="answer-body">{readable.body}</p>
                      {readable.hint && (
                        <p className="answer-hint">{readable.hint}</p>
                      )}
                      {readable.githubUrl && (
                        <a href={readable.githubUrl} target="_blank" rel="noreferrer">
                          Open exact GitHub source
                        </a>
                      )}
                    </div>

                    {readable.toolCalls && readable.toolCalls.length > 0 && (
                      <div className="trace-panel">
                        <h3>Ordered tool calls ({readable.toolCalls.length})</h3>
                        <ol className="trace-list">
                          {readable.toolCalls.map((call, index) => (
                            <li key={`${call.name}-${index}`}>
                              <div className="trace-top">
                                <strong>{index + 1}. {call.name}</strong>
                                <code>{call.arguments || "{}"}</code>
                              </div>
                              {call.output_preview && (
                                <p className="trace-preview">{call.output_preview}</p>
                              )}
                              {call.output && call.output.length > (call.output_preview?.length ?? 0) - 3 && (
                                <details className="payload-preview">
                                  <summary>Full tool output ({call.output.length} chars)</summary>
                                  <pre>
                                    <code>{call.output}</code>
                                  </pre>
                                </details>
                              )}
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}

                    {readable.citations && readable.citations.length > 0 && (
                      <div className="trace-panel">
                        <h3>Verified sources ({readable.citations.length})</h3>
                        <ul className="citation-list">
                          {readable.citations.map((url) => (
                            <li key={url}>
                              <a href={url} target="_blank" rel="noreferrer">
                                {url.replace("https://github.com/", "")}
                              </a>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <details className="payload-preview">
                      <summary>Raw JSON response</summary>
                      <pre>
                        <code>
                          {latest.body !== null
                            ? JSON.stringify(latest.body, null, 2)
                            : latest.networkError ?? "No body"}
                        </code>
                      </pre>
                    </details>
                  </>
                ) : (
                  <pre className="raw-json">
                    <code>
                      {latest.body !== null
                        ? JSON.stringify(latest.body, null, 2)
                        : latest.networkError ?? "No body"}
                    </code>
                  </pre>
                )}
              </>
            )}
          </section>

          {history.length > 0 && (
            <details className="experiments" open>
              <summary>Session history ({history.length})</summary>
              <dl>
                {history.map((item) => (
                  <div className="experiment history-row" key={item.id}>
                    <dt>
                      <button
                        type="button"
                        className="history-select"
                        onClick={() => {
                          setLatest(item);
                          if (item.method === "POST" && item.prompt !== undefined) {
                            setSelectedPresetId("custom");
                            setMessage(item.prompt);
                          }
                        }}
                      >
                        <span
                          className="status-badge inline"
                          data-tone={getStatusTone(item)}
                        >
                          {item.status ?? "ERR"}
                        </span>{" "}
                        {item.method} {item.endpoint}
                      </button>
                    </dt>
                    <dd>
                      {item.method === "GET"
                        ? `Health check · ${item.latencyMs} ms · ${item.timestamp}`
                        : `${(item.prompt ?? "").slice(0, 48) || "(empty)"}${(item.prompt ?? "").length > 48 ? "..." : ""} · ${item.latencyMs} ms`}
                    </dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
        </div>
      </div>
    </main>
  );
}
