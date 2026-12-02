# Competition requirements

Source of truth: the official competition requirements API, the downloaded kit's
`RULES.txt`, `competition.yaml`, `protocol.schema.json`, and dataset manifest.
Competition: [Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261201-1800).

## Eligibility and repository

- The competition is open. Entries close at `2026-12-02T18:00:00Z`; the race
  window begins at `2026-12-02T18:15:00Z` and runs for 24 hours.
- The entrant must have a Solana wallet linked to their make.fun account because
  the $100 prize is escrowed on chain. The repository must be public, created
  after the competition opened, owned by the account's linked GitHub login, or
  include `.makefun/owner.json` naming one of its linked wallets.
- The submitted commit must be present on GitHub, include an OSI-approved root
  license and a root `main.ts` (Node) or `main.py` (Python). The commit SHA is
  the full 40-character value.
- Every submission includes a genuine, unedited bundle of the recorded agent
  sessions that built the entry. Transcript checks require reproducible
  authorship, a run record, and timestamps within the competition window.
  Handed-over sessions receive no paid place; this competition sets
  `handed_over_places` to `none`.
- The maximum is 20 submissions per entrant for the competition.

## Execution and input data

- Harness: `agent-fun/bars-replay/v1`, one `CBBTC`/USDC bar per minute.
  Input is newline-delimited JSON: one `hello`, ordered `batch` messages, then
  `done`. Reply once per batch with a JSON `reply` echoing its sequence number.
- The published development dataset has 1,440 one-minute bars for cbBTC from
  Orca Whirlpool, with its source samples, pool depths, manifest and hashes.
  Prices and quantities are integer decimal strings; price scale is 5, quantity
  scale is 8, and USDC quote scale is 6. Volume is unavailable (`null`).
- Fill decisions have one-bar latency: an order chosen after a bar closes fills
  at the next bar's open. Fees are 4 bps per fill, modeled slippage is 2 bps,
  and constant-product pool impact uses that fill bar's open depth. Positions
  are flattened at the last close with the same fee, slippage and impact.
- Start with 1,000 USDC. The bot is long-only, unleveraged, with at most one
  open position, 100% maximum position weight, 16 orders per reply and a
  1-USDC minimum order. The sandbox has 1 CPU, 512 MB RAM, 256 MB scratch,
  64 processes and a 1,800-second run budget.
- Node entries run as `node /bot/main.ts` on the competition's Node 22 image.
  Only the standard library and source committed in the repository are
  available. No network, wall clock, environment-based randomness or files
  outside the repository may affect behavior. Two runs on identical data must
  produce byte-identical action logs.

## Scoring and risk requirements

- The latest development-window grade must have net PnL strictly above zero
  after fees, slippage and pool impact, or the entry does not race.
- The final score is net PnL on the 1,440-bar race window only. Highest PnL wins;
  exact ties use lower maximum drawdown, then earlier receipt. Development PnL
  is only an entry gate, not part of the final score.
- To meet the race guardrails, the bot must have at least one filled trade
  (end-of-window liquidation is not a trade) and maximum drawdown at or below
  25%. A missed guardrail ranks below every compliant entry.
- The $100 escrow pays 50 places; first place pays $20. The leaderboard and
  final ranking are based on the race window, not the provisional live display.

## Submission

- Upload the public GitHub repository URL, the full commit SHA, and the required
  transcript bundle. The escrowed reward also requires an entry message and
  signature from a wallet linked to the make.fun account.
- Before submission, run the kit's official `check` and `grade-local` commands
  against the final commit and transcript bundle. Confirm the repository is
  public and the commit is pushed before invoking the documented submission
  command.
- Do not spend submissions on untested revisions. The most recent submission
  before the deadline is final unless an earlier finished entry is explicitly
  selected using the kit's documented command.

## Technical restrictions

- No real trades are made; all trading is paper replay. Do not trade on or
  otherwise manipulate the competition's Orca pool during the race window.
- Do not probe or escape the sandbox, exploit the simulator, fabricate or edit
  transcripts, or include credentials/private keys in the repository or
  bundle.
- The official requirements response currently reports `status: open` and does
  not include a `prerequisites` field.
