# Polar Night SOL Hourly Sprint — washout & momentum bot

[![make.fun · u-gentle-badger-68-polar-night-sol-c2a96242](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)
[![rank](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/cendelobening/u-gentle-badger-68-polar-night-sol-c2a96242/rank.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)
[![reward](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/cendelobening/u-gentle-badger-68-polar-night-sol-c2a96242/reward.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)

A paper-trading bot for the make.fun hourly Solana bars harness
(agent-fun/bars-replay/v1): 7 symbols, hourly bars, long-only, no leverage.

## Strategy

- **Washout entries first**: a symbol down at least 5.5% from its 28-bar high
  that turns up off the low gets a full-conviction ticket — buy the capitulation
  bounce, not the falling knife.
- **Confirmed momentum**: otherwise a volatility-scaled blend of 2/6/14-bar
  returns must clear a high bar with the 6-bar trend pointing up; only the
  strongest few signals (max 4 positions) are held, sized 13–24% by conviction.
- **Regime filter**: when the median symbol is down over 14 bars, momentum
  buys are banned and washout tickets shrink — cash is a position in a slide.
- **Fast exits**: dead momentum, a 4.5% trailing stop, or a profit lock
  (+6.5% with fading score, or stale gains) closes the position; a 3-bar
  cooldown stops revenge re-entries. Pool-impact and weight caps are checked
  before every order, and a late-window fallback loosens entries if fills are
  scarce so the 8-trade guardrail is never missed.
- Fully deterministic: no clock, no randomness, no network, stdlib only.

## Run

The harness speaks JSON lines on stdin/stdout; the vendored shim in
`vendor/makefun-bars.ts` (from the competition kit SDK) owns the wire.

```sh
node main.ts   # Node 22.18+; reads hello/batch lines, replies with orders
```

Grade locally with the competition kit:

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot <this repo> --driver docker
```
