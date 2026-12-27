# Local model checks

Run from the project root with Node 22+ and fresh output names. The runner checks the configured aliases on the three loopback ports and stops a lane if its slot is busy. A slot check cannot reserve the slot. Use a quiet period. No tools are executed. Only synthetic fixtures go to the servers. The files contain metrics and model metadata, with no conversation text or generated answers.

~~~powershell
node --test benchmark/verify.test.cjs
node benchmark/run.cjs raw-new.jsonl off 36 all raw
node benchmark/run.cjs boxed-new.jsonl off 36 all boxed
node benchmark/run.cjs schema-new.jsonl off 36 all schema
node benchmark/run.cjs thinking-new.jsonl on 6 all boxed
node benchmark/report.cjs raw-new.jsonl boxed-new.jsonl schema-new.jsonl thinking-new.jsonl
~~~

Replace all with main, dell or laptop to isolate one endpoint. The first six fixtures cover JavaScript tracing, patch selection, routing, log extraction, dependency ordering and tool selection. Each successive six adds one case per group. A pass requires exact parsed JSON including the requested shape, or one tool call with the expected function and arguments. Schema validity checks the emitted function and argument types separately from argument accuracy. Failure gets one generic corrective retry in non-thinking runs. Peer replay counts how often another endpoint passed the same failed fixture on its first attempt, using Dell for Main and Main for Dell or Laptop. It estimates possible recovery when a verifier identifies failure. No service was disconnected.

## Snapshot on llama.cpp b12969 at 65,536 tokens

Each count below is out of 36. Raw asked for the value directly. Boxed requested an object with one answer field. Schema added server-side JSON schema constraints for non-tool tasks. Temperature was 0.25 and seed 42. Raw had a 96-token ceiling and both other profiles had 512. No non-thinking first attempt hit either cap. Timings use nearest-rank percentiles from the boxed first attempts. The first streamed delta includes reasoning or tool arguments when present.

| Endpoint | Raw | Boxed | Schema | Exact tools | Retry recovered | Peer replay | First delta p50 ms | Total p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main Ornith 1.5 9B | 11 | 20 | 20 | 6/6 | 1/16 | 6/16 | 36 | 153 / 567 |
| Dell MiMo V2.6 Distill 9B | 9 | 19 | 19 | 4/6 | 3/17 | 7/17 | 83 | 219 / 862 |
| Laptop Qwen3.5 4B | 14 | 16 | 16 | 6/6 | 3/20 | 6/20 | 155 | 344 / 609 |

The first six boxed tasks scored 5, 5 and 3 with thinking off. With thinking on they scored 5, 6 and 1 respectively. Median completion times rose from 130, 231 and 324 ms to 1,697, 2,184 and 8,826 ms. Laptop exhausted 512 tokens on five cases. Try thinking selectively on Dell when the latency is acceptable. Explicit response shapes helped more than repeating the same task. Test routing with deterministic eligibility checks. Even with boxed answers the routing scores were 1/6, 3/6 and 0/6.

These are strict model-level text checks. Formatting differences count as failures. They do not measure application orchestration, repository changes, vision, or long-context quality. One run per profile cannot establish stable model rankings. The original result files are off.jsonl (raw), boxed.jsonl, schema.jsonl and think.jsonl (boxed). Earlier runs omit flags added for later profiles.

## Laptop deployment

Free VRAM snapshots during the schema run were 1,118 MiB on Main, 1,165 on Dell and 9 on Laptop. These are point samples. Main lacked room for an additional 9B GPU model.

The local deployment source and laptop copy of Run-Worker.sh now select 32,768 tokens for Laptop. After checking for idle slots and no pending Kanban work, the existing reconnect supervisor restarted the laptop process. The live /props response confirmed 32,768 tokens and vision support. Free VRAM rose to 765 MiB immediately after restart and measured 739 MiB after two generated two-color PNGs and a synthetic read_file tool call passed. Run `node benchmark/laptop-smoke.cjs` to repeat. These checks do not measure full screenshot quality.

