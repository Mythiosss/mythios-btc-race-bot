# Make.fun BTC race bot

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/Mythiosss/mythios-btc-race-bot/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/Mythiosss/mythios-btc-race-bot/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

[Competition page](https://make.fun/bounty/btc-race-24h-20261201-1800)

A deterministic, long-only cbBTC/USDC strategy for the `agent-fun/bars-replay/v1` protocol. It uses only Node.js built-ins and the byte-for-byte official protocol shim in `vendor/`.

## Strategy

The bot trades only when the close is above the 120-bar EMA, the 16-bar EMA is above the 120-bar EMA, 120-bar Kaufman efficiency is at least 0.15, and trailing 120-bar momentum exceeds estimated round-trip fees, slippage, and pool impact. It stays in cash in non-trending regimes; mean-reversion candidates were tested but did not justify their execution costs. Volatility and trend efficiency scale exposure, with a 75% target cap. A 2.2% hard/trailing stop and a 10% peak-to-trough drawdown lock provide additional protection.

The strategy is deterministic: it uses only bars, account state, and pool depth supplied by the replay, with no network, clock, environment, or external-file dependencies.

## Run

The competition image runs `node /bot/main.ts` on Node.js 22.23.4. No package installation is needed. The local kit's official grader can be run from its directory:

```powershell
node .\cli\makefun.mjs grade-local --kit . --bot <path-to-this-repository> --driver docker
```

Use the process driver only when Docker is unavailable; it runs unisolated on the host's Node version and produces a different result hash from the pinned competition image.

## Research and requirements

- [`REQUIREMENTS.md`](REQUIREMENTS.md) records the competition's official eligibility, runtime, scoring, and submission requirements.
- [`research/README.md`](research/README.md) documents the simulator, strategy comparisons, and selected risk tier.
- [`research/experiment-log.csv`](research/experiment-log.csv) contains the reproducible parameter-grid results.
- [`research/backtest.mjs`](research/backtest.mjs) runs the grid against the official kit's development bars.

## License

MIT. See [`LICENSE`](LICENSE).
