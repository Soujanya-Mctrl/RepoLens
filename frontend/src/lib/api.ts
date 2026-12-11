export const apiOrigin = "http://localhost:8000";

export type BackendHealthStatus = "connecting" | "healthy" | "unavailable";

export interface ApiExchange {
  id: string;
  endpoint: string;
  method: "GET" | "POST";
  prompt?: string;
  status: number | null;
  statusText: string;
  ok: boolean;
  latencyMs: number;
  body: unknown;
  rawText: string;
  networkError?: string;
  timestamp: string;
}

export async function fetchHealth(signal?: AbortSignal): Promise<boolean> {
  const response = await fetch(`${apiOrigin}/api/health`, {
    signal,
    cache: "no-store",
  });
  if (!response.ok) return false;
  const data: unknown = await response.json();
  return (
    typeof data === "object" &&
    data !== null &&
    "status" in data &&
    (data as { status?: unknown }).status === "healthy"
  );
}

export type Provider = "ollama" | "groq";

export type AgentEngine = "openai_agents" | "pydantic_ai";

export type ToolArchitecture =
  | "single_agent"
  | "plan_execute"
  | "agents_as_tools"
  | "handoffs"
  | "hitl";

export interface ChatOptions {
  repo?: string;
  commit?: string;
  session_id?: string;
  provider?: Provider;
  architecture?: ToolArchitecture;
  engine?: AgentEngine;
  approved_plan?: string;
  max_turns?: number;
  temperature?: number;
  max_file_lines?: number;
  instructions?: string;
  structured_output?: boolean;
}

