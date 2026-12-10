# RepoLens Eval: baseline (`9d408f210f`)

- **Run ID:** `9d408f210f`
- **Provider / Model:** ollama (`qwen3:4b-instruct`)
- **Architecture:** `single_agent`
- **Config:** cache=false · max_file_lines=150
- **Questions:** 5
- **Factual Score:** 100%
- **Citation Score:** 100%
- **Avg / P95 Latency:** 11149 ms / 12493 ms
- **Tools / Cache Hits:** 8 / 0

## Root-Cause Analysis & Notes (AI-assisted)

- **100% pass rate** across all 5 questions (avg latency 11149 ms, 0 cache hits).
- **Next check:** Compare against `max_file_lines` or a different architecture for latency/cost gains.

## Summary

| ID | Category | Factual | Citation | Tools | Cache | Latency |
| --- | --- | --- | --- | --- | --- | --- |
| q01 | direct_file | 100% | 100% | 2 | 0 | 19877 ms |
| q02 | direct_file | 100% | 100% | 1 | 0 | 7794 ms |
| q03 | direct_file | 100% | 100% | 2 | 0 | 9358 ms |
| q04 | direct_file | 100% | 100% | 1 | 0 | 6221 ms |
| q05 | direct_file | 100% | 100% | 2 | 0 | 12493 ms |
