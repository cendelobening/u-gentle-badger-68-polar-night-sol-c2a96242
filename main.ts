// Polar Night SOL Hourly Sprint bot.
// Hello/batch/orders/bar protocol via the vendored bars-replay shim.
// Strategy: patient washout entries plus confirmed momentum, concentrated
// sizing on the strongest signals, a market-regime filter that keeps
// momentum buys out of broad slides, and fast trailing exits that lock
// profit when momentum dies instead of riding it back down.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

interface Track {
  closes: number[];
  entrySeq: number;
  peak: number;
  entryPrice: number;
  cooldownUntil: number;
  pendingBuy: boolean;
}

const tracks = new Map<string, Track>();
let fillsSeen = 0;

function track(sym: string): Track {
  let t = tracks.get(sym);
  if (!t) {
    t = { closes: [], entrySeq: -1, peak: 0, entryPrice: 0, cooldownUntil: -1, pendingBuy: false };
    tracks.set(sym, t);
  }
  return t;
}

function ret(c: number[], back: number): number {
  if (c.length <= back) return 0;
  const a = c[c.length - 1 - back];
  return a > 0 ? c[c.length - 1] / a - 1 : 0;
}

function vol(c: number[], n: number): number {
  const m = Math.min(n, c.length - 1);
  if (m < 3) return 0.01;
  let s = 0;
  let sq = 0;
  for (let i = 0; i < m; i++) {
    const r = Math.log(c[c.length - 1 - i] / c[c.length - 2 - i]);
    s += r;
    sq += r * r;
  }
  const mean = s / m;
  return Math.sqrt(Math.max(sq / m - mean * mean, 1e-8));
}

function drawdownFromHigh(c: number[], n: number): number {
  const w = c.slice(-n);
  const hi = Math.max(...w);
  return hi > 0 ? c[c.length - 1] / hi - 1 : 0;
}

interface Signal { sym: string; score: number; washout: boolean }

function signal(sym: string, t: Track): Signal {
  const c = t.closes;
  const r2 = ret(c, 2);
  const r6 = ret(c, 6);
  const r14 = ret(c, 14);
  const v = vol(c, 14);
  // Risk-adjusted momentum: recent thrust weighted most, scaled by noise.
  const mom = (0.55 * r2 + 0.45 * r6 + 0.35 * r14) / Math.max(v, 0.004);
  // Washout: deep pullback from the local high, now turning up off the low.
  const dd = drawdownFromHigh(c, 28);
  const bounce = ret(c, 1);
  const washout = dd <= -0.055 && bounce > 0.0015 && r2 > -0.01;
  const score = mom + (washout ? 1.6 + Math.min(-dd, 0.18) * 6 : 0);
  return { sym, score, washout };
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    for (const f of batch.fills) {
      if (f.status === 'filled') fillsSeen++;
      const t = track(f.symbol);
      if (f.side === 'buy') t.pendingBuy = false;
    }
    // Record closes (ratios drive every decision; keep real prices anyway).
    for (const bar of batch.bars) {
      const info = state.symbols.get(bar.symbol);
      const scale = info ? info.price_scale : 6;
      const px = Number(BigInt(bar.c)) / 10 ** scale;
      if (px > 0) track(bar.symbol).closes.push(px);
    }
    if (state.warmingUp) return [];
    const seq = state.seq;
    const orders: OrderInput[] = [];
    const held = new Set(state.positions.keys());

    // Sync entry bookkeeping with actual positions.
    for (const sym of held) {
      const t = track(sym);
      const last = t.closes[t.closes.length - 1] ?? 0;
      if (t.entrySeq < 0) { t.entrySeq = seq; t.entryPrice = last; t.peak = last; }
      if (last > t.peak) t.peak = last;
    }
    for (const [sym, t] of tracks) {
      if (!held.has(sym) && t.entrySeq >= 0 && !t.pendingBuy) t.entrySeq = -1;
    }

    const signals = [...state.symbols.keys()]
      .filter((s) => track(s).closes.length >= 8)
      .map((s) => signal(s, track(s)))
      .sort((a, b) => b.score - a.score);
    const scoreOf = new Map(signals.map((s) => [s.sym, s]));

    // ---- exits first: dead momentum, trailing stop, profit lock ----
    let exits = 0;
    for (const sym of [...held].sort()) {
      const t = track(sym);
      const pos = state.positions.get(sym)!;
      const last = t.closes[t.closes.length - 1] ?? 0;
      const gain = t.entryPrice > 0 ? last / t.entryPrice - 1 : 0;
      const trail = t.peak > 0 ? last / t.peak - 1 : 0;
      const sc = scoreOf.get(sym)?.score ?? 0;
      const heldBars = seq - t.entrySeq;
      const dead = sc < -0.55 && heldBars >= 3;
      const stopped = trail <= -0.045 && heldBars >= 2;
      const lock = (heldBars >= 18 && gain > 0.03 && sc < 0.15) || (gain > 0.065 && sc < 0.8);
      if (dead || stopped || lock) {
        orders.push({ side: 'sell', symbol: sym, qty: pos.qty, max_slippage_bps: 300 });
        t.cooldownUntil = seq + 3;
        t.entrySeq = -1;
        exits++;
      }
    }

    // ---- entries: only the strongest few, sized by conviction ----
    let slots = Math.max(0, 4 - (held.size - exits));
    // Late-window guardrail insurance: if fills are scarce, loosen up so
    // the 8-trade minimum is never the reason this bot fails to rank.
    const hungry = seq >= 44 && fillsSeen + orders.length < 8;
    const bar = hungry ? 0.4 : 1.1;
    // Market regime: median 14-bar return across the universe.
    const mrets = [...state.symbols.keys()]
      .map((s) => ret(track(s).closes, 14))
      .sort((a, b) => a - b);
    const regime = mrets[Math.floor(mrets.length / 2)] ?? 0;
    let cashLeft = state.cash;
    for (const s of signals) {
      if (slots <= 0 || orders.length >= 8) break;
      if (held.has(s.sym)) continue;
      const t = track(s.sym);
      if (t.pendingBuy || seq < t.cooldownUntil) continue;
      if (s.score < bar && !s.washout) continue;
      if (s.washout && s.score < 0.9 && !hungry) continue;
      // Momentum entries need the 6-bar trend actually pointing up.
      if (!s.washout && ret(t.closes, 6) <= 0.002) continue;
      // In a falling market only washout reversals may enter, and smaller:
      // chasing momentum inside a broad slide is how drawdowns happen.
      if (regime < -0.03 && !s.washout && !hungry) continue;
      // Conviction tiers: washout or very strong momentum gets full size.
      let frac = s.washout || s.score >= 2.6 ? 0.24 : s.score >= 1.8 ? 0.18 : 0.13;
      if (regime < -0.03) frac *= 0.6;
      let notional = (state.equity * BigInt(Math.round(frac * 10000))) / 10000n;
      const room = state.weightRoom(s.sym);
      if (notional > room) notional = room;
      const spendCap = (cashLeft * 97n) / 100n;
      if (notional > spendCap) notional = spendCap;
      if (notional < 200_000_000n) continue; // keep tickets >= $200
      const impact = state.impactBps(s.sym, notional);
      if (impact !== null && impact > 70n) continue;
      orders.push({ side: 'buy', symbol: s.sym, notional_quote_units: notional, max_slippage_bps: 300 });
      cashLeft -= notional;
      t.pendingBuy = true;
      slots--;
    }
    return orders;
  },
});
