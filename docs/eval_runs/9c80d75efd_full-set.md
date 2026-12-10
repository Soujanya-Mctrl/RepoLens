# RepoLens Eval: Full Set (`9c80d75efd`)

- **Run ID:** `9c80d75efd`
- **Provider / Model:** ollama (`qwen3:4b-instruct`)
- **Architecture:** `single_agent`
- **Config:** cache=true · max_file_lines=150
- **Questions:** 20
- **Factual Score:** 85%
- **Citation Score:** 85%
- **Avg / P95 Latency:** 15193 ms / 29766 ms
- **Tools / Cache Hits:** 44 / 28

## Root-Cause Analysis & Improvement Notes

1. **GitHub network / connection errors (`q13`, `q14`, `q15`) — Primary issue**
   - `q13` (`0%` factual / `50%` citation), `q14` (`0%` factual / `50%` citation), and `q15` (`docs/conf.py`) all hit transient connection/network errors when fetching uncached files from GitHub.
   - **Action:** Add automatic retry with backoff / longer timeout on transient `httpx` / GitHub connection errors in the backend GitHub client.

2. **Agent tool-use gaps (`q11`, `q10`, `q12`) — Agentic behavior**
   - `q11` (`50%` factual / `0%` citation): Agent searched `path_prefix="click"` instead of `"src/click"` (or `""`), received 0 matches, and stopped after 1 tool call.
   - `q10` & `q12` (`100%` factual / `50%` citation): Both questions explicitly ask where symbols are exported / re-exported, but the agent stopped after reading `src/click/exceptions.py` / `src/click/termui.py` without opening `src/click/__init__.py`.
   - **Action:** Update agent instructions to fall back to `path_prefix=""` if a prefix returns 0 entries, and to inspect `__init__.py` when asked about exports/re-exports.

3. **Deterministic scoring quirk (`q17`) — False miss**
   - `q17` (`50%` factual / `100%` citation): Agent correctly answered *"No Kubernetes deployment YAML or Helm chart is present in this repository..."*, but `click_20q.json` checked `expected_facts: ["not", "no"]` — `"no"` matched while `"not"` did not.
   - **Action:** Adjust unanswerable factual scoring so any clear negation (`no`, `not`, `none`, `does not`, etc.) counts as a full factual hit.

## Summary

| ID | Category | Factual | Citation | Tools | Cache | Latency |
| --- | --- | --- | --- | --- | --- | --- |
| q01 | direct_file | 100% | 100% | 2 | 0 | 10400 ms |
| q02 | direct_file | 100% | 100% | 1 | 1 | 6970 ms |
| q03 | direct_file | 100% | 100% | 2 | 1 | 8461 ms |
| q04 | direct_file | 100% | 100% | 1 | 0 | 6223 ms |
| q05 | direct_file | 100% | 100% | 2 | 2 | 11527 ms |
| q06 | direct_file | 100% | 100% | 2 | 1 | 22064 ms |
| q07 | direct_file | 100% | 100% | 2 | 1 | 19082 ms |
| q08 | multi_file | 100% | 100% | 3 | 2 | 29766 ms |
| q09 | multi_file | 100% | 100% | 7 | 6 | 44233 ms |
| q10 | multi_file | 100% | 50% | 2 | 1 | 13707 ms |
| q11 | multi_file | 50% | 0% | 1 | 1 | 4719 ms |
| q12 | multi_file | 100% | 50% | 3 | 2 | 22534 ms |
| q13 | multi_file | 0% | 50% | 3 | 1 | 29463 ms |
| q14 | multi_file | 0% | 50% | 3 | 1 | 23283 ms |
| q15 | multi_file | 100% | 100% | 5 | 3 | 28976 ms |
| q16 | unanswerable | 100% | 100% | 1 | 1 | 5510 ms |
| q17 | unanswerable | 50% | 100% | 1 | 1 | 3998 ms |
| q18 | unanswerable | 100% | 100% | 1 | 1 | 5047 ms |
| q19 | unanswerable | 100% | 100% | 1 | 1 | 4509 ms |
| q20 | unanswerable | 100% | 100% | 1 | 1 | 3394 ms |
