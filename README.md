# Leader-Sized One-Shot Pyramid — 5 SOL stake, 2% adds, rides graduations

A deterministic paper-trading bot for the make.fun pump.fun 6H replay
sprint: 10 SOL of paper money, ranked by net PnL after every fee.
Every coin gets exactly one entry per run — a 7-window sweep showed
re-entries after an exit were pure fee bleed, so the fee budget goes
to first shots and pyramid adds inside the position. The dev board
showed the paying rides were held too small, so the stake target is
5 SOL pyramided in 2% steps under a 12 SOL exposure cap, with a
drawdown governor that throttles from 15% and stops new entries at
35% — the band the board's leaders trade through.

[![make.fun competition](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/emasinves0-commits/pump6h-paper-sprint-second-wave/rank.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/emasinves0-commits/pump6h-paper-sprint-second-wave/reward.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

Competition: https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e

## Strategy

Every coin's tape is watched from its CreateEvent, but nothing is bought
in a coin's first 40 slots — launch spikes that young are mostly bundle
flow that dumps on the next buyer. After that, a coin is bought only
when its recent tape shows broad, accelerating buy flow — several
distinct buyers, no single wallet dominating, net SOL flowing in faster
in the newer half of the window — and its creator has not sold. Three
entry shapes are taken: fresh momentum near the window high; the second
wave (a coin that ran, pulled back at least 15% from its peak, then
reclaimed that peak on broad fresh inflow); and the flush (a run that
reached at least 15 SOL of real reserve, flushed to at most 50% of its
peak price, then bounced at least 25% off the flush low on broad
short-window buying — the bundle has left and the cap table is surging
back). Wave and flush entries carry a 1.33x stake multiplier. Buys start
at 0.08 SOL and pyramid on every 2% step up from the last buy's price
while window flow stays positive, sized by the curve's real SOL depth,
under a 12 SOL exposure cap across all main positions.

Exits are built to ride graduations: a hard stop against cost, a
quarter-position take-profit at +100%, a wide 50% trailing stop armed
at +120%, a flow-fade exit that only fires while the position is in
profit, an instant exit when the creator sells, and a dead-money exit
at 100 slots. Near graduation depth (45 SOL of real reserve) the fade
and trail exits stand down so a completing curve is ridden to its
close. A drawdown governor throttles stake sizes from 15% drawdown
and stops new main entries at 35%. Cheap guardrail probes on deep,
quiet curves keep the round-tripped coin count above the minimum
bar — main entries are capped at three open positions until 24 coins
have round tripped, and the weakest position is cut to free a probe
slot if the pace falls behind.

The bot is a pure function of the replay batches: no clock, no
randomness, no network. Two runs over the same data emit byte-identical
orders.

## Parameters

Every trading number lives in `DEFAULT_PARAMS` in `strategy.ts`, next
to a catalogue (`PARAM_META`) that documents each parameter's rule
family, unit, and role: entry-window timing, the momentum flow gates
(30-slot window, at least 7 distinct buyers, no wallet above 70% of
window buy SOL, at least 15 SOL of real reserve), the second-wave and
flush shape thresholds, position sizing (5 SOL stake target, 0.08 SOL
first buy, 2% pyramid steps, 12 SOL exposure cap), the exit ladder,
probe pacing, and the drawdown governor (throttle from 15%, stop at
35%). `validateParams` rejects parameter sets the rules cannot honour
before a run starts, and the entrypoint logs a short fingerprint of
the shipped set on stderr so any run can be matched to these numbers.

## Layout

- `main.ts` — entrypoint the grader runs (`node /bot/main.ts`)
- `strategy.ts` — the trading strategy, its parameter catalogue, and
  the pure decision helpers (window stats, exit ladder, governor,
  sizing, probe pacing) the strategy is assembled from
- `vendor/makefun-bot.ts` — the kit's replay protocol shim, vendored as-is

Paper money only; no real funds are traded.
