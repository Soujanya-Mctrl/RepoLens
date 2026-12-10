import { useState } from "react";

interface FaqItem {
  term: string;
  short: string;
  detail: string;
}

const FAQ_TERMS: FaqItem[] = [
  {
    term: "Factual %",
    short: "Keyword / fact hit rate",
    detail:
      "Percentage of expected_facts strings found in the agent's answer. Fast deterministic check for core correctness.",
  },
  {
    term: "Citation %",
    short: "Source path grounding",
    detail:
      "Percentage of expected_paths cited as GitHub blob links or mentioned in the answer. For unanswerable questions, rewards stating the file does not exist.",
  },
  {
    term: "Avg / P95 Latency",
    short: "Mean vs. tail speed (ms)",
    detail:
      "Avg is the mean question duration. P95 is the 95th percentile — 95% of questions completed faster than this time.",
  },
  {
    term: "TTFT",
    short: "Time to First Token (ms)",
    detail:
      "Milliseconds from sending the request until the first streamed token arrives from the model.",
  },
  {
    term: "Tool Calls",
    short: "Repo tool invocations",
    detail:
      "Count of tool calls (list_repo_files, read_repo_file, search_repo_files) the agent executed before answering.",
  },
  {
    term: "Cache Hits",
    short: "Saved GitHub API reads",
    detail:
      "Number of file/tree reads served from the local SQLite/memory evidence cache instead of hitting GitHub again.",
  },
  {
    term: "Max File Lines / Turns",
    short: "Context & loop budget",
    detail:
      "Max file lines caps lines returned per read_repo_file call. Max turns caps Runner.run() reasoning iterations.",
  },
  {
    term: "LLM Judge (F/C)",
    short: "Faithfulness & Citation (1-5)",
    detail:
      "Separate model grading Faithfulness and Citation Grounding on a 1-5 scale against retrieved evidence.",
  },
  {
    term: "BERTScore F1",
    short: "Semantic embedding similarity",
    detail:
      "Token-level cosine similarity between the answer and reference text using a pretrained transformer.",
  },
  {
    term: "Architectures",
    short: "Agent orchestration styles",
    detail:
      "single_agent: direct tool loop. plan_execute: planner + executor. agents_as_tools: orchestrator calls specialists. handoffs: delegates control.",
  },
];

export function SidebarFaq() {
  const [query, setQuery] = useState("");
  const normalized = query.trim().toLowerCase();
  const visible = normalized
    ? FAQ_TERMS.filter(
        (item) =>
          item.term.toLowerCase().includes(normalized) ||
          item.short.toLowerCase().includes(normalized) ||
          item.detail.toLowerCase().includes(normalized),
      )
    : FAQ_TERMS;

  return (
    <div className="contract-box faq-box">
      <div className="faq-header">
        <h3>FAQ &amp; Glossary</h3>
        <span className="tree-meta">{visible.length}/{FAQ_TERMS.length}</span>
      </div>
      <input
        type="text"
        className="tree-filter faq-filter"
        placeholder="Filter terms (TTFT, P95, Judge...)"
        aria-label="Filter FAQ terms"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="faq-list">
        {visible.map((item) => (
          <details key={item.term} className="faq-item">
            <summary>
              <strong>{item.term}</strong>
              <span>{item.short}</span>
            </summary>
            <p>{item.detail}</p>
          </details>
        ))}
        {visible.length === 0 && (
          <p className="session-empty">No matching terms.</p>
        )}
      </div>
    </div>
  );
}