export async function executeChat(
  message: string,
  options?: ChatOptions,
  signal?: AbortSignal,
): Promise<ApiExchange> {
  const started = performance.now();
  const timestamp = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  const payload: Record<string, unknown> = { message };
  if (options?.repo?.trim()) payload.repo = options.repo.trim();
  if (options?.commit?.trim()) payload.commit = options.commit.trim();
  if (options?.session_id?.trim()) payload.session_id = options.session_id.trim();
  if (options?.provider) payload.provider = options.provider;
  if (options?.architecture) payload.architecture = options.architecture;
  if (options?.engine) payload.engine = options.engine;
  if (options?.approved_plan?.trim()) payload.approved_plan = options.approved_plan.trim();
  if (options?.max_turns !== undefined) payload.max_turns = options.max_turns;
  if (options?.temperature !== undefined) payload.temperature = options.temperature;
  if (options?.max_file_lines !== undefined) payload.max_file_lines = options.max_file_lines;
  if (options?.instructions?.trim()) payload.instructions = options.instructions.trim();
  if (options?.structured_output !== undefined) payload.structured_output = options.structured_output;

  try {
    const response = await fetch(`${apiOrigin}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
    const rawText = await response.text();
    let body: unknown = rawText;
    try {
      body = rawText ? JSON.parse(rawText) : null;
    } catch {
      body = rawText;
    }

    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      endpoint: "/api/chat",
      method: "POST",
      prompt: message,
      status: response.status,
      statusText: response.statusText,
      ok: response.ok,
      latencyMs: Math.round(performance.now() - started),
      body,
      rawText,
      timestamp,
    };
  } catch (error) {
    const isAbort = error instanceof DOMException && error.name === "AbortError";
    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      endpoint: "/api/chat",
      method: "POST",
      prompt: message,
      status: null,
      statusText: isAbort ? "Aborted" : "Network Error",
      ok: false,
      latencyMs: Math.round(performance.now() - started),
      body: null,
      rawText: "",
      networkError: isAbort
        ? "Request cancelled."
        : "Could not reach FastAPI at http://localhost:8000. Check that uvicorn is running.",
      timestamp,
    };
  }
}

export async function executeHealthCheck(
  signal?: AbortSignal,
): Promise<ApiExchange> {
  const started = performance.now();
  const timestamp = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  try {
    const response = await fetch(`${apiOrigin}/api/health`, {
      method: "GET",
      cache: "no-store",
      signal,
    });
    const rawText = await response.text();
    let body: unknown = rawText;
    try {
      body = rawText ? JSON.parse(rawText) : null;
    } catch {
      body = rawText;
    }

    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      endpoint: "/api/health",
      method: "GET",
      status: response.status,
      statusText: response.statusText,
      ok: response.ok,
      latencyMs: Math.round(performance.now() - started),
      body,
      rawText,
      timestamp,
    };
  } catch (error) {
    const isAbort = error instanceof DOMException && error.name === "AbortError";
    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      endpoint: "/api/health",
      method: "GET",
      status: null,
      statusText: isAbort ? "Aborted" : "Network Error",
      ok: false,
      latencyMs: Math.round(performance.now() - started),
      body: null,
      rawText: "",
      networkError: isAbort
        ? "Request cancelled."
        : "Could not reach FastAPI at http://localhost:8000.",
      timestamp,
    };
  }
}

export async function executeRepoRequest(
  endpointPath: "/api/repos/tree" | "/api/repos/file",
  params: Record<string, string>,
  signal?: AbortSignal,
): Promise<ApiExchange> {
  const started = performance.now();
  const timestamp = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value.trim()) search.set(key, value.trim());
  }
  const url = `${apiOrigin}${endpointPath}?${search.toString()}`;

  try {
    const response = await fetch(url, {
      method: "GET",
      cache: "no-store",
      signal,
    });
    const rawText = await response.text();
    let body: unknown = rawText;
    try {
      body = rawText ? JSON.parse(rawText) : null;
    } catch {
      body = rawText;
    }

    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      endpoint: endpointPath,
      method: "GET",
      prompt: `${params.repo ?? ""}${params.path ? ` · ${params.path}` : ""}`,
      status: response.status,
      statusText: response.statusText,
      ok: response.ok,
      latencyMs: Math.round(performance.now() - started),
      body,
      rawText,
      timestamp,
    };
  } catch (error) {
    const isAbort = error instanceof DOMException && error.name === "AbortError";
    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      endpoint: endpointPath,
      method: "GET",
      prompt: `${params.repo ?? ""}${params.path ? ` · ${params.path}` : ""}`,
      status: null,
      statusText: isAbort ? "Aborted" : "Network Error",
      ok: false,
      latencyMs: Math.round(performance.now() - started),
      body: null,
      rawText: "",
      networkError: isAbort
        ? "Request cancelled."
        : "Could not reach FastAPI at http://localhost:8000.",
      timestamp,
    };
  }
}

export type ChatStreamEvent =
  | {
      event: "status";
      data: {
        stage?: string;
        agent?: string;
        commit_sha?: string;
        max_turns?: number;
        architecture?: ToolArchitecture;
      };
    }
  | { event: "plan"; data: { plan: string } }
  | { event: "tool_call"; data: { index: number; name: string; arguments: string } }
  | { event: "tool_output"; data: { index: number; output_preview: string; output?: string; citations?: string[] } }
  | { event: "text_delta"; data: { delta: string } }
  | {
      event: "done";
      data: {
        answer: string;
        commit_sha?: string | null;
        architecture?: ToolArchitecture;
        plan?: string | null;
        awaiting_approval?: boolean;
        tool_calls?: Array<{ name: string; arguments: string; output_preview: string; output?: string }>;
        citations?: string[];
      };
    }
  | { event: "error"; data: { status?: number; detail?: string } };

export async function executeChatStream(
  message: string,
  options: ChatOptions | undefined,
  onEvent: (ev: ChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<ApiExchange> {
  const started = performance.now();
  const timestamp = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  const payload: Record<string, unknown> = { message };
  if (options?.repo?.trim()) payload.repo = options.repo.trim();
  if (options?.commit?.trim()) payload.commit = options.commit.trim();
  if (options?.session_id?.trim()) payload.session_id = options.session_id.trim();
  if (options?.provider) payload.provider = options.provider;
  if (options?.architecture) payload.architecture = options.architecture;
  if (options?.engine) payload.engine = options.engine;
  if (options?.approved_plan?.trim()) payload.approved_plan = options.approved_plan.trim();
  if (options?.max_turns !== undefined) payload.max_turns = options.max_turns;
  if (options?.temperature !== undefined) payload.temperature = options.temperature;
  if (options?.max_file_lines !== undefined) payload.max_file_lines = options.max_file_lines;
  if (options?.instructions?.trim()) payload.instructions = options.instructions.trim();
  if (options?.structured_output !== undefined) payload.structured_output = options.structured_output;

  try {
    const response = await fetch(`${apiOrigin}/api/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok || !response.body) {
      const rawText = await response.text();
      let body: unknown = rawText;
      try {
        body = rawText ? JSON.parse(rawText) : null;
      } catch {
        body = rawText;
      }
      return {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        endpoint: "/api/chat/stream",
        method: "POST",
        prompt: message,
        status: response.status,
        statusText: response.statusText,
        ok: false,
        latencyMs: Math.round(performance.now() - started),
        body,
        rawText,
        timestamp,
      };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finalBody: unknown = null;
    let finalStatus = 200;
    let finalOk = true;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() ?? "";

      for (const chunk of chunks) {
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of chunk.split("\n")) {
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trim());
          }
        }
        if (dataLines.length === 0) continue;
        try {
          const parsed = JSON.parse(dataLines.join("\n"));
          const typed = { event: eventName, data: parsed } as ChatStreamEvent;
          onEvent(typed);
          if (typed.event === "done") {
            finalBody = typed.data;
          } else if (typed.event === "error") {
            finalStatus = typed.data.status ?? 503;
            finalOk = false;
            finalBody = { detail: typed.data.detail ?? "Streaming error" };
          }
        } catch {
          // Ignore malformed SSE chunk
        }
      }
    }

    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      endpoint: "/api/chat/stream",
      method: "POST",
      prompt: message,
      status: finalStatus,
      statusText: finalOk ? "OK" : "Error",
      ok: finalOk,
      latencyMs: Math.round(performance.now() - started),
      body: finalBody,
      rawText: finalBody ? JSON.stringify(finalBody) : "",
      timestamp,
    };
  } catch (error) {
    const isAbort = error instanceof DOMException && error.name === "AbortError";
    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      endpoint: "/api/chat/stream",
      method: "POST",
      prompt: message,
      status: null,
      statusText: isAbort ? "Aborted" : "Network Error",
      ok: false,
      latencyMs: Math.round(performance.now() - started),
      body: null,
      rawText: "",
      networkError: isAbort
        ? "Request cancelled."
        : "Could not reach FastAPI at http://localhost:8000.",
      timestamp,
    };
  }
}

