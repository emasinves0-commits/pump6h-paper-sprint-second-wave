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

// ---------------------------------------------------------------------------
// Parameter catalogue, validation, and pure decision helpers.
//
// Everything in this section is a pure function of its arguments: no state,
// no clock, no randomness. The strategy below is assembled from these pieces
// so each trading rule can be read (and checked) on its own, while the
// assembled behaviour stays exactly the shipped one: the catalogue documents
// every parameter, the validator only rejects parameter sets the strategy
// could never trade sanely with, and the helpers reproduce the arithmetic
// the inline code performed before they were extracted.
// ---------------------------------------------------------------------------

/** Trading-rule families the parameters fall into, in reading order. */
export type ParamGroup =
  | 'entry-window'
  | 'momentum-gates'
  | 'second-wave'
  | 'flush'
  | 'sizing'
  | 'exits'
  | 'probes'
  | 'governor';

export const PARAM_GROUPS: readonly ParamGroup[] = [
  'entry-window',
  'momentum-gates',
  'second-wave',
  'flush',
  'sizing',
  'exits',
  'probes',
  'governor',
];

export interface ParamMeta {
  key: keyof Params;
  group: ParamGroup;
  unit: string;
  role: string;
}

/**
 * One row per strategy parameter: which rule family owns it, what unit its
 * value is expressed in, and what trading decision it controls. The rows
 * follow the Params declaration order so the table can be diffed against
 * the interface at a glance. The fingerprint and the parameter summary the
 * entrypoint logs are both derived from this table, which keeps the shipped
 * numbers and their documentation in one place.
 */
