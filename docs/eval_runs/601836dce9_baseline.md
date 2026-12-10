# RepoLens Eval: baseline (`601836dce9`)

- **Run ID:** `601836dce9`
- **Provider / Model:** ollama (`qwen3:4b-instruct`)
- **Architecture:** `single_agent`
- **Config:** cache=false · max_file_lines=150
- **Questions:** 5
- **Factual Score:** 100%
- **Citation Score:** 100%
- **Avg / P95 Latency:** 22639 ms / 19334 ms
- **Tools / Cache Hits:** 10 / 0

## Root-Cause Analysis & Notes (AI-assisted)

- **100% pass rate** across all 5 questions (avg latency 22639 ms, 0 cache hits).
- **Next check:** Compare against `max_file_lines` or a different architecture for latency/cost gains.

## Summary

| ID | Category | Factual | Citation | Tools | Cache | Latency |
| --- | --- | --- | --- | --- | --- | --- |
| q01 | direct_file | 100% | 100% | 2 | 0 | 19334 ms |
| q02 | direct_file | 100% | 100% | 2 | 0 | 16854 ms |
| q03 | direct_file | 100% | 100% | 2 | 0 | 14712 ms |
| q04 | direct_file | 100% | 100% | 1 | 0 | 8155 ms |
| q05 | direct_file | 100% | 100% | 3 | 0 | 54139 ms |
