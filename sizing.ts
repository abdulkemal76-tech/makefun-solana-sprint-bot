// Position sizing: how much SOL one order may spend.
//
// Three hard limits bind every buy, and the smallest of them wins:
//   1. the protocol cap — one batch's buys on a mint may spend at most
//      max_order_bps_of_real_reserve of that mint's real SOL reserves;
//   2. the bot's own stake — one position never grows past stakeSol in
//      total, so a single rug cannot take more than a fixed slice of the
//      10 SOL capital;
//   3. free cash — what is left after the orders already in flight.
// A buy smaller than minBuySol is not worth its own transaction fee and is
// skipped, which also keeps the round-trip bar (0.01 SOL) honest: every
// buy the bot sends is at least that large.
//
// All amounts here are SOL as plain numbers; main.ts converts to lamports
// at the wire. Nothing here reads the clock or any randomness.

export interface SizingLimits {
  /** Most SOL one position may hold in total (the stake). */
  stakeSol: number;
  /** Smallest buy worth sending (also the round-trip bar). */
  minBuySol: number;
  /** Transaction fee per order, in SOL, for the cash check. */
  txFeeSol: number;
}

/** The most a single buy on this mint may spend right now. */
export function maxBuyNow(
  realSol: number,
  maxOrderBps: number,
  investedSol: number,
  limits: SizingLimits,
  freeCashSol: number,
): number {
  // The reserve cap is enforced on lamport integers by the harness while
  // this side works in SOL floats, so shave 0.1% off the cap: without it a
  // buy sized exactly at the cap can round one lamport over it and be
  // rejected as max_order_size.
  const byReserve = ((realSol * maxOrderBps) / 10_000) * 0.999;
  const byStake = limits.stakeSol - investedSol;
  const byCash = freeCashSol - limits.txFeeSol;
  return Math.min(byReserve, byStake, byCash);
}

/** True when a buy of this size is worth sending at all. */
export function worthSending(amountSol: number, limits: SizingLimits): boolean {
  return Number.isFinite(amountSol) && amountSol >= limits.minBuySol;
}
