import { useEffect, useRef, useState } from "react";
import {
  type CompareResponse,
  type CompareResultItem,
  type CompareStreamEvent,
  type ToolArchitecture,
  executeCompareStream,
} from "../../lib/api";

const ALL_ARCHITECTURES: Array<{ id: ToolArchitecture; label: string }> = [
  { id: "single_agent", label: "single_agent" },
  { id: "plan_execute", label: "plan_execute" },
  { id: "agents_as_tools", label: "agents_as_tools" },
  { id: "handoffs", label: "handoffs" },
];

const EVAL_PRESETS = [
  {
    id: "pyproject",
    title: "Config lookup",
    repo: "pallets/click",
    question: "What build backend and Python version does pyproject.toml specify? Cite your source.",
  },
  {
    id: "multihop",
    title: "Multi-hop CLI trace",
    repo: "pallets/click",
    question:
      "Find where @click.command is defined, explain what parameters it accepts, and check pyproject.toml for Python version. Cite every file.",
  },
  {
    id: "unanswerable",
    title: "Missing evidence check",
    repo: "pallets/click",
    question:
      "Does this repository contain a Dockerfile or Kubernetes deployment YAML? Check the repository files before answering.",
  },
];

type HumanVerdict = "pass" | "partial" | "fail";

export function ComparePage() {
  const [selectedPresetId, setSelectedPresetId] = useState<string>(EVAL_PRESETS[0].id);
  const [repoSlug, setRepoSlug] = useState<string>(EVAL_PRESETS[0].repo);
  const [commitSha, setCommitSha] = useState<string>("");
  const [message, setMessage] = useState<string>(EVAL_PRESETS[0].question);
  const [selectedArchs, setSelectedArchs] = useState<ToolArchitecture[]>([
    "single_agent",
    "plan_execute",
    "agents_as_tools",
    "handoffs",
  ]);
  const [parallel, setParallel] = useState<boolean>(true);
  const [maxTurns, setMaxTurns] = useState<number>(6);
  const [temperature, setTemperature] = useState<number>(0.2);
  const [maxFileLines, setMaxFileLines] = useState<number>(150);

  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [report, setReport] = useState<CompareResponse | null>(null);
  const [verdicts, setVerdicts] = useState<Record<string, HumanVerdict>>({});
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  function toggleArch(arch: ToolArchitecture) {
    setSelectedArchs((prev) => {
      if (prev.includes(arch)) {
        return prev.length > 1 ? prev.filter((item) => item !== arch) : prev;
      }
      return [...prev, arch];
    });
  }

  async function handleRun() {
    if (isRunning || !message.trim() || !repoSlug.trim()) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsRunning(true);
    setErrorMsg("");
    setVerdicts({});

    const initialResults: CompareResultItem[] = selectedArchs.map((arch) => ({
      architecture: arch,
      status: "running",
      latency_ms: 0,
      tool_call_count: 0,
      citation_count: 0,
      answer_chars: 0,
      has_citations: false,
      answer: "",
      plan: null,
      tool_calls: [],
      citations: [],
      error: null,
    }));

    setReport({
      repo: repoSlug.trim(),
      commit_sha: commitSha.trim(),
      parallel,
      total_wall_ms: 0,
      results: initialResults,
    });

    const handleStream = (ev: CompareStreamEvent) => {
      if (ev.event === "start") {
        setReport((prev) =>
          prev
            ? {
                ...prev,
                repo: ev.data.repo,
                commit_sha: ev.data.commit_sha,
                parallel: ev.data.parallel,
              }
            : prev,
        );
      } else if (ev.event === "compare_done") {
        setReport((prev) =>
          prev ? { ...prev, total_wall_ms: ev.data.total_wall_ms } : prev,
        );
      } else if (ev.event === "arch_event") {
        const { architecture, kind, elapsed_ms, payload } = ev.data;
        setReport((prev) => {
          if (!prev) return prev;
          const nextResults = prev.results.map((item) => {
            if (item.architecture !== architecture) return item;
            if (kind === "plan") {
              return {
                ...item,
                latency_ms: elapsed_ms,
                plan: typeof payload.plan === "string" ? payload.plan : item.plan,
              };
            }
            if (kind === "tool_call") {
              const name = String(payload.name ?? "tool");
              const args = String(payload.arguments ?? "");
              const nextCalls = [
                ...item.tool_calls,
                { name, arguments: args, output_preview: "" },
              ];
              return {
                ...item,
                latency_ms: elapsed_ms,
                tool_calls: nextCalls,
                tool_call_count: nextCalls.length,
              };
            }
            if (kind === "tool_output") {
              const idx = Number(payload.index ?? 1) - 1;
              const preview = String(payload.output_preview ?? "");
              const full = typeof payload.output === "string" ? payload.output : undefined;
              const nextCalls = item.tool_calls.map((c, i) =>
                i === idx ? { ...c, output_preview: preview, output: full } : c,
              );
              const nextCitations = Array.isArray(payload.citations)
                ? payload.citations.filter((c): c is string => typeof c === "string")
                : item.citations;
              return {
                ...item,
                latency_ms: elapsed_ms,
                tool_calls: nextCalls,
                citations: nextCitations,
                citation_count: nextCitations.length,
                has_citations: nextCitations.length > 0,
              };
            }
            if (kind === "text_delta") {
              const delta = String(payload.delta ?? "");
              const nextAnswer = item.answer + delta;
              return {
                ...item,
                latency_ms: elapsed_ms,
                answer: nextAnswer,
                answer_chars: nextAnswer.length,
              };
            }
            if (kind === "done") {
              const answer = String(payload.answer ?? item.answer);
              const finalCalls = Array.isArray(payload.tool_calls)
                ? (payload.tool_calls as CompareResultItem["tool_calls"])
                : item.tool_calls;
              const finalCitations = Array.isArray(payload.citations)
                ? payload.citations.filter((c): c is string => typeof c === "string")
                : item.citations;
              return {
                ...item,
                status: "ok",
                latency_ms: elapsed_ms,
                answer,
                answer_chars: answer.length,
                plan: typeof payload.plan === "string" ? payload.plan : item.plan,
                tool_calls: finalCalls,
                tool_call_count: finalCalls.length,
                citations: finalCitations,
                citation_count: finalCitations.length,
                has_citations: finalCitations.length > 0,
              };
            }
            if (kind === "error") {
              return {
                ...item,
                status: "error",
                latency_ms: elapsed_ms,
                error: String(payload.detail ?? "Execution error"),
              };
            }
            return { ...item, latency_ms: elapsed_ms };
          });
          return { ...prev, total_wall_ms: Math.max(prev.total_wall_ms, elapsed_ms), results: nextResults };
        });
      }
    };

    const res = await executeCompareStream(
      {
        message: message.trim(),
        repo: repoSlug.trim(),
        commit: commitSha.trim() || undefined,
        architectures: selectedArchs,
        max_turns: maxTurns,
        temperature,
        max_file_lines: maxFileLines,
        parallel,
      },
      handleStream,
      controller.signal,
    );

    if (abortRef.current === controller) {
      abortRef.current = null;
    }
    setIsRunning(false);

    if (!res.ok) {
      setErrorMsg(res.detail);
      setReport(null);
    }
  }

  const results = report?.results ?? [];
  const okResults = results.filter((r) => r.status === "ok");
  const maxLatency = Math.max(1, ...results.map((r) => r.latency_ms));
  const maxCount = Math.max(
    1,
    ...results.flatMap((r) => [r.tool_call_count, r.citation_count]),
  );
  const sumLatencies = results.reduce((acc, r) => acc + r.latency_ms, 0);
  const fastest =
    okResults.length > 0
      ? okResults.reduce((best, cur) =>
          cur.latency_ms < best.latency_ms ? cur : best,
        )
      : null;
  const mostCited =
    okResults.length > 0
      ? okResults.reduce((best, cur) =>
          cur.citation_count > best.citation_count ? cur : best,
        )
      : null;
  const groundedPct =
    results.length > 0
      ? Math.round(
          (results.filter((r) => r.has_citations).length / results.length) * 100,
        )
      : 0;

  return (
    <main className="frame">
      <div className="intro">
        <h1>Parallel Evaluation &amp; Compare</h1>
        <p>
          Run the same repository question across multiple tool-calling
          architectures in parallel, then compare latency, tool efficiency, and
          citations.
        </p>
      </div>

      <div className="roadmap">
        <aside className="phases" aria-label="Evaluation configuration">
          <h2>Eval presets</h2>
          <ol>
            {EVAL_PRESETS.map((preset, idx) => (
              <li key={preset.id}>
                <button
                  type="button"
                  aria-current={selectedPresetId === preset.id ? "step" : undefined}
                  onClick={() => {
                    setSelectedPresetId(preset.id);
                    setRepoSlug(preset.repo);
                    setMessage(preset.question);
                  }}
                >
                  <span className="phase-number" aria-hidden="true">
                    {String(idx + 1).padStart(2, "0")}
                  </span>
                  {preset.title}
                </button>
              </li>
            ))}
          </ol>

          <div className="contract-box">
            <h3>Architectures</h3>
            <div className="arch-checks">
              {ALL_ARCHITECTURES.map((arch) => (
                <label key={arch.id} className="stream-toggle">
                  <input
                    type="checkbox"
                    checked={selectedArchs.includes(arch.id)}
                    onChange={() => toggleArch(arch.id)}
                  />
                  {arch.label}
                </label>
              ))}
            </div>
          </div>

          <div className="contract-box">
            <h3>Execution</h3>
            <label className="stream-toggle">
              <input
                type="checkbox"
                checked={parallel}
                onChange={(e) => setParallel(e.target.checked)}
              />
              Parallel (asyncio.gather)
            </label>
          </div>
        </aside>

        <div className="lessons">
          <section className="lesson" aria-labelledby="compare-composer-title">
            <div className="lesson-heading">
              <p className="lesson-position">
                POST /api/chat/compare · {selectedArchs.length} architectures
              </p>
              <h2 id="compare-composer-title">Benchmark prompt</h2>
            </div>

            <div className="repo-inputs">
              <label>
                Repository (owner/repo)
                <input
                  type="text"
                  value={repoSlug}
                  onChange={(e) => setRepoSlug(e.target.value)}
                />
              </label>
              <label>
                Pinned commit SHA (optional)
                <input
                  type="text"
                  value={commitSha}
                  onChange={(e) => setCommitSha(e.target.value)}
                  placeholder="Leave blank to pin HEAD once for all runs"
                />
              </label>
            </div>

            <div className="composer-field">
              <div className="composer-meta">
                <label htmlFor="compare-prompt">Evaluation question</label>
                <span className="char-count">{message.length} / 4000 chars</span>
              </div>
              <textarea
                id="compare-prompt"
                rows={3}
                value={message}
                onChange={(e) => {
                  setSelectedPresetId("custom");
                  setMessage(e.target.value);
                }}
              />
            </div>

            <div className="knobs-panel">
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
              </div>
            </div>

            <div className="composer-actions">
              <button
                type="button"
                className="btn-primary"
                disabled={isRunning || !message.trim() || !repoSlug.trim()}
                onClick={() => void handleRun()}
              >
                {isRunning
                  ? `Running ${selectedArchs.length} architectures...`
                  : `Run ${parallel ? "Parallel" : "Sequential"} Comparison`}
              </button>
              {isRunning && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => abortRef.current?.abort()}
                >
                  Abort
                </button>
              )}
            </div>

            {errorMsg && (
              <div className="checkpoint" data-tone="error">
                <h3>Comparison failed</h3>
                <p>{errorMsg}</p>
              </div>
            )}
          </section>

          {report && (
            <>
              <section className="lesson response-panel" aria-labelledby="kpi-title">
                <div className="flow-header">
                  <div>
                    <p className="lesson-position">
                      {report.repo} @ {report.commit_sha.slice(0, 10)} ·{" "}
                      {report.parallel ? "Parallel" : "Sequential"}
                    </p>
                    <h2 id="kpi-title" className="response-heading">
                      Metrics &amp; Graphs
                    </h2>
                  </div>
                </div>

                <div className="kpi-grid">
                  <div className="kpi-card">
                    <span>Wall time</span>
                    <strong>{report.total_wall_ms} ms</strong>
                    <small>Sum: {sumLatencies} ms</small>
                  </div>
                  <div className="kpi-card">
                    <span>Fastest</span>
                    <strong>{fastest ? fastest.architecture : "—"}</strong>
                    <small>{fastest ? `${fastest.latency_ms} ms` : ""}</small>
                  </div>
                  <div className="kpi-card">
                    <span>Most cited</span>
                    <strong>{mostCited ? mostCited.architecture : "—"}</strong>
                    <small>
                      {mostCited ? `${mostCited.citation_count} source(s)` : ""}
                    </small>
                  </div>
                  <div className="kpi-card">
                    <span>Grounded rate</span>
                    <strong>{groundedPct}%</strong>
                    <small>
                      {results.filter((r) => r.has_citations).length} /{" "}
                      {results.length} cited
                    </small>
                  </div>
                </div>

                <div className="charts-grid">
                  <div className="chart-box">
                    <h3>Latency (ms)</h3>
                    <svg
                      viewBox={`0 0 420 ${Math.max(100, results.length * 42 + 16)}`}
                      role="img"
                      aria-label="Latency comparison bar chart"
                    >
                      {results.map((item, idx) => {
                        const y = 14 + idx * 42;
                        const barWidth = Math.max(
                          6,
                          Math.round((item.latency_ms / maxLatency) * 210),
                        );
                        return (
                          <g key={item.architecture}>
                            <text x="6" y={y + 18} className="svg-sub">
                              {item.architecture}
                            </text>
                            <rect
                              x="132"
                              y={y + 4}
                              width={barWidth}
                              height="20"
                              fill={item.status === "ok" ? "#c6ff4a" : "#ff6b6b"}
                            />
                            <text
                              x={138 + barWidth}
                              y={y + 18}
                              className="svg-sub"
                            >
                              {item.latency_ms} ms
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>

                  <div className="chart-box">
                    <h3>Tool calls (lime) vs Citations (white)</h3>
                    <svg
                      viewBox={`0 0 420 ${Math.max(100, results.length * 42 + 16)}`}
                      role="img"
                      aria-label="Tool calls versus citations grouped bar chart"
                    >
                      {results.map((item, idx) => {
                        const y = 12 + idx * 42;
                        const toolW = Math.max(
                          4,
                          Math.round((item.tool_call_count / maxCount) * 200),
                        );
                        const citeW = Math.max(
                          4,
                          Math.round((item.citation_count / maxCount) * 200),
                        );
                        return (
                          <g key={item.architecture}>
                            <text x="6" y={y + 18} className="svg-sub">
                              {item.architecture}
                            </text>
                            <rect
                              x="132"
                              y={y + 3}
                              width={toolW}
                              height="10"
                              fill="#c6ff4a"
                            />
                            <text x={138 + toolW} y={y + 12} className="svg-caption">
                              {item.tool_call_count} tools
                            </text>
                            <rect
                              x="132"
                              y={y + 16}
                              width={citeW}
                              height="10"
                              fill="#eff0e9"
                            />
                            <text x={138 + citeW} y={y + 25} className="svg-caption">
                              {item.citation_count} cites
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                </div>

                <div className="eval-table-wrap">
                  <table className="eval-table">
                    <thead>
                      <tr>
                        <th>Architecture</th>
                        <th>Status</th>
                        <th>Latency</th>
                        <th>Tools</th>
                        <th>Citations</th>
                        <th>Chars</th>
                        <th>Human Eval</th>
                      </tr>
                    </thead>
                    <tbody>
                      {results.map((item) => (
                        <tr key={item.architecture}>
                          <td>
                            <strong>{item.architecture}</strong>
                          </td>
                          <td>
                            <span
                              className="status-badge inline"
                              data-tone={
                                item.status === "ok"
                                  ? "ok"
                                  : item.status === "running"
                                    ? "warn"
                                    : "error"
                              }
                            >
                              {item.status}
                            </span>
                          </td>
                          <td>{item.latency_ms} ms</td>
                          <td>{item.tool_call_count}</td>
                          <td>{item.citation_count}</td>
                          <td>{item.answer_chars}</td>
                          <td>
                            <div className="verdict-group">
                              {(["pass", "partial", "fail"] as HumanVerdict[]).map(
                                (v) => (
                                  <button
                                    key={v}
                                    type="button"
                                    className="verdict-btn"
                                    data-active={verdicts[item.architecture] === v}
                                    onClick={() =>
                                      setVerdicts((prev) => ({
                                        ...prev,
                                        [item.architecture]: v,
                                      }))
                                    }
                                  >
                                    {v}
                                  </button>
                                ),
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <div className="compare-cards">
                {results.map((item: CompareResultItem) => (
                  <section className="lesson" key={item.architecture}>
                    <div className="response-header">
                      <div>
                        <p className="lesson-position">
                          {item.latency_ms} ms · {item.tool_call_count} tools ·{" "}
                          {item.citation_count} citations
                        </p>
                        <h3 className="compare-card-title">{item.architecture}</h3>
                      </div>
                      <span
                        className="status-badge"
                        data-tone={
                          item.status === "ok"
                            ? "ok"
                            : item.status === "running"
                              ? "warn"
                              : "error"
                        }
                      >
                        {item.status.toUpperCase()}
                      </span>
                    </div>

                    {item.error ? (
                      <div className="checkpoint" data-tone="error">
                        <h3>Error</h3>
                        <p>{item.error}</p>
                      </div>
                    ) : (
                      <div className="checkpoint">
                        <h3>{item.status === "running" ? "Generating..." : "Answer"}</h3>
                        <p className="answer-body">
                          {item.answer || (item.status === "running" ? "Waiting for tokens / tool calls..." : "")}
                        </p>
                      </div>
                    )}

                    {item.plan && (
                      <details className="payload-preview">
                        <summary>Investigation plan</summary>
                        <pre>
                          <code>{item.plan}</code>
                        </pre>
                      </details>
                    )}

                    {item.tool_calls.length > 0 && (
                      <details className="payload-preview">
                        <summary>Tool calls ({item.tool_calls.length})</summary>
                        <ol className="trace-list">
                          {item.tool_calls.map((c, idx) => (
                            <li key={`${c.name}-${idx}`}>
                              <div className="trace-top">
                                <strong>{idx + 1}. {c.name}</strong>
                                <code>{c.arguments}</code>
                              </div>
                              <p className="trace-preview">{c.output_preview}</p>
                            </li>
                          ))}
                        </ol>
                      </details>
                    )}

                    {item.citations.length > 0 && (
                      <details className="payload-preview" open>
                        <summary>Citations ({item.citations.length})</summary>
                        <ul className="citation-list">
                          {item.citations.map((url) => (
                            <li key={url}>
                              <a href={url} target="_blank" rel="noreferrer">
                                {url.replace("https://github.com/", "")}
                              </a>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </section>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
