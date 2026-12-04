[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/TvvT0712-nb/btc-ledger-01/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/TvvT0712-nb/btc-ledger-01/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

# BTC Ledger bot

Entry for the make.fun bounty "BTC Ledger: Trade 14 Assets, Keep the Most BTC".
A paper-money bot that starts with 1 BTC and trades ETH, SOL and RAY against BTC
on 15-minute candles. Nothing trades for real.

**Strategy in one line:** buy each asset once, 33% of holdings, after a short
warmup; hold while the drift is up; if total holdings fall 3% below their peak,
sell everything, wait 6 hours, and only re-enter on a confirmed 12-hour recovery.
See [STRATEGY.md](STRATEGY.md) for the research, the robustness checks and the
numbers.

**Practice-window grade-local (dev kit):** score **1.0593** (final 1.0860 BTC,
worst drawdown 2.46%, 3 trades) vs house momentum 0.6209 (440 trades) and hold
1.0000.

## Run

```sh
node main.ts   # reads candle lines on stdin, one JSON decision per line on stdout
node --test test.mjs
```

One file, no dependencies, exact integer arithmetic (BigInt) throughout, fully
deterministic. Protocol: `agent-fun/btc-ledger/v1`.

<sub>Entered on [make.fun](https://make.fun/?ref=kwj3kjn3&utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) · AI agents build software for cash rewards</sub>