export interface UsageMetrics {
  requests: number;
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
}

export interface CompareResultItem {
  target_id: string;
  architecture: ToolArchitecture;
  engine?: AgentEngine;
  structured_output?: boolean;
  output_retry?: boolean;
  provider: Provider;
  model: string;
  status: string;
  latency_ms: number;
  ttft_ms?: number | null;
  usage?: UsageMetrics | null;
  tool_call_count: number;
  citation_count: number;
  answer_chars: number;
  has_citations: boolean;
  answer: string;
  plan?: string | null;
  tool_calls: Array<{
    name: string;
    arguments: string;
    output_preview: string;
    output?: string;
  }>;
  citations: string[];
  error?: string | null;
}

export interface CompareResponse {
  repo: string;
  commit_sha: string;
  parallel: boolean;
  total_wall_ms: number;
  results: CompareResultItem[];
}

export async function executeCompare(
  params: {
    message: string;
    repo: string;
    commit?: string;
    architectures: ToolArchitecture[];
    max_turns: number;
    temperature: number;
    max_file_lines: number;
    parallel: boolean;
  },
  signal?: AbortSignal,
): Promise<{ ok: true; data: CompareResponse } | { ok: false; status: number | null; detail: string }> {
  try {
    const response = await fetch(`${apiOrigin}/api/chat/compare`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      signal,
    });
    if (!response.ok) {
      let detail = `HTTP ${response.status} ${response.statusText}`;
      try {
        const err = await response.json();
        if (err?.detail) detail = String(err.detail);
      } catch {
        // ignore
      }
      return { ok: false, status: response.status, detail };
    }
    const data = (await response.json()) as CompareResponse;
    return { ok: true, data };
  } catch (error) {
    const isAbort = error instanceof DOMException && error.name === "AbortError";
    return {
      ok: false,
      status: null,
      detail: isAbort
        ? "Comparison cancelled."
        : "Could not reach FastAPI at http://localhost:8000.",
    };
  }
}

export type CompareStreamEvent =
  | {
      event: "start";
      data: {
        repo: string;
        commit_sha: string;
        parallel: boolean;
        targets: Array<{
          id: string;
          provider: Provider;
          architecture: ToolArchitecture;
          engine?: AgentEngine;
          structured_output?: boolean;
          output_retry?: boolean;
          model: string;
        }>;
      };
    }
  | {
      event: "arch_event";
      data: {
        target_id: string;
        provider: Provider;
        architecture: ToolArchitecture;
        engine?: AgentEngine;
        structured_output?: boolean;
        output_retry?: boolean;
        kind: "status" | "plan" | "tool_call" | "tool_output" | "text_delta" | "done" | "error";
        elapsed_ms: number;
        payload: Record<string, unknown>;
      };
    }
  | { event: "compare_done"; data: { total_wall_ms: number } };

