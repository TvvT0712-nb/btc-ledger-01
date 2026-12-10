# BTC Ledger — Progress

## v3 (2026-12-05, submitted as 01a246aa)

First entry needs a positive 8-candle return (ret8 > 0, was > −2%),
size 33% per asset, 3% portfolio equity stop, 24-step cooldown,
re-entry on close above SMA48 with the 24-candle return above +0.2%.
Practice 1.0615, holdout mean 0.9591. Live rank was around 1231 of
7747. The board's top entries are practice-window hindsight replays
(~1.43) and do not set the bar.

## v4 (2026-12-08, researched, dropped, never submitted)

Dynamic allocation by entry momentum (40/33/26 by tier). Exhaustive
negative result: no code change in that family beat v3. Dropped.

## v6 (2026-12-08, written to the repo, never submitted)

True-stop adoption: all99 + stop-once (the stop fires at most once
per run; the old max-stops gate sat in the re-entry branch and capped
re-entries, not stops). Practice 1.0615, holdout mean 1.0038, suite
mean 0.9974, fresh mean 1.0197 — the first variant ever to beat v3 on
both fresh legs. Written to the repo (local commit 2dd1734) but the
submit step was never run, so the live entry stayed v3.

## v7 (2026-12-10, this version)

The bw6 candidate from research: drop SOL + timeout2 + escalating
stop 5/7/9% + entry floor +0.2% + escalating cooldown 24/36/54 +
breadth gate window 6, breadth 2, warmup 8, size 50. Practice
1.0731, holdout mean 1.0045, suite mean 1.0124, fresh mean 1.0285,
fresh worst 0.8965, bootstrap out-of-sample mean 1.0688 (p5 0.9943,
p10 1.0124). Beats v6 on all three legs. Built to submit before
entries close 2026-12-11T12:00:00Z.
