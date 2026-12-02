import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultData = resolve(
  root,
  '.makefun',
  'kit',
  'btc-race-24h-20261201-1800-kit',
  'dataset',
  'bars',
  'CBBTC.ndjson.gz',
);
const dataPath = process.argv[2] ?? defaultData;
const bars = gunzipSync(readFileSync(dataPath))
  .toString('utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));

const START_CASH = 1_000_000_000n;
const QUOTE_SCALE = 6;
const QTY_SCALE = 8;
const PRICE_SCALE = 5;
const QUOTE_FACTOR = 10n ** BigInt(QUOTE_SCALE);
const VALUE_DENOMINATOR = 10n ** BigInt(QTY_SCALE + PRICE_SCALE);
const BPS = 10_000n;
const FEE_BPS = 4n;
const SLIPPAGE_BPS = 2n;
const MIN_NOTIONAL = 1_000_000n;
const barsPerDay = bars.length;

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const valueAt = (qty, price) => (qty * price * QUOTE_FACTOR) / VALUE_DENOMINATOR;

function ema(span) {
  const values = Array(bars.length).fill(null);
  if (bars.length < span) return values;
  let sum = 0;
  for (let i = 0; i < span; i++) sum += Number(bars[i].c);
  values[span - 1] = sum / span;
  const alpha = 2 / (span + 1);
  for (let i = span; i < bars.length; i++) {
    values[i] = values[i - 1] + alpha * (Number(bars[i].c) - values[i - 1]);
  }
  return values;
}

function rollingMeans(window) {
  const values = Array(bars.length).fill(null);
  for (let i = window - 1; i < bars.length; i++) {
    let sum = 0;
    for (let j = i - window + 1; j <= i; j++) sum += Number(bars[j].c);
    values[i] = sum / window;
  }
  return values;
}

function efficiency(window) {
  const values = Array(bars.length).fill(null);
  for (let i = window; i < bars.length; i++) {
    let path = 0;
    for (let j = i - window + 1; j <= i; j++) {
      path += Math.abs(Number(bars[j].c) - Number(bars[j - 1].c));
    }
    values[i] = path === 0 ? 0 : Math.abs(Number(bars[i].c) - Number(bars[i - window].c)) / path;
  }
  return values;
}

function zScores(window) {
  const values = Array(bars.length).fill(null);
  for (let i = window - 1; i < bars.length; i++) {
    let sum = 0;
    for (let j = i - window + 1; j <= i; j++) sum += Number(bars[j].c);
    const mean = sum / window;
    let squared = 0;
    for (let j = i - window + 1; j <= i; j++) {
      const difference = Number(bars[j].c) - mean;
      squared += difference * difference;
    }
    const deviation = Math.sqrt(squared / window);
    values[i] = deviation === 0 ? 0 : (Number(bars[i].c) - mean) / deviation;
  }
  return values;
}

function returns(window) {
  const values = Array(bars.length).fill(null);
  for (let i = window; i < bars.length; i++) {
    values[i] = (Number(bars[i].c) / Number(bars[i - window].c) - 1) * 10_000;
  }
  return values;
}

function volatility(window) {
  const values = Array(bars.length).fill(null);
  for (let i = window; i < bars.length; i++) {
    let sum = 0;
    for (let j = i - window + 1; j <= i; j++) {
      sum += Number(bars[j].c) / Number(bars[j - 1].c) - 1;
    }
    const mean = sum / window;
    let squared = 0;
    for (let j = i - window + 1; j <= i; j++) {
      const move = Number(bars[j].c) / Number(bars[j - 1].c) - 1;
      squared += (move - mean) ** 2;
    }
    values[i] = Math.sqrt(squared / window) * 10_000;
  }
  return values;
}

const indicators = {
  ema: new Map([6, 8, 12, 16, 24, 36, 48, 72, 96, 120, 144, 180].map((n) => [n, ema(n)])),
  er: new Map([20, 30, 60, 90, 120].map((n) => [n, efficiency(n)])),
  z: new Map([20, 30, 60].map((n) => [n, zScores(n)])),
  mean: new Map([20, 30, 60].map((n) => [n, rollingMeans(n)])),
  roc: new Map([5, 10, 15, 20, 30, 60, 90, 120].map((n) => [n, returns(n)])),
  vol: new Map([20, 60].map((n) => [n, volatility(n)])),
};

function impactBps(notional, depth) {
  if (depth <= 0n) return 0n;
  const spend = (notional * (BPS - FEE_BPS)) / BPS;
  return (spend * BPS) / depth;
}

function buyFill(bar, notional) {
  const spend = (notional * (BPS - FEE_BPS)) / BPS;
  const depth = BigInt(bar.o_depth[0]);
  const price = (BigInt(bar.o) * (BPS + SLIPPAGE_BPS) * (depth + spend)) / (BPS * depth);
  const qty = (spend * VALUE_DENOMINATOR) / (price * QUOTE_FACTOR);
  const fee = notional - spend;
  return {
    qty,
    price,
    fee,
    cost: notional,
    costVsOpen: notional - valueAt(qty, BigInt(bar.o)),
  };
}

function sellFill(bar, qty, close = false) {
  const priceAt = BigInt(close ? bar.c : bar.o);
  const depth = BigInt(bar[close ? 'c_depth' : 'o_depth'][0]);
  const value = valueAt(qty, priceAt);
  let price = (priceAt * (BPS - SLIPPAGE_BPS) * depth) / (BPS * (depth + value));
  if (price < 1n) price = 1n;
  const gross = valueAt(qty, price);
  const proceeds = (gross * (BPS - FEE_BPS)) / BPS;
  return {
    price,
    fee: gross - proceeds,
    proceeds,
    costVsReference: value - proceeds,
  };
}

function tripCostBps(index, notional) {
  const impact = impactBps(notional, BigInt(bars[index].c_depth[0]));
  return Number(2n * (FEE_BPS + SLIPPAGE_BPS + impact));
}

function candidateList() {
  const candidates = [
    { name: 'hold-first-bar', kind: 'hold', delay: 0, exposure: 1 },
    { name: 'hold-after-30-bars', kind: 'hold', delay: 30, exposure: 1 },
    { name: 'hold-after-24-bars', kind: 'hold', delay: 24, exposure: 1 },
    { name: 'hold-after-60-bars', kind: 'hold', delay: 60, exposure: 1 },
    { name: 'hold-after-120-bars', kind: 'hold', delay: 120, exposure: 1 },
    { name: 'hold-after-240-bars', kind: 'hold', delay: 240, exposure: 1 },
  ];

  for (const fast of [8, 16]) {
    for (const slow of [72, 120, 180]) {
      for (const erWindow of [60, 120]) {
        for (const minEr of [0.15, 0.25]) {
          for (const rocWindow of [60, 120]) {
            for (const minEdgeBps of [0, 20]) {
              for (const exposure of [0.25, 0.5, 0.75, 1]) {
                for (const exitStyle of ['cross', 'slow']) {
                  candidates.push({
                    name: `trend-${fast}-${slow}-er${erWindow}-${minEr}-roc${rocWindow}-e${minEdgeBps}-x${exposure}-${exitStyle}`,
                    kind: 'trend',
                    fast,
                    slow,
                    erWindow,
                    minEr,
                    rocWindow,
                    minEdgeBps,
                    exitStyle,
                    stopBps: 220,
                    trailBps: 220,
                    maxHold: 2000,
                    exposure,
                  });
                }
              }
            }
          }
        }
      }
    }
  }

  for (const window of [20, 30, 60]) {
    for (const entryZ of [1.4, 1.8]) {
      for (const stopBps of [80, 120]) {
        for (const exposure of [0.3, 0.5]) {
          candidates.push({
            name: `mean-${window}-z${entryZ}-s${stopBps}-x${exposure}`,
            kind: 'mean',
            window,
            entryZ,
            stopBps,
            maxHold: 120,
            exposure,
            minLongRocBps: -60,
          });
        }
      }
    }
  }

  for (const exposure of [0.5, 0.75]) {
    for (const trendEr of [0.2, 0.3]) {
      candidates.push({
        name: `adaptive-er${trendEr}-x${exposure}`,
        kind: 'adaptive',
        fast: 16,
        slow: 72,
        erWindow: 60,
        trendEr,
        rangeEr: 0.18,
        rocWindow: 30,
        minEdgeBps: 8,
        meanWindow: 30,
        entryZ: 1.6,
        stopBps: 120,
        trailBps: 140,
        maxHold: 180,
        exposure,
        rangeExposure: exposure * 0.55,
        minLongRocBps: -40,
      });
    }
  }
  return candidates;
}

function shouldExit(candidate, index, position, currentPrice) {
  if (candidate.kind === 'hold') return false;
  const heldBars = index - position.openedAt;
  if (currentPrice * 10_000n <= position.entryPrice * BigInt(10_000 - candidate.stopBps)) return true;
  if (candidate.trailBps !== undefined && position.peakPrice !== null) {
    if (currentPrice * 10_000n <= position.peakPrice * BigInt(10_000 - candidate.trailBps)) return true;
  }
  if (heldBars >= candidate.maxHold) return true;

  if (candidate.kind === 'trend') {
    const fast = indicators.ema.get(candidate.fast)[index];
    const slow = indicators.ema.get(candidate.slow)[index];
    if (fast === null || slow === null) return true;
    return candidate.exitStyle === 'slow'
      ? Number(currentPrice) < slow
      : fast < slow;
  }
  if (candidate.kind === 'mean') {
    const z = indicators.z.get(candidate.window)[index];
    return z !== null && z >= 0;
  }

  const er = indicators.er.get(candidate.erWindow)[index];
  if (position.mode === 'trend') {
    const fast = indicators.ema.get(candidate.fast)[index];
    const slow = indicators.ema.get(candidate.slow)[index];
    return (
      er === null ||
      er < candidate.trendEr * 0.65 ||
      fast === null ||
      slow === null ||
      fast < slow ||
      Number(currentPrice) < fast
    );
  }
  const z = indicators.z.get(candidate.meanWindow)[index];
  return z !== null && z >= 0;
}

function entryMode(candidate, index, equity, start) {
  if (candidate.kind === 'hold') return index === start + candidate.delay ? 'trend' : null;

  if (candidate.kind === 'trend') {
    const fast = indicators.ema.get(candidate.fast)[index];
    const slow = indicators.ema.get(candidate.slow)[index];
    const er = indicators.er.get(candidate.erWindow)[index];
    const roc = indicators.roc.get(candidate.rocWindow)[index];
    const estimatedCost = tripCostBps(index, BigInt(Math.floor(Number(equity) * candidate.exposure)));
    if (
      fast !== null &&
      slow !== null &&
      er !== null &&
      roc !== null &&
      fast > slow &&
      Number(bars[index].c) > slow &&
      er >= candidate.minEr &&
      roc > estimatedCost + candidate.minEdgeBps
    ) {
      return 'trend';
    }
    return null;
  }

  if (candidate.kind === 'mean') {
    const z = indicators.z.get(candidate.window)[index];
    const longRoc = indicators.roc.get(120)[index];
    const mean = indicators.mean.get(candidate.window)[index];
    const edgeBps = mean === null ? 0 : ((mean / Number(bars[index].c)) - 1) * 10_000;
    const size = BigInt(Math.floor(Number(equity) * candidate.exposure));
    if (
      z !== null &&
      longRoc !== null &&
      z < -candidate.entryZ &&
      longRoc >= candidate.minLongRocBps &&
      edgeBps > tripCostBps(index, size) + 10
    ) {
      return 'mean';
    }
    return null;
  }

  const fast = indicators.ema.get(candidate.fast)[index];
  const slow = indicators.ema.get(candidate.slow)[index];
  const er = indicators.er.get(candidate.erWindow)[index];
  const roc = indicators.roc.get(candidate.rocWindow)[index];
  if (fast === null || slow === null || er === null || roc === null) return null;
  const trending = er >= candidate.trendEr && fast > slow && Number(bars[index].c) > slow;
  if (trending) {
    const size = BigInt(Math.floor(Number(equity) * candidate.exposure));
    return roc > tripCostBps(index, size) + candidate.minEdgeBps ? 'trend' : null;
  }
  if (er > candidate.rangeEr) return null;
  const z = indicators.z.get(candidate.meanWindow)[index];
  const longRoc = indicators.roc.get(120)[index];
  const mean = indicators.mean.get(candidate.meanWindow)[index];
  const size = BigInt(Math.floor(Number(equity) * candidate.rangeExposure));
  if (
    z !== null &&
    longRoc !== null &&
    z < -candidate.entryZ &&
    longRoc >= candidate.minLongRocBps &&
    mean !== null &&
    ((mean / Number(bars[index].c)) - 1) * 10_000 > tripCostBps(index, size) + 10
  ) {
    return 'mean';
  }
  return null;
}

function positionFraction(candidate, mode, index) {
  if (candidate.kind === 'hold') return candidate.exposure;
  const base = mode === 'mean' ? candidate.rangeExposure ?? candidate.exposure : candidate.exposure;
  const realized = indicators.vol.get(60)[index] ?? 8;
  const volScale = clamp(8 / Math.max(realized, 1), 0.55, 1.1);
  const er = indicators.er.get(candidate.erWindow ?? 60)[index] ?? 0.25;
  const confidence = mode === 'mean' ? 1 : clamp(er / 0.45, 0.65, 1);
  return clamp(base * volScale * confidence, 0.15, candidate.exposure);
}

function summarize(candidate, start, end) {
  let cash = START_CASH;
  let position = null;
  let pending = null;
  let ownTrades = 0;
  let fees = 0n;
  let transactionCosts = 0n;
  let exposureTotal = 0;
  const equities = [START_CASH];
  const trips = [];

  for (let i = start; i < end; i++) {
    const bar = bars[i];
    if (pending !== null && i === pending.fillAt) {
      if (pending.side === 'buy' && position === null) {
        const notional = pending.notional;
        const fill = buyFill(bar, notional);
        cash -= notional;
        position = {
          qty: fill.qty,
          cost: fill.cost,
          entryPrice: fill.price,
          peakPrice: fill.price,
          openedAt: i,
          mode: pending.mode,
        };
        fees += fill.fee;
        transactionCosts += fill.costVsOpen;
        ownTrades++;
      } else if (pending.side === 'sell' && position !== null) {
        const fill = sellFill(bar, position.qty);
        cash += fill.proceeds;
        fees += fill.fee;
        transactionCosts += fill.costVsReference;
        trips.push({
          pnl: fill.proceeds - position.cost,
          cost: position.cost,
          holding: i - position.openedAt,
        });
        position = null;
        ownTrades++;
      }
      pending = null;
    }

    const close = BigInt(bar.c);
    if (position !== null && close > position.peakPrice) position.peakPrice = close;
    const equity = cash + (position === null ? 0n : valueAt(position.qty, close));
    equities.push(equity);
    const marked = position === null ? 0n : valueAt(position.qty, close);
    exposureTotal += equity === 0n ? 0 : Number(marked) / Number(equity);

    if (i + 1 >= end) continue;
    if (position !== null) {
      if (shouldExit(candidate, i, position, close)) pending = { side: 'sell', fillAt: i + 1 };
    } else {
      const mode = entryMode(candidate, i, equity, start);
      if (mode !== null) {
        const fraction = positionFraction(candidate, mode, i);
        let notional = BigInt(Math.floor(Number(equity) * fraction));
        if (notional > cash) notional = cash;
        if (notional >= MIN_NOTIONAL) pending = { side: 'buy', fillAt: i + 1, notional, mode };
      }
    }
  }

  if (position !== null) {
    const fill = sellFill(bars[end - 1], position.qty, true);
    cash += fill.proceeds;
    fees += fill.fee;
    transactionCosts += fill.costVsReference;
    trips.push({
      pnl: fill.proceeds - position.cost,
      cost: position.cost,
      holding: end - 1 - position.openedAt,
    });
    position = null;
    equities.push(cash);
  }

  let peak = equities[0];
  let maxDrawdown = 0;
  for (const equity of equities) {
    if (equity > peak) peak = equity;
    if (peak > 0n) {
      const drawdown = Number((peak - equity) * 1_000_000_000n / peak) / 1_000_000_000;
      if (drawdown > maxDrawdown) maxDrawdown = drawdown;
    }
  }

  const winners = trips.filter((trip) => trip.pnl > 0n);
  const losers = trips.filter((trip) => trip.pnl < 0n);
  const grossWins = winners.reduce((sum, trip) => sum + trip.pnl, 0n);
  const grossLosses = losers.reduce((sum, trip) => sum - trip.pnl, 0n);
  const net = cash - START_CASH;
  const avgTradeReturn = trips.length
    ? trips.reduce((sum, trip) => sum + Number(trip.pnl) / Number(trip.cost), 0) / trips.length
    : 0;
  const avgHolding = trips.length
    ? trips.reduce((sum, trip) => sum + trip.holding, 0) / trips.length
    : 0;

  return {
    net,
    return: Number(net) / Number(START_CASH),
    drawdown: maxDrawdown,
    trades: ownTrades,
    winRate: trips.length ? winners.length / trips.length : 0,
    profitFactor: grossLosses === 0n ? null : Number(grossWins) / Number(grossLosses),
    avgTradeReturn,
    exposure: exposureTotal / (end - start),
    avgHolding,
    fees,
    transactionCosts,
    tripCount: trips.length,
    positiveTrips: winners.length,
  };
}

const trainEnd = Math.floor(barsPerDay * 0.7);
const windows = [
  ['train', 0, trainEnd],
  ['validation', trainEnd, barsPerDay],
  ['full', 0, barsPerDay],
  ['fold-1', 480, 720],
  ['fold-2', 720, 960],
  ['fold-3', 960, 1200],
  ['fold-4', 1200, 1440],
];
const foldCount = 4;

const results = candidateList().map((candidate) => {
  const metrics = Object.fromEntries(windows.map(([name, start, end]) => [name, summarize(candidate, start, end)]));
  const folds = windows.filter(([name]) => name.startsWith('fold-')).map(([name]) => metrics[name]);
  const walkForwardNet = folds.reduce((sum, fold) => sum + fold.net, 0n);
  const positiveFolds = folds.filter((fold) => fold.net > 0n).length;
  return { candidate, metrics, walkForwardNet, positiveFolds };
});

const usd = (units) => (Number(units) / 1_000_000).toFixed(6);
const sorted = [...results].sort((a, b) => {
  const scoreA =
    Number(a.metrics.validation.net) / Number(START_CASH) +
    Number(a.walkForwardNet) / Number(START_CASH) +
    (a.positiveFolds / foldCount) * 0.01 -
    a.metrics.full.drawdown * 0.2;
  const scoreB =
    Number(b.metrics.validation.net) / Number(START_CASH) +
    Number(b.walkForwardNet) / Number(START_CASH) +
    (b.positiveFolds / foldCount) * 0.01 -
    b.metrics.full.drawdown * 0.2;
  return scoreB - scoreA;
});

const headers = [
  'name',
  'kind',
  'parameters',
  'train_net_usdc',
  'validation_net_usdc',
  'walk_forward_net_usdc',
  'positive_walk_forward_folds',
  'full_net_usdc',
  'full_drawdown',
  'full_trades',
  'full_win_rate',
  'full_profit_factor',
  'full_avg_trade_return',
  'full_exposure',
  'full_avg_holding_bars',
  'full_fees_usdc',
  'full_transaction_costs_usdc',
];
const csvRows = [headers.join(',')];
for (const result of results) {
  const { candidate, metrics } = result;
  const fields = [
    candidate.name,
    candidate.kind,
    JSON.stringify(candidate),
    usd(metrics.train.net),
    usd(metrics.validation.net),
    usd(result.walkForwardNet),
    result.positiveFolds,
    usd(metrics.full.net),
    metrics.full.drawdown.toFixed(9),
    metrics.full.trades,
    metrics.full.winRate.toFixed(6),
    metrics.full.profitFactor === null ? '' : metrics.full.profitFactor.toFixed(6),
    metrics.full.avgTradeReturn.toFixed(8),
    metrics.full.exposure.toFixed(6),
    metrics.full.avgHolding.toFixed(2),
    usd(metrics.full.fees),
    usd(metrics.full.transactionCosts),
  ];
  csvRows.push(fields.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(','));
}
writeFileSync(resolve(root, 'research', 'experiment-log.csv'), `${csvRows.join('\n')}\n`);

for (const result of sorted.slice(0, 12)) {
  const { candidate, metrics } = result;
  console.log(
    JSON.stringify({
      name: candidate.name,
      kind: candidate.kind,
      train: usd(metrics.train.net),
      validation: usd(metrics.validation.net),
      walkForward: usd(result.walkForwardNet),
      positiveFolds: `${result.positiveFolds}/${foldCount}`,
      full: usd(metrics.full.net),
      drawdown: metrics.full.drawdown.toFixed(5),
      trades: metrics.full.trades,
      fees: usd(metrics.full.fees),
      exposure: metrics.full.exposure.toFixed(3),
      avgHolding: metrics.full.avgHolding.toFixed(1),
    }),
  );
}

console.log(`Logged ${results.length} configurations to research/experiment-log.csv`);
