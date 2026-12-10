# BTC Ledger — Win criteria

## The bar

The final window (Dec 11–14, 2026 data, 288 steps) decides. Practice
scores do not count. The board's top entries are practice-window
hindsight replays (around 1.43) that will likely collapse in the
final window, so beating them on practice is not the target and
chasing their number is not the game.

## What counts as winning

A generalizing adaptive policy that beats v6 on all three fresh legs
— practice, holdout mean, and suite mean — with a clear margin on
fresh-regime downside, not a practice-only spike. Version 7 does:

- practice 1.0731 (v6: 1.0615)
- holdout mean 1.0045 (v6: 1.0038)
- suite mean 1.0124 (v6: 0.9974)
- fresh mean 1.0285, fresh worst 0.8965
- bootstrap out-of-sample mean 1.0688, p5 0.9943

Three paid places; first place takes $30 of the $50 pool.

## What is off the table

No further tuning on the practice window. It is exhausted as a
signal: the research already mapped the live dimensions on both sides
(breadth window 4 too fast, 6 best, 8 old best, 16 too slow; tighter
stops churn; skip-first-re-entry is a wash), and further knob-turning
on December 1–4 data is overfitting to a window that does not count.
A new hypothesis — a genuinely different mechanism, not another knob
— is the only thing that justifies another round.
