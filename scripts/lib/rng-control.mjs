/**
 * Node-side access to the RNG controller.
 *
 * The engine itself lives in `scripts/server/rng-command.js`, because that is
 * the copy the server loads. This module is the ESM face of the same file: it
 * teaches this process's `BattleStream` the `>rng` verb, turns a typed
 * `<outcome> <subject> [move] [target]` into the input-log line that arms it,
 * and replays a controlled log headlessly to read the accounting back.
 *
 * `install`, `traceOn`, `markDraws`, `atLine` and `keepTargets` are re-exported for
 * `reconstruct.mjs`, which addresses the same interceptor by draw ordinal
 * instead of by rule. Importing this module anywhere in a Node process is what
 * teaches `>rng` to every `BattleStream` in it.
 *
 * Interceptor state lives on `battle.__rng` in whichever process owns the
 * `Battle`. In a live room that is the main server process and `/rng` reads it
 * directly; here the battle is in this process, so `snapshot()` does.
 */

import { createRequire } from 'module';

import { inputLogLines, truncateAtTurn, trimPins, freshSeed } from './truncate.mjs';

const require = createRequire(import.meta.url);
const { BattleStream } = require('pokemon-showdown');
const engine = require('../server/rng-command.js');

engine.teachStream(BattleStream);

export const { OUTCOME_WORDS, snapshot, install, traceOn, markDraws, atLine, keepTargets } = engine;

export { freshSeed };

/**
 * What `ask` answers with another generator in the battle's hands. A controlled battle takes one
 * that is assigned to it for a reseed: it pins that generator's draws and counts them, so that
 * every later pin lands on the wrong draw.
 */
export function withDice(battle, prng, ask) {
  const holder = battle.__rng || battle, own = holder.prng;
  holder.prng = prng;
  try { return ask(); } finally { holder.prng = own; }
}

/**
 * Splits `<outcome> <subject> [move] [target]` and validates the outcome word.
 * The Pokemon are resolved inside the battle, where the teams are.
 */
export function parseSpec(text) {
  const parts = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { error: 'name an outcome, e.g. crit' };
  const outcome = parts[0].toLowerCase();
  if (!engine.outcomeSpec(outcome)) {
    return { error: `"${parts[0]}" is not an outcome. Try: ${OUTCOME_WORDS.join(' ')}` };
  }
  return {
    outcome,
    subject: parts.length > 1 ? parts[1] : 'any',
    move: parts.length > 2 && parts[2] !== '-' ? parts[2].toLowerCase().replace(/[^a-z0-9]/g, '') : '',
    target: parts.length > 3 && parts[3] !== '-' ? parts[3] : '',
  };
}

/** The input-log line that arms one rule. */
export function armLine(spec) {
  return `>rng ${engine.forceLine(spec)}`;
}

/**
 * Splits a recorded input log into the header, the choices made before `turn`,
 * and the choices made from `turn` on.
 *
 * The split point comes from `truncateAtTurn`, which replays the log one line at
 * a time rather than counting - a faint replacement adds an extra `>pN switch`
 * mid-turn, so index arithmetic cuts in the wrong place.
 *
 * The header is trimmed the same way the cut was: a reconstructed recording
 * carries its dice as `>rng at` pins, and the ones belonging to turns after the
 * branch point would otherwise fire on the reseeded run and be read as the
 * substitution under test.
 */
async function splitAtTurn(raw, turn) {
  const cut = await truncateAtTurn(raw, turn, { reseed: false });
  const lines = inputLogLines(raw);
  const firstChoice = lines.findIndex(l => /^>p[1-4] /.test(l));
  const headerEnd = firstChoice < 0 ? lines.length : firstChoice;
  const choices = lines.slice(headerEnd);
  return {
    header: trimPins(lines.slice(0, headerEnd), cut.drawsKept),
    before: trimPins(choices.slice(0, cut.kept), cut.drawsKept),
    after: choices.slice(cut.kept),
    cut,
  };
}

/**
 * Two input logs that differ only in the armed rules.
 *
 * Both carry the same `>reseed`, so both roll the same fresh stream from the
 * branch point and any divergence between them is the substitution and nothing
 * else. The arms sit *before* the reseed on purpose: `>reseed` replaces the
 * generator object (`sim/battle.ts:361`), so if the accessor on `battle.prng` is
 * not doing its job, the controlled log forces nothing and says so instead of
 * quietly matching the baseline.
 *
 * @param raw    a recorded `inputLog`
 * @param turn   the turn to arm at - the rules are in place before it resolves
 * @param specs  `<outcome> <subject> [move] [target]` strings
 * @returns { baseline, controlled, seed, turn, arms }
 */
export async function buildControlled(raw, turn, specs, { seed = null } = {}) {
  const use = seed || freshSeed();
  const { header, before, after, cut } = await splitAtTurn(raw, turn);

  const arms = [];
  for (const text of specs) {
    const spec = parseSpec(text);
    if (spec.error) throw new Error(`--force "${text}": ${spec.error}`);
    arms.push({ text, spec, line: armLine(spec) });
  }

  const reseed = `>reseed ${use}`;
  const join = lines => `${lines.join('\n')}\n`;

  return {
    baseline: join([...header, ...before, reseed, ...after]),
    controlled: join([...header, ...before, ...arms.map(a => a.line), reseed, ...after]),
    seed: use,
    turn: cut.turn,
    arms,
  };
}

/**
 * Replays an input log in this process and reports what came out.
 * `rng` is null when the log arms nothing. `onStart` can observe the battle
 * before the stream writes the players and their choices. A continuation can
 * stop at the first rejection when changing the dice makes a choice stale.
 */
export async function replayControlled(inputLog, { onStart, stopAtRejection = false } = {}) {
  const stream = new BattleStream({ keepAlive: true });
  const errors = [];
  const pushMessage = stream.pushMessage;
  stream.pushMessage = function (type, data) {
    errors.push(...data.split('\n').filter(line => line.startsWith('|error|')));
    return pushMessage.call(this, type, data);
  };
  const drain = (async () => { for await (const chunk of stream) void chunk; })();

  const start = onStart && /^>start .*/m.exec(inputLog);
  const end = start ? start.index + start[0].length : 0;
  if (start) {
    await stream.write(inputLog.slice(0, end));
    if (stream.battle) onStart(stream.battle);
  }
  const remaining = inputLog.slice(end);
  let rejected = null;
  if (stopAtRejection) {
    for (const line of remaining.split('\n')) {
      await stream.write(line);
      if (errors.length) {
        rejected = line;
        break;
      }
    }
  } else {
    await stream.write(remaining);
  }
  const battle = stream.battle;
  if (!battle) throw new Error('no battle - the input log is malformed');

  const result = {
    debugLog: battle.getDebugLog(),
    inputLog: battle.inputLog.join('\n'),
    ended: battle.ended,
    turns: battle.turn,
    rng: battle.__rng ? snapshot(battle) : null,
    errors,
    rejected,
  };

  await stream.writeEnd();
  await drain;

  return result;
}

/**
 * `CLEAN` / `TRUNCATED` / `REJECTED`, the three ways a branch can end.
 */
export function verdict(run) {
  if (run.errors.length) return 'REJECTED';
  return run.ended ? 'CLEAN' : 'TRUNCATED';
}
