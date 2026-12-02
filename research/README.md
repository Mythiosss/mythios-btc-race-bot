# Strategy research

## Data and execution model

Research uses the official 1,440-bar, one-minute CBBTC/USDC development window and its pool depths. The simulator makes decisions at each bar close, fills at the next bar's open, applies the official 4 bps fill fee, 2 bps slippage, and constant-product price impact, and liquidates any remaining position at the final close. It uses trailing indicators only; volume is null in the source data and is not used.

The execution model was checked against two official baselines: first-bar buy-and-hold returned **$25.255323** with 1.939% maximum drawdown, and the 24-bar delayed hold returned **$29.666935** with the same drawdown. These match the kit's official grades.

The grid evaluates the first 70% as training and the last 30% as a separate validation segment. It also reports each fixed configuration over four chronological 240-bar windows covering bars 480–1,439. These are forward evaluation windows, not per-window parameter retuning. The complete **802-configuration** output is in `experiment-log.csv`.

## Findings

- Trend following with an efficiency filter performed better than the tested minute-level mean-reversion candidates after costs. A representative mean-reversion configuration returned **-$3.665773** over the full window.
- The delayed-hold configurations had the largest development returns, but were not robust: buying after 60 bars returned **$33.412973** overall, then lost **$15.253064** in the final 30% and **$18.701997** across the forward windows.
- The deployed strategy uses EMA(16/120), 120-bar efficiency and momentum, volatility-scaled sizing, and 2.2% hard/trailing stops. It sits out when the trend filter is not satisfied.

## Risk-tier comparison

All three tiers use the same signal and exits; only the target exposure changes. The figures below come from the reproducible simulator. `Positive folds` counts forward windows with positive net PnL.

| Tier | Target exposure | Train net | Validation net | Forward net | Positive folds | Full-window net | Max drawdown |
|---|---:|---:|---:|---:|---:|---:|---:|
| Conservative | 25% | $2.812389 | -$0.433913 | $0.751980 | 3/4 | $2.661525 | 0.158% |
| Balanced | 50% | $5.202116 | -$0.988467 | $1.131892 | 2/4 | $4.899044 | 0.342% |
| Aggressive | 75% | $7.226206 | -$1.663569 | $1.195880 | 2/4 | $6.769686 | 0.547% |

The aggressive tier is selected to favor the competition's net-PnL ranking while keeping development drawdown well below the 25% guardrail. The conservative tier had more positive forward windows, so the selected tier accepts a less consistent validation profile for higher observed net PnL. Neither the development window nor these small forward slices predict the unseen race window or guarantee a rank.

## Official local grade

The aggressive implementation's official process-driver grade reproduced the simulator: **$6.769686 net PnL**, 6 filled trades, 0.547% maximum drawdown, and 0 rejected orders. The grader's two executions reproduced the same action log byte-for-byte. The host has Node.js 24 and no Docker; therefore this local grade ran unisolated and does not attest to the pinned Node.js 22.23.4 image or its image digest.
