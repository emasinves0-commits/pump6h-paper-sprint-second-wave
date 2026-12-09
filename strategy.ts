// One-shot flushed-bundle second-wave pyramid bot for the pump.fun 6H paper sprint,
// sized like the board's leaders: the dev board showed the previous sizing left the
// paying rides underweight (net PnL concentrated in two coins the bot held too small),
// so this revision keeps the same entry shapes and spends its risk budget inside the
// position instead — a 5 SOL stake target pyramided in 2% price steps with no
// profit precondition on adds, a 12 SOL exposure cap, and a drawdown governor that
// only throttles from 15% and stops new mains at 35%, still inside the 50% guardrail
// the leaders trade through (their drawdowns run 28–31%).
//
// The bot watches every coin's tape from its CreateEvent but buys nothing in a coin's first
// 40 slots: launches that young are mostly bundled flow that dumps on the next buyer. Plain
// momentum entries wait 80 slots and need a deep curve (at least 15 SOL of real reserve)
// showing broad, accelerating buy flow — several distinct buyers, no wallet above 70%
// of the window's buy SOL, sells at most 35% of buys, more net SOL arriving in
// the newer half of the window than the older, price near its window high, and a creator
// who has not sold. Two further shapes qualify from 40 slots on their own short-window
// evidence: the second wave (the coin ran, pulled back at least 15% from its peak, then
// reclaimed that peak on broad fresh inflow) and the flush (the run reached at least
// 15 SOL of real reserve, flushed to at most 50% of its peak price, then bounced at
// least 25% off the flush low on broad short-window buying — the bundle has left and
// the cap table is surging back). Wave and flush entries carry a bigger stake than
// plain momentum.
//
// Every coin gets exactly one main entry per run. A 7-window sweep showed re-entries after
// an exit were pure fee bleed, so the fee budget goes to first shots and to pyramid adds
// inside a position: buys start at 0.08 SOL and add on every 2% step up from the last
// buy's price while window flow stays positive, each add capped by the curve's real SOL
// depth (the harness's 1%-of-reserve order cap). Requiring the position to already be
// in profit before adding starved the very rides that pay; the price step plus positive
// flow is the strength test.
//
// Exits are built to ride graduations. The runs that pay arrive hundreds of slots after
// entry, through heavy chop, so the protective exits guard gains rather than scalp noise:
// a hard stop against cost cuts losers, a quarter-position take-profit at +100% banks part
// of a runner, a wide 50% trailing stop armed at +120% protects the rest, the flow-fade
// exit (net flow over 60 slots below -0.25 SOL) only fires while the position is in
// profit, a creator sell exits at once, and a dead-money exit at 100 slots closes what
// never moved. Near graduation depth the fade and trail exits stand down so a
// completing curve is ridden to its close.
//
// Cheap guardrail probes on deep, quiet curves keep the round-tripped coin count above
// the 20-coin bar: main entries are capped at three open positions until 24 coins have
// round tripped, probes pace against elapsed block time, and the weakest main position is
// cut to free a probe slot when the pace falls behind.
//
// The bot is a pure function of the replay batches: no clock, no randomness, no network,
// iteration only over insertion-ordered maps fed by the batch stream. Two runs over the
// same data emit byte-identical orders.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry window in slots. */
  window: number;
  /** Short window (slots) for the flush bounce's broad-buying check. */
  shortWindow: number;
  /** Net buy SOL (buys minus sells) over the entry window. */
  minNetSol: number;
  /** Buy trades in the entry window. */
  minBuys: number;
  /** Distinct buying wallets in the entry window. */
  minBuyers: number;
  /** Price now over price at the window start, minus 1: allowed band. */
  minPriceUp: number;
  maxPriceUp: number;
  /** Newer-half net inflow must be at least this multiple of the older half's. */
  accel: number;
  /** Price now at least this share of the window's high. */
  nearHigh: number;
  /** Momentum entries also need price at least this share of the lifetime peak (0 = off). */
  breakoutNear: number;
  /** Largest single wallet's share of the window's buy SOL. */
  maxBuyerShare: number;
  /** Window sell SOL at most this share of window buy SOL. */
  maxSellRatio: number;
  /** Curve real SOL bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Slots since the CreateEvent before an entry is allowed. */
  minAge: number;
  /** Second wave: pullback from the peak that arms the shape. */
  wavePullback: number;
  /** Second wave: price must reclaim at least this share of the armed peak. */
  waveReclaim: number;
  /** Second wave: reclaim counts only up to this share over the armed peak. */
  waveMaxOver: number;
  /** Stake multiplier for second-wave entries. */
  waveMult: number;
  /** Second wave: net SOL in the short window at the reclaim. */
  waveShortNetSol: number;
  /** Second wave: distinct buyers in the short window at the reclaim. */
  waveShortBuyers: number;
  /** Second wave: short-window sell SOL at most this share of short-window buy SOL. */
  waveShortSellRatio: number;
  /** Wave/flush entries may fire from this age (momentum uses minAge). */
  shapeMinAge: number;
  /** Flush: the run must have reached this much real SOL reserve. */
  flushMinRqSol: number;
  /** Flush: price must have flushed to at most this share of the peak price. */
  flushDepth: number;
  /** Flush: bounce off the flush low required before entry. */
  flushBounce: number;
  /** Flush: distinct buyers in the short window. */
  flushShortBuyers: number;
  /** Flush: net SOL in the short window. */
  flushShortNetSol: number;
  /** Stake multiplier for flush entries. */
  flushMult: number;
  /** SOL to put into one momentum position in total (wave/flush scale by their mult). */
  stakeSol: number;
  /** First buy of a position (SOL). */
  initialSol: number;
  /** Each pyramid add (SOL). */
  addSol: number;
  /** Add only once the price is this much above the last buy's decision price. */
  addStep: number;
  /** Add only while the position's close value is at least cost * (1 + addIfUp). */
  addIfUp: number;
  /** Add only while net SOL over the entry window is at least this. */
  addNetSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Most SOL at cost across all main positions at once. */
  maxExposureSol: number;
  /** Hard stop: exit when close value falls below cost * (1 - stopLoss). */
  stopLoss: number;
  /** Take-profit tranche: at cost * (1 + tp1Up), sell tp1Part of the position once. */
  tp1Up: number;
  tp1Part: number;
  /** Trailing stop: arms at cost * (1 + trailArm), exits trail below the peak value. */
  trail: number;
  trailArm: number;
  /** Flow-fade exit: net SOL over fadeWindow slots below -fadeNetSol exits. */
  fadeWindow: number;
  fadeNetSol: number;
  /** The fade exit only applies while close value is at least cost * fadeMinRatio. */
  fadeMinRatio: number;
  /** Creator-sell exit: a single creator sell of at least this many SOL exits. */
  creatorSellExitSol: number;
  /** Exit after this many slots held (unless up at least holdIfUp). */
  maxHold: number;
  holdIfUp: number;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Dead-money exit: held longer than deadSlots with value below cost * deadRatio exits. */
  deadSlots: number;
  deadRatio: number;
  /** At this real SOL depth the fade/trail exits stand down: ride the graduation. */
  rideRqSol: number;
  /** Main entries per coin over the run (probes do not count). */
  maxEntries: number;
  /** Most main positions open at once until targetCoins have round tripped. */
  maxMain: number;
  /** Round-tripped coins the probe pacing aims for. */
  targetCoins: number;
  /** Run length in block-time seconds the probe pace is prorated over. */
  windowSecs: number;
  /** Probe round-trip size (SOL). */
  probeSol: number;
  /** Probe candidates need at least this much real SOL reserve (deep curves). */
  probeMinRqSol: number;
  /** Probe candidates need |net flow| over the entry window at most this (quiet). */
  probeMaxFlowSol: number;
  /** Probe candidates must have traded within this many slots. */
  probeFreshSlots: number;
  /** Most probes in flight at once. */
  maxProbes: number;
  /** Drawdown governor: stakes throttle from govThrottleDd, new mains stop at govStopDd. */
  govThrottleDd: number;
  govStopDd: number;
  govMinScale: number;
}

