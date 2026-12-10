# BTC Ledger — Trade 14 Assets, Keep the Most BTC

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/TvvT0712-nb/btc-ledger-01/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/TvvT0712-nb/btc-ledger-01/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A paper-money bot for the make.fun BTC Ledger bounty. It starts with
1 BTC and trades ETH and RAY against BTC on 15-minute candles, aiming
to finish the window with the most BTC after the worst drawdown is
taken into account. SOL is never bought: its entries lost money in
every regime the research tested.

## Version 7 strategy

- First entry after 8 closes, only when the 8-candle return is above
  +0.2% and the breadth gate allows it: at least 2 of the 3 assets
  must have a 6-candle return above +0.2%. A lone signal waits up to
  2 candles for a second one.
- Buy size is 50% of total holdings per asset (ETH and RAY together
  hold about all of it while the trend is up).
- Portfolio equity stop, escalating: -5% for the first stop, -7% for
  the second, -9% for the third. A stop sells every held asset in full
  on the same step.
- After a stop, an escalating cooldown (24, then 36, then 54 steps)
  and re-entry only on a confirmed recovery: close above its
  48-candle average and the 24-candle return above +0.2%. No re-entry
  after the third stop.
- No new entries once the step index reaches 282.

See `STRATEGY.md` for the full reasoning and the research numbers.

## Run it

```sh
node main.ts
```

It reads one JSON candle line per asset on stdin and writes exactly
one JSON decision per line (`{"action":"hold"}`,
`{"action":"buy","pct":N}`, `{"action":"sell","pct":N}`), in lockstep.
Plain JavaScript in a `.ts` file, standard library only — no
dependencies, no network, no randomness. All money math is exact
integer arithmetic with BigInt.

## Test it

```sh
node --test test.mjs
```

Twelve tests: flat market, first buys at step 8, one stop event on a
sharp drop, the step-282 entry cutoff, malformed lines, determinism,
zero prices, a missing-candle gap, re-entry after a stop, waiting for
the +0.2% entry floor, three escalating stops, and buy sizing.

## How it is graded

Grade locally with the kit (practice window Dec 1–4, 2026):

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

Version 7 scores **1.0731** on the practice window. Practice scores
do not count toward the places: the final window (Dec 11–14, 2026,
288 steps) is recorded after entries close and decides the ranking.
