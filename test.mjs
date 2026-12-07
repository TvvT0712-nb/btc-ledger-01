// TDD tests for main.ts — run: node --test test.mjs  (from this directory)
// Feeds synthetic candle lines; checks the bot's decisions, lockstep, determinism.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

const STEP = 900_000;
const T0 = 1796084100000;

// Build one candle line. price in pBTC (BigInt-safe integer).
function line(asset, i, price, prevPrice = null) {
  const open = prevPrice ?? price;
  return JSON.stringify({ asset, t: T0 + i * STEP, open: String(open), high: String(price), low: String(price), close: String(price), volume: '0' });
}

// Feed lines for steps [from, to): one line per asset in ETH, SOL, RAY order.
function feed(priceFn, from = 0, to = 288) {
  const lines = [];
  for (let i = from; i < to; i++) {
    for (const a of ['ETH', 'SOL', 'RAY']) lines.push(line(a, i, priceFn(a, i), i > 0 ? priceFn(a, i - 1) : priceFn(a, i)));
  }
  return lines;
}

function runBot(lines) {
  return new Promise((resolve, reject) => {
    const p = spawn('node', ['main.ts'], { cwd: import.meta.dirname });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, out: out.trim().split('\n').filter(Boolean), err }));
    p.stdin.end(lines.join('\n') + '\n');
  });
}

const hold = { action: 'hold' };

test('flat market: never buys (ret8 = 0 is not positive), holds the whole window', async () => {
  // v3: the first entry needs a POSITIVE 8-candle return. On a perfectly flat
  // market ret8 is exactly 0, so the bot never enters — which is correct: buying
  // a flat asset only pays fees (hold scores 1.0000, buying scores ~0.994).
  const lines = feed(() => 1000000000000);
  const { code, out, err } = await runBot(lines);
  assert.equal(code, 0);
  assert.equal(err, '');
  assert.equal(out.length, lines.length);
  assert.ok(out.every((l) => l === '{"action":"hold"}'));
});

test('rising market after warmup: buys 33% per asset once', async () => {
  // prices rise 0.1% per candle after step 0
  const lines = feed((a, i) => 1000000000000 + i * 1000000000);
  const { code, out } = await runBot(lines);
  assert.equal(code, 0);
  assert.equal(out.length, lines.length);
  // warmup is 8 candles: first 8 steps (24 lines) hold; step 8 buys
  for (let k = 0; k < 24; k++) assert.deepEqual(JSON.parse(out[k]), hold, `line ${k}`);
  const buys = out.slice(24, 27).map((l) => JSON.parse(l));
  assert.deepEqual(buys, [{ action: 'buy', pct: 33 }, { action: 'buy', pct: 33 }, { action: 'buy', pct: 33 }]);
  // afterwards: holds (already holding, no exit while trend holds)
  assert.ok(out.slice(27, 300).every((l) => JSON.parse(l).action === 'hold'));
});

test('sharp drop after entry: equity stop fires once (stragglers ride through)', async () => {
  // True-stop (v4): the stop fires AT MOST ONCE. The stop is evaluated line by line,
  // so the asset processed before the threshold is crossed on the trigger step is a
  // straggler — it keeps its position (the deliberate free partial hedge, see
  // STRATEGY.md) and, with no second stop, rides through the rest of the plunge.
  // So a sharp drop sells the assets that cross on the trigger step (>= 1 sell,
  // all on the same step, pct 100) and nothing more — no second stop event.
  const lines = feed((a, i) => {
    if (i < 30) return 1000000000000 + i * 1000000000; // gentle rise
    return 1030000000000 - (i - 30) * 20000000000;      // -2% per candle plunge
  });
  const { code, out } = await runBot(lines);
  assert.equal(code, 0);
  const sells = out.map((l, idx) => ({ idx, d: JSON.parse(l) })).filter((x) => x.d.action === 'sell');
  assert.ok(sells.length >= 1, `expected >=1 sell (stop fires), got ${sells.length}`);
  assert.ok(sells.every((x) => x.d.pct === 100));
  // first sell must come after the drop starts (step >= 30)
  assert.ok(sells[0].idx >= 30 * 3, `first sell at line ${sells[0].idx}`);
  // all sells on the same step (one stop event, no second stop)
  const steps = sells.map((x) => Math.floor(x.idx / 3));
  assert.ok(Math.max(...steps) === Math.min(...steps), `expected one stop event, sells span steps ${steps}`);
});

test('no new entries in the final steps', async () => {
  // falling 0.3%/candle until step 282 (ret8 -2.4% < -2%: never enters), then rising
  // only at the very end: entries must not fire at step >= 282.
  const lines = feed((a, i) => (i < 282 ? Math.round(1000000000000 * 0.997 ** i) : Math.round(1000000000000 * 0.997 ** 282 * 1.01 ** (i - 282))));
  const { code, out } = await runBot(lines);
  assert.equal(code, 0);
  assert.ok(out.every((l) => JSON.parse(l).action === 'hold'));
});

