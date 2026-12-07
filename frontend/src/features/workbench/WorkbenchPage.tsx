import { useEffect, useRef, useState } from "react";
import {
  type ApiExchange,
  apiOrigin,
  executeChat,
  executeHealthCheck,
} from "../../lib/api";

interface PresetExperiment {
  id: string;
  title: string;
  expected: string;
  description: string;
  method: "POST" | "GET";
  message: string;
}

const presets: PresetExperiment[] = [
  {
    id: "asgi",
    title: "Explain ASGI",
    expected: "HTTP 200",
    description:
      "Baseline prompt from README. Traces FastAPI -> OpenAI Agents SDK -> Ollama (Qwen3).",
    method: "POST",
    message: "Explain ASGI in one sentence.",
  },
  {
    id: "agent-loop",
    title: "Agent vs LLM call",
    expected: "HTTP 200",
    description:
      "Ask the RepoLens agent a software architecture question and inspect latency.",
    method: "POST",
    message:
      "What is the difference between a single-turn LLM call and an agent loop? Answer in 3 bullet points.",
  },
  {
    id: "blank",
    title: "Blank whitespace",
    expected: "HTTP 422",
    description:
      "Passes Pydantic min_length=1, then fails FastAPI's .strip() check in POST /api/chat.",
    method: "POST",
    message: "   ",
  },
  {
    id: "too-long",
    title: "Over 4000 chars",
    expected: "HTTP 422",
    description:
      "4001 characters. Triggers Pydantic StringConstraints(max_length=4000) before reaching the agent.",
    method: "POST",
    message: "x".repeat(4001),
  },
  {
    id: "health",
    title: "Probe /api/health",
    expected: "HTTP 200",
    description:
      "Calls GET /api/health directly. Stays 200 even when Ollama is stopped.",
    method: "GET",
    message: "",
  },
];

type ResponseView = "readable" | "raw";

function getStatusTone(exchange: ApiExchange): "ok" | "warn" | "error" {
  if (exchange.ok) return "ok";
  if (exchange.status === 422) return "warn";
  return "error";
}

function getReadableExplanation(exchange: ApiExchange): {
  headline: string;
  body: string;
  hint?: string;
} {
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

  if (exchange.ok && typeof exchange.body === "object" && exchange.body !== null) {
    const answer = (exchange.body as { answer?: unknown }).answer;
    if (typeof answer === "string") {
      return {
        headline: "Agent answer",
        body: answer,
      };
    }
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

export function WorkbenchPage() {
  const [selectedPresetId, setSelectedPresetId] = useState<string>(presets[0].id);
  const [message, setMessage] = useState<string>(presets[0].message);
  const [isSending, setIsSending] = useState(false);
  const [latest, setLatest] = useState<ApiExchange | null>(null);
  const [history, setHistory] = useState<ApiExchange[]>([]);
  const [responseView, setResponseView] = useState<ResponseView>("readable");
  const [copiedCurl, setCopiedCurl] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const activePreset = presets.find((p) => p.id === selectedPresetId) ?? null;
  const isHealthMode = activePreset?.method === "GET";

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  function selectPreset(preset: PresetExperiment) {
    setSelectedPresetId(preset.id);
    if (preset.method === "POST") {
      setMessage(preset.message);
    }
  }

  async function runRequest() {
    if (isSending) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsSending(true);
    const result = isHealthMode
      ? await executeHealthCheck(controller.signal)
      : await executeChat(message, controller.signal);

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
    const command = isHealthMode
      ? `curl -i ${apiOrigin}/api/health`
      : `curl -i -X POST ${apiOrigin}/api/chat -H "Content-Type: application/json" -d ${JSON.stringify(
          JSON.stringify({ message }),
        )}`;
    void navigator.clipboard?.writeText(command).then(() => {
      setCopiedCurl(true);
      window.setTimeout(() => setCopiedCurl(false), 1800);
    });
  }

  const trimmedEmpty = !isHealthMode && message.trim().length === 0;
  const overLimit = !isHealthMode && message.length > 4000;
  const payloadPreview =
    message.length > 240
      ? JSON.stringify({ message: `${message.slice(0, 120)}... (${message.length} chars)` }, null, 2)
      : JSON.stringify({ message }, null, 2);

  const readable = latest ? getReadableExplanation(latest) : null;

  return (
    <main className="frame">
      <div className="intro">
        <h1>Prompt workbench</h1>
        <p>
          Replace Swagger with an interactive console for{" "}
          <code>POST /api/chat</code> and <code>GET /api/health</code>.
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
            <h3>Contract</h3>
            <dl>
              <div>
                <dt>POST /api/chat</dt>
                <dd>{"{ message: 1..4000 chars } -> { answer }"}</dd>
              </div>
              <div>
                <dt>GET /api/health</dt>
                <dd>{"-> { status: \"healthy\" }"}</dd>
              </div>
              <div>
                <dt>Status codes</dt>
                <dd>200 OK · 422 Invalid · 503 Ollama down</dd>
              </div>
            </dl>
          </div>
        </nav>

        <div className="lessons">
          <section className="lesson" aria-labelledby="composer-title">
            <div className="lesson-heading">
              <p className="lesson-position">
                {isHealthMode ? "GET /api/health" : "POST /api/chat"}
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
            </div>

            {!isHealthMode && (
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
                  : isHealthMode
                    ? "Run GET /api/health"
                    : "Send POST /api/chat"}
              </button>

              {isSending && (
                <button className="btn-secondary" type="button" onClick={handleAbort}>
                  Abort
                </button>
              )}

              {!isHealthMode && (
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

              {!isHealthMode && (
                <span className="shortcut-hint">Ctrl+Enter to send</span>
              )}
            </div>

            {!isHealthMode && (
              <details className="payload-preview">
                <summary>Request JSON body</summary>
                <pre>
                  <code>{payloadPreview}</code>
                </pre>
              </details>
            )}
          </section>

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
                Choose an experiment on the left or type a prompt above, then
                click <strong>Send POST /api/chat</strong> to inspect the live
                response, status code, and latency.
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
                  <div
                    className="checkpoint"
                    data-tone={getStatusTone(latest)}
                  >
                    <h3>{readable.headline}</h3>
                    <p className="answer-body">{readable.body}</p>
                    {readable.hint && (
                      <p className="answer-hint">{readable.hint}</p>
                    )}
                  </div>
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
