// Backtest runner: the bot against the kit's dev window, slice by slice.
//
// Slices reported, each with net PnL (SOL), fills, distinct mints traded,
// round trips, and max drawdown:
//   * full — the whole 24h dev window
//   * 6h x4 — the window cut into four 6-hour quarters (the final replay is
//     one 6-hour window, so a quarter is the closest analogue)
//   * halves — first 12h / second 12h
//   * rolling — 6-hour windows starting every 2 hours
//   * stress — the worst-return quarter (sharp drop), the best-return
//     quarter (sharp rally), the lowest-volatility quarter (flat chop),
//     and an adverse-selection slice that only contains the coins that
//     ended the window worst (a rug-heavy universe)
//   * 2x-fee — the full window with every fee doubled, a sensitivity check
//     that the PnL is not a rounding error away from negative
//
// Usage: node tools/backtest.ts [kitDir] [--twice]
//   --twice  run the full window twice and compare the order logs byte for
//            byte (the determinism gate the grader applies).

import { createHash } from 'node:crypto';
import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';

const KIT = process.argv.slice(2).find((a) => !a.startsWith('-')) ?? '/home/hatch/workspace/makefun-solana-sprint/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7-kit';
const COMPETITION = 'u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7';
const TWICE = process.argv.includes('--twice');

const SOL = 1_000_000_000n;
const sol = (x: bigint): string => {
  const neg = x < 0n;
  const a = neg ? -x : x;
  return `${neg ? '-' : ''}${(a / SOL).toString()}.${(a % SOL).toString().padStart(9, '0').slice(0, 3)}`;
};

const slice = (ds: Dataset, fromSlot: number, toSlot: number, endSlot: number): Dataset => ({
  sha256: ds.sha256,
  endSlot,
  batches: ds.batches.filter((b) => b.slot >= fromSlot && b.slot <= toSlot),
});

const run = (label: string, ds: Dataset, seed: string, params: Params, extra: { feeMultiplier?: bigint } = {}) => {
  const r = simulate(ds, makeHello(seed), createStrategy(params), extra);
  const trips = r.trips.length;
  console.log(
    `${label.padEnd(28)} PnL ${sol(r.netPnl).padStart(9)} SOL  fills ${String(r.fills).padStart(4)}  mints ${String(r.mints).padStart(3)}  trips ${String(trips).padStart(3)}  maxDD ${(r.maxDrawdown * 100).toFixed(1)}%  rej ${r.rejected} fail ${r.failed}`,
  );
  return r;
};

const ds = loadDataset(KIT);
const first = ds.batches[0]!.slot;
const last = ds.batches[ds.batches.length - 1]!.slot;
const span = last - first;
const seed = phaseSeed(COMPETITION, 'dev', ds.sha256);
console.log(`dataset: ${ds.batches.length} slot-batches, slots ${first}..${last} (${(span / 5400).toFixed(1)}h), sha ${ds.sha256.slice(0, 12)}`);

// Per-quarter coin returns, for picking the stress slices.
const quarterLen = Math.floor(span / 4);
const returns: { q: number; med: number; sd: number }[] = [];
for (let q = 0; q < 4; q++) {
  const lo = first + q * quarterLen;
  const hi = q === 3 ? last : first + (q + 1) * quarterLen;
  const firstPrice = new Map<string, number>();
  const lastPrice = new Map<string, number>();
  for (const b of ds.batches) {
    if (b.slot < lo || b.slot > hi) continue;
    for (const e of b.events) {
      if (e.event !== 'TradeEvent') continue;
      const p = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
      if (!firstPrice.has(e.mint)) firstPrice.set(e.mint, p);
      lastPrice.set(e.mint, p);
    }
  }
  const rs: number[] = [];
  for (const [m, p0] of firstPrice) {
    const p1 = lastPrice.get(m);
    if (p1 !== undefined && p0 > 0) rs.push(Math.log(p1 / p0));
  }
  rs.sort((a, b) => a - b);
  const med = rs.length > 0 ? rs[Math.floor(rs.length / 2)]! : 0;
  const mean = rs.length > 0 ? rs.reduce((a, b) => a + b, 0) / rs.length : 0;
  const sd = Math.sqrt(rs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, rs.length));
  returns.push({ q, med, sd });
}
const dropQ = [...returns].sort((a, b) => a.med - b.med)[0]!;
const rallyQ = [...returns].sort((a, b) => b.med - a.med)[0]!;
const chopQ = [...returns].sort((a, b) => a.sd - b.sd)[0]!;
console.log(`stress picks: sharp drop Q${dropQ.q} (med log-ret ${dropQ.med.toFixed(3)}), sharp rally Q${rallyQ.q} (${rallyQ.med.toFixed(3)}), flat chop Q${chopQ.q} (sd ${chopQ.sd.toFixed(3)})`);

