// BTC Ledger bot — core holding with a portfolio equity stop.
//
// Strategy (see STRATEGY.md for the full reasoning):
//   * Enter each asset once, near the start, after a short warmup (8 candles) and only
//     when the 8-candle return is positive (ret8 > 0): the medium-term drift must
//     already be up. (v3: was "not a cliff", ret8 > -2%. Buying into a falling asset
//     paid fees to ride the dip down; waiting for the turn dodges RAY's opening dip
//     on practice — RAY's ret8 first turns positive at step 32 — and improves every
//     fresh regime in the holdout suite.) Size 33% of total holdings per asset,
//     capped by the free BTC balance, so the three assets together hold at most
//     ~99% of holdings and the bot is invested while the medium-term drift is up.
//   * Portfolio equity stop (v4, true-stop): if total holdings fall 3% below their
//     running peak, sell every held asset on that step (whole positions), re-arm the
//     peak at the new level, then wait 24 steps (6h) and only re-enter an asset on a
//     confirmed recovery — close above its 48-candle average AND 24-candle return
//     above +0.2%. The 24-candle window (v2: was 48 candles at +0.5%) catches
//     V-shaped recoveries while the 48-candle average still filters dead-cat bounces.
//     The stop fires AT MOST ONCE per run (stopsLeft = 1, decoupled from re-entry):
//     after the one stop the bot re-enters on recovery and then rides through any
//     later drawdown with no further stop. The single stop captures the tail
//     insurance (late / grind scenarios) while the ride-through keeps the chop36
//     recovery that a 3-stop budget churns away (validated: holdout 1.0038, suite
//     0.9974, practice 1.0615 — see STRATEGY.md v4 section).
//   * No new entries in the final steps (an order decided on the last step never fills).
//
// Everything is exact integer arithmetic (BigInt, pBTC). No floats touch a price:
// returns and averages are compared by cross-multiplication, the stop by
// E*100 < peak*97, and buy sizes by integer division. No randomness, no network,
// no model calls, no state beyond the lines seen so far, so two runs on the same
// feed give byte-identical answers.
//
// Ledger: the bot mirrors the house engine exactly — BTC balance, per-asset quantities,
// pending orders and latest closes — so the total holdings E it computes, the spend a
// buy needs, and the quantity a sell closes are the engine's own numbers. One pending
// order per asset at most: while an order is unresolved the asset holds (an order
// decided on a line fills at that asset's next candle open, or is rejected when the
// asset has no candle at the next step).

const STEP_MS = 15 * 60_000;
const START_PBTC = 1_000_000_000_000n;
const FEE_NUM = 9970n; // 0.3% fee: keep 9970/10000 of the value
const FEE_DEN = 10_000n;
const SCALE = 1_000_000_000_000n; // pBTC per BTC, and 10^-12 units per whole unit

// Strategy constants (validated on the practice window and on mirrored /
// bootstrapped scenarios; see STRATEGY.md).
const WARMUP = 8; // candles of history before the first entry
const SIZE_PCT = 33; // buy size, percent of total holdings, per asset
const STOP_NUM = 97n; // equity stop: E < peak * 97/100
const STOP_DEN = 100n;
const COOLDOWN_STEPS = 24; // 6h after a stop before any re-entry
const RE_SMA_N = 48; // re-entry: close above the 48-candle average ...
const RE_K = 24; // ... and the 24-candle return above +0.2% (v2: was 48 / +0.5%)
const RE_RET_NUM = 2n;
const RE_RET_DEN = 1000n;
const MAX_STOPS = 1; // the stop fires at most once per run (true-stop, see below)
const ENTRY_CUTOFF_STEP = 282; // no new entries once the step index reaches this
const MIN_TRADE_PCT = 20;

const HOLD = '{"action":"hold"}\n';

