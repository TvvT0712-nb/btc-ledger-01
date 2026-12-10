#!/usr/bin/env node
/* BTC Ledger bot — version 7.
 *
 * One BTC of paper money, three assets quoted in BTC (ETH, SOL, RAY),
 * 15-minute candles. The bot reads one JSON candle line at a time from
 * stdin and answers each with exactly one JSON decision before the next
 * line arrives: hold, or buy/sell a whole-number percent of total
 * holdings.
 *
 * Version 7 strategy, in short:
 * - SOL never buys. Its entries lost money in every regime the research
 *   tested, so the two remaining assets split the book instead.
 * - First entry after 8 closes, only when the 8-candle return is above
 *   +0.2%, and only when the breadth gate allows it: at least 2 of the
 *   3 assets must have a 6-candle return above +0.2%. If only one asset
 *   shows a signal, the bot waits up to 2 candles for a second one
 *   (timeout) before it may enter. The 6-candle window turns the gate
 *   positive earlier than an 8-candle one, without firing on grind
 *   noise the way a 4-candle window does.
 * - Buy size is 50% of total holdings per asset, so ETH and RAY together
 *   hold about all of it while the trend is up.
 * - Portfolio equity stop, escalating: the first stop fires at -5% from
 *   the running peak, the second at -7%, the third at -9%. The first
 *   stop is looser so chop does not churn the book; later stops cut
 *   deeper. A stop sells every held asset in full on the same step.
 * - After a stop, the bot waits an escalating cooldown (24, then 36,
 *   then 54 steps) and re-enters only on a confirmed recovery: close
 *   above its 48-candle average AND the 24-candle return above +0.2%.
 *   After the third stop there is no re-entry, ever.
 * - No new entries once the step index reaches 282.
 *
 * Everything is exact integer arithmetic (BigInt, pBTC). No float ever
 * touches a price: returns are compared by cross-multiplication, the
 * stop by E*100 < peak*(100-level), buy sizes by integer division.
 * No randomness, no network, no model calls, no state beyond the lines
 * seen so far, so two runs on the same feed give byte-identical answers.
 */

const STEP_MS = 900000;
const START_PBTC = 1000000000000n;
const FEE_NUM = 9970n; // 0.3% fee: keep 9970 of every 10000
const FEE_DEN = 10000n;
const SCALE = 1000000000000n; // pBTC per BTC, and 10^-12 units per whole unit

// Version 7 strategy constants.
const WARMUP = 8; // entry needs more than 8 closes
const SIZE_PCT = 50; // buy size, percent of total holdings, per asset
const MIN_TRADE_PCT = 20; // smallest order the rules accept
const ENTRY_CUTOFF_STEP = 282; // no new entries at this step index or later
const RE_SMA_N = 48; // re-entry: close above the 48-candle average
const RE_K = 24; // re-entry: 24-candle return above +0.2%
const MAX_STOPS = 3; // no re-entry after the third stop
const BREADTH_WINDOW = 6; // breadth gate looks back 6 candles
const BREADTH_MIN = 2; // at least 2 of 3 assets must show the signal
const TIMEOUT_CANDLES = 2; // wait at most 2 candles for a second signal
const DROP_ASSET = "SOL"; // never buys
const ASSETS = ["ETH", "SOL", "RAY"];
const COOLDOWN_BASE = 24; // cooldown steps: 24, 36, 54 by stop count

// Per-asset state.
const assets = new Map();
for (const name of ASSETS) {
  assets.set(name, {
    closes: [], // BigInt closes, oldest first, last 64 kept
    held: false, // a filled position is open
    pending: null, // {side, t, spend, qty} or null
    latestClose: 0n,
    pos: 0n, // quantity held, in 10^-12 units
  });
}

// Module state.
let btc = START_PBTC;
let reserved = 0n; // spend of buy orders decided but not yet filled/rejected
let peakE = 0n;
let peakSet = false;
let stopped = false; // an equity stop has fired at least once, never reset
let nStops = 0; // count of stops fired
let stopT = -1; // t of the step on which the stop triggered
let cooldownUntilT = -1;
let signalT = -1; // t of the first breadth-signal candle, -1 = none
let t0 = -1; // t of the first line seen

function value(q, p) {
  return (q * p) / SCALE; // floor
}

