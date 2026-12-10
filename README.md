# Night Watch — real-time fraud rule engine

BYTE CITY AI Hackathon · RUET CSE Fest 2K27 · Mission 01

One HTTP service, `GET /health` and `POST /decide`. It puts every night back in order, keeps the bank's state (balances, holds, freezes, history), compiles the risk desk's spoken English rules into exact rules, and answers each event synchronously.

## Run

```bash
node src/server.js            # PORT=8080 by default, no dependencies to install
npm test                      # parser + engine test suites (offline)
node test/replay.js http://127.0.0.1:8080 test/fixtures/night0.json   # Night 0, every field
node test/stress.js http://127.0.0.1:8080 200 32 1500                  # load + order-independence
```

Requires Node.js ≥ 24 (strict integer checks use JSON source-text access). There are no npm dependencies.

### Deploy (Docker)

- **Render:** New → Blueprint, or a Web Service from this repo with runtime Docker. `render.yaml` is included.
  - Use an always-on plan. The free plan sleeps when idle, so a later night could hit a cold start.
- **Railway:** deploy from the repo. It uses `railway.json` and the Dockerfile.
- Health check path: `/health`.

| Env var | Default | Meaning |
|---|---|---|
| `PORT` | 8080 | listen port |
| `POLLINATIONS_API_KEY` | – | enables the LLM fallback (Pollinations, OpenAI-compatible) for rule texts the parser is unsure about |
| `POLLINATIONS_MODEL` | inception/mercury-3 | primary fallback model (141/141 on our rule suites, fastest) |
| `POLLINATIONS_FALLBACK_MODEL` | google/gemini-4-hydrogen | second model on another upstream; started if the primary errors or is slow; `''` disables |
| `LLM_HEDGE_MS` | 4500 | when to start the second model if the primary has not answered |
| `LLM_TIMEOUT_MS` | 12000 | give-up time for an LLM compile |
| `COMPILE_WAIT_MS` | 6800 | longest an event waits for a background compile; then it uses the parser's reading (keeps every answer under the 8 s limit) |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | – / gemini-2.5-flash | alternative provider, used only if no Pollinations key is set |
| `COMPILER_MODE` | hybrid | `hybrid`, `deterministic` or `llm` |
| `DECISION_POLICY` | severity | how several matched rules combine: `severity` (DECLINE > HOLD > APPROVE) or `first` |
| `TRACK` | 1 | `0` turns dataset tracking off |
| `TRACK_TOKEN` | random (printed at boot) | secret for the tracking endpoints |
| `TRACK_DIR` | – | also append each session's requests to `<dir>/<session>.jsonl` |
| `LOG_REQUESTS` | 0 | `1` logs one line per request |

## Dataset tracking

Every request the grader sends is recorded per `session_id` (one session = one night), together with our answer and the latency.

- `GET /track/sessions?token=…` lists every night seen. Each entry has its accounts, ruleset versions, request count and outcome counts.
- `GET /track/sessions/<id>?token=…` returns the full request/response log plus the live state: balances, freezes and compiled rules.
- `GET /track/sessions/<id>/night?token=…` exports the night in the `Night_Watch_Night_0.json` delivery format, so it can be replayed.

## How it works