/** Per-asset state. */
class Asset {
  constructor() {
    this.closes = []; // BigInt closes, oldest first
    this.held = false; // a filled position is open (mirrors the engine)
    this.pending = null; // { side, t, spend, qty } — one unresolved order at most
    this.latestClose = 0n;
    this.pos = 0n; // quantity held, in 10^-12 units
  }
}

const assets = new Map(); // asset symbol -> Asset
let btc = START_PBTC; // BTC balance, pBTC
let reserved = 0n; // spend of buy orders decided but not yet filled/rejected
let peakE = 0n; // running peak of total holdings since the last stop
let peakSet = false;
let stopped = false; // an equity stop has fired at least once
let stopsLeft = MAX_STOPS; // stop-armed flag, decoupled from re-entry (see below)
let stopT = -1; // t of the step on which the stop triggered (-1: none armed)
let cooldownUntilT = -1; // no re-entry before this t
let t0 = -1; // t of the first line seen

function assetOf(sym) {
  let a = assets.get(sym);
  if (a === undefined) assets.set(sym, (a = new Asset()));
  return a;
}

/** floor(q * p / 10^12): the pBTC value of q units at price p. */
function value(q, p) {
  return (q * p) / SCALE;
}

/** Total holdings: BTC balance plus every position at its latest close. */
function totalHoldings() {
  let e = btc;
  for (const a of assets.values()) {
    if (a.pos !== 0n && a.latestClose !== 0n) e += value(a.pos, a.latestClose);
  }
  return e;
}

/** Largest buy pct (<= SIZE_PCT) whose spend fits the free BTC balance, or null. */
function buyPct() {
  const e = totalHoldings();
  if (e === 0n) return null;
  const avail = btc - reserved;
  if (avail <= 0n) return null;
  let pct = (avail * 100n) / e;
  if (pct > BigInt(SIZE_PCT)) pct = BigInt(SIZE_PCT);
  if (pct < BigInt(MIN_TRADE_PCT)) return null;
  return Number(pct);
}

/** 48-candle simple average comparison: close > mean(closes[-48:]) via cross-multiplication. */
function aboveSma(closes, n, close) {
  const m = Math.min(n, closes.length);
  let sum = 0n;
  for (let i = closes.length - m; i < closes.length; i++) sum += closes[i];
  return close * BigInt(m) > sum;
}