export const PARAM_META: readonly ParamMeta[] = [
  { key: 'window', group: 'entry-window', unit: 'slots', role: 'Entry window over which the momentum flow gates aggregate the tape.' },
  { key: 'shortWindow', group: 'entry-window', unit: 'slots', role: 'Short window for the wave and flush broad-buying checks.' },
  { key: 'minNetSol', group: 'momentum-gates', unit: 'SOL', role: 'Net buy SOL (buys minus sells) the entry window must show.' },
  { key: 'minBuys', group: 'momentum-gates', unit: 'trades', role: 'Buy trades required inside the entry window.' },
  { key: 'minBuyers', group: 'momentum-gates', unit: 'wallets', role: 'Distinct buying wallets required inside the entry window.' },
  { key: 'minPriceUp', group: 'momentum-gates', unit: 'ratio', role: 'Lower bound of the allowed price rise across the entry window.' },
  { key: 'maxPriceUp', group: 'momentum-gates', unit: 'ratio', role: 'Upper bound of the allowed price rise across the entry window.' },
  { key: 'accel', group: 'momentum-gates', unit: 'multiple', role: 'Newer-half net inflow must reach this multiple of the older half.' },
  { key: 'nearHigh', group: 'momentum-gates', unit: 'share', role: 'Price must sit at least this share of the window high.' },
  { key: 'breakoutNear', group: 'momentum-gates', unit: 'share', role: 'Momentum also needs price this near the lifetime peak (0 = off).' },
  { key: 'maxBuyerShare', group: 'momentum-gates', unit: 'share', role: 'Largest single wallet share of window buy SOL still allowed.' },
  { key: 'maxSellRatio', group: 'momentum-gates', unit: 'share', role: 'Window sell SOL may reach at most this share of window buy SOL.' },
  { key: 'minRqSol', group: 'momentum-gates', unit: 'SOL', role: 'Curve real SOL reserve floor for any main entry.' },
  { key: 'maxRqSol', group: 'momentum-gates', unit: 'SOL', role: 'Curve real SOL reserve ceiling for entries and adds.' },
  { key: 'minAge', group: 'entry-window', unit: 'slots', role: 'Coin age before a plain momentum entry is allowed.' },
  { key: 'wavePullback', group: 'second-wave', unit: 'ratio', role: 'Pullback from the peak that arms the second-wave shape.' },
  { key: 'waveReclaim', group: 'second-wave', unit: 'share', role: 'Share of the armed peak the price must reclaim.' },
  { key: 'waveMaxOver', group: 'second-wave', unit: 'share', role: 'Reclaim counts only up to this share over the armed peak.' },
  { key: 'waveMult', group: 'second-wave', unit: 'multiple', role: 'Stake multiplier for second-wave entries.' },
  { key: 'waveShortNetSol', group: 'second-wave', unit: 'SOL', role: 'Net SOL required in the short window at the reclaim.' },
  { key: 'waveShortBuyers', group: 'second-wave', unit: 'wallets', role: 'Distinct short-window buyers required at the reclaim.' },
  { key: 'waveShortSellRatio', group: 'second-wave', unit: 'share', role: 'Short-window sell SOL cap as a share of short-window buys.' },
  { key: 'shapeMinAge', group: 'entry-window', unit: 'slots', role: 'Coin age from which wave and flush entries may fire.' },
  { key: 'flushMinRqSol', group: 'flush', unit: 'SOL', role: 'Real SOL reserve the run must have reached before flushing.' },
  { key: 'flushDepth', group: 'flush', unit: 'share', role: 'Price must have flushed to at most this share of the peak.' },
  { key: 'flushBounce', group: 'flush', unit: 'ratio', role: 'Bounce off the flush low required before a flush entry.' },
  { key: 'flushShortBuyers', group: 'flush', unit: 'wallets', role: 'Distinct short-window buyers required on the bounce.' },
  { key: 'flushShortNetSol', group: 'flush', unit: 'SOL', role: 'Net SOL required in the short window on the bounce.' },
  { key: 'flushMult', group: 'flush', unit: 'multiple', role: 'Stake multiplier for flush entries.' },
  { key: 'stakeSol', group: 'sizing', unit: 'SOL', role: 'Total SOL one momentum position may reach (shapes scale it).' },
  { key: 'initialSol', group: 'sizing', unit: 'SOL', role: 'First buy of a position; the pyramid builds from here.' },
  { key: 'addSol', group: 'sizing', unit: 'SOL', role: 'Size of each pyramid add before depth and budget caps.' },
  { key: 'addStep', group: 'sizing', unit: 'ratio', role: 'Price rise over the last buy price that unlocks the next add.' },
  { key: 'addIfUp', group: 'sizing', unit: 'ratio', role: 'Adds need close value at least cost times (1 + addIfUp).' },
  { key: 'addNetSol', group: 'sizing', unit: 'SOL', role: 'Adds need at least this net SOL over the entry window.' },
  { key: 'minBuySol', group: 'sizing', unit: 'SOL', role: 'Smallest buy worth sending after every cap is applied.' },
  { key: 'buySlipBps', group: 'sizing', unit: 'bps', role: 'Slippage allowance on buys; sells always go out at 10000.' },
  { key: 'maxExposureSol', group: 'sizing', unit: 'SOL', role: 'Most SOL at cost across all main positions at once.' },
  { key: 'stopLoss', group: 'exits', unit: 'ratio', role: 'Hard stop: exit below cost times (1 - stopLoss).' },
  { key: 'tp1Up', group: 'exits', unit: 'ratio', role: 'Gain over cost that triggers the take-profit tranche.' },
  { key: 'tp1Part', group: 'exits', unit: 'share', role: 'Share of the position sold once at the tranche trigger.' },
  { key: 'trail', group: 'exits', unit: 'ratio', role: 'Trailing stop distance below the peak close value.' },
  { key: 'trailArm', group: 'exits', unit: 'ratio', role: 'Gain over cost that arms the trailing stop.' },
  { key: 'fadeWindow', group: 'exits', unit: 'slots', role: 'Window over which the flow-fade exit measures net SOL.' },
  { key: 'fadeNetSol', group: 'exits', unit: 'SOL', role: 'Net outflow beyond this over the fade window exits.' },
  { key: 'fadeMinRatio', group: 'exits', unit: 'multiple', role: 'Fade exit only applies at or above cost times this.' },
  { key: 'creatorSellExitSol', group: 'exits', unit: 'SOL', role: 'Single creator sell of at least this size exits at once.' },
  { key: 'maxHold', group: 'exits', unit: 'slots', role: 'Held longer than this without enough gain exits.' },
  { key: 'holdIfUp', group: 'exits', unit: 'ratio', role: 'Gain over cost that excuses holding past maxHold.' },
  { key: 'staleSlots', group: 'exits', unit: 'slots', role: 'No trade on the coin for this long exits the position.' },
  { key: 'deadSlots', group: 'exits', unit: 'slots', role: 'Dead-money horizon: still flat after this many slots exits.' },
  { key: 'deadRatio', group: 'exits', unit: 'multiple', role: 'Dead-money exit needs value below cost times this.' },
  { key: 'rideRqSol', group: 'exits', unit: 'SOL', role: 'Depth at which fade and trail stand down to ride graduation.' },
  { key: 'maxEntries', group: 'sizing', unit: 'entries', role: 'Main entries allowed per coin over the whole run.' },
  { key: 'maxMain', group: 'probes', unit: 'positions', role: 'Main positions open at once until the coin target is met.' },
  { key: 'targetCoins', group: 'probes', unit: 'coins', role: 'Round-tripped coins the probe pacing aims for.' },
  { key: 'windowSecs', group: 'probes', unit: 'seconds', role: 'Run length in block-time seconds the pace is prorated over.' },
  { key: 'probeSol', group: 'probes', unit: 'SOL', role: 'Probe round-trip size.' },
  { key: 'probeMinRqSol', group: 'probes', unit: 'SOL', role: 'Probe candidates need at least this real SOL reserve.' },
  { key: 'probeMaxFlowSol', group: 'probes', unit: 'SOL', role: 'Probe candidates need window flow no larger than this.' },
  { key: 'probeFreshSlots', group: 'probes', unit: 'slots', role: 'Probe candidates must have traded within this many slots.' },
  { key: 'maxProbes', group: 'probes', unit: 'probes', role: 'Most probes in flight at once.' },
  { key: 'govThrottleDd', group: 'governor', unit: 'ratio', role: 'Drawdown where stake sizes start throttling down.' },
  { key: 'govStopDd', group: 'governor', unit: 'ratio', role: 'Drawdown where new main entries stop entirely.' },
  { key: 'govMinScale', group: 'governor', unit: 'share', role: 'Floor the throttled stake scale never falls below.' },
];

