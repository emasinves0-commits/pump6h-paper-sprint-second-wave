// Entrypoint for the pump.fun 6H paper sprint bot.
//
// The grader starts this file directly (`node /bot/main.ts`) and speaks
// agent-fun/replay/v2 over stdin/stdout: one hello, then one batch of chain
// events per slot, then a final done. All of that wire work — parsing,
// state tracking, reply validation — belongs to the vendored shim in
// vendor/makefun-bot.ts, so this file stays deliberately thin: it builds
// the trading strategy with its shipped parameters and hands the strategy's
// callbacks to runBot.
//
// Two rules shape everything below:
//   1. stdout is the protocol channel. Nothing here writes to it except
//      runBot's replies; any diagnostic would go to stderr.
//   2. The bot is graded twice and the two action logs must match byte for
//      byte, so this wiring adds no clock, environment, or randomness of
//      its own and passes every batch to the strategy exactly as received.

import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, Bot, BotState, Done, OrdersResult } from './vendor/makefun-bot.ts';
import {
  createStrategy,
  DEFAULT_PARAMS,
  paramFingerprint,
  paramGroupCounts,
  validateParams,
} from './strategy.ts';

// The strategy is a pure function of the batches it is shown: it keeps its
// own per-coin bookkeeping internally and answers each batch with the
// orders for that slot. Building it once here, with the leader-sized
// revision defaults (5 SOL pyramid stake, adds on 2% steps), keeps a
// single instance alive for the whole replay.
const strategy: Bot = createStrategy(DEFAULT_PARAMS);

// Fail fast if the strategy ever stops honouring the Bot contract. runBot
// would surface a missing onBatch only as a confusing crash on the first
// batch; checking the shape up front turns that into one clear line on
// stderr before any reply is owed. The optional callbacks are checked the
// same way: absent is fine, present-but-not-callable is a wiring bug.
function assertStrategyShape(candidate: Bot): void {
  if (typeof candidate.onBatch !== 'function') {
    throw new Error('strategy contract broken: onBatch must be a function');
  }
  if (candidate.onHello !== undefined && typeof candidate.onHello !== 'function') {
    throw new Error('strategy contract broken: onHello must be a function when present');
  }
  if (candidate.onDone !== undefined && typeof candidate.onDone !== 'function') {
    throw new Error('strategy contract broken: onDone must be a function when present');
  }
}

assertStrategyShape(strategy);

// The shipped parameter set is the strategy's identity: its fingerprint is
// derived from the parameter catalogue in strategy.ts, so any future edit
// to a shipped number changes the fingerprint a run logs. Validating here
// as well as inside createStrategy keeps the failure at the wiring layer,
// before the first batch arrives, with every problem named at once. The
// summary goes to stderr only; stdout stays the protocol channel.
function logParameterSummary(): void {
  const issues = validateParams(DEFAULT_PARAMS);
  if (issues.length > 0) {
    throw new Error(`shipped parameters invalid: ${issues.join('; ')}`);
  }
  const groups = paramGroupCounts()
    .map((g) => `${g.group}=${g.count}`)
    .join(' ');
  console.error(`params: fingerprint=${paramFingerprint(DEFAULT_PARAMS)} ${groups}`);
  console.error(
    `params: stake=${DEFAULT_PARAMS.stakeSol} SOL initial=${DEFAULT_PARAMS.initialSol} SOL ` +
      `add_step=${DEFAULT_PARAMS.addStep} exposure_cap=${DEFAULT_PARAMS.maxExposureSol} SOL ` +
      `governor=${DEFAULT_PARAMS.govThrottleDd}/${DEFAULT_PARAMS.govStopDd}`,
  );
}

logParameterSummary();

// Forward the shim's callbacks to the strategy untouched. Orders come back
// from onBatch exactly as the strategy produced them — no filtering,
// reordering, or resizing happens in this layer, because the strategy
// already sizes against the caps the shim enforces and any edit here would
// silently change the trades being graded.
const bot: Bot = {
  async onHello(state: BotState): Promise<void> {
    // One deterministic line on stderr so a local run shows which terms the
    // harness offered (capital, caps, latency) without touching stdout,
    // where a stray byte would corrupt the reply stream.
    const { hello } = state;
    console.error(
      `hello: protocol=${hello.protocol} capital=${hello.capital.lamports} ` +
        `max_positions=${hello.caps.max_open_positions} ` +
        `max_orders_per_batch=${hello.caps.max_orders_per_batch} ` +
        `latency_slots=${hello.latency_slots} ` +
        `params=${paramFingerprint(DEFAULT_PARAMS)}`,
    );
    await strategy.onHello?.(state);
  },

  onBatch(state: BotState, batch: Batch): OrdersResult {
    return strategy.onBatch(state, batch);
  },

  async onDone(state: BotState, done: Done): Promise<void> {
    await strategy.onDone?.(state, done);
  },
};

// runBot owns the read loop from here: it applies each batch to the state
// before calling onBatch, validates and records the orders that come back,
// and resolves once the harness sends done. A protocol or order error
// rejects this promise; the catch below names the failure on stderr and
// rethrows, so the process still exits as a failure instead of drifting on
// with a broken wire. Swallowing the error and exiting cleanly would fake
// a finished run the harness never saw.
try {
  await runBot(bot);
} catch (error) {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.error(`bot stopped: ${detail}`);
  throw error;
}
