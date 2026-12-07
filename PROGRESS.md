# PROGRESS — BTC Ledger v4 revision (2026-12-06, started 17:57 CST)

- [x] Verified tree clean at bc99bb4 (v3). free 574MB / avail 749MB — light runs only.
- [x] Board probe (read-only): ranks 1–11 TIED at score 1.429529 / final 1.437163 /
      DD 0.5312% / 49–50 trades — hindsight-DP optima on practice. Rank 50: 1.1501.
      Our v3: rank 603, score 1.061537. Wrote WIN-CRITERIA.md — prize line is a hindsight
      number; target is the best GENERALIZING adaptive swing policy, not 1.4295.
- [x] R1 reverse: practice swings characterized + exact single-asset DP optimum
      (sleeves total 1.2440; joint board optimum 1.4372). DP buys −1..−2% dips,
      sells +1.2..+1.7%, holds 5–17 steps. Mean reversion after −1% drops is only
      +0.5% over 4 candles — ~zero expectancy after the 0.6% fee. Worst DD 2.46%
      is a broad pullback at step 221, not the opening; window is back-loaded
      (+9% rally steps 200–287).
- [x] Swing policy tested (stage 1: 180 configs practice-only; stage 2: 576 configs
      over 8 regimes): best practice 1.0579 < v3 1.0615; robust configs ~0.99.
      Dip-buying has no online edge — the DP's edge is hindsight timing.
- [x] V4 one-knob tests D1–D6 (trailing stop, take-profit, fast re-entry, reversal
      exit, RAY swing, dip entry): ALL worse than v3 on practice and/or suite/holdout.
- [x] Caught + fixed a replica bug (V4 stop sold only the first asset per trigger
      step — missing main.ts's `t == stopT` forced-sell). Fixed replica reproduces
      v3 exactly (full 1.0615, suiteMean 0.9965, worst 0.9009, holdMean 0.9591).
      All D/E numbers re-run on the fixed replica.
- [x] E7 concentration (ETH+RAY 50/50): practice 1.0742 (+0.0127) but suiteMean 0.9925,
      worst 0.8818, holdMean 0.9348, holdMin 0.7652 (chop36) — REJECTED (practice gain
      bought with robustness losses; warmup-6 pattern).
- [x] E8 joint retune (72 combos): v3's own params (eq 3%, cooldown 24) are the
      optimum; alternatives tie or lose. E12 downtrend block: no-op.
- [x] R2 reverse: challenged the ceiling (750+ configs, all validations), the E7
      rejection, and the DP-transfer assumption. Ceiling is MEASURED. One open
      unknown: what the rank 20–100 entries do (source withheld, unverifiable).
- [x] Bug-hunter: NO FINDINGS. main.ts/test.mjs byte-identical to audited bc99bb4;
      secret scan clean; research code has no network calls; board probe never
      printed the API key.
- [x] Wrote REVERSE-REVIEW-R4.md (research dir) + v4 section in STRATEGY.md.
- [x] OUTCOME: no code change beats v3 robustly. v4 ships NO main.ts change.
      Recommendation: KEEP v3 submitted (01a246aa); do not replace with any variant.
- [ ] Handover to main agent (this report). NO bundle/submit/push — main agent does that.

## v5 (2026-12-07, new-method attempt — NO CODE CHANGE SHIPPED: negative result)
- Lead-lag diagnostic: cross-asset 4-candle lead-lag corr −0.11..+0.12, same-asset
  momentum −0.09..+0.04 — no predictive edge; rotation not built (would bleed fees).
- 23 configs across 7 new mechanisms, all full-validated (practice + 12-scenario
  suite + 6 holdout + 30 OOS boots) in `../btc-ledger-research/v5.py`:
  profit-gated trailing stop (0.989–0.990), vol-adaptive stop (1.051–1.056),
  scale-out 50% @+3/+5% (1.041–1.042), pyramid/staged entry (1.054–1.061),
  breadth≥2 entry gate (1.0626 practice but holdout-min 0.8190 — MIXED, rejected),
  SMA24 entry gate (1.0630 practice but holdout-min 0.7816), ratchet stop (1.0560),
  two-window entry (1.0582), shallow equity trail 1–2% + fast re-entry (0.974–1.057,
  holdout-min collapses to 0.71–0.76). Full table in REVERSE-REVIEW-R5.md.
- OUTCOME: nothing beats v3 on practice AND robustness. v3 stays submitted
  (01a246aa). Do not re-run these families; next attempt needs a different game
  shape, not another knob on the same shape.

## v6 (2026-12-08 — TRUE-STOP adoption: all99 + stop-once, SHIPPED)
- 35 test families (26–35) after v5. The breakthrough: the TRUE stop.
  The old MAX_STOPS gate sat in the RE-ENTRY branch (capped re-entries,
  not stops). The true stop decouples them: a stopsLeft flag gates ONLY
  the stop trigger; re-entry always works after cooldown.
- all99 + true-stop ms=1 (mapping {3:99,2:99,1:99,0:99}, i.e. v3 exposure):
  practice 1.0615 (byte-identical tie — structural, passes), holdout mean
  1.0038 (+0.0447, first ever above 1.0), suite mean 0.9974 (+0.0009,
  first ever to beat v3), holdout min 0.9438, suite worst 0.9009 (ties v3),
  freshMean 1.0197, freshWorst 0.8957. First variant ever to beat v3 on
  BOTH fresh legs. ms=2 also measured (holdout 0.9806, suite 0.9986) but
  ms=1 chosen: better mean AND better worst-case for one hidden window.
- BASE: live plain v3 (fixed 33%, GitHub 62c3bf4b, local bc99bb4). The
  local dynamic sizing (40/33/26, commits 9a796c8/7085d63/14db199) was
  NEVER submitted and is DROPPED — this adoption applies ONLY the
  true-stop change to plain v3.
- Implementation: MAX_STOPS 3→1, stopsLeft flag, trigger gated on
  stopsLeft>0 (continuation t===stopT ungated), re-entry gate removed.
  test.mjs updated (true-stop test: exactly 1 stop, re-entry works, no
  second stop; sharp-drop test documents stragglers ride through).
  12/12 tests pass. grade-local practice 1.061537264439, action log
  byte-identical to v3. TS-vs-Python cross-check on holdout/suite:
  see ../btc-ledger-research/btc-ts-crosscheck-result.md.
- Bug-hunter audit: NO FINDINGS (no sinks, no deps, no secrets, exact
  BigInt only; nStops dead state removed).
- OUTCOME: v6 SHIPPED (replaces v3 01a246aa). Submit before entries close
  2026-12-11T12:00:00Z; update entered.json.
