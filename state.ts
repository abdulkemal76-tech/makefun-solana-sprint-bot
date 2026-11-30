// Per-coin tape and position bookkeeping for the scalper bot.
//
// The bot only ever learns about a coin from the replayed batch stream it is
// handed, one batch at a time. A Tape is the coin's whole memory: when it was
// created, what its bonding curve looked like at birth, and the trades the
// harness has shown us since, in the order they arrived. Everything the
// strategy decides is a pure function of these tapes plus the account the
// harness reports, so two runs over the same replay decide the same orders.

export type Pubkey = string;

export interface TapeTrade {
  /** Slot the trade landed on. */
  slot: number;
  /** True when the trade bought tokens with SOL. */
  buy: boolean;
  /** SOL size of the trade. */
  sol: number;
  /** Wallet that made the trade. */
  user: string;
}

/** Everything remembered about one bonding curve. */
export interface Tape {
  /** Slot of its CreateEvent, or null when first seen through a trade. */
  created: number | null;
  /** Price (lamports of quote per token) at creation. */
  birthPrice: number;
  /** Latest known price, updated from every trade and mark. */
  price: number;
  /** Latest known real SOL reserves, in SOL. */
  realSol: number;
  /** Highest real SOL reserves seen since the bot started watching. */
  peakRealSol: number;
  /** Trades seen on this curve, oldest first. */
  trades: TapeTrade[];
  /** True once a CompleteEvent for this mint arrived. */
  complete: boolean;
}

export function newTape(created: number | null, birthPrice: number): Tape {
  return {
    created,
    birthPrice,
    price: birthPrice,
    realSol: 0,
    peakRealSol: 0,
    trades: [],
    complete: false,
  };
}

/** A position the bot opened, with the facts its exits need. */
export interface HeldPosition {
  mint: Pubkey;
  /** Slot the first buy of this position filled. */
  opened: number;
  /** Decision-time price of the first buy (lamports per token). */
  entryPrice: number;
  /** Real SOL reserves when the position opened. */
  entryRealSol: number;
  /** Highest real SOL reserves seen while holding. */
  peakRealSol: number;
  /** True once the take-profit has sold part of this position. */
  tookProfit: boolean;
  /** True once the rug exit has fired (prevents re-arming). */
  rugExited: boolean;
}

export function newHeld(mint: Pubkey, opened: number, entryPrice: number, entryRealSol: number): HeldPosition {
  return {
    mint,
    opened,
    entryPrice,
    entryRealSol,
    peakRealSol: entryRealSol,
    tookProfit: false,
    rugExited: false,
  };
}