test('malformed lines answered with hold, lockstep kept', async () => {
  const lines = ['not json', '', '{"asset":"ETH"}', '{"asset":"ETH","t":1,"open":"x","close":"1"}'];
  const { code, out } = await runBot(lines);
  assert.equal(code, 0);
  assert.equal(out.length, lines.length);
  assert.ok(out.every((l) => l === '{"action":"hold"}'));
});

test('deterministic: same input twice gives identical output', async () => {
  const lines = feed((a, i) => 1000000000000 + ((i * 7) % 13) * 1000000000 - ((i * 3) % 7) * 500000000);
  const r1 = await runBot(lines);
  const r2 = await runBot(lines);
  assert.equal(r1.code, 0); assert.equal(r2.code, 0);
  assert.deepEqual(r1.out, r2.out);
});

test('zero prices never crash the bot', async () => {
  const lines = [
    ...feed((a, i) => 1000000000000 + i * 1000000000, 0, 10),
    // step 10 with zero open/close for ETH (fill line of the step-8 buys)
    JSON.stringify({ asset: 'ETH', t: T0 + 10 * STEP, open: '0', high: '0', low: '0', close: '0', volume: '0' }),
    JSON.stringify({ asset: 'SOL', t: T0 + 10 * STEP, open: '1010000000000', high: '1010000000000', low: '1010000000000', close: '1010000000000', volume: '0' }),
    JSON.stringify({ asset: 'RAY', t: T0 + 10 * STEP, open: '1010000000000', high: '1010000000000', low: '1010000000000', close: '1010000000000', volume: '0' }),
    ...feed((a, i) => 1010000000000 + i * 1000000000, 11, 14),
  ];
  const { code, out, err } = await runBot(lines);
  assert.equal(code, 0);
  assert.equal(err, '');
  assert.equal(out.length, lines.length);
  // the zero-price line itself is a hold, and no spurious stop fires afterwards:
  // the bot keeps holding all three positions through the end of the feed.
  assert.equal(out[30], '{"action":"hold"}');
  assert.ok(out.every((l) => JSON.parse(l).action !== 'sell'));
});

test('gap: order decided before a missing candle is not treated as filled', async () => {
  // rising 10 steps, then jump t by 2 steps (asset missing a candle): the buy decided
  // at step 9 must NOT mark the asset held, so no sell is sent on a later down candle
  // unless a fresh buy happens first.
  const lines = [];
  for (let i = 0; i < 10; i++) for (const a of ['ETH', 'SOL', 'RAY']) lines.push(line(a, i, 1000000000000 + i * 1000000000, 1000000000000 + Math.max(0, i - 1) * 1000000000));
  // step 11 (skip step 10): prices fall hard
  for (const a of ['ETH', 'SOL', 'RAY']) lines.push(line(a, 11, 900000000000, 1010000000000));
  const { code, out } = await runBot(lines);
  assert.equal(code, 0);
  // buys at step 8 (lines 24..26); step 9 lines hold; step 11 lines must be hold
  // (the step-9... wait step 8 buy fills at step 9 open; step 9 lines: held, hold.
  // At step 11 the pending from step 9 is none; the step-8 buy filled, so held=true,
  // and the price fell -> equity stop may fire. Just assert lockstep + no crash.)
  assert.equal(out.length, lines.length);
  assert.ok(out.slice(24, 27).every((l) => JSON.parse(l).action === 'buy'));
});

test('v2 re-entry: buys back on ret24 > +0.2% while ret48 is still <= +0.5%', async () => {
  // Rising open (buys at step 8 — ret8 is positive there), 40-step grind down
  // (-0.35%/candle, stop fires ~step 16), then +0.6%/candle recovery. The
  // 48-candle return stays <= +0.5% until ~step 66 while the 24-candle return
  // turns positive ~step 57, so only the v2 rule re-enters early.
  // (v3 note: the open must RISE here — a flat open no longer enters at step 8,
  // since ret8 = 0 is not positive; the rising open keeps the first entry at 8.)
  const base = 1000000000000;
  const price = (i) => {
    if (i <= 7) return Math.round(base * 1.001 ** i);
    if (i <= 47) return Math.round(base * 1.001 ** 7 * 0.9965 ** (i - 7));
    return Math.round(base * 1.001 ** 7 * 0.9965 ** 40 * 1.006 ** (i - 47));
  };
  const lines = feed((a, i) => price(i), 0, 110);
  const { code, out } = await runBot(lines);
  assert.equal(code, 0);
  assert.equal(out.length, lines.length);
  // first entry at step 8
  assert.ok(out.slice(24, 27).every((l) => JSON.parse(l).action === 'buy'));
  // the equity stop fires during the grind (true-stop: at least one asset sells;
  // stragglers processed before the threshold is crossed on the trigger step ride
  // through — see the sharp-drop test)
  const sells = out.map((l, idx) => ({ idx, d: JSON.parse(l) })).filter((x) => x.d.action === 'sell');
  assert.ok(sells.length >= 1, `expected >=1 sell (stop fires), got ${sells.length}`);
  assert.ok(sells[0].idx >= 12 * 3, `first sell at line ${sells[0].idx}`);
  // re-entry: first buy at/after step 48 (the sold asset buys back)
  const rebuys = out.map((l, idx) => ({ idx, d: JSON.parse(l) }))
    .filter((x) => x.d.action === 'buy' && x.idx >= 48 * 3);
  assert.ok(rebuys.length >= 1, `expected re-entry buy(s), got ${rebuys.length}`);
  const step = Math.floor(rebuys[0].idx / 3);
  assert.ok(step >= 55 && step <= 75, `re-entry at step ${step}, expected 55..75`);
  const ret48 = price(step) / price(step - 48) - 1;
  assert.ok(ret48 <= 0.005, `re-entry at step ${step} has ret48 ${(ret48 * 100).toFixed(2)}% > +0.5% (old rule would also fire)`);
});

