# RepoLens Eval Archive

Archived benchmark runs with root-cause notes and improvement tracking. Each file below can be generated directly from the **Eval** page (`Analyze Misses with AI` or manual notes -> `Save to docs/eval_runs/`).

| Run ID | Label | Model | Arch | Cache | Factual | Citation | Avg Latency | Report |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `9d408f210f` | baseline | `ollama (qwen3:4b-instruct)` | `single_agent` | `false` | 100% | 100% | 11149 ms | [9d408f210f_baseline.md](9d408f210f_baseline.md) |
| `9c80d75efd` | Full Set | `ollama (qwen3:4b-instruct)` | `single_agent` | `true` | 85% | 85% | 15193 ms | [9c80d75efd_full-set.md](9c80d75efd_full-set.md) |
| `601836dce9` | baseline | `ollama (qwen3:4b-instruct)` | `single_agent` | `false` | 100% | 100% | 22639 ms | [601836dce9_baseline.md](601836dce9_baseline.md) |
| `2d153543a0` | Full Set | `ollama (qwen3:4b-instruct)` | `single_agent` | `true` | 80% | 95% | 19218 ms | [2d153543a0_full-set.md](2d153543a0_full-set.md) |
| `60717a1e62` | baseline | `ollama (qwen3:4b-instruct)` | `plan_execute` | `false` | 40% | 80% | 19522 ms | [60717a1e62_baseline.md](60717a1e62_baseline.md) |
