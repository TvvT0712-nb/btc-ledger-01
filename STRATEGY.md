# BTC Ledger — Strategy (version 7)

## The game

1 BTC of paper money, 15-minute candles, three assets quoted in BTC
(ETH, SOL, RAY). A buy or sell fills at the next candle's open with a
0.3% fee, and every order must be at least 20% of total holdings. The
score is the final BTC times one minus the worst drawdown, computed
from exact integers. The final window (Dec 11–14, 2026) is recorded
after entries close; the practice window (Dec 1–4) is only a local
measuring stick. The board's top entries are practice-window hindsight
replays (around 1.43) that will likely collapse on fresh data, so the
target is a policy that generalizes, not one that fits December 1–4.

## Where version 7 comes from

The v3 base was: first entry after 8 closes when the 8-candle return
is positive, size 33% per asset, a 3% portfolio equity stop, a
24-step cooldown, and re-entry on close above the 48-candle average
with the 24-candle return above +0.2%. It scored 1.0615 on practice.
Version 6 kept that base and made the stop a true stop-once (all99 +
stop-once): practice 1.0615, holdout mean 1.0038, suite mean 0.9974.
Both were beaten on all three fresh legs by the version 7 candidate,
which the research found by mapping one dimension at a time and
keeping only changes that won on practice, holdout mean, and suite
mean together.

## What version 7 changes, and why

**Drop SOL.** SOL's entries lost money in every regime tested. Cutting
it leaves two assets that split the book, and removes a whole class
of losing trades. SOL is still counted in the breadth gate (its return
is signal), it just never gets bought.

**Size 50, not 33.** With three assets at a third each, the book was
never fully invested when one asset lagged. Two assets at half each
hold about all of it while the trend is up, and the free-balance
sizing means the second buy is exactly the half that is left.

**Entry floor +0.2%, not 0.** A merely positive 8-candle return let
flat-market noise in. Requiring more than +0.2% keeps the flat-market
edge: on a flat feed the bot never buys at all.

**Breadth gate, window 6, timeout 2.** A first entry also needs at
least 2 of the 3 assets to show a 6-candle return above +0.2%. The
window was mapped on both sides: 4 is too fast (the gate fires on
grind noise and the grind leg collapses), 16 is too slow (the chop
leg breaks), 8 was the old best, 6 is better. A lone signal does not
block forever: the bot waits up to 2 candles for a second asset to
confirm, then it may enter. The gate is a pre-filter only — the actual
buy still needs the asset's own 8-candle return above +0.2% — and it
never applies to re-entries.

**Escalating stop 5/7/9% and cooldown 24/36/54.** The first stop is
looser than v3's 3%, so chop does not churn the book; the second and
third stops cut deeper (7%, 9%) and wait longer (36, 54 steps) because
a second or third drawdown is more likely a real trend than noise.
The stop itself has no budget: whenever the bot holds and holdings
fall below the level, it sells everything in full on that step. The
budget bites only in re-entry — after the third stop there is none,
ever.

**Re-entry unchanged in shape.** After the cooldown, close above the
48-candle average and the 24-candle return above +0.2%. The 48-candle
average filters dead-cat bounces; the 24-candle window catches
V-shaped recoveries.

## Research numbers

The version 7 candidate (drop-SOL + timeout2 + escalating stop
5/7/9% + floor 0.002 + escalating cooldown 24/36/54 + breadth window
6, breadth 2, warmup 8), evaluated by the research harness:

- practice **1.0731** (final 1.1002, worst drawdown 2.46%, 2 trades)
- holdout mean **1.0045**, suite mean **1.0124**
- fresh mean **1.0285**, fresh worst **0.8965**
- bootstrap out-of-sample mean **1.0688**, p5 **0.9943**, p10 **1.0124**

It beats the previous best on all three legs (practice +0.0048,
holdout mean +0.0020, suite mean +0.0090), driven by the chop, flash,
and grind legs. The breadth-window dimension is now mapped on both
sides (4 too fast, 6 best, 8 old best, 16 too slow), so there is no
further tuning to do on it without a new hypothesis — and the
practice window is exhausted as a signal anyway (see WIN-CRITERIA.md).

## Exactness

All money math is exact integer arithmetic with BigInt (pBTC). No
float touches a price: returns are compared by cross-multiplication
((k − c) × 1000 > c × 2 for +0.2%), the stop by E × 100 <
peak × (100 − level), buy sizes by integer division, fills by the
kit's floor rules. No randomness, no network, no model calls, no
state beyond the lines seen so far. Two runs on the same feed give
byte-identical answers.
