// Early-burst sniper untuk pump.fun replay (agent-fun/replay/v2).
//
// Ide sendiri, dari ukur dataset dev: koin baru yang meledak naik cepat biasanya
// jatuh lagi dalam puluhan slot, tapi sebagian kecil lari jauh lebih tinggi.
// Jadi bot ini hanya masuk ke koin yang ledakannya masih segar dan terkonfirmasi
// banyak pembeli, lalu keluar cepat: take-profit, stop-loss, trailing stop, dan
// time-stop. Satu buy per mint, stake kecil, maksimal 5 posisi terbuka.
//
// Deterministik penuh: tidak ada jam, tidak ada random, tidak ada network.
// Semua keputusan hanya dari pesan hello, batch, orders, dan slot yang dikirim
// harness lewat stdin.

import type { Batch, Bot, BotState, Fill, OrderInput } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Stake target per trade, lamports. */
  stakeLamports: number;
  /** Stake minimum setelah dipotong cap ukuran order; di bawah ini skip. */
  minStakeLamports: number;
  /** Umur maksimum kurva saat entry, dalam slot sejak CreateEvent. */
  maxAgeSlots: number;
  /** Jumlah trade minimum sebelum boleh entry. */
  minTrades: number;
  /** Kenaikan harga minimum vs harga awal kurva (rasio, 0.35 = +35%). */
  entryGain: number;
  /** Porsi trade yang harus buy (0..1). */
  minBuyShare: number;
  /** Jumlah pembeli berbeda minimum. */
  minBuyers: number;
  /** Volume beli kumulatif minimum, lamports. */
  minBuyVolLamports: number;
  /** Cadangan SOL riil minimum kurva, lamports (likuiditas + cap ukuran order). */
  minRealSolLamports: number;
  /** Kenaikan harga minimum vs 5 trade lalu (momentum masih jalan). */
  recentGain: number;
  /** Take-profit, rasio di atas harga entry. */
  takeProfit: number;
  /** Stop-loss, rasio di bawah harga entry. */
  stopLoss: number;
  /** Trailing stop, rasio di bawah harga puncak sejak entry. */
  trailStop: number;
  /** Time-stop: jual setelah sekian slot sejak fill, apa pun harganya. */
  maxHoldSlots: number;
  /** Slippage maksimum order, bps. */
  maxSlippageBps: number;
  /** Berhenti buka posisi baru bila drawdown ekuitas dari puncak melebihi ini. */
  maxDrawdownStop: number;
}

export const DEFAULT_PARAMS: Params = {
  // Parameter final: hasil sweep + cek 6 fail-key pada dataset dev.
  // Entry sangat selektif (naik +125% dalam 20 trade pertama, 88% trade-nya buy),
  // stake 0,4 SOL, keluar TP +30% / SL -10% / trailing 25% / time-stop 150 slot.
  // Uji stress varian longgar (252 trip) memberi median stress -0,30 — sama
  // buruknya dengan varian ini (-0,38) tapi skor dev -0,195 vs +0,845 di sini,
  // jadi selektivitas dipertahankan.
  stakeLamports: 400_000_000,
  minStakeLamports: 8_000_000,
  maxAgeSlots: 2400,
  minTrades: 20,
  entryGain: 1.25,
  minBuyShare: 0.88,
  minBuyers: 3,
  minBuyVolLamports: 300_000_000,
  minRealSolLamports: 2_000_000_000,
  recentGain: 0,
  takeProfit: 0.3,
  stopLoss: 0.1,
  trailStop: 0.25,
  maxHoldSlots: 150,
  maxSlippageBps: 500,
  maxDrawdownStop: 0.2,
};

const LAMPORTS_PER_SOL = 1_000_000_000;

interface MintTrack {
  createdSlot: number;
  p0: number;
  trades: number;
  buys: number;
  buyVol: number;
  buyers: Set<string>;
  lastPrice: number;
  /** Harga 5 trade terakhir (paling lama dulu), untuk cek momentum masih jalan. */
  recent: number[];
  realQuote: number;
  complete: boolean;
}

interface Held {
  entryPrice: number;
  entrySlot: number;
  peakPrice: number;
}

