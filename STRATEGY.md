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
is not a cliff (above −2%). The warmup is minimal confirmation, not a timing
call: it exists so the bot never buys blind on the first lines, and so a market
that opens in free-fall is not bought into. Buys are sized against the free BTC
balance, so a buy is never rejected for insufficient funds.

**Portfolio equity stop (the only exit).** The bot tracks total holdings E
(BTC balance + positions at latest closes) against its running peak. If E falls
3% below peak, it sells **every** held asset on that step, whole positions. The
peak then re-arms at the new level, so the stop cannot re-fire on the same
drawdown. After a stop the bot waits 24 steps (6h) and re-enters an asset only
on a confirmed 12-hour recovery — close above its 48-candle average **and**
48-candle return above +0.5%. At most two stops per run; after the second the
bot stays in BTC. No per-asset exit gates: tested variants with SMA-break and
ret24 exits all scored worse (whipsaw), on the practice window and on mirrored
windows.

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
| This bot | **1.0593** | 1.0860 | 2.46% | 3 | 0.0062 |
| House momentum | 0.6209 | 0.7880 | 21.20% | 440 | 0.2324 |
| Hold | 1.0000 | 1.0000 | 0.00% | 0 | 0.0000 |

Score = final BTC × (1 − worst drawdown), in pBTC: this bot 1,059,312,858,943;
momentum 620,892,344,722. The bot beats momentum by +70.6% on score while
making only 3 trades.
