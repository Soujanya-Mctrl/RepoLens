import { useEffect, useRef, useState } from "react";
import { Line } from "react-chartjs-2";
import { SidebarFaq } from "../../components/SidebarFaq";
import {
  type AgentEngine,
  type BenchmarkRunDetail,
  type BenchmarkRunSummary,
  type EvalDataset,
  type EvalStreamEvent,
  type Provider,
  type QuestionEvalResult,
  type ToolArchitecture,
  analyzeBenchmarkRun,
  archiveBenchmarkRun,
  deleteBenchmarkRun,
  fetchEvalDataset,
  getBenchmarkRun,
  listBenchmarkRuns,
  runBenchmarkStream,
} from "../../lib/api";
import {
  CHART_COLORS,
  darkLineOptions,
} from "../../lib/charts";

function computeP95(latencies: number[]): number {
  if (latencies.length === 0) return 0;
  const sorted = [...latencies].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(0.95 * (sorted.length - 1)));
  return sorted[idx];
}

function formatRunTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatRunMarkdown(run: BenchmarkRunDetail): string {
  const s = run.summary;
  const p95 = computeP95(run.results.map((r) => r.latency_ms));
  const totalTools = run.results.reduce((acc, r) => acc + r.tool_call_count, 0);
  const lines: string[] = [
    `# RepoLens Eval: ${s.label}`,
    "",
    `- **Run ID:** \`${s.id}\``,
    `- **Provider / Model:** ${s.provider} (\`${s.model}\`)`,
    `- **Architecture:** \`${s.architecture}\``,
    `- **Config:** cache=${String(s.cache_enabled)} · max_file_lines=${s.max_file_lines}`,
    `- **Questions:** ${s.question_count}`,
    `- **Factual Score:** ${Math.round(s.avg_factual_score * 100)}%`,
    `- **Citation Score:** ${Math.round(s.avg_citation_score * 100)}%`,
    `- **Avg / P95 Latency:** ${s.avg_latency_ms} ms / ${p95} ms`,
    `- **Tools / Cache Hits:** ${totalTools} / ${s.total_cache_hits}`,
    "",
    "## Summary",
    "",
    "| ID | Category | Factual | Citation | Tools | Cache | Latency |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...run.results.map(
      (r) =>
        `| ${r.id} | ${r.category} | ${Math.round(r.factual_score * 100)}% | ${Math.round(r.citation_score * 100)}% | ${r.tool_call_count} | ${r.cache_hits} | ${r.latency_ms} ms |`,
    ),
    "",
    "## Question Details",
    "",
  ];

  for (const r of run.results) {
    lines.push(
      `### ${r.id} (${r.category}) — ${r.question}`,
      "",
      `- **Factual:** ${Math.round(r.factual_score * 100)}% · **Citation:** ${Math.round(r.citation_score * 100)}% · **Tools:** ${r.tool_call_count} · **Latency:** ${r.latency_ms} ms`,
      `- **Expected facts:** ${r.expected_facts.join(", ") || "(none)"}`,
      `- **Expected paths:** ${r.expected_paths.join(", ") || "(none — unanswerable)"}`,
    );
    if (r.citations.length > 0) {
      lines.push(`- **Citations:** ${r.citations.join(", ")}`);
    }
    if (r.judge_rationale) {
      lines.push(
        `- **LLM Judge (${r.judge_factual}/5 · ${r.judge_citation}/5):** ${r.judge_rationale}`,
      );
    }
    lines.push("", r.error ? `**Error:** ${r.error}` : r.answer, "");
  }

  return lines.join("\n");
}