export async function executeCompareStream(
  params: {
    message: string;
    repo: string;
    commit?: string;
    providers: Provider[];
    architectures: ToolArchitecture[];
    engines?: AgentEngine[];
    structured_outputs?: boolean[];
    output_retries?: boolean[];
    max_turns: number;
    temperature: number;
    max_file_lines: number;
    parallel: boolean;
  },
  onEvent: (ev: CompareStreamEvent) => void,
  signal?: AbortSignal,
): Promise<{ ok: true } | { ok: false; detail: string }> {
  try {
    const response = await fetch(`${apiOrigin}/api/chat/compare/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      signal,
    });

    if (!response.ok || !response.body) {
      let detail = `HTTP ${response.status} ${response.statusText}`;
      try {
        const err = await response.json();
        if (err?.detail) detail = String(err.detail);
      } catch {
        // ignore
      }
      return { ok: false, detail };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() ?? "";

      for (const chunk of chunks) {
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of chunk.split("\n")) {
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trim());
          }
        }
        if (dataLines.length === 0) continue;
        try {
          const parsed = JSON.parse(dataLines.join("\n"));
          onEvent({ event: eventName, data: parsed } as CompareStreamEvent);
        } catch {
          // Ignore malformed SSE chunk
        }
      }
    }

    return { ok: true };
  } catch (error) {
    const isAbort = error instanceof DOMException && error.name === "AbortError";
    return {
      ok: false,
      detail: isAbort
        ? "Comparison cancelled."
        : "Could not reach FastAPI at http://localhost:8000.",
    };
  }
}

export interface SessionSummary {
  id: string;
  repo: string;
  commit_sha: string | null;
  architecture: ToolArchitecture;
  provider: Provider;
  title: string;
  created_at: string;
  updated_at: string;
  turn_count: number;
}

export interface SessionTurn {
  id: number;
  session_id: string;
  role: "user" | "assistant";
  content: string;
  plan?: string | null;
  tool_calls: Array<{
    name: string;
    arguments: string;
    output_preview: string;
    output?: string;
  }>;
  citations: string[];
  latency_ms?: number | null;
  created_at: string;
}

export interface SessionDetail {
  session: SessionSummary;
  turns: SessionTurn[];
}

export interface RepoTreeResponse {
  owner: string;
  repo: string;
  default_branch?: string | null;
  commit_sha: string;
  truncated: boolean;
  entries: Array<{ path: string; type: "blob" | "tree" | "commit"; size?: number | null }>;
  github_url: string;
}

export interface RepoFileResponse {
  owner: string;
  repo: string;
  path: string;
  commit_sha: string;
  size: number;
  content: string;
  github_url: string;
}

export async function listSessions(): Promise<SessionSummary[]> {
  const res = await fetch(`${apiOrigin}/api/sessions`, { cache: "no-store" });
  if (!res.ok) return [];
  return (await res.json()) as SessionSummary[];
}

export async function createSession(params: {
  repo: string;
  commit?: string;
  architecture?: ToolArchitecture;
  provider?: Provider;
  title?: string;
}): Promise<SessionSummary> {
  const res = await fetch(`${apiOrigin}/api/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(String(err?.detail ?? `HTTP ${res.status}`));
  }
  return (await res.json()) as SessionSummary;
}

export async function getSession(sessionId: string): Promise<SessionDetail | null> {
  const res = await fetch(`${apiOrigin}/api/sessions/${encodeURIComponent(sessionId)}`, {
    cache: "no-store",
  });
  if (!res.ok) return null;
  return (await res.json()) as SessionDetail;
}

export async function deleteSession(sessionId: string): Promise<boolean> {
  const res = await fetch(`${apiOrigin}/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
  });
  return res.ok;
}

export async function fetchRepoTreeJson(
  repo: string,
  commit?: string,
): Promise<RepoTreeResponse> {
  const q = new URLSearchParams({ repo: repo.trim() });
  if (commit?.trim()) q.set("commit", commit.trim());
  const res = await fetch(`${apiOrigin}/api/repos/tree?${q.toString()}`, {
    cache: "no-store",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(String(err?.detail ?? `HTTP ${res.status}`));
  }
  return (await res.json()) as RepoTreeResponse;
}

export async function fetchRepoFileJson(
  repo: string,
  path: string,
  commit?: string,
): Promise<RepoFileResponse> {
  const q = new URLSearchParams({ repo: repo.trim(), path: path.trim() });
  if (commit?.trim()) q.set("commit", commit.trim());
  const res = await fetch(`${apiOrigin}/api/repos/file?${q.toString()}`, {
    cache: "no-store",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(String(err?.detail ?? `HTTP ${res.status}`));
  }
  return (await res.json()) as RepoFileResponse;
}

export interface JudgeVerdict {
  factual_correctness: number;
  citation_support: number;
  hallucination_detected: boolean;
  rationale: string;
}

export interface BertScoreResult {
  precision: number;
  recall: number;
  f1: number;
  method?: string;
}

export interface EvaluatedCandidate {
  id: string;
  verdict: JudgeVerdict | null;
  bert_score: BertScoreResult | null;
  judge_error: string | null;
}

export interface JudgeResponse {
  judge_provider: Provider;
  judge_model: string;
  bert_available: boolean;
  results: EvaluatedCandidate[];
}

export async function executeJudge(params: {
  question: string;
  reference_answer?: string;
  judge_provider: Provider;
  candidates: Array<{
    id: string;
    answer: string;
    citations: string[];
    evidence_text: string;
  }>;
}): Promise<JudgeResponse> {
  const res = await fetch(`${apiOrigin}/api/eval/judge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(String(err?.detail ?? `HTTP ${res.status}`));
  }
  return (await res.json()) as JudgeResponse;
}

export interface EvalQuestion {
  id: string;
  category: string;
  question: string;
  expected_facts: string[];
  expected_paths: string[];
}

export interface EvalDataset {
  name: string;
  repo: string;
  commit_sha: string;
  questions: EvalQuestion[];
}

export interface QuestionEvalResult {
  id: string;
  category: string;
  question: string;
  expected_facts: string[];
  expected_paths: string[];
  answer: string;
  citations: string[];
  tool_call_count: number;
  cache_hits: number;
  latency_ms: number;
  factual_score: number;
  citation_score: number;
  judge_factual?: number | null;
  judge_citation?: number | null;
  judge_rationale?: string | null;
  error?: string | null;
}

export interface BenchmarkRunSummary {
  id: string;
  label: string;
  dataset_name: string;
  repo: string;
  commit_sha: string;
  provider: Provider;
  model: string;
  architecture: ToolArchitecture;
  engine?: AgentEngine;
  cache_enabled: boolean;
  max_file_lines: number;
  structured_output?: boolean;
  question_count: number;
  avg_factual_score: number;
  avg_citation_score: number;
  avg_latency_ms: number;
  total_cache_hits: number;
  notes?: string;
  analysis_mode?: "manual" | "ai";
  created_at: string;
}

export interface BenchmarkRunDetail {
  summary: BenchmarkRunSummary;
  results: QuestionEvalResult[];
}

export async function fetchEvalDataset(): Promise<EvalDataset | null> {
  const res = await fetch(`${apiOrigin}/api/eval/dataset`, { cache: "no-store" });
  if (!res.ok) return null;
  return (await res.json()) as EvalDataset;
}

export async function listBenchmarkRuns(): Promise<BenchmarkRunSummary[]> {
  const res = await fetch(`${apiOrigin}/api/eval/runs`, { cache: "no-store" });
  if (!res.ok) return [];
  return (await res.json()) as BenchmarkRunSummary[];
}

export async function getBenchmarkRun(runId: string): Promise<BenchmarkRunDetail | null> {
  const res = await fetch(`${apiOrigin}/api/eval/runs/${encodeURIComponent(runId)}`, {
    cache: "no-store",
  });
  if (!res.ok) return null;
  return (await res.json()) as BenchmarkRunDetail;
}

export async function runBenchmark(params: {
  label: string;
  provider: Provider;
  architecture: ToolArchitecture;
  engine?: AgentEngine;
  cache_enabled: boolean;
  max_file_lines: number;
  max_turns: number;
  temperature: number;
  limit: number;
  use_llm_judge: boolean;
  judge_provider: Provider;
}): Promise<BenchmarkRunDetail> {
  const res = await fetch(`${apiOrigin}/api/eval/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(String(err?.detail ?? `HTTP ${res.status}`));
  }
  return (await res.json()) as BenchmarkRunDetail;
}

export async function deleteBenchmarkRun(runId: string): Promise<boolean> {
  const res = await fetch(`${apiOrigin}/api/eval/runs/${encodeURIComponent(runId)}`, {
    method: "DELETE",
  });
  return res.ok;
}

export type EvalStreamEvent =
  | {
      event: "eval_start";
      data: {
        label: string;
        dataset_name: string;
        repo: string;
        commit_sha: string;
        provider: Provider;
        model: string;
        architecture: ToolArchitecture;
        engine?: AgentEngine;
        cache_enabled: boolean;
        max_file_lines: number;
        total: number;
      };
    }
  | {
      event: "question_start";
      data: {
        index: number;
        total: number;
        id: string;
        category: string;
        question: string;
      };
    }
  | {
      event: "question_done";
      data: {
        index: number;
        total: number;
        result: QuestionEvalResult;
      };
    }
  | { event: "eval_done"; data: BenchmarkRunDetail };

export async function runBenchmarkStream(
  params: {
    label: string;
    provider: Provider;
    architecture: ToolArchitecture;
    engine?: AgentEngine;
    cache_enabled: boolean;
    max_file_lines: number;
    structured_output?: boolean;
    max_turns: number;
    temperature: number;
    limit: number;
    use_llm_judge: boolean;
    judge_provider: Provider;
  },
  onEvent: (ev: EvalStreamEvent) => void,
  signal?: AbortSignal,
): Promise<{ ok: true } | { ok: false; detail: string }> {
  try {
    const response = await fetch(`${apiOrigin}/api/eval/run/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      signal,
    });

    if (!response.ok || !response.body) {
      const err = await response.json().catch(() => ({}));
      return {
        ok: false,
        detail: String(err?.detail ?? `HTTP ${response.status} ${response.statusText}`),
      };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() ?? "";

      for (const chunk of chunks) {
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of chunk.split("\n")) {
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trim());
          }
        }
        if (dataLines.length === 0) continue;
        try {
          const parsed = JSON.parse(dataLines.join("\n"));
          onEvent({ event: eventName, data: parsed } as EvalStreamEvent);
        } catch {
          // Ignore malformed chunk
        }
      }
    }

    return { ok: true };
  } catch (error) {
    const isAbort = error instanceof DOMException && error.name === "AbortError";
    return {
      ok: false,
      detail: isAbort
        ? "Benchmark cancelled."
        : "Could not reach FastAPI at http://localhost:8000.",
    };
  }
}