On the laptop, create the empty file ~/.local/share/ai-workbench/transfer/laptop-context-64k to restore 65,536 on the following launch. Remove that marker to return to 32,768. The original script is backed up beside the remote launcher as Run-Worker.sh.pre-32k. The launcher stops running llama-server processes, so avoid running it as a diagnostic.

## CPU-only comparison

Use `node benchmark/cpu-text.cjs <llama-cli.exe> <Qwen3.5-9B-GGUF> fresh-results.jsonl` with the actual local paths. This Windows script uses an offline CLI with four below-normal priority CPU threads, 2,048 context, 96 generated tokens, thinking disabled and a 300-second time limit. It requires 10 GiB free at startup and exits between prompts if free RAM drops below 3.5 GiB. It clears chat history between tasks. The CLI cannot replicate the OpenAI tool-call API, so only compare the text fixtures against the boxed first attempts. Latency excludes startup. CPU and GPU timings differ in runtime, context allocation and sampling defaults.

The initial CPU run (cpu9b.jsonl) stopped after eight cases at the memory floor. The complete run disabled weight repacking and used batch sizes 64 and 32. Run `node benchmark/report.cjs --text benchmark/boxed.jsonl benchmark/cpu9b-small.jsonl` for the comparison.

| Endpoint | Correct out of 30 | Median ms | p95 ms |
| --- | ---: | ---: | ---: |
| Main | 14 | 139 | 468 |
| Dell | 15 | 212 | 452 |
| Laptop before context reduction | 10 | 315 | 524 |
| Qwen3.5 9B Q4_K_M CPU | 14 | 4,179 | 7,769 |

The installed CPU model produced 5.6 tokens per second at the median. It matched Main's total with about 30 times the latency on this sample. These results give little reason to add CPU inference to the normal chat path. GPU performance of the same checkpoint remains untested.

## NVIDIA Nemotron 3.5 Bolt E4B

The [official model card](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB) describes an 8B model with 4B effective parameters. Its [Q4_K_M text file](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB/blob/f42033d1f1cbbb6c01610ee05d33644e7a611f49/Nemotron-3.5-Bolt-E4B-Q4_K_M.gguf) occupies 6,180,446,624 bytes. The downloader pins the revision and verifies SHA-256 before renaming the partial file. The runner checks it again. The optional image projector is excluded.

~~~powershell
./benchmark/download-bolt.ps1
$server = Join-Path $env:LOCALAPPDATA 'hermes\tools\llamacpp-cuda-12969-win32-x64\llama-server.exe'
node benchmark/bolt-cpu.cjs $server fresh-bolt.jsonl
node benchmark/report.cjs fresh-bolt.jsonl benchmark/boxed.jsonl
node benchmark/report.cjs --text fresh-bolt.jsonl benchmark/boxed.jsonl benchmark/cpu9b-small.jsonl
~~~

The temporary server binds to 127.0.0.1 port 19089 with a unique model alias. It uses four below-normal priority CPU threads, zero GPU offload, a 2,048-token context, a ten-minute timeout and a 3.5 GiB free-memory floor between requests. The runner closes its own child process on completion. It sends the same boxed first attempts as the three production endpoints with thinking off, seed 42, temperature 0.25 and a 512-token ceiling. NVIDIA suggests temperature 1.0 and top_p 0.95. We kept the benchmark temperature for consistency and observed top_p 0.95. The comparison uses existing worker measurements, so it sends no requests to the active workers. The Qwen CPU CLI used a lower output ceiling and lacks API tool results.

The saved run in bolt-cpu.jsonl passed **23/36** with zero truncations. It passed 2/6 traces, 4/6 patch selections, 2/6 routing decisions, 3/6 extractions, 6/6 dependency plans and 6/6 exact tool calls. Median first delta was 1,192 ms. Median completion was 2,065 ms and p95 was 3,999 ms. The 30 text tasks scored 17/30 at 2,020 ms median and 2,636 ms p95. On this sample Bolt beat the earlier Qwen CPU run by three text answers at about half the median latency. Main completed the full suite at 153 ms median per task, far faster than Bolt on CPU. Bolt merits a GPU trial for tools and structured planning. Its routing score supports keeping eligibility checks deterministic. The small synthetic sample gives no estimate of production task success or GPU speed.