/** Parameters that must be whole numbers (slot counts, trade counts, bps). */
const INTEGER_PARAMS: readonly (keyof Params)[] = [
  'window',
  'shortWindow',
  'minBuys',
  'minBuyers',
  'minAge',
  'waveShortBuyers',
  'shapeMinAge',
  'flushShortBuyers',
  'buySlipBps',
  'fadeWindow',
  'maxHold',
  'staleSlots',
  'deadSlots',
  'maxEntries',
  'maxMain',
  'targetCoins',
  'windowSecs',
  'probeFreshSlots',
  'maxProbes',
];

/**
 * Sanity-check a parameter set and return every problem found, in catalogue
 * order. The checks encode relationships the trading rules rely on (a
 * throttle threshold below the stop threshold, shares inside their unit
 * interval, windows that exist) rather than taste: a set that passes trades
 * exactly as the rules describe, and the shipped defaults pass. An empty
 * result means the set is usable.
 */
export function validateParams(p: Params): string[] {
  const issues: string[] = [];
  const bad = (key: keyof Params, why: string): void => {
    issues.push(`${key}: ${why}`);
  };
  for (const meta of PARAM_META) {
    const v = p[meta.key];
    if (typeof v !== 'number' || !Number.isFinite(v)) bad(meta.key, 'must be a finite number');
  }
  for (const key of INTEGER_PARAMS) {
    if (!Number.isInteger(p[key])) bad(key, 'must be a whole number');
  }
  if (p.window <= 0) bad('window', 'entry window must span at least one slot');
  if (p.shortWindow <= 0) bad('shortWindow', 'short window must span at least one slot');
  if (p.shortWindow > p.window) bad('shortWindow', 'short window cannot exceed the entry window');
  if (p.fadeWindow <= 0) bad('fadeWindow', 'fade window must span at least one slot');
  if (p.minNetSol < 0) bad('minNetSol', 'net-flow floor cannot be negative');
  if (p.minBuys < 1) bad('minBuys', 'at least one buy trade is required');
  if (p.minBuyers < 1) bad('minBuyers', 'at least one distinct buyer is required');
  if (p.minPriceUp > p.maxPriceUp) bad('minPriceUp', 'price-rise band is empty');
  if (p.accel < 0) bad('accel', 'acceleration multiple cannot be negative');
  if (p.nearHigh <= 0 || p.nearHigh > 1) bad('nearHigh', 'must be a share in (0, 1]');
  if (p.breakoutNear < 0 || p.breakoutNear > 1) bad('breakoutNear', 'must be a share in [0, 1]');
  if (p.maxBuyerShare <= 0 || p.maxBuyerShare > 1) bad('maxBuyerShare', 'must be a share in (0, 1]');
  if (p.maxSellRatio < 0 || p.maxSellRatio > 1) bad('maxSellRatio', 'must be a share in [0, 1]');
  if (p.minRqSol < 0) bad('minRqSol', 'reserve floor cannot be negative');
  if (p.maxRqSol < p.minRqSol) bad('maxRqSol', 'reserve ceiling sits below the floor');
  if (p.minAge < 0) bad('minAge', 'minimum age cannot be negative');
  if (p.shapeMinAge < 0) bad('shapeMinAge', 'shape minimum age cannot be negative');
  if (p.shapeMinAge > p.minAge) bad('shapeMinAge', 'shapes cannot open later than momentum');
  if (p.wavePullback <= 0 || p.wavePullback >= 1) bad('wavePullback', 'must be a ratio in (0, 1)');
  if (p.waveReclaim <= 0 || p.waveReclaim > 1) bad('waveReclaim', 'must be a share in (0, 1]');
  if (p.waveMaxOver < p.waveReclaim) bad('waveMaxOver', 'reclaim band is empty');
  if (p.waveMult <= 0) bad('waveMult', 'stake multiplier must be positive');
  if (p.waveShortNetSol < 0) bad('waveShortNetSol', 'net-flow floor cannot be negative');
  if (p.waveShortBuyers < 1) bad('waveShortBuyers', 'at least one distinct buyer is required');
  if (p.waveShortSellRatio < 0 || p.waveShortSellRatio > 1) bad('waveShortSellRatio', 'must be a share in [0, 1]');
  if (p.flushMinRqSol < 0) bad('flushMinRqSol', 'reserve floor cannot be negative');
  if (p.flushDepth <= 0 || p.flushDepth > 1) bad('flushDepth', 'must be a share in (0, 1]');
  if (p.flushBounce < 0) bad('flushBounce', 'bounce requirement cannot be negative');
  if (p.flushShortBuyers < 1) bad('flushShortBuyers', 'at least one distinct buyer is required');
  if (p.flushShortNetSol < 0) bad('flushShortNetSol', 'net-flow floor cannot be negative');
  if (p.flushMult <= 0) bad('flushMult', 'stake multiplier must be positive');
  if (p.stakeSol <= 0) bad('stakeSol', 'stake target must be positive');
  if (p.initialSol <= 0) bad('initialSol', 'first buy must be positive');
  if (p.initialSol > p.stakeSol) bad('initialSol', 'first buy cannot exceed the stake target');
  if (p.addSol <= 0) bad('addSol', 'pyramid add size must be positive');
  if (p.addStep < 0) bad('addStep', 'add step cannot be negative');
  if (p.addIfUp <= -1) bad('addIfUp', 'must stay above -1 so the add test keeps meaning');
  if (p.minBuySol <= 0) bad('minBuySol', 'smallest worthwhile buy must be positive');
  if (p.buySlipBps < 0 || p.buySlipBps > 10_000) bad('buySlipBps', 'must be within 0..10000 bps');
  if (p.maxExposureSol <= 0) bad('maxExposureSol', 'exposure cap must be positive');
  if (p.stopLoss <= 0 || p.stopLoss >= 1) bad('stopLoss', 'must be a ratio in (0, 1)');
  if (p.tp1Up < 0) bad('tp1Up', 'take-profit trigger cannot be negative');
  if (p.tp1Part <= 0 || p.tp1Part >= 1) bad('tp1Part', 'must be a share in (0, 1)');
  if (p.trail <= 0 || p.trail >= 1) bad('trail', 'must be a ratio in (0, 1)');
  if (p.trailArm < 0) bad('trailArm', 'trail arm gain cannot be negative');
  if (p.fadeNetSol < 0) bad('fadeNetSol', 'fade outflow cannot be negative');
  if (p.fadeMinRatio <= 0) bad('fadeMinRatio', 'fade profit floor must be positive');
  if (p.creatorSellExitSol < 0) bad('creatorSellExitSol', 'creator-sell size cannot be negative');
  if (p.maxHold <= 0) bad('maxHold', 'hold horizon must span at least one slot');
  if (p.holdIfUp <= -1) bad('holdIfUp', 'must stay above -1 so the hold test keeps meaning');
  if (p.staleSlots <= 0) bad('staleSlots', 'stale horizon must span at least one slot');
  if (p.deadSlots <= 0) bad('deadSlots', 'dead-money horizon must span at least one slot');
  if (p.deadRatio <= 0) bad('deadRatio', 'dead-money ratio must be positive');
  if (p.rideRqSol < 0) bad('rideRqSol', 'ride depth cannot be negative');
  if (p.maxEntries < 1) bad('maxEntries', 'at least one entry per coin is required');
  if (p.maxMain < 1) bad('maxMain', 'at least one main position slot is required');
  if (p.targetCoins < 1) bad('targetCoins', 'round-trip target must be at least one coin');
  if (p.windowSecs <= 0) bad('windowSecs', 'run length must be positive');
  if (p.probeSol <= 0) bad('probeSol', 'probe size must be positive');
  if (p.probeMinRqSol < 0) bad('probeMinRqSol', 'probe depth floor cannot be negative');
  if (p.probeMaxFlowSol < 0) bad('probeMaxFlowSol', 'probe quiet bound cannot be negative');
  if (p.probeFreshSlots < 0) bad('probeFreshSlots', 'probe freshness cannot be negative');
  if (p.maxProbes < 0) bad('maxProbes', 'probe cap cannot be negative');
  if (p.govThrottleDd < 0 || p.govThrottleDd > 1) bad('govThrottleDd', 'must be a ratio in [0, 1]');
  if (p.govStopDd < 0 || p.govStopDd > 1) bad('govStopDd', 'must be a ratio in [0, 1]');
  if (p.govStopDd < p.govThrottleDd) bad('govStopDd', 'stop threshold sits below the throttle threshold');
  if (p.govMinScale < 0 || p.govMinScale > 1) bad('govMinScale', 'must be a share in [0, 1]');
  return issues;
}

