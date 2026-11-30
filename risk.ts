// Risk control: the drawdown guard and the equity mark.
//
// The guard watches the bot's own equity — cash plus what every open
// position would fetch if sold into its curve right now, net of curve and
// transaction fees — and compares it with the best equity the run has seen.
// Two tripwires, both deterministic functions of the replayed state:
//   * halt: equity down haltDrawdown from its peak — stop opening new
//     positions (existing ones are still managed to their exits);
//   * flatten: equity down flattenDrawdown — sell everything still held
//     and stop trading for the rest of the run.
// Neither tripwire ever re-arms within a run: once tripped, halted stays
// halted and flattened stays flattened, so the guard cannot flicker.
//
// The equity mark reuses the same constant-product quote the market uses:
// selling t tokens out of a curve with virtual reserves (vq, vt) returns
// t * vq / (vt + t) quote before the 95 + 30 bps curve fees and the flat
// transaction fee. A position whose sale would not even cover its
// transaction fee is marked at zero rather than negative.

export interface RiskLimits {
  /** Halt new entries once equity is this far below its peak (0.10 = 10%). */
  haltDrawdown: number;
  /** Flatten everything once equity is this far below its peak. */
  flattenDrawdown: number;
  /** Curve fee in bps: protocol 95 + creator 30 on this competition. */
  curveFeeBps: number;
  /** Flat transaction fee per order, in SOL. */
  txFeeSol: number;
}

/** Net SOL a sale of `tokens` would return from this curve, or 0.
 *  Reserves arrive in raw units (lamports for quote, token units for the
 *  token side); the result is SOL. The fee math is done in integers so a
 *  big position cannot lose precision to floating point. */
export function saleValueSol(
  tokens: bigint,
  virtualQuoteLamports: bigint,
  virtualTokens: bigint,
  limits: RiskLimits,
): number {
  if (tokens <= 0n || virtualTokens <= 0n) return 0;
  const quoteLamports = (tokens * virtualQuoteLamports) / (virtualTokens + tokens);
  const net = (Number(quoteLamports) / 1_000_000_000) * (1 - limits.curveFeeBps / 10_000) - limits.txFeeSol;
  return net > 0 ? net : 0;
}

export interface GuardState {
  peakEquitySol: number;
  halted: boolean;
  flattened: boolean;
}

/** Fresh guard, seeded at the starting capital. */
export function newGuard(capitalSol: number): GuardState {
  return { peakEquitySol: capitalSol, halted: false, flattened: false };
}

/**
 * Fold one equity reading in and return the guard state. Pure function of
 * the reading and the previous state.
 */
export function updateGuard(guard: GuardState, equitySol: number, limits: RiskLimits): GuardState {
  const peak = Math.max(guard.peakEquitySol, equitySol);
  const drawdown = peak > 0 ? (peak - equitySol) / peak : 0;
  return {
    peakEquitySol: peak,
    halted: guard.halted || drawdown >= limits.haltDrawdown,
    flattened: guard.flattened || drawdown >= limits.flattenDrawdown,
  };
}
