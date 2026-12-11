# V3 Roadmap: CrewAI Independent Study → Hybrid Explorer

> **Approach:** Build and benchmark **pure CrewAI** first (`Navigator → CodeAnalyst → CitationReviewer`) to understand its ergonomics, latency, token cost, and accuracy trade-offs against **OpenAI Agents SDK (V1)** and **Pydantic AI (V2)** before combining them into a Hybrid Explorer.

---

## Stage 1 · Learn & Build Pure CrewAI (V3 Core)

1. **V3 Phase 1 — Role & Task Decomposition (`v3-roles`)**
   - Install `crewai` in `backend/pyproject.toml` and wrap RepoLens's read-only GitHub tools (`list_repo_files`, `search_repo_file`, `read_repo_file`) so they share `RepoContext` (cache, pinned `commit_sha`, `citations`).
   - Build a 3-role **Sequential Crew** (`Process.sequential`):
     - `Navigator`: locates candidate file paths and line hints (`list_repo_files`, `search_repo_file`).
     - `CodeAnalyst`: reads target files (`read_repo_file`) using `Navigator`'s output via `context=[...]`.
     - `CitationReviewer`: verifies grounded claims and pinned GitHub URLs.
   - Normalize outputs into `AgentRunResult` (TTFT, latency, token usage, `tool_calls`, `citations`) + unit tests.

2. **V3 Phase 2 — Benchmark & Trade-off Comparison (`v3-compare`)**
   - Wire `engine="crewai"` (and optionally `Process.sequential` vs `Process.hierarchical`) into `/compare` and `/eval` (`click_20q.json`).
   - Compare **OpenAI Agents SDK vs. Pydantic AI vs. CrewAI** across:
     - `multi_file` factual & citation accuracy
     - TTFT, total latency, and token overhead (especially on local `qwen3:4b-instruct` vs. cloud Groq)
   - Document pros, cons, and when to use each in `docs/`.

---

## Stage 2 · Future Hybrid Explorer Expansion (After Stage 1)

Once pure CrewAI trade-offs are measured, expand `/explorer` (`frontend/src/features/explorer/ExplorerPage.tsx`) using a **hybrid architecture**:

1. **Tiered Hybrid (Fast Chat + CrewAI Deep Workflows)**
   - **Fast path:** Quick follow-up Q&A in Explorer uses `openai_agents` or `pydantic_ai` for low TTFT.
   - **Deep path:** Complex repo-wide tasks use CrewAI.
   - Optional **CrewAI `Flow` (`@start`, `@router`, `@listen`)** to route between fast single-agent answers and deep Crew pipelines.

2. **One-Click "Repo Onboarding Brief" (`output_pydantic`)**
   - Button next to the Explorer file tree that runs a 3-role Crew (`RepoMapper → StackAnalyst → EntrypointReviewer`) with `output_pydantic=RepoBrief`.
   - Renders a clickable dossier (Tech Stack, Entrypoints, Core Modules, Build/Test commands) cached per `(repo, commit_sha)`—clicking any file opens it in the Source Viewer.

3. **Source Viewer "Crew Deep-Dive"**
   - Action buttons on any open file in Explorer (`Trace Callers & Context`, `Audit File`) launching a focused Crew that searches imports/usages across the repo.

4. **CrewAI + Pydantic AI Citation Gate**
   - Pass CrewAI's drafted answer and shared `RepoContext` through `_validate_grounded_citations` (`ModelRetry` for missing GitHub URLs or unopened file mentions) to combine CrewAI's multi-role exploration with Pydantic AI's grounding guarantees.
