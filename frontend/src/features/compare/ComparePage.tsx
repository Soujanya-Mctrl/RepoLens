import { useEffect, useRef, useState } from "react";
import { Line, Radar } from "react-chartjs-2";
import { SidebarFaq } from "../../components/SidebarFaq";
import {
  type AgentEngine,
  type CompareResponse,
  type CompareResultItem,
  type CompareStreamEvent,
  type EvaluatedCandidate,
  type Provider,
  type ToolArchitecture,
  type UsageMetrics,
  executeCompareStream,
  executeJudge,
} from "../../lib/api";
import {
  CHART_COLORS,
  darkLineOptions,
  darkRadarOptions,
} from "../../lib/charts";

const ALL_ARCHITECTURES: Array<{ id: ToolArchitecture; label: string }> = [
  { id: "single_agent", label: "single_agent" },
  { id: "plan_execute", label: "plan_execute" },
  { id: "agents_as_tools", label: "agents_as_tools" },
  { id: "handoffs", label: "handoffs" },
];

const ALL_PROVIDERS: Array<{ id: Provider; label: string }> = [
  { id: "ollama", label: "Ollama (local)" },
  { id: "groq", label: "Groq (cloud)" },
];

const ALL_ENGINES: Array<{ id: AgentEngine; label: string }> = [
  { id: "openai_agents", label: "OpenAI Agents SDK" },
  { id: "pydantic_ai", label: "Pydantic AI" },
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

type CompareAxis = "architectures" | "providers" | "engines" | "structured" | "model_retry";
type RunTag = "warm" | "cold-start";
type HumanVerdict = "pass" | "partial" | "fail";

function formatTargetLabel(item: CompareResultItem, axis: CompareAxis): string {
  if (axis === "model_retry") {
    return item.output_retry === false ? "ModelRetry = false" : "ModelRetry = true";
  }
  if (axis === "structured") {
    return item.structured_output === false ? "output_type = false" : "output_type = true";
  }
  if (axis === "engines") {
    return item.engine === "pydantic_ai" ? "Pydantic AI" : "OpenAI Agents SDK";
  }
  return axis === "providers"
    ? `${item.provider}${item.model ? ` (${item.model})` : ""}`
    : item.architecture;
}

export function ComparePage() {
  const [compareAxis, setCompareAxis] = useState<CompareAxis>("architectures");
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
  const [singleProvider, setSingleProvider] = useState<Provider>("ollama");
  const [selectedProviders, setSelectedProviders] = useState<Provider[]>([
    "ollama",
    "groq",
  ]);
  const [singleArch, setSingleArch] = useState<ToolArchitecture>("single_agent");
  const [singleEngine, setSingleEngine] = useState<AgentEngine>("pydantic_ai");
  const [runTag, setRunTag] = useState<RunTag>("warm");

  const [parallel, setParallel] = useState<boolean>(true);
  const [maxTurns, setMaxTurns] = useState<number>(6);
  const [temperature, setTemperature] = useState<number>(0.2);
  const [maxFileLines, setMaxFileLines] = useState<number>(150);

  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [report, setReport] = useState<CompareResponse | null>(null);
  const [verdicts, setVerdicts] = useState<Record<string, HumanVerdict>>({});
  const [copiedMd, setCopiedMd] = useState<boolean>(false);

  const [referenceAnswer, setReferenceAnswer] = useState<string>("");
  const [judgeProvider, setJudgeProvider] = useState<Provider>("ollama");
  const [isJudging, setIsJudging] = useState<boolean>(false);
  const [judgeError, setJudgeError] = useState<string>("");
  const [judgeResults, setJudgeResults] = useState<Record<string, EvaluatedCandidate>>({});
  const [bertAvailable, setBertAvailable] = useState<boolean | null>(null);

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

  function toggleProvider(prov: Provider) {
    setSelectedProviders((prev) => {
      if (prev.includes(prov)) {
        return prev.length > 1 ? prev.filter((item) => item !== prov) : prev;
      }
      return [...prev, prov];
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
    setJudgeResults({});
    setJudgeError("");
    setBertAvailable(null);

    const activeProviders =
      compareAxis === "providers" ? selectedProviders : [singleProvider];
    const structuredArch: ToolArchitecture =
      singleArch === "hitl" ? "hitl" : "plan_execute";
    const activeArchs =
      compareAxis === "architectures"
        ? selectedArchs
        : [compareAxis === "structured" ? structuredArch : singleArch];
    const activeEngines: AgentEngine[] =
      compareAxis === "model_retry"
        ? ["pydantic_ai"]
        : compareAxis === "engines"
          ? ["openai_agents", "pydantic_ai"]
          : [compareAxis === "structured" ? singleEngine : "openai_agents"];
    const activeStructured: boolean[] =
      compareAxis === "structured" ? [true, false] : [true];
    const activeRetries: boolean[] =
      compareAxis === "model_retry" ? [true, false] : [true];

    const makeStub = (
      targetId: string,
      prov: Provider,
      arch: ToolArchitecture,
      eng: AgentEngine,
      so: boolean,
      rt: boolean = true,
    ): CompareResultItem => ({
      target_id: targetId,
      architecture: arch,
      engine: eng,
      structured_output: so,
      output_retry: rt,
      provider: prov,
      model: "",
      status: "running",
      latency_ms: 0,
      ttft_ms: null,
      usage: null,
      tool_call_count: 0,
      citation_count: 0,
      answer_chars: 0,
      has_citations: false,
      answer: "",
      plan: null,
      tool_calls: [],
      citations: [],
      error: null,
    });

    const initialTargets: CompareResultItem[] =
      compareAxis === "model_retry"
        ? activeRetries.map((rt) =>
            makeStub(
              `${singleProvider}:${singleArch}:pydantic_ai:${rt ? "retry" : "no-retry"}`,
              singleProvider,
              singleArch,
              "pydantic_ai",
              true,
              rt,
            ),
          )
        : compareAxis === "structured"
        ? activeStructured.map((so) =>
            makeStub(
              `${singleProvider}:${structuredArch}:${singleEngine}:${so ? "structured" : "plain"}`,
              singleProvider,
              structuredArch,
              singleEngine,
              so,
            ),
          )
        : compareAxis === "engines"
          ? activeEngines.map((eng) =>
              makeStub(`${singleProvider}:${singleArch}:${eng}`, singleProvider, singleArch, eng, true),
            )
          : compareAxis === "providers"
            ? activeProviders.map((prov) =>
                makeStub(`${prov}:${singleArch}`, prov, singleArch, "openai_agents", true),
              )
            : activeArchs.map((arch) =>
                makeStub(`${singleProvider}:${arch}`, singleProvider, arch, "openai_agents", true),
              );

    setReport({
      repo: repoSlug.trim(),
      commit_sha: commitSha.trim(),
      parallel,
      total_wall_ms: 0,
      results: initialTargets,
    });

    const handleStream = (ev: CompareStreamEvent) => {
      if (ev.event === "start") {
        setReport((prev) => {
          if (!prev) return prev;
          const modelById = new Map(
            ev.data.targets.map((t) => [t.id, t.model]),
          );
          return {
            ...prev,
            repo: ev.data.repo,
            commit_sha: ev.data.commit_sha,
            parallel: ev.data.parallel,
            results: prev.results.map((r) => ({
              ...r,
              model: modelById.get(r.target_id) || r.model,
            })),
          };
        });
      } else if (ev.event === "compare_done") {
        setReport((prev) =>
          prev ? { ...prev, total_wall_ms: ev.data.total_wall_ms } : prev,
        );
      } else if (ev.event === "arch_event") {
        const { target_id, kind, elapsed_ms, payload } = ev.data;
        setReport((prev) => {
          if (!prev) return prev;
          const nextResults = prev.results.map((item) => {
            if (item.target_id !== target_id) return item;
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
                ttft_ms: item.ttft_ms ?? elapsed_ms,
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
              const usage =
                payload.usage && typeof payload.usage === "object"
                  ? (payload.usage as UsageMetrics)
                  : item.usage;
              const ttft =
                typeof payload.ttft_ms === "number"
                  ? payload.ttft_ms
                  : item.ttft_ms;
              return {
                ...item,
                status: "ok",
                latency_ms: elapsed_ms,
                ttft_ms: ttft,
                usage,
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
          return {
            ...prev,
            total_wall_ms: Math.max(prev.total_wall_ms, elapsed_ms),
            results: nextResults,
          };
        });
      }
    };

    const res = await executeCompareStream(
      {
        message: message.trim(),
        repo: repoSlug.trim(),
        commit: commitSha.trim() || undefined,
        providers: activeProviders,
        architectures: activeArchs,
        engines: activeEngines,
        structured_outputs: activeStructured,
        output_retries: activeRetries,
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

  async function handleRunJudge() {
    if (!report || isJudging) return;
    const candidates = report.results
      .filter((r) => r.status === "ok" && r.answer.trim())
      .map((r) => ({
        id: r.target_id,
        answer: r.answer,
        citations: r.citations,
        evidence_text: r.tool_calls
          .map((c) => c.output || c.output_preview)
          .filter(Boolean)
          .join("\n\n"),
      }));

    if (candidates.length === 0) return;

    setIsJudging(true);
    setJudgeError("");
    try {
      const res = await executeJudge({
        question: message.trim(),
        reference_answer: referenceAnswer.trim() || undefined,
        judge_provider: judgeProvider,
        candidates,
      });
      const map: Record<string, EvaluatedCandidate> = {};
      for (const item of res.results) {
        map[item.id] = item;
      }
      setJudgeResults(map);
      setBertAvailable(res.bert_available);
    } catch (err) {
      setJudgeError(err instanceof Error ? err.message : "Evaluation failed.");
    } finally {
      setIsJudging(false);
    }
  }

  function handleCopyMarkdown() {
    if (!report) return;
    const header =
      "| Target | Model | Run | Status | TTFT (ms) | Latency (ms) | Tools | Citations | Tokens | Judge (F/C) | BERT F1 |\n" +
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |";
    const rows = report.results.map((r) => {
      const j = judgeResults[r.target_id];
      const judgeStr = j?.verdict
        ? `${j.verdict.factual_correctness}/5 · ${j.verdict.citation_support}/5`
        : "N/A";
      const bertStr = j?.bert_score ? j.bert_score.f1.toFixed(3) : "N/A";
      const tokStr =
        r.usage?.total_tokens !== null && r.usage?.total_tokens !== undefined
          ? String(r.usage.total_tokens)
          : "N/A";
      const ttftStr =
        r.ttft_ms !== null && r.ttft_ms !== undefined ? String(r.ttft_ms) : "N/A";
      const tag = r.provider === "ollama" ? runTag : "cloud";
      return `| ${formatTargetLabel(r, compareAxis)} | ${r.model || "N/A"} | ${tag} | ${r.status} | ${ttftStr} | ${r.latency_ms} | ${r.tool_call_count} | ${r.citation_count} | ${tokStr} | ${judgeStr} | ${bertStr} |`;
    });
    const md = `**Repo:** \`${report.repo}\` @ \`${report.commit_sha.slice(0, 10)}\`\n**Prompt:** ${message.trim()}\n\n${header}\n${rows.join("\n")}`;
    void navigator.clipboard?.writeText(md).then(() => {
      setCopiedMd(true);
      window.setTimeout(() => setCopiedMd(false), 1800);
    });
  }

  const results = report?.results ?? [];
  const okResults = results.filter((r) => r.status === "ok");
  const maxLatency = Math.max(1, ...results.map((r) => r.latency_ms));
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
          Compare tool-calling architectures or local Ollama vs. cloud Groq
          under identical pinned commits—with TTFT, token usage, LLM-as-a-Judge,
          and BERTScore.
        </p>
      </div>

      <div className="roadmap">
        <aside className="phases" aria-label="Evaluation configuration">
          <h2>Compare axis</h2>
          <div className="axis-switch">
            <select
              aria-label="Compare axis"
              className="knob-select"
              value={compareAxis}
              onChange={(e) => setCompareAxis(e.target.value as CompareAxis)}
            >
              <option value="architectures">Architectures (1-4 modes)</option>
              <option value="providers">Ollama vs Groq</option>
              <option value="engines">OpenAI vs Pydantic AI</option>
              <option value="structured">output_type (true vs false)</option>
              <option value="model_retry">ModelRetry (true vs false)</option>
            </select>
          </div>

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

          {compareAxis === "model_retry" ? (
            <>
              <div className="contract-box">
                <h3>Provider</h3>
                <select
                  className="knob-select"
                  value={singleProvider}
                  onChange={(e) => setSingleProvider(e.target.value as Provider)}
                >
                  {ALL_PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="contract-box">
                <h3>Architecture</h3>
                <select
                  className="knob-select"
                  value={singleArch}
                  onChange={(e) => setSingleArch(e.target.value as ToolArchitecture)}
                >
                  {ALL_ARCHITECTURES.map((arch) => (
                    <option key={arch.id} value={arch.id}>
                      {arch.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="contract-box">
                <h3>Pydantic AI validator</h3>
                <p className="field-hint">
                  Compares @agent.output_validator with ModelRetry = true vs false
                </p>
              </div>
            </>
          ) : compareAxis === "structured" ? (
            <>
              <div className="contract-box">
                <h3>Provider</h3>
                <select
                  className="knob-select"
                  value={singleProvider}
                  onChange={(e) => setSingleProvider(e.target.value as Provider)}
                >
                  {ALL_PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="contract-box">
                <h3>Engine</h3>
                <select
                  className="knob-select"
                  value={singleEngine}
                  onChange={(e) => setSingleEngine(e.target.value as AgentEngine)}
                >
                  {ALL_ENGINES.map((eng) => (
                    <option key={eng.id} value={eng.id}>
                      {eng.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="contract-box">
                <h3>Planner comparison</h3>
                <p className="field-hint">
                  Runs plan_execute with output_type = true vs output_type = false
                </p>
              </div>
            </>
          ) : compareAxis === "engines" ? (
            <>
              <div className="contract-box">
                <h3>Provider</h3>
                <select
                  className="knob-select"
                  value={singleProvider}
                  onChange={(e) => setSingleProvider(e.target.value as Provider)}
                >
                  {ALL_PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="contract-box">
                <h3>Architecture</h3>
                <select
                  className="knob-select"
                  value={singleArch}
                  onChange={(e) => setSingleArch(e.target.value as ToolArchitecture)}
                >
                  {ALL_ARCHITECTURES.map((arch) => (
                    <option key={arch.id} value={arch.id}>
                      {arch.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="contract-box">
                <h3>Engines</h3>
                <p className="field-hint">
                  {ALL_ENGINES.map((e) => e.label).join(" vs ")}
                </p>
              </div>
            </>
          ) : compareAxis === "architectures" ? (
            <>
              <div className="contract-box">
                <h3>Provider</h3>
                <select
                  className="knob-select"
                  value={singleProvider}
                  onChange={(e) => setSingleProvider(e.target.value as Provider)}
                >
                  {ALL_PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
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
            </>
          ) : (
            <>
              <div className="contract-box">
                <h3>Providers</h3>
                <div className="arch-checks">
                  {ALL_PROVIDERS.map((prov) => (
                    <label key={prov.id} className="stream-toggle">
                      <input
                        type="checkbox"
                        checked={selectedProviders.includes(prov.id)}
                        onChange={() => toggleProvider(prov.id)}
                      />
                      {prov.label}
                    </label>
                  ))}
                </div>
              </div>
              <div className="contract-box">
                <h3>Fixed architecture</h3>
                <select
                  className="knob-select"
                  value={singleArch}
                  onChange={(e) => setSingleArch(e.target.value as ToolArchitecture)}
                >
                  {ALL_ARCHITECTURES.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}

          <div className="contract-box">
            <h3>Ollama run tag</h3>
            <select
              className="knob-select"
              value={runTag}
              onChange={(e) => setRunTag(e.target.value as RunTag)}
            >
              <option value="warm">warm (model loaded)</option>
              <option value="cold-start">cold-start</option>
            </select>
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

          <SidebarFaq />
        </aside>

        <div className="lessons">
          <section className="lesson" aria-labelledby="compare-composer-title">
            <div className="lesson-heading">
              <p className="lesson-position">
                POST /api/chat/compare/stream ·{" "}
                {compareAxis === "model_retry"
                  ? `ModelRetry = true vs false (${singleProvider} · pydantic_ai · ${singleArch})`
                  : compareAxis === "structured"
                  ? `output_type = true vs false (${singleProvider} · ${singleEngine} · ${singleArch === "hitl" ? "hitl" : "plan_execute"})`
                  : compareAxis === "engines"
                    ? `OpenAI Agents SDK vs Pydantic AI (${singleProvider} · ${singleArch})`
                    : compareAxis === "providers"
                      ? `${selectedProviders.join(" vs ")} (${singleArch})`
                      : `${selectedArchs.length} architectures (${singleProvider})`}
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
                  ? "Running comparison..."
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
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handleCopyMarkdown}
                  >
                    {copiedMd ? "Copied Markdown" : "Copy Markdown table"}
                  </button>
                </div>

                <div className="kpi-grid">
                  <div className="kpi-card">
                    <span>Wall time</span>
                    <strong>{report.total_wall_ms} ms</strong>
                    <small>Sum: {sumLatencies} ms</small>
                  </div>
                  <div className="kpi-card">
                    <span>Fastest</span>
                    <strong>
                      {fastest ? formatTargetLabel(fastest, compareAxis) : "—"}
                    </strong>
                    <small>{fastest ? `${fastest.latency_ms} ms` : ""}</small>
                  </div>
                  <div className="kpi-card">
                    <span>Most cited</span>
                    <strong>
                      {mostCited ? formatTargetLabel(mostCited, compareAxis) : "—"}
                    </strong>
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
                    <h3>Latency &amp; TTFT (ms)</h3>
                    <div className="chart-canvas-wrap">
                      <Line
                        options={darkLineOptions}
                        data={{
                          labels: results.map((r) =>
                            formatTargetLabel(r, compareAxis),
                          ),
                          datasets: [
                            {
                              label: "Total Latency (ms)",
                              data: results.map((r) => r.latency_ms),
                              borderColor: CHART_COLORS.signal,
                              backgroundColor: CHART_COLORS.signalAlpha,
                              pointBackgroundColor: results.map((r) =>
                                r.status === "error" ? CHART_COLORS.coral : CHART_COLORS.signal,
                              ),
                              pointRadius: 4,
                              tension: 0.25,
                              fill: true,
                            },
                            {
                              label: "TTFT (ms)",
                              data: results.map((r) => r.ttft_ms ?? 0),
                              borderColor: CHART_COLORS.amber,
                              backgroundColor: CHART_COLORS.amberAlpha,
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
                    <h3>Tool calls vs Citations</h3>
                    <div className="chart-canvas-wrap">
                      <Line
                        options={darkLineOptions}
                        data={{
                          labels: results.map((r) =>
                            formatTargetLabel(r, compareAxis),
                          ),
                          datasets: [
                            {
                              label: "Tool calls",
                              data: results.map((r) => r.tool_call_count),
                              borderColor: CHART_COLORS.signal,
                              backgroundColor: CHART_COLORS.signalAlpha,
                              pointRadius: 4,
                              tension: 0.25,
                              fill: true,
                            },
                            {
                              label: "Citations",
                              data: results.map((r) => r.citation_count),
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
                </div>

                {results.length > 0 && (
                  <div className="chart-box" style={{ marginTop: "0.85rem" }}>
                    <h3>Normalized Scorecard Radar (0–100)</h3>
                    <div className="chart-canvas-wrap tall">
                      <Radar
                        options={darkRadarOptions}
                        data={{
                          labels: ["Speed", "Citations", "Tool Efficiency", "Detail"],
                          datasets: results.map((r, idx) => {
                            const palette = [
                              { border: CHART_COLORS.signal, bg: CHART_COLORS.signalAlpha },
                              { border: CHART_COLORS.white, bg: CHART_COLORS.whiteAlpha },
                              { border: CHART_COLORS.amber, bg: CHART_COLORS.amberAlpha },
                              { border: CHART_COLORS.coral, bg: "rgba(255, 107, 107, 0.18)" },
                            ];
                            const color = palette[idx % palette.length];
                            const speedScore =
                              r.latency_ms > 0
                                ? Math.round((1 - r.latency_ms / (maxLatency * 1.15)) * 100)
                                : 0;
                            const citeScore = Math.min(100, r.citation_count * 40);
                            const effScore =
                              r.tool_call_count > 0
                                ? Math.max(20, 100 - (r.tool_call_count - 1) * 15)
                                : 0;
                            const detailScore = Math.min(
                              100,
                              Math.round((r.answer_chars / 600) * 100),
                            );
                            return {
                              label:
                                formatTargetLabel(r, compareAxis),
                              data: [speedScore, citeScore, effScore, detailScore],
                              borderColor: color.border,
                              backgroundColor: color.bg,
                              borderWidth: 2,
                            };
                          }),
                        }}
                      />
                    </div>
                  </div>
                )}

                <div className="knobs-panel">
                  <div className="knobs-header">
                    <h3>LLM-as-a-Judge &amp; BERTScore</h3>
                    <div className="knobs-header-actions">
                      <select
                        className="knob-select"
                        aria-label="Judge provider"
                        value={judgeProvider}
                        onChange={(e) => setJudgeProvider(e.target.value as Provider)}
                      >
                        <option value="ollama">Judge: Ollama</option>
                        <option value="groq">Judge: Groq</option>
                      </select>
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={isJudging || isRunning || okResults.length === 0}
                        onClick={() => void handleRunJudge()}
                      >
                        {isJudging ? "Judging..." : "Run Judge & BERTScore"}
                      </button>
                    </div>
                  </div>
                  <input
                    type="text"
                    className="tree-filter"
                    value={referenceAnswer}
                    onChange={(e) => setReferenceAnswer(e.target.value)}
                    placeholder="Optional reference answer for BERTScore & Judge (defaults to retrieved file evidence)..."
                  />
                  {judgeError && <p className="validation-hint">{judgeError}</p>}
                  {bertAvailable === false && (
                    <p className="tree-meta">
                      Using lightweight Token F1 fallback (install <code>bert-score</code> in your own PowerShell with <code>UV_CONCURRENT_DOWNLOADS=1</code> for neural BERTScore).
                    </p>
                  )}
                </div>

                <div className="eval-table-wrap">
                  <table className="eval-table">
                    <thead>
                      <tr>
                        <th>Target</th>
                        <th>Model</th>
                        <th>Status</th>
                        <th>TTFT</th>
                        <th>Latency</th>
                        <th>Tools</th>
                        <th>Cites</th>
                        <th>Tokens</th>
                        <th>Judge (F/C)</th>
                        <th>BERT F1</th>
                        <th>Human</th>
                      </tr>
                    </thead>
                    <tbody>
                      {results.map((item) => {
                        const j = judgeResults[item.target_id];
                        return (
                          <tr key={item.target_id}>
                            <td>
                              <strong>{formatTargetLabel(item, compareAxis)}</strong>
                            </td>
                            <td>{item.model || "N/A"}</td>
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
                            <td>{item.ttft_ms != null ? `${item.ttft_ms} ms` : "N/A"}</td>
                            <td>{item.latency_ms} ms</td>
                            <td>{item.tool_call_count}</td>
                            <td>{item.citation_count}</td>
                            <td>
                              {item.usage?.total_tokens != null
                                ? item.usage.total_tokens
                                : "N/A"}
                            </td>
                            <td>
                              {j?.verdict
                                ? `${j.verdict.factual_correctness}/5 · ${j.verdict.citation_support}/5`
                                : "N/A"}
                            </td>
                            <td>
                              {j?.bert_score
                                ? `${j.bert_score.f1.toFixed(3)}${j.bert_score.method === "token_f1" ? " (tok)" : ""}`
                                : "N/A"}
                            </td>
                            <td>
                              <div className="verdict-group">
                                {(["pass", "partial", "fail"] as HumanVerdict[]).map(
                                  (v) => (
                                    <button
                                      key={v}
                                      type="button"
                                      className="verdict-btn"
                                      data-active={verdicts[item.target_id] === v}
                                      onClick={() =>
                                        setVerdicts((prev) => ({
                                          ...prev,
                                          [item.target_id]: v,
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
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              <div className="compare-cards">
                {results.map((item: CompareResultItem) => {
                  const j = judgeResults[item.target_id];
                  return (
                    <section className="lesson" key={item.target_id}>
                      <div className="response-header">
                        <div>
                          <p className="lesson-position">
                            {item.provider} ({item.model || "N/A"}) · TTFT{" "}
                            {item.ttft_ms != null ? `${item.ttft_ms} ms` : "N/A"} ·{" "}
                            {item.latency_ms} ms · {item.tool_call_count} tools ·{" "}
                            {item.citation_count} citations
                          </p>
                          <h3 className="compare-card-title">{formatTargetLabel(item, compareAxis)}</h3>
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

                      {j?.verdict && (
                        <div className="trace-panel">
                          <h3>
                            LLM Judge · Factual {j.verdict.factual_correctness}/5 ·
                            Citations {j.verdict.citation_support}/5 ·{" "}
                            {j.verdict.hallucination_detected ? "Hallucination flagged" : "Grounded"}
                            {j.bert_score
                              ? ` · ${j.bert_score.method === "token_f1" ? "Token F1" : "BERT F1"} ${j.bert_score.f1.toFixed(3)}`
                              : ""}
                          </h3>
                          <p className="trace-preview">{j.verdict.rationale}</p>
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
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