function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function EvalPage() {
  const [dataset, setDataset] = useState<EvalDataset | null>(null);
  const [runs, setRuns] = useState<BenchmarkRunSummary[]>([]);
  const [activeRun, setActiveRun] = useState<BenchmarkRunDetail | null>(null);
  const [baselineId, setBaselineId] = useState<string>("");
  const [experimentId, setExperimentId] = useState<string>("");

  const [label, setLabel] = useState<string>("baseline");
  const [provider, setProvider] = useState<Provider>("ollama");
  const [architecture, setArchitecture] = useState<ToolArchitecture>("single_agent");
  const [engine, setEngine] = useState<AgentEngine>("openai_agents");
  const [cacheEnabled, setCacheEnabled] = useState<boolean>(false);
  const [structuredOutput, setStructuredOutput] = useState<boolean>(true);
  const [maxFileLines, setMaxFileLines] = useState<number>(150);
  const [maxTurns, setMaxTurns] = useState<number>(6);
  const [limit, setLimit] = useState<number>(5);
  const [useJudge, setUseJudge] = useState<boolean>(false);
  const [judgeProvider, setJudgeProvider] = useState<Provider>("ollama");
  const [onlyFailures, setOnlyFailures] = useState<boolean>(false);
  const [evalTab, setEvalTab] = useState<"observability" | "compare">("observability");

  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [progressInfo, setProgressInfo] = useState<{
    index: number;
    total: number;
    currentId: string;
    category: string;
    question: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [copiedKind, setCopiedKind] = useState<"json" | "md" | null>(null);
  const [archiveNotes, setArchiveNotes] = useState<string>("");
  const [archiveMode, setArchiveMode] = useState<"manual" | "ai">("manual");
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [isArchiving, setIsArchiving] = useState<boolean>(false);
  const [archiveStatus, setArchiveStatus] = useState<string>("");
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    void loadInitial();
    return () => abortRef.current?.abort();
  }, []);

  useEffect(() => {
    setArchiveNotes(activeRun?.summary.notes ?? "");
    setArchiveMode(activeRun?.summary.analysis_mode ?? "manual");
  }, [activeRun?.summary.id]);

  async function loadInitial() {
    const [ds, savedRuns] = await Promise.all([
      fetchEvalDataset(),
      listBenchmarkRuns(),
    ]);
    setDataset(ds);
    setRuns(savedRuns);
    if (savedRuns.length > 0) {
      const latest = await getBenchmarkRun(savedRuns[0].id);
      setActiveRun(latest);
      setExperimentId(savedRuns[0].id);
      setBaselineId(savedRuns[savedRuns.length - 1].id);
    }
  }

  async function handleCopyRun(kind: "json" | "md") {
    if (!activeRun) return;
    const text =
      kind === "json"
        ? JSON.stringify(activeRun, null, 2)
        : formatRunMarkdown(activeRun);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKind(kind);
      window.setTimeout(() => {
        setCopiedKind((prev) => (prev === kind ? null : prev));
      }, 1800);
    } catch {
      setErrorMsg("Clipboard access denied; use Download JSON or Download MD instead.");
    }
  }

  function handleDownloadRun(kind: "json" | "md") {
    if (!activeRun) return;
    const slug = (activeRun.summary.label || activeRun.summary.id)
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-|-$/g, "");
    const base = `repolens-eval-${slug || activeRun.summary.id}`;
    if (kind === "json") {
      downloadTextFile(
        `${base}.json`,
        JSON.stringify(activeRun, null, 2),
        "application/json",
      );
    } else {
      downloadTextFile(
        `${base}.md`,
        formatRunMarkdown(activeRun),
        "text/markdown;charset=utf-8",
      );
    }
  }

  async function handleSelectRun(runId: string) {
    const detail = await getBenchmarkRun(runId);
    if (detail) {
      setActiveRun(detail);
      setArchiveStatus("");
    }
  }

  async function handleAnalyzeRun() {
    if (!activeRun || isAnalyzing) return;
    setIsAnalyzing(true);
    setArchiveStatus("");
    const res = await analyzeBenchmarkRun(activeRun.summary.id, provider);
    setIsAnalyzing(false);
    if (!res.ok) {
      setArchiveStatus(`Error: ${res.detail}`);
    } else {
      setArchiveNotes(res.analysis);
      setArchiveMode("ai");
      setArchiveStatus("AI analysis saved to SQLite.");
    }
  }

  async function handleArchiveRun() {
    if (!activeRun || isArchiving) return;
    setIsArchiving(true);
    setArchiveStatus("");
    const res = await archiveBenchmarkRun(
      activeRun.summary.id,
      archiveNotes,
      archiveMode,
    );
    setIsArchiving(false);
    if (!res.ok) {
      setArchiveStatus(`Error: ${res.detail}`);
    } else {
      setActiveRun((prev) =>
        prev
          ? {
              ...prev,
              summary: {
                ...prev.summary,
                notes: archiveNotes.trim(),
                analysis_mode: archiveMode,
              },
            }
          : prev,
      );
      setArchiveStatus(
        res.path
          ? `Saved to SQLite & ${res.path}`
          : "Saved to SQLite (use Download MD/JSON in deployed mode).",
      );
    }
  }

  async function handleDeleteRun(runId: string) {
    const ok = await deleteBenchmarkRun(runId);
    if (!ok) return;
    const remaining = runs.filter((r) => r.id !== runId);
    setRuns(remaining);
    if (activeRun?.summary.id === runId) {
      if (remaining.length > 0) {
        await handleSelectRun(remaining[0].id);
      } else {
        setActiveRun(null);
      }
    }
  }

  async function handleRunBenchmark() {
    if (isRunning) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsRunning(true);
    setErrorMsg("");
    setProgressInfo({
      index: 0,
      total: limit,
      currentId: "",
      category: "",
      question: "Initializing benchmark...",
    });

    const handleEvent = (ev: EvalStreamEvent) => {
      if (ev.event === "eval_start") {
        setActiveRun({
          summary: {
            id: "streaming",
            label: ev.data.label,
            dataset_name: ev.data.dataset_name,
            repo: ev.data.repo,
            commit_sha: ev.data.commit_sha,
            provider: ev.data.provider,
            model: ev.data.model,
            architecture: ev.data.architecture,
            engine: ev.data.engine ?? engine,
            cache_enabled: ev.data.cache_enabled,
            max_file_lines: ev.data.max_file_lines,
            structured_output: Boolean((ev.data as { structured_output?: boolean }).structured_output ?? structuredOutput),
            question_count: 0,
            avg_factual_score: 0,
            avg_citation_score: 0,
            avg_latency_ms: 0,
            total_cache_hits: 0,
            created_at: new Date().toISOString(),
          },
          results: [],
        });
      } else if (ev.event === "question_start") {
        setProgressInfo({
          index: ev.data.index,
          total: ev.data.total,
          currentId: ev.data.id,
          category: ev.data.category,
          question: ev.data.question,
        });
      } else if (ev.event === "question_done") {
        const item = ev.data.result;
        setActiveRun((prev) => {
          if (!prev) return prev;
          const nextResults = [...prev.results, item];
          const n = nextResults.length;
          return {
            summary: {
              ...prev.summary,
              question_count: n,
              avg_factual_score:
                nextResults.reduce((s, r) => s + r.factual_score, 0) / n,
              avg_citation_score:
                nextResults.reduce((s, r) => s + r.citation_score, 0) / n,
              avg_latency_ms: Math.round(
                nextResults.reduce((s, r) => s + r.latency_ms, 0) / n,
              ),
              total_cache_hits: nextResults.reduce(
                (s, r) => s + r.cache_hits,
                0,
              ),
            },
            results: nextResults,
          };
        });
      } else if (ev.event === "eval_done") {
        setActiveRun(ev.data);
        setExperimentId(ev.data.summary.id);
        setBaselineId((prev) => prev || ev.data.summary.id);
      }
    };

    const res = await runBenchmarkStream(
      {
        label: label.trim() || "experiment",
        provider,
        architecture,
        engine,
        cache_enabled: cacheEnabled,
        max_file_lines: maxFileLines,
        structured_output: structuredOutput,
        max_turns: maxTurns,
        temperature: 0.0,
        limit,
        use_llm_judge: useJudge,
        judge_provider: judgeProvider,
      },
      handleEvent,
      controller.signal,
    );

    if (abortRef.current === controller) {
      abortRef.current = null;
    }
    setIsRunning(false);
    setProgressInfo(null);

    if (!res.ok) {
      setErrorMsg(res.detail);
    } else {
      const updated = await listBenchmarkRuns();
      setRuns(updated);
      if (updated.length > 0) {
        setBaselineId((prev) => prev || updated[updated.length - 1].id);
      }
    }
  }

  const baselineSummary = runs.find((r) => r.id === baselineId) ?? null;
  const experimentSummary = runs.find((r) => r.id === experimentId) ?? null;
  const [beforeRun, afterRun] =
    baselineSummary && experimentSummary && baselineSummary.id !== experimentSummary.id
      ? [baselineSummary, experimentSummary].sort(
          (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
        )
      : [null, null];

  const allResults: QuestionEvalResult[] = activeRun?.results ?? [];
  const visibleResults = allResults.filter((r) =>
    onlyFailures ? r.factual_score < 1.0 || r.citation_score < 1.0 || Boolean(r.error) : true,
  );

  const totalToolCalls = allResults.reduce((s, r) => s + r.tool_call_count, 0);
  const p95Latency = computeP95(allResults.map((r) => r.latency_ms));

  const categories = ["direct_file", "multi_file", "unanswerable"].map((cat) => {
    const items = allResults.filter((r) => r.category === cat);
    const count = items.length;
    return {
      category: cat,
      count,
      factual: count ? items.reduce((s, r) => s + r.factual_score, 0) / count : 0,
      citation: count ? items.reduce((s, r) => s + r.citation_score, 0) / count : 0,
    };
  });

  const progressPct =
    progressInfo && progressInfo.total > 0
      ? Math.round((allResults.length / progressInfo.total) * 100)
      : 0;

  return (
    <main className="frame">
      <div className="intro">
        <h1>20-Question Benchmark</h1>
        <p>
          Phase 5: Stream per-question evaluations live, track factual vs.
          citation accuracy, and inspect observability metrics and Before/After
          deltas.
        </p>
      </div>

      <div className="roadmap explorer-layout eval-layout">
        <aside className="phases" aria-label="Saved benchmark runs">
          <h2>Saved runs ({runs.length})</h2>
          <ul className="session-list">
            {runs.map((r) => (
              <li
                key={r.id}
                className="session-item"
                data-active={activeRun?.summary.id === r.id}
              >
                <button
                  type="button"
                  className="session-open"
                  onClick={() => void handleSelectRun(r.id)}
                >
                  <strong>{r.label}</strong>
                  <span>
                    F {Math.round(r.avg_factual_score * 100)}% · C{" "}
                    {Math.round(r.avg_citation_score * 100)}% · {r.avg_latency_ms}ms ·{" "}
                    {formatRunTime(r.created_at)}
                  </span>
                </button>
                <button
                  type="button"
                  className="session-del"
                  aria-label={`Delete run ${r.label}`}
                  onClick={() => void handleDeleteRun(r.id)}
                >
                  ×
                </button>
              </li>
            ))}
            {runs.length === 0 && (
              <li className="session-empty">
                No benchmark runs yet. Run a baseline on the right.
              </li>
            )}
          </ul>

          {dataset && (
            <div className="contract-box">
              <h3>Dataset</h3>
              <dl>
                <div>
                  <dt>{dataset.repo}</dt>
                  <dd>Commit: {dataset.commit_sha.slice(0, 10)}</dd>
                </div>
                <div>
                  <dt>{dataset.questions.length} questions</dt>
                  <dd>7 direct · 8 multi-file · 5 unanswerable</dd>
                </div>
              </dl>
            </div>
          )}

          <SidebarFaq />
        </aside>

        <div className="lessons">
          <section className="lesson eval-topbar" aria-labelledby="eval-run-title">
            <div className="eval-topbar-head">
              <div>
                <p className="lesson-position">
                  POST /api/eval/run/stream · Live SSE benchmark
                </p>
                <h2 id="eval-run-title">Configure experiment run</h2>
              </div>

              <div className="eval-topbar-actions">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={isRunning}
                  onClick={() => void handleRunBenchmark()}
                >
                  {isRunning
                    ? `Streaming ${allResults.length} / ${limit}...`
                    : `Run ${limit}-Question Benchmark (SSE)`}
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
            </div>

            <div className="eval-topbar-controls">
              <label className="knob-item">
                <span>Run label</span>
                <input
                  type="text"
                  placeholder="baseline, cached-150..."
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                />
              </label>

              <label className="knob-item">
                <span>Provider</span>
                <select
                  className="knob-select"
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as Provider)}
                >
                  <option value="ollama">Ollama (local)</option>
                  <option value="groq">Groq (cloud)</option>
                </select>
              </label>

              <label className="knob-item">
                <span>Architecture</span>
                <select
                  className="knob-select"
                  value={architecture}
                  onChange={(e) => setArchitecture(e.target.value as ToolArchitecture)}
                >
                  <option value="single_agent">single_agent</option>
                  <option value="plan_execute">plan_execute</option>
                  <option value="agents_as_tools">agents_as_tools</option>
                  <option value="handoffs">handoffs</option>
                </select>
              </label>

              <label className="knob-item">
                <span>Engine</span>
                <select
                  className="knob-select"
                  value={engine}
                  onChange={(e) => setEngine(e.target.value as AgentEngine)}
                >
                  <option value="openai_agents">openai_agents</option>
                  <option value="pydantic_ai">pydantic_ai</option>
                </select>
              </label>

              <label className="knob-item">
                <span>Questions</span>
                <select
                  className="knob-select"
                  value={limit}
                  onChange={(e) => setLimit(Number(e.target.value))}
                >
                  <option value={3}>3 (quick smoke)</option>
                  <option value={5}>5 (sample)</option>
                  <option value={10}>10 (half set)</option>
                  <option value={20}>20 (full set)</option>
                </select>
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
            </div>

            <div className="eval-topbar-options">
              <label className="stream-toggle">
                <input
                  type="checkbox"
                  checked={cacheEnabled}
                  onChange={(e) => setCacheEnabled(e.target.checked)}
                />
                Enable GitHub evidence cache
              </label>
              <label className="stream-toggle">
                <input
                  type="checkbox"
                  checked={structuredOutput}
                  onChange={(e) => setStructuredOutput(e.target.checked)}
                />
                Structured output (output_type)
              </label>
              <label className="stream-toggle">
                <input
                  type="checkbox"
                  checked={useJudge}
                  onChange={(e) => setUseJudge(e.target.checked)}
                />
                Score with LLM Judge
              </label>
              {useJudge && (
                <select
                  className="knob-select"
                  style={{ width: "auto" }}
                  value={judgeProvider}
                  onChange={(e) => setJudgeProvider(e.target.value as Provider)}
                >
                  <option value="ollama">Judge: Ollama</option>
                  <option value="groq">Judge: Groq</option>
                </select>
              )}
            </div>

            {isRunning && progressInfo && (
              <div className="eval-progress-wrap">
                <div className="composer-meta">
                  <span>
                    {progressInfo.currentId
                      ? `Running ${progressInfo.index}/${progressInfo.total} · ${progressInfo.currentId} (${progressInfo.category})`
                      : progressInfo.question}
                  </span>
                  <span>{progressPct}%</span>
                </div>
                <div className="eval-progress-track">
                  <div
                    className="eval-progress-fill"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                {progressInfo.currentId && (
                  <p className="tree-meta">{progressInfo.question}</p>
                )}
              </div>
            )}

            {errorMsg && (
              <div className="checkpoint" data-tone="error">
                <h3>Benchmark error</h3>
                <p>{errorMsg}</p>
              </div>
            )}
          </section>

          {runs.length >= 2 && (
            <div className="view-tabs" role="tablist" aria-label="Eval views" style={{ marginTop: 0 }}>
              <button
                type="button"
                role="tab"
                aria-selected={evalTab === "observability"}
                onClick={() => setEvalTab("observability")}
              >
                Observability
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={evalTab === "compare"}
                onClick={() => setEvalTab("compare")}
              >
                Before vs. After ({runs.length} runs)
              </button>
            </div>
          )}

          {evalTab === "compare" && runs.length >= 2 && (
            <section className="lesson response-panel" aria-labelledby="diff-title">
              <div className="flow-header">
                <div>
                  <p className="lesson-position">
                    {beforeRun && afterRun
                      ? `Before (${formatRunTime(beforeRun.created_at)}) -> After (${formatRunTime(afterRun.created_at)})`
                      : "Select two runs to compare (auto-ordered by timestamp)"}
                  </p>
                  <h2 id="diff-title" className="response-heading">
                    Before vs. After Comparison
                  </h2>
                </div>
                <button
                  type="button"
                  className="knobs-reset"
                  onClick={() => {
                    if (runs.length >= 2) {
                      setBaselineId(runs[1].id);
                      setExperimentId(runs[0].id);
                    }
                  }}
                >
                  Pair Latest vs Previous
                </button>
              </div>

              <div className="eval-topbar-controls" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(14rem, 1fr))" }}>
                <label className="knob-item">
                  <span>Run A (Before)</span>
                  <select
                    className="knob-select"
                    value={baselineId}
                    onChange={(e) => setBaselineId(e.target.value)}
                  >
                    {runs.map((r) => (
                      <option key={r.id} value={r.id}>
                        {formatRunTime(r.created_at)} · {r.label} ({r.question_count}q · cache={r.cache_enabled ? "on" : "off"})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="knob-item">
                  <span>Run B (After)</span>
                  <select
                    className="knob-select"
                    value={experimentId}
                    onChange={(e) => setExperimentId(e.target.value)}
                  >
                    {runs.map((r) => (
                      <option key={r.id} value={r.id}>
                        {formatRunTime(r.created_at)} · {r.label} ({r.question_count}q · cache={r.cache_enabled ? "on" : "off"})
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {beforeRun && afterRun ? (
                <>

              <div className="kpi-grid">
                {(() => {
                  const fDelta = Math.round(
                    (afterRun.avg_factual_score - beforeRun.avg_factual_score) * 100,
                  );
                  const cDelta = Math.round(
                    (afterRun.avg_citation_score - beforeRun.avg_citation_score) * 100,
                  );
                  const lDelta = afterRun.avg_latency_ms - beforeRun.avg_latency_ms;
                  return (
                    <>
                      <div className="kpi-card">
                        <span>Factual delta</span>
                        <strong className={fDelta > 0 ? "delta-good" : fDelta < 0 ? "delta-bad" : ""}>
                          {fDelta > 0 ? `+${fDelta}%` : `${fDelta}%`}
                        </strong>
                        <small>
                          {Math.round(beforeRun.avg_factual_score * 100)}% -&gt;{" "}
                          {Math.round(afterRun.avg_factual_score * 100)}%
                        </small>
                      </div>
                      <div className="kpi-card">
                        <span>Citation delta</span>
                        <strong className={cDelta > 0 ? "delta-good" : cDelta < 0 ? "delta-bad" : ""}>
                          {cDelta > 0 ? `+${cDelta}%` : `${cDelta}%`}
                        </strong>
                        <small>
                          {Math.round(beforeRun.avg_citation_score * 100)}% -&gt;{" "}
                          {Math.round(afterRun.avg_citation_score * 100)}%
                        </small>
                      </div>
                      <div className="kpi-card">
                        <span>Latency delta</span>
                        <strong className={lDelta < 0 ? "delta-good" : lDelta > 0 ? "delta-bad" : ""}>
                          {lDelta > 0 ? `+${lDelta} ms` : `${lDelta} ms`}
                        </strong>
                        <small>
                          {beforeRun.avg_latency_ms}ms -&gt; {afterRun.avg_latency_ms}ms
                        </small>
                      </div>
                      <div className="kpi-card">
                        <span>Cache hits (After)</span>
                        <strong>{afterRun.total_cache_hits}</strong>
                        <small>
                          cache={String(afterRun.cache_enabled)} · lines={afterRun.max_file_lines}
                        </small>
                      </div>
                    </>
                  );
                })()}
              </div>

              <div className="charts-grid" style={{ marginTop: "0.85rem" }}>
                <div className="chart-box">
                  <h3>Accuracy: Before vs. After (%)</h3>
                  <div className="chart-canvas-wrap">
                    <Line
                      options={darkLineOptions}
                      data={{
                        labels: ["Factual %", "Citation %"],
                        datasets: [
                          {
                            label: `${beforeRun.label} (${formatRunTime(beforeRun.created_at)})`,
                            data: [
                              Math.round(beforeRun.avg_factual_score * 100),
                              Math.round(beforeRun.avg_citation_score * 100),
                            ],
                            borderColor: CHART_COLORS.white,
                            backgroundColor: CHART_COLORS.whiteAlpha,
                            pointRadius: 4,
                            tension: 0.25,
                            fill: true,
                          },
                          {
                            label: `${afterRun.label} (${formatRunTime(afterRun.created_at)})`,
                            data: [
                              Math.round(afterRun.avg_factual_score * 100),
                              Math.round(afterRun.avg_citation_score * 100),
                            ],
                            borderColor: CHART_COLORS.signal,
                            backgroundColor: CHART_COLORS.signalAlpha,
                            pointRadius: 4,
                            tension: 0.25,
                            fill: true,
                          },
                        ],
                      }}
                    />
                  </div>
                </div>

                <div className="chart-box">
                  <h3>Avg Latency (ms)</h3>
                  <div className="chart-canvas-wrap">
                    <Line
                      options={darkLineOptions}
                      data={{
                        labels: [
                          `${beforeRun.label} (${formatRunTime(beforeRun.created_at)})`,
                          `${afterRun.label} (${formatRunTime(afterRun.created_at)})`,
                        ],
                        datasets: [
                          {
                            label: "Avg Latency (ms)",
                            data: [
                              beforeRun.avg_latency_ms,
                              afterRun.avg_latency_ms,
                            ],
                            borderColor: CHART_COLORS.signal,
                            backgroundColor: CHART_COLORS.signalAlpha,
                            pointBackgroundColor: [CHART_COLORS.white, CHART_COLORS.signal],
                            pointRadius: 5,
                            tension: 0.25,
                            fill: true,
                          },
                        ],
                      }}
                    />
                  </div>
                </div>
              </div>
                </>
              ) : (
                <p className="answer-hint">
                  Select two different runs above to compare factual score, citation score, and latency deltas.
                </p>
              )}
            </section>
          )}

          {activeRun && (evalTab === "observability" || runs.length < 2) && (
            <section className="lesson response-panel eval-full" aria-labelledby="run-results-title">
              <div className="flow-header">
                <div>
                  <p className="lesson-position">
                    {activeRun.summary.provider} ({activeRun.summary.model}) ·{" "}
                    {activeRun.summary.architecture} ·{" "}
                    {activeRun.summary.engine ?? "openai_agents"} · cache=
                    {String(activeRun.summary.cache_enabled)} · structured=
                    {String(activeRun.summary.structured_output ?? true)} · lines=
                    {activeRun.summary.max_file_lines}
                  </p>
                  <h2 id="run-results-title" className="response-heading">
                    Observability: {activeRun.summary.label}
                  </h2>
                </div>
                <div className="knobs-header-actions">
                  <label className="stream-toggle">
                    <input
                      type="checkbox"
                      checked={onlyFailures}
                      onChange={(e) => setOnlyFailures(e.target.checked)}
                    />
                    Show failures only
                  </label>
                  <button
                    type="button"
                    className="knobs-reset"
                    onClick={() => void handleCopyRun("json")}
                  >
                    {copiedKind === "json" ? "Copied JSON" : "Copy JSON"}
                  </button>
                  <button
                    type="button"
                    className="knobs-reset"
                    onClick={() => void handleCopyRun("md")}
                  >
                    {copiedKind === "md" ? "Copied MD" : "Copy MD"}
                  </button>
                  <button
                    type="button"
                    className="knobs-reset"
                    onClick={() => handleDownloadRun("json")}
                  >
                    Download JSON
                  </button>
                  <button
                    type="button"
                    className="knobs-reset"
                    onClick={() => handleDownloadRun("md")}
                  >
                    Download MD
                  </button>
                </div>
              </div>

              <div className="kpi-grid">
                <div className="kpi-card">
                  <span>Factual score</span>
                  <strong>{Math.round(activeRun.summary.avg_factual_score * 100)}%</strong>
                  <small>{activeRun.summary.question_count} questions</small>
                </div>
                <div className="kpi-card">
                  <span>Citation score</span>
                  <strong>{Math.round(activeRun.summary.avg_citation_score * 100)}%</strong>
                  <small>Grounding accuracy</small>
                </div>
                <div className="kpi-card">
                  <span>Avg / P95 latency</span>
                  <strong>{activeRun.summary.avg_latency_ms} ms</strong>
                  <small>P95: {p95Latency} ms</small>
                </div>
                <div className="kpi-card">
                  <span>Tools / Cache hits</span>
                  <strong>
                    {totalToolCalls} / {activeRun.summary.total_cache_hits}
                  </strong>
                  <small>GitHub calls saved</small>
                </div>
              </div>

              <div className="knobs-panel" style={{ marginTop: "0.9rem" }}>
                <div className="knobs-header">
                  <h3>Save Run &amp; Reason to Git (docs/eval_runs/)</h3>
                  <div className="knobs-header-actions">
                    <button
                      type="button"
                      className="knobs-reset"
                      disabled={isAnalyzing}
                      onClick={() => void handleAnalyzeRun()}
                    >
                      {isAnalyzing ? "Analyzing misses..." : "Analyze Misses with AI"}
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ padding: "0.3rem 0.75rem", fontSize: "0.78rem" }}
                      disabled={isArchiving}
                      onClick={() => void handleArchiveRun()}
                    >
                      {isArchiving ? "Saving..." : "Save to docs/eval_runs/"}
                    </button>
                  </div>
                </div>
                <textarea
                  className="instructions-input"
                  rows={4}
                  placeholder="Write root-cause notes manually, or click 'Analyze Misses with AI' to draft them before saving to docs/eval_runs/..."
                  value={archiveNotes}
                  onChange={(e) => {
                    setArchiveNotes(e.target.value);
                    setArchiveMode("manual");
                  }}
                />
                {archiveStatus && (
                  <p className="tree-meta" style={{ marginTop: "0.45rem", color: archiveStatus.startsWith("Error:") ? "#ff6b6b" : "var(--signal)" }}>
                    {archiveStatus}
                  </p>
                )}
              </div>

              {allResults.length > 0 && (
                <div className="charts-grid">
                  <div className="chart-box">
                    <h3>Factual vs. Citation per question (%)</h3>
                    <div className="chart-canvas-wrap">
                      <Line
                        options={darkLineOptions}
                        data={{
                          labels: allResults.map((r) => r.id),
                          datasets: [
                            {
                              label: "Factual %",
                              data: allResults.map((r) =>
                                Math.round(r.factual_score * 100),
                              ),
                              borderColor: CHART_COLORS.signal,
                              backgroundColor: CHART_COLORS.signalAlpha,
                              pointBackgroundColor: allResults.map((r) =>
                                r.factual_score < 1
                                  ? CHART_COLORS.coral
                                  : CHART_COLORS.signal,
                              ),
                              pointRadius: 4,
                              tension: 0.25,
                              fill: true,
                            },
                            {
                              label: "Citation %",
                              data: allResults.map((r) =>
                                Math.round(r.citation_score * 100),
                              ),
                              borderColor: CHART_COLORS.white,
                              backgroundColor: CHART_COLORS.whiteAlpha,
                              pointRadius: 4,
                              tension: 0.25,
                              fill: true,
                            },
                          ],
                        }}
                      />
                    </div>
                  </div>

                  <div className="chart-box">
                    <h3>Latency (ms) per question</h3>
                    <div className="chart-canvas-wrap">
                      <Line
                        options={darkLineOptions}
                        data={{
                          labels: allResults.map((r) => r.id),
                          datasets: [
                            {
                              label: "Latency (ms)",
                              data: allResults.map((r) => r.latency_ms),
                              borderColor: CHART_COLORS.signal,
                              backgroundColor: CHART_COLORS.signalAlpha,
                              pointBackgroundColor: allResults.map((r) =>
                                r.error ? CHART_COLORS.coral : CHART_COLORS.signal,
                              ),
                              pointRadius: 4,
                              tension: 0.25,
                              fill: true,
                            },
                          ],
                        }}
                      />
                    </div>
                  </div>
                </div>
              )}

              {allResults.length > 0 && (
                <div className="charts-grid">
                  <div className="chart-box">
                    <h3>Accuracy by Category (%)</h3>
                    <div className="category-rows">
                      {categories.map((c) => {
                        const factualPct = Math.round(c.factual * 100);
                        const citationPct = Math.round(c.citation * 100);
                        return (
                          <div
                            key={c.category}
                            className="category-row"
                            data-empty={c.count === 0}
                          >
                            <div className="category-row-head">
                              <strong>{c.category}</strong>
                              <span>
                                {c.count > 0 ? `${c.count} questions` : "— (not run)"}
                              </span>
                            </div>
                            {c.count > 0 && (
                              <div className="category-bars">
                                <div className="category-bar-line">
                                  <span className="category-bar-label">Factual</span>
                                  <div className="category-bar-track">
                                    <div
                                      className="category-bar-fill factual"
                                      style={{ width: `${factualPct}%` }}
                                    />
                                  </div>
                                  <strong className="category-bar-val">{factualPct}%</strong>
                                </div>
                                <div className="category-bar-line">
                                  <span className="category-bar-label">Citation</span>
                                  <div className="category-bar-track">
                                    <div
                                      className="category-bar-fill citation"
                                      style={{ width: `${citationPct}%` }}
                                    />
                                  </div>
                                  <strong className="category-bar-val">{citationPct}%</strong>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {runs.length >= 2 && (
                    <div className="chart-box">
                      <h3>Accuracy Trend Across Saved Runs (%)</h3>
                      <div className="chart-canvas-wrap">
                        <Line
                          options={darkLineOptions}
                          data={{
                            labels: [...runs].reverse().map((r) => r.label),
                            datasets: [
                              {
                                label: "Factual %",
                                data: [...runs]
                                  .reverse()
                                  .map((r) => Math.round(r.avg_factual_score * 100)),
                                borderColor: CHART_COLORS.signal,
                                backgroundColor: CHART_COLORS.signalAlpha,
                                tension: 0.25,
                                fill: true,
                              },
                              {
                                label: "Citation %",
                                data: [...runs]
                                  .reverse()
                                  .map((r) => Math.round(r.avg_citation_score * 100)),
                                borderColor: CHART_COLORS.white,
                                backgroundColor: CHART_COLORS.whiteAlpha,
                                tension: 0.25,
                              },
                            ],
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="eval-table-wrap">
                <table className="eval-table">
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Category</th>
                      <th>Factual</th>
                      <th>Citation</th>
                      <th>Tools</th>
                      <th>Cache</th>
                      <th>Latency</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleResults.map((r) => {
                      const passed = r.factual_score >= 1 && r.citation_score >= 1 && !r.error;
                      return (
                        <tr key={r.id}>
                          <td>
                            <strong>{r.id}</strong>{" "}
                            <span
                              className="status-badge inline"
                              data-tone={passed ? "ok" : "error"}
                            >
                              {passed ? "PASS" : "MISS"}
                            </span>
                          </td>
                          <td>{r.category}</td>
                          <td>{Math.round(r.factual_score * 100)}%</td>
                          <td>{Math.round(r.citation_score * 100)}%</td>
                          <td>{r.tool_call_count}</td>
                          <td>{r.cache_hits}</td>
                          <td>{r.latency_ms} ms</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="eval-details-list">
                {visibleResults.map((r) => (
                  <details className="payload-preview" key={r.id}>
                    <summary>
                      {r.id} ({r.category}) · Factual {Math.round(r.factual_score * 100)}% ·
                      Citation {Math.round(r.citation_score * 100)}% — {r.question}
                    </summary>
                    <div className="checkpoint" data-tone={r.error ? "error" : undefined}>
                      <h3>{r.error ? "Error" : "Answer"}</h3>
                      <p className="answer-body">{r.error || r.answer}</p>
                      <p className="answer-hint">
                        <strong>Expected facts:</strong> {r.expected_facts.join(", ")} ·{" "}
                        <strong>Expected paths:</strong>{" "}
                        {r.expected_paths.length > 0 ? r.expected_paths.join(", ") : "(none — unanswerable)"}
                      </p>
                      {r.judge_rationale && (
                        <p className="answer-hint">
                          <strong>LLM Judge ({r.judge_factual}/5 · {r.judge_citation}/5):</strong>{" "}
                          {r.judge_rationale}
                        </p>
                      )}
                    </div>
                  </details>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
