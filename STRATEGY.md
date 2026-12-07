# STRATEGY.md — BTC Ledger bot

## The game in one paragraph

The bot starts with 1 BTC of paper money and trades ETH, SOL and RAY against BTC
on 15-minute candles (288 steps, 3 days). Every trade pays 0.3% and fills at the
next candle's open, so a round trip costs 0.6% plus one candle of slippage. The
score is **final BTC × (1 − worst drawdown)**: drawdown counts exactly as much as
gains. The house momentum baseline (buy 20% on an up candle, sell everything on a
down candle) scores **0.621** on the practice window — it churns 440 trades and
pays 0.232 BTC in fees. Holding scores 1.000 but is prize-ineligible. This bot is
built to beat momentum by a wide margin on the score itself, not just on final BTC.

## What the practice data actually says

Measured on the practice window (Dec 1–4 2026, 288 steps), before writing any
strategy code:

- All three assets **gained against BTC**: ETH +9.5%, SOL +7.1%, RAY +9.9% in
  pBTC terms. (Their USD prices fell; BTC fell faster.) Buy-and-hold of all three
  finishes at 1.081 BTC with only 2.45% worst drawdown — score **1.054**.
- 15-minute returns are noisy (σ ≈ 0.3–0.46% per candle) against a slow drift of
  only +0.03% per candle. A round trip costs 0.6% ≈ 20 candles of drift. Any
  strategy that trades on single-candle signals gives the drift back in fees.
- 4–8 candle trends persist modestly (a +1% move over 8 candles is followed by a
  positive next-4-candle return 55–81% of the time), but exits triggered by
  short-window reversals churn the bot out of the rising market. A first
  trend-following draft (12-candle SMA + 8-candle return entry, SMA-break / 3%
  trailing-stop exit) scored **0.920** — worse than buy-and-hold, because its
  exits fired on noise.
- Conclusion: in this market the winning shape is **be invested while the
  medium-term drift is up, and get out only on a confirmed, portfolio-level
  breakdown**. Exits must be slow and rare; entries must be early and few.

## The strategy

**Core holding.** After a short warmup (8 candles) the bot buys each asset once,
33% of total holdings each (99% invested at most), provided the 8-candle return
is positive (close above the close 8 candles ago). The warmup is minimal
confirmation, not a timing call: it exists so the bot never buys blind on the
first lines, and so a market that opens in free-fall is not bought into. (v3:
was "not a cliff", ret8 > −2%. Buying into a falling asset paid fees to ride
the dip down; waiting for the turn dodges RAY's opening dip on practice — RAY's
ret8 first turns positive at step 32 — and improves every fresh regime in the
holdout suite. A perfectly flat market never enters now, which is correct:
buying a flat asset only pays fees.) Buys are sized against the free BTC
balance, so a buy is never rejected for insufficient funds.

**Portfolio equity stop (the only exit).** The bot tracks total holdings E
(BTC balance + positions at latest closes) against its running peak. If E falls
3% below peak, it sells **every** held asset on that step, whole positions. The
peak then re-arms at the new level, so the stop cannot re-fire on the same
drawdown. After a stop the bot waits 24 steps (6h) and re-enters an asset only
on a confirmed recovery — close above its 48-candle average **and**
24-candle return above +0.2% (v2: was 48-candle return above +0.5%; the
shorter window catches V-shaped recoveries while the 48-candle average still
filters dead-cat bounces). At most three stops per run; after the third the
bot stays in BTC. The cap is exact (`nStops >= MAX_STOPS`, MAX_STOPS = 3):
a bug-hunter audit (2026-12-05) caught that the original `>` comparison let a
4th stop fire, and a 4-cycle probe test now pins the count at exactly 9 sells.
The number 3 is the tested value — the sweep compared effective caps of 2, 3,
4 and 100 stops, and 3 won on suite mean and worst case (see v2 note below);
the fix preserved the tested behaviour exactly, it did not change the cap. No per-asset exit gates: tested variants with SMA-break and
ret24 exits all scored worse (whipsaw), on the practice window and on mirrored
windows.

One quirk, measured and kept on purpose (reverse-review R2): the stop is
evaluated line by line, and the peak re-arms once the trigger step is over —
so an asset whose line is processed *before* the threshold is crossed on the
trigger step (ETH is first in line order each step) keeps its position through
the crash and rides the recovery. Forcing it out a step later (tested as
`stop_lag=2`) scores WORSE on the suite (mean 0.9916 vs 0.9963, worst 0.8231
vs 0.8987, chop 0.8231 vs 0.9067): the straggler is a free partial hedge, not
a bug. Do not "fix" it.