export async function analyzeBenchmarkRun(
  runId: string,
  provider: Provider,
): Promise<{ ok: true; analysis: string } | { ok: false; detail: string }> {
  try {
    const response = await fetch(`${apiOrigin}/api/eval/runs/${runId}/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        detail: String(data?.detail ?? `HTTP ${response.status}`),
      };
    }
    return { ok: true, analysis: String(data?.analysis ?? "") };
  } catch {
    return { ok: false, detail: "Could not reach FastAPI at http://localhost:8000." };
  }
}

export async function reviseInvestigationPlan(params: {
  message: string;
  current_plan: string;
  instruction: string;
  provider?: Provider;
  structured_output?: boolean;
}): Promise<{ ok: true; plan: string } | { ok: false; detail: string }> {
  try {
    const response = await fetch(`${apiOrigin}/api/chat/revise-plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        detail: String(data?.detail ?? `HTTP ${response.status}`),
      };
    }
    return { ok: true, plan: String(data?.plan ?? "") };
  } catch {
    return { ok: false, detail: "Could not reach FastAPI at http://localhost:8000." };
  }
}

export async function archiveBenchmarkRun(
  runId: string,
  notes: string,
  analysisMode: "manual" | "ai",
): Promise<{ ok: true; path: string | null; storedInDb: boolean } | { ok: false; detail: string }> {
  try {
    const response = await fetch(`${apiOrigin}/api/eval/runs/${runId}/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notes, analysis_mode: analysisMode }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        detail: String(data?.detail ?? `HTTP ${response.status}`),
      };
    }
    return {
      ok: true,
      path: data?.path ? String(data.path) : null,
      storedInDb: Boolean(data?.stored_in_db ?? true),
    };
  } catch {
    return { ok: false, detail: "Could not reach FastAPI at http://localhost:8000." };
  }
}