const full = run('full 24h', ds, seed, DEFAULT_PARAMS);
run('6h Q0', slice(ds, first, first + quarterLen, first + quarterLen), seed, DEFAULT_PARAMS);
run('6h Q1', slice(ds, first + quarterLen, first + 2 * quarterLen, first + 2 * quarterLen), seed, DEFAULT_PARAMS);
run('6h Q2', slice(ds, first + 2 * quarterLen, first + 3 * quarterLen, first + 3 * quarterLen), seed, DEFAULT_PARAMS);
run('6h Q3', slice(ds, first + 3 * quarterLen, last, last), seed, DEFAULT_PARAMS);
run('first half 12h', slice(ds, first, first + span / 2, first + span / 2), seed, DEFAULT_PARAMS);
run('second half 12h', slice(ds, first + span / 2, last, last), seed, DEFAULT_PARAMS);
for (let h = 0; h <= 18; h += 2) {
  const lo = first + (h / 24) * span;
  const hi = Math.min(last, lo + span / 4);
  run(`rolling 6h +${h}h`, slice(ds, lo, hi, hi), seed, DEFAULT_PARAMS);
}
run(`stress sharp-drop Q${dropQ.q}`, slice(ds, first + dropQ.q * quarterLen, dropQ.q === 3 ? last : first + (dropQ.q + 1) * quarterLen, dropQ.q === 3 ? last : first + (dropQ.q + 1) * quarterLen), seed, DEFAULT_PARAMS);
run(`stress sharp-rally Q${rallyQ.q}`, slice(ds, first + rallyQ.q * quarterLen, rallyQ.q === 3 ? last : first + (rallyQ.q + 1) * quarterLen, rallyQ.q === 3 ? last : first + (rallyQ.q + 1) * quarterLen), seed, DEFAULT_PARAMS);
run(`stress flat-chop Q${chopQ.q}`, slice(ds, first + chopQ.q * quarterLen, chopQ.q === 3 ? last : first + (chopQ.q + 1) * quarterLen, chopQ.q === 3 ? last : first + (chopQ.q + 1) * quarterLen), seed, DEFAULT_PARAMS);
// Adverse selection: only the worst quarter of coins by full-window return.
{
  const firstPrice = new Map<string, number>();
  const lastPrice = new Map<string, number>();
  for (const b of ds.batches) {
    for (const e of b.events) {
      if (e.event !== 'TradeEvent') continue;
      const p = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
      if (!firstPrice.has(e.mint)) firstPrice.set(e.mint, p);
      lastPrice.set(e.mint, p);
    }
  }
  const rets = [...firstPrice.entries()]
    .map(([m, p0]) => ({ m, r: (lastPrice.get(m) ?? p0) / p0 }))
    .sort((a, b) => a.r - b.r);
  const worst = new Set(rets.slice(0, Math.floor(rets.length / 4)).map((x) => x.m));
  const adv: Dataset = {
    sha256: ds.sha256,
    endSlot: last,
    batches: ds.batches.map((b) => ({ slot: b.slot, events: b.events.filter((e) => worst.has(e.mint)) })).filter((b) => b.events.length > 0),
  };
  run('stress adverse-selection', adv, seed, DEFAULT_PARAMS);
}
run('sensitivity 2x fees', ds, seed, DEFAULT_PARAMS, { feeMultiplier: 2n });

if (TWICE) {
  const a = simulate(ds, makeHello(seed), createStrategy(DEFAULT_PARAMS));
  const b = simulate(ds, makeHello(seed), createStrategy(DEFAULT_PARAMS));
  const ha = createHash('sha256').update(a.orderLog.join('\n')).digest('hex');
  const hb = createHash('sha256').update(b.orderLog.join('\n')).digest('hex');
  console.log(`determinism: run1 ${a.orderLog.length} orders, run2 ${b.orderLog.length} orders, sha ${ha.slice(0, 16)} vs ${hb.slice(0, 16)} => ${ha === hb ? 'IDENTICAL' : 'MISMATCH'}`);
}
console.log(`\nfull-window net PnL: ${sol(full.netPnl)} SOL, ${full.mints} distinct mints, ${full.trips.length} round trips, max drawdown ${(full.maxDrawdown * 100).toFixed(1)}%`);
console.log(`reject reasons: ${JSON.stringify(full.rejectReasons)}`);