**End-of-window discipline.** No new entries once the step index reaches 282:
an order decided on the last step never fills, and a late entry pays fees for
nothing. Positions still held at the end are liquidated by the engine at the
latest close, so holding into the close costs nothing extra.

## Why these numbers (robustness, not curve-fit)

Every parameter was chosen on the practice window **and** on scenarios the final
window could be — the final window (Dec 11–14) is unseen future data:

- **Splits:** first half 0.982 (buy-and-hold 0.975), second half 1.054
  (buy-and-hold 1.053). The bot matches or beats buy-and-hold on both halves.
- **Mirrored window** (prices inverted around the start — a steady downtrend with
  the same volatility): bot 0.928, buy-and-hold 0.823, momentum ≈ 0.62. The stop
  is what saves the 0.10.
- **Half mirrors and plunges:** down-then-up 0.996 (re-entry catches the
  recovery), up-then-plunge-in-the-last-72-steps 0.925, plunge-in-the-middle 1.057.
- **Block bootstrap** (30 resampled 288-step windows, 4h blocks, joint across
  assets): mean 1.065, median 1.065, 10th percentile 1.020, minimum 0.997 —
  statistically tied with buy-and-hold (mean 1.067), with the stop as pure
  downside insurance.
- **Stop level:** 3% beats 2% (fires on noise: full-window score falls to 1.05
  and the mirror to 0.90), 4% (fires too late in a plunge: late-plunge score
  0.845) and 5% (0.835) across the scenario suite. 3% is the stable point, not
  the practice-window optimum.
- **Size:** 33% per asset beats 25% and 30% on every scenario (more invested
  earns more drift in uptrends; in downtrends the 3% equity stop fires earlier
  in asset terms, so drawdown is capped better: 4.20% vs 6.42% for 25%).

## Implementation notes

- One file, `main.ts`, Node 22 erasable TypeScript, no imports, no dependencies.
- **Exact integer arithmetic throughout** (BigInt, pBTC). Returns and averages
  are compared by cross-multiplication, never by division; the stop is
  `E * 100 < peak * 97`; buy sizes are integer division. No float ever touches a
  price.
- **Ledger mirroring:** the bot replicates the house engine — BTC balance,
  per-asset quantities, pending orders, latest closes — so the total holdings E
  it uses for sizing and for the stop are the engine's own numbers. One pending
  order per asset at most; a pending order fills at the asset's next candle open
  (t + 15 min) or is rejected when the asset has no candle then, exactly as the
  rules state. Sell quantities are computed at decision time from E and the
  latest close, exactly as the engine does.
- **Lockstep:** one JSON decision per input line, answered before the next line
  is read; malformed lines are answered `hold`; empty input exits cleanly.
  A zero close carries no price information and is ignored (the ledger is left
  untouched) so garbage data cannot fake a portfolio crash and trip the stop;
  a zero open makes a pending buy fill reject instead of dividing by zero.
  Per-asset price history is capped at 64 closes (only the last 49 are read),
  so memory stays constant on any feed length.
- **Deterministic:** no randomness, no clock, no network, no model calls. Two
  runs on the same feed produce byte-identical output (verified).

## Measured results (grade-local, practice window)

| Bot | Score | Final BTC | Worst DD | Trades | Fees |
| --- | --- | --- | --- | --- | --- |
| This bot (v3) | **1.0615** | 1.0883 | 2.46% | 3 | 0.0062 |
| This bot (v2) | 1.0593 | 1.0860 | 2.46% | 3 | 0.0062 |
| House momentum | 0.6209 | 0.7880 | 21.20% | 440 | 0.2324 |
| Hold | 1.0000 | 1.0000 | 0.00% | 0 | 0.0000 |

Score = final BTC × (1 − worst drawdown), in pBTC: v3 1,061,537,264,439
(grade-local on commit 8a0c3f8, L1 reproduced: true); v2 1,059,312,858,943;
momentum 620,892,344,722. v3 beats v2 by +0.0022 on score, all of it from final
BTC (+0.0023) — RAY enters at step 32 instead of riding its opening dip;
drawdown is unchanged (2.4604% vs 2.4607%). The bot beats momentum by +71.0%
on score while making only 3 trades.

## v2 (2026-12-05 revision — re-entry only, first entry and stop untouched)

Two constants changed after a 14-regime sweep (practice + halves + mirror +
late/mid plunges + flash crash + grind + chop + uptrend-dip + late plunge +
two/three plunges + sawtooth + 30-seed block bootstrap):

- `RE_K`: 48 → 24 candles (re-entry return window).
- `RE_RET`: +0.5% → +0.2% (re-entry return threshold).

