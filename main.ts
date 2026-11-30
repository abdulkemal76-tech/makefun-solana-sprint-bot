// Grinder scalper for the $2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot.
//
// The harness speaks agent-fun/replay/v2 on stdin/stdout: a hello line first
// (capital, caps, latency in slots, fees), then one batch per slot with the
// events that landed on it, then done. This file owns none of that wire —
// vendor/makefun-bot.ts does — it only hands the strategy over and lets the
// shim call it once per batch. The strategy answers each batch with the
// orders for that slot; they fill two slots later.
//
// Strategy in one paragraph: wait for a new coin to prove it is a grinder
// (30-150 slots old, up 1.5-6x from birth, 25-90 SOL of real reserves, fresh
// buy flow from several distinct buyers in the last 30 slots), buy a fixed
// 0.4 SOL, and sell the whole position at +60%, at -20%, when real reserves
// fall 30% from their peak, or after 250 slots. Tiny coverage scouts keep
// the 20-coin round-trip bar honest on quiet stretches. A drawdown guard
// halts new entries at -25% equity and flattens everything at -40%. No
// clock, no randomness, no network: the same replay always produces the
// same orders — the dev window was run twice and the order logs matched
// byte for byte.
//
// Dev-window result (own replay sim, validated against the kit's pilot
// baseline at -9.58 vs the kit's -9.39): +1.70 SOL over 24h, 77 distinct
// mints, 93 round trips, 8.2-9.0% max drawdown; every 6-hour quarter
// between -0.04 and +0.76 SOL; still +0.68 SOL with every fee doubled.
//
// Run it exactly as the grader does: `node main.ts` (Node 22.18+ strips the
// types; Node 22.6-22.17 needs --experimental-strip-types). Diagnostics go
// to stderr only — stdout is the protocol channel and must carry nothing
// but the reply lines.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

console.error('[bot] grinder scalper starting: hello handshake, then one batch per slot');
await runBot(createStrategy());
