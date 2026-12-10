/* Tests for the BTC Ledger bot, version 7 (main.ts).
 *
 * The harness spawns `node main.ts` in this directory and feeds it one
 * line per asset per step in ETH, SOL, RAY order, lockstep: the next
 * line is written only after the bot's answer to the previous one is
 * read. T0 = 1796084100000, STEP = 900000.
 *
 * Every asserted step number below is computed from the price path and
 * the version 7 rules, not copied from an earlier version:
 * - test 2: a +0.1%/candle rise gives ret8 = +0.80% and ret6 = +0.60%
 *   at step 8, so the first buys land at step 8.
 * - test 3: rise to step 19, then -2%/candle. The peak is about
 *   1.008 BTC (holdings gain through the rise), so the 5% level is
 *   about 0.958 BTC. The stop is staggered, not same-step: at ETH's
 *   line of step 22 RAY's position is still marked at close_21, so E
 *   is just above the level; at RAY's line the full drop is visible
 *   and it fires. ETH fires later at step 31 as a fresh trigger at
 *   the 7% level (after the peak re-arms at step 23). So 2 sells in
 *   total (RAY step 22, ETH step 31), no re-entry.
 * - test 9: grind -0.5%/candle from step 10. The peak is the initial
 *   1 BTC (holdings never exceed it before the grind — the fills cost
 *   fees), so the 5% level is 0.95 BTC. RAY's line at step 19 is the
 *   first where E falls below it; ETH's line at step 19 is just above
 *   it (RAY's position still marked at close_18), so only RAY stops,
 *   at step 19. ETH never sells: after RAY's sell the peak re-arms
 *   and ETH's holdings (BTC from RAY's proceeds plus its own
 *   position) bottom at E/peak about 0.931, just above the 7% level.
 *   Recovery +0.6%/candle from step 50: ret24 first exceeds +0.2% at
 *   step 61 but the close is still below its 48-candle average there;
 *   both conditions first hold at step 62, so RAY (the only asset not
 *   held) buys back at step 62. ETH stays held throughout.
 * - test 10: fall -0.5%/candle to step 19, then +0.5%/candle. ret8 is
 *   -0.01% at step 23 and +0.99% at step 24, and the breadth gate
 *   agrees (ret6 +1.00% at step 24), so the first buys land at step 24.
 * - test 11: plunge -10%/candle x6 from step 10. E drops to 0.90 of
 *   peak on the first plunge candle, below the 5% level, so stop 1
 *   fires at step 10 for both assets. Cooldown 24, re-entry needs 49
 *   closes, so the first re-entry buys land at step 48 (ret24 +43%,
 *   above SMA48). Stop 2 is staggered, not same-step: total holdings
 *   are valued per line at each asset's latest close, so at ETH's line
 *   of the second plunge (step 56) RAY's position is still marked at
 *   the previous close and E has only fallen by about half the drop —
 *   ETH does not fire, but RAY does once the full drop is visible.
 *   The peak then re-arms, so ETH's stop becomes a fresh trigger at
 *   step 59 once the plunge has deepened, and that increments nStops
 *   to 3, which blocks all further re-entry. So: 4 sells in total
 *   (step 10 x2, step 56 RAY, step 59 ETH), 4 buys in total (steps 8
 *   and 48), no re-entry after, no sells after step 59. SOL never
 *   buys, so each stop sells at most the 2 held positions.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ENTRY_DIR = dirname(fileURLToPath(import.meta.url));
const MAIN_TS = join(ENTRY_DIR, "main.ts");
const T0 = 1796084100000;
const STEP = 900000;
const P0 = 30000000000n; // starting price, pBTC per whole unit
const ASSETS = ["ETH", "SOL", "RAY"];

function mkLine(asset, step, open, close) {
  const hi = open > close ? open : close;
  const lo = open < close ? open : close;
  return JSON.stringify({
    asset,
    t: T0 + step * STEP,
    open: open.toString(),
    high: hi.toString(),
    low: lo.toString(),
    close: close.toString(),
    volume: "0",
  });
}

// Build a closes array (BigInt, indexed by step) from a per-step rule.
// fn(step, prevClose) returns the close for that step.
function buildCloses(steps, fn) {
  const closes = [];
  let prev = P0;
  for (let s = 0; s < steps; s++) {
    const c = s === 0 ? prev : fn(s, prev);
    closes.push(c);
    prev = c;
  }
  return closes;
}

// Price moves, each an exact integer step.
const flat = (s, p) => p;
const rise01 = (s, p) => (p * 1001n) / 1000n; // +0.1% per candle
const fall05 = (s, p) => (p * 995n) / 1000n; // -0.5% per candle
const rise05 = (s, p) => (p * 1005n) / 1000n; // +0.5% per candle
const fall2 = (s, p) => (p * 98n) / 100n; // -2% per candle
const rise06 = (s, p) => (p * 1006n) / 1000n; // +0.6% per candle
const fall10 = (s, p) => (p * 90n) / 100n; // -10% per candle
const rise15 = (s, p) => (p * 1015n) / 1000n; // +1.5% per candle

// Feed one line per asset per step, in ETH, SOL, RAY order.
// paths: {ETH, SOL, RAY} closes arrays indexed by step number.
// stepList: the step indices to feed (a missing step is a gap).
// Returns { lines, at } where at(step, asset) is the decision index.
function feed(paths, stepList) {
  const lines = [];
  const at = new Map();
  for (const s of stepList) {
    for (let ai = 0; ai < ASSETS.length; ai++) {
      const a = ASSETS[ai];
      const close = paths[a][s];
      const open = s === 0 ? paths[a][0] : paths[a][s - 1];
      at.set(`${s}:${a}`, lines.length);
      lines.push(mkLine(a, s, open, close));
    }
  }
  return { lines, at };
}

function sharedFeed(steps, fn, stepList) {
  const closes = buildCloses(steps, fn);
  const paths = { ETH: closes, SOL: closes, RAY: closes };
  const list = stepList || Array.from({ length: steps }, (_, i) => i);
  return feed(paths, list);
}

// Spawn the bot, feed lines lockstep, collect parsed decisions.
function runBot(lines, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const child = spawn("node", [MAIN_TS], { cwd: ENTRY_DIR });
    const answers = [];
    let buf = "";
    let next = 0;
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error(`bot timed out after ${answers.length}/${lines.length} answers`));
      }
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        answers.push(line);
        next++;
        if (next < lines.length) {
          child.stdin.write(lines[next] + "\n");
        } else {
          child.stdin.end();
        }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (answers.length !== lines.length) {
        reject(
          new Error(
            `only ${answers.length}/${lines.length} answers, exit ${code}, stderr: ${stderr.slice(0, 500)}`,
          ),
        );
        return;
      }
      try {
        resolve(answers.map((a) => JSON.parse(a)));
      } catch (err) {
        reject(new Error(`unparsable answer: ${err.message}; stderr: ${stderr.slice(0, 500)}`));
      }
    });
    if (lines.length > 0) {
      child.stdin.write(lines[0] + "\n");
    } else {
      child.stdin.end();
    }
  });
}

const HOLD = { action: "hold" };

function decisionsAt(decisions, at, step, asset) {
  return decisions[at.get(`${step}:${asset}`)];
}

function nonHold(decisions) {
  return decisions
    .map((d, i) => ({ d, i }))
    .filter(({ d }) => d.action !== "hold");
}

test("1. flat market: never buys", async () => {
  const { lines } = sharedFeed(40, flat);
  const decisions = await runBot(lines);
  assert.equal(decisions.length, lines.length);
  assert.deepEqual(nonHold(decisions), []);
});

test("2. rising market after warmup: first buys at step 8", async () => {
  const { lines, at } = sharedFeed(40, rise01);
  const decisions = await runBot(lines);
  assert.deepEqual(decisionsAt(decisions, at, 8, "ETH"), { action: "buy", pct: 50 });
  assert.deepEqual(decisionsAt(decisions, at, 8, "SOL"), HOLD);
  assert.deepEqual(decisionsAt(decisions, at, 8, "RAY"), { action: "buy", pct: 50 });
  // Exactly two buys in the whole feed; after they fill the BTC balance
  // is spent and the trend never draws down, so nothing else happens.
  const buys = nonHold(decisions).filter(({ d }) => d.action === "buy");
  assert.equal(buys.length, 2);
  assert.deepEqual(nonHold(decisions).filter(({ d }) => d.action === "sell"), []);
});

test("3. sharp drop after entry: staggered stops at steps 22 and 31", async () => {
  const fn = (s, p) => (s <= 19 ? rise01(s, p) : fall2(s, p));
  const { lines, at } = sharedFeed(60, fn);
  const decisions = await runBot(lines);
  assert.deepEqual(decisionsAt(decisions, at, 8, "ETH"), { action: "buy", pct: 50 });
  assert.deepEqual(decisionsAt(decisions, at, 8, "RAY"), { action: "buy", pct: 50 });
  const sells = nonHold(decisions).filter(({ d }) => d.action === "sell");
  assert.equal(sells.length, 2);
  for (const { d } of sells) assert.equal(d.pct, 100);
  // Staggered by the per-line marking: RAY fires at step 22, ETH at
  // step 31 as a fresh trigger at the 7% level. Not one stop event.
  assert.deepEqual(decisionsAt(decisions, at, 22, "RAY"), { action: "sell", pct: 100 });
  assert.deepEqual(decisionsAt(decisions, at, 31, "ETH"), { action: "sell", pct: 100 });
  // No re-entry: the plunge never recovers in this feed.
  assert.equal(nonHold(decisions).filter(({ d }) => d.action === "buy").length, 2);
});

test("4. no new entries in the final steps", async () => {
  const fn = (s, p) => (s <= 281 ? fall05(s, p) : rise05(s, p));
  const { lines } = sharedFeed(290, fn);
  const decisions = await runBot(lines);
  // Falling until step 282, then rising only at the very end. The rise
  // would pass ret8 and the breadth gate by step 287, but the cutoff at
  // step 282 blocks every entry, so no orders at all.
  assert.deepEqual(nonHold(decisions), []);
});

test("5. malformed lines answered with hold, lockstep kept", async () => {
  const { lines } = sharedFeed(10, flat);
  const bad = [
    "",
    "not json",
    '{"asset":123}',
    '{"asset":"ETH"}',
    '{"asset":"ETH","t":"x","open":"1","close":"1"}',
    '{"asset":"ETH","t":1796084100000,"open":"-1","close":"1"}',
    '{"asset":"ETH","t":1796084100000,"open":"1","close":"1.5"}',
  ];
  const mixed = [...lines.slice(0, 6), ...bad, ...lines.slice(6)];
  const decisions = await runBot(mixed);
  assert.equal(decisions.length, mixed.length);
  assert.deepEqual(nonHold(decisions), []);
});

test("6. deterministic: same input twice gives identical output", async () => {
  const { lines } = sharedFeed(40, rise01);
  const a = await runBot(lines);
  const b = await runBot(lines);
  assert.deepEqual(a, b);
});

test("7. zero prices never crash", async () => {
  const closes = buildCloses(30, rise01);
  // Zero closes at steps 8, 9, 10 for every asset.
  for (const s of [8, 9, 10]) closes[s] = 0n;
  const paths = { ETH: closes, SOL: closes, RAY: closes };
  const { lines, at } = feed(paths, Array.from({ length: 30 }, (_, i) => i));
  // One line with a zero open (ETH, step 12): the fill math must not
  // divide by zero if an order were pending.
  const eth12 = JSON.parse(lines[at.get("12:ETH")]);
  eth12.open = "0";
  lines[at.get("12:ETH")] = JSON.stringify(eth12);
  const decisions = await runBot(lines);
  assert.equal(decisions.length, lines.length);
  for (const s of [8, 9, 10]) {
    for (const a of ASSETS) {
      assert.deepEqual(decisionsAt(decisions, at, s, a), HOLD, `step ${s} ${a}`);
    }
  }
  // No spurious stop fires afterwards: no sells at all in this feed.
  assert.deepEqual(
    nonHold(decisions).filter(({ d }) => d.action === "sell"),
    [],
  );
});

test("8. gap: order decided before a missing candle is not filled", async () => {
  const steps = [...Array.from({ length: 9 }, (_, i) => i), ...Array.from({ length: 20 }, (_, i) => i + 10)];
  const { lines, at } = sharedFeed(30, rise01, steps);
  const decisions = await runBot(lines);
  assert.equal(decisions.length, lines.length);
  // Buys at step 8, as usual.
  assert.deepEqual(decisionsAt(decisions, at, 8, "ETH"), { action: "buy", pct: 50 });
  assert.deepEqual(decisionsAt(decisions, at, 8, "RAY"), { action: "buy", pct: 50 });
  // The step-9 fill line is skipped, so the step-8 buys never fill and
  // the bot buys again at step 10 on the freed balance.
  assert.deepEqual(decisionsAt(decisions, at, 10, "ETH"), { action: "buy", pct: 50 });
  assert.deepEqual(decisionsAt(decisions, at, 10, "RAY"), { action: "buy", pct: 50 });
  const buys = nonHold(decisions).filter(({ d }) => d.action === "buy");
  assert.equal(buys.length, 4);
});

test("9. re-entry: RAY stops at step 19, buys back at step 62", async () => {
  const fn = (s, p) => {
    if (s <= 9) return rise01(s, p);
    if (s <= 49) return fall05(s, p);
    return rise06(s, p);
  };
  const { lines, at } = sharedFeed(90, fn);
  const decisions = await runBot(lines);
  assert.deepEqual(decisionsAt(decisions, at, 8, "ETH"), { action: "buy", pct: 50 });
  assert.deepEqual(decisionsAt(decisions, at, 8, "RAY"), { action: "buy", pct: 50 });
  // Only RAY stops (step 19); ETH never reaches the 7% level and stays
  // held through the whole feed, so it never re-enters either.
  const sells = nonHold(decisions).filter(({ d }) => d.action === "sell");
  assert.equal(sells.length, 1);
  assert.deepEqual(decisionsAt(decisions, at, 19, "RAY"), { action: "sell", pct: 100 });
  // ETH never sells: no sell decision for ETH anywhere in the feed.
  assert.equal(
    sells.filter(({ i }) => ASSETS[i % 3] === "ETH").length,
    0,
  );
  // RAY buys back at step 62: the first step where ret24 exceeds +0.2%
  // AND the close is above its 48-candle average (step 61 passes ret24
  // but not the average). The breadth gate does not apply to re-entry.
  assert.deepEqual(decisionsAt(decisions, at, 62, "RAY"), { action: "buy", pct: 50 });
  const buys = nonHold(decisions).filter(({ d }) => d.action === "buy");
  assert.equal(buys.length, 3);
  assert.deepEqual(
    new Set(buys.map(({ i }) => Math.floor(i / 3))),
    new Set([8, 62]),
  );
});

test("10. first entry waits for ret8 above +0.2%: buys at step 24", async () => {
  const fn = (s, p) => (s <= 19 ? fall05(s, p) : rise05(s, p));
  const { lines, at } = sharedFeed(40, fn);
  const decisions = await runBot(lines);
  const buys = nonHold(decisions).filter(({ d }) => d.action === "buy");
  assert.equal(buys.length, 2);
  assert.deepEqual(new Set(buys.map(({ i }) => Math.floor(i / 3))), new Set([24]));
  assert.deepEqual(decisionsAt(decisions, at, 24, "ETH"), { action: "buy", pct: 50 });
  assert.deepEqual(decisionsAt(decisions, at, 24, "SOL"), HOLD);
  assert.deepEqual(decisionsAt(decisions, at, 24, "RAY"), { action: "buy", pct: 50 });
});

test("11. three stops, escalating: staggered sells, no re-entry after the third", async () => {
  const fn = (s, p) => {
    if (s <= 9) return rise01(s, p);
    const m = (s - 10) % 46;
    return m < 6 ? fall10(s, p) : rise15(s, p);
  };
  const { lines, at } = sharedFeed(200, fn);
  const decisions = await runBot(lines);
  const sells = nonHold(decisions).filter(({ d }) => d.action === "sell");
  // Stop 1 fires for both assets at step 10. Stop 2 is staggered by
  // the per-line marking (see the header note): RAY sells at step 56,
  // ETH at step 59, and that second fresh trigger is the third stop,
  // so nStops = 3 blocks all further re-entry. 4 sells in total.
  assert.equal(sells.length, 4);
  for (const { d } of sells) assert.equal(d.pct, 100);
  assert.deepEqual(decisionsAt(decisions, at, 10, "ETH"), { action: "sell", pct: 100 });
  assert.deepEqual(decisionsAt(decisions, at, 10, "RAY"), { action: "sell", pct: 100 });
  assert.deepEqual(decisionsAt(decisions, at, 56, "RAY"), { action: "sell", pct: 100 });
  assert.deepEqual(decisionsAt(decisions, at, 59, "ETH"), { action: "sell", pct: 100 });
  const buys = nonHold(decisions).filter(({ d }) => d.action === "buy");
  // First entry at step 8, one re-entry at step 48; nothing after the
  // third stop.
  assert.deepEqual(
    [...new Set(buys.map(({ i }) => Math.floor(i / 3)))].sort((x, y) => x - y),
    [8, 48],
  );
  assert.equal(buys.length, 4);
  for (const { d } of buys) assert.equal(d.pct, 50);
  // No sells after the last one (step 59): the fourth plunge finds
  // nothing held.
  assert.equal(Math.max(...sells.map(({ i }) => Math.floor(i / 3))), 59);
});

test("12. buy sized to free balance", async () => {
  const { lines, at } = sharedFeed(40, rise01);
  const decisions = await runBot(lines);
  // After ETH's step-8 buy reserves half the holdings, only half is
  // free, so RAY's buy is 50, not more; no buy anywhere exceeds 50.
  assert.deepEqual(decisionsAt(decisions, at, 8, "ETH"), { action: "buy", pct: 50 });
  assert.deepEqual(decisionsAt(decisions, at, 8, "SOL"), HOLD);
  assert.deepEqual(decisionsAt(decisions, at, 8, "RAY"), { action: "buy", pct: 50 });
  for (const { d } of nonHold(decisions)) {
    assert.ok(d.pct >= 20 && d.pct <= 50, `pct out of range: ${JSON.stringify(d)}`);
  }
});