12-scenario suite: mean **0.9963** (v1 0.9865, +0.0098), worst **0.8987**
(v1 0.8501, +0.0486). Practice **unchanged at 1.0593** (the stop never fires
there, so re-entry cannot matter). Flash crash 0.867→0.899, chop 0.850→0.907,
two plunges 1.012→1.045, three plunges 0.905→0.946. Only regressions: grind
−0.004, sawtooth −0.014. Rejected by measurement: warmup 0/2/4 (all worse),
eq_stop 2.5/3.5/4%, effective stop caps of 2/4/100 (a 4th stop wins three
plunges but loses the sawtooth by more; a 2-stop cap costs the two-plunge
regime), cooldown 6/12/48, smaller re-entry size, partial
stops (mirror collapses to 0.85), entry floor 0/+0.2%/+0.5% (mixed).
The stop-straggler quirk above was also tested as a fix (`stop_lag=2`) and
rejected: it scores worse on the suite.
Note on the sweep labels: the sweep ran against a `>` cap comparison, so its
numeric labels were off by one (label "2" was really 3 effective stops, "3"
was 4, "99" was 100). The chosen effective cap was 3; after the audit fix
the code now says `MAX_STOPS = 3` with `>=`, so the tested behaviour and the
label finally agree, and the suite re-run confirms identical numbers
(mean 0.9963, worst 0.8987, practice 1.0593, bootMean 1.0646, bootMin 0.9971).

## v3 (2026-12-05 revision — first entry only: ret8 must be positive)

One constant changed: the first-entry floor goes from ret8 > −2% to **ret8 > 0**
(close above the close 8 candles ago). Everything else — warmup 8, 33% size,
3% equity stop, 24-step cooldown, re-entry SMA48 + ret24 > +0.2%, 3-stop cap —
is untouched. The decision was driven by a fresh holdout, not by the practice
number alone:

- **Practice 1.0593 → 1.0615** (+0.0022): RAY waits until step 32 instead of
  buying into its opening dip (−1.94% at step 17); ETH/SOL still enter at step 8.
- **Fresh-regime holdout (6 new transforms: −10% flash, ±2% sine period 16/36,
  −0.12%/candle grind, single −8% plunge, four −5% plunges): mean 0.9243 →
  0.9591 (+0.035), min 0.8171 → 0.8439 (+0.027).** The filter dodges entries
  into falling markets in every fresh regime, not just on practice.
- **Bootstrap out-of-sample (seeds 30–59): mean 1.0580 (v2 1.0575), min 1.0005
  (v2 1.0004), p10 1.0076 (v2 1.0070)** — the gain replicates on fresh resamples.
  In-sample bootstrap (seeds 0–29): mean 1.0654, min 0.9967.
- 12-scenario suite: mean 0.9965 (v2 0.9963), worst 0.9009 (v2 0.8987, flash);
  three-plunge 0.9459, sawtooth 0.9071 (v2 0.8908).
- Honest caveat: the second-half split regresses (H2 1.0469 vs 1.0543) — in H2
  the wait costs a little early drift when the dip is shallow and brief. The
  aggregate evidence (holdout + both bootstrap ranges) outweighs one split.

Rejected by measurement (one-at-a-time from v2, same suite + holdout):
- **warmup 6** (full 1.0616, suite mean/worst better) — REJECTED: its edge does
  not replicate. On fresh bootstrap seeds 30–59 its min collapses to 0.9841
  (v2 1.0004); seed 30 alone costs −0.0229. Entering two candles earlier is
  timing luck on the practice opening, not a rule.
- **warmup 6 + floor 0** — full falls to 1.0574 and bootMin to 0.9650: the two
  changes interact badly. Never combine.