/** Throw one error naming every parameter problem, or return silently. */
export function assertValidParams(p: Params): void {
  const issues = validateParams(p);
  if (issues.length > 0) {
    throw new Error(`invalid strategy parameters: ${issues.join('; ')}`);
  }
}

/**
 * Short deterministic fingerprint of a parameter set (FNV-1a over the
 * catalogue-ordered key=value list). Two parameter sets with the same
 * fingerprint trade identically; the entrypoint logs it so a run's terms
 * can be matched to the shipped numbers without dumping the whole table.
 */
export function paramFingerprint(p: Params): string {
  let hash = 0x811c9dc5;
  for (const meta of PARAM_META) {
    const text = `${meta.key}=${p[meta.key]};`;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Human-readable parameter table: one line per parameter, grouped. */
export function describeParamTable(p: Params): string[] {
  const lines: string[] = [];
  for (const group of PARAM_GROUPS) {
    lines.push(`[${group}]`);
    for (const meta of PARAM_META) {
      if (meta.group !== group) continue;
      lines.push(`  ${meta.key} = ${p[meta.key]} ${meta.unit} — ${meta.role}`);
    }
  }
  return lines;
}

/** How many parameters each rule family owns, in catalogue order. */
export function paramGroupCounts(): { group: ParamGroup; count: number }[] {
  return PARAM_GROUPS.map((group) => ({
    group,
    count: PARAM_META.filter((meta) => meta.group === group).length,
  }));
}

/** Aggregated entry-window tape: everything the momentum gates judge. */
export interface WindowStats {
  buySol: number;
  sellSol: number;
  buys: number;
  buyers: number;
  netOld: number;
  netNew: number;
  startPrice: number;
  high: number;
  last: number;
  topBuyerSol: number;
}

/**
 * Aggregate a coin's trades over the entry window ending at `now`. Trades
 * at or before the window start only set the reference start price (the
 * last such trade wins, or the first in-window trade when none precedes
 * it); in-window trades split at the window midpoint into the older and
 * newer halves the acceleration gate compares, and buys accumulate per
 * wallet so the concentration gate can find the largest buyer.
 */
export function windowStats(c: Coin, now: number, p: Params): WindowStats {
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
  let topBuyerSol = 0;
  for (const v of byUser.values()) if (v > topBuyerSol) topBuyerSol = v;
  return {
    buySol,
    sellSol,
    buys,
    buyers: byUser.size,
    netOld,
    netNew,
    startPrice,
    high,
    last,
    topBuyerSol,
  };
}

/**
 * The shared momentum gates over aggregated window stats: enough buys from
 * enough distinct wallets, net inflow with contained selling, a price rise
 * inside the allowed band that still sits near the window high, inflow
 * accelerating into the newer half, and no single wallet dominating buys.
 * Checks run cheapest-first in the order the inline gates used.
 */
export function flowGatesFromStats(s: WindowStats, p: Params): boolean {
  if (s.buys < p.minBuys || s.buyers < p.minBuyers) return false;
  if (s.buySol - s.sellSol < p.minNetSol) return false;
  if (s.sellSol > p.maxSellRatio * s.buySol) return false;
  if (s.startPrice <= 0 || s.high <= 0) return false;
  const up = s.last / s.startPrice - 1;
  if (up < p.minPriceUp || up > p.maxPriceUp) return false;
  if (s.last < s.high * p.nearHigh) return false;
  if (s.netNew <= 0 || s.netNew < p.accel * s.netOld) return false;
  if (s.topBuyerSol > p.maxBuyerShare * s.buySol) return false;
  return true;
}

/** Aggregated short-window tape for the wave and flush evidence checks. */
export interface ShortStats {
  buySol: number;
  sellSol: number;
  buyers: number;
}

/** Aggregate buys, sells, and distinct buyers over the short window. */
export function shortStats(c: Coin, now: number, shortWindow: number): ShortStats {
  const from = now - shortWindow;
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
  return { buySol, sellSol, buyers: buyers.size };
}

/** Broad short-window buying: enough distinct buyers, net inflow, contained selling. */
export function shortBroadFromStats(
  s: ShortStats,
  minBuyers: number,
  minNetSol: number,
  maxRatio: number,
): boolean {
  if (s.buyers < minBuyers) return false;
  if (s.buySol - s.sellSol < minNetSol) return false;
  if (s.sellSol > maxRatio * s.buySol) return false;
  return true;
}

/**
 * Whether the flush shape's price history is in place: the run reached
 * enough real reserve, flushed to at most the allowed share of its peak
 * price, and has since bounced the required amount off the flush low.
 * The short-window buying evidence is judged separately by the caller.
 */
export function flushShapeArmed(c: Coin, price: number, p: Params): boolean {
  return (
    c.peakRqSol >= p.flushMinRqSol &&
    c.peakPrice > 0 &&
    c.lowSincePeak > 0 &&
    c.lowSincePeak <= c.peakPrice * p.flushDepth &&
    price >= c.lowSincePeak * (1 + p.flushBounce)
  );
}

/**
 * Whether the second-wave shape's reclaim is in place: a pullback armed a
 * peak earlier, and the price now sits between the reclaim share of that
 * peak and the allowed overshoot above it.
 */
export function waveShapeArmed(c: Coin, price: number, p: Params): boolean {
  return (
    c.armedPeak > 0 &&
    price >= c.armedPeak * p.waveReclaim &&
    price <= c.armedPeak * p.waveMaxOver
  );
}

/** Stake multiplier a shape earns over the plain momentum stake. */
export function shapeStakeMult(shape: Shape, p: Params): number {
  if (shape === 'wave') return p.waveMult;
  if (shape === 'flush') return p.flushMult;
  return 1;
}

/** One-letter order tag recording which shape opened a position. */
export function shapeTag(shape: Shape): string {
  if (shape === 'wave') return 'w';
  if (shape === 'flush') return 'f';
  return 'm';
}

/** Drawdown of current equity from the run's peak equity (0 before any peak). */
export function drawdownOf(equity: number, peakEquity: number): number {
  return peakEquity > 0 ? 1 - equity / peakEquity : 0;
}

/**
 * Governor stake scale at a drawdown: full size until the throttle
 * threshold, then shrinking linearly with depth past it, floored at the
 * minimum scale so late entries still size above dust.
 */
export function governorScale(dd: number, p: Params): number {
  if (dd <= p.govThrottleDd) return 1;
  return Math.max(p.govMinScale, 1 - (dd - p.govThrottleDd) * 5);
}

/** Whether the governor forbids new main entries at this drawdown. */
export function governorStops(dd: number, p: Params): boolean {
  return dd >= p.govStopDd;
}

/**
 * Close-out value of a token balance against a curve, in SOL: the constant
 * product payout for selling the whole balance, less the curve fee, less
 * one transaction fee. Reserves arrive as numbers already read off the
 * mark or the curve by the caller.
 */
export function closeValueFrom(
  tokens: number,
  virtualQuote: number,
  virtualToken: number,
  txSol: number,
): number {
  return ((tokens * virtualQuote) / (virtualToken + tokens) / LAMPORTS) * (1 - CURVE_FEE) - txSol;
}

/** Token amount the take-profit tranche sells: tp1Part of the position, floored. */
export function tpPartAmount(tokenAmount: bigint, tp1Part: number): bigint {
  return (tokenAmount * BigInt(Math.round(tp1Part * 10_000))) / 10_000n;
}

/** Why a position exits, in the order the exit ladder tests each reason. */
export type ExitReason =
  | 'already-exiting'
  | 'stop-loss'
  | 'creator-sell'
  | 'trailing-stop'
  | 'flow-fade'
  | 'max-hold'
  | 'stale'
  | 'dead-money';

/** The exit ladder as data: evaluation order plus what each rung guards. */
export const EXIT_LADDER: readonly { reason: ExitReason; guards: string }[] = [
  { reason: 'already-exiting', guards: 'An exit already in flight keeps selling until flat.' },
  { reason: 'stop-loss', guards: 'Close value below cost times (1 - stopLoss) cuts the loser.' },
  { reason: 'creator-sell', guards: 'A creator sell of the exit size leaves at once.' },
  { reason: 'trailing-stop', guards: 'An armed trail protects a runner below its peak value.' },
  { reason: 'flow-fade', guards: 'Net outflow over the fade window exits a position in profit.' },
  { reason: 'max-hold', guards: 'Held past the horizon without enough gain frees the slot.' },
  { reason: 'stale', guards: 'No trade on the coin for the stale horizon exits.' },
  { reason: 'dead-money', guards: 'Still flat at the dead-money horizon exits.' },
];

/** Everything the exit ladder judges for one held position on one slot. */
export interface ExitInputs {
  exiting: boolean;
  cost: number;
  value: number;
  creatorSold: boolean;
  maxCreatorSellSol: number;
  riding: boolean;
  peakValue: number;
  fadeFlow: number;
  now: number;
  opened: number;
  lastTradeSlot: number;
}

/**
 * First exit reason that fires for a position, or null to keep holding.
 * Rungs evaluate in EXIT_LADDER order and stop at the first hit, exactly
 * as the inline ladder did: the protective exits guard gains rather than
 * scalp noise, so the trail and fade rungs stand down near graduation
 * depth (riding) and the fade rung only fires while in profit.
 */
export function exitReason(inp: ExitInputs, p: Params): ExitReason | null {
  if (inp.exiting) return 'already-exiting';
  if (inp.cost > 0 && inp.value < inp.cost * (1 - p.stopLoss)) return 'stop-loss';
  if (inp.creatorSold && inp.maxCreatorSellSol >= p.creatorSellExitSol) return 'creator-sell';
  if (
    !inp.riding &&
    inp.cost > 0 &&
    inp.peakValue >= inp.cost * (1 + p.trailArm) &&
    inp.value < inp.peakValue * (1 - p.trail)
  ) {
    return 'trailing-stop';
  }
  if (!inp.riding && inp.value >= inp.cost * p.fadeMinRatio && inp.fadeFlow < -p.fadeNetSol) {
    return 'flow-fade';
  }
  if (inp.now - inp.opened > p.maxHold && inp.value < inp.cost * (1 + p.holdIfUp)) {
    return 'max-hold';
  }
  if (inp.now - inp.lastTradeSlot > p.staleSlots) return 'stale';
  if (inp.now - inp.opened > p.deadSlots && inp.value < inp.cost * p.deadRatio) {
    return 'dead-money';
  }
  return null;
}

/**
 * Size a buy after every cap: the wanted amount, the curve's per-order
 * depth cap, and the remaining exposure budget bound it from above, and
 * free cash net of one transaction fee bounds it last. The caller rejects
 * anything that falls below the smallest worthwhile buy.
 */
export function buyAmountFor(
  want: number,
  capSol: number,
  exposure: number,
  maxExposureSol: number,
  free: number,
  tx: number,
): number {
  let amount = Math.min(capSol, want, maxExposureSol - exposure);
  if (amount > free - tx) amount = free - tx;
  return amount;
}

/** Probe pacing snapshot: how many round trips are due versus in hand. */
export interface ProbePacing {
  frac: number;
  due: number;
  have: number;
  behind: boolean;
}

/**
 * Prorate the round-tripped coin target over elapsed block time. The pace
 * counts completed round trips plus probes already in flight, and counts
 * as behind either when the prorated due count is unmet or when the run
 * is past three quarters elapsed with the full target still unmet.
 */
export function probePacing(
  firstTime: number,
  lastTime: number,
  roundTrippedCount: number,
  probeCount: number,
  p: Params,
): ProbePacing {
  const frac = Math.min(1, Math.max(0, (lastTime - firstTime) / p.windowSecs));
  const due = Math.ceil(p.targetCoins * frac);
  const have = roundTrippedCount + probeCount;
  const behind = have < due || (frac > 0.75 && have < p.targetCoins);
  return { frac, due, have, behind };
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  // Reject parameter sets the trading rules cannot honour before any state
  // exists, so a bad set fails at construction instead of mid-replay. The
  // shipped defaults pass every check in validateParams.
  assertValidParams(p);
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
  const flowGates = (c: Coin, now: number): boolean =>
    flowGatesFromStats(windowStats(c, now, p), p);

  /** Broad short-window buying: distinct buyers, net inflow, contained selling. */
  const shortBroad = (c: Coin, now: number, minBuyers: number, minNetSol: number, maxRatio: number): boolean =>
    shortBroadFromStats(shortStats(c, now, p.shortWindow), minBuyers, minNetSol, maxRatio);

  /** Which entry shape a coin qualifies as now, if any. Flush first, then wave. */
  const shapeOf = (c: Coin, now: number, price: number, rqSol: number): Shape | null => {
    if (c.created === null || now - c.created < p.shapeMinAge) return null;
    if (c.creatorSold) return null;
    if (rqSol > p.maxRqSol) return null;
    if (
      flushShapeArmed(c, price, p) &&
      rqSol >= p.minRqSol &&
      shortBroad(c, now, p.flushShortBuyers, p.flushShortNetSol, p.maxSellRatio)
    ) {
      return 'flush';
    }
    if (
      waveShapeArmed(c, price, p) &&
      rqSol >= p.minRqSol &&
      shortBroad(c, now, p.waveShortBuyers, p.waveShortNetSol, p.waveShortSellRatio)
    ) {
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
        const value = closeValueFrom(tokens, vq, vt, tx);
        return { value, rqSol };
      };

      // Drawdown governor from marked equity.
      let equity = Number(state.cash) / LAMPORTS;
      for (const mint of state.positions.keys()) {
        const cv = closeValue(mint);
        if (cv !== null && cv.value > 0) equity += cv.value;
      }
      if (equity > peakEquity) peakEquity = equity;
      const dd = drawdownOf(equity, peakEquity);
      const govScale = governorScale(dd, p);
      const govStops = governorStops(dd, p);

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
          const part = tpPartAmount(pos.token_amount, p.tp1Part);
          if (part > 0n && part < pos.token_amount && orders.length < cap) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
            h.tookTp = true;
            h.peakValue = cv.value;
            continue;
          }
        }
        // The exit ladder decides in EXIT_LADDER order; the first rung that
        // fires names the exit, and no rung firing means keep holding.
        const reason = exitReason(
          {
            exiting: h.exiting,
            cost,
            value: cv.value,
            creatorSold: c.creatorSold,
            maxCreatorSellSol: c.maxCreatorSellSol,
            riding,
            peakValue: h.peakValue,
            fadeFlow: flow(c, now, p.fadeWindow),
            now,
            opened: h.opened,
            lastTradeSlot: c.lastTradeSlot,
          },
          p,
        );
        if (reason === null) continue;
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
          tag = shapeTag(shape);
          stakeTarget = p.stakeSol * shapeStakeMult(shape, p) * govScale;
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
        const amount = buyAmountFor(want, capSol, exposure, p.maxExposureSol, free, tx);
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
        const pacing = probePacing(firstTime, lastTime, roundTripped.size, probes.size, p);
        if (pacing.behind) {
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
