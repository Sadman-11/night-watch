# Explanation video plan (tie-breaker)

The video is the third tie-breaker, after total score and total Taka saved. Judges watch it to see whether the team understands its own solution and whether it holds up. Show it working on the **deployed URL**, explain the hard parts, and show evidence that it's correct.

**Length:** 4–5 minutes. **Format:** a screen recording with voice-over; one or two speakers, faces optional. 1080p, terminal font at 18 pt or larger, dark theme.

**Record before 21:30.** The form closes at 22:00 with the URL, the repo and the video, so leave time to upload the video (unlisted YouTube or Drive with link access) and check that the link opens in a private window.

---

## Script

| # | Time | On screen | What to say |
|---|---|---|---|
| 1 | 0:00–0:20 | README title, repo, live URL | "Team ___. Night Watch is a real-time fraud decision API for the bank desk. It's live at ___. Here's what it does and how we know it's right." |
| 2 | 0:20–1:00 | `README.md` "How it works" table, or a whiteboard sketch: **request → validate → per-session sequencer → rule engine → ledger → response** | One sentence per box. Stress: **every night is isolated**; events are processed **strictly in seq order** even when they arrive shuffled; balances, holds and freezes are applied once per event. |
| 3 | 1:00–2:30 | `node scripts/demo.js https://<url> <TRACK_TOKEN>` (pause 2.5 s per step) | Narrate each step as it prints: the desk's rules are **plain English**; small payment → APPROVE; elderly + new payee + ≥ 20000 → **HOLD** (R-1); the **duplicate** gets the same answer and money moves once; **seq 5 arrives before seq 4** and waits for it; ≥ 90000 after 2 outgoing payments → **DECLINE + freeze** (R-2); frozen account → ACCOUNT_FROZEN; bad input → exact error codes (`1000.0` is a float → INVALID_FIELD); the tracking view shows **how each English rule compiled**. |
| 4 | 2:30–3:20 | `src/compiler/parser.js` (scroll briefly), then a `scripts/llm-bench.js` result line from the README | "Rules come as text, so the core is a **compiler**. A deterministic parser handles the desk's wording conventions; it's instant and exact. It knows when it's **unsure**, and only then asks an LLM (Pollinations, mercury-3, with gemini-4-hydrogen as fail-over). We benchmarked 9 models against our 141 known answers; mercury-3 scored 141/141. The LLM's output is schema-checked, and a rule is always ACKed. A combination the table doesn't define becomes an undefined fact, as the spec requires." |
| 5 | 3:20–4:10 | Run `npm test` (four suites print), then `node test/stress.js https://<url> 20 4 1500` (≈30 s), then `node test/replay.js https://<url> test/fixtures/night0.json` → PASS | "Evidence: 96 parser cases; 45 paraphrases we wrote *before* running the parser (0 confidently wrong); 79 engine scenarios; 69 edge cases; Night 0 replays exactly. The stress test plays every random night twice, clean and messy (shuffled, duplicated, dropped, invalid copies), and the answers must be identical: 0 mismatches across 15k+ requests." |
| 6 | 4:10–4:40 | `src/engine.js` around `applyPendingCompile`, `armTimer` | Reliability: gap timer of 1500 ms for missing events; late copies → 409; an LLM compile **never** pushes an answer past 8 s (it falls back to the parser's reading); identical rule texts across concurrent nights share one LLM call; no dependencies, one process, tiny memory. |
| 7 | 4:40–5:00 | README credits section | "Built with Claude Code; runtime LLM via Pollinations, used only as a fallback. Thanks." |

## Checklist before recording

- [ ] Deployed URL answers `/health` → `{"status":"ok"}`, and `test/replay.js` against it prints PASS.
- [ ] `TRACK_TOKEN` is set on the host (you need it for step 3). **Don't show the Pollinations key or the host's env-var page on screen.**
- [ ] Use a fresh terminal: clear the history and hide anything personal. Zoom the font.
- [ ] Do one dry run of `scripts/demo.js` (it's harmless; each run is its own session).
- [ ] Afterwards: no commits and no redeploys after 22:00. The demo creates sessions on the live service, which is fine; it doesn't change the deployment.

## If something goes wrong on camera

Keep going. Show the failing output and say what it means. An honest explanation looks better than a cut. If the host is slow, run the demo against a local `npm start` and say so.