/** The decision for one candle line. Returns the JSON line to write (with newline). */
function decide(line) {
  let c;
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const o = BigInt(open);
  const k = BigInt(close);
  if (t0 === -1) t0 = t;
  const a = assetOf(asset);

  // Resolve this asset's pending order: it filled at this candle's open when this
  // is the very next step, and was rejected when the asset had no candle then.
  if (a.pending !== null) {
    const p = a.pending;
    a.pending = null;
    if (t === p.t + STEP_MS) {
      if (p.side === 'buy') {
        reserved -= p.spend;
        // A zero open cannot price a fill: the engine would reject it, so do the same.
        const qty = o === 0n ? 0n : ((p.spend * FEE_NUM) / FEE_DEN) * SCALE / o;
        if (qty !== 0n) {
          btc -= p.spend;
          a.pos += qty;
          a.held = true;
        }
        // qty 0: the fill was rejected, the BTC stays put, still not holding.
      } else {
        const v = value(p.qty, o);
        const proceeds = (v * FEE_NUM) / FEE_DEN;
        a.pos -= p.qty;
        btc += proceeds;
        a.held = a.pos !== 0n;
      }
    } else if (p.side === 'buy') {
      reserved -= p.spend; // rejected (no candle at the next step): spend freed
    }
    // a rejected sell changes nothing: the position is still held.
  }
  // A zero close carries no price information: leave the ledger untouched and hold.
  // (Without this, valuing the position at zero would fake a portfolio crash and
  // trip the equity stop on garbage data.)
  if (k === 0n) return HOLD;
  a.latestClose = k;
  a.closes.push(k);
  // Only the last 49 closes are ever read (48-candle return, 48-candle average);
  // keep the history bounded so a longer-than-expected feed cannot grow memory.
  if (a.closes.length > 64) a.closes.shift();
  const stepIdx = Math.floor((t - t0) / STEP_MS);
  const E = totalHoldings();

  // The stop step is over once a later t arrives: re-arm the peak at the new level.
  if (stopT !== -1 && t > stopT) {
    peakE = E;
    peakSet = true;
    stopT = -1;
  }
  if (!peakSet || E > peakE) {
    peakE = E;
    peakSet = true;
  }

  // --- portfolio equity stop: sell every held asset on the trigger step ---
  // True-stop (v4): the stop-armed flag (stopsLeft) gates ONLY the initial trigger.
  // The t === stopT continuation is ungated, so the other held assets still sell as
  // part of the same stop event. Once the one stop is spent, re-entry still works
  // (the re-entry branch has no stop-budget gate) and later drawdowns are ridden
  // through. The old MAX_STOPS gate sat in the re-entry branch and capped re-entries,
  // not stops — it made the bot permanently flat after the budget was spent.
  if (a.held && ((stopsLeft > 0 && E * STOP_DEN < peakE * STOP_NUM) || t === stopT)) {
    if (t !== stopT) {
      stopT = t;
      stopped = true;
      stopsLeft -= 1;
      cooldownUntilT = t + COOLDOWN_STEPS * STEP_MS;
    }
    // The sell quantity is fixed now, from E and the latest close, exactly as the
    // engine computes it: floor(floor(E*100/100) * 10^12 / close), capped at the
    // position. (pct 100 always covers the whole position up to integer rounding.)
    let qty = (E * SCALE) / k;
    if (qty > a.pos) qty = a.pos;
    if (qty === 0n) return HOLD; // nothing to sell; stays held, retries next line
    a.pending = { side: 'sell', t, spend: 0n, qty };
    return '{"action":"sell","pct":100}\n';
  }
  if (a.held) return HOLD;
  // Never decide an order for an asset whose previous order is still unresolved.
  if (a.pending !== null) return HOLD;
  if (stepIdx >= ENTRY_CUTOFF_STEP) return HOLD;
  if (a.closes.length <= WARMUP) return HOLD;

  if (stopped) {
    // Re-entry after a stop: only after the cooldown, only on a confirmed recovery.
    // There is deliberately NO stop-budget gate here: the stop-armed flag (stopsLeft)
    // already disarms the stop itself, and re-entry must keep working after the one
    // stop — otherwise the bot would sit in cash and forfeit every recovery (the
    // one-shot failure: updip -0.1609, flash10 -0.0792). The stop can never re-fire
    // because stopsLeft is 0, not because re-entry is blocked.
    if (t < cooldownUntilT) return HOLD;
    if (a.closes.length <= Math.max(RE_SMA_N, RE_K)) return HOLD;
    const c48 = a.closes[a.closes.length - RE_K - 1];
    // ret24 > +0.2%  <=>  (k - c48) * 1000 > c48 * 2
    if ((k - c48) * RE_RET_DEN <= c48 * RE_RET_NUM) return HOLD;
    if (!aboveSma(a.closes, RE_SMA_N, k)) return HOLD;
  } else {
    // First entry: the 8-candle return must be positive — close above the close
    // 8 candles ago. (v3: was ret8 > -2%. A flat market never enters now: buying
    // a flat asset only pays fees, so holding scores better there too.)
    const c8 = a.closes[a.closes.length - WARMUP - 1];
    if (k <= c8) return HOLD;
  }

  const pct = buyPct();
  if (pct === null) return HOLD;
  const spend = (E * BigInt(pct)) / 100n;
  reserved += spend;
  a.pending = { side: 'buy', t, spend, qty: 0n };
  return `{"action":"buy","pct":${pct}}\n`;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8; every line read is
 * answered, an empty one or one it cannot read with a hold.
 */
async function* stdinLines() {
  let rest = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in.
  if (!process.stdout.write(decide(line))) {
    await new Promise((resolve) => process.stdout.once('drain', resolve));
  }
}
