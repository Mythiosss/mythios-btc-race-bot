import { runBars, type BarsState, type Batch } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const BPS = 10_000n;
const DEFAULT_EXPOSURE = 0.75;
const FAST_EMA = 16;
const SLOW_EMA = 120;
const REGIME_WINDOW = 120;
const MIN_TREND_EFFICIENCY = 0.15;
const MOMENTUM_WINDOW = 120;
const STOP_BPS = 220;
const TRAIL_BPS = 220;
const DRAWDOWN_LOCK_BPS = 1_000;
const MAX_HOLD_BARS = 2_000;
const MAX_SLIPPAGE_BPS = 100;

const closes: number[] = [];
let pendingBuyClientId: string | null = null;
let entryPrice: bigint | null = null;
let peakPrice: bigint | null = null;
let peakEquity = 0n;
let riskLocked = false;
let barsHeld = 0;

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

function ema(values: number[], span: number): number | null {
  if (values.length < span) return null;
  let average = 0;
  for (let i = 0; i < span; i++) average += values[i];
  average /= span;
  const alpha = 2 / (span + 1);
  for (let i = span; i < values.length; i++) {
    average += alpha * (values[i] - average);
  }
  return average;
}

function efficiency(values: number[], window: number): number | null {
  if (values.length <= window) return null;
  let path = 0;
  const start = values.length - 1 - window;
  for (let i = start + 1; i < values.length; i++) {
    path += Math.abs(values[i] - values[i - 1]);
  }
  if (path === 0) return 0;
  return Math.abs(values[values.length - 1] - values[start]) / path;
}

function rateOfChangeBps(values: number[], window: number): number | null {
  if (values.length <= window) return null;
  return (values[values.length - 1] / values[values.length - 1 - window] - 1) * 10_000;
}

function volatilityBps(values: number[], window: number): number | null {
  if (values.length <= window) return null;
  let sum = 0;
  const start = values.length - window;
  for (let i = start; i < values.length; i++) {
    sum += values[i] / values[i - 1] - 1;
  }
  const mean = sum / window;
  let squared = 0;
  for (let i = start; i < values.length; i++) {
    const change = values[i] / values[i - 1] - 1;
    squared += (change - mean) ** 2;
  }
  return Math.sqrt(squared / window) * 10_000;
}

function impactBps(notional: bigint, depths: bigint[], feeBps: bigint): bigint | null {
  if (depths.length === 0 || depths.some((depth) => depth <= 0n)) return null;
  const spend = (notional * (BPS - feeBps)) / BPS;
  const product = depths.reduce((result, depth) => result * depth, 1n);
  const sum = depths.reduce(
    (result, _depth, index) =>
      result +
      depths.reduce((partial, depth, otherIndex) => (otherIndex === index ? partial : partial * depth), 1n),
    0n,
  );
  return (spend * BPS * sum) / product;
}

function estimatedRoundTripCostBps(state: BarsState, notional: bigint): number | null {
  const depths = state.depthAt(SYMBOL);
  const impact = depths === null ? null : impactBps(notional, depths, BigInt(state.hello.fees.fee_bps));
  if (impact === null) return null;
  return Number(
    2n * (BigInt(state.hello.fees.fee_bps) + BigInt(state.hello.fees.slippage_bps) + impact),
  );
}

function targetFraction(er: number, realizedVolatility: number | null): number {
  const vol = realizedVolatility ?? 8;
  const volScale = clamp(8 / Math.max(vol, 1), 0.55, 1.1);
  const confidence = clamp(er / 0.45, 0.65, 1);
  return clamp(DEFAULT_EXPOSURE * volScale * confidence, 0.15, DEFAULT_EXPOSURE);
}

function onBatch(state: BarsState, batch: Batch) {
  for (const fill of batch.fills) {
    if (fill.client_id !== pendingBuyClientId) continue;
    if (fill.status === 'filled') {
      entryPrice = BigInt(fill.price);
      peakPrice = entryPrice;
      barsHeld = 0;
    }
    pendingBuyClientId = null;
  }

  const bar = batch.bars.find((item) => item.symbol === SYMBOL);
  if (bar === undefined) return [];
  const currentPrice = BigInt(bar.c);
  closes.push(Number(currentPrice));

  if (state.equity > peakEquity) peakEquity = state.equity;
  if (
    peakEquity > 0n &&
    (peakEquity - state.equity) * BPS >= peakEquity * BigInt(DRAWDOWN_LOCK_BPS)
  ) {
    riskLocked = true;
  }

  const position = state.positions.get(SYMBOL);
  if (position === undefined) {
    if (pendingBuyClientId === null) {
      entryPrice = null;
      peakPrice = null;
      barsHeld = 0;
    }
  } else {
    barsHeld++;
    if (peakPrice === null || currentPrice > peakPrice) peakPrice = currentPrice;
  }

  const lastScoredBatch = state.warmupBars + 1_439;
  if (state.warmingUp || state.seq >= lastScoredBatch) return [];

  if (position !== undefined) {
    const stopHit =
      entryPrice !== null &&
      currentPrice * BPS <= entryPrice * BigInt(10_000 - STOP_BPS);
    const trailHit =
      peakPrice !== null &&
      currentPrice * BPS <= peakPrice * BigInt(10_000 - TRAIL_BPS);
    const fast = ema(closes, FAST_EMA);
    const slow = ema(closes, SLOW_EMA);
    const trendExit = fast !== null && slow !== null && fast < slow;
    if (riskLocked || stopHit || trailHit || barsHeld >= MAX_HOLD_BARS || trendExit) {
      return [
        {
          side: 'sell' as const,
          symbol: SYMBOL,
          qty: position.qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: `sell-${state.seq}`,
        },
      ];
    }
    return [];
  }

  if (riskLocked || pendingBuyClientId !== null) return [];
  const fast = ema(closes, FAST_EMA);
  const slow = ema(closes, SLOW_EMA);
  const er = efficiency(closes, REGIME_WINDOW);
  const momentum = rateOfChangeBps(closes, MOMENTUM_WINDOW);
  if (
    fast === null ||
    slow === null ||
    er === null ||
    momentum === null ||
    er < MIN_TREND_EFFICIENCY ||
    fast <= slow ||
    Number(currentPrice) <= slow
  ) {
    return [];
  }

  const notionalForCost = BigInt(Math.floor(Number(state.equity) * DEFAULT_EXPOSURE));
  const edgeCost = estimatedRoundTripCostBps(state, notionalForCost);
  if (edgeCost === null || momentum <= edgeCost) return [];

  const fraction = targetFraction(er, volatilityBps(closes, 60));
  let notional = BigInt(Math.floor(Number(state.equity) * fraction));
  if (notional > state.cash) notional = state.cash;
  const weightRoom = state.weightRoom(SYMBOL);
  if (notional > weightRoom) notional = weightRoom;
  if (notional < BigInt(state.hello.fees.min_notional_quote_units)) return [];

  const clientId = `buy-${state.seq}`;
  pendingBuyClientId = clientId;
  return [
    {
      side: 'buy' as const,
      symbol: SYMBOL,
      notional_quote_units: notional,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
      client_id: clientId,
    },
  ];
}

await runBars({ onBatch });
