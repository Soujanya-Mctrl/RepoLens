import { useEffect, useRef, useState } from "react";
import { RequestFlowDiagram } from "../../components/RequestFlowDiagram";
import {
  type ApiExchange,
  apiOrigin,
  executeChat,
  executeHealthCheck,
  executeRepoRequest,
} from "../../lib/api";

interface PresetExperiment {
  id: string;
  title: string;
  expected: string;
  pipeline: string;
  description: string;
  mode: "chat" | "health" | "repo-tree" | "repo-file";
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
];

type ResponseView = "readable" | "raw";

function getStatusTone(exchange: ApiExchange): "ok" | "warn" | "error" {
  if (exchange.ok) return "ok";
  if (exchange.status === 422) return "warn";
  return "error";
}

interface ReadableExplanation {
  headline: string;
  body: string;
  hint?: string;
  githubUrl?: string;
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
    const answer = (exchange.body as { answer?: unknown }).answer;
    if (typeof answer === "string") {
      return {
        headline: "Agent answer",
        body: answer,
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
  const [isSending, setIsSending] = useState(false);
  const [latest, setLatest] = useState<ApiExchange | null>(null);
  const [history, setHistory] = useState<ApiExchange[]>([]);
  const [responseView, setResponseView] = useState<ResponseView>("readable");
  const [copiedCurl, setCopiedCurl] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const activePreset = presets.find((p) => p.id === selectedPresetId) ?? null;
  const mode = activePreset?.mode ?? "chat";
  const isHealthMode = mode === "health";
  const isRepoMode = mode === "repo-tree" || mode === "repo-file";

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  function selectPreset(preset: PresetExperiment) {
    setSelectedPresetId(preset.id);
    if (preset.mode === "chat") {
      setMessage(preset.message);
    }
  }

  async function runRequest() {
    if (isSending) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsSending(true);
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
    } else {
      result = await executeChat(message, controller.signal);
    }

    if (abortRef.current === controller) {
      abortRef.current = null;
    }
    setIsSending(false);
    setLatest(result);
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
      command = `curl -i -X POST ${apiOrigin}/api/chat -H "Content-Type: application/json" -d ${JSON.stringify(
        JSON.stringify({ message }),
      )}`;
    }
    void navigator.clipboard?.writeText(command).then(() => {
      setCopiedCurl(true);
      window.setTimeout(() => setCopiedCurl(false), 1800);
    });
  }

  const trimmedEmpty = mode === "chat" && message.trim().length === 0;
  const overLimit = mode === "chat" && message.length > 4000;
  const payloadPreview =
    message.length > 240
      ? JSON.stringify({ message: `${message.slice(0, 120)}... (${message.length} chars)` }, null, 2)
      : JSON.stringify({ message }, null, 2);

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
                {mode === "health"
                  ? "GET /api/health"
                  : mode === "repo-tree"
                    ? "GET /api/repos/tree"
                    : mode === "repo-file"
                      ? "GET /api/repos/file"
                      : "POST /api/chat"}
                {activePreset ? ` · ${activePreset.expected}` : " · Custom"}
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

            {mode === "chat" && (
              <div className="composer-field">
                <div className="composer-meta">
                  <label htmlFor="prompt-input">Message</label>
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
                    if (selectedPresetId !== "custom") {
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

              {mode === "chat" && (
                <button
                  className="btn-secondary"
                  type="button"
                  disabled={isSending}
                  onClick={() => {
                    setSelectedPresetId("custom");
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

              {mode === "chat" && (
                <span className="shortcut-hint">Ctrl+Enter to send</span>
              )}
            </div>

            {mode === "chat" && (
              <details className="payload-preview">
                <summary>Request JSON body</summary>
                <pre>
                  <code>{payloadPreview}</code>
                </pre>
              </details>
            )}
          </section>

          <RequestFlowDiagram
            mode={mode}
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
              <p className="objective">
                Dispatching request to <code>{apiOrigin}</code>. The first Qwen3
                response may take a few seconds while Ollama loads the model.
              </p>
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