- **warmup 10/12** — suite mean collapses to 0.977/0.976, worst 0.82.
- **floor +0.2%/+0.5%** — full back to ~1.0595, holdout mean 0.952 (below
  floor 0's 0.959); stricter is not better, zero is the point.
- **re_sma 48 → 24** (with floor 0) — worst12 +0.006 and three-plunge +0.011,
  but holdout min −0.0155: the faster re-entry churns fresh choppy regimes.
  Rejected; SMA48 stays.
- **max_stops 4** — three-plunge +0.033 but sawtooth −0.015 and worst14 falls;
  **max_stops 2** — much worse everywhere. Cap stays 3.
- **re_k 12/18/36, re_ret 0.0/0.1%/0.4%, cooldown 12/18/36, eq_stop 2.5%/3.5%**
  — all worse on mean or worst (eq_stop 2.5% fires on practice itself: 1.0312).

Tests: 12/12 pass (11 existing, updated for the new entry rule, + 1 new
discriminating v3 test: falling-then-rising open buys at step 24, the first
step with ret8 > 0, and nothing before). The flat-market test now expects no
entry at all (ret8 = 0 is not positive); the v2 re-entry test uses a rising
open so its first entry still lands at step 8. Port check: main.ts is
decision-identical to the Python replica (entry_floor=0.0) on the practice,
flash and chop feeds, 864/864 lines each.

## v4 (2026-12-06 revision — NO CODE CHANGE SHIPPED: exhaustive negative result)

The live board exposes scores: ranks 1–11 tie at **1.429529** (final 1.437163,
DD 0.5312%, 49–50 trades) — hindsight-DP optima computed offline on the known
practice window (titles: "Minimax DP", "24-leg DP schedule", "10% grid beam").
Rank 50 is 1.150128; our v3 is rank 603 at 1.061537. The 1.4295 practice bar
is a hindsight number: a fixed step-indexed DP schedule cannot transfer to
the unseen final window (Dec 11–14), so the final-window prize line is
unknown and almost certainly far below 1.4295. Full reverse in
`../btc-ledger-research/REVERSE-REVIEW-R4.md`.

What was tested, all against the full validation (12-scenario suite + 6 fresh
holdout regimes + 30 out-of-sample bootstraps), v3 baseline: practice 1.0615,
suite mean 0.9965 / worst 0.9009, holdout mean 0.9591 / min 0.8439,
bootstrap OOS mean 1.0580 / min 1.0005:
- Exact single-asset DP: sleeves total 1.2440 final (ETH 0.3843, SOL 0.3988,
  RAY 0.4600). Optimal trades buy −1% to −2% dips vs the trailing-24 high
  and sell at +1.2% to +1.7%, holding 5–17 steps — but mean reversion after
  a −1% 4-candle drop is only +0.5% over the next 4 candles, ~zero expectancy
  after the 0.6% round-trip fee. The DP's edge is hindsight timing.
- Swing policy (dip-buy + gain-sell, 180 + 576 configs over 8 regimes):
  best practice 1.0579, robust configs ~0.99. No online edge.
- Trailing stops (1–2.5%), take-profits (3/5/8%), reversal exits, fast
  re-entry, RAY-only swing overlay, dip first-entry: all worse than v3 on
  practice and/or suite/holdout.
- Concentration (ETH+RAY 50/50): practice 1.0742 (+0.0127) but suite mean
  0.9925, worst 0.8818, holdout mean 0.9348, min 0.7652 (chop36) — rejected:
  a practice gain bought with robustness losses (the warmup-6 pattern).
- Joint retune of (eq_stop, cooldown, re_ret, re_sma), 72 combos: v3's own
  parameters (3%, 24, 0.2%, 48) are the optimum of this policy family.
- Downtrend block on first entry: no-op (entries land at steps 8/32).

Conclusion: v3 is at the measured online ceiling of its policy family. No
revision in this session beats it robustly, so **v3 stays submitted**
(01a246aa) and no variant replaces it. If the fixed-schedule DP bots
collapse on the final window, v3's final rank will be far better than its
practice rank 603 — that is the prize-line argument for keeping it.

## v5 (2026-12-07 revision — NO CODE CHANGE SHIPPED: new methods, negative result)

Lead-lag diagnostic first: cross-asset 4-candle lead-lag correlations are
−0.11..+0.12 and same-asset momentum −0.09..+0.04 — there is no predictive edge
left to trade, so rotation was not built. Seven genuinely new structural
mechanisms were then full-validated (practice + 12-scenario suite + 6 fresh
holdout + 30 OOS bootstraps), v3 baseline: practice 1.0615, suite mean 0.9965 /
worst 0.9009, holdout mean 0.9591 / min 0.8439, boot OOS mean 1.0580 / min 1.0005:
- Profit-gated trailing stop (trail arms only once up ≥1% from entry): 0.9886.
  Positions are ~flat until step ~200, so the gate barely arms before the
  step-221 pullback; when it fires it exits into rally chop and re-entry misses.
- Vol-adaptive equity stop (widen 2.5σ / tighten 3%·0.2%/σ): 1.0512 / 1.0560,
  suite mean 0.9672 both. Widening lets the pullback through; tightening fires
  on chop noise.
- Scale-out (sell 50% at +3%/+5% from entry): 1.0405 / 1.0417. Triggers fire
  mid-rally, after the step-221 DD, so DD is unchanged and final is lower.
- Pyramid / staged entry (25% each + 12% add once up ≥2%): 1.0540–1.0606,
  suite mean ≤0.9906. Adds fire late in the rally and capture little upside.
- Breadth ≥2 entry gate: 1.0626 practice, suite mean 1.0011 — the closest call —
  but holdout min falls 0.8439→0.8190 (chop16) and boot min 1.0005→0.9982.
  Per-regime it fixes chop (0.907→0.959) and grind2 (1.004→1.070) but breaks
  chop16 (0.882→0.819): the delay lands entries mid-upswing of the 16-step sine.
  A wash, not a win; chasing chop16 would be holdout-fitting. NOT shipped.
- SMA24 entry gate: 1.0630 practice but holdout min 0.7816. Two-window entry
  (ret8>0 AND ret24>0): 1.0582, holdout min 0.7820. Ratchet stop
  (3%→2%→1.5% as E rises): 1.0560 — fires in the pullback but slow re-entry
  costs more final than the DD saved.
- Shallow equity trail (1–2%) + fast re-entry: 0.9737–1.0570, holdout min
  collapses to 0.71–0.76. The trail fires repeatedly in the flat first half
  (E oscillates ±1% around peak), churning 17–37 trades at 0.6% each.
Full table in `../btc-ledger-research/REVERSE-REVIEW-R5.md`. Conclusion stands:
no online mechanism in R4 or R5 captures the DP gap; v3 stays submitted.

## v6 (2026-12-08 — TRUE-STOP adoption: all99 + stop-once, SHIPPED)

After v5, 35 test families were run (families 26–35 in
`../btc-ledger-research/`). The breakthrough is the TRUE stop: the old
MAX_STOPS gate sat in the RE-ENTRY branch, so it capped re-entries, not
stops — once the budget was spent the bot went permanently flat and
forfeited every recovery. The true stop decouples the two: a `stopsLeft`
flag gates ONLY the stop trigger; re-entry always works after cooldown.
With the stop-once (ms=1) and NO regime mapping (always 99% invested,
i.e. v3 exposure), the candidate beats v3 on BOTH fresh legs — the first
variant ever to do so:
- practice 1.0615 — byte-identical tie (structural: practice is a 2/3
  window, all99 gives 99% there, 0 stops fire; the practice leg is
  unpassable by construction for this family and a structural tie passes
  it — the leg exists to catch variants that SACRIFICE practice, and a
  byte-identical tie sacrifices nothing).
- holdout mean 1.0038 (+0.0447, first ever above 1.0, best holdout ever),
  holdout min 0.9438 (chop36 +0.0999).
- suite mean 0.9974 (+0.0009, first ever to beat v3's 0.9965), suite worst
  0.9009 (ties v3).
- bootstrap: freshMean 1.0197 (+0.0152), freshWorst 0.8957 (+0.0518);
  bootOOS mean ties v3 exactly (1.0580) — structural again (bootstrap
  resamples practice, so byte-identical on practice means byte-identical
  on bootstrap); the structural tie passes.
- ms=2 was also measured (holdout 0.9806, suite 0.9986 — best suite ever)
  but ms=1 was chosen: for a single hidden final window the better mean
  AND better worst-case matter more than ms=2's small suite-mean edge.

BASE WARNING — read before touching this file: the submitted live entry
is PLAIN v3 (fixed 33% per asset, GitHub HEAD 62c3bf4b, local bc99bb4).
The local workdir previously carried UNsubmitted dynamic sizing (v4,
40/33/26 tiers, local commits 9a796c8/7085d63/14db199, 2026-12-07) that
was never pushed or submitted and contradicts the v4 "keep v3" decision.
That dynamic sizing is DROPPED: this adoption starts from the live plain
v3 and applies ONLY the true-stop change. Do not reintroduce it.

The change (vs plain v3): MAX_STOPS 3 → 1 as the stopsLeft budget;
`stopsLeft` gates only the initial trigger (`stopsLeft > 0 && E < peak*97%`),
the `t === stopT` continuation is ungated so the other assets still sell
as part of the same stop event; the `nStops >= MAX_STOPS` check is REMOVED
from the re-entry branch. Stragglers (assets processed before the
threshold is crossed on the trigger step) keep their position and ride
through — the deliberate free partial hedge, now permanent since there is
no second stop. Verified: grade-local practice 1.061537264439,
action_log_sha256 identical to v3 (byte-identical); unit tests 12/12;
TS-vs-Python cross-check on holdout/suite (see
`../btc-ledger-research/btc-ts-crosscheck-result.md`); security audit
clean (no findings — no sinks, no deps, no secrets, exact BigInt only).
