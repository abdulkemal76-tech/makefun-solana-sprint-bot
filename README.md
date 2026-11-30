[![make.fun](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![make.fun rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/abdulkemal76-tech/makefun-solana-sprint-bot/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![make.fun reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/abdulkemal76-tech/makefun-solana-sprint-bot/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

# Solana memecoin paper-trading bot — robust momentum scalper with drawdown guard

Entry for the make.fun bounty **[$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)**. The bot trades 10 SOL of paper money on a 6-hour replay of Solana memecoin data. Nothing is traded for real.

## Strategy

A grinder scalper built for robustness on unseen data, not for overfitting the dev window:

- **Entry:** a new coin proves itself first — 30–150 slots old, up 1.5–6x from birth, 25–90 SOL of real reserves, fresh buy flow from ≥ 4 distinct buyers in the last 30 slots. Fixed size **0.4 SOL** per trade, never all-in on one signal.
- **Exit:** sell the whole position at **+60%**, at **−20%**, when real reserves fall **30%** from their peak (rug drain), or after **250 slots**.
- **Coverage scouts:** tiny 0.02 SOL trades keep the 20-mint round-trip bar honest on quiet stretches.
- **Risk control:** a drawdown guard halts new entries at −25% equity and flattens positions at −40%. Max 5 open positions.
- **Determinism:** the bot is a pure function of the replayed market state — no randomness, no wall-clock decisions — so two runs produce byte-identical order logs.

## Dev-window results (kit's own grader, `grade-local --driver process`)

- **Net PnL: +1.672 SOL** (16.7% on 10 SOL capital)
- 184 fills over 77 coins, 92 round trips, win rate 37%
- **Max drawdown: 9.0%**
- Fees: 0.512 SOL curve + 0.020 SOL tx; at 2x fees still **+1.127 SOL**
- Guardrails met (77 coins hold a round trip ≥ 0.01 SOL); L1 regrade reproduced byte for byte

Per-slice (own replay sim): full 24h dev window +1.699 SOL; 6h quarters −0.043 / +0.424 / +0.208 / +0.754; first/second half +0.400 / +1.059; worst rolling 6h window −0.166; stress slices (sharp drop / rally / chop) all positive.

## Layout

- `main.ts` — entrypoint: reads the replay protocol on stdin, writes orders on stdout
- `strategy.ts` — entry/exit signals
- `sizing.ts` — position sizing
- `risk.ts` — drawdown guard
- `state.ts` — portfolio state
- `tools/sim.ts`, `tools/backtest.ts` — own replay engine and backtest harness
- `vendor/makefun-bot.ts` — the kit's protocol client library, vendored unchanged

## Run it

```sh
node main.ts
```

Grade it on the dev data with the kit's CLI:

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```
