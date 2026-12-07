import { useEffect, useRef, useState } from "react";
import {
  type ChatStreamEvent,
  type Provider,
  type RepoFileResponse,
  type RepoTreeResponse,
  type SessionSummary,
  type SessionTurn,
  type ToolArchitecture,
  createSession,
  deleteSession,
  executeChatStream,
  fetchRepoFileJson,
  fetchRepoTreeJson,
  getSession,
  listSessions,
} from "../../lib/api";

const ACTIVE_SESSION_KEY = "repolens-explorer-session-id";

function parsePathFromCitation(url: string, owner: string, repo: string): string | null {
  const prefix = `https://github.com/${owner}/${repo}/blob/`;
  if (!url.startsWith(prefix)) return null;
  const rest = url.slice(prefix.length);
  const slashIdx = rest.indexOf("/");
  if (slashIdx < 0) return null;
  return rest.slice(slashIdx + 1);
}

export function ExplorerPage() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSession, setActiveSession] = useState<SessionSummary | null>(null);
  const [turns, setTurns] = useState<SessionTurn[]>([]);

  const [repoInput, setRepoInput] = useState<string>("pallets/click");
  const [tree, setTree] = useState<RepoTreeResponse | null>(null);
  const [treeFilter, setTreeFilter] = useState<string>("");
  const [treeError, setTreeError] = useState<string>("");
  const [loadingTree, setLoadingTree] = useState<boolean>(false);

  const [selectedFile, setSelectedFile] = useState<RepoFileResponse | null>(null);
  const [fileError, setFileError] = useState<string>("");
  const [loadingFile, setLoadingFile] = useState<boolean>(false);

  const [provider, setProvider] = useState<Provider>("ollama");
  const [architecture, setArchitecture] = useState<ToolArchitecture>("single_agent");
  const [question, setQuestion] = useState<string>("");
  const [pendingUserMsg, setPendingUserMsg] = useState<string>("");
  const [isStreaming, setIsStreaming] = useState<boolean>(false);
  const [interruptedMsg, setInterruptedMsg] = useState<string>("");
  const [streamError, setStreamError] = useState<string>("");
  const [livePlan, setLivePlan] = useState<string>("");
  const [liveAnswer, setLiveAnswer] = useState<string>("");
  const [liveTools, setLiveTools] = useState<
    Array<{ index: number; name: string; arguments: string; output_preview?: string }>
  >([]);
  const [liveCitations, setLiveCitations] = useState<string[]>([]);

  const abortRef = useRef<AbortController | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const sourceSectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    void refreshSessions(true);
    return () => abortRef.current?.abort();
  }, []);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [turns.length, liveAnswer, liveTools.length, isStreaming]);

  async function refreshSessions(restoreActive = false) {
    const items = await listSessions();
    setSessions(items);
    if (restoreActive && items.length > 0) {
      let savedId: string | null = null;
      try {
        savedId = localStorage.getItem(ACTIVE_SESSION_KEY);
      } catch {
        savedId = null;
      }
      const target = items.find((s) => s.id === savedId) ?? items[0];
      await openSession(target.id);
    }
  }

  async function openSession(sessionId: string) {
    const detail = await getSession(sessionId);
    if (!detail) return;
    setActiveSession(detail.session);
    setTurns(detail.turns);
    setRepoInput(detail.session.repo);
    setProvider(detail.session.provider);
    setArchitecture(detail.session.architecture);
    setInterruptedMsg("");
    setStreamError("");
    try {
      localStorage.setItem(ACTIVE_SESSION_KEY, detail.session.id);
    } catch {
      // ignore storage errors
    }
    void loadTree(detail.session.repo, detail.session.commit_sha ?? undefined);
  }

  async function loadTree(repo: string, commit?: string) {
    if (!repo.trim()) return;
    setLoadingTree(true);
    setTreeError("");
    try {
      const result = await fetchRepoTreeJson(repo, commit);
      setTree(result);
    } catch (err) {
      setTreeError(err instanceof Error ? err.message : "Could not load tree.");
    } finally {
      setLoadingTree(false);
    }
  }

  async function handleStartSession() {
    if (!repoInput.trim()) return;
    setTreeError("");
    try {
      const created = await createSession({
        repo: repoInput.trim(),
        architecture,
        provider,
        title: `${repoInput.trim()} · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
      });
      setSessions((prev) => [created, ...prev]);
      await openSession(created.id);
      setSelectedFile(null);
    } catch (err) {
      setTreeError(err instanceof Error ? err.message : "Could not create session.");
    }
  }

  async function handleDeleteSession(sessionId: string) {
    const ok = await deleteSession(sessionId);
    if (!ok) return;
    const remaining = sessions.filter((s) => s.id !== sessionId);
    setSessions(remaining);
    if (activeSession?.id === sessionId) {
      setActiveSession(null);
      setTurns([]);
      if (remaining.length > 0) {
        await openSession(remaining[0].id);
      }
    }
  }

  async function handleOpenFile(path: string) {
    const repo = activeSession?.repo ?? repoInput.trim();
    const commit = activeSession?.commit_sha ?? tree?.commit_sha;
    if (!repo || !path) return;
    setLoadingFile(true);
    setFileError("");
    sourceSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    try {
      const file = await fetchRepoFileJson(repo, path, commit ?? undefined);
      setSelectedFile(file);
    } catch (err) {
      setFileError(err instanceof Error ? err.message : "Could not load file.");
    } finally {
      setLoadingFile(false);
    }
  }

  async function handleSendQuestion(overrideText?: string) {
    const clean = (overrideText ?? question).trim();
    if (!clean || isStreaming) return;

    let session = activeSession;
    if (!session) {
      try {
        session = await createSession({
          repo: repoInput.trim(),
          architecture,
          provider,
        });
        setActiveSession(session);
        setSessions((prev) => [session!, ...prev]);
        try {
          localStorage.setItem(ACTIVE_SESSION_KEY, session.id);
        } catch {
          // ignore
        }
      } catch (err) {
        setStreamError(err instanceof Error ? err.message : "Could not create session.");
        return;
      }
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setQuestion("");
    setPendingUserMsg(clean);
    setIsStreaming(true);
    setInterruptedMsg("");
    setStreamError("");
    setLivePlan("");
    setLiveAnswer("");
    setLiveTools([]);
    setLiveCitations([]);

    let wasError = false;
    let errText = "";

    const handleEvent = (ev: ChatStreamEvent) => {
      if (ev.event === "plan") {
        setLivePlan(ev.data.plan);
      } else if (ev.event === "tool_call") {
        setLiveTools((prev) => [
          ...prev,
          { index: ev.data.index, name: ev.data.name, arguments: ev.data.arguments },
        ]);
      } else if (ev.event === "tool_output") {
        setLiveTools((prev) =>
          prev.map((item) =>
            item.index === ev.data.index
              ? { ...item, output_preview: ev.data.output_preview }
              : item,
          ),
        );
        if (ev.data.citations) setLiveCitations(ev.data.citations);
      } else if (ev.event === "text_delta") {
        setLiveAnswer((prev) => prev + ev.data.delta);
      } else if (ev.event === "error") {
        wasError = true;
        errText = ev.data.detail ?? "Streaming failed.";
      }
    };

    const res = await executeChatStream(
      clean,
      {
        repo: session.repo,
        commit: session.commit_sha ?? tree?.commit_sha ?? undefined,
        session_id: session.id,
        provider,
        architecture,
        max_turns: 6,
        temperature: 0.2,
        max_file_lines: 150,
      },
      handleEvent,
      controller.signal,
    );

    if (abortRef.current === controller) {
      abortRef.current = null;
    }
    setIsStreaming(false);
    setPendingUserMsg("");

    if (res.networkError === "Request cancelled.") {
      setQuestion(clean);
      setInterruptedMsg(
        "Stream interrupted — your prompt was restored and SQLite history kept clean.",
      );
      return;
    }
    if (!res.ok || wasError) {
      let detail = errText || res.networkError || `HTTP ${res.status ?? "error"}`;
      if (
        typeof res.body === "object" &&
        res.body !== null &&
        "detail" in res.body &&
        typeof (res.body as { detail?: unknown }).detail === "string"
      ) {
        detail = (res.body as { detail: string }).detail;
      }
      setQuestion(clean);
      setStreamError(detail);
      return;
    }

    await openSession(session.id);
    await refreshSessions(false);
  }

  const blobEntries = (tree?.entries ?? [])
    .filter((e) => e.type === "blob")
    .filter((e) => !treeFilter.trim() || e.path.toLowerCase().includes(treeFilter.trim().toLowerCase()));

  return (
    <main className="frame">
      <div className="intro">
        <h1>Repository Explorer</h1>
        <p>
          Browse a pinned repository tree, inspect source files, stream agent
          activity, and persist multi-turn sessions in SQLite.
        </p>
      </div>

      <div className="roadmap explorer-layout">
        <aside className="phases" aria-label="Sessions and Repository Tree">
          <h2>Saved sessions</h2>
          <div className="explorer-repo-bar">
            <input
              type="text"
              value={repoInput}
              onChange={(e) => setRepoInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleStartSession();
                }
              }}
              placeholder="owner/repo"
              aria-label="Repository slug"
            />
            <button type="button" className="btn-primary" onClick={() => void handleStartSession()}>
              New session
            </button>
          </div>

          <ul className="session-list">
            {sessions.map((s) => (
              <li key={s.id} className="session-item" data-active={activeSession?.id === s.id}>
                <button
                  type="button"
                  className="session-open"
                  onClick={() => void openSession(s.id)}
                >
                  <strong>{s.title}</strong>
                  <span>
                    {s.turn_count} turns · {s.provider}
                  </span>
                </button>
                <button
                  type="button"
                  className="session-del"
                  aria-label={`Delete session ${s.title}`}
                  onClick={() => void handleDeleteSession(s.id)}
                >
                  ×
                </button>
              </li>
            ))}
            {sessions.length === 0 && (
              <li className="session-empty">No saved sessions yet. Click New session.</li>
            )}
          </ul>

          <div className="tree-section">
            <div className="tree-header">
              <h2>File tree</h2>
              <button
                type="button"
                className="knobs-reset"
                disabled={loadingTree}
                onClick={() => void loadTree(repoInput, activeSession?.commit_sha ?? undefined)}
              >
                {loadingTree ? "Loading..." : "Load tree"}
              </button>
            </div>
            {treeError && <p className="validation-hint">{treeError}</p>}
            {tree && (
              <>
                <input
                  type="text"
                  className="tree-filter"
                  value={treeFilter}
                  onChange={(e) => setTreeFilter(e.target.value)}
                  placeholder="Filter paths (e.g. README, src/)..."
                  aria-label="Filter repository file paths"
                />
                <p className="tree-meta">
                  {tree.commit_sha.slice(0, 8)} ·{" "}
                  {blobEntries.length > 120
                    ? `120 of ${blobEntries.length} files (filter to narrow)`
                    : `${blobEntries.length} files`}
                  {tree.truncated ? " (truncated)" : ""}
                </p>
                <ul className="tree-list">
                  {blobEntries.slice(0, 120).map((entry) => (
                    <li key={entry.path}>
                      <button
                        type="button"
                        className="tree-file-btn"
                        title={entry.path}
                        data-active={selectedFile?.path === entry.path}
                        onClick={() => void handleOpenFile(entry.path)}
                      >
                        {entry.path}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </aside>

        <div className="lessons">
          <section className="lesson" aria-labelledby="chat-thread-title">
            <div className="flow-header">
              <div>
                <p className="lesson-position">
                  Multi-turn SQLite session{" "}
                  {activeSession ? `· #${activeSession.id} (${activeSession.repo})` : "· auto-created on send"}
                </p>
                <h2 id="chat-thread-title" className="flow-heading">
                  Repository chat
                </h2>
              </div>

              <div className="explorer-selectors">
                <label>
                  Provider
                  <select
                    value={provider}
                    onChange={(e) => setProvider(e.target.value as Provider)}
                  >
                    <option value="ollama">Ollama (local)</option>
                    <option value="groq">Groq (cloud)</option>
                  </select>
                </label>
                <label>
                  Architecture
                  <select
                    value={architecture}
                    onChange={(e) => setArchitecture(e.target.value as ToolArchitecture)}
                  >
                    <option value="single_agent">single_agent</option>
                    <option value="plan_execute">plan_execute</option>
                    <option value="agents_as_tools">agents_as_tools</option>
                    <option value="handoffs">handoffs</option>
                  </select>
                </label>
              </div>
            </div>

            {turns.length === 0 && !isStreaming && (
              <div className="starter-chips" aria-label="Quick prompts">
                {[
                  "Summarize README.md and explain what this project does.",
                  "Explain the folder structure and main entrypoints.",
                  "What dependencies and build tools are configured?",
                ].map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="node-pill"
                    onClick={() => void handleSendQuestion(prompt)}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}

            <div className="turn-thread">
              {turns.map((turn) => (
                <div
                  key={turn.id}
                  className={turn.role === "user" ? "turn-card user" : "turn-card assistant"}
                >
                  <div className="turn-meta">
                    <strong>{turn.role === "user" ? "You" : "RepoLens"}</strong>
                    {turn.latency_ms ? <span>{turn.latency_ms} ms</span> : null}
                  </div>
                  <p className="answer-body">{turn.content}</p>

                  {turn.plan && (
                    <details className="payload-preview">
                      <summary>Investigation plan</summary>
                      <pre>
                        <code>{turn.plan}</code>
                      </pre>
                    </details>
                  )}

                  {turn.tool_calls.length > 0 && (
                    <details className="payload-preview">
                      <summary>Tool activity ({turn.tool_calls.length})</summary>
                      <ol className="trace-list">
                        {turn.tool_calls.map((c, idx) => (
                          <li key={`${c.name}-${idx}`}>
                            <strong>{idx + 1}. {c.name}</strong> <code>{c.arguments}</code>
                            <p className="trace-preview">{c.output_preview}</p>
                          </li>
                        ))}
                      </ol>
                    </details>
                  )}

                  {turn.citations.length > 0 && (
                    <div className="turn-citations">
                      {turn.citations.map((url) => {
                        const path = tree
                          ? parsePathFromCitation(url, tree.owner, tree.repo)
                          : null;
                        return (
                          <span key={url} className="citation-chip">
                            {path ? (
                              <button
                                type="button"
                                className="citation-open-btn"
                                onClick={() => void handleOpenFile(path)}
                              >
                                View {path}
                              </button>
                            ) : null}
                            <a href={url} target="_blank" rel="noreferrer">
                              GitHub
                            </a>
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}

              {isStreaming && pendingUserMsg && (
                <div className="turn-card user">
                  <div className="turn-meta">
                    <strong>You</strong>
                  </div>
                  <p className="answer-body">{pendingUserMsg}</p>
                </div>
              )}

              {isStreaming && (
                <div className="turn-card assistant">
                  <div className="turn-meta">
                    <strong>RepoLens (streaming...)</strong>
                  </div>
                  {livePlan && (
                    <details className="payload-preview" open>
                      <summary>Investigation plan</summary>
                      <pre>
                        <code>{livePlan}</code>
                      </pre>
                    </details>
                  )}
                  {liveTools.length > 0 && (
                    <ol className="trace-list">
                      {liveTools.map((c) => (
                        <li key={c.index}>
                          <strong>{c.index}. {c.name}</strong> <code>{c.arguments}</code>
                          {!c.output_preview ? (
                            <span className="live-pill">running...</span>
                          ) : (
                            <p className="trace-preview">{c.output_preview}</p>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                  <p className="answer-body">
                    {liveAnswer || "Waiting for model / tools..."}
                  </p>
                  {liveCitations.length > 0 && (
                    <p className="tree-meta">{liveCitations.length} source(s) cited</p>
                  )}
                </div>
              )}
              <div ref={threadEndRef} />
            </div>

            {interruptedMsg && (
              <p className="validation-hint" role="status">
                {interruptedMsg}
              </p>
            )}
            {streamError && (
              <div className="checkpoint" data-tone="error">
                <h3>Error</h3>
                <p>{streamError}</p>
              </div>
            )}

            <div className="composer-field">
              <textarea
                rows={3}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask a question about the repository (follow-ups remember earlier turns)..."
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    void handleSendQuestion();
                  }
                }}
              />
            </div>

            <div className="composer-actions">
              <button
                type="button"
                className="btn-primary"
                disabled={isStreaming || !question.trim()}
                onClick={() => void handleSendQuestion()}
              >
                {isStreaming ? "Streaming..." : "Send"}
              </button>
              {isStreaming && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => abortRef.current?.abort()}
                >
                  Abort
                </button>
              )}
              <span className="shortcut-hint">Ctrl+Enter to send</span>
            </div>
          </section>

          <section
            ref={sourceSectionRef}
            className="lesson response-panel"
            aria-labelledby="source-viewer-title"
          >
            <div className="flow-header">
              <div>
                <p className="lesson-position">
                  Source viewer{" "}
                  {selectedFile
                    ? `· ${selectedFile.owner}/${selectedFile.repo} @ ${selectedFile.commit_sha.slice(0, 8)}`
                    : ""}
                </p>
                <h2 id="source-viewer-title" className="flow-heading">
                  {selectedFile ? selectedFile.path : "Click any file in the tree or a chat citation"}
                </h2>
              </div>
              {selectedFile && (
                <div className="composer-actions">
                  <a href={selectedFile.github_url} target="_blank" rel="noreferrer">
                    Open on GitHub -&gt;
                  </a>
                  <button
                    type="button"
                    className="knobs-reset"
                    onClick={() => setSelectedFile(null)}
                  >
                    Close
                  </button>
                </div>
              )}
            </div>

            {loadingFile && <p className="objective">Loading file from GitHub...</p>}
            {fileError && <p className="validation-hint">{fileError}</p>}
            {selectedFile && !loadingFile && (
              <pre className="source-code">
                <code>
                  {selectedFile.content
                    .split("\n")
                    .slice(0, 250)
                    .map((line, i) => `${String(i + 1).padStart(3, " ")} | ${line}`)
                    .join("\n")}
                </code>
              </pre>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