| Piece | File | Notes |
|---|---|---|
| HTTP | `src/server.js` | `node:http`. A body that isn't JSON, or isn't a JSON object, gets 400 `MALFORMED_JSON`. |
| Validation | `src/validate.js` | Absent/null → `MISSING_FIELD`. Wrong type, impossible value, bad enum or bad timestamp → `INVALID_FIELD`. `1000.0` counts as not an integer (read from the raw JSON source text). |
| Sequencer | `src/engine.js` | Each session has a `nextSeq`. Early events wait, and their HTTP response waits with them. A missing seq is given up `gap_timeout_ms` after its absence is first noticed. A late copy gets 409 `STALE_SEQ`. A duplicate replays the stored answer, `received_at` ignored. A different payload gets 409 `PAYLOAD_MISMATCH`. |
| Pipeline | `src/engine.js` | Money in → frozen → funds → rules → hold capacity (per Dhaka clock hour) → freeze → apply. INTERNAL transfers credit the receiver on APPROVE, or on LEGIT. A FRAUD verdict on a transfer marks its payee as confirmed fraud. |
| Concurrency | – | A single thread, and each event is processed synchronously, strictly in seq order. A burst of 30 requests on one account can't race. |
| Facts & features | `src/features.js` | Every built-in and all 39 features of the keyword table, defined as data: measure, kinds, key, window, filter, and whether the current event counts. |
| Evaluation | `src/evaluate.js` | Strict types. Missing or mismatched values → false, also for `neq` and `not_in`. `contains_any` uses NFC + lower-case. |
| Rule compiler | `src/compiler/` | A deterministic parser for the desk's conventions. It links each leaf to a keyword by its attributes. A combination the table doesn't define (say, a 50-minute window) becomes an undefined fact, which is always missing. Texts the parser isn't sure of go to the LLM if a key is set. A ruleset is always ACKed, never 422. |
| LLM fallback | `src/compiler/llm.js` | Runs in the background: the ruleset is ACKed at once, and only the first money event after it waits (at most `COMPILE_WAIT_MS`). Identical texts from concurrent nights share one call; results are cached. Primary model plus a fail-over model on another upstream. Output is schema-checked; anything invalid falls back to the parser. |

**Decision when several rules match.** The spec doesn't say this explicitly. We use the strictest decision (DECLINE > HOLD > APPROVE), following the "any matched DECLINE rule" wording of §10.2 step 6. `reason_codes` are the matched rules' reasons in evaluation order, de-duplicated, with NONE dropped (`["NONE"]` if none are left). Switch with `DECISION_POLICY=first`.

## Tests

- `test/parser.test.js`: about 100 paraphrased rule texts covering every feature, built-in, event field, operator and grouping form, each checked against its exact compiled rule.
- `test/engine.test.js`: 79 scenario checks: validation codes, ledger, capacity, verdicts, freeze, INTERNAL, ordering, gaps, stale, duplicates, a 30-request burst, and feature values.
- `test/heldout.test.js`: 45 paraphrases written before the parser saw them: 44 right, 1 flagged unsure (sent to the LLM), 0 confidently wrong.
- `test/edge.test.js`: 69 checks: HTTP edge cases (malformed bodies, BOM, unknown routes, auth), every evaluator rule of §1.4, midnight and hour buckets, verdict corner cases, rules changing out of order, freeze from a non-deciding rule, stop, session isolation, 64-bit amounts.
- `scripts/llm-bench.js`: scores LLM models as rule compilers against the suites' known answers. Model choice: mercury-3 141/141 (p50 4.2 s), gemini-4-hydrogen 139/141, gemini-3.8-flash 45/45 held-out but slower; gpt-6-luna, gpt-5.4-mini, deepseek-v4.1-flash, grok-4.20, claude-haiku-5.5 and claude-sonnet-5.5 scored 42–44/45.
- `test/replay.js`: Night 0 replays with zero mismatches on every graded field.
- `test/stress.js`: random nights, each played twice (clean, then shuffled with duplicates, invalid copies, drops and late copies). The answers must be identical.
  - Result: 25k requests and 64 concurrent sessions gave 0 mismatches, no 5xx and a p50 of 33 ms; 120 nights at 30 in parallel: 15.5k requests, 0 mismatches.
  - LLM under load: 30 nights starting at once, each with a different unsure rule text: 30/30 compiled right, slowest first answer 6.3 s.

## Tech stack, AI tools and credits

- Node.js (standard library only). Docker for deployment.
- AI coding assistant: **Claude Code (Anthropic, Claude Opus 5.5)** helped design, write and test this code.
- Runtime LLM (fallback rule compiler only, for texts the parser is unsure about): **Pollinations API** with `inception/mercury-3`, fail-over `google/gemini-4-hydrogen`. Google Gemini API is supported as an alternative provider.
- No third-party libraries or datasets. Night 0 (`test/fixtures/night0.json`) is the organizers' practice night.