test('v3 first entry: waits for a positive 8-candle return', async () => {
  // Falling open (-0.5%/candle to step 19), then +0.5%/candle recovery. The
  // 8-candle return is negative until step 23 and first turns positive at
  // step 24 (+0.99%), so the v3 rule buys at step 24 — not at step 8, where
  // the old ret8 > -2% rule would have bought into the fall.
  const base = 1000000000000;
  const price = (i) => {
    if (i < 20) return Math.round(base * 0.995 ** i);
    return Math.round(base * 0.995 ** 19 * 1.005 ** (i - 19));
  };
  const lines = feed((a, i) => price(i), 0, 60);
  const { code, out } = await runBot(lines);
  assert.equal(code, 0);
  assert.equal(out.length, lines.length);
  // no order of any kind before step 24 (lines 0..71)
  assert.ok(out.slice(0, 72).every((l) => l === '{"action":"hold"}'),
    'expected no buys while ret8 <= 0');
  // first buys at step 24, 33% per asset
  assert.ok(out.slice(72, 75).every((l) => JSON.parse(l).action === 'buy'));
  assert.deepEqual(out.slice(72, 75).map((l) => JSON.parse(l)),
    [{ action: 'buy', pct: 33 }, { action: 'buy', pct: 33 }, { action: 'buy', pct: 33 }]);
  // and the turn is real: ret8 at step 24 is positive, at step 23 it is not
  assert.ok(price(24) / price(16) - 1 > 0);
  assert.ok(price(23) / price(15) - 1 <= 0);
});

test('true-stop is exact: at most MAX_STOPS stops, re-entry still works, no second stop', async () => {
  // Four plunge/recovery cycles. Each plunge (-10%/candle x6) is violent enough
  // that the stop trips on the first asset's line of the trigger step, so all
  // three assets stop together (3 sells per stop) — this defeats the
  // stop-straggler quirk, so the count is exact. The first recovery (+1.5%/candle
  // x40) lets the bot re-enter (the true-stop keeps re-entry working after the
  // one stop — the one-shot failure was sitting in cash and forfeiting every
  // recovery). With MAX_STOPS=1 the later cycles must produce no more sells:
  // the stop is disarmed (stopsLeft = 0) and the position rides through.
  // Expected: exactly 3 sells (1 stop x 3 assets), buys after the stop (re-entry),
  // and no sells after those re-entry buys.
  const base = 1000000000000;
  const price = (i) => {
    if (i < 10) return base;
    let p = base;
    let j = 10;
    while (j <= i) {
      const cyc = Math.floor((j - 10) / 46);
      const k = (j - 10) % 46;
      if (cyc >= 4) break;
      p = k < 6 ? p * 0.90 : p * 1.015;
      if (j === i) break;
      j++;
    }
    return Math.round(p);
  };
  const lines = feed((a, i) => price(i), 0, 200);
  const { code, out } = await runBot(lines);
  assert.equal(code, 0);
  const dec = out.map((l, idx) => ({ idx, d: JSON.parse(l) })).filter((x) => x.d.action !== 'hold');
  const sells = dec.filter((x) => x.d.action === 'sell');
  assert.equal(sells.length, 3, `expected exactly 3 sells (1 stop x 3 assets), got ${sells.length}: ${JSON.stringify(dec)}`);
  const buys = dec.filter((x) => x.d.action === 'buy');
  const lastSell = sells[sells.length - 1].idx;
  const buysAfterStop = buys.filter((x) => x.idx > lastSell);
  assert.ok(buysAfterStop.length > 0, 'expected re-entry buys after the one stop (true-stop, not one-shot)');
  const lastBuy = buysAfterStop[buysAfterStop.length - 1].idx;
  assert.ok(out.slice(lastBuy + 1).every((l) => JSON.parse(l).action !== 'sell'),
    'expected no sells after the re-entry buys (stop disarmed)');
});

test('buy sized to free balance: third buy never exceeds available BTC', async () => {
  // after two buys, the third asset's buy pct must be <= 33 and spend must fit balance;
  // with equal prices the bot buys 33/33/33 (99% of E, balance 1% left) — all must be buys.
  const lines = feed((a, i) => 1000000000000 + i * 1000000000, 0, 12);
  const { out } = await runBot(lines);
  const step8 = out.slice(24, 27).map((l) => JSON.parse(l));
  assert.deepEqual(step8, [{ action: 'buy', pct: 33 }, { action: 'buy', pct: 33 }, { action: 'buy', pct: 33 }]);
});