function priceOf(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

export function createStrategy(params: Params): Bot {
  const tracks = new Map<string, MintTrack>();
  const bought = new Set<string>();
  const held = new Map<string, Held>();
  let peakEquity = 10 * LAMPORTS_PER_SOL;
  let entriesStopped = false;

  function markValue(state: BotState, mint: string, tokens: bigint): number {
    const c = state.curves.get(mint);
    if (c === undefined || c.complete) return 0;
    const p = priceOf(c.virtual_quote_reserves, c.virtual_token_reserves);
    if (p <= 0) return 0;
    // Nilai mark-to-market dikurangi fee kurva kasar (1,25%) dan satu tx fee.
    const gross = Number(tokens) * p;
    return Math.max(0, gross * 0.9875 - 105_000);
  }

  function equity(state: BotState): number {
    let e = Number(state.cash);
    for (const [mint, h] of state.positions) e += markValue(state, mint, h.token_amount);
    return e;
  }

  function foldFills(state: BotState, fills: Fill[]): void {
    for (const f of fills) {
      if (f.status !== 'filled') continue;
      if (f.side === 'buy') {
        const tokens = BigInt(f.token_amount);
        const paid = BigInt(f.quote_lamports);
        if (tokens > 0n && paid > 0n) {
          const entryPrice = Number(paid) / Number(tokens);
          const prev = held.get(f.mint);
          held.set(f.mint, {
            entryPrice,
            entrySlot: f.slot,
            peakPrice: prev !== undefined ? Math.max(prev.peakPrice, entryPrice) : entryPrice,
          });
        }
      } else {
        // Sell fill atau close harness (_complete_/_flatten_/_writeoff_): posisi habis.
        held.delete(f.mint);
      }
    }
  }

  function trackEvent(state: BotState, batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        let t = tracks.get(e.mint);
        if (t === undefined) {
          t = {
            createdSlot: e.slot,
            p0: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
            trades: 0,
            buys: 0,
            buyVol: 0,
            buyers: new Set(),
            lastPrice: 0,
            recent: [],
            realQuote: 0,
            complete: false,
          };
          tracks.set(e.mint, t);
        }
        t.lastPrice = t.p0;
      } else if (e.event === 'TradeEvent') {
        let t = tracks.get(e.mint);
        if (t === undefined) {
          // Kurva sudah ada sebelum window: harga pertama jadi patokan.
          const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          t = {
            createdSlot: e.slot,
            p0: p,
            trades: 0,
            buys: 0,
            buyVol: 0,
            buyers: new Set(),
            lastPrice: p,
            recent: [],
            realQuote: 0,
            complete: false,
          };
          tracks.set(e.mint, t);
        }
        t.trades += 1;
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        t.lastPrice = p;
        t.realQuote = Number(e.real_quote_reserves);
        t.recent.push(p);
        if (t.recent.length > 6) t.recent.shift();
        if (e.is_buy) {
          t.buys += 1;
          t.buyVol += Number(e.sol_amount);
          if (t.buyers.size < 64) t.buyers.add(e.user);
        }
      } else {
        const t = tracks.get(e.mint);
        if (t !== undefined) t.complete = true;
      }
    }
    // Prune: buang track kurva tua yang tidak dipegang, supaya memori tetap kecil.
    if (tracks.size > 4000) {
      const cutoff = batch.slot - params.maxAgeSlots - 5000;
      for (const [mint, t] of tracks) {
        if (t.createdSlot < cutoff && !state.positions.has(mint)) tracks.delete(mint);
      }
    }
  }

  function tryEntry(state: BotState, batch: Batch, orders: OrderInput[]): void {
    if (entriesStopped) return;
    if (state.committedPositionCount() >= state.hello.caps.max_open_positions) return;
    const free = state.freeCashLamports();
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent') continue;
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      if (state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length >= state.hello.caps.max_open_positions) break;
      const mint = e.mint;
      if (bought.has(mint) || held.has(mint)) continue;
      const t = tracks.get(mint);
      if (t === undefined || t.complete || t.p0 <= 0) continue;
      if (batch.slot - t.createdSlot > params.maxAgeSlots) continue;
      if (t.trades < params.minTrades) continue;
      if (t.lastPrice < t.p0 * (1 + params.entryGain)) continue;
      if (t.buys < t.trades * params.minBuyShare) continue;
      if (t.buyers.size < params.minBuyers) continue;
      if (t.buyVol < params.minBuyVolLamports) continue;
      if (t.realQuote < params.minRealSolLamports) continue;
      if (t.recent.length >= 6) {
        const fiveAgo = t.recent[0];
        if (fiveAgo > 0 && t.lastPrice < fiveAgo * (1 + params.recentGain)) continue;
      }
      // Cap ukuran order: buys per mint per reply <= 1% cadangan SOL riil.
      const cap = Math.floor((t.realQuote * 9) / 1000);
      const stake = Math.min(params.stakeLamports, cap);
      if (stake < params.minStakeLamports) continue;
      if (BigInt(stake) + 105_000n > free) continue;
      bought.add(mint);
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: stake,
        max_slippage_bps: params.maxSlippageBps,
      });
    }
  }

  function tryExits(state: BotState, batch: Batch, orders: OrderInput[]): void {
    // Jangan kirim sell kedua selagi sell sebelumnya masih pending (fill datang
    // 2 slot kemudian): sell ganda untuk token yang sama ditolak insufficient_tokens.
    const pendingSell = new Set<string>();
    for (const p of state.pending.values()) {
      if (p.order.side === 'sell') pendingSell.add(p.order.mint);
    }
    for (const [mint, pos] of state.positions) {
      if (pendingSell.has(mint)) continue;
      const h = held.get(mint);
      const c = state.curves.get(mint);
      if (c === undefined || c.complete) continue;
      const p = priceOf(c.virtual_quote_reserves, c.virtual_token_reserves);
      if (p <= 0) continue;
      if (h !== undefined) {
        if (p > h.peakPrice) h.peakPrice = p;
        const gain = p / h.entryPrice - 1;
        const heldLong = batch.slot - h.entrySlot >= params.maxHoldSlots;
        const trailing = p <= h.peakPrice * (1 - params.trailStop);
        if (gain >= params.takeProfit || gain <= -params.stopLoss || heldLong || trailing) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: pos.token_amount,
            max_slippage_bps: params.maxSlippageBps,
          });
          held.delete(mint);
        }
      } else {
        // Posisi tanpa catatan entry (mis. fill buy tidak tercatat): jual pakai time-stop
        // dari harga cost sebagai patokan kasar — jangan biarkan posisi menggantung.
        const costPrice = Number(pos.cost_lamports) / Number(pos.token_amount);
        if (costPrice > 0 && p <= costPrice * 0.9) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: pos.token_amount,
            max_slippage_bps: params.maxSlippageBps,
          });
        }
      }
    }
  }

  return {
    onBatch(state, batch) {
      foldFills(state, batch.fills);
      trackEvent(state, batch);
      const eq = equity(state);
      if (eq > peakEquity) peakEquity = eq;
      if (!entriesStopped && peakEquity > 0 && (peakEquity - eq) / peakEquity > params.maxDrawdownStop) {
        entriesStopped = true;
      }
      const orders: OrderInput[] = [];
      tryExits(state, batch, orders);
      tryEntry(state, batch, orders);
      return orders;
    },
  };
}