function totalHoldings() {
  let e = btc;
  for (const a of assets.values()) {
    if (a.pos !== 0n && a.latestClose !== 0n) e += value(a.pos, a.latestClose);
  }
  return e;
}

function buyPct() {
  const e = totalHoldings();
  if (e === 0n) return null;
  const avail = btc - reserved;
  if (avail <= 0n) return null;
  let pct = Number((avail * 100n) / e); // integer division
  if (pct > SIZE_PCT) pct = SIZE_PCT;
  if (pct < MIN_TRADE_PCT) return null;
  return pct;
}

function aboveSma(closes, n, close) {
  const m = Math.min(n, closes.length);
  let sum = 0n;
  for (let i = closes.length - m; i < closes.length; i++) sum += closes[i];
  return close * BigInt(m) > sum;
}

// A return above +0.2%: (k - c) / c > 0.002, compared exactly.
function aboveFloor(k, c) {
  return (k - c) * 1000n > c * 2n;
}

function decide(line) {
  let d;
  try {
    d = JSON.parse(line);
  } catch {
    return { action: "hold" };
  }
  if (!d || typeof d !== "object") return { action: "hold" };
  const asset = d.asset;
  if (typeof asset !== "string") return { action: "hold" };
  const t = d.t;
  if (typeof t !== "number" || !Number.isSafeInteger(t)) return { action: "hold" };
  if (typeof d.open !== "string" || !/^[0-9]{1,20}$/.test(d.open)) {
    return { action: "hold" };
  }
  if (typeof d.close !== "string" || !/^[0-9]{1,20}$/.test(d.close)) {
    return { action: "hold" };
  }
  const o = BigInt(d.open);
  const k = BigInt(d.close);
  const a = assets.get(asset);
  if (!a) return { action: "hold" };
  if (t0 === -1) t0 = t;

  // Resolve this asset's pending order first.
  if (a.pending !== null) {
    const p = a.pending;
    a.pending = null;
    if (t === p.t + STEP_MS) {
      // Filled at this candle's open.
      if (p.side === "buy") {
        reserved -= p.spend;
        const qty = o === 0n ? 0n : ((p.spend * FEE_NUM / FEE_DEN) * SCALE) / o;
        if (qty !== 0n) {
          btc -= p.spend;
          a.pos += qty;
          a.held = true;
        }
        // qty 0: rejected, BTC stays, still not holding.
      } else {
        const v = value(p.qty, o);
        const proceeds = (v * FEE_NUM) / FEE_DEN;
        a.pos -= p.qty;
        btc += proceeds;
        a.held = a.pos !== 0n;
      }
    } else {
      // No candle at the next step: the order never filled.
      if (p.side === "buy") reserved -= p.spend;
      // Sell rejected: nothing changes, the position is still held.
    }
  }

  // A zero close carries no price information: leave the ledger untouched.
  if (k === 0n) return { action: "hold" };
  a.latestClose = k;
  a.closes.push(k);
  if (a.closes.length > 64) a.closes.shift();
  const stepIdx = Math.floor((t - t0) / STEP_MS);
  const E = totalHoldings();

  // Stop re-arm: on the first line after the stop step, the peak restarts
  // at current holdings.
  if (stopT !== -1 && t > stopT) {
    peakE = E;
    peakSet = true;
    stopT = -1;
  }
  // Peak.
  if (!peakSet || E > peakE) {
    peakE = E;
    peakSet = true;
  }

  // Breadth gate (ETH and RAY lines only, while no stop has fired).
  // It counts all three assets' 6-candle returns, each ending at that
  // asset's latest recorded close — the research gate reads the history
  // as it stands when the line is decided, before the current close is
  // pushed. For this line's own asset the current close was just
  // pushed, so its latest recorded close is the previous candle
  // (prev = closes[len-2], old = closes[len-8]); for the other assets
  // the latest recorded close is already their last one (prev =
  // closes[len-1], old = closes[len-7]). A uniform len-2/len-8 for
  // every asset would read the other two one candle stale and delay
  // entries by a step.
  let breadthBlocked = false;
  if (!stopped && asset !== DROP_ASSET) {
    let nUp = 0;
    let anySignal = false;
    for (const x of ASSETS) {
      const H = assets.get(x).closes;
      let prev;
      let old;
      if (x === asset) {
        if (H.length < BREADTH_WINDOW + 2) continue;
        prev = H[H.length - 2];
        old = H[H.length - BREADTH_WINDOW - 2];
      } else {
        if (H.length < BREADTH_WINDOW + 1) continue;
        prev = H[H.length - 1];
        old = H[H.length - BREADTH_WINDOW - 1];
      }
      if (aboveFloor(prev, old)) {
        nUp++;
        anySignal = true;
      }
    }
    if (nUp >= BREADTH_MIN) {
      signalT = -1;
      breadthBlocked = false;
    } else if (!anySignal) {
      signalT = -1;
      breadthBlocked = true;
    } else {
      if (signalT === -1) signalT = t;
      if (t - signalT >= TIMEOUT_CANDLES * STEP_MS) {
        signalT = -1;
        breadthBlocked = false;
      } else {
        breadthBlocked = true;
      }
    }
  }

  // Equity stop, escalating: 5%, then 7%, then 9% below the peak.
  // No budget gate on the trigger itself; the budget bites only in
  // re-entry. The t === stopT continuation is ungated, so the other
  // held assets still sell as part of the same stop event.
  const levelPct = 5 + 2 * nStops;
  if (a.held && (E * 100n < peakE * BigInt(100 - levelPct) || t === stopT)) {
    if (t !== stopT) {
      // Fresh trigger.
      const nBefore = nStops;
      stopT = t;
      stopped = true;
      nStops += 1;
      const cd = Math.round(COOLDOWN_BASE * Math.pow(1.5, nBefore));
      cooldownUntilT = t + cd * STEP_MS;
    }
    let qty = (E * SCALE) / k;
    if (qty > a.pos) qty = a.pos;
    if (qty === 0n) return { action: "hold" };
    a.pending = { side: "sell", t, spend: 0n, qty };
    return { action: "sell", pct: 100 };
  }

  if (a.held) return { action: "hold" };
  if (a.pending !== null) return { action: "hold" };
  if (stepIdx >= ENTRY_CUTOFF_STEP) return { action: "hold" };
  if (a.closes.length <= WARMUP) return { action: "hold" };
  if (asset === DROP_ASSET) return { action: "hold" };

  if (stopped) {
    // Re-entry: after the cooldown, on a confirmed recovery.
    if (nStops >= MAX_STOPS) return { action: "hold" };
    if (t < cooldownUntilT) return { action: "hold" };
    if (a.closes.length <= Math.max(RE_SMA_N, RE_K)) return { action: "hold" };
    const c24 = a.closes[a.closes.length - RE_K - 1];
    if (!aboveFloor(k, c24)) return { action: "hold" };
    if (!aboveSma(a.closes, RE_SMA_N, k)) return { action: "hold" };
  } else {
    // First entry: the breadth gate and the 8-candle return must agree.
    if (breadthBlocked) return { action: "hold" };
    const c8 = a.closes[a.closes.length - WARMUP - 1];
    if (!aboveFloor(k, c8)) return { action: "hold" };
  }

  // Buy.
  const pct = buyPct();
  if (pct === null) return { action: "hold" };
  const spend = (E * BigInt(pct)) / 100n;
  reserved += spend;
  a.pending = { side: "buy", t, spend, qty: 0n };
  return { action: "buy", pct };
}

// stdin: one JSON line in, one JSON line out, in lockstep. Lines are split
// on "\n" alone and decoded as UTF-8; every line read is answered (an
// empty or unparseable line with a hold). Backpressure: stdin pauses while
// the stdout pipe is full and resumes on drain.
const { stdin, stdout } = process;
stdin.setEncoding("utf8");
let buf = "";
let needDrain = false;

function drainBuf() {
  let idx;
  while ((idx = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    if (!stdout.write(JSON.stringify(decide(line)) + "\n")) {
      needDrain = true;
      stdin.pause();
      return;
    }
  }
}

stdout.on("drain", () => {
  needDrain = false;
  drainBuf();
  stdin.resume();
});

stdin.on("data", (chunk) => {
  buf += chunk;
  drainBuf();
});

stdin.on("end", () => {
  if (buf.length > 0) {
    stdout.write(JSON.stringify(decide(buf)) + "\n");
    buf = "";
  }
});