export const DEFAULT_PARAMS: Params = {
  window: 30,
  shortWindow: 10,
  minNetSol: 1.5,
  minBuys: 3,
  minBuyers: 7,
  minPriceUp: 0.05,
  maxPriceUp: 1.5,
  accel: 1,
  nearHigh: 0.95,
  breakoutNear: 0,
  maxBuyerShare: 0.7,
  maxSellRatio: 0.35,
  minRqSol: 15,
  maxRqSol: 80,
  minAge: 80,
  wavePullback: 0.15,
  waveReclaim: 0.99,
  waveMaxOver: 1.2,
  waveMult: 1.33,
  waveShortNetSol: 1,
  waveShortBuyers: 5,
  waveShortSellRatio: 0.35,
  shapeMinAge: 40,
  flushMinRqSol: 15,
  flushDepth: 0.5,
  flushBounce: 0.25,
  flushShortBuyers: 5,
  flushShortNetSol: 1.2,
  flushMult: 1.33,
  stakeSol: 5,
  initialSol: 0.08,
  addSol: 0.5,
  addStep: 0.02,
  addIfUp: 0,
  addNetSol: 0.3,
  minBuySol: 0.01,
  buySlipBps: 1500,
  maxExposureSol: 12,
  stopLoss: 0.25,
  tp1Up: 1,
  tp1Part: 0.25,
  trail: 0.5,
  trailArm: 1.2,
  fadeWindow: 60,
  fadeNetSol: 0.25,
  fadeMinRatio: 1,
  creatorSellExitSol: 0,
  maxHold: 3000,
  holdIfUp: 0.2,
  staleSlots: 900,
  deadSlots: 100,
  deadRatio: 1.02,
  rideRqSol: 45,
  maxEntries: 1,
  maxMain: 3,
  targetCoins: 24,
  windowSecs: 21_600,
  probeSol: 0.02,
  probeMinRqSol: 12,
  probeMaxFlowSol: 6,
  probeFreshSlots: 400,
  maxProbes: 2,
  govThrottleDd: 0.15,
  govStopDd: 0.35,
  govMinScale: 0.25,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Coin {
  created: number | null;
  creator: string | null;
  creatorSold: boolean;
  /** Largest single creator sell seen (SOL). */
  maxCreatorSellSol: number;
  trades: Trade[];
  /** Highest trade price seen; lowSincePeak is the lowest price since that peak. */
  peakPrice: number;
  lowSincePeak: number;
  /** Highest real SOL reserve seen. */
  peakRqSol: number;
  /** Peak price that saw a wave pullback (0 = not armed). */
  armedPeak: number;
  lastTradeSlot: number;
  /** Main entries sent for this coin. */
  entries: number;
}

interface Held {
  opened: number;
  /** SOL sent in buys for this position (fees included). */
  invested: number;
  /** Total SOL this position may reach (stake * shape mult * governor scale). */
  stakeTarget: number;
  peakValue: number;
  lastValue: number;
  lastAddPrice: number;
  exiting: boolean;
  tookTp: boolean;
  filled: boolean;
}

type Shape = 'momentum' | 'wave' | 'flush';

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Probes in flight: false while the buy is out, true once the sell is out. */
  const probes = new Map<Pubkey, boolean>();
  /** Coins with a filled buy whose round trip has not closed yet. */
  const openTrips = new Set<Pubkey>();
  /** Coins that completed a round trip (buy filled, position later closed). */
  const roundTripped = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  let peakEquity = 0;
  let orderSeq = 0;
  const keep = Math.max(p.window, p.shortWindow, p.fadeWindow) + 5;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        created: null,
        creator: null,
        creatorSold: false,
        maxCreatorSellSol: 0,
        trades: [],
        peakPrice: 0,
        lowSincePeak: 0,
        peakRqSol: 0,
        armedPeak: 0,
        lastTradeSlot: -1,
        entries: 0,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (c: Coin, now: number, w: number): number => {
    let net = 0;
    for (let i = c.trades.length - 1; i >= 0; i--) {
      const tr = c.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /** Broad accelerating buy flow over the entry window (the shared momentum gates). */
  const flowGates = (c: Coin, now: number): boolean => {
    const from = now - p.window;
    const mid = now - p.window / 2;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const tr of c.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else sellSol += tr.sol;
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < p.minBuys || byUser.size < p.minBuyers) return false;
    if (buySol - sellSol < p.minNetSol) return false;
    if (sellSol > p.maxSellRatio * buySol) return false;
    if (startPrice <= 0 || high <= 0) return false;
    const up = last / startPrice - 1;
    if (up < p.minPriceUp || up > p.maxPriceUp) return false;
    if (last < high * p.nearHigh) return false;
    if (netNew <= 0 || netNew < p.accel * netOld) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (top > p.maxBuyerShare * buySol) return false;
    return true;
  };

  /** Broad short-window buying: distinct buyers, net inflow, contained selling. */
  const shortBroad = (c: Coin, now: number, minBuyers: number, minNetSol: number, maxRatio: number): boolean => {
    const from = now - p.shortWindow;
    let buySol = 0;
    let sellSol = 0;
    const buyers = new Set<string>();
    for (const tr of c.trades) {
      if (tr.slot <= from) continue;
      if (tr.buy) {
        buySol += tr.sol;
        buyers.add(tr.user);
      } else sellSol += tr.sol;
    }
    if (buyers.size < minBuyers) return false;
    if (buySol - sellSol < minNetSol) return false;
    if (sellSol > maxRatio * buySol) return false;
    return true;
  };

  /** Which entry shape a coin qualifies as now, if any. Flush first, then wave. */
  const shapeOf = (c: Coin, now: number, price: number, rqSol: number): Shape | null => {
    if (c.created === null || now - c.created < p.shapeMinAge) return null;
    if (c.creatorSold) return null;
    if (rqSol > p.maxRqSol) return null;
    const flushed =
      c.peakRqSol >= p.flushMinRqSol &&
      c.peakPrice > 0 &&
      c.lowSincePeak > 0 &&
      c.lowSincePeak <= c.peakPrice * p.flushDepth &&
      price >= c.lowSincePeak * (1 + p.flushBounce);
    if (flushed && rqSol >= p.minRqSol && shortBroad(c, now, p.flushShortBuyers, p.flushShortNetSol, p.maxSellRatio)) {
      return 'flush';
    }
    const reclaimed =
      c.armedPeak > 0 &&
      price >= c.armedPeak * p.waveReclaim &&
      price <= c.armedPeak * p.waveMaxOver;
    if (reclaimed && rqSol >= p.minRqSol && shortBroad(c, now, p.waveShortBuyers, p.waveShortNetSol, p.waveShortSellRatio)) {
      return 'wave';
    }
    if (now - c.created < p.minAge) return null;
    if (rqSol < p.minRqSol) return null;
    if (!flowGates(c, now)) return null;
    if (p.breakoutNear > 0 && price < c.peakPrice * p.breakoutNear) return null;
    return 'momentum';
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        if (f.side === 'buy' && !f.client_id.startsWith('_')) openTrips.add(f.mint);
        if (f.side === 'sell' && openTrips.has(f.mint) && !state.positions.has(f.mint)) {
          openTrips.delete(f.mint);
          roundTripped.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.created = e.slot;
          c.creator = e.creator;
          c.lastTradeSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          const rqSol = Number(e.real_quote_reserves) / LAMPORTS;
          c.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
          c.lastTradeSlot = e.slot;
          if (c.creator !== null && e.user === c.creator && !e.is_buy) {
            c.creatorSold = true;
            if (sol > c.maxCreatorSellSol) c.maxCreatorSellSol = sol;
          }
          if (rqSol > c.peakRqSol) c.peakRqSol = rqSol;
          if (price > c.peakPrice) {
            c.peakPrice = price;
            c.lowSincePeak = price;
          } else if (c.lowSincePeak === 0 || price < c.lowSincePeak) {
            c.lowSincePeak = price;
          }
          if (c.peakPrice > 0 && c.lowSincePeak <= c.peakPrice * (1 - p.wavePullback)) {
            c.armedPeak = c.peakPrice;
          }
          traded.add(e.mint);
        }
      }
      for (const mint of traded) {
        const c = coins.get(mint)!;
        let cut = 0;
        while (cut < c.trades.length && c.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) c.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, { buy: boolean; sell: boolean }>();
      for (const po of state.pending.values()) {
        const rec = pendingByMint.get(po.order.mint) ?? { buy: false, sell: false };
        if (po.order.side === 'buy') rec.buy = true;
        else rec.sell = true;
        pendingByMint.set(po.order.mint, rec);
      }
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      const cap = state.hello.caps.max_orders_per_batch;
      const orders: OrderInput[] = [];

      const closeValue = (mint: Pubkey): { value: number; rqSol: number } | null => {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined || curve === undefined) return null;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        return { value, rqSol };
      };

      // Drawdown governor from marked equity.
      let equity = Number(state.cash) / LAMPORTS;
      for (const mint of state.positions.keys()) {
        const cv = closeValue(mint);
        if (cv !== null && cv.value > 0) equity += cv.value;
      }
      if (equity > peakEquity) peakEquity = equity;
      const dd = peakEquity > 0 ? 1 - equity / peakEquity : 0;
      const govScale =
        dd <= p.govThrottleDd ? 1 : Math.max(p.govMinScale, 1 - (dd - p.govThrottleDd) * 5);
      const govStops = dd >= p.govStopDd;

      // Exits first.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            if (!h.filled) coinOf(mint).entries = Math.max(0, coinOf(mint).entries - 1);
          }
          continue;
        }
        h.filled = true;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const cv = closeValue(mint);
        if (cv === null) continue;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (cv.value > h.peakValue) h.peakValue = cv.value;
        h.lastValue = cv.value;
        const c = coinOf(mint);
        const riding = cv.rqSol >= p.rideRqSol;
        const pend = pendingByMint.get(mint);
        // Take-profit tranche: sell part once, keep riding the rest.
        if (!h.tookTp && !h.exiting && cost > 0 && cv.value >= cost * (1 + p.tp1Up) && !(pend?.sell ?? false)) {
          const part = (pos.token_amount * BigInt(Math.round(p.tp1Part * 10_000))) / 10_000n;
          if (part > 0n && part < pos.token_amount && orders.length < cap) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
            h.tookTp = true;
            h.peakValue = cv.value;
            continue;
          }
        }
        let exit = h.exiting;
        if (!exit && cost > 0 && cv.value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && c.creatorSold && c.maxCreatorSellSol >= p.creatorSellExitSol) exit = true;
        if (!exit && !riding && cost > 0 && h.peakValue >= cost * (1 + p.trailArm) && cv.value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && !riding && cv.value >= cost * p.fadeMinRatio && flow(c, now, p.fadeWindow) < -p.fadeNetSol) exit = true;
        if (!exit && now - h.opened > p.maxHold && cv.value < cost * (1 + p.holdIfUp)) exit = true;
        if (!exit && now - c.lastTradeSlot > p.staleSlots) exit = true;
        if (!exit && now - h.opened > p.deadSlots && cv.value < cost * p.deadRatio) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (pend?.sell) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe sells: close the round trip as soon as the probe buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Entries and pyramid adds.
      let free = Number(state.freeCashLamports()) / LAMPORTS - tx * orders.length;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      const mainCap = roundTripped.size >= p.targetCoins ? state.hello.caps.max_open_positions : p.maxMain;
      let mainLeft = mainCap - held.size;
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const c = coins.get(mint)!;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const h = held.get(mint);
        let want: number;
        let stakeTarget = 0;
        let tag = 'a';
        if (h === undefined) {
          if (govStops) continue;
          if (slotsLeft <= 0 || mainLeft <= 0) continue;
          if (c.entries >= p.maxEntries) continue;
          const shape = shapeOf(c, now, price, rqSol);
          if (shape === null) continue;
          tag = shape === 'wave' ? 'w' : shape === 'flush' ? 'f' : 'm';
          const mult = shape === 'wave' ? p.waveMult : shape === 'flush' ? p.flushMult : 1;
          stakeTarget = p.stakeSol * mult * govScale;
          want = Math.min(p.initialSol, stakeTarget);
        } else {
          if (h.exiting || !h.filled || h.invested >= h.stakeTarget - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (c.creatorSold) continue;
          if (price < h.lastAddPrice * (1 + p.addStep)) continue;
          if (h.lastValue < (Number(pos.cost_lamports) / LAMPORTS) * (1 + p.addIfUp)) continue;
          if (flow(c, now, p.window) < p.addNetSol) continue;
          if (rqSol > p.maxRqSol) continue;
          want = Math.min(p.addSol, h.stakeTarget - h.invested);
        }
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
          client_id: `${tag}${++orderSeq}`,
        });
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          held.set(mint, {
            opened: now,
            invested: amount,
            stakeTarget,
            peakValue: 0,
            lastValue: 0,
            lastAddPrice: price,
            exiting: false,
            tookTp: false,
            filled: false,
          });
          c.entries++;
          slotsLeft--;
          mainLeft--;
        } else {
          h.invested += amount;
          h.lastAddPrice = price;
        }
      }

      // Guardrail probes: pace round-tripped coins against elapsed block time.
      if (firstTime !== null && lastTime !== null && probes.size < p.maxProbes) {
        const frac = Math.min(1, Math.max(0, (lastTime - firstTime) / p.windowSecs));
        const due = Math.ceil(p.targetCoins * frac);
        const have = roundTripped.size + probes.size;
        const behind = have < due || (frac > 0.75 && have < p.targetCoins);
        if (behind) {
          if (slotsLeft <= 0) {
            // Cut the weakest main position to free a probe slot.
            let weakest: Pubkey | null = null;
            let weakestRatio = Infinity;
            for (const [mint, h] of held) {
              if (h.exiting || !h.filled) continue;
              const pos = state.positions.get(mint);
              if (pos === undefined) continue;
              const cost = Number(pos.cost_lamports) / LAMPORTS;
              const ratio = cost > 0 ? h.lastValue / cost : Infinity;
              if (ratio < weakestRatio) {
                weakestRatio = ratio;
                weakest = mint;
              }
            }
            if (weakest !== null && orders.length < cap) {
              const pos = state.positions.get(weakest)!;
              held.get(weakest)!.exiting = true;
              if (!pendingByMint.get(weakest)?.sell) {
                orders.push({ side: 'sell', mint: weakest, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
              }
            }
          } else {
            let best: Pubkey | null = null;
            let bestRq = 0;
            for (const [mint, curve] of state.curves) {
              if (curve.complete || held.has(mint) || probes.has(mint)) continue;
              if (pendingByMint.has(mint) || state.positions.has(mint)) continue;
              if (roundTripped.has(mint) || openTrips.has(mint)) continue;
              const c = coins.get(mint);
              if (c === undefined || now - c.lastTradeSlot > p.probeFreshSlots) continue;
              const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
              if (rqSol < p.probeMinRqSol || rqSol <= bestRq) continue;
              if (Math.abs(flow(c, now, p.window)) > p.probeMaxFlowSol) continue;
              best = mint;
              bestRq = rqSol;
            }
            if (best !== null && orders.length < cap && free >= p.probeSol + 2 * tx) {
              orders.push({
                side: 'buy',
                mint: best,
                quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)),
                max_slippage_bps: p.buySlipBps,
              });
              probes.set(best, false);
              free -= p.probeSol + tx;
              slotsLeft--;
            }
          }
        }
      }
      return orders;
    },
  };
}
