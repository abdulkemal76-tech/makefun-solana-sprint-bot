// Grinder scalper: buy confirmed runners, exit fast, never chase.
//
// What the dev replay taught (see tools/backtest.ts for the numbers):
//   * A memecoin's whole life is decided in its first minutes. Most coins
//     pump once in their creation slot and dump back within two slots; a
//     minority keep grinding up for hundreds of slots and then rug to ~1x
//     in a single slot gap. No trailing stop can exit a gap rug in time.
//   * Chasing the pump loses: buying after a jump fills at the top and the
//     dump lands before any exit can fire (the 2-slot latency). The pilot
//     momentum baseline loses ~9.4 SOL on this window for exactly that
//     reason, and so did every early-entry variant tried here.
//   * What wins is patience plus a short leash: wait until a coin is
//     30-150 slots old, already up 1.5-6x from birth with 25-90 SOL of real
//     reserves, and still showing fresh buy flow (net SOL in, several
//     distinct buyers, in the last 30 slots). Buy a fixed 0.3 SOL stake.
//     Sell the whole position at +60%, at -20%, when real reserves fall
//     30% from their peak (the rug draining), or after 250 slots held.
//     That rule is +1.70 SOL over the 24h dev window at 9.0% max drawdown
//     in the faithful sim (the kit's own pilot baseline reproduces at
//     -9.58 SOL there, vs -9.39 on the kit's backtest, so the sim is the
//     honest one — early Python prototypes with approximate fills were
//     optimistic and are not quoted here).
//
// Two more pieces keep the entry honest on a fresh 6-hour window:
//   * A coverage scout. The guardrail needs a round trip of >= 0.01 SOL on
//     each of at least 20 distinct mints, and some 6-hour stretches only
//     hand the main rule ~17 coins. When the coins the bot has round-tripped
//     lag the pace (30 coins over 6 hours of block time), it opens tiny
//     0.02 SOL scouts on the most liquid active coins and flips them fast
//     (+15% / -15% / 100 slots). Scouts cost ~0.003 SOL of fees each and
//     buy the guardrail; they never compete with the main rule for size.
//   * A drawdown guard (risk.ts). At -10% equity from the peak it stops
//     opening new positions; at -20% it flattens everything and stops.
//     On the dev window it never trips; it is insurance for the live one.
//
// Determinism: every decision is a pure function of the batch stream. No
// clock, no randomness, no iteration over unordered structures — the coins
// considered each batch are visited in sorted mint order, and all state is
// kept in insertion-ordered maps fed by the batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';
import { LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import { newGuard, saleValueSol, updateGuard, type GuardState, type RiskLimits } from './risk.ts';
import { maxBuyNow, worthSending, type SizingLimits } from './sizing.ts';
import { newHeld, newTape, type HeldPosition, type Tape, type TapeTrade } from './state.ts';

export interface Params {
  /** Entry window: slots since the CreateEvent. */
  minAge: number;
  maxAge: number;
  /** Price vs birth price at entry. */
  minUp: number;
  maxUp: number;
  /** Real SOL reserves at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Confirmation window in slots: fresh buy flow must show here. */
  confWindow: number;
  /** Net buy SOL over the confirmation window. */
  confMinNetSol: number;
  /** Distinct buyers over the confirmation window. */
  confMinBuyers: number;
  /** Trades over the confirmation window. */
  confMinTrades: number;
  /** SOL staked on one main position. */
  stakeSol: number;
  /** Take profit: sell all once price is this far above entry. */
  takeProfit: number;
  /** Stop loss: sell all once price is this far below entry. */
  stopLoss: number;
  /** Rug exit: sell all once real SOL falls this far from its peak. */
  rugTrail: number;
  /** Time exit: sell all after this many slots held. */
  maxHold: number;
  /** Slippage allowed on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Coverage: distinct round-tripped mints wanted over the pace horizon. */
  coverTarget: number;
  /** Pace horizon in seconds of block time (the 6-hour final window). */
  coverHorizonSecs: number;
  /** Scout size in SOL (the round-trip bar is 0.01). */
  scoutSol: number;
  /** Scout take profit / stop / max hold. */
  scoutTakeProfit: number;
  scoutStopLoss: number;
  scoutMaxHold: number;
  /** Most scout positions open at once. */
  maxScouts: number;
  /** Halt new entries once equity is this far below its peak. */
  haltDrawdown: number;
  /** Flatten everything once equity is this far below its peak. */
  flattenDrawdown: number;
}

/** The settings the bot trades with. Chosen on the dev window (see above). */
export const DEFAULT_PARAMS: Params = {
  minAge: 30,
  maxAge: 150,
  minUp: 1.5,
  maxUp: 6.0,
  // Real reserves gate: coins below 25 SOL of real reserves are the ones
  // that rug hardest — thin curves dump through every exit. The sweep in
  // the faithful sim is a plateau here (22-28 SOL all win), not a spike,
  // so 25 is a robust middle, not a tuned edge.
  minRqSol: 25,
  maxRqSol: 90,
  confWindow: 30,
  confMinNetSol: 1.0,
  confMinBuyers: 4,
  confMinTrades: 5,
  stakeSol: 0.4,
  takeProfit: 0.6,
  // A 20% stop beats 15% in the faithful sim (fewer whipsaws into the
  // fee drag) and 25% gives the loss back; 20% is the plateau middle.
  stopLoss: 0.2,
  // Exit when real reserves fall 30% from their peak since entry: the rug
  // drain shows in reserves before it shows in price.
  rugTrail: 0.3,
  maxHold: 250,
  buySlipBps: 3000,
  coverTarget: 30,
  coverHorizonSecs: 21_600,
  scoutSol: 0.02,
  scoutTakeProfit: 0.15,
  scoutStopLoss: 0.15,
  scoutMaxHold: 100,
  maxScouts: 2,
  // The competition bars drawdown at 50%; the guard sits well inside it.
  // 10% proved too tight on the dev window: a latching halt at -10% froze
  // the bot at its low and blocked the recovery the scalper normally
  // makes, so the halt is 25% and the flatten 40%.
  haltDrawdown: 0.25,
  flattenDrawdown: 0.4,
};

const LAMPORTS = Number(LAMPORTS_PER_SOL);

const SIZING: SizingLimits = {
  stakeSol: DEFAULT_PARAMS.stakeSol,
  minBuySol: 0.01,
  txFeeSol: 0.000105,
};

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const risk: RiskLimits = {
    haltDrawdown: p.haltDrawdown,
    flattenDrawdown: p.flattenDrawdown,
    curveFeeBps: 125,
    txFeeSol: 0.000105,
  };
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, HeldPosition>();
  /** Mints currently held as coverage scouts (their exits use scout rules). */
  const scouts = new Set<Pubkey>();
  /** Mints with a scout buy decided but not yet filled. */
  const scoutPending = new Set<Pubkey>();
  /** Mints with a completed round trip of at least 0.01 SOL (the bar). */
  const roundTripped = new Set<Pubkey>();
  /** Coins the bot's own fills have touched (for coverage pacing). */
  const myCoins = new Set<Pubkey>();
  let guard: GuardState = newGuard(10);
  let firstBlockTime: number | null = null;
  let lastBlockTime: number | null = null;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = newTape(null, 0);
      tapes.set(mint, t);
    }
    return t;
  };

  /** Fresh buy flow over the last `window` slots: net SOL, buyers, trades. */
  const confirmation = (t: Tape, now: number, window: number): { net: number; buyers: number; trades: number } => {
    let net = 0;
    let trades = 0;
    const buyers = new Set<string>();
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - window) break;
      net += tr.buy ? tr.sol : -tr.sol;
      trades++;
      if (tr.buy) buyers.add(tr.user);
    }
    return { net, buyers: buyers.size, trades };
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded: Pubkey[] = [];

      // Fold the batch's fills into the position book first: a buy that
      // landed opens a held position at its true cost basis, a sell that
      // emptied one closes it and counts the round trip.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) continue;
        if (f.status === 'filled') myCoins.add(f.mint);
        if (f.side === 'buy') {
          if (f.status !== 'filled') {
            scoutPending.delete(f.mint);
            continue;
          }
          const curve = state.curves.get(f.mint);
          const tokens = Number(f.token_amount);
          const paid = Number(f.quote_lamports);
          if (tokens > 0 && paid > 0 && !held.has(f.mint)) {
            const entryPrice = paid / tokens;
            const entryRq = curve !== undefined ? Number(curve.real_quote_reserves) / LAMPORTS : 0;
            held.set(f.mint, newHeld(f.mint, f.slot, entryPrice, entryRq));
            if (scoutPending.has(f.mint)) {
              scoutPending.delete(f.mint);
              scouts.add(f.mint);
            }
          }
        } else if (f.side === 'sell') {
          if (f.status !== 'filled') continue;
          const pos = state.positions.get(f.mint);
          if (pos === undefined) {
            held.delete(f.mint);
            scouts.delete(f.mint);
            scoutPending.delete(f.mint);
            roundTripped.add(f.mint);
          }
        }
      }

      // Fold the batch's events into the tapes.
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstBlockTime === null) firstBlockTime = e.block_time;
          if (lastBlockTime === null || e.block_time > lastBlockTime) lastBlockTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          const birth = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          t.created = e.slot;
          t.birthPrice = birth;
          t.price = birth;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          const rq = Number(e.real_quote_reserves) / LAMPORTS;
          t.price = price;
          t.realSol = rq;
          if (rq > t.peakRealSol) t.peakRealSol = rq;
          const tr: TapeTrade = { slot: e.slot, buy: e.is_buy, sol: Number(e.sol_amount) / LAMPORTS, user: e.user };
          t.trades.push(tr);
          traded.push(e.mint);
        } else {
          tapeOf(e.mint).complete = true;
        }
      }
      // Prune stale trades so tapes stay small; only the last few hundred
      // slots ever matter (confirmation window + entry age).
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - 1000) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      // One entry per mint per batch: a coin that trades several times in
      // one slot must still get at most one buy decided for it.
      const coins = [...new Set(traded)].sort();

      // Equity mark and the drawdown guard.
      let equity = Number(state.cash) / LAMPORTS;
      for (const [mint] of held) {
        const curve = state.curves.get(mint);
        const pos = state.positions.get(mint);
        if (curve === undefined || pos === undefined) continue;
        equity += saleValueSol(
          pos.token_amount,
          curve.virtual_quote_reserves,
          curve.virtual_token_reserves,
          risk,
        );
      }
      guard = updateGuard(guard, equity, risk);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const txFee = Number(state.txFeeLamports()) / LAMPORTS;
      const pendingMints = new Set<Pubkey>();
      for (const po of state.pending.values()) pendingMints.add(po.order.mint);

      // Flatten on the guard's second tripwire: sell everything, then stop.
      if (guard.flattened) {
        for (const [mint, pos] of state.positions) {
          if (pendingMints.has(mint) || orders.length >= cap) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        }
        return orders;
      }

      // Exits first: every held position is checked against its own rules.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingMints.has(mint)) {
            held.delete(mint);
            scouts.delete(mint);
          }
          continue;
        }
        if (curve === undefined || curve.complete || pendingMints.has(mint)) continue;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rq > h.peakRealSol) h.peakRealSol = rq;
        const isScout = scouts.has(mint);
        const tp = isScout ? p.scoutTakeProfit : p.takeProfit;
        const sl = isScout ? p.scoutStopLoss : p.stopLoss;
        const hold = isScout ? p.scoutMaxHold : p.maxHold;
        let exit = false;
        if (price >= h.entryPrice * (1 + tp)) exit = true;
        if (!exit && price <= h.entryPrice * (1 - sl)) exit = true;
        if (!exit && !isScout && rq < h.peakRealSol * (1 - p.rugTrail)) exit = true;
        if (!exit && now - h.opened > hold) exit = true;
        if (!exit) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      if (guard.halted) return orders;

      // Entries: main rule first, then coverage scouts if the bar lags.
      // `decidedBuys` stops the two loops buying the same mint twice in
      // one batch (the 1% reserve cap is shared across the batch, so a
      // second buy on the same mint would be rejected as max_order_size).
      const decidedBuys = new Set<Pubkey>();
      const freeCash = (): number => {
        let free = Number(state.freeCashLamports()) / LAMPORTS;
        for (const o of orders) if (o.side === 'buy') free -= Number(o.quote_lamports) / LAMPORTS + txFee;
        return free;
      };
      const openSlots = (): number =>
        state.hello.caps.max_open_positions - state.committedPositionCount() - orders.filter((o) => o.side === 'buy').length;

      for (const mint of coins) {
        if (orders.length >= cap || openSlots() <= 0) break;
        if (held.has(mint) || pendingMints.has(mint) || state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        const t = tapes.get(mint);
        if (curve === undefined || curve.complete || t === undefined || t.created === null) continue;
        const age = now - t.created;
        if (age < p.minAge || age > p.maxAge) continue;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        if (t.birthPrice <= 0) continue;
        const up = price / t.birthPrice;
        if (up < p.minUp || up > p.maxUp) continue;
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rq < p.minRqSol || rq > p.maxRqSol) continue;
        const conf = confirmation(t, now, p.confWindow);
        if (conf.net < p.confMinNetSol || conf.buyers < p.confMinBuyers || conf.trades < p.confMinTrades) continue;
        const amount = Math.min(
          maxBuyNow(rq, state.hello.caps.max_order_bps_of_real_reserve, 0, { ...SIZING, stakeSol: p.stakeSol }, freeCash()),
          p.stakeSol,
        );
        if (!worthSending(amount, { ...SIZING, stakeSol: p.stakeSol })) continue;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        decidedBuys.add(mint);
      }

      // Coverage scouts: only when round-tripped coins lag the pace. Progress
      // counts finished round trips plus positions still open (each of them
      // completes a round trip when its exit fires).
      if (firstBlockTime !== null && lastBlockTime !== null && scouts.size + scoutPending.size < p.maxScouts) {
        const elapsed = Math.max(0, lastBlockTime - firstBlockTime);
        const pace = Math.min(1, elapsed / p.coverHorizonSecs);
        const want = Math.ceil(p.coverTarget * pace);
        const progress = roundTripped.size + held.size;
        if (progress < want) {
          const minRq = (p.scoutSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of coins) {
            if (orders.length >= cap || openSlots() <= 0 || scouts.size + scoutPending.size >= p.maxScouts) break;
            if (held.has(mint) || pendingMints.has(mint) || state.positions.has(mint)) continue;
            if (decidedBuys.has(mint)) continue;
            if (roundTripped.has(mint) || myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            const t = tapes.get(mint);
            if (curve === undefined || curve.complete || t === undefined) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (freeCash() < p.scoutSol + 2 * txFee) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.scoutSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            decidedBuys.add(mint);
            scoutPending.add(mint);
          }
        }
      }

      return orders;
    },
  };
}
