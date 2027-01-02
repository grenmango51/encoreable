/**
 * Turn an observed protocol log plus both teams into a replayable input log.
 *
 * A replay records *executions*, never decisions: no seed, no choices, and the
 * opponent's HP only as a Champions percentage. This rebuilds the missing input
 * log by replaying the battle forward one turn at a time and checking its own
 * work as it goes.
 *
 *   1. the simulator says what choice it wants and what is legal
 *      (`side.activeRequest`). We only answer "which of the
 *      offered options did the player pick", and the observed log says.
 *   2. the turn is written, and the protocol lines it emitted are compared - in
 *      the same channel the observation came from - against the observed ones.
 *   3. on a mismatch the turn's random draws are settled one at a time, in the
 *      order the simulator consumed them, each against the observed lines. A
 *      draw is only ever moved to another value it could have produced anyway.
 *   4. on exhaustion, back up a turn and redraw: a sampled HP can make the next
 *      turn's observation unreachable.
 *
 * Nothing here computes damage, accuracy, turn order or HP. The reconstruction
 * decides which choice to write and which face of a die to keep; the Stat Point
 * inference (`inference/`) decides which spreads survive, and asks the
 * simulator every question that takes.
 *
 * Searching for a seed that reproduces a whole turn at once costs the *product*
 * of every random event in it, so seed search is never used. Settling draws one
 * at a time costs their sum.
 * `>editbattle hp` stays rejected: it writes an HP no roll can produce, a log
 * inconsistent with its own seed.
 */

import os from 'os';
import { createRequire } from 'module';
import { Worker, isMainThread, parentPort, workerData } from 'worker_threads';

import { announcedMove, battleLines, beatUpOff, CALLED_BACK, curedInOrder, firstDivergence, heldBefore, heldHit, illusionStays, maskTimestamps, permutations, publishedAbilities, unmaskIllusion } from './protocol.mjs';
import { expandedFormat } from './formats.mjs';
import { install, traceOn, markDraws, atLine, keepTargets } from './rng-control.mjs';
import { count, eventsNow } from './inference/census.mjs';
import { shownAbilities } from './inference/usage.mjs';
import { broughtForward, hpAt, poweredBase, trainingFor } from './replay-teams.mjs';
import { delayedOrder, delayedTarget } from './older-logs.mjs';
import { printAsBefore } from './historical-printing.mjs';

export { heldHit };

const require = createRequire(import.meta.url);
const { Battle, BattleStream, Dex, Pokemon, Side, Teams, toID } = require('pokemon-showdown');
// Not re-exported by `sim/index.ts`. This is the sim's
// own resolver for the secret/public split, so no percentage arithmetic of ours
// exists anywhere in this project.
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');

/** Move targets the chooser must name explicitly (sim/battle-actions.ts:3). */
export const CHOOSABLE_TARGETS = new Set(['normal', 'any', 'adjacentFoe', 'adjacentAlly', 'adjacentAllyOrSelf']);

/** Lines that start another action: a hit's own HP line always comes before them. */
export const ACTION_START = new Set(['move', 'cant', 'switch', 'drag', 'replace', 'upkeep', 'turn']);

/**
 * Pre-turn protocol lines allowed to differ without failing the reconstruction.
 *
 * A Bo3 replay says `|tier|... (Bo3)` and publishes `|showteam|` lines that a
 * plain single game never emits; a ladder game says `|rated|`, which decides
 * nothing in the battle. Names, avatars and teams are read directly.
 *
 * Everything substantive is still compared: `|poke|`, `|teamsize|`, `|start`,
 * the lead `|switch|` lines and `|turn|1`.
 */
export const SOFT_PRETURN = new Set(['tier', 'rated', 'rule', 'showteam', 'teampreview']);

// --------------------------------------------------------------- log utilities

export const identName = ident => String(ident || '').split(': ').slice(1).join(': ');
export const identSide = ident => String(ident || '').slice(0, 2);
export const identSlot = ident => 'abc'.indexOf(String(ident || '')[2]);

export const checksChoice = move => String(move.onTry).includes('.queue.willMove(');
export const setsIllusion = (dex, ability) => /\.illusion\s*=/.test(String(dex.abilities.get(ability).onBeforeSwitchIn || ''));
export const couldDisguise = (dex, set) => setsIllusion(dex, set.ability)
  || (set.boxes?.ability === 'assumed' && shownAbilities(dex, set.species).some(a => setsIllusion(dex, a)));

/**
 * A quick check before trying the supplied teams in the simulator. The log
 * may still be showing a teammate's name. Leave ambiguous entries for replay.
 */
export function suppliedHpProblems(formatid, packed, side, maxima) {
  if (!maxima.size) return [];
  const team = Teams.unpack(packed);
  const dex = Dex.forFormat(formatid);
  if (team.some(set => couldDisguise(dex, set))) return [];
  const keys = team.map(set => `${side} ${set.name || set.species}`);
  const battle = new Battle({ formatid, p1: { name: side, team: packed } });
  const problems = [];
  try {
    for (const [i, key] of keys.entries()) {
      if (!maxima.has(key) || keys.indexOf(key) !== keys.lastIndexOf(key)) continue;
      const mine = battle.p1.pokemon[i].maxhp;
      if (mine !== maxima.get(key)) {
        problems.push(`${side} ${team[i].species || team[i].name}: log says max HP ${maxima.get(key)}, supplied spread gives ${mine}`);
      }
    }
  } finally { battle.destroy(); }
  return problems;
}

/** Tags on a protocol line, as `{ from: 'lockedmove', spread: 'p1a,p1b', ... }`. */
export function tagsOf(line) {
  const tags = {};
  for (const part of line.split('|').slice(1)) {
    const m = /^\[([a-z]+)\]\s*(.*)$/.exec(part.trim());
    if (m) tags[m[1]] = m[2];
  }
  return tags;
}

/**
 * Split an observed log into one segment per turn.
 *
 * Segment 0 is everything up to and including `|turn|1`; segment k is turn k's
 * lines up to and including `|turn|k+1`. A segment therefore ends with the line
 * that opens the next turn, which makes "did this turn end the way it really
 * did" a single string comparison.
 */
export function splitTurns(lines) {
  const segments = [[]];
  for (const line of lines) {
    segments[segments.length - 1].push(line);
    if (/^\|turn\|\d+/.test(line)) segments.push([]);
  }
  if (!segments[segments.length - 1].length) segments.pop();
  return segments;
}

const looseStart = line => /^\|-start\|[^|]+\|ability: [^|]+\|\[unplaced\]$/.test(line);

// An inserted release or restart can trade places with a heal, and a
// preparation with a thaw. Both lines still have to match in full.
function placeInsertions(want, got) {
  let placed = want;
  for (let i = 1; i < want.length; i++) {
    const byHeal = want[i].endsWith('|[partiallytrapped]|[silent]|[unplaced]') || looseStart(want[i]);
    if (!byHeal && !want[i].endsWith('|frz|[msg]|[unplaced]')) continue;
    if (placed === want) placed = want.slice();
    const end = want[i].slice(0, -'|[unplaced]'.length);
    placed[i] = end;
    const before = want[i - 1];
    if (got[i - 1] === end && (byHeal ? before.startsWith('|-heal|') : before.endsWith('|[premajor]'))) {
      placed[i - 1] = end;
      placed[i] = before;
    }
  }
  return placed;
}

// A player can see only some announcements. Match those in order,
// skipping additional private lines in the simulator's full channel.
function abilityDifference(want, full) {
  const actual = publishedAbilities(full);
  let skipped;
  for (const { turn, line } of want) {
    for (;;) {
      const event = actual.next().value;
      if (!event || event.turn > turn) {
        return skipped?.turn === turn ? skipped : { turn, expected: line, actual: null };
      }
      if (event.turn !== turn) continue;
      if (event.line === line) break;
      if (skipped?.turn !== turn) skipped = { turn, expected: line, actual: event.line };
    }
  }
}

// A failed release can append [still] to an earlier turn's move,
// clearing its target after that turn's update went out. Recover the
// published line only where the log or the move itself names the target.
function publishedMoves(lines) {
  let last = -1, later = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('|turn|')) later = true;
    if (line.startsWith('|move|') || line.startsWith('|-anim|')) {
      last = i;
      later = false;
    }
    if (!later || last < 0 || !line.startsWith('|-end|')) continue;
    const [, who, name] = /^\|-end\|([^|]+)\|move: ([^|]+)$/.exec(line) || [];
    // The release can also fail against an immune target.
    const fail = i + (lines[i + 1]?.startsWith('|-immune|') ? 2 : 1);
    if (!who || lines[fail] !== `|-fail|${who}` || lines[fail + 1] !== line + '|[silent]') continue;
    const condition = Dex.moves.get(name).condition;
    if (!condition?.onLockMove || !condition.onBeforeMove) continue;
    const [, user, move, tag] = /^\|move\|([^|]+)\|([^|]+)\|(\|\[(?:miss|still)\])?\|\[still\]$/.exec(lines[last]) || [];
    if (!user) continue;
    if (tag === '|[miss]' && lines[last + 1] === `|-miss|${user}|${who}`) lines[last] = `|move|${user}|${move}|${who}${tag}`;
    else if (tag === '|[still]' && lines[last + 1]?.split('|', 3).join('|') === `|-fail|${user}`) lines[last] = lines[last].slice(0, -tag.length);
    else if (!tag) {
      const { target, status } = Dex.moves.get(move), next = lines[last + 1];
      if (['self', 'all', 'allySide', 'allyTeam'].includes(target) && !next.startsWith('|-fail|')) lines[last] = `|move|${user}|${move}|${user}`;
      else if (status && next === `|-status|${who}|${status}`) lines[last] = `|move|${user}|${move}|${who}`;
      else if (lines.includes('|gametype|singles') && identSide(user) !== identSide(who)) {
        // A direct effect identifies the target. For an effect
        // on the opposing side, only one slot can represent it.
        const direct = target === 'normal' && /^\|-(?:damage|sethp|start|unboost|supereffective|resisted|crit)\|/.test(next) && next.split('|')[2] === who;
        const side = target === 'foeSide' && next.startsWith(`|-sidestart|${identSide(who)}: `);
        if (direct || side) lines[last] = `|move|${user}|${move}|${who}`;
      }
    }
  }
  return lines;
}

/** Last turn opening reproduced in a fresh simulation of the actual
 * commands. A difference within turn N still permits a branch at its start. */
export function verifiedReplay(observed, replayed, details = false, full = replayed) {
  function hard(log) {
    const lines = publishedMoves(battleLines(log));
    const start = lines.findIndex(line => line.startsWith('|turn|'));
    return lines.filter((line, i) => (start >= 0 && i >= start) || !SOFT_PRETURN.has(line.split('|')[1]));
  }
  const lines = hard(observed), got = hard(replayed);
  const want = placeInsertions(delayedOrder(observed, lines)?.(got) ?? lines, got);
  let i = 0, opening = 0, start = 0;
  while (i < want.length && got[i] === want[i]) {
    const m = /^\|turn\|(\d+)$/.exec(want[i++]);
    if (m) { opening = Number(m[1]); start = i; }
  }
  const match = i === want.length && i === got.length;
  if (match) {
    const diff = abilityDifference(publishedAbilities(observed), full);
    if (diff) return { opening: diff.turn, match: false, ...(details && { diff: { ...diff, index: -1 } }) };
  }
  return { opening, match, ...(!match && details && { diff: {
    turn: opening, index: i - start, expected: want[i] ?? null, actual: got[i] ?? null,
  } }) };
}

function leftSlot(lines, index, slot) {
  return lines.slice(index + 1).some(l => l.startsWith('|swap|') ||
    /^\|(?:switch|drag|replace|faint)\|/.test(l) && l.split('|')[2].startsWith(slot));
}

/**
 * What the players did in one turn, as far as a replay can show it.
 *
 * `switches` are chosen switches - they appear before any action line and carry
 * no `[from]` tag, because a switch chosen at the start of a turn always
 * resolves before every move. Everything else that puts a Pokemon on the field
 * is a *consequence* (a faint replacement, a self-switch such as Parting Shot),
 * and is queued for whatever forced-switch request the simulator raises.
 */
function planSegment(segment, dex, readAnnouncements) {
  // A move executed by its own before-turn callback can interrupt a
  // switch. It does not mark the end of chosen switches. A charge the
  // user never releases still gives a first guess for an unseen choice.
  const announced = new Map();
  if (readAnnouncements) {
    for (const [i, line] of segment.entries()) {
      if (!/^\|(move|-singleturn|-prepare)\|/.test(line)) continue;
      const hint = announcedMove(dex, line.split('|'), tagsOf(line).from);
      if (hint) announced.set(i, hint.id);
    }
  }
  const stoppedAction = (kind, line) => kind === 'cant' || kind === '-damage' && tagsOf(line).from === 'confusion';
  // Nor does what stops one that goes after another with Pursuit, as that one leaves.
  const stopped = new Set();
  let hunted = null;
  for (const [i, line] of segment.entries()) {
    const [, kind, who = '', what] = line.split('|');
    if (kind === '-activate' && what === 'move: Pursuit') hunted = who.slice(0, 3);
    else if (/^(?:switch|drag|faint)$/.test(kind) && who.slice(0, 3) === hunted) hunted = null;
    else if (hunted && who.slice(0, 2) !== hunted.slice(0, 2) && stoppedAction(kind, line)) stopped.add(i);
  }
  const firstAction = segment.findIndex((l, i) => !announced.has(i) && !stopped.has(i) && /^\|(move|cant)\|/.test(l));
  const cutoff = firstAction < 0 ? segment.length : firstAction;

  const plan = {
    switches: { p1: [], p2: [] },   // [slotIndex] -> entrance
    actions: { p1: [], p2: [] },    // [slotIndex] -> { moveid, target, mega }
    hints: { p1: [], p2: [] },
    forced: { p1: [], p2: [] },     // in log order
    megas: new Set(),
    teras: new Set(),
    leaving: new Set(),             // `${side}:${slot}` caught by Pursuit as it switched out
    order: [],                      // start-of-turn slot actions in execution order
    reordered: [],                  // `${side}:${slot}` moved by Quash / After You
  };
  // Ally Switch moves two Pokemon between slots mid-turn, and the lines after
  // it name the new slots; a choice belongs to the slot its Pokemon chose from.
  const startOf = { p1: [0, 1, 2], p2: [0, 1, 2] };
  const left = { p1: new Set(), p2: new Set() };
  // A Pokemon Encored before it moves uses the Encored move, not the one it
  // chose, so its move line leaves its choice unseen - except a `[from]
  // lockedmove` release, which carries out a choice stored earlier, and a
  // charging move, whose target its release turn still names.
  const encored = new Set();
  // An item can send its holder out (Eject Pack), before anyone has moved when a
  // switch-in set it off. Its replacement answers a request of its own then.
  const ejected = new Set();
  const powering = new Set();
  // Revival Blessing asks its user's player which fainted Pokemon to bring
  // back, as a switch request for the user's slot; the heal line names the one
  // chosen.
  let reviver = null;
  let lastMove = null;
  const instructed = new Set();

  for (const [i, line] of segment.entries()) {
    const parts = line.split('|');
    const kind = parts[1];

    if (kind === '-heal' && tagsOf(line).from === 'move: Revival Blessing' && reviver) {
      const side = identSide(parts[2]);
      plan.forced[side].push({ slot: reviver.slot, name: identName(parts[2]) });
      reviver = null;
      continue;
    }
    if (ACTION_START.has(kind) || kind === 'faint') reviver = null;

    if (kind === 'swap') {
      const side = identSide(parts[2]);
      const from = identSlot(parts[2]);
      const to = Number(parts[3]);
      if (startOf[side] && from >= 0 && to >= 0) {
        [startOf[side][from], startOf[side][to]] = [startOf[side][to], startOf[side][from]];
        plan.startOf = startOf;
      }
      continue;
    }

    if (announced.has(i)) {
      const side = identSide(parts[2]);
      const slot = startOf[side]?.[identSlot(parts[2])];
      if (slot != null) plan.hints[side][slot] = announced.get(i);
    }
    if (kind === '-zpower') powering.add(parts[2]);
    if (kind === '-enditem' && /\bswitchFlag\b/.test(String(dex.items.get(parts[3]).onUse))) ejected.add(parts[2].slice(0, 3));
    if (kind === '-terastallize') {
      const side = identSide(parts[2]);
      const original = startOf[side]?.[identSlot(parts[2])];
      if (original != null) plan.teras.add(`${side}:${original}`);
      continue;
    }

    if (kind === '-mega' || kind === 'detailschange') {
      // `-mega` is the reliable marker; `detailschange` alone also covers forme
      // changes that are not a mega evolution at all.
      if (kind === '-mega') plan.megas.add(String(parts[2] || '').split(': ')[0]);
      continue;
    }

    if (kind === '-activate' && parts[3] === 'move: Pursuit') {
      const side = identSide(parts[2]);
      const orig = startOf[side]?.[identSlot(parts[2])] ?? -1;
      if (orig >= 0) plan.leaving.add(`${side}:${orig}`);
      continue;
    }

    if (kind === '-activate' && /^move: (Quash|After You)$/.test(parts[3] || '')) {
      const side = identSide(parts[2]);
      const orig = startOf[side]?.[identSlot(parts[2])] ?? -1;
      if (orig >= 0) plan.reordered.push(`${side}:${orig}`);
      continue;
    }

    if (kind === 'drag' || kind === 'faint') {
      const side = identSide(parts[2]);
      const orig = startOf[side]?.[identSlot(parts[2])] ?? identSlot(parts[2]);
      if (left[side] && orig >= 0 && !left[side].has(orig)) {
        if (!plan.actions[side][orig]) plan.order.push({ side, slot: orig, kind: 'faint' });
        left[side].add(orig);
      }
      continue;
    }

    // A self-hit gives the same clue to the invisible choice's
    // priority as a refusal: this is where it tried to move.
    const stoppedHere = stoppedAction(kind, line);
    // An Instruct has its target use its last move again, which that one did not choose here.
    if (kind === '-singleturn' && parts[3] === 'move: Instruct') instructed.add(parts[2]);
    else if ((stoppedHere || kind === 'move') && instructed.delete(parts[2])) continue;

    if (stoppedHere) {
      const side = identSide(parts[2]);
      const orig = startOf[side]?.[identSlot(parts[2])] ?? identSlot(parts[2]);
      if (stopped.has(i)) plan.hints[side][orig] = 'pursuit';
      else if (left[side] && orig >= 0 && !left[side].has(orig) && (kind !== 'cant' || !tagsOf(line).from)) {
        // A refusal can name the move the player tried to use. Treat
        // this only as a hint among choices offered by this request,
        // where Encore replaced it or it is the move of a foe.
        const tried = kind === 'cant' ? toID(parts[4] || '') : '';
        plan.order.push({ side, slot: orig, kind: 'cant', tried, chosen: !!tried && !encored.has(parts[2]) && !tagsOf(line).of });
      }
      continue;
    }

    if (kind === 'switch') {
      const side = identSide(parts[2]);
      const slot = identSlot(parts[2]);
      const name = identName(parts[2]);
      const orig = startOf[side]?.[slot] ?? slot;
      // A Pokemon that came in and fainted to a hazard is replaced in the same
      // turn, before any action when nobody else has one to show. Through Gen 4
      // a switch goes on after Pursuit knocked out the one leaving.
      const chosen = !left[side]?.has(orig) ||
        dex.gen < 5 && plan.leaving.has(`${side}:${orig}`) && !plan.switches[side][slot];
      const sent = ejected.delete(parts[2].slice(0, 3));
      if (i < cutoff && !tagsOf(line).from && !sent && chosen) plan.switches[side][slot] = { name, details: parts[3] };
      else {
        if (left[side] && orig >= 0 && !left[side].has(orig) && !plan.actions[side][orig]) {
          plan.order.push({ side, slot: orig, kind: 'faint' });
        }
        plan.forced[side].push({ slot, name, details: parts[3] });
      }
      if (left[side] && orig >= 0) left[side].add(orig);
      continue;
    }

    if (kind === '-start' && /Encore$/.test(parts[3] || '')) {
      encored.add(parts[2]);
      continue;
    }

    if (kind === 'move') {
      if (toID(parts[3]) === 'revivalblessing') reviver = { slot: identSlot(parts[2]) };
      const from = tagsOf(line).from;
      // A `[from]` move was executed by something other than a fresh choice -
      // Copycat, Instruct, Dancer, Magic Bounce, Sleep Talk. `lockedmove` is the
      // exception: a locked Pokemon still gets a request offering exactly one
      // move (sim/pokemon.ts:1084), so it does need a choice line, even if
      // Encore landed on it earlier in the turn.
      const zBase = powering.has(parts[2]) && poweredBase(dex, parts[3], from);
      if (from && from !== 'lockedmove' && !broughtForward(from) && !zBase) continue;
      const side = identSide(parts[2]);
      const slot = startOf[side]?.[identSlot(parts[2])] ?? identSlot(parts[2]);
      const moveid = toID(parts[3]);
      const target = parts[4] && parts[4].includes(': ') ? parts[4] : null;
      const isEncored = encored.has(parts[2]) && from !== 'lockedmove';
      if (left[side] && slot >= 0 && !left[side].has(slot) && !broughtForward(from)) {
        plan.order.push(isEncored ? { side, slot, kind: 'cant' } : { side, slot, kind: 'move', moveid });
      }
      plan.actions[side][slot] = {
        user: parts[2],
        moveid,
        zMove: powering.delete(parts[2]), zBase,
        target,
        noTarget: parts[4] === 'null' && parts.includes('[notarget]'),
        needsTarget: CHOOSABLE_TARGETS.has(dex.moves.get(moveid).target),
        encored: isEncored,
      };
      lastMove = plan.actions[side][slot];
    }

    // An ability that says it drew a move in: the player chose another target.
    if (kind === '-activate' && lastMove?.target === parts[2] && parts[3]?.startsWith('ability: ')) {
      const drawn = dex.abilities.get(parts[3].slice(9));
      if (drawn.onAnyRedirectTarget || drawn.onFoeRedirectTarget) lastMove.redirected = true;
    }

    if (kind === '-anim') {
      const side = identSide(parts[2]);
      const slot = startOf[side]?.[identSlot(parts[2])] ?? identSlot(parts[2]);
      const action = plan.actions[side]?.[slot];
      const target = parts[4] && parts[4].includes(': ') ? parts[4] : null;
      if (action && !action.target && action.needsTarget && action.moveid === toID(parts[3]) && target) {
        action.target = target;
        action.recovered = true;
      }
    }
  }
  return plan;
}

/**
 * Recover targets the log does not state.
 *
 * `|move|p1a: Charizard|Solar Beam||[still]` has an empty target field on the
 * charge turn, but a target was chosen. The execution turn names it:
 * `|move|p1a: Charizard|Solar Beam|p2b: Pelipper|[from] lockedmove`.
 * That is only where it landed: a redirection (Lightning Rod, Follow Me)
 * moves it, so the charge turn keeps its other targets as variants, and
 * `carriedInto` names the turn they show on.
 */
function recoverChargeTargets(plans) {
  for (const [k, plan] of plans.entries()) {
    for (const side of ['p1', 'p2']) {
      for (const [slot, action] of plan.actions[side].entries()) {
        if (!action || action.target || !action.needsTarget) continue;
        // The stored choice follows its user through position swaps. The
        // next request names the slot it occupied at the end of this turn.
        let current = slot;
        for (let j = k + 1; j < plans.length; j++) {
          const slots = plans[j - 1].startOf?.[side];
          if (slots) current = slots.indexOf(current);
          const match = plans[j].actions[side][current];
          if (match?.moveid === action.moveid && match.target) {
            action.target = match.target;
            if (match.redirected) action.redirected = true;
            action.recovered = true;
            action.landsOn = j;
            break;
          }
        }
      }
    }
  }
}

/**
 * A repeated move can reveal the target originally chosen before
 * redirection. A lock can carry that choice over several turns.
 */
function recoverRepeatedTargets(plans, segments) {
  const last = new Map(), vacant = new Set();
  for (const [t, lines] of segments.entries()) {
    const instructed = new Set();
    for (const line of lines) {
      const [, kind, who, what, target] = line.split('|');
      if (kind === '-singleturn' && what === 'move: Instruct') instructed.add(who);
      if (['switch', 'drag', 'cant'].includes(kind)) instructed.delete(who);
      if (kind === 'faint') vacant.add(who?.slice(0, 3));
      if (['switch', 'drag'].includes(kind)) {
        vacant.delete(who?.slice(0, 3));
        last.delete(who);
      }
      if (kind !== 'move') continue;
      const action = Object.values(plans[t].actions).flat().find(x => x?.user === who && x.moveid === toID(what) && x.target === target);
      const before = last.get(who);
      if (!instructed.delete(who) && tagsOf(line).from !== 'lockedmove') last.set(who, action);
      // A repeat can land elsewhere simply because the first hit
      // knocked its target out. Keep the original target in that case.
      else if (before?.needsTarget && before.moveid === toID(what) && target?.includes(': ') &&
          !vacant.has(before.target?.slice(0, 3)) && target.slice(0, 3) !== before.target?.slice(0, 3)) {
        Object.assign(before, { aimed: target, landsOn: t });
      }
    }
  }
}

/** The turns before `t` whose stored choices `t` carried out, latest first. */
function carriedInto(plans, t) {
  const out = [];
  for (let k = t - 1; k >= 0; k--) {
    if (Object.values(plans[k]?.actions || {}).some(acts => (acts || []).some(a => a?.landsOn === t))) out.push(k);
  }
  return out;
}

/**
 * Note in `out` each turn (`at.k`) on which a move or Illusion reads who stands
 * in the back of the party: Beat Up's allies, or `BeforeSwitchIn` choosing an
 * Illusion user's disguise from the last unfainted slot.
 */
function watchParty(battle, at, out, sideOut = null) {
  const note = (sideId = null) => {
    if (at.k > 0 && !out.includes(at.k)) out.push(at.k);
    if (at.k > 0 && sideId && sideOut) {
      const tag = `${at.k}:${sideId}`;
      if (!sideOut.includes(tag)) sideOut.push(tag);
    }
  };
  for (const side of battle.sides) {
    for (const pokemon of side.pokemon) {
      let set = pokemon.set;
      Object.defineProperty(pokemon, 'set', {
        configurable: true,
        enumerable: true,
        get() {
          if (!this.isActive && battle.activeMove) note(side.id);
          return set;
        },
        set(value) { set = value; },
      });
    }
  }
  const origRunEvent = battle.runEvent;
  battle.runEvent = function (eventid, target, ...rest) {
    const res = origRunEvent.call(this, eventid, target, ...rest);
    if (eventid === 'BeforeSwitchIn' && (target?.ability === 'illusion' || target?.baseAbility === 'illusion')) note(target.side?.id);
    return res;
  };
  const origRandomSwitch = battle.getRandomSwitchable;
  if (typeof origRandomSwitch === 'function') {
    battle.getRandomSwitchable = function (side, ...rest) {
      note(side?.id);
      return origRandomSwitch.call(this, side, ...rest);
    };
  }
}

/** Every way to take `k` of `items` (as many as there are, if fewer), the first ones first. */
function combinations(items, k) {
  k = Math.min(k, items.length);
  if (k === 0) return [[]];
  const out = [];
  for (let i = 0; i <= items.length - k; i++) {
    for (const rest of combinations(items.slice(i + 1), k - 1)) out.push([items[i], ...rest]);
  }
  return out;
}

/** The order Pokemon were revealed, per side: leads first, then first sightings. */
function revealOrder(lines) {
  const order = { p1: [], p2: [] };
  for (const line of lines) {
    const parts = line.split('|');
    if (!['switch', 'drag', 'replace'].includes(parts[1])) continue;
    const side = identSide(parts[2]);
    const name = identName(parts[2]);
    if (order[side] && !order[side].includes(name)) order[side].push(name);
  }
  return order;
}

/**
 * What the team sheets say about each side, for seeing an Illusion through:
 * each Pokemon's name, moves and max HP - read off a battle built from the
 * packed team, so the max HP is the simulator's - and whether the log shows
 * that side's HP exactly. A side with no team has no sheet.
 */
function sheetsOf(formatid, packedTeams, channel, guessed = null) {
  const out = {};
  const { cap, evs, ivCap } = trainingFor(formatid);
  for (const [s, packed] of packedTeams.entries()) {
    if (!packed) continue;
    const battle = new Battle({ formatid, p1: { name: 'p1', team: packed }, p2: { name: 'p2', team: packed } });
    const items = Object.values(battle.dex.data.Items);
    const multiple = battle.sides[0].pokemon.filter(p => p.ability === 'illusion').length > 1;
    out[`p${s + 1}`] = {
      exact: channel === -1 || channel === s + 1,
      leads: battle.sides[0].active.length,
      members: battle.sides[0].pokemon.map(p => ({
        name: p.name,
        moves: new Set(p.baseMoves),
        ...(multiple && { item: p.item }),
        ability: toID(p.set.ability),
        megas: new Set([
          battle.actions.canMegaEvo(p),
          ...items.map(it => it?.megaStone?.[p.baseSpecies.name]).filter(Boolean),
        ].filter(Boolean)),
        // A guess is read by its full span. Keep its temporary maximum
        // out of the sheet so that changing HP can reuse the analysis.
        ...(guessed?.includes(`p${s + 1}`) ? {
          hpSpan: [hpAt(battle, p.species, p.set, 0, evs ? 0 : ivCap), hpAt(battle, p.species, p.set, cap, ivCap)],
        } : { maxhp: p.maxhp }),
        illusion: toID(p.set.ability) === 'illusion',
      })),
    };
    battle.destroy();
  }
  return out;
}

/**
 * Whether `orderNames` (a side's brought Pokemon in team-preview order) produces
 * every Illusion disguise shown in `rawLines` when replayed against `unmaskedLines`.
 */
export function partyMatchesDisguises(orderNames, unmaskedLines, rawLines, sideId, sheet, forPreview = false) {
  const hidden = new Set((sheet?.members || []).filter(m => m.illusion).map(m => m.name));
  if (!hidden.size) return true;
  if (new Set(sheet.members.map(m => m.name)).size !== sheet.members.length) return true;
  const slots = orderNames.slice();
  const leads = Math.min(sheet.leads || 2, slots.length);
  const fainted = new Set();
  let initialEntered = 0, mayBeVisible = false;
  for (let i = 0; i < unmaskedLines.length; i++) {
    // Keep every reading after suppression. When ordering guesses only,
    // a later disguise can still say who was last, even if an earlier
    // entrance in the open told us nothing.
    if (!forPreview && unmaskedLines[i].includes('Revival Blessing')) return true;
    if (unmaskedLines[i].includes('Neutralizing Gas')) {
      if (!forPreview) return true;
      mayBeVisible = true;
    }
    const uParts = String(unmaskedLines[i]).split('|');
    const kind = uParts[1];
    // When ordering the preview guesses, a benched teammate healed
    // after fainting can supply a disguise on the next entrance.
    if (forPreview && kind === '-heal' && uParts[2].startsWith(sideId + ': ')) {
      fainted.delete(uParts[2].slice(sideId.length + 2));
    }
    const m = /^(p[1-4])([a-d]): (.+)$/.exec(uParts[2] || '');
    if (!m || m[1] !== sideId) continue;
    if (kind === '-terastallize' && hidden.has(m[3])) {
      // A later disguise can still order the party, even though
      // some last slots can now leave this user undisguised.
      if (!forPreview) return true;
      mayBeVisible = true;
    }
    const pos = 'abcd'.indexOf(m[2]);
    const realName = m[3];
    if (kind === 'faint') {
      fainted.add(realName);
      continue;
    }
    if (kind === 'swap') {
      const newPos = Number(uParts[3]);
      if (pos >= 0 && newPos >= 0 && pos < leads && newPos < leads) {
        [slots[pos], slots[newPos]] = [slots[newPos], slots[pos]];
        continue;
      }
      return true;
    }
    if (kind !== 'switch' && kind !== 'drag') continue;
    if (initialEntered < leads) {
      initialEntered++;
      if (slots[pos] !== realName) return false;
    } else {
      const from = slots.indexOf(realName);
      if (from < leads || fainted.has(realName)) return false;
      [slots[pos], slots[from]] = [slots[from], slots[pos]];
    }
    if (hidden.has(realName)) {
      let disguisedAs = realName;
      for (let j = slots.length - 1; j > pos; j--) {
        if (!fainted.has(slots[j])) {
          disguisedAs = slots[j];
          break;
        }
      }
      const rParts = String(rawLines[i] || '').split('|');
      const rMatch = /^(p[1-4])[a-d]: (.+)$/.exec(rParts[2] || '');
      const shownName = rMatch ? rMatch[2] : realName;
      if (disguisedAs !== shownName) {
        if (shownName !== realName) return false;
        // Suppression can already apply when both leads enter, before
        // either announces its ability. A later disguise still matters.
        for (let j = i + 1; !mayBeVisible && j < unmaskedLines.length; j++) {
          const line = unmaskedLines[j];
          if (/^\|(?:turn|upkeep|move|cant)\b/.test(line)) break;
          if (/^\|-ability\|[^|]*\|Neutralizing Gas(?:\||$)/.test(line)) mayBeVisible = true;
        }
        if (!mayBeVisible) return false;
      }
    }
  }
  return true;
}

/**
 * Whether the stay starting at `stayAt` did something the Illusion user's set
 * cannot: showed an exact max HP outside the Illusion user's range, Mega Evolved
 * into another species's Mega forme, triggered a non-Illusion ability before any
 * ability/forme change, used an unspoiled move only the shown Pokemon has,
 * overlapped with the Illusion user in another slot, or survived a move hit
 * without `|replace|` while Illusion was unsuppressed.
 */
function stayImpossibleForZoroark(rawLines, seenLines, stayAt, side, sheet) {
  const users = (sheet?.members || []).filter(m => m.illusion);
  if (users.length !== 1) return false;
  const zoroark = users[0];
  const rParts = String(rawLines[stayAt] || '').split('|');
  const m = /^((p[1-4])[a-d]): (.+)$/.exec(rParts[2] || '');
  if (!m || m[2] !== side) return false;
  const [, slot, , rawShownName] = m;
  const shown = sheet.members.find(x => x.name === rawShownName);
  const hp = /^\d+\/(\d+)/.exec(rParts[4] || '');
  const zoroarkCould = n => (zoroark.hpSpan ? n >= zoroark.hpSpan[0] && n <= zoroark.hpSpan[1] : n === zoroark.maxhp);
  const shownCould = n => !shown || (shown.hpSpan ? n >= shown.hpSpan[0] && n <= shown.hpSpan[1] : n === shown.maxhp);
  if (sheet.exact && hp && shownCould(Number(hp[1])) && !zoroarkCould(Number(hp[1]))) return true;

  let stayEnd = seenLines.length;
  let endedByReplace = false;
  for (let j = stayAt + 1; j < seenLines.length; j++) {
    const q = String(seenLines[j]).split('|');
    if (q[1] === 'swap' && String(q[2] || '').startsWith(side)) { stayEnd = j; break; }
    if (!String(q[2] || '').startsWith(`${slot}: `)) continue;
    if (['switch', 'drag', 'replace', 'faint'].includes(q[1])) {
      stayEnd = j;
      endedByReplace = q[1] === 'replace';
      break;
    }
  }
  if (endedByReplace) return false;

  const hasNeutralizingGas = seenLines.some(l => l.includes('Neutralizing Gas'));
  const zoroarkUnique = sheet.members.filter(x => x.name === zoroark.name).length === 1;
  let mover = null;
  let moveSpoiled = false;
  let abilitySpoiled = false;
  let illusionSuppressed = hasNeutralizingGas;
  for (let j = stayAt + 1; j < stayEnd; j++) {
    const line = String(seenLines[j]);
    const q = line.split('|');
    if (ACTION_START.has(q[1])) mover = q[1] === 'move' ? q[2] : null;
    const who = /^((p[1-4])[a-d]): (.+)$/.exec(q[2] || '');
    if (zoroarkUnique && who && who[2] === side && who[1] !== slot && who[3] === zoroark.name) return true;
    if (q[1] === '-activate' && line.includes(`${slot}: `)) {
      abilitySpoiled = true;
      if (CALLED_BACK.test(line) && q[2].startsWith(slot)) illusionSuppressed = true;
      if (/^move: (Mimic|Sketch)$/.test(q[3] || '')) moveSpoiled = true;
    }
    if (!abilitySpoiled && (q[1] === '-fieldstart' || q[1] === '-weather')) {
      const abMatch = /\[from\] ability: ([^|]+)/.exec(line);
      if (abMatch && line.includes(`[of] ${slot}: `)) {
        const ab = toID(abMatch[1]);
        if (ab && ab !== zoroark.ability) return true;
      }
    }
    if (!String(q[2] || '').startsWith(`${slot}: `)) continue;
    if (q[1] === 'detailschange') {
      const forme = String(q[3] || '').split(',')[0].trim();
      if (forme && (!shown || shown.megas.has(forme)) && !zoroark.megas.has(forme)) return true;
      abilitySpoiled = true;
    }
    if (q[1] === '-mega' && !zoroark.megas.size) return true;
    if (['-transform', '-formechange', '-terastallize', '-endability'].includes(q[1])) {
      abilitySpoiled = true;
      if (q[1] === '-transform') moveSpoiled = true;
      if (q[1] === '-endability') illusionSuppressed = true;
    }
    if (q[1] === '-ability') {
      if (line.includes('[from]')) abilitySpoiled = true;
      else if (!abilitySpoiled && toID(q[3]) && toID(q[3]) !== zoroark.ability) return true;
    }
    if (!illusionSuppressed && q[1] === '-damage' && !line.includes('[from]')
      && !/^0\b/.test(q[3] || '') && mover && mover !== q[2]) {
      return true;
    }
    if (!moveSpoiled && q[1] === 'move' && !line.includes('[from]')) {
      const move = toID(q[3]);
      if (move !== 'struggle' && shown?.moves.has(move) && !zoroark.moves.has(move)) return true;
    }
  }
  return false;
}

/**
 * Whether `seenLines` (with `forcedOnSide` unmasked on `side`) obeys Showdown's
 * team-size, active-slot uniqueness, fainted-switch, per-stay and party-slot
 * Illusion invariants on `side`.
 */
function sideConsistent(rawLines, seenLines, side, sheet, size, forcedOnSide) {
  if (!sheet) return true;
  for (const at of forcedOnSide) {
    if (stayImpossibleForZoroark(rawLines, seenLines, at, side, sheet)) return false;
  }
  const rev = revealOrder(seenLines)[side];
  if (rev.length > size) return false;
  const users = (sheet.members || []).filter(m => m.illusion);
  const zoroarkName = users.length === 1 ? users[0].name : null;
  const active = new Map();
  const dead = new Set();
  const entered = new Set();
  for (const line of seenLines) {
    if (line.includes('Revival Blessing')) dead.clear();
    const parts = String(line).split('|');
    const m = /^((p[1-4])[a-d]): (.+)$/.exec(parts[2] || '');
    if (!m || m[2] !== side) continue;
    const [, slot, , name] = m;
    const unique = sheet.members.filter(x => x.name === name).length === 1;
    if (parts[1] === 'faint') {
      active.delete(slot);
      if (unique) dead.add(name);
    } else if (parts[1] === 'swap') {
      const pos = Number(parts[3]);
      const other = pos >= 0 && pos < 4 ? `${side}${'abcd'[pos]}` : null;
      if (other) {
        const [va, vb] = [active.get(slot), active.get(other)];
        active.delete(slot); active.delete(other);
        if (vb !== undefined) active.set(slot, vb);
        if (va !== undefined) active.set(other, va);
      } else {
        active.clear();
      }
    } else if (parts[1] === 'replace') {
      if (unique && ((zoroarkName && name === zoroarkName && active.get(slot) !== zoroarkName)
        || [...active.entries()].some(([s, n]) => s !== slot && n === name) || dead.has(name))) return false;
      active.set(slot, name);
      entered.add(name);
    } else if (parts[1] === 'switch' || parts[1] === 'drag') {
      if (unique && ([...active.values()].includes(name) || dead.has(name))) return false;
      if (unique && !entered.has(name)) {
        const hp = /^(\d+)\/(\d+)/.exec(parts[4] || '');
        if (hp && Number(hp[1]) < Number(hp[2])) return false;
        if (/\b(psn|tox|brn|par|slp|frz)\b/.test(parts[4] || '')) return false;
      }
      active.set(slot, name);
      entered.add(name);
    }
  }
  if (users.length && new Set(sheet.members.map(m => m.name)).size === sheet.members.length) {
    const leads = Math.min(sheet.leads || 2, size);
    const front = rev.slice(0, leads);
    const known = rev.slice(leads);
    const pool = sheet.members.map(m => m.name).filter(n => !rev.includes(n));
    const need = Math.max(0, size - front.length - known.length);
    let anyOrder = false;
    outer: for (const chosen of combinations(pool, need)) {
      for (const back of permutations([...known, ...chosen])) {
        const order = [...front, ...back].slice(0, size);
        if (partyMatchesDisguises(order, seenLines, rawLines, side, sheet)) {
          anyOrder = true;
          break outer;
        }
      }
    }
    if (!anyOrder) return false;
  }
  return true;
}

/**
 * Structural Illusion analysis for one side: finds switch-ins that MUST be the
 * Illusion user across every consistent reading (`autoForced`), those that can
 * go either way (`open`), and tests complete or partial forced assignments.
 */
function analyseIllusionSide(lines, sheets, side) {
  const sheet = sheets?.[side];
  const users = (sheet?.members || []).filter(m => m.illusion);
  if (users.length !== 1) {
    return { autoForced: [], open: [], valid: () => true, canExtend: () => true };
  }
  const zoroark = users[0];
  const size = teamSizes(lines)[side];
  const base = unmaskIllusion(lines, { [side]: sheet });
  const rawStays = illusionStays(lines, { [side]: sheet });
  const candidates = rawStays.filter(({ at }) => {
    const m = /^(p[1-4])[a-d]: (.+)$/.exec(String(base.lines[at] || '').split('|')[2] || '');
    if (!m || m[2] === zoroark.name) return false;
    return !stayImpossibleForZoroark(lines, base.lines, at, side, sheet);
  });

  if (candidates.length <= 8) {
    const validMasks = [];
    for (let mask = 0; mask < (1 << candidates.length); mask++) {
      const trial = new Set(candidates.filter((_, k) => mask & (1 << k)).map(x => x.at));
      const unmasked = unmaskIllusion(lines, { [side]: sheet }, trial);
      if (sideConsistent(lines, unmasked.lines, side, sheet, size, trial)) validMasks.push(mask);
    }
    if (validMasks.length === 0) {
      return {
        autoForced: [],
        open: candidates.map(x => ({ ...x, side, name: identName(String(lines[x.at] || '').split('|')[2]) })),
        valid: () => true,
        canExtend: () => true,
      };
    }
    const autoForced = candidates
      .filter((_, k) => validMasks.every(m => m & (1 << k)))
      .map(x => x.at);
    const open = candidates.filter((_, k) =>
      validMasks.some(m => m & (1 << k)) && validMasks.some(m => !(m & (1 << k))))
      .map(x => ({ ...x, side, name: identName(String(lines[x.at] || '').split('|')[2]) }));
    const candIndex = new Map(candidates.map((c, k) => [c.at, k]));
    const checkForced = (forcedOnSide, partial) => {
      let reqBits = 0;
      for (const at of forcedOnSide) {
        const m = /^(p[1-4])[a-d]: (.+)$/.exec(String(base.lines[at] || '').split('|')[2] || '');
        if (m && m[2] === zoroark.name) continue;
        const idx = candIndex.get(at);
        if (idx === undefined) return false;
        reqBits |= 1 << idx;
      }
      if (partial) return validMasks.some(m => (m & reqBits) === reqBits);
      let fullMask = reqBits;
      for (const at of autoForced) fullMask |= 1 << candIndex.get(at);
      return validMasks.includes(fullMask);
    };
    return {
      autoForced,
      open,
      valid: set => checkForced(set, false),
      canExtend: set => checkForced(set, true),
    };
  }

  // Fallback for logs with >8 unsettled switches on one side.
  const autoSet = new Set();
  const hasSwap = lines.some(l => /^\|swap\|/.test(l) && l.includes(side));
  if (!hasSwap) {
    let moved = true;
    while (moved) {
      moved = false;
      const cur = unmaskIllusion(lines, { [side]: sheet }, autoSet).lines;
      const activeBySlot = new Map();
      const pairs = [];
      for (let i = 0; i < cur.length; i++) {
        const parts = String(cur[i]).split('|');
        const m = /^((p[1-4])[a-d]): (.+)$/.exec(parts[2] || '');
        if (!m || m[2] !== side) continue;
        const [, slot, , name] = m;
        if (parts[1] === 'faint') { activeBySlot.delete(slot); continue; }
        if (parts[1] !== 'switch' && parts[1] !== 'drag' && parts[1] !== 'replace') continue;
        const prevs = parts[1] === 'replace' ? [] : [...activeBySlot.values()];
        activeBySlot.delete(slot);
        if (parts[1] === 'replace') continue;
        const entry = { slot, name, at: i };
        for (const prev of prevs) pairs.push([prev, entry]);
        activeBySlot.set(slot, entry);
      }
      for (const [a, b] of pairs) {
        if (a.name !== b.name || a.name === zoroark.name) continue;
        if (sheet.members.filter(x => x.name === a.name).length !== 1) continue;
        const aImp = stayImpossibleForZoroark(lines, cur, a.at, side, sheet);
        const bImp = stayImpossibleForZoroark(lines, cur, b.at, side, sheet);
        if (aImp && !bImp && !autoSet.has(b.at)) { autoSet.add(b.at); moved = true; }
        else if (bImp && !aImp && !autoSet.has(a.at)) { autoSet.add(a.at); moved = true; }
      }
    }
  }
  const curLines = unmaskIllusion(lines, { [side]: sheet }, autoSet).lines;
  const open = candidates
    .filter(c => !autoSet.has(c.at) && !stayImpossibleForZoroark(lines, curLines, c.at, side, sheet))
    .map(x => ({ ...x, side, name: identName(String(lines[x.at] || '').split('|')[2]) }));
  const directValid = (forcedOnSide) => {
    const full = new Set([...autoSet, ...forcedOnSide]);
    const unmasked = unmaskIllusion(lines, { [side]: sheet }, full);
    return sideConsistent(lines, unmasked.lines, side, sheet, size, full);
  };
  return { autoForced: [...autoSet], open, valid: directValid, canExtend: directValid };
}

function analyseIllusion(lines, sheets) {
  const bySide = {
    p1: analyseIllusionSide(lines, sheets, 'p1'),
    p2: analyseIllusionSide(lines, sheets, 'p2'),
  };
  const sideMap = (ats) => {
    const out = { p1: new Set(), p2: new Set() };
    for (const at of ats || []) {
      const s = identSide(String(lines[at] || '').split('|')[2]);
      if (out[s]) out[s].add(at);
    }
    return out;
  };
  return {
    autoForced: [...bySide.p1.autoForced, ...bySide.p2.autoForced],
    open: [...bySide.p1.open, ...bySide.p2.open].sort((a, b) => a.at - b.at),
    valid(ats) {
      const m = sideMap(ats);
      return bySide.p1.valid(m.p1) && bySide.p2.valid(m.p2);
    },
    canExtend(ats) {
      const m = sideMap(ats);
      return bySide.p1.canExtend(m.p1) && bySide.p2.canExtend(m.p2);
    },
  };
}

// When several users copy the same teammate, the moves alone can
// leave an entrance under its apparent name. Try another owner if
// no party order reproduces the disguises. Only playback uses this.
export function trialDisguises(lines, sheets, side) {
  const sheet = sheets[side];
  const users = sheet.members.filter(m => m.illusion);
  if (users.length === 1) return analyseIllusionSide(lines, sheets, side).autoForced.map(at => [at]);
  const own = { [side]: sheet };
  const seen = unmaskIllusion(lines, own);
  const copies = seen.disguises[side];
  const size = teamSizes(lines)[side];
  const fits = reading => sideConsistent(lines, reading, side, sheet, size, []);
  if (!copies.length || fits(seen.lines)) return [];
  // The first user covering a move may already occupy another slot.
  // Revisit that guess too, but never a replacement the log settled.
  const revealed = unmaskIllusion(lines).lines;
  const earlier = [];
  let tried = 0;
  for (const [at, line] of lines.entries()) {
    if (line !== revealed[at] || !/^\|(switch|drag)\|/.test(line)) continue;
    const [, , id, , condition] = line.split('|');
    if (identSide(id) !== side) continue;
    // A hurt user can return as a teammate it has never copied
    // before. The move lists alone need not distinguish them.
    const hp = /^(\d+)\/(\d+)/.exec(condition || '');
    if (!copies.includes(identName(id)) && !(hp && hp[1] !== hp[2])) continue;
    for (const user of users) {
      if (user.name === identName(seen.lines[at].split('|')[2])) continue;
      if (++tried > 16) return [];
      const guess = [[at, user.name]];
      const reading = unmaskIllusion(lines, own, new Map(guess)).lines;
      if (reading[at] === line) continue;
      if (fits(reading)) return guess;
      earlier.push(guess[0]);
    }
  }
  // Two users can copy the same teammate in succession. Moving
  // either entrance alone can still leave a fainted user on stage.
  for (const [i, first] of earlier.entries()) {
    for (const second of earlier.slice(i + 1)) {
      if (first[0] === second[0] || lines[first[0]].split('|')[2] !== lines[second[0]].split('|')[2]) continue;
      if (++tried > 16) return [];
      const pair = [first, second];
      if (fits(unmaskIllusion(lines, own, new Map(pair)).lines)) return pair;
    }
  }
  return [];
}

// A trial often changes only an investment or the opposing team. Enumerating
// the possible disguises reads just the public lines and one side's sheet.
// Save the forced entrances alone, before applying this trial's choices.
function unmaskWithSheet(lines, sheets, forced, trialPlan) {
  if (!sheets) return unmaskIllusion(lines, null, forced);
  const fullForced = new Map(Array.from(forced || [], at => [at]));
  let prior = trialPlan?.disguises;
  if (trialPlan && (!prior || prior.lines.length !== lines.length || !prior.lines.every((l, i) => lines[i] === l))) {
    prior = trialPlan.disguises = { lines, entries: new Map() };
  }
  for (const side of ['p1', 'p2']) {
    const sheet = sheets[side];
    if (!sheet?.members.some(m => m.illusion)) continue;
    const key = prior && JSON.stringify([side, sheet], (_, v) => v instanceof Set ? [...v] : v);
    let ats = prior?.entries.get(key);
    if (ats) {
      count('trial disguise analyses reused');
      if (globalThis.process?.env?.ENCOREABLE_VERIFY_PROBES &&
          JSON.stringify(ats) !== JSON.stringify(trialDisguises(lines, sheets, side))) {
        throw new ProbeVerificationError(`VERIFY_PROBES changed forced entrances for ${side}`);
      }
    } else {
      ats = trialDisguises(lines, sheets, side);
      if (prior) {
        if (prior.entries.size >= 16) prior.entries.delete(prior.entries.keys().next().value);
        prior.entries.set(key, ats);
      }
    }
    for (const [at, as] of ats) fullForced.set(at, as);
  }
  return unmaskIllusion(lines, sheets, fullForced);
}

/** `|teamsize|pN|4` -> how many each side brought. */
function teamSizes(lines) {
  const sizes = { p1: 6, p2: 6 };
  for (const line of lines) {
    const parts = line.split('|');
    if (parts[1] === 'teamsize' && sizes[parts[2]] !== undefined) sizes[parts[2]] = Number(parts[3]);
  }
  return sizes;
}

/** `|player|p1|cundangcap|266|1780` -> the avatar the log will re-emit. */
function avatars(lines) {
  const found = { p1: '', p2: '' };
  for (const line of lines) {
    const parts = line.split('|');
    // first wins, to match the `>player` line that actually carried the team
    if (parts[1] === 'player' && found[parts[2]] === '') found[parts[2]] = parts[4] || '';
  }
  return found;
}

// ----------------------------------------------------------------- sampling

/** A deterministic stream of seeds and picks, so a reconstruction is reproducible. */
export function sampler(sampleSeed) {
  let state = (sampleSeed >>> 0) || 1;
  const next32 = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0);
  };
  return {
    seed() {
      let hex = '';
      for (let i = 0; i < 4; i++) hex += next32().toString(16).padStart(8, '0');
      return `sodium,${hex}`;
    },
    pick(n) {
      return n <= 1 ? 0 : next32() % n;
    },
  };
}

// ----------------------------------------------------------------- the driver

/** Relative target location: positive for a foe, negative for an ally. */
function targetLoc(side, targetIdent) {
  const ally = identSide(targetIdent) === side.id;
  const slot = identSlot(targetIdent);
  if (slot >= 0) return ally ? -(slot + 1) : slot + 1;
  // A fainted ally can still occupy a slot in the request. Showdown
  // prints its name without the slot on a [notarget] move. Offer that
  // location to validTargetLoc first and keep the other choices.
  const at = ally ? side.active.findIndex(p => p?.fainted && p.fullname === targetIdent) : -1;
  return at < 0 ? null : -(at + 1);
}

/**
 * Every target a move choice could have carried, best guess first.
 *
 * A replay under-determines a move's target in three separate ways, all of them
 * measured against the real input logs in `recordings/local/`:
 *
 *   - the target may never have been named at all. `>p2 move memento` and
 *     `>p2 move memento +1` are not the same input: with no target the simulator
 *     resolves one itself through `getRandomTarget`, which *draws*. So an
 *     omitted target shifts every roll after it.
 *   - the target that executed may not be the target that was chosen. A choice
 *     of `+1` is redirected to `+2` when the first slot is gone (or by Rage
 *     Powder), and the log records only where the move landed.
 *   - a move that never executed - the Pokemon fainted first, or was flinched -
 *     leaves no line at all, yet its target still moved the RNG stream.
 *
 * None of the three is recoverable from a replay, so all of them are search
 * variables. `preferred` goes first because it is right most of the time.
 */
function targetOptions(side, actorSlot, moveTarget, observedLoc = null) {
  // A locked move is offered with NO target field at all (`sim/pokemon.ts:965`
  // returns just `{move, id}`), and naming a target for it is rejected outright:
  // the simulator reuses the target stored when the move was first chosen.
  // Singles requests choose no target. Showdown also omits it from the
  // serialized choice, so naming one here can change a replay's dice.
  if (side.active.length === 1 || !moveTarget || !CHOOSABLE_TARGETS.has(moveTarget)) return [''];

  // The target type may have changed between the request and execution.
  const actor = side.active[actorSlot];
  const preferred = observedLoc !== null && actor && side.battle.validTargetLoc(observedLoc, actor, moveTarget)
    ? ` ${observedLoc > 0 ? '+' : ''}${observedLoc}` : null;

  // Naming no target is not an option in doubles: `sim/side.ts:663` rejects a
  // choosable-target move with no target outright. A recorded log CAN still
  // contain one - `getChoice()` omits a `targetLoc` of 0, which is what an
  // auto-chosen target leaves behind - and such a log is unreplayable through
  // no fault of ours. Detected and reported, not guessed.
  const doubles = side.active.length >= 2;
  // The user or its ally: Acupressure on a partner names the partner.
  if (moveTarget === 'adjacentAllyOrSelf') {
    const own = [` -${actorSlot + 1}`];
    const ally = doubles ? side.active[actorSlot === 0 ? 1 : 0] : null;
    if (ally && !ally.fainted) own.push(` -${actorSlot === 0 ? 2 : 1}`);
    return [...new Set([preferred, ...own].filter(o => o !== null && own.includes(o)))];
  }
  if (moveTarget === 'adjacentAlly') return [` -${actorSlot === 0 ? 2 : 1}`];

  const live = (side.foe?.active || []).map(p => !!p && !p.fainted);
  const options = [];
  for (let i = 0; i < Math.max(1, live.length); i++) {
    if (!live.length || live[i]) options.push(` +${i + 1}`);
  }
  if (!options.length) options.push(' +1');

  // `normal` and `any` reach an adjacent ALLY too - `>p2 move memento -2` is a
  // real recorded choice. Offering only foes makes a whole class of turn
  // impossible to reproduce.
  if (doubles && moveTarget !== 'adjacentFoe') {
    const ally = side.active[actorSlot === 0 ? 1 : 0];
    if (ally && !ally.fainted) options.push(` -${actorSlot === 0 ? 2 : 1}`);
  }

  return [...new Set([preferred, ...options, ...(doubles ? [] : [''])].filter(o => o !== null))];
}

/** Self-switching moves change the position, so they are the worst guess. */
function selfSwitchLast(dex) {
  return (a, b) => Number(!!dex.moves.get(a.id).selfSwitch) - Number(!!dex.moves.get(b.id).selfSwitch);
}

/**
 * Ask a battle something dry, so no draw, item or log line moves. Even a Speed can
 * draw: Showdown shuffles the handlers it asks when two of them tie.
 */
function askedDry(battle, ask) {
  const st = battle.__rng;
  const prevDry = st?.dry;
  if (st) st.dry = prevDry || { roll: 0, draws: null };
  const savedLog = saveLog(battle);
  const savedItems = snapItems(battle.getAllActive());
  try {
    return ask();
  } finally {
    restoreItems(savedItems);
    savedLog();
    if (st) st.dry = prevDry;
  }
}

/** The priority `battle` gives `pokemon` using `moveid` (`sim/battle.ts:2169`). */
function movePriority(battle, pokemon, moveid) {
  const { priority } = battle.dex.moves.get(moveid);
  if (!pokemon) return priority;
  return askedDry(battle, () => {
    const move = battle.dex.getActiveMove(moveid);
    return battle.runEvent('ModifyPriority', pokemon, null, move,
      battle.singleEvent('ModifyPriority', move, null, pokemon, null, null, priority));
  });
}

/** Conservative `[lo, hi, now]` priority interval for a move on `plan`'s turn. */
function priorityRange(battle, sideId, slotIndex, moveid, plan) {
  const sideObj = battle.sides[sideId === 'p1' ? 0 : 1];
  const pokemon = sideObj?.active[slotIndex] || null;
  const dex = battle.dex;
  const base = dex.moves.get(moveid).priority;
  const now = movePriority(battle, pokemon, moveid);
  const lo = Math.min(base, now);
  let hi = Math.max(base, now);
  const fieldMayShift = plan.megas.size > 0 || plan.switches.p1.some(Boolean) || plan.switches.p2.some(Boolean);
  if (fieldMayShift && dex.moves.get(moveid).onModifyPriority) hi = Math.max(hi, base + 1);
  if (pokemon && plan.megas.has(`${sideId}${'abc'[slotIndex]}`)) {
    const megaStone = dex.items.get(pokemon.item).megaStone;
    const megaSpecies = megaStone && Object.values(megaStone)[0];
    const megaAbility = megaSpecies ? dex.species.get(megaSpecies).abilities?.[0] : null;
    if (megaAbility && dex.abilities.get(megaAbility).onModifyPriority) hi = Math.max(hi, base + 3);
  }
  return [lo, hi, now];
}

// In the absence of an order clue the bench is in permutation order.
// Read just the requested digit. With twelve on a team, even one
// choice of members would otherwise allocate almost 40 million rows.
function benchOrders(known, chosen) {
  const members = [...known, ...chosen];
  const ways = [1];
  for (let i = 1; i <= members.length; i++) ways.push(i * ways[i - 1]);
  return {
    length: ways[members.length],
    at(index) {
      const left = members.slice(), back = [];
      while (left.length) {
        const block = ways[left.length - 1];
        back.push(...left.splice(Math.floor(index / block), 1));
        index %= block;
      }
      return { back, chosen, ends: [] };
    },
  };
}

// Enumerate the bench once for the same preview. The selected
// digit and its notes still belong to each separate play.
function previewOrders(bench, team, leads, sideId, state, beatUps) {
  const duplicate = new Set(bench).size < bench.length;
  const key = state.previews && JSON.stringify([sideId, leads, bench, duplicate && team.map(p => p.details)]);
  const prior = state.previews?.get(key);
  if (prior) return prior;
  // Illusion copies the last Pokemon brought that has not fainted, so one it
  // was shown as goes last - unless it led. Shown as two, the second stood
  // before the first, which had fainted - or a switch moved them: their order
  // is a hidden choice too, the one seen last first.
  const last = (state.disguises?.[sideId] || [])
    .filter(name => !state.reveal[sideId].slice(0, leads).includes(name))
    .map(name => bench.indexOf(name))
    .filter(at => at >= 0);
  const seen = [];
  for (const name of state.reveal[sideId]) {
    let at = bench.indexOf(name);
    if (duplicate && at >= 0 && bench.lastIndexOf(name) !== at) {
      const first = state.unmaskedLines.find(l => l.startsWith('|switch|' + sideId) && identName(l.split('|')[2]) === name);
      if (first) at = switchIndex(team, { name, details: first.split('|')[3] }, () => true);
    }
    if (at >= 0 && !seen.includes(at) && !last.includes(at)) seen.push(at);
  }
  // The leads are the first seen. Who else was brought, and in what order
  // they stand behind the leads, the replay never shows - a move that reads
  // the back of the party, Beat Up, shows only what it read - so it is a
  // hidden choice: those seen there, and the rest from the sheet, in every
  // order. The first is the order they were seen in, then the sheet's.
  const front = seen.slice(0, leads);
  const known = seen.slice(leads);
  const room = Math.max(0, state.sizes[sideId] - last.length - front.length);
  const pool = bench.map((_, i) => i).filter(i => !seen.includes(i) && !last.includes(i));
  const need = Math.max(0, room - known.length);
  const cures = state.rawLines?.some(line => line.startsWith(`|-curestatus|${sideId}: `));
  const partyHits = state.rawLines?.some(line => line.startsWith(`|move|${sideId}`) && line.split('|')[3] === 'Beat Up');
  const disguised = state.sheets?.[sideId]?.members?.some(m => m.illusion) && state.unmaskedLines;
  if (!last.length && !cures && !partyHits && !disguised && (!need || need >= pool.length)) {
    const result = { options: benchOrders(known, need ? pool : []), front };
    state.previews?.set(key, result);
    return result;
  }
  const options = [];
  const seenOrders = new Set();
  const addOrder = (back, chosen, ends) => {
    const key = [...back, ...ends].join(',');
    if (seenOrders.has(key)) return;
    seenOrders.add(key);
    options.push({ back, chosen, ends });
  };
  const lastOrders = permutations(last.slice().reverse());
  for (const chosen of combinations(pool, need)) {
    for (const back of permutations([...known, ...chosen])) {
      for (const ends of lastOrders) addOrder(back, chosen, ends);
    }
    if (last.length) {
      for (const full of permutations([...known, ...chosen, ...last])) addOrder(full, chosen, []);
    }
  }
  // So does a cure of the whole team, which names them in the order they stand in.
  if (options.length > 1 && cures) {
    const fits = opt => curedInOrder([...front, ...opt.back, ...opt.ends].map(at => bench[at]), state.unmaskedLines, sideId);
    options.sort((a, b) => Number(fits(b)) - Number(fits(a)));
  }
  // And the hits of a Beat Up, each as strong as the one it goes by.
  const hits = options.length > 1 && partyHits && beatUps();
  if (hits) {
    const { strengths, scale, screen } = hits;
    const off = new Map(options.map(opt => {
      const order = [...front, ...opt.back, ...opt.ends];
      return [opt, beatUpOff(order.map(at => bench[at]), order.map(at => strengths[at]), state.unmaskedLines, sideId, scale, screen)];
    }));
    options.sort((a, b) => off.get(a) - off.get(b));
  }
  // Prefer a party that can show the later disguises. The hit
  // estimates still order the parties within each group.
  if (disguised) {
    const fits = [];
    const rest = [];
    for (const opt of options) {
      const names = [...front, ...opt.back, ...opt.ends].slice(0, state.sizes[sideId]).map(at => bench[at]);
      if (partyMatchesDisguises(names, state.unmaskedLines, state.rawLines, sideId, state.sheets[sideId], true)) fits.push(opt);
      else rest.push(opt);
    }
    options.splice(0, options.length, ...fits, ...rest);
  }
  const result = { options, front };
  state.previews?.set(key, result);
  return result;
}

// When two teammates have the same nickname, prefer the details
// Showdown printed on entry. A disguise can still need the name alone.
function switchIndex(team, entry, eligible) {
  let first = -1;
  for (const [i, p] of team.entries()) {
    if (identName(p.ident) !== entry.name || !eligible(p, i)) continue;
    if (p.details === entry.details) return i;
    if (first < 0) first = i;
  }
  return first;
}

/**
 * The choice string for one side's current request.
 *
 * Everything legal is read off the live request. Nothing is read off the set's
 * movelist: legality is dynamic, and a locked or disabled
 * move is offered or withheld by the simulator, not by us.
 */
function choiceFor(side, plan, state, notes) {
  const request = side.activeRequest;
  const sideId = side.id;

  if (request.teamPreview) {
    const bench = request.side.pokemon.map(p => identName(p.ident));
    const { options, front } = previewOrders(bench, request.side.pokemon, side.active.length, sideId, state, () => {
      const { battle } = side, attack = battle.dex.moves.get('Beat Up'), { basePowerCallback } = attack;
      const strengths = side.pokemon.map(mon => basePowerCallback?.call(battle, mon, mon, { allies: [mon] }));
      // The simulator can read a different Attack or Defence on a
      // critical hit. Compare the party members on one scale for ordering.
      const values = new Map();
      const scale = (who, stat, stage, critical) => {
        if (!stage) return 1;
        const key = `${who}|${stat}|${stage}|${critical}`;
        if (!values.has(key)) {
          const mon = battle.getSide(identSide(who)).pokemon.find(p => p.name === identName(who));
          values.set(key, mon ? askedDry(battle, () => {
            if (!critical) return mon.calculateStat(stat, stage);
            const asked = Object.create(mon);
            asked.boosts = { ...mon.boosts, [stat]: stage };
            const source = stat === 'atk' ? asked : side.pokemon[0];
            const target = stat === 'def' ? asked : Object.create(side.foe.pokemon[0]);
            let value;
            asked.calculateStat = (...args) => (value = mon.calculateStat(...args));
            const move = battle.dex.getActiveMove(attack.id);
            move.willCrit = true;
            move.allies = [source];
            battle.actions.getDamage(source, target, move);
            return value ?? mon.calculateStat(stat, stage);
          }) / mon.storedStats[stat] : 1);
        }
        return values.get(key);
      };
      // A screen can change the relative strength of a critical hit.
      const scales = new Map();
      const screen = name => {
        if (scales.has(name)) return scales.get(name);
        const effect = battle.dex.conditions.get(name.replace(/^move: /, ''));
        if (!effect.onAnyModifyDamage) return 1;
        const source = side.pokemon[0], target = side.foe.pokemon[0];
        const scale = crit => {
          const move = battle.dex.getActiveMove(attack.id);
          target.getMoveHitData(move).crit = crit;
          return askedDry(battle, () => battle.singleEvent('AnyModifyDamage', effect, { target: target.side }, source, target, move, 100,
            function (...args) {
              this.event.modifier = 1;
              effect.onAnyModifyDamage.apply(this, args);
              return this.event.modifier;
            }));
        };
        scales.set(name, scale(true) / scale(false));
        return scales.get(name);
      };
      return { strengths, scale, screen };
    });
    const { back, chosen, ends } = options.at(options.length > 1 ? state.nextVariantDigit(options.length, true) : 0);
    if (state.sizes[sideId] < bench.length) {
      for (const i of chosen) notes.push(`${sideId} brought a Pokemon that never appeared - assumed ${bench[i]}`);
    }
    const order = [...front, ...back, ...ends].map(at => at + 1);
    return `team ${order.slice(0, state.sizes[sideId]).join(', ')}`;
  }

  if (request.forceSwitch) {
    const pokemon = request.side.pokemon;
    const queue = state.forced[sideId];
    const used = new Set();
    let passesLeft = Math.max(0, request.forceSwitch.filter(Boolean).length - side.battle.canSwitch(side));
    return request.forceSwitch.map((needed, i) => {
      if (!needed) return 'pass';
      const reviving = !!side.slotConditions[i]?.revivalblessing;
      // Match the slot the log names, not merely the order. When both actives
      // faint but only one Pokemon is left, the real choice is `pass, switch N`
      // - and which slot passes is a fact the observed switch records.
      let at = queue.findIndex(entry => entry.slot === i);
      if (at < 0) at = queue.findIndex(entry => entry.slot === undefined);
      if (at < 0) {
        // Nothing observed for this slot. Either the side had no Pokemon left
        // to send (a legal `pass`), or our rolls knocked out someone who
        // survived in reality - in which case the write is rejected and the
        // search hears about it.
        if (!reviving && passesLeft > 0) passesLeft--;
        // Or the battle was over before it entered: the other side's last one came in first
        // and the Spikes knocked that out (Gen 3). Any that can enter will do.
        else if (!reviving && state.closing) {
          const spare = pokemon.findIndex((p, idx) => !used.has(idx) && !p.active && !p.condition.endsWith(' fnt') && !queue.some(entry => entry.name === identName(p.ident)));
          if (spare >= 0) {
            used.add(spare);
            notes.push(`${sideId} chose a replacement that the battle ended before - assumed ${identName(pokemon[spare].ident)}`);
            return `switch ${spare + 1}`;
          }
        }
        return 'pass';
      }
      const entry = queue[at];
      const to = switchIndex(pokemon, entry, (p, idx) => !used.has(idx) &&
        (reviving ? p.condition.endsWith(' fnt') : !p.active && !p.condition.endsWith(' fnt')));
      if (to < 0) {
        // When both an unfainted pivot (Emergency Exit, Eject Pack) and a
        // fainted slot must switch at once with fewer bench Pokemon left than
        // switching slots, the simulator requires `pass` now and raises a
        // second forceSwitch once the pivot reaches the bench.
        const deferrable = !reviving && passesLeft > 0 && pokemon.some((p, idx) =>
          idx !== i && p.active && !p.condition.endsWith(' fnt') && request.forceSwitch[idx]
          && identName(p.ident) === entry.name
          && (idx < i ? used.size > 0 : queue.some((e, q) => q !== at && (e.slot === idx || e.slot === undefined))));
        if (deferrable) {
          passesLeft--;
          return 'pass';
        }
        queue.splice(at, 1);
        const deadBench = !reviving ? pokemon.findIndex((p, idx) => !used.has(idx) && !p.active && identName(p.ident) === entry.name) : -1;
        if (deadBench >= 0) {
          used.add(deadBench);
          return `switch ${deadBench + 1}`;
        }
        state.unsatisfied = `${sideId} switched in ${entry.name}, which is not on the bench`;
        return 'pass';
      }
      // A revival heal may omit the slot even for a fallen active.
      // The request tells us whether the simulator returns it at once.
      // Only a revived bench member needs a later switch choice to enter.
      if (reviving && pokemon[to].active && queue[at + 1]?.slot === to && queue[at + 1].name === entry.name) {
        queue.splice(at + 1, 1);
      }
      queue.splice(at, 1);
      used.add(to);
      return `switch ${to + 1}`;
    }).join(', ');
  }

  // Aiming at a fainted ally prints its name. With nobody left to
  // aim at, Showdown's automatic choice can instead print null.
  if (side.active.length > 1 && side.active.filter(p => p && !p.fainted).length === 1 &&
      request.active.some((slot, i) => {
        const action = plan.actions[sideId][i];
        return action?.noTarget && action.needsTarget && slot?.moves?.find(m => !m.disabled)?.id === action.moveid;
      })) return 'default';

  return request.active.map((slot, i) => {
    const own = request.side.pokemon[i];
    // A Tatsugiri inside its Dondozo still gets a request, and the simulator passes for it.
    if (!slot || !slot.moves || own?.condition?.endsWith(' fnt') || own?.commanding) return 'pass';

    const wantedSwitch = plan.switches[sideId][i];
    if (wantedSwitch) {
      const at = switchIndex(request.side.pokemon, wantedSwitch, p => !p.active);
      if (at >= 0) return `switch ${at + 1}`;
    }

    const action = plan.actions[sideId][i];
    // One that Pursuit knocked out on its way out never shows who was to come
    // in for it, and nothing after depends on who that was.
    if (!action && plan.leaving.has(`${sideId}:${i}`)) {
      const at = request.side.pokemon.findIndex(p => !p.active && !p.condition.endsWith(' fnt') &&
        !plan.switches[sideId].some(entry => entry?.name === identName(p.ident)));
      if (at >= 0) return `switch ${at + 1}`;
    }
    const transform = action?.zMove ? ' zmove'
      : plan.teras.has(`${sideId}:${i}`) && slot.canTerastallize ? ' terastallize'
      : plan.megas.has(`${sideId}${'abc'[i]}`) && slot.canMegaEvo ? ' mega' : '';

    if (!action || action.encored) {
      // Nothing executed for this slot - it fainted before acting, was flinched
      // or fully paralysed, or the battle ended before its action ran - or
      // Encore replaced what it chose before it moved. Which legal move and
      // target was chosen is a search variable; moves whose priority fits the
      // turn's action order and any recovered charging move come first.
      notes.push(`${sideId} slot ${i + 1} made an invisible choice - substituted a legal move`);
      state.invisible = true;
      const battle = side.battle;
      const order = plan.order || [];
      const reordered = new Set(plan.reordered || []);
      const ownKey = `${sideId}:${i}`;
      const at = order.findIndex(e => e.side === sideId && e.slot === i);
      const pos = at < 0 ? order.length : at;
      let minPrio = -Infinity;
      let maxPrio = Infinity;
      // At one priority the faster acts first, so there only another fits
      // between two whose Speeds are the wrong way round.
      const paceOf = e => askedDry(battle, () => battle.getSide(e.side).active[e.slot]?.getActionSpeed());
      const pace = paceOf({ side: sideId, slot: i });
      const crossed = new Set();
      if (!reordered.has(ownKey)) {
        for (const e of order.slice(0, pos)) {
          if (e.kind !== 'move' || reordered.has(`${e.side}:${e.slot}`)) continue;
          const range = priorityRange(battle, e.side, e.slot, e.moveid, plan);
          maxPrio = Math.min(maxPrio, range[1]);
          if (pace > paceOf(e)) crossed.add(range[2]);
        }
        if (order[pos]?.kind === 'cant') {
          for (const e of order.slice(pos + 1)) {
            if (e.kind !== 'move' || reordered.has(`${e.side}:${e.slot}`)) continue;
            const range = priorityRange(battle, e.side, e.slot, e.moveid, plan);
            minPrio = Math.max(minPrio, range[0]);
            if (pace < paceOf(e)) crossed.add(range[2]);
          }
        }
        if (minPrio > maxPrio) { minPrio = -Infinity; maxPrio = Infinity; }
      }
      // When something changed the choice before it ran, the move the
      // replay names and the position it hit are still good first tries.
      // Keep every other legal move and target in the radix.
      const shown = action?.recovered || (state.openSheet && action?.target);
      const loc = shown && action.target ? targetLoc(side, action.target) : null;
      const hint = plan.hints?.[sideId][i] || order[at]?.tried;
      const named = order[at]?.chosen && slot.moves.some(m => m.id === hint && !m.disabled);
      const usable = slot.moves
        .map((m, j) => {
          const [lo, hi, prio] = priorityRange(battle, sideId, i, m.id, plan);
          const miss = hi < minPrio ? minPrio - hi : lo > maxPrio ? lo - maxPrio : 0;
          // A powered choice can be offered even when its ordinary
          // slot is disabled. Being knocked out hides it completely.
          const powered = m.disabled && !action && !transform && slot.canZMove?.[j];
          // A field effect may already put the move outside the order
          // its base priority would fit. Try one that fits now before
          // the Speed comparison, which can still change this turn.
          return { ...m, j, prio, miss, powered, outside: prio < minPrio || prio > maxPrio };
        })
        .filter(m => (!m.disabled || m.powered) && (!named || m.id === hint))
        .sort((a, b) => Number(b.id === hint) - Number(a.id === hint) || a.miss - b.miss
          || Number(a.outside) - Number(b.outside)
          || Number(crossed.has(a.prio)) - Number(crossed.has(b.prio))
          || (shown ? Number(b.id === action.moveid) - Number(a.id === action.moveid) : 0)
          || Math.abs(a.prio) - Math.abs(b.prio)
          || state.selfSwitchLast(a, b)
          || a.j - b.j);
      const options = [];
      for (const m of usable) {
        const mode = m.powered ? ' zmove' : transform;
        for (const suffix of targetOptions(side, i, m.powered?.target || m.target, loc)) {
          const target = suffix && /^ [+-]\d+$/.test(suffix) ? suffix : null;
          options.push({ str: `move ${m.j + 1}${suffix}${mode}`, base: `move ${m.j + 1}${mode}`, target, prio: m.prio, miss: m.miss });
        }
      }
      if (!options.length) return 'pass';
      const picked = options[state.nextVariantDigit(options.length, true, ownKey, options)];
      state.invisiblePrios.push({ key: ownKey, ability: side.active[i]?.ability, prio: picked.prio, miss: picked.miss,
        disabled: slot.moves.filter(m => m.disabled).map(m => m.id), lowest: Math.min(...usable.map(m => m.prio)) });
      return picked.str;
    }

    const offered = action.zMove ? slot.canZMove || [] : slot.moves;
    // A hidden disable can force Struggle without rejecting the
    // request. Its missing action may first show up on the partner.
    const actor = side.active[i];
    if (actor?.moveSlots.some(m => m.id === action.moveid && m.disabled === 'hidden')) (state.disabled ||= []).push(actor);
    const matches = [];
    for (const [j, m] of offered.entries()) {
      if (!m) continue;
      if (action.zBase ? slot.moves[j]?.id === action.zBase :
          (action.zMove ? toID(m.move) : m.id) === action.moveid) matches.push(j);
    }
    const at = matches.length > 1 ? matches[state.nextVariantDigit(matches.length, false)] : matches[0] ?? -1;
    // Imprison disables a foe's moves without telling its player: the request
    // still offers them, and choosing one makes the Pokemon Struggle.
    // The choice is read before it is turned into Struggle, so a move that
    // takes a target is written with one.
    if (at < 0 && action.moveid === 'struggle' && slot.moves.length) return `move 1${targetOptions(side, i, slot.moves[0].target)[0]}${transform}`;
    if (at < 0) {
      // The simulator is not offering the move the log says was used. That is a
      // real divergence, not something to paper over.
      state.unsatisfied = `${sideId} slot ${i + 1} used ${action.moveid}, which the simulator did not offer`;
      return `move 1${targetOptions(side, i, slot.moves[0]?.target)[0]}${transform}`;
    }

    const moveTarget = offered[at].target;
    let suffix = '';
    if (moveTarget && CHOOSABLE_TARGETS.has(moveTarget)) {
      // The target shown is where the move landed. Redirection can
      // make the player's choice different, so try that slot first.
      const loc = action.target ? targetLoc(side, action.aimed || action.target) : null;
      const options = targetOptions(side, i, moveTarget, loc);
      // Failed choices can look alike but leave different PP. Prefer a
      // foe without a deduction handler over a guess from a later use.
      const guess = action.landsOn && !action.aimed && !side.battle.dex.moves.get(action.moveid).flags.charge;
      if ((!action.target || guess) && options.length > 1) {
        const extra = suffix => side.foe.active[Number(suffix) - 1]?.getAbility().onDeductPP;
        if (extra(options[0])) {
          const free = options.findIndex(s => Number(s) > 0 && !extra(s));
          if (free > 0) options.unshift(...options.splice(free, 1));
        }
      }
      if (action.redirected && options[0] === ` ${loc > 0 ? '+' : ''}${loc}`) options.push(options.shift());
      // A fainted target can lose the letter of its position but
      // still name the ally's side. Prefer a legal choice on that side.
      if (loc === null && action.target && identSide(action.target) === sideId) {
        options.sort((a, b) => Number(b.startsWith(' -')) - Number(a.startsWith(' -')));
      }
      const specOpts = options.length > 1
        ? options.map(s => ({ str: `move ${at + 1}${s}${transform}`, base: `move ${at + 1}${transform}`, target: s && /^ [+-]\d+$/.test(s) ? s : null }))
        : null;
      suffix = options[state.nextVariantDigit(options.length, false, `${sideId}:${i}`, specOpts)];
    }
    return `move ${at + 1}${suffix}${transform}`;
  }).join(', ');
}

/**
 * The input line that ends the battle the way the observed one ended, when no
 * Pokemon decided it: a forfeit or the timer leaves `|win|` (or `|tie`) as the
 * last line while the simulator is still waiting for choices. The room's own
 * announcement is filtered by `battleLines`; the recipe says `>forcelose`.
 */
function forcedEnding(segment, sides) {
  const lines = battleLines(segment);
  const last = lines[lines.length - 1] || '';
  if (last === '|tie') return '>forcetie';
  const won = /^\|win\|(.*)$/.exec(last);
  const loser = won && sides.find(s => s.name !== won[1]);
  return loser ? `>forcelose ${loser.id}` : null;
}

/**
 * The lines a raw log slice shows on one channel. A prefix slice cut inside an
 * unfinished `|split|p[1-4]` triplet drops the incomplete split so
 * `extractChannelMessages` never emits the raw `|split|` header or secret half.
 */
function onChannel(raw, channel) {
  let end = raw.length;
  if (end >= 1 && /^\|split\|p[1-4]$/.test(raw[end - 1])) end -= 1;
  else if (end >= 2 && /^\|split\|p[1-4]$/.test(raw[end - 2])) end -= 2;
  const slice = end === raw.length ? raw : raw.slice(0, end);
  return extractChannelMessages(slice.join('\n'), [channel])[channel];
}

// ------------------------------------------------- HP displays and dry runs

/** The failing turn's hidden choices a die that decides it later is judged under. */
const MAX_OUTCOMES = 4;
/** Backtracks to a die that brings a failing non-HP line closer, per rebuild. */
export const DIE_BACKTRACKS = 4;
/** Combinations of a turn's invisible choices walked, per turn. */
export const MAX_VARIANTS = 256;

/** A damage roll has sixteen faces; face 0 is full damage. */
export const ROLLS = 16;
// The probes a lookahead spends on each turn it searches (`reconstruct`).
const LOOKAHEAD_PROBES = 32;

/**
 * An HP display as a number that only ever grows with HP, so the values behind
 * one display form a single interval. Champions shades `20/100` and `50/100` by
 * which side of the fifth or the half they fall (`sim/pokemon.ts:2070`).
 */
export function hpRank(token, exact) {
  if (token === '0') return { rank: 0, max: null };
  const m = /^(\d+)\/(\d+)([a-z]?)$/.exec(token);
  if (!m) return null;
  if (exact) return { rank: Number(m[1]), max: Number(m[2]) };
  const pct = Number(m[1]);
  const upper = (pct === 20 && m[3] === 'y') || (pct === 50 && m[3] === 'g');
  return { rank: 1 + 2 * pct + (upper ? 1 : 0), max: null };
}

/** Item and volatile state, captured so a dry run can hand it back untouched. */
export function snapItems(list) {
  return list.map(p => [p, {
    item: p.item,
    itemState: { ...p.itemState },
    lastItem: p.lastItem,
    usedItemThisTurn: p.usedItemThisTurn,
    ateBerry: p.ateBerry,
    volatiles: { ...p.volatiles },
    // A power callback can advance a counter in an existing volatile.
    // The effect handler can hold its state by identity across the probe.
    states: Object.values(p.volatiles).map(state => [state, { ...state }]),
    abilityState: { ...p.abilityState },
  }]);
}

function restoreInPlace(target, source) {
  for (const key of Object.keys(target)) if (!(key in source)) delete target[key];
  Object.assign(target, source);
}

export function restoreItems(snap) {
  for (const [p, s] of snap) {
    p.item = s.item;
    restoreInPlace(p.itemState, s.itemState);
    p.lastItem = s.lastItem;
    p.usedItemThisTurn = s.usedItemThisTurn;
    p.ateBerry = s.ateBerry;
    restoreInPlace(p.volatiles, s.volatiles);
    for (const [state, fields] of s.states) restoreInPlace(state, fields);
    restoreInPlace(p.abilityState, s.abilityState);
  }
}

/**
 * A copy of an in-flight move that a dry run may change freely. Plain data on
 * it is copied; the simulator's own entries - abilities, items, conditions,
 * species, all frozen - and live objects such as a Pokemon are shared, because
 * handlers compare them by identity (`move.typeChangerBoosted === this.effect`).
 */
export function cloneMove(move) {
  const out = Object.create(Object.getPrototypeOf(move));
  for (const key of Object.keys(move)) out[key] = copyData(move[key]);
  return out;
}

function copyData(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  if (Array.isArray(value)) return value.map(copyData);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out = {};
  for (const key of Object.keys(value)) out[key] = copyData(value[key]);
  return out;
}

/** Hand a move back the fields a `cloneMove` snapshot of it had. */
export function restoreMove(move, snap) {
  for (const key of Object.keys(move)) if (!(key in snap)) delete move[key];
  for (const key of Object.keys(snap)) move[key] = copyData(snap[key]);
}

/**
 * Run `fn` and hand back the dice it threw, as the RNG engine's trace rows. A
 * battle already tracing keeps every row where it was written.
 */
export function withDice(st, fn) {
  if (st.trace) {
    const start = st.trace.length;
    const value = fn();
    return { value, thrown: st.trace.slice(start) };
  }
  st.trace = [];
  try {
    const value = fn();
    return { value, thrown: st.trace };
  } finally {
    st.trace = null;
  }
}

/**
 * The battle log as a dry run found it. Lines are only ever appended, except
 * the last move line, which `attrLastMove` extends in place - Fickle Beam's
 * `[anim]` tag.
 */
export function saveLog(battle) {
  const length = battle.log.length;
  const at = battle.lastMoveLine;
  const line = battle.log[at];
  return () => {
    battle.log.length = length;
    battle.lastMoveLine = at;
    if (at >= 0 && at < length) battle.log[at] = line;
  };
}

/** Swap an own method in, returning the undo. Mods install some methods per instance. */
export function override(obj, name, fn) {
  const had = Object.prototype.hasOwnProperty.call(obj, name);
  const prev = obj[name];
  obj[name] = fn;
  return () => { if (had) obj[name] = prev; else delete obj[name]; };
}

// Showdown asks for a listener on each active Pokemon several times per
// event. Only remember an empty list. A listener itself carries mutable
// state, a holder, ordering information and a callback into that battle.
// Battle.findPokemonEventHandlers looks at these effect identities only,
// in every mod that keeps the method, except on duration queries. Look them
// up afresh for every event: calling a handler can change any of them.
const missesByDex = new WeakMap();
const LAST_ENTRY = Symbol('emptyHandlerEntry');
const LAST_COND = Symbol('emptyCondEntry');
function sameEffects(entry, p, slots) {
  if (entry.species !== p.baseSpecies || entry.status !== p.status ||
      entry.ability !== p.ability || entry.item !== p.item) return false;
  if (!sameIds(entry.volatiles, p.volatiles)) return false;
  return slots ? sameIds(entry.slots, slots) : entry.slots.length === 0;
}
function sameIds(ids, held) {
  const n = ids.length;
  if (n === 0) {
    for (const _ in held) return false;
    return true;
  }
  let i = 0;
  for (const id in held) {
    if (i >= n || ids[i++] !== id) return false;
  }
  return i === n;
}

// The names an event is asked under, spelt once: a name put together for
// every look-up is a new string to be hashed each time.
const eventNames = new Map();
const nameToId = new Map();
let nextNameId = 0;
function nameIdOf(name) {
  let id = nameToId.get(name);
  if (id === undefined) {
    id = nextNameId++;
    nameToId.set(name, id);
  }
  return id;
}
function markEmpty(entry, id) {
  let buf = entry.empty;
  if (id >= buf.length) {
    const next = new Uint8Array(Math.max(buf.length * 2, id + 64));
    next.set(buf);
    entry.empty = buf = next;
  }
  buf[id] = 1;
}
const UNPREFIXED = ['BeforeTurn', 'Update', 'Weather', 'WeatherChange', 'TerrainChange'];
function namesOf(event) {
  let names = eventNames.get(event);
  if (!names) {
    const [on, ally, any, foe, source] = Object.keys(Object.fromEntries(
      ['', 'Ally', 'Any', 'Foe', 'Source'].map(who => [`on${who}${event}`, 0])));
    eventNames.set(event, names = {
      on, ally, any, foe, source,
      onId: nameIdOf(on), allyId: nameIdOf(ally), anyId: nameIdOf(any), foeId: nameIdOf(foe), sourceId: nameIdOf(source),
      prefixed: !UNPREFIXED.includes(event),
    });
  }
  return names;
}

const watches = new WeakMap();

/**
 * Returns a watch. A hook that records what the simulator asks of each
 * Pokemon's effects (`getCallback`) sets its `asked(pokemon, name)`, and one
 * that records the look-ups themselves (`findPokemonEventHandlers`) its
 * `skipped(pokemon, name)`: a remembered miss calls them in place of what it
 * saves.
 */
export function rememberEmptyHandlers(battle, verify) {
  if (watches.has(battle)) return watches.get(battle);
  const find = battle.findPokemonEventHandlers;
  const dex = battle.dex;
  const watch = { asked: null, skipped: null };
  if (find !== Battle.prototype.findPokemonEventHandlers ||
      battle.getCallback !== Battle.prototype.getCallback) return watch;
  watches.set(battle, watch);
  let memory = missesByDex.get(dex);
  if (!memory) missesByDex.set(dex, memory = { species: new WeakMap(), side: [], field: [] });
  const remember = (states, entry, most) => {
    if (states.length >= most) states.shift();
    states.push(entry);
    return entry;
  };
  // What is known of the effects a Pokemon holds now, or null if something
  // other than the simulator answers for them.
  const protoGetStatus = Pokemon.prototype.getStatus;
  const protoGetItem = Pokemon.prototype.getItem;
  const protoGetAbility = Pokemon.prototype.getAbility;
  const protoAlliesAndSelf = Pokemon.prototype.alliesAndSelf;
  const protoFoes = Pokemon.prototype.foes;
  const protoSideAllies = Side.prototype.allies;
  const protoSideFoes = Side.prototype.foes;
  const protoSideActiveTeam = Side.prototype.activeTeam;
  const stdGameType = battle.gameType !== 'multi' && battle.gameType !== 'freeforall';
  const entryOf = p => {
    if (p.battle !== battle ||
        p.getStatus !== protoGetStatus || p.getItem !== protoGetItem ||
        p.getAbility !== protoGetAbility) return null;
    const slots = p.side.slotConditions[p.position];
    let entry = p[LAST_ENTRY];
    if (!entry || entry.dex !== dex || entry.species !== p.baseSpecies || entry.status !== p.status ||
        entry.ability !== p.ability || entry.item !== p.item || !sameIds(entry.volatiles, p.volatiles) ||
        !(slots ? sameIds(entry.slots, slots) : entry.slots.length === 0)) {
      let states = memory.species.get(p.baseSpecies);
      if (!states) memory.species.set(p.baseSpecies, states = []);
      entry = null;
      for (let i = 0; i < states.length; i++) {
        if (sameEffects(states[i], p, slots)) { entry = states[i]; break; }
      }
      if (!entry) {
        entry = remember(states, {
          dex, species: p.baseSpecies, status: p.status, ability: p.ability, item: p.item,
          volatiles: Object.keys(p.volatiles), slots: slots ? Object.keys(slots) : [],
          empty: new Uint8Array(Math.max(256, nextNameId + 64)),
        }, 16);
      }
      p[LAST_ENTRY] = entry;
    }
    return entry;
  };
  const lookup = function (p, name, key) {
    const entry = key || name === 'onSwitchIn' || this !== battle ? null : entryOf(p);
    if (!entry) return find.call(this, p, name, key);
    const id = nameIdOf(name);
    if (entry.empty[id]) {
      if (verify && find.call(this, p, name, key).length) {
        throw new Error(`Simulator found a handler for a cached miss on ${p.fullname} ${name}`);
      }
      if (watch.asked) watch.asked(p, name);
      // findEventHandlers appends other listeners to the returned array.
      return [];
    }
    const handlers = find.call(this, p, name, key);
    if (!handlers.length) markEmpty(entry, id);
    return handlers;
  };
  // Keep the hooks out of snapshots and state signatures.
  const install = (name, value) =>
    Object.defineProperty(battle, name, { value, configurable: true, writable: true });
  install('findPokemonEventHandlers', lookup);

  // An event asks every active Pokemon under two or three names, then the
  // sides, the field and the format, and most often nothing listens. Ask the
  // same in the same order as Battle.findEventHandlers, reading what each
  // holds once. A battle of more than two sides, or with listeners of its
  // own, is the simulator's to go through.
  const findAll = battle.findEventHandlers;
  const own = Battle.prototype;
  if (findAll !== own.findEventHandlers || battle.findSideEventHandlers !== own.findSideEventHandlers ||
      battle.findFieldEventHandlers !== own.findFieldEventHandlers ||
      battle.findBattleEventHandlers !== own.findBattleEventHandlers) return watch;
  const ask = (handlers, p, entry, name, id, askedFn, skippedFn) => {
    if (entry && entry.empty[id]) {
      if (askedFn) askedFn(p, name);
      if (skippedFn) skippedFn(p, name);
    } else {
      const found = battle.findPokemonEventHandlers(p, name);
      for (let i = 0; i < found.length; i++) handlers.push(found[i]);
    }
  };
  const conditionsOf = (holder, states, conditions, weather, terrain) => {
    let entry = holder[LAST_COND];
    if (!entry || entry.dex !== dex || entry.weather !== weather || entry.terrain !== terrain || !sameIds(entry.ids, conditions)) {
      entry = null;
      for (let i = 0; i < states.length; i++) {
        const e = states[i];
        if (e.weather === weather && e.terrain === terrain && sameIds(e.ids, conditions)) { entry = e; break; }
      }
      if (!entry) {
        entry = remember(states, {
          dex, weather, terrain, ids: Object.keys(conditions),
          empty: new Uint8Array(Math.max(256, nextNameId + 64)),
        }, 32);
      }
      holder[LAST_COND] = entry;
    }
    return entry;
  };
  const askSide = (handlers, holder, entry, name, id) => {
    if (entry.empty[id]) return;
    const found = battle.findSideEventHandlers(holder, name);
    if (!found.length) markEmpty(entry, id);
    else for (let i = 0; i < found.length; i++) handlers.push(found[i]);
  };
  const askField = (handlers, holder, entry, name, id) => {
    if (entry.empty[id]) return;
    const found = battle.findFieldEventHandlers(holder, name);
    if (!found.length) markEmpty(entry, id);
    else for (let i = 0; i < found.length; i++) handlers.push(found[i]);
  };
  const hasAnyKey = obj => {
    for (const _ in obj) return true;
    return false;
  };
  const LIVENESS = Symbol.for('encoreable.liveness');
  const liveness = Side.prototype.allies[LIVENESS];
  const isAlive = p => {
    if (!p) return false;
    if (!liveness) return !!p.hp;
    liveness(1);
    try { return !!p.hp; } finally { liveness(-1); }
  };
  const events = function (target, event, source) {
    if (this !== battle || battle.sides.length > 2 || battle.events ||
        Array.isArray(target) || target instanceof Side) return findAll.call(this, target, event, source);
    const { on, ally, any, foe, source: bySource, onId, allyId, anyId, foeId, sourceId, prefixed } = namesOf(event);
    const askedFn = watch.asked;
    const skippedFn = watch.skipped;
    const handlers = [];
    let side = null;
    if (target instanceof Pokemon && (target.isActive || source?.isActive)) {
      side = target.side;
      const entry = entryOf(target);
      ask(handlers, target, entry, on, onId, askedFn, skippedFn);
      if (prefixed) {
        // Through the simulator's own methods when wrapped; on standard 2-side
        // battles with unwrapped prototype methods, scan active slots directly
        // while preserving evidence's liveness depth around the hp check.
        const fast = stdGameType
          && target.alliesAndSelf === protoAlliesAndSelf
          && target.foes === protoFoes
          && side.allies === protoSideAllies
          && side.foes === protoSideFoes
          && side.activeTeam === protoSideActiveTeam
          && side.foe?.allies === protoSideAllies
          && side.foe?.activeTeam === protoSideActiveTeam;
        if (fast) {
          const ownActive = side.active;
          for (let i = 0; i < ownActive.length; i++) {
            const p = ownActive[i];
            if (!isAlive(p)) continue;
            const its = p === target ? entry : entryOf(p);
            ask(handlers, p, its, ally, allyId, askedFn, skippedFn);
            ask(handlers, p, its, any, anyId, askedFn, skippedFn);
          }
          const foeActive = side.foe.active;
          for (let i = 0; i < foeActive.length; i++) {
            const p = foeActive[i];
            if (!isAlive(p)) continue;
            const its = entryOf(p);
            ask(handlers, p, its, foe, foeId, askedFn, skippedFn);
            ask(handlers, p, its, any, anyId, askedFn, skippedFn);
          }
        } else {
          const allies = target.alliesAndSelf();
          for (let i = 0; i < allies.length; i++) {
            const p = allies[i];
            const its = p === target ? entry : entryOf(p);
            ask(handlers, p, its, ally, allyId, askedFn, skippedFn);
            ask(handlers, p, its, any, anyId, askedFn, skippedFn);
          }
          const foes = target.foes();
          for (let i = 0; i < foes.length; i++) {
            const p = foes[i];
            const its = entryOf(p);
            ask(handlers, p, its, foe, foeId, askedFn, skippedFn);
            ask(handlers, p, its, any, anyId, askedFn, skippedFn);
          }
        }
      }
    }
    if (source && prefixed) ask(handlers, source, entryOf(source), bySource, sourceId, askedFn, skippedFn);
    if (side) {
      const sides = battle.sides;
      for (let i = 0; i < sides.length; i++) {
        const each = sides[i];
        if (!hasAnyKey(each.sideConditions)) continue;
        const entry = conditionsOf(each, memory.side, each.sideConditions, '', '');
        if (!entry.ids.length) continue;
        if (each === side) askSide(handlers, each, entry, on, onId);
        else if (prefixed) askSide(handlers, each, entry, foe, foeId);
        if (prefixed) askSide(handlers, each, entry, any, anyId);
      }
    }
    const { field } = battle;
    if (field.weather || field.terrain || hasAnyKey(field.pseudoWeather)) {
      askField(handlers, field,
        conditionsOf(field, memory.field, field.pseudoWeather, field.weather, field.terrain), on, onId);
    }
    if (battle.format[on] !== undefined) {
      const found = battle.findBattleEventHandlers(on);
      for (let i = 0; i < found.length; i++) handlers.push(found[i]);
    }
    if (verify) {
      const real = findAll.call(this, target, event, source);
      if (real.length !== handlers.length || real.some((h, i) => h.effect !== handlers[i].effect ||
          h.effectHolder !== handlers[i].effectHolder || h.state !== handlers[i].state ||
          typeof h.callback !== typeof handlers[i].callback)) {
        throw new Error(`Simulator found other handlers for ${event} on ${target}`);
      }
    }
    return handlers;
  };
  install('findEventHandlers', events);
  return watch;
}

// ------------------------------------------------------------ per-draw control

/**
 * The draws one segment consumed, as `{ i, lo, hi, value }`.
 *
 * `from`/`to` are the arguments the simulator handed `random()`: one of them is
 * a bare face count, both of them are a half-open range. Float draws and
 * one-faced ranges are dropped - there is nothing to choose.
 */
function drawsOf(trace, seg) {
  const rows = [];
  for (const { i, from, to, value, mark, at, chance, chanceNum, noop, preparing } of trace || []) {
    if (mark !== seg || from < 0) continue;
    const lo = to < 0 ? 0 : from;
    const hi = (to < 0 ? from : to) - 1;
    if (hi <= lo) continue;
    rows.push({ i, lo, hi, value, at, preparing, chance: !!chance, chanceNum: chanceNum ?? null, noop: !!noop });
  }
  return rows;
}

// A different unseen choice can change how many dice Showdown throws
// before the very first move. Find a settled draw at the same log line
// with the same shape. Never carry the rest of a shifted suffix blind.
// These are guesses only. The new play must beat the old one.
function shiftedPins(base, draws, t, cut) {
  const pins = {}, turns = {};
  let shifted = false;
  for (const [k, value] of Object.entries(base.subs)) {
    if (base.subTurn[k] === t && Number(k) >= cut) continue;
    pins[k] = value;
    turns[k] = base.subTurn[k];
  }
  // An unforced face from the original play can be just as important
  // as a pinned one when the generator is now several draws ahead.
  let start = 0;
  for (const x of base.trace) {
    if (x.i < cut || x.noop) continue;
    while (start < draws.length && draws[start].at < x.at) start++;
    for (let i = start; i < draws.length && draws[i].at === x.at; i++) {
      const d = draws[i];
      if (d.i < cut || d.noop || d.lo !== x.lo || d.hi !== x.hi ||
          d.chance !== x.chance || d.chanceNum !== x.chanceNum) continue;
      start = i + 1;
      if (d.i !== x.i && d.value !== x.value) shifted = true;
      if (d.i !== x.i || base.subTurn[x.i] === t) {
        pins[d.i] = x.value;
        turns[d.i] = t;
      }
      break;
    }
  }
  return shifted ? { pins, turns } : null;
}

/**
 * The values worth trying for one draw.
 *
 * Both extremes settle every binary decision, because accuracy, crit and every
 * proc are `random(d) < n` (`sim/prng.ts:116`) - which side of the line the draw
 * falls on is the whole question. A small range is enumerated outright: that is
 * the damage roll's 16 bands, a multi-hit `sample`, a sleep duration, a speed
 * tie's shuffle.
 *
 * A draw `steer` has already read off the observed turn is not enumerated: a
 * damage roll offers one roll per HP it could leave that prints the line its
 * hit is about to print, a crit only the face that makes it agree.
 */
function chanceFlip({ lo, hi, value, chanceNum }) {
  if (chanceNum === null || chanceNum === undefined || lo !== 0) return null;
  const span = hi - lo + 1;
  if (chanceNum <= 0 || chanceNum >= span) return [];
  return value < chanceNum ? [hi] : [lo];
}

function candidates(draw, steer = null, wide = false) {
  if (draw.noop) return [];
  const { i, lo, hi, value, chance } = draw;
  const fits = steer?.get(i);
  if (fits?.suggestion) return [...new Set([...fits.reps, ...candidates(draw, null, wide)])];
  if (fits) return fits.reps;
  const flip = chanceFlip(draw);
  if (flip !== null) return flip;
  const span = hi - lo + 1;
  // A wide die is tried at both ends, which settle a chance. Asked for `wide`,
  // one that is no chance is tried at eighths between them too: a die cut into
  // bands - Effect Spore's sleep, paralysis or poison out of a hundred - needs
  // a face inside each band.
  const all = span <= 16 ? Array.from({ length: span }, (_, k) => lo + k)
    : !wide || chance ? [lo, hi]
      : [...new Set([lo, hi, ...Array.from({ length: 7 }, (_, k) => lo + Math.round((span - 1) * (k + 1) / 8))])];
  return all.filter(v => v !== value);
}

/**
 * One rebuilt turn against the observed one, as the lines each side of the
 * comparison sees.
 *
 * The pre-turn allowlist only applies before turn 1. A turn the evidence has
 * proved is compared exact, as far as it was proved: the omniscient view line
 * for line up to there, the observed one after.
 */
/** Where each kind of line that shows a Pokemon's HP shows it. */
export const HP_FIELD = { '-damage': 3, '-heal': 3, '-sethp': 3, switch: 4, drag: 4, replace: 4 };

/**
 * Two lines that differ at most in the HP a Pokemon is shown on, its status
 * included: the same handler writing for the same Pokemon.
 */
export function sameButHp(a, b) {
  if (a === b) return true;
  const x = String(a || '').split('|');
  const y = String(b || '').split('|');
  const at = HP_FIELD[x[1]];
  if (at === undefined || x.length !== y.length || x[1] !== y[1]) return false;
  const status = token => String(token || '').split(' ').slice(1).join(' ');
  return x.every((part, i) => (i === at ? status(part) === status(y[i]) : part === y[i]));
}

// How far apart the HP of two such lines is, as a share of the whole. Also where one is a knockout.
const hpApart = (a, b) => {
  const [x, y] = [a, b].map(line => String(line || '').split('|')), at = HP_FIELD[x[1]];
  if (at === undefined || x.length !== y.length || !x.every((part, i) => i === at || part === y[i])) return 0;
  const [p, q] = [x[at], y[at]].map(token => token.split(' ')), share = ([hp]) => (hp === '0' ? 0 : hp.split('/')[0] / parseInt(hp.split('/')[1], 10));
  return p.slice(1).join() === q.slice(1).join() || p[0] === '0' || q[0] === '0' ? Math.abs(share(p) - share(q)) || 0 : 0;
};

// Whether the hit on that line can go by a point of HP that a percentage hides: a power that reads it
// (Water Spout, Brine), or an ability that waits for a half or a third of its user's.
const goesByHp = ({ segments, dex }, t, index) => {
  const lines = observedTurns.get(segments[t]) || [], at = lines.slice(0, index).findLastIndex(line => line.startsWith('|move|'));
  const [, , user, move] = (lines[at] || '').split('|');
  if (!user) return false;
  const { basePowerCallback, onBasePower } = dex.moves.get(move);
  if (/\bhp\b/.test(`${basePowerCallback} ${onBasePower}`)) return true;
  for (let k = t, turn = lines.slice(0, at); k >= 0; turn = segments[--k] || []) {
    const [, kind, , ...rest] = (turn.findLast(line => HP_FIELD[line.split('|')[1]] && line.split('|')[2]?.slice(4) === user.slice(4) && identSide(line.split('|')[2]) === identSide(user)) || '').split('|');
    const hp = kind && /^(\d+)\/(\d+)/.exec(rest[HP_FIELD[kind] - 3]);
    if (hp) return [1 / 3, 1 / 2].some(part => Math.abs(hp[1] / hp[2] - part) < 0.015);
  }
  return false;
};

const pastHp = (want, got) => got.map((line, i) =>
  line !== want[i] && i < want.length && sameButHp(want[i], line) ? want[i] : line);

// The observed turn stays what it is over every rebuild.
const abilityTurns = new WeakMap(), observedTurns = new WeakMap(), delayedTurns = new WeakMap(), looseTurns = new WeakSet();

/**
 * A turn as the observed log has it (`wantHard`) and as the rebuilt one printed
 * it (`gotHard`), on the lines the comparison is made on. From turn
 * `lenientFrom` on, a rebuilt line that shows only another HP than the observed
 * one counts as the observed line: a rebuild that reads past HP figures to a
 * lookahead (`reconstruct`'s `lookahead`), which proves nothing.
 */
function compareTurn({ segments, exact, channel, lenientFrom = Infinity }, k, slice) {
  const soft = (line) => {
    const kind = String(line).split('|')[1];
    return k === 0 && SOFT_PRETURN.has(kind);
  };
  const hard = lines => battleLines(lines).filter(l => !soft(l));
  const seen = segments[k] || [];
  if (!observedTurns.has(seen)) {
    const lines = hard(seen);
    observedTurns.set(seen, lines);
    const abilities = [...publishedAbilities(seen)];
    if (abilities.length) abilityTurns.set(seen, abilities);
    const order = lines.some(l => l.startsWith('|-enditem|') || l.startsWith('|-end|') || l.includes('|[wisher] ') || l.startsWith('|-terastallize|') || l.endsWith('|perish0')) && delayedOrder(segments[0], lines);
    if (order) delayedTurns.set(seen, order);
    if (lines.some(l => l.endsWith('|[unplaced]'))) looseTurns.add(seen);
  }
  let wantHard = observedTurns.get(seen);
  let gotHard = hard(onChannel(slice, channel));
  let exactUpTo = 0;
  let provedUpTo = 0;
  const known = exact?.get(k);
  if (known) {
    const proved = hard(known.lines);
    const gotExact = hard(onChannel(slice, -1));
    wantHard = known.partial ? [...proved, ...wantHard.slice(proved.length)] : proved;
    gotHard = known.partial ? [...gotExact.slice(0, proved.length), ...gotHard.slice(proved.length)] : gotExact;
    exactUpTo = known.partial ? proved.length : Infinity;
    provedUpTo = known.proved === undefined ? exactUpTo : hard(known.lines.slice(0, known.proved)).length;
  }
  if (!known) wantHard = delayedTurns.get(seen)?.(gotHard) ?? wantHard;
  if (looseTurns.has(seen)) wantHard = placeInsertions(wantHard, gotHard);
  if (k >= lenientFrom) gotHard = pastHp(wantHard, gotHard);
  return { wantHard, gotHard, exactUpTo, provedUpTo };
}

/**
 * Read the dice of every real hit on turn `turn` off the observed turn, as they
 * are thrown.
 *
 * At the moment a hit is calculated the rebuilt turn has printed exactly what
 * the observed turn printed so far, so the observed turn says which HP line
 * this hit is about to print. The simulator's own `getDamage` is run again for
 * a roll, dry - a cloned move with the crit it really rolled, no dice consumed,
 * no messages, items and the log handed back - and the target's `getHealth`
 * says what that roll would print. HP after the hit only grows with the roll
 * (roll 0 is full damage), so the rolls that print the observed line are one
 * run of the sixteen, and a bisection finds its two ends.
 *
 * The crit die, each target's accuracy die and an unchosen move target's
 * `getRandomTarget` die are read the same way: the observed turn shows a
 * `|-crit|` or `|-miss|` for the target or it does not, and names the target
 * `|move|` wrote.
 *
 * `out` maps a draw's ordinal to `{ reps, groups, wrong }`: the faces worth
 * probing, each standing for the faces that play out the same as it (`groups`),
 * and whether the face the run threw prints the wrong line. A hit whose line
 * cannot be placed - the turn already disagrees, a Substitute took it, a roll
 * the dry run cannot answer - gets no entry and is searched in full.
 */
function steerDice(battle, { at, turn, compare, channel, out, announced }) {
  const st = battle.__rng;
  const actions = battle.actions;
  let draws = null;
  let frame = null;
  const origRandomizer = battle.randomizer;
  battle.randomizer = function (base) {
    if (draws && !st.dry) draws.push(st.draws);
    return origRandomizer.call(this, base);
  };

  // Everyone a dry run of a hit can take an item from: a Focus Sash that goes
  // makes an ally's Symbiosis hand over its own.
  const involved = (...list) => snapItems([...new Set([...list, ...battle.getAllActive()])]);

  // Any die but the damage roll takes the face the real calculation's die of
  // the same range took (`thrown`). A move that draws its damage itself (Psywave)
  // has that die in place of the roll, from its highest face down.
  const dry = (fn, roll, thrown = null, own = null) => {
    const undo = override(battle, 'random', (m, n) => (own && m === own.lo && n === own.hi + 1 ? own.hi - roll :
      m === 16 && n === undefined ? roll : (n === undefined ? 0 : m)));
    const prevDry = st.dry;
    st.dry = { roll, draws: thrown ? thrown.map(d => ({ ...d, used: false })) : null };
    const saved = {
      log: saveLog(battle), faints: battle.faintQueue.length, move: battle.activeMove,
      target: battle.activeTarget, user: battle.activePokemon, lastDamage: battle.lastDamage,
    };
    try {
      return fn();
    } finally {
      saved.log();
      battle.faintQueue.length = saved.faints;
      battle.activeMove = saved.move;
      battle.activeTarget = saved.target;
      battle.activePokemon = saved.user;
      battle.lastDamage = saved.lastDamage;
      st.dry = prevDry;
      undo();
    }
  };

  // A target that hit where the observed turn missed it, or a multi-hit loop
  // past the observed hit count, has not yet written the line that disagrees -
  // `spreadDamage` and `-hitcount` come after `getDamage` - so the log alone
  // still looks right while every draw after it is thrown for a hit that never
  // happened, at an ordinal the real turn gave to a later draw.
  let diverged = false;
  let counting = null;

  /**
   * The observed lines still to come in this action, or null if the rebuilt
   * turn already disagrees with the observed one.
   */
  function standing() {
    if (diverged || (counting?.want != null && battle.activeMove?.hit > counting.want)) {
      diverged = true;
      return null;
    }
    const { wantHard, gotHard, exactUpTo } = compare(at.k, battle.log.slice(at.logAt));
    // The move in flight has not had its `[spread]`, `[miss]` or `[still]`
    // appended yet (`attrLastMove`), so its line is only a prefix of the one
    // it will become. A spread move whose random display target has not been
    // flipped yet differs only in that slot while it is in flight.
    let moving = -1;
    for (let i = gotHard.length - 1; i >= 0 && moving < 0; i--) if (/^\|(move|-anim)\|/.test(gotHard[i])) moving = i;
    for (let i = 0; i < gotHard.length; i++) {
      if (gotHard[i] === wantHard[i]) continue;
      if (i === moving || (frame?.retarget && i === frame.retarget.at)) {
        let head = gotHard[i];
        if (frame?.retarget && i === frame.retarget.at) {
          const parts = head.split('|');
          if (parts[4] === frame.retarget.from) {
            parts[4] = frame.retarget.to;
            head = parts.join('|');
          }
        }
        if (head === wantHard[i] || (i === moving && String(wantHard[i]).startsWith(`${head}|`))) continue;
      }
      return null;
    }
    let end = gotHard.length;
    while (end < wantHard.length && !ACTION_START.has(wantHard[end].split('|')[1])) end++;
    return { wantHard, exactUpTo, from: gotHard.length, end };
  }

  /**
   * Where the observed turn stands when a hit starts: whether the hit's target
   * is shown a crit and which line is its HP line, before the next action.
   */
  function expect(target, from = null) {
    const now = standing();
    if (!now) return null;
    const ident = String(target);
    let crit = false;
    let line = -1;
    for (let i = now.from; i < now.end && line < 0; i++) {
      const parts = now.wantHard[i].split('|');
      if (parts[2] !== ident) continue;
      if (parts[1] === '-crit') crit = true;
      if ((parts[1] === '-end' && parts[3] === 'Substitute')
        || (parts[1] === '-activate' && parts[3] === 'move: Substitute' && parts[4] === '[damage]')) break;
      if (parts[1] === '-damage' && (from ? tagsOf(now.wantHard[i]).from === from : parts.length === 4)) line = i;
    }
    return { ...now, crit, line };
  }

  const faceOf = i => st.trace?.findLast(row => row.i === i)?.value;

  /**
   * A chance die, `random(d) < n`, against the outcome the observed turn shows:
   * either end of the die decides it, and one that already agrees has nothing
   * to fix.
   */
  const chanceEntry = ({ i, n, d }, want) => {
    const face = faceOf(i);
    if (face === undefined || d <= 1) return null;
    if ((face < n) === want) return none(false);
    const fix = want ? 0 : d - 1;
    return (fix < n) === want ? { reps: [fix], groups: new Map(), wrong: true } : none(true);
  };

  const none = wrong => ({ reps: [], groups: new Map(), wrong });

  // Whether a rule such as Sleep Clause refused a status in these lines.
  const refusedBy = lines => lines.some(line => line.startsWith('|-message|'));

  function bracket(source, target, move, clone, items, seen, current, real, thrown, selfHit = null, own = null) {
    // No HP line for this target before the next action: the hit landed on
    // nothing the log shows, and its roll has nothing to fix - unless a
    // Substitute took it, whose breaking the roll does decide.
    if (seen.line < 0) return target.volatiles.substitute ? null : none(false);
    const { wantHard, exactUpTo, line } = seen;
    const want = wantHard[line].split('|')[3];
    const secret = channel === -1 || target.side.id === `p${channel}` || line < exactUpTo;
    const wantRank = hpRank(want.split(' ')[0], secret)?.rank;
    if (wantRank === undefined) return null;

    const h = target.hp;
    // A hit through its target's Protect is quartered by the hit data the
    // hit step wrote before any damage; the dry copies keep that, and only that.
    const bypassProtect = move.moveHitData?.[target.getSlot()]?.bypassProtect;
    const through = bypassProtect ? { [target.getSlot()]: { crit: false, typeMod: 0, bypassProtect } } : undefined;
    const shown = new Map();
    const dealt = new Map();
    const post = involved(source, target);
    const printed = (r) => {
      if (shown.has(r)) return shown.get(r);
      let token = null;
      let left = null;
      try {
        // A fresh copy each time, so no dry run sees another's changes.
        let x = dry(() => {
          restoreItems(items);
          if (selfHit) return selfHit();
          const copy = cloneMove(clone);
          copy.moveHitData = through;
          return origGetDamage.call(actions, source, target, copy, true);
        }, r, thrown, own);
        dealt.set(r, x);
        if (typeof x === 'number') {
          if (x !== 0) x = Math.max(1, x);
          if (x >= h) {
            const raw = x;
            x = dry(() => { restoreItems(post); return battle.runEvent('Damage', target, source, move, x, true); }, r);
            if (typeof x === 'number' && x !== 0) x = Math.max(1, x);
            if (x !== raw) caught.add(r);
          }
          if (typeof x === 'number') {
            left = Math.max(0, h - Math.trunc(x));
            target.hp = left;
            const health = target.getHealth();
            token = String(secret ? health.secret : health.shared);
          }
        }
      } finally {
        target.hp = h;
        restoreItems(post);
      }
      shown.set(r, token);
      hpAfter.set(r, left);
      return token;
    };
    const hpAfter = new Map();
    // Rolls a Damage handler changed - a Focus Sash, a Sturdy, an Endure
    // holding the target at 1 HP - leave it where a roll that dealt exactly
    // that much leaves it too, but only they spend what held it.
    const caught = new Set();
    const after = r => `${hpAfter.get(r)}${caught.has(r) ? '!' : ''}`;
    const rankAt = (r) => {
      const token = printed(r);
      const rank = token === null ? undefined : hpRank(token.split(' ')[0], secret)?.rank;
      if (rank === undefined) throw new Error('unranked');
      return rank;
    };
    try {
      // The dry calculation stands in for the real one only if, on the roll the
      // real one took, it deals what the real one dealt.
      printed(current);
      if (dealt.get(current) !== real) return null;
      const rolls = own ? own.hi - own.lo + 1 : ROLLS;
      let lo = 0;
      let hi = rolls;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (rankAt(mid) < wantRank) lo = mid + 1; else hi = mid; }
      if (lo === rolls || rankAt(lo) !== wantRank) return none(true);
      const first = lo;
      hi = rolls - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (rankAt(mid) > wantRank) hi = mid - 1; else lo = mid; }
      const fits = [], held = heldBefore(wantHard, line);
      for (let r = first; r <= lo; r++) if (printed(r) === want && (!held || caught.has(r))) fits.push(r);
      // Two rolls that leave the target on the same exact HP, the same way,
      // dealt the same damage, so everything after plays out the same: one of
      // them is probed for all, and none for the one the run already threw.
      printed(current);
      const groups = new Map();
      for (const r of fits) {
        if (after(r) === after(current)) continue;
        const rep = [...groups.keys()].find(k => after(k) === after(r));
        if (rep === undefined) groups.set(r, [r]); else groups.get(rep).push(r);
      }
      const face = r => (own ? own.hi - r : r);
      return { reps: [...groups.keys()].map(face), groups: new Map([...groups].map(([r, same]) => [face(r), same.map(face)])), wrong: !fits.includes(current) };
    } catch {
      return null;
    }
  }

  // The observed lines belonging to the hit that just dealt damage, stopping
  // before the next strike of a multi-hit move. A replace can reveal
  // the recipient before the same hit announces a contact effect.
  const NEXT_HIT = new Set([...ACTION_START, '-anim', '-supereffective', '-resisted', '-crit', '-hitcount']);
  NEXT_HIT.delete('replace');
  const hitSlice = (now) => {
    let end = now.from;
    while (end < now.wantHard.length) {
      const parts = now.wantHard[end].split('|');
      if (NEXT_HIT.has(parts[1]) || (parts[1] === '-damage' && parts.length === 4)) break;
      end++;
    }
    return now.wantHard.slice(now.from, end);
  };

  // Whether `ident` flinched on its action later in this turn, or null when the
  // log never reached its flinch check. A later hit leaves the cause open.
  function flinchOutcome(now, ident) {
    let hitAgain = false;
    let moving = null;
    for (let i = now.end; i < now.wantHard.length; i++) {
      const line = now.wantHard[i];
      const parts = line.split('|');
      const k = parts[1];
      if (k === 'upkeep' || k === 'turn') return null;
      if (k === 'move') moving = parts[2];
      else if (ACTION_START.has(k)) moving = null;
      if ((k === '-damage' && parts.length === 4 && parts[2] === ident && moving && moving !== ident)
        || (k === '-activate' && parts[2] === ident && parts[3] === 'move: Substitute' && parts[4] === '[damage]')
        || (k === '-end' && parts[2] === ident && parts[3] === 'Substitute')) {
        hitAgain = true;
      }
      if (parts[2] !== ident) continue;
      if (k === 'faint' || k === 'drag' || k === 'switch' || k === 'replace') return null;
      if (k === 'cant') {
        // A called move can reach the same flinch check after the
        // target already took its own turn. Its line names the caller.
        if (parts[3] === 'flinch') return hitAgain ? 'possible' : true;
        if (tagsOf(line).of || tagsOf(line).from) continue;
        if (parts[3] === 'slp' || parts[3] === 'frz' || (parts[3] || '').startsWith('ability:')) return null;
        return false;
      }
      if (k === 'move') {
        const from = tagsOf(line).from;
        if (!from || from === 'lockedmove' || broughtForward(from)) return false;
      }
      if (k === '-activate' && (parts[3] === 'confusion' || parts[3] === 'move: Attract')) return false;
    }
    return null;
  }

  // The crit is the one chance `getDamage` takes before it rolls damage; the
  // accuracy step takes one per target, with that target active; pre-action
  // priority, contact abilities and status checks before a move take their own.
  let chances = null;
  let aiming = null;
  let fracRolls = null;
  let hitRolls = null;
  const origChance = battle.randomChance;
  battle.randomChance = function (n, d) {
    if (!st.dry) {
      if (chances && !draws.length) chances.push({ i: st.draws, n, d });
      else if (aiming) aiming.push({ i: st.draws, n, d, target: battle.activeTarget });
      else if (counting?.accuracy?.i === st.draws && counting.accuracy.n === n && d === 100) {
        const { i } = counting.accuracy;
        const result = origChance.call(this, n, d);
        const entry = chanceEntry({ i, n, d }, counting.accuracy.hit);
        if (entry) out.set(i, { ...entry, accuracy: true, shifts: entry.wrong });
        if (result !== counting.accuracy.hit) diverged = true;
        return result;
      } else if (at.k === turn && fracRolls && battle.event?.id === 'FractionalPriority') {
        fracRolls.push({ i: st.draws, n, d, eff: battle.effect, holder: battle.effectState?.target });
      } else if (at.k === turn && hitRolls && battle.event?.id === 'DamagingHit' && battle.effect?.effectType === 'Ability') {
        const holder = battle.effectState?.target;
        const victim = holder === battle.event.target ? battle.event.source : battle.event.target;
        hitRolls.push({ i: st.draws, n, d, eff: battle.effect, holder, victim });
      } else if (at.k === turn && battle.event?.id === 'BeforeMove') {
        const ord = st.draws;
        const now = standing();
        const holder = battle.effectState?.target;
        const eff = battle.effect;
        const res = origChance.call(this, n, d);
        if (now && holder && eff) {
          const ident = String(holder);
          // What stops a dance that Dancer copied says so.
          const next = (now.wantHard[now.from] || '').replace(/^(\|cant\|.*)\|\[from\] ability: Dancer$/, '$1');
          const slice = now.wantHard.slice(now.from, now.end);
          let want = null;
          if (eff.id === 'par' || eff.id === 'attract') {
            const cant = `|cant|${ident}|${eff.id === 'par' ? 'par' : eff.name}`;
            if (next === cant) want = true;
            else if (next.startsWith(`|move|${ident}|`) || next.startsWith(`|cant|${ident}|`) || next.startsWith(`|-activate|${ident}|`)) want = false;
          } else if (eff.id === 'frz') {
            if (next.startsWith(`|-curestatus|${ident}|frz`)) want = true;
            else if (next === `|cant|${ident}|frz`) want = false;
          } else if (eff.id === 'confusion') {
            // Through Gen 6 this chance is to act in spite of it.
            want = slice.some(l => l.startsWith(`|-damage|${ident}|`) && tagsOf(l).from === 'confusion') === battle.gen > 6;
          }
          if (want !== null) {
            const entry = chanceEntry({ i: ord, n, d }, want);
            if (entry) out.set(ord, entry);
          }
        }
        return res;
      }
    }
    return origChance.call(this, n, d);
  };

  let secondaryScope = null;
  const origRunEvent = battle.runEvent;
  battle.runEvent = function (eventid, target, source, sourceEffect, relayVar, onEffect, fastExit) {
    if (at.k === turn && !st.dry) {
      // A repeated accuracy check inside the hit loop can stop the
      // move without a miss line. The recorded count also tells us
      // when the next check has to stop it.
      if (eventid === 'Accuracy' && counting?.move === sourceEffect && sourceEffect?.multiaccuracy &&
          sourceEffect.hit > 1 && counting.want !== null && sourceEffect.hit <= counting.want + 1 && !diverged) {
        const n = origRunEvent.call(this, eventid, target, source, sourceEffect, relayVar, onEffect, fastExit);
        counting.accuracy = { i: st.draws, n, hit: sourceEffect.hit <= counting.want };
        return n;
      }
      if (eventid === 'ModifySecondaries' && secondaryScope && !secondaryScope.inHit) {
        const list = origRunEvent.call(this, eventid, target, source, sourceEffect, relayVar, onEffect, fastExit);
        if (Array.isArray(list)) {
          for (const sec of list) {
            const rec = { target, source, sec, self: false, roll: null, sample: null, emitted: [], hadFlinch: false, gotFlinch: false, willMove: false };
            secondaryScope.pending.push(rec);
            secondaryScope.records.push(rec);
          }
        }
        return list;
      }
      if (eventid === 'FractionalPriority' && !fracRolls) {
        const now = standing();
        const rolls = [];
        fracRolls = rolls;
        try {
          return origRunEvent.call(this, eventid, target, source, sourceEffect, relayVar, onEffect, fastExit);
        } finally {
          fracRolls = null;
          if (now) {
            const slice = now.wantHard.slice(now.from, now.end);
            for (const roll of rolls) {
              if (!roll.holder || (roll.eff?.effectType !== 'Ability' && roll.eff?.effectType !== 'Item')) continue;
              const prefix = roll.eff.effectType === 'Ability' ? 'ability' : 'item';
              const entry = chanceEntry(roll, slice.includes(`|-activate|${roll.holder}|${prefix}: ${roll.eff.name}`));
              if (entry) out.set(roll.i, entry);
            }
          }
        }
      }
      if (eventid === 'DamagingHit' && !hitRolls) {
        const now = standing();
        const slice = now ? hitSlice(now) : null;
        const logStart = battle.log.length;
        const rolls = [];
        hitRolls = rolls;
        try {
          return origRunEvent.call(this, eventid, target, source, sourceEffect, relayVar, onEffect, fastExit);
        } finally {
          hitRolls = null;
          if (now && slice && rolls.length) {
            const emitted = battleLines(onChannel(battle.log.slice(logStart), channel));
            for (const roll of rolls) {
              const face = faceOf(roll.i);
              if (face === undefined || !roll.holder || !roll.victim) continue;
              // Through Gen 4 the sleep of an Effect Spore does not say where it comes from.
              const hasProc = lines => lines.some((l) => {
                const [, kind, who, status] = l.split('|'), { from, of } = tagsOf(l);
                return who === String(roll.victim) && (from === `ability: ${roll.eff.name}` ? of === String(roll.holder) :
                  !from && kind === '-status' && new RegExp(`['"]${status}['"]`).test(String(roll.eff.onDamagingHit)));
              });
              // Sleep Clause refuses Effect Spore's sleep with a message that
              // names no ability, so this chance may have come up.
              if (!hasProc(slice) && refusedBy(slice) && !refusedBy(emitted)) continue;
              if (face < roll.n && !hasProc(emitted)) out.set(roll.i, none(false));
              else {
                const entry = chanceEntry(roll, hasProc(slice));
                if (entry) out.set(roll.i, entry);
              }
            }
          }
        }
      }
    }
    return origRunEvent.call(this, eventid, target, source, sourceEffect, relayVar, onEffect, fastExit);
  };

  // A target the observed turn shows `|-miss|` for was missed; every other
  // target that reached the accuracy step was hit.
  const origAccuracy = actions.hitStepAccuracy;
  actions.hitStepAccuracy = function (targets, pokemon, move) {
    if (at.k !== turn || st.dry || aiming || draws || move.smartTarget) return origAccuracy.call(this, targets, pokemon, move);
    const now = standing();
    const rolls = [];
    aiming = rolls;
    try {
      return origAccuracy.call(this, targets, pokemon, move);
    } finally {
      aiming = null;
      if (now) {
        const missed = (target) => {
          const line = `|-miss|${pokemon}|${target}`;
          for (let i = now.from; i < now.end; i++) if (now.wantHard[i] === line) return true;
          return false;
        };
        for (const roll of rolls) {
          const want = !missed(roll.target);
          const entry = chanceEntry(roll, want);
          if (entry) out.set(roll.i, { ...entry, accuracy: true, shifts: entry.wrong });
          const face = faceOf(roll.i);
          if (face !== undefined && (face < roll.n) !== want) diverged = true;
        }
        for (const target of targets) {
          if (missed(target) && !rolls.some(r => r.target === target)) diverged = true;
        }
      }
    }
  };

  const origGetDamage = actions.getDamage;
  // A self-hit takes its roll outside getDamage. Read it when the
  // simulator hands the result to damage, so the dry calculation
  // uses the same event source and effect as the real hit.
  const self = actions.getConfusionDamage;
  const damage = battle.damage;
  let pending = null;
  actions.getConfusionDamage = function (pokemon, power) {
    if (at.k !== turn || st.dry || draws) return self.call(this, pokemon, power);
    const seen = expect(pokemon, battle.effect?.id);
    if (!seen || seen.line < 0) return self.call(this, pokemon, power);
    const items = involved(pokemon);
    const calc = () => self.call(this, pokemon, power);
    const got = [];
    draws = got;
    try {
      const { value, thrown } = withDice(st, calc);
      if (got.length === 1 && typeof value === 'number') {
        pending = { pokemon, value, seen, items, calc, thrown, i: got[0] };
      }
      return value;
    } finally {
      draws = null;
    }
  };
  battle.damage = function (value, target, source, effect) {
    const hit = pending;
    pending = null;
    if (hit && at.k === turn && !st.dry && target === hit.pokemon && source === target &&
        value === hit.value && effect && typeof effect === 'object') {
      const current = faceOf(hit.i);
      if (current !== undefined) {
        const fits = bracket(source, target, effect, null, hit.items, hit.seen, current, value, hit.thrown, hit.calc);
        if (fits) {
          out.set(hit.i, fits);
          count('self-hit rolls read from the simulator');
        }
      }
    }
    return damage.apply(this, arguments);
  };
  actions.getDamage = function (source, target, move, suppress) {
    // A callback can ask for damage silently and apply a different amount to
    // someone else. Neither the critical hit nor the roll is announced then.
    if (suppress || at.k !== turn || st.dry || draws || typeof move !== 'object' || !move || move.category === 'Status') {
      return origGetDamage.call(this, source, target, move, suppress);
    }
    const seen = expect(target);
    const line = announced && !seen && battle.lastMoveLine >= at.logAt ? battle.log[battle.lastMoveLine] : null;
    const clone = cloneMove(move);
    const items = involved(source, target);
    const got = [];
    const rolled = [];
    draws = got;
    chances = rolled;
    let real;
    let thrown;
    try {
      ({ value: real, thrown } = withDice(st, () => origGetDamage.call(this, source, target, move, suppress)));
    } finally {
      draws = null;
      chances = null;
    }
    // At getDamage the simulator has already identified this recipient.
    // Remember the announcement only while that same bare line is current.
    if (line && got.length === 1 && typeof real === 'number' && !move.smartTarget &&
        battle.activeMove === move && line === battle.log[battle.lastMoveLine] &&
        line === `|move|${source}|${move.name}|${target}`) {
      announced.set(got[0], line);
    }
    if (!seen || typeof real !== 'number') return real;
    const crit = !!target.getMoveHitData(move).crit;
    const chance = rolled.length === 1 && move.willCrit === undefined ? chanceEntry(rolled[0], seen.crit) : null;
    if (chance) out.set(rolled[0].i, chance);
    const [die] = !got.length && move.damageCallback && thrown.length === 1 ? drawsOf(thrown, thrown[0].mark) : [];
    const own = die && !die.chance && die.hi - die.lo >= ROLLS ? die : null;
    if (got.length !== 1 && !own || crit !== seen.crit) return real;
    clone.willCrit = crit;
    const i = own ? own.i : got[0];
    const current = own ? own.hi - own.value : faceOf(i);
    if (current === undefined) return real;
    const fits = bracket(source, target, move, clone, items, seen, current, real, thrown, null, own);
    if (fits && counting?.move === move) {
      // The previous strike can have several exact HP results that
      // all print alike. Change the pair on the last hit only, when
      // no later strike can depend on the HP left by this one.
      if (counting.last?.target === target && move.hit === counting.want) fits.previous = counting.last.i;
      counting.last = { i, target };
    }
    if (fits) out.set(i, fits);
    return real;
  };

  function steerSecondary(cur, now, slice) {
    const face = cur.roll === null ? undefined : faceOf(cur.roll);
    if (face === undefined) return;
    const chance = cur.sec.chance;
    const overflow = !cur.self && (cur.sec.boosts || cur.sec.self) && battle.gen <= 8;
    const effChance = chance === undefined ? 100 : (overflow ? chance % 256 : chance);
    if (effChance <= 0 || effChance >= 100) {
      out.set(cur.roll, none(false));
    } else {
      const row = st.trace?.findLast(r => r.i === cur.roll);
      if (row && (row.chanceNum === null || row.chanceNum === undefined)) row.chanceNum = effChance;
    }
    if (!now || !slice) return;
    const recipient = cur.self || cur.sec.self ? cur.source : cur.target;
    if (!recipient || !recipient.hp) {
      out.set(cur.roll, none(false));
      return;
    }
    const ident = String(recipient);
    const procced = chance === undefined || face < chance;
    const moveStatusOf = (lines) => {
      for (const l of lines) {
        const p = l.split('|');
        if (p[1] !== '-status' || p[2] !== ident) continue;
        const from = tagsOf(l).from || '';
        if (!from || from.startsWith('move:')) return p[3];
      }
      return null;
    };
    const boosts = cur.sec.boosts || cur.sec.self?.boosts;
    if (cur.sec.status && !boosts && !cur.sec.volatileStatus && !cur.sec.onHit) {
      if (chance !== undefined && chance < 100) {
        // A rule can refuse the status, and then says so instead.
        const want = moveStatusOf(slice) === cur.sec.status || refusedBy(slice);
        // A refused status can still have printed a public line. If
        // that line is absent in the recording, try the other outcome.
        if (procced && moveStatusOf(cur.emitted) !== cur.sec.status &&
            !cur.emitted.some(line => !slice.includes(line))) out.set(cur.roll, none(false));
        else {
          const entry = chanceEntry({ i: cur.roll, n: chance, d: 100 }, want);
          if (entry) out.set(cur.roll, entry);
        }
      }
    } else if (cur.sec.volatileStatus === 'flinch' && !cur.sec.status && !boosts && !cur.sec.onHit) {
      if (chance !== undefined && chance < 100) {
        if (cur.hadFlinch || (procced && !cur.gotFlinch)) out.set(cur.roll, none(false));
        else {
          // A Pokemon that has already acted can be called back into
          // action later this turn, even with no move left in the queue.
          const want = flinchOutcome(now, ident);
          if (want !== null) {
            const entry = chanceEntry({ i: cur.roll, n: chance, d: 100 }, Boolean(want));
            // An intervening hit can also explain the stop. Prefer
            // this draw without ruling out the later one.
            if (want !== 'possible') {
              if (entry) out.set(cur.roll, entry);
            } else if (entry?.wrong) out.set(cur.roll, { ...entry, suggestion: true });
          } else if (!cur.willMove) out.set(cur.roll, none(false));
        }
      }
    } else if (cur.sec.volatileStatus === 'confusion' && !cur.sec.status && !boosts && !cur.sec.onHit) {
      if (chance !== undefined && chance < 100) {
        const hasConf = lines => lines.some((l) => {
          const p = l.split('|');
          const from = tagsOf(l).from || '';
          return p[1] === '-start' && p[2] === ident && p[3] === 'confusion' && !from.startsWith('ability:') && !l.includes('[fatigue]');
        });
        if (procced && !hasConf(cur.emitted)) out.set(cur.roll, none(false));
        else {
          const entry = chanceEntry({ i: cur.roll, n: chance, d: 100 }, hasConf(slice));
          if (entry) out.set(cur.roll, entry);
        }
      }
    } else if (boosts && !cur.sec.status && !cur.sec.volatileStatus && !cur.sec.onHit) {
      if (chance !== undefined && chance < 100) {
        const stats = Object.keys(boosts);
        const hasBoost = (lines) => {
          let announced = false;
          for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            const p = l.split('|');
            // An ability can announce a run of changes on this target.
            const change = p[2] === ident && (p[1] === '-boost' || p[1] === '-unboost') && !tagsOf(l).from;
            if (change && stats.includes(p[3]) && !announced) return true;
            if (!change) announced = p[1] === '-ability';
            if (p[1] === '-fail' && p[2] === ident && p[3] === 'unboost') return true;
            if (tagsOf(l).of === ident && (p[1] === '-boost' || p[1] === '-unboost' || p[1] === '-fail' || p[1] === '-block')) return true;
            if (p[1] === '-ability' && p[2] === ident && battle.dex.abilities.get(p[3]).onTryBoost) {
              const next = lines[i + 1]?.split('|');
              if (next && next[2] !== ident && (((next[1] === '-boost' || next[1] === '-unboost') && stats.includes(next[3]))
                || (next[1] === '-fail' && next[3] === 'unboost') || next[1] === '-block' || next[1] === '-ability')) return true;
            }
          }
          return false;
        };
        if (procced) {
          if (!cur.emitted.length) out.set(cur.roll, none(false));
          // An ability can print the same change after the attack.
          // Its own announcement distinguishes it from the secondary.
          else if (!slice.includes(cur.emitted[0]) || hasBoost(cur.emitted) && !hasBoost(slice)) {
            const entry = chanceEntry({ i: cur.roll, n: chance, d: 100 }, false);
            if (entry) out.set(cur.roll, entry);
          } else if (cur.emitted.every(l => slice.includes(l))) {
            out.set(cur.roll, none(false));
          }
        } else {
          const entry = chanceEntry({ i: cur.roll, n: chance, d: 100 }, hasBoost(slice));
          if (entry) out.set(cur.roll, entry);
        }
      }
    } else if (cur.sec.onHit) {
      const wantStatus = moveStatusOf(slice);
      if (cur.sample) {
        const sFace = faceOf(cur.sample.i);
        if (sFace !== undefined && wantStatus && cur.sample.items.includes(wantStatus)) {
          const wantIdx = cur.sample.items.indexOf(wantStatus);
          out.set(cur.sample.i, { reps: sFace === wantIdx ? [] : [wantIdx], groups: new Map(), wrong: sFace !== wantIdx });
          if (chance !== undefined && chance < 100) out.set(cur.roll, none(false));
        } else if (chance !== undefined && chance < 100 && !wantStatus && cur.emitted.length) {
          const entry = chanceEntry({ i: cur.roll, n: chance, d: 100 }, false);
          if (entry) out.set(cur.roll, entry);
        }
      } else if (chance !== undefined && chance < 100 && !procced && wantStatus) {
        const entry = chanceEntry({ i: cur.roll, n: chance, d: 100 }, true);
        if (entry) out.set(cur.roll, entry);
      }
    }
  }

  const origMoveHit = actions.moveHit;
  actions.moveHit = function (targets, pokemon, moveOrMoveName, moveData, isSecondary, isSelf) {
    if (secondaryScope && (isSecondary || isSelf) && moveData === secondaryScope.current?.sec && !secondaryScope.inHit) {
      const cur = secondaryScope.current;
      const logStart = battle.log.length;
      secondaryScope.inHit = true;
      try {
        return origMoveHit.call(this, targets, pokemon, moveOrMoveName, moveData, isSecondary, isSelf);
      } finally {
        secondaryScope.inHit = false;
        cur.gotFlinch = !!cur.target?.volatiles?.flinch;
        cur.emitted = battleLines(onChannel(battle.log.slice(logStart), channel));
      }
    }
    return origMoveHit.call(this, targets, pokemon, moveOrMoveName, moveData, isSecondary, isSelf);
  };

  const origSecondaries = actions.secondaries;
  actions.secondaries = function (targets, source, move, moveData, isSelf) {
    if (at.k !== turn || st.dry || secondaryScope || !moveData?.secondaries) {
      return origSecondaries.call(this, targets, source, move, moveData, isSelf);
    }
    const now = standing();
    const slice = now ? hitSlice(now) : null;
    const scope = { pending: [], records: [], current: null, inHit: false };
    secondaryScope = scope;
    try {
      return origSecondaries.call(this, targets, source, move, moveData, isSelf);
    } finally {
      secondaryScope = null;
      for (const cur of scope.records) steerSecondary(cur, now, slice);
    }
  };

  const origSelfDrops = actions.selfDrops;
  actions.selfDrops = function (targets, source, move, moveData, isSecondary) {
    if (at.k !== turn || st.dry || secondaryScope || isSecondary || !moveData?.self?.boosts || move.selfDropped) {
      return origSelfDrops.call(this, targets, source, move, moveData, isSecondary);
    }
    const now = standing();
    const slice = now ? hitSlice(now) : null;
    const pending = [];
    for (const target of targets) {
      if (target === false) continue;
      pending.push({ target: source, source, sec: moveData.self, self: true, roll: null, sample: null, emitted: [], hadFlinch: false, gotFlinch: false, willMove: false });
      if (!move.multihit) break;
    }
    const scope = { pending, records: pending.slice(), current: null, inHit: false };
    secondaryScope = scope;
    try {
      return origSelfDrops.call(this, targets, source, move, moveData, isSecondary);
    } finally {
      secondaryScope = null;
      for (const cur of scope.records) steerSecondary(cur, now, slice);
    }
  };

  // A move that hits a number of times drawn from a range throws that number
  // first, before its first hit; the observed turn's `|-hitcount|` for its
  // target says which faces of that die print it. Loaded Dice throws another
  // die after a low count, so its holder's count is searched in full.
  let samplingTarget = null, statSample;
  const origSample = battle.sample;
  battle.sample = function (items) {
    if (!st.dry) {
      if (counting && counting.i === null) Object.assign(counting, { i: st.draws, faces: items });
      else if (samplingTarget && samplingTarget.i === null && Array.isArray(items) && items.length > 1) {
        Object.assign(samplingTarget, { i: st.draws, items: items.slice() });
      } else if (secondaryScope?.inHit && secondaryScope.current && !secondaryScope.current.sample && Array.isArray(items) && items.every(x => typeof x === 'string')) {
        secondaryScope.current.sample = { i: st.draws, items: items.slice() };
      }
    }
    const i = st.draws;
    const sampled = origSample.call(this, items);
    // Several stats can be sampled before any of them is printed.
    // Retry a different stat on the list Showdown actually offered.
    // The next list may change, so only guide it after the first fits.
    const holder = typeof sampled === 'string' && battle.effectState?.target;
    if (!st.dry && at.k === turn && holder?.boosts && Object.hasOwn(holder.boosts, sampled) &&
        items[faceOf(i)] === sampled && items.every(stat => Object.hasOwn(holder.boosts, stat))) {
      const now = standing();
      if (now) {
        if (statSample?.at !== now.from || statSample.holder !== holder) {
          const announced = now.wantHard[now.from] === `|-ability|${holder}|${battle.effect?.name}|boost`;
          statSample = { at: now.from, holder, next: now.from + Number(announced) };
        }
        const [, kind, actor, stat] = String(now.wantHard[statSample.next]).split('|');
        if (actor === String(holder) && (kind === '-boost' || kind === '-unboost')) {
          if (stat === sampled) statSample.next++;
          else {
            const face = items.indexOf(stat);
            if (face >= 0) out.set(i, { reps: [face], groups: new Map(), wrong: true, suggestion: true });
            statSample.next = -1;
          }
        }
      }
    }
    // A wide draw can select a move. Try the face Showdown offered for
    // the very next call in the log, retaining the usual fallback faces.
    if (!st.dry && at.k === turn && frame?.emitted && frame.preMove?.callsMove &&
        items.length > ROLLS && (sampled?.effectType === 'Move' || typeof sampled === 'string') && expandedFormat(battle.format.id) &&
        st.draws === i + 1 && items[faceOf(i)] === sampled) {
      const now = standing();
      const line = now?.wantHard[now.from];
      // A refused call names its selection on the cant line instead.
      const refused = line?.startsWith('|cant|') && line.split('|')[4];
      if (refused || line?.startsWith('|move|') && tagsOf(line).from === 'move: ' + frame.preMove.name) {
        const [, , actor, shown] = line.split('|');
        const name = refused || shown;
        const user = battle.activePokemon;
        // A call with the power of a crystal names the Z-Move that the one it calls becomes: a
        // face for each power that this one can have then.
        // A party pool samples move IDs, while a global pool samples moves.
        const pool = typeof sampled === 'string' ? items.map(id => battle.dex.moves.get(id)) : items;
        const powered = battle.dex.moves.get(name).isZ && new Map();
        for (const [index, m] of powered ? pool.entries() : []) {
          const z = m.category !== 'Status' && this.actions.getActiveZMove(battle.dex.getActiveMove(m), user);
          const key = z.name === name && [z.basePower, z.category, z.priority].join();
          if (key && !powered.has(key)) powered.set(key, index);
        }
        const reps = powered ? [...powered.values()] : [pool.findIndex(m => m.name === name)].filter(index => index >= 0);
        if (actor === String(user) && reps.length && !reps.some(index => items[index] === sampled)) {
          frame.called = { i, reps, sampled: toID(sampled), user };
        }
      }
    }
    return sampled;
  };
  const origRandom = battle.random;
  battle.random = function (m, n) {
    if (!st.dry) {
      if (counting && counting.i === null && n !== undefined) {
        Object.assign(counting, { i: st.draws, faces: Array.from({ length: n - m }, (_, f) => m + f), off: m });
      } else if (secondaryScope && !secondaryScope.inHit && m === 100 && n === undefined && secondaryScope.pending.length) {
        const cur = secondaryScope.pending.shift();
        cur.roll = st.draws;
        cur.hadFlinch = !!cur.target?.volatiles?.flinch;
        cur.willMove = !!cur.target && !!battle.queue.willMove(cur.target);
        secondaryScope.current = cur;
      }
    }
    return origRandom.call(this, m, n);
  };
  const origHitLoop = actions.hitStepMoveHitLoop;
  actions.hitStepMoveHitLoop = function (targets, pokemon, move) {
    if (at.k !== turn || st.dry || !move.multihit || typeof move.smartTarget === 'boolean') {
      return origHitLoop.call(this, targets, pokemon, move);
    }
    const now = standing();
    const target0 = targets[0];
    const targetNames = new Set([String(target0), target0?.fullname, `${target0?.side?.id}: ${identName(String(target0))}`].filter(Boolean));
    let want = null;
    for (let i = now ? now.from : 0; now && i < now.end && want === null; i++) {
      const parts = now.wantHard[i].split('|');
      if (parts[1] === '-hitcount' && targetNames.has(parts[2])) want = Number(parts[3]);
    }
    const singleDie = Array.isArray(move.multihit) && !pokemon.hasItem('loadeddice');
    counting = { i: singleDie ? null : false, faces: null, off: 0, want, move };
    let count;
    try {
      return origHitLoop.call(this, targets, pokemon, move);
    } finally {
      count = counting;
      counting = null;
      const face = typeof count.i === 'number' ? faceOf(count.i) : undefined;
      if (want !== null && face !== undefined) {
        const reps = [];
        const groups = new Map();
        for (const [f, hits] of count.faces.entries()) {
          if (hits !== want) continue;
          const v = f + count.off;
          if (!reps.length) { reps.push(v); groups.set(v, []); }
          groups.get(reps[0]).push(v);
        }
        const wrongCount = count.faces[face - count.off] !== want;
        out.set(count.i, { reps, groups, wrong: wrongCount, shifts: wrongCount });
        if (wrongCount) diverged = true;
      }
    }
  };

  // A move with no chosen target - every spread move over foes, Outrage, a move
  // Encore or Sleep Talk chose - draws one in `getRandomTarget` before `addMove`
  // writes its `|move|` line. Each face of that `sample` is run dry through
  // `getMoveTargets`: where they all write a plain `|move|` line and only one
  // writes the target the observed line names, that face is the only one the
  // replay allows. Where both faces also hit the same targets in the same order
  // with the same move, the move in flight differs only in that display slot,
  // so its accuracy and damage dice are read on the same pass too.
  const sameList = (a, b) => a.length === b.length && a.every((x, idx) => x === b[idx]);
  const modifiedMove = (pokemon, item) => dry(() => {
    const snap = involved(pokemon, item);
    try {
      const copy = cloneMove(frame.preMove);
      battle.singleEvent('ModifyType', copy, null, pokemon, item, copy, copy);
      battle.singleEvent('ModifyMove', copy, null, pokemon, item, copy, copy);
      return `${copy.type}|${copy.category}|${copy.accuracy}|${copy.target}`;
    } finally {
      restoreItems(snap);
    }
  }, 0);
  const sameModifiedMove = (pokemon, a, b) => !frame.preMove
    || (!frame.preMove.onModifyType && !frame.preMove.onModifyMove)
    || modifiedMove(pokemon, a) === modifiedMove(pokemon, b);

  const origRunMove = actions.runMove;
  actions.runMove = function (moveOrMoveName, pokemon, targetLoc, options) {
    if (at.k !== turn || st.dry) return origRunMove.call(this, moveOrMoveName, pokemon, targetLoc, options);
    const prev = frame;
    frame = { emitted: false, draw: null, preMove: null, retarget: null };
    try {
      return origRunMove.call(this, moveOrMoveName, pokemon, targetLoc, options);
    } finally {
      frame = prev;
    }
  };

  const origUseMoveInner = actions.useMoveInner;
  actions.useMoveInner = function (moveOrMoveName, pokemon, options) {
    if (at.k !== turn || st.dry) return origUseMoveInner.call(this, moveOrMoveName, pokemon, options);
    const nested = !frame || frame.emitted;
    const prev = frame;
    // Confirm that the caller used the actual selection for this user.
    if (prev?.called && prev.called.user === pokemon && prev.called.sampled === toID(moveOrMoveName)) {
      const { i, reps } = prev.called;
      out.set(i, { reps, groups: new Map(), wrong: true, shifts: true, suggestion: true });
      count('called move samples read');
      prev.called = null;
    }
    if (nested) frame = { emitted: false, draw: null, preMove: null, retarget: null };
    frame.preMove = cloneMove(this.dex.getActiveMove(moveOrMoveName));
    try {
      return origUseMoveInner.call(this, moveOrMoveName, pokemon, options);
    } finally {
      if (frame) frame.retarget = null;
      frame = prev;
    }
  };

  const origRandomTarget = battle.getRandomTarget;
  battle.getRandomTarget = function (pokemon, move) {
    if (at.k !== turn || st.dry || !frame || frame.emitted || samplingTarget) {
      return origRandomTarget.call(this, pokemon, move);
    }
    const picked = { i: null, items: null };
    samplingTarget = picked;
    try {
      const target = origRandomTarget.call(this, pokemon, move);
      frame.draw = picked.i !== null && target ? { i: picked.i, pokemon, items: picked.items, target } : null;
      return target;
    } finally {
      samplingTarget = null;
    }
  };

  const origAddMove = battle.addMove;
  battle.addMove = function (...args) {
    if (args[0] !== 'move' || at.k !== turn || st.dry || !frame || frame.emitted) {
      return origAddMove.apply(this, args);
    }
    frame.emitted = true;
    const [, pokemon, movename, rest = ''] = args;
    const drawn = frame.draw;
    const move = battle.activeMove;
    const gotTarget = String(rest).split('|')[0];
    if (drawn && move && drawn.pokemon === pokemon && gotTarget === String(drawn.target)
      && typeof move.smartTarget !== 'boolean' && !move.onModifyTarget) {
      const now = standing();
      const wantLine = now?.wantHard[now.from];
      const wantParts = wantLine ? wantLine.split('|') : null;
      const wantTarget = wantParts && wantParts[1] === 'move' && wantParts[2] === String(pokemon)
        && wantParts[3] === String(movename) ? (wantParts[4] || '') : '';
      const current = faceOf(drawn.i);
      if (wantTarget && current !== undefined) {
        try {
          const tail = String(rest).slice(gotTarget.length);
          const fits = [];
          const plans = [];
          let clean = true;
          for (const [f, item] of drawn.items.entries()) {
            if (!item || typeof item !== 'object') { clean = false; break; }
            const logLen = battle.log.length;
            const probed = dry(() => {
              const copy = cloneMove(move);
              origAddMove.call(battle, 'move', pokemon, movename, `${item}${tail}`);
              const plan = pokemon.getMoveTargets(copy, item);
              const added = battle.log.slice(logLen).filter(l => !l.startsWith('|debug|'));
              return added.length === 1 ? { target: added[0].split('|')[4], plan } : null;
            }, 0);
            if (!probed) { clean = false; break; }
            plans[f] = probed.plan;
            if (probed.target === wantTarget) fits.push(f);
          }
          if (clean && fits.length === 1) {
            const wantIdx = fits[0];
            const retargeted = current !== wantIdx && Boolean(plans[current]?.targets.length
              && sameList(plans[current].targets, plans[wantIdx].targets)
              && sameList(plans[current].pressureTargets, plans[wantIdx].pressureTargets)
              && sameModifiedMove(pokemon, drawn.items[current], drawn.items[wantIdx]));
            out.set(drawn.i, {
              reps: current === wantIdx ? [] : [wantIdx],
              groups: new Map(),
              wrong: current !== wantIdx,
              shifts: current !== wantIdx && !retargeted,
            });
            if (retargeted) {
              frame.retarget = { at: now.from, from: gotTarget, to: wantTarget };
            }
          }
        } catch { /* leave unsteered */ }
      }
    }
    return origAddMove.apply(this, args);
  };
}

// ------------------------------------------------------------- turn snapshots

/** The pins a snapshot's position depends on: every one addressed before it. */
/**
 * Every die thrown before a snapshot: the face it showed, the generator's own
 * roll and the range a pin must fall in, and the pins it was thrown under. A
 * pin replaces a roll but never skips it, so the position at a turn's start is
 * fixed by the faces its earlier dice showed, whatever pinned them: a play
 * whose pins differ only by dice pinned to the face they would show anyway
 * starts from the same position. Null where the trace does not hold every die.
 */
function diceBefore(st, subs) {
  const n = st.draws;
  const trace = st.trace || [];
  if (trace.length < n) return null;
  const value = new Int32Array(n);
  const real = new Int32Array(n);
  const lo = new Int32Array(n);
  const hi = new Int32Array(n);
  for (const row of trace) {
    if (row.i >= n) continue;
    if (row.real === undefined) return null;
    value[row.i] = row.value;
    real[row.i] = row.real;
    lo[row.i] = row.to === -1 ? 0 : row.from;
    hi[row.i] = row.to === -1 ? row.from : row.to;
  }
  const pinned = new Map(Object.keys(subs || {}).map(Number).filter(i => i < n).map(i => [i, Number(subs[i])]));
  return { value, real, lo, hi, pinned };
}

/** Whether a play under `subs` shows every die before the snapshot as it did. */
function sameDice(snap, subs) {
  const dice = snap.dice;
  if (!dice) return pinsBefore(subs, snap.draws) === snap.pins;
  const { value, real, lo, hi, pinned } = dice;
  for (const key of Object.keys(subs || {})) {
    const i = Number(key);
    if (i >= snap.draws) continue;
    const v = Number(subs[key]);
    // The same pin as then: the same face, however it was applied.
    if (pinned.get(i) === v) continue;
    // A pin outside its die's range is refused and noted, never applied.
    if (hi[i] <= lo[i] || v < lo[i] || v >= hi[i] || v !== value[i]) return false;
  }
  for (const i of pinned.keys()) if (subs?.[i] === undefined && real[i] !== value[i]) return false;
  return true;
}

const pinsBefore = (subs, draws) => Object.keys(subs || {})
  .map(Number)
  .filter(i => i < draws)
  .sort((a, b) => a - b)
  .map(i => `${i}=${subs[i]}`)
  .join(' ');

/**
 * The battle as it stood when turn `k` began, so a probe of that turn can start
 * there instead of at turn 0.
 *
 * `Battle.toJSON()` serializes the simulator's own state; the interceptor's is
 * taken beside it, because pins are addressed by ordinal and the ordinal of the
 * next draw has to survive the round trip. The interceptor itself is left out
 * of the battle's serialization - it holds the generator, which the serializer
 * refuses, and it is installed again on restore. A battle the serializer cannot
 * take gets no snapshot, and its probes replay from the start as before.
 */
function takeSnapshot(battle, { k, subs, variants, logAt, starts, widths, notes, hidden, party, partySides }) {
  const st = battle.__rng;
  let json;
  delete battle.__rng;
  try {
    const { id, customRules } = battle.format;
    // Showdown leaves out the rules added to the format by its name.
    json = JSON.stringify({ ...battle.toJSON(), ...(customRules && { formatid: `${id}@@@${customRules.join()}` }) });
  } catch {
    return null;
  } finally {
    battle.__rng = st;
  }
  return {
    id: ++snapshotCount,
    turn: k,
    json,
    log: battle.log.slice(),
    draws: st.draws,
    reseeds: st.reseeds,
    sinceReseed: st.sinceReseed,
    pins: pinsBefore(subs, st.draws),
    dice: diceBefore(st, subs),
    variants: variants.slice(0, k).map(v => v || 0),
    logAt,
    starts: starts.slice(0, k),
    widths: widths.slice(0, k),
    notes: notes.slice(),
    hidden: hidden.slice(),
    party: party.slice(),
    partySides: partySides ? partySides.slice() : [],
  };
}

/**
 * The snapshot a run up to turn `t` can start from, or null. The position at
 * the start of a turn is fixed by the choices before it and by every pin
 * addressed before its first draw; pins for that turn and later ones only act
 * after it, the same whether the run starts at turn 0 or here.
 */
function snapshotFor(common, subs, t) {
  if (!(t >= 1)) return null;
  const usable = (snap, at) => {
    for (let k = 0; k < at; k++) if ((common.variants[k] || 0) !== snap.variants[k]) return 'choice';
    return sameDice(snap, subs) ? 'yes' : 'dice';
  };
  const list = common.snaps?.get(t) || [];
  let pinsDiffer = false;
  for (const snap of list) {
    const why = usable(snap, t);
    if (why === 'yes') { count('snapshots used'); return snap; }
    if (why === 'dice') pinsDiffer = true;
  }
  // None at the turn: the latest earlier turn's that fits, so the play goes
  // over the few turns between instead of the whole battle.
  for (let at = t - 1; at >= 1; at--) {
    for (const snap of common.snaps?.get(at) || []) {
      if (usable(snap, at) !== 'yes') continue;
      count('snapshots from an earlier turn used');
      count('turns played again from an earlier turn\'s snapshot', t - at);
      return snap;
    }
  }
  if (!list.length) {
    count('snapshots missing for the turn');
    return null;
  }
  count(pinsDiffer ? 'snapshots under other dice pinned before the turn' : 'snapshots of another choice on an earlier turn');
  if (pinsDiffer) {
    // Which dice differ, by how far before the turn they were thrown, and
    // whether the run pins one the snapshot did not, or the other way round.
    const snap = list[0];
    const was = new Map(snap.pins ? snap.pins.split(' ').map(x => x.split('=').map(Number)) : []);
    const now = new Map(Object.keys(subs || {}).map(Number).filter(i => i < snap.draws).map(i => [i, Number(subs[i])]));
    for (const i of new Set([...was.keys(), ...now.keys()])) {
      if (was.get(i) === now.get(i)) continue;
      const far = snap.draws - i;
      const how = !was.has(i) ? 'pinned now, not then' : !now.has(i) ? 'pinned then, not now' : 'pinned to another face';
      count(`snapshot pin differences, ${how}, ${far <= 5 ? 'within 5' : far <= 20 ? 'within 20' : far <= 100 ? 'within 100' : 'over 100'} dice before the turn`);
    }
  }
  return null;
}

/**
 * The search goes back and forth between the dice it holds and others - a
 * variant's and the clean ones it falls back to - so each turn keeps the last
 * few snapshots, each for the choices and pins before it, newest first: one
 * kept would be replaced at every switch, and each switch would play the
 * battle again from its start.
 */
const SNAPS_PER_TURN = 4;
function keepSnapshot(snaps, k, snap) {
  const key = s => `${s.pins}|${s.variants.join(',')}`;
  const list = (snaps.get(k) || []).filter(s => key(s) !== key(snap));
  list.unshift(snap);
  if (list.length > SNAPS_PER_TURN) list.length = SNAPS_PER_TURN;
  snaps.set(k, list);
}

function cloneSnapSet(s) {
  if (!s || typeof s !== 'object') return s;
  return {
    ...s,
    moves: s.moves ? s.moves.slice() : s.moves,
    evs: s.evs ? { ...s.evs } : s.evs,
    ivs: s.ivs ? { ...s.ivs } : s.ivs,
  };
}

/** A battle rebuilt from a snapshot, with the interceptor where it left off. */
function restoreSnapshot(snap, subs) {
  let battle;
  try {
    const parsed = snap._parsed || (snap._parsed = JSON.parse(snap.json));
    const state = {
      ...parsed,
      log: parsed.log.slice(),
      sides: parsed.sides.map(side => ({
        ...side,
        pokemon: side.pokemon.map(p => ({ ...p, set: cloneSnapSet(p.set) })),
      })),
    };
    battle = Battle.fromJSON(state);
    printAsBefore(battle);
  } catch {
    return null;
  }
  battle.restart(() => {});
  const st = install(battle);
  st.draws = snap.draws;
  st.reseeds = snap.reseeds;
  st.sinceReseed = snap.sinceReseed;
  const pairs = Object.entries(subs || {}).map(([i, v]) => [Number(i), Number(v)]);
  if (pairs.length) st.pins = new Map(pairs);
  return battle;
}

// During priority resolution Showdown may choose a fresh target. The
// result is only supplied to ModifyPriority callbacks. If the move and
// every possible source have no such callback, leave the draw in the
// trace but don't spend probes trying other faces of it.
function watchPriorityDraws(battle, trace, verifyPriority) {
  const getSpeed = battle.getActionSpeed;
  return function (action) {
    if (action.choice !== 'move' || action.zmove || action.maxMove || !action.move ||
        action.move.onModifyPriority !== undefined || battle.__rng?.dry) {
      return getSpeed.call(this, action);
    }
    const resolve = battle.getTarget;
    let first = true;
    const restore = override(battle, 'getTarget', function (pokemon, move, ...args) {
      const match = first && pokemon === action.pokemon && move === action.move;
      first = false;
      if (!match) return resolve.call(this, pokemon, move, ...args);
      const before = battle.__rng.draws;
      let choices = null, sampled;
      const fallback = battle.getRandomTarget;
      const undo = override(battle, 'getRandomTarget', function (user, what, ...rest) {
        if (pokemon !== user || what?.id !== move.id) return fallback.call(this, user, what, ...rest);
        const sample = battle.sample;
        const reset = override(battle, 'sample', function (items) {
          choices = items;
          sampled = sample.call(this, items);
          return sampled;
        });
        try { return fallback.call(this, user, what, ...rest); }
        finally { reset(); }
      });
      let target;
      try { target = resolve.call(this, pokemon, move, ...args); }
      finally { undo(); }
      const row = trace[trace.length - 1];
      if (target === sampled && choices?.length > 1 && row?.i === before && row.from === choices.length &&
          row.to < 0 && !row.chance && choices[row.value] === target && battle.__rng.draws === before + 1 &&
          choices.every(p => p?.battle === battle && !battle.findEventHandlers(pokemon, 'ModifyPriority', p).length)) {
        row.noop = true;
        verifyPriority?.push(row);
        count('unused priority draws');
      }
      return target;
    });
    try { return getSpeed.call(this, action); }
    finally { restore(); }
  };
}

/** Probe alternative explicit targets on the installed resolver without drawing. */
function priorityTargetCanChange(battle, resolve, pokemon, move, target, alternatives) {
  const abort = () => { throw new Error('target probe reached fallback or RNG'); };
  const restoreFallback = override(battle, 'getRandomTarget', abort);
  // Showdown's sample, shuffle and randomChance all draw through prng.random.
  const restoreRandom = override(battle.prng, 'random', abort);
  try {
    const targets = new Set([target]);
    for (const loc of alternatives) {
      const alternative = resolve.call(battle, pokemon, move, loc);
      if (alternative !== null && alternative?.battle !== battle) return true;
      targets.add(alternative);
    }
    // A different direct target matters if it can reach a priority callback.
    // getActionSpeed passes it as the source in both priority events.
    if (targets.size === 1) return false;
    if (move.onModifyPriority !== undefined) return true;
    for (const source of targets) {
      if (battle.findEventHandlers(pokemon, 'ModifyPriority', source).length) return true;
    }
    return false;
  } catch {
    return true;
  } finally {
    restoreRandom();
    restoreFallback();
  }
}

/**
 * Replay the whole battle under a given set of per-turn seeds.
 *
 * Stops at the first turn whose emitted lines disagree with the observed ones,
 * unless `tolerant` is set - which is how a best-effort log is produced after
 * the search gives up. With `steer`, that turn's damage, crit and accuracy dice
 * are read off the observed turn as they are thrown (`steerDice`).
 *
 * A run that stops at turn `t` takes a snapshot of the battle when turn `t`
 * begins, and a later run that stops there under the same earlier choices and
 * pins starts from it (`from`). Such a run replays one turn instead of all of
 * them. It carries the snapshot's recipe, not its own, so it has no input log:
 * only a run from turn 0 produces one.
 *
 * `tally.plays` counts the run, on the thread the search runs on.
 */
async function playThrough(options) {
  const kind = options.from ? 'plays from a turn'
    : `plays from the start, ${options.stopAt === undefined ? `through every turn, ${options.why || 'other'}` : options.stopAt === 0 ? 'through the first turn' : 'to a later turn'}`;
  const before = eventsNow();
  try {
    if (!options.unusedPriorityDraws || !globalThis.process?.env?.ENCOREABLE_VERIFY_TARGETS) {
      return await playThroughOnce(options);
    }
    const before = { ...options.radices };
    const verifyPriority = [];
    const run = await playThroughOnce({ ...options, verifyPriority });
    const signature = (r, changed) => turnPlaySignature({
      ...r,
      inputLog: r.inputLog?.filter(line => !line.startsWith('>rng at ')),
      trace: r.trace.map(row => row.i === changed.i ? { ...row, value: changed.value } : row),
    });
    for (const draw of verifyPriority) {
      for (let v = 0; v < draw.from; v++) {
        if (v === draw.value) continue;
        const other = await playThroughOnce({
          ...options, subs: { ...options.subs, [draw.i]: v }, tally: null, snaps: null, radices: { ...before },
        });
        if (other.trace.find(d => d.i === draw.i)?.value !== v || signature(other, draw) !== signature(run, draw)) {
          throw new ProbeVerificationError(`VERIFY_TARGETS changed priority draw ${draw.i} on turn ${draw.mark}`);
        }
        count('unused priority draws verified');
      }
    }
    return run;
  } finally {
    count(kind);
    count(`${kind} events`, eventsNow() - before);
  }
}

const attemptLimit = Symbol('rebuild attempt limit');

async function playThroughOnce({ header, segments, plans, reseeds, variants, radices = null, maxVariants = Infinity, subs, channel, exact, state0, dex, cutEarly = false, stopAt, snapshotAt = stopAt, descending = false, trialPrefixes = null, unusedPriorityDraws = false, verifyPriority = null, lateRolls = false, tolerant, steer = null, snaps = null, from = null, tally = null, lenientFrom = Infinity, recorded = null, guessed = null }) {
  if (tally) {
    if (tally.plays >= tally.limit) throw attemptLimit;
    tally.plays++;
  }
  // The header is written in two halves. `>start` builds the battle and nothing
  // else; `>player` builds the teams, and a set that does not state a gender
  // rolls for one right there (`sim/pokemon.ts:340`). Installing between the two
  // is what puts that roll under control - and it is why nothing here has to pin
  // a gender by hand, which would remove a draw the real battle made and shift
  // every draw after it.
  //
  // Two installations, deliberately different. The trace is a direct call: the
  // search needs every draw, and none of that belongs in a recipe. The pins go
  // in as a `>rng at` line, because they are the answer and the emitted log has
  // to carry it - `applyLine` appends the line to `battle.inputLog`, so the
  // reconstruction re-simulates itself with no help from this file. Installing
  // the interceptor never perturbs the stream, so the empty case writes nothing
  // and the log of a battle that needed no forcing carries no `>rng` at all.
  const restored = from ? restoreSnapshot(from, subs) : null;
  let stream = null;
  let drain = null;
  let battle;
  if (restored) {
    battle = restored;
  } else {
    from = null;
    stream = new BattleStream({ keepAlive: true });
    const sink = [];
    drain = (async () => { for await (const chunk of stream) sink.push(chunk); })();
    await stream.write(header[0]);
    if (!stream.battle) throw new Error('no battle after >start - the header is malformed');
    install(stream.battle);
    battle = stream.battle;
  }
  // After team selection Showdown serializes only the
  // selected Pokémon. A restored side's team can be shorter than the
  // preview, with different indices. Map the restored actors back
  // to their preview slots before the next switch can reorder them.
  const roster = from?.roster && new Map(battle.sides.flatMap((side, s) =>
    side.pokemon.map((p, i) => [p, from.roster[s][i]])));
  const slotOf = (side, p) => roster ? roster.get(p) : side.team.indexOf(p.set);
  // The ordinary turn probes only need a local trace. A trial that
  // continues past the turn also needs the entire input, including
  // the current pins and every earlier choice as originally written.
  const prefix = from && stopAt === undefined && trialPrefixes?.get(from);
  if (prefix) {
    battle.inputLog = prefix.inputLog.slice();
    // Installing the dice also wrapped the original log's push. A new
    // array needs the same wrapper for forced choices in doubles.
    keepTargets(battle);
    if (battle.inputLog[1]?.startsWith('>rng at ')) battle.inputLog.splice(1, 1);
    if (Object.keys(subs).length) battle.inputLog.splice(1, 0, atLine(subs));
  }
  rememberEmptyHandlers(battle, !!globalThis.process?.env?.ENCOREABLE_VERIFY_PROBES);
  const sendLine = stream
    ? line => stream.write(line)
    : (line) => {
      if (line.startsWith('>reseed ')) {
        battle.resetRNG(line.slice(8));
        battle.inputLog.push(`>reseed ${battle.prng.getSeed()}`);
      } else if (line.startsWith('>forcelose ')) {
        const arg = line.slice(11);
        battle.lose(arg);
        battle.inputLog.push(line);
      } else if (line === '>forcetie' || line.startsWith('>forcewin ')) {
        battle.win(line === '>forcetie' ? null : line.slice(10));
        battle.inputLog.push(line);
      } else if (line.startsWith('>player ')) {
        const [, side, json] = /^>player (p[12]) (.*)$/.exec(line);
        battle.setPlayer(side, JSON.parse(json));
      } else {
        const sp = line.indexOf(' ');
        battle.choose(line.slice(1, sp), line.slice(sp + 1));
      }
    };
  // A move a hidden disable turned into Struggle - Imprison's, in doubles - is
  // recorded as `move struggle`, which the request it answered never offered,
  // so that line would be refused on replay. The
  // choice that was written is recorded in its place. A default choice
  // can likewise serialize as a move without its required target.
  const written = {};
  if (!from || prefix) {
    const recordInput = battle.inputLog.push;
    battle.inputLog.push = function (line, ...rest) {
      const m = /^>(p[1-4]) (.*)$/.exec(String(line));
      const raw = m && written[m[1]];
      const fixed = raw && (raw === 'default' || /\bmove struggle\b/.test(m[2]) && !/\bstruggle\b/.test(raw)) ? `>${m[1]} ${raw}` : line;
      return recordInput.call(this, fixed, ...rest);
    };
  }
  const trace = traceOn(battle);
  if (prefix) for (const row of prefix.trace) trace.push(row);
  // Each draw also records how long the log was when it was thrown: a die
  // cannot change a line written before it.
  const push = trace.push;
  trace.push = row => push.call(trace, {
    ...row, at: battle.log.length,
    shuffle: !!battle.__rng?.shuffle,
    preparing: battle.event?.id === 'ModifyMove',
    // An effect can reveal a random interval or a sample several turns
    // later. Its id only orders probes, never decides a die.
    effect: row.chance ? undefined : battle.effect?.id,
    holder: !row.chance && battle.effect?.id ? battle.effectState?.target?.fullname : undefined,
    move: row.chance || row.to < 0 ? undefined : battle.activeMove?.id,
    // Gens 2 and 3 roll for every Quick Claw at once, as a turn begins, and print nothing.
    claw: battle.gen <= 3 && row.chance && battle.log.at(-1)?.startsWith('|turn|') &&
      battle.sides.some(side => side.pokemon.some(p => p.item === 'quickclaw')) ? battle.turn : undefined,
  });
  if (!from && subs && Object.keys(subs).length) await stream.write(atLine(subs));

  // A knockout prints 0 however far past the HP left the hit went. A search for
  // the sets behind a hit that should have been survived needs to know how far.
  const excess = [];
  const { spreadDamage } = battle;
  battle.spreadDamage = function (amounts, targets, ...rest) {
    const left = targets?.map(p => p && p.hp);
    const dealt = spreadDamage.call(this, amounts, targets, ...rest);
    targets?.forEach((p, i) => {
      if (p && left[i] > 0 && !p.hp && amounts[i] > left[i]) excess.push({ who: String(p), hp: amounts[i] - left[i], max: p.maxhp });
    });
    return dealt;
  };

  const compare = (k, slice) => compareTurn({ segments, exact, channel, lenientFrom }, k, slice);
  const at = { k: 0, logAt: 0 };
  // Record the earliest log position at which each active slot's explicit
  // target (`targetLoc` / `originalTarget`) is read by the simulator during
  // the turn. Two variants that differ only in a slot's explicit target that
  // was never read at or before the failing line execute identically up to it.
  let curTargetRead = null;
  let targetsWatched = false;
  const targetVariants = new Map();
  const choiceSlots = new WeakMap();
  const choiceSlot = action => {
    let slotKey = choiceSlots.get(action);
    if (slotKey === undefined) {
      // The queue can recalculate speed after the actor has changed slots.
      slotKey = `${action.pokemon.side.id}:${action.pokemon.position}`;
      choiceSlots.set(action, slotKey);
    }
    return slotKey;
  };
  // Ignore only the action's targetLoc read that supplies priority resolution.
  // Once the resolver is called, priority callbacks can read the queue as usual.
  let readingSpeedTarget = null;
  const noteTargetRead = (reads, slotKey, logAt = battle.log.length) => {
    const prev = reads.get(slotKey);
    if (prev === undefined || logAt < prev) reads.set(slotKey, logAt);
  };
  const origGetActionSpeed = unusedPriorityDraws && battle.activePerHalf === 2 ?
    watchPriorityDraws(battle, trace, verifyPriority) : battle.getActionSpeed;
  battle.getActionSpeed = function (action) {
    if (!curTargetRead || action.choice !== 'move' || !action.pokemon) {
      return origGetActionSpeed.call(this, action);
    }
    const slotKey = choiceSlot(action);
    const logBefore = battle.log.length;
    if (curTargetRead.get(slotKey) <= logBefore) return origGetActionSpeed.call(this, action);
    const variant = targetVariants.get(slotKey);
    if (!variant || action.zmove || action.maxMove) {
      noteTargetRead(curTargetRead, slotKey, logBefore);
      return origGetActionSpeed.call(this, action);
    }
    const drawsBefore = battle.__rng?.draws;
    const resolve = battle.getTarget;
    const prev = readingSpeedTarget;
    readingSpeedTarget = action;
    let read = true;
    const restoreTarget = override(battle, 'getTarget', function (pokemon, move, loc, ...rest) {
      const forSpeed = readingSpeedTarget === action;
      if (forSpeed) readingSpeedTarget = null;
      const target = resolve.call(this, pokemon, move, loc, ...rest);
      if (forSpeed && pokemon === action.pokemon && move === action.move && loc === variant.loc && !rest.length
        && (target === null || target?.battle === battle) && battle.__rng?.draws === drawsBefore) {
        read = priorityTargetCanChange(battle, resolve, pokemon, move, target, variant.alternatives);
      }
      return target;
    });
    try {
      return origGetActionSpeed.call(this, action);
    } finally {
      restoreTarget();
      readingSpeedTarget = prev;
      // Initial priority is resolved before the queue is sorted and its
      // action fields are wrapped.
      if (read || battle.__rng?.draws !== drawsBefore) noteTargetRead(curTargetRead, slotKey, logBefore);
    }
  };
  const origQueueSort = battle.queue.sort;
  battle.queue.sort = function () {
    if (curTargetRead && !targetsWatched) {
      targetsWatched = true;
      const targetRead = curTargetRead;
      for (const action of this.list) {
        if ((action.choice === 'move' || action.choice === 'beforeTurnMove') && action.pokemon && action.targetLoc) {
          const slotKey = choiceSlot(action);
          let tl = action.targetLoc;
          let ot = action.originalTarget;
          Object.defineProperty(action, 'targetLoc', {
            configurable: true, enumerable: true,
            get() {
              if (readingSpeedTarget !== action) noteTargetRead(targetRead, slotKey);
              return tl;
            },
            set(v) { tl = v; },
          });
          Object.defineProperty(action, 'originalTarget', {
            configurable: true, enumerable: true,
            get() { noteTargetRead(targetRead, slotKey); return ot; },
            set(v) { ot = v; },
          });
        }
      }
    }
    return origQueueSort.call(this);
  };
  // A speed-tie shuffle inside `eachEvent` (most often `eachEvent('Update')`)
  // is a mathematical no-op whenever none of the tied Pokemon has any event
  // handler for `eventid`: every permutation of the tied group invokes zero
  // callbacks. Tag those trace rows so the search never probes or pairs them.
  const eachStack = [];
  const origEachEvent = battle.eachEvent;
  battle.eachEvent = function (eventid, effect, relayVar) {
    if (battle.__rng?.dry) return origEachEvent.call(this, eventid, effect, relayVar);
    const frame = { eventid, sortingDone: false, drawStart: -1, drawEnd: -1, tied: null, hadEffect: false };
    eachStack.push(frame);
    try {
      return origEachEvent.call(this, eventid, effect, relayVar);
    } finally {
      eachStack.pop();
      if (!frame.hadEffect && frame.drawEnd > frame.drawStart) {
        for (let j = trace.length - 1; j >= 0; j--) {
          const row = trace[j];
          if (row.i < frame.drawStart) break;
          if (row.i < frame.drawEnd) row.noop = true;
        }
      }
    }
  };
  const origSpeedSort = battle.speedSort;
  battle.speedSort = function (list, cmp) {
    if (state0.openSheet && list === battle.queue.list && !battle.__rng?.dry) {
      const start = trace.length;
      const sorted = origSpeedSort.call(this, list, cmp);
      for (let j = start; j < trace.length; j++) trace[j].actionOrder = true;
      return sorted;
    }
    const frame = eachStack.length ? eachStack[eachStack.length - 1] : null;
    if (frame && !frame.sortingDone && !battle.__rng?.dry) {
      const d0 = battle.__rng?.draws ?? 0;
      const res = origSpeedSort.call(this, list, cmp);
      const d1 = battle.__rng?.draws ?? 0;
      frame.sortingDone = true;
      if (d1 > d0) {
        frame.drawStart = d0;
        frame.drawEnd = d1;
        const counts = new Map();
        for (const p of list) counts.set(p.speed, (counts.get(p.speed) || 0) + 1);
        frame.tied = new Set();
        for (const p of list) if (counts.get(p.speed) > 1) frame.tied.add(p);
      }
      return res;
    }
    return origSpeedSort.call(this, list, cmp);
  };
  const origEachRunEvent = battle.runEvent;
  battle.runEvent = function (eventid, target, source, sourceEffect, relayVar, onEffect, fastExit) {
    const frame = eachStack.length ? eachStack[eachStack.length - 1] : null;
    if (frame && frame.sortingDone && !frame.hadEffect && frame.tied && eventid === frame.eventid && frame.tied.has(target)) {
      if (this.findEventHandlers(target, eventid, source).length > 0) {
        frame.hadEffect = true;
      } else {
        const d0 = battle.__rng?.draws;
        const l0 = this.log.length;
        const res = origEachRunEvent.call(this, eventid, target, source, sourceEffect, relayVar, onEffect, fastExit);
        if (battle.__rng?.draws !== d0 || this.log.length !== l0) frame.hadEffect = true;
        return res;
      }
    }
    return origEachRunEvent.call(this, eventid, target, source, sourceEffect, relayVar, onEffect, fastExit);
  };
  const steered = steer === null ? null : new Map();
  const announced = steered && lateRolls && battle.activePerHalf === 2 ? new Map() : null;
  if (steered) steerDice(battle, { at, turn: steer, compare, channel, out: steered, announced });
  if (!from) await stream.write(header.slice(1).join('\n'));

  const notes = from ? from.notes.slice() : [];
  // The turns where a choice the replay never showed was substituted.
  const hidden = from ? from.hidden.slice() : [];
  // The turns on which a move read a Pokemon in the back of the party: who
  // stands there, and where, is the team preview's hidden choice.
  const party = from ? from.party.slice() : [];
  const partySides = from?.partySides ? from.partySides.slice() : [];
  watchParty(battle, at, party, partySides);
  // Each choice written, with how long the log was when it was: like a die, a
  // choice cannot change a line written before it.
  const choices = prefix ? prefix.choices.slice() : [];
  const diffs = [];
  const widths = from ? from.widths.slice() : [];
  const starts = from ? from.starts.slice() : [];
  const invisiblePrios = prefix ? prefix.invisiblePrios.slice() : [];
  const slotDigitsByTurn = prefix ? prefix.slotDigits.slice() : [];
  const layouts = trialPrefixes && !from ? [] : null;
  let targetRead = null;
  let badTurn = null;
  // The best-effort replay already plays through HP differences. Keep
  // its prefix to the first non-HP stop, exactly where lookahead starts
  // searching. A refused choice or a new radix can change a second
  // play, so in those cases let lookahead run from the start as usual.
  let reading = tolerant && state0.openSheet;
  let ahead = null;
  let logAt = from ? from.logAt : 0;

  for (let k = from ? from.turn : 0; k < segments.length; k++) {
    // A redraw walks backwards. Saving only the requested turn leaves
    // the very next probe starting at zero again. Keep sparse positions
    // on the way there, using the same choice and dice checks as usual.
    const earlier = descending && snaps && steer === snapshotAt && k < snapshotAt && k % 8 === 0 && !snaps.has(k);
    if (snaps && (!from || k > from.turn) && (k === snapshotAt || earlier) && k >= 1) {
      const snap = takeSnapshot(battle, { k, subs, variants, logAt, starts, widths, notes, hidden, party, partySides });
      if (snap) {
        if (roster || battle.sides.some(side => side.pokemon.length !== side.team.length)) {
          snap.roster = battle.sides.map(side => side.pokemon.map(p => slotOf(side, p)));
        }
        keepSnapshot(snaps, k, snap);
        if (earlier) count('snapshots kept on a backward scan');
        else if (trialPrefixes && !from && k >= 2 && trace.length === snap.draws) {
          trialPrefixes.set(snap, {
            trace: trace.slice(), choices: choices.slice(), inputLog: battle.inputLog.slice(),
            invisiblePrios: invisiblePrios.slice(), slotDigits: slotDigitsByTurn.slice(),
            radices: layouts.slice(),
          });
        }
      }
    }
    markDraws(battle, k);
    at.k = k;
    at.logAt = logAt;
    starts[k] = logAt;
    curTargetRead = k >= 1 ? new Map() : null;
    targetsWatched = false;
    targetVariants.clear();
    if (k >= 1 && reseeds[k]) await sendLine(`>reseed ${reseeds[k]}`);

    // `variant` is a mixed-radix counter over every undetermined target in the
    // turn: each unknown consumes one digit, so incrementing it walks the whole
    // space of substitutions without enumerating it. On a turn with more
    // variants than the search walks, the choices the replay never showed - a
    // fainted, flinched or fully paralysed Pokemon's move - take the low
    // digits, so they are walked first: a target the replay shows where a move
    // landed is a good guess, and an unseen move is none. Their radix is the
    // one the turn's first play found (`radices`), the same in every probe of
    // the rebuild.
    const variant = variants?.[k] || 0;
    const unseen = radices?.[k] || 0;
    if (layouts) layouts[k] = unseen;
    let low = unseen ? variant % unseen : 0;
    let high = unseen ? Math.floor(variant / unseen) : variant;
    const state = {
      openSheet: state0.openSheet,
      reveal: state0.reveal,
      previews: state0.previews,
      sizes: state0.sizes,
      disguises: state0.disguises,
      sheets: state0.sheets,
      rawLines: state0.rawLines,
      unmaskedLines: state0.unmaskedLines,
      forced: { p1: [...plans[k].forced.p1], p2: [...plans[k].forced.p2] },
      unsatisfied: null,
      selfSwitchLast: selfSwitchLast(dex),
      invisiblePrios: [],
      variantWidth: 1,
      unseenWidth: 1,
      guard: 0,
      recordDigits: k >= 1 && (!from || Boolean(prefix)),
      slotDigits: k >= 1 && (!from || prefix) ? [] : null,
      nextVariantDigit(radix, hidden = false, slotKey = null, specOpts = null) {
        if (radix <= 1) return 0;
        if (this.recordDigits) {
          if (this.guard === 1 && slotKey && specOpts) this.slotDigits.push({ slotKey, hidden, options: specOpts });
          else { this.slotDigits = null; this.recordDigits = false; }
        }
        this.variantWidth *= radix;
        if (hidden) this.unseenWidth *= radix;
        let digit;
        if (hidden && unseen) {
          digit = low % radix;
          low = Math.floor(low / radix);
        } else {
          digit = high % radix;
          high = Math.floor(high / radix);
        }
        const picked = specOpts?.[digit];
        if (curTargetRead && this.guard === 1 && picked?.target) {
          const alternatives = specOpts
            .filter(o => o.base === picked.base && o.target && o.target !== picked.target)
            .map(o => Number(o.target));
          if (alternatives.length) targetVariants.set(slotKey, { loc: Number(picked.target), alternatives });
        }
        return digit;
      },
    };

    // Drive this turn until the simulator moves past it. A battle that ended
    // without a Pokemon deciding it ends here once everything before its
    // `|win|` has been printed.
    // Recorded choice windows already include the preview and any mid-turn replacements.
    for (const line of recorded?.turns[k] || []) {
      if (battle.ended || battle.turn !== k) break;
      const m = /^>(p[12]) (.*)$/.exec(line);
      if (m) {
        written[m[1]] = m[2];
        choices.push({ turn: k, side: m[1], choice: m[2], at: battle.log.length });
      }
      await sendLine(line);
    }
    const ending = !recorded && !cutEarly && k === segments.length - 1 ? forcedEnding(segments[k], battle.sides) : null;
    state.closing = !cutEarly && k === segments.length - 1 && /^\|(?:win\||tie)/.test(battleLines(segments[k]).at(-1));
    // One saved before it was over says no more than what it had printed by then: nothing is chosen after that.
    const unended = !recorded && !cutEarly && k === segments.length - 1 && k > 0 && !state.closing;
    let guard = 0;
    while (!recorded && !battle.ended) {
      if (k >= 1 && battle.turn > k) break;
      if (k === 0 && battle.turn >= 1) break;
      const waiting = battle.sides.filter(s => s.requestState);
      if (!waiting.length) break;
      if (unended) {
        const { wantHard, gotHard } = compare(k, battle.log.slice(logAt));
        if (gotHard.length === wantHard.length && gotHard.every((line, i) => line === wantHard[i])) break;
      }
      if (ending) {
        const { wantHard, gotHard } = compare(k, battle.log.slice(logAt));
        if (gotHard.length === wantHard.length - 1 && gotHard.every((line, i) => line === wantHard[i])) {
          await sendLine(ending);
          break;
        }
      }
      if (++guard > 24) {
        state.unsatisfied = `turn ${k} never resolved after ${guard} choice rounds`;
        state.cap = 'choiceRounds';
        break;
      }
      state.guard = guard;
      const before = `${battle.turn}:${battle.log.length}:${battle.sides.map(s => s.requestState).join('')}`;
      for (const side of waiting) {
        // A side whose choice an earlier round already made is left waiting
        // once the other side's choice resolves the turn: nothing to write.
        if (!side.requestState) continue;
        written[side.id] = choiceFor(side, plans[k], state, notes);
        choices.push({ turn: k, side: side.id, choice: written[side.id], at: battle.log.length });
        await sendLine(`>${side.id} ${written[side.id]}`);
      }
      const after = `${battle.turn}:${battle.log.length}:${battle.sides.map(s => s.requestState).join('')}`;
      if (before === after) {
        // A rejected choice is a silent no-op: the error goes to the side
        // channel, never to the battle log, and the turn simply does not
        // advance. Assert progress or it hangs unnoticed.
        state.unsatisfied = `turn ${k}: a choice was rejected - nothing advanced`;
        // The rejected *trial* can point the team search at an active
        // slot even when neither side has printed an action. This is
        // not an observation of the original battle.
        state.refused = waiting.flatMap(side => {
          if (!side.choice.error || side.requestState !== 'move') return [];
          const actor = side.active[side.choice.actions.length];
          if (!actor) return [];
          // Imprison refuses a move because its user knows the move too.
          const by = new Set(actor.moveSlots.filter(m => m.disabled).map(m => toID(m.disabledSource)));
          const blockers = actor.foes().filter(foe => Object.keys(foe.volatiles).some(id => by.has(id)));
          return [actor, ...blockers].map(p => `${p.side.id}:${slotOf(p.side, p)}`);
        });
        state.locked = waiting.some(side => side.choice.error && side.active[side.choice.actions.length]?.getLockedMove());
        console.log('   REFUSED turn', k, waiting.map(side => `${side.id} ${written[side.id]} ${side.choice.error} ${JSON.stringify(side.active.map(x => x && [x.name, x.item, x.moveSlots.map(m => `${m.id}:${m.pp}${m.disabled ? '!' : ''}`).join()]))}`).join(' ; '));
        state.accepted = waiting.reduce((n, side) => n + side.choice.actions.length, 0);
        break;
      }
      if (state.unsatisfied) break;
    }

    widths[k] = state.variantWidth;
    invisiblePrios[k] = state.invisiblePrios;
    // Only a turn with more variants than the search walks needs the unseen
    // choices first; every variant of any other turn is walked anyway.
    // A turn handed in with its layout keeps it, 0 for the plain one.
    if (radices && radices[k] == null && state.unseenWidth > 1 && state.variantWidth > maxVariants) radices[k] = state.unseenWidth;
    // A pin can start this turn on a nonzero variant before its first
    // play has established the hidden-choice radix. The same number may
    // now name different moves. Never attribute that play's target reads
    // to choices decoded with the newly learned radix.
    if (state.slotDigits && (!variant || unseen === (radices?.[k] || 0))) slotDigitsByTurn[k] = state.slotDigits;
    if (state.invisible && !hidden.includes(k)) hidden.push(k);
    const slice = battle.log.slice(logAt);
    logAt = battle.log.length;

    const { wantHard, gotHard } = compare(k, slice);
    // A refused choice is often the echo of a line that already went wrong: a
    // Pokemon knocked out that the replay shows standing is then asked to be
    // replaced, and nothing was. That line is a die the search can move; only a
    // refusal behind lines that all agree is a matter of legality.
    // A replay can also stop on a turn whose replacements were never chosen - a
    // forfeit, the timer - and a last turn that printed everything it shows is
    // reproduced, whatever the simulator is still waiting for.
    const divergence = lines => {
      const found = firstDivergence(wantHard, lines);
      // Even if a later line differs, the matching entrance may have
      // drawn the wrong teammate. Resolve that draw before fitting HP.
      if (plans[k].dragged) for (const { slot, actor, line } of plans[k].dragged) {
        const index = wantHard.indexOf(line);
        if (index < 0 || found && (found.index <= index || leftSlot(lines, index, slot))) continue;
        const chosen = battle.getSide(identSide(slot)).active[identSlot(slot)];
        if (chosen && chosen.name !== identName(actor)) {
          return { index, expected: actor, actual: slot + ': ' + chosen.name };
        }
      }
      const announced = abilityTurns.get(segments[k]);
      if (found || !announced) return found;
      const wrong = abilityDifference(announced, onChannel(slice, -1));
      return wrong ? { index: wantHard.length, expected: wrong.expected, actual: wrong.actual || '' } : found;
    };
    const found = divergence(gotHard);
    const early = found && found.index < gotHard.length ? found : null;
    const finished = !found && !cutEarly && k === segments.length - 1;
    // `cap` marks a turn our own guard gave up on, which no refusal decided.
    const diff = state.unsatisfied && !finished
      ? (early || { index: -1, prefix: gotHard.length, expected: state.unsatisfied, actual: '',
        ...(state.refused?.length ? { refused: state.refused, accepted: state.accepted, locked: state.locked } : {}), ...(state.cap ? { cap: state.cap } : {}) }) : found;

    if (reading && (state.unsatisfied || (variant && unseen !== (radices?.[k] || 0)))) reading = false;
    if (diff) {
      // The tolerant prefix and a fresh lookahead must describe the
      // same stop, including a refused move or damage beyond a knockout.
      const describe = (diff, lines) => {
        if (state.disabled && !diff.refused) diff.refused = state.disabled.map(p => `${p.side.id}:${slotOf(p.side, p)}`);
        const [, kind, who, hp] = String(diff.actual || '').split('|');
        const over = kind === '-damage' && hp === '0 fnt' && excess.findLast(x => x.who === who);
        // A hit one side was held at 1 HP through is still a hit of another size. One
        // held only in the trial, by what the replay never shows, is not about size,
        // unless that Pokemon can have nothing else.
        const [real, tried] = [wantHard, lines].map(lines => diff.index >= 0 && heldHit(lines, diff.index));
        const certain = held => {
          // The matching single-turn announcement already identifies the
          // effect even when only the trial hit triggered its activation.
          if (diff.actual.startsWith('|-activate|') &&
              wantHard.slice(0, diff.index).includes(diff.actual.replace('|-activate|', '|-singleturn|'))) return true;
          // The hit can reveal its target's survival item by removing it
          // instead of triggering it. Fit the damage with that item held.
          if (diff.actual.startsWith('|-enditem|')) {
            for (let i = diff.index + 1; wantHard[i]?.startsWith('|-'); i++) {
              if (wantHard[i].startsWith(diff.actual + '|[from] move: ')) return true;
            }
          }
          const bearer = battle.sides.flatMap(side => side.active).find(p => p && held.split('|')[2] === `${p.side.id}${'abc'[p.position]}: ${p.name}`);
          return bearer && (guessed && !guessed.includes(bearer.side.id) ||
            diff.actual.startsWith('|-ability|') && new Set(Object.values(bearer.baseSpecies.abilities)).size === 1);
        };
        const plain = (line, held) => /^\|-damage\|[^|]+\|[^|]+$/.test(line || '') && line.split('|')[2] === held.split('|')[2];
        const hit = real && plain(diff.actual, real) ? { expected: real } :
          tried && plain(diff.expected, tried) && (segments.some(lines => lines.includes(diff.actual)) || certain(tried)) ? { actual: tried } : null;
        return { turn: k, ...diff, ...(over && { over: over.hp / over.max }), ...(hit && { hit }) };
      };
      if (reading) {
        const lines = pastHp(wantHard, gotHard);
        const other = divergence(lines);
        if (other) {
          ahead = { badTurn: k, diffs: [describe(other, lines)], inputLog: [...battle.inputLog], rawLog: [...battle.log], trace: [...trace] };
          reading = false;
        }
      }
      diffs.push(describe(diff, gotHard));
      badTurn = k;
      targetRead = targetsWatched ? [...curTargetRead.entries()] : null;
      if (!tolerant) break;
    }
    if (stopAt !== undefined && k >= stopAt) {
      if (targetRead === null && targetsWatched) targetRead = [...curTargetRead.entries()];
      break;
    }
  }

  const subHps = {};
  for (const side of battle.sides) {
    for (const p of side.pokemon) {
      if (p.volatiles?.substitute) subHps[`${side.id}:${p.name}`] = p.volatiles.substitute.hp;
    }
  }

  const result = {
    badTurn,
    diffs,
    widths,
    invisiblePrios,
    slotDigits: slotDigitsByTurn,
    targetRead,
    starts,
    notes,
    hidden,
    party,
    partySides,
    trace,
    choices,
    steer: steered,
    announced,
    subHps,
    inputLog: from && !prefix ? null : [...battle.inputLog],
    rawLog: [...battle.log],
    turn: battle.turn,
    ended: battle.ended,
    winner: battle.winner || null,
  };
  if (reading) ahead = { badTurn: null, diffs: [], inputLog: result.inputLog, rawLog: result.rawLog, trace };
  if (ahead) result.ahead = ahead;

  if (stream) {
    stream.destroy?.();
    await Promise.race([drain, Promise.resolve()]);
  }
  return result;
}

// Keep only the most recent turn's plays: a stalled turn asks for the same
// pins in its scans, trial rollbacks and later slices of a variant's budget.
const TURN_PLAYS_KEPT = 128;

export class ProbeVerificationError extends Error {}

// Raw offsets index target reads and dice. Keep every line in its slot.
const turnPlaySignature = run => JSON.stringify(
  { ...run, rawLog: maskTimestamps(run.rawLog) },
  (_, value) => (value instanceof Map ? [...value] : value),
);

export function verifyTrial(result, expected, why) {
  // A lookahead is a separate play. Its clock can tick between
  // trials too. Keep every other line and its offset in the comparison.
  const signature = r => turnPlaySignature({
    ...r, log: maskTimestamps(r.log),
    ahead: r.ahead && { ...r.ahead, rawLog: maskTimestamps(r.ahead.rawLog) },
  });
  if (signature(result) !== signature(expected)) throw new ProbeVerificationError(`VERIFY_PROBES changed trial with ${why}`);
}

/** A run up to turn `t`, from that turn's snapshot when one fits. */
const runTo = async (common, subs, t, steer = null) => {
  const from = snapshotFor(common, subs, t);
  const memo = common.turnPlays;
  const radix = common.radices[t] || 0;
  let key = null;
  let res;
  if (memo && from?.turn === t) {
    if (memo.turn !== t) {
      memo.turn = t;
      memo.runs.clear();
    }
    key = `${common.id}|${from.id}|${common.variants[t] || 0}|${radix}|${steer}|${pinsBefore(subs, Infinity)}`;
    res = memo.runs.get(key);
  }
  if (res && !memo.verify) {
    // The search still spends a logical play and reads its target accesses.
    // Only the duplicate simulator work goes away.
    common.tally.plays++;
    count('turn plays reused');
  } else {
    const fresh = await playThrough({ ...common, subs, stopAt: t, steer, from });
    // A failed restore plays from the beginning. A play that learns a radix
    // also changes later variant decoding. Leave both on the normal path.
    const reusable = key !== null && fresh.inputLog === null && (common.radices[t] || 0) === radix;
    if (res) {
      if (!reusable || turnPlaySignature(res) !== turnPlaySignature(fresh)) {
        throw new ProbeVerificationError(`VERIFY_PROBES mismatch on turn ${t}, variant ${common.variants[t] || 0}`);
      }
      count('turn plays verified');
    } else if (reusable) {
      if (memo.runs.size >= TURN_PLAYS_KEPT) memo.runs.delete(memo.runs.keys().next().value);
      // The interceptor's trace.push closes over the whole battle.
      memo.runs.set(key, { ...fresh, trace: [...fresh.trace] });
    }
    res = fresh;
  }
  if (common.onRun) common.onRun(res);
  return res;
};

/** Choice tuple `{ base, target, str, prio, miss }[]` of variant `v` on a turn. */
function variantSpec(slotDigits, unseen, v) {
  let low = unseen ? v % unseen : 0;
  let high = unseen ? Math.floor(v / unseen) : v;
  const out = new Array(slotDigits.length);
  for (let i = 0; i < slotDigits.length; i++) {
    const d = slotDigits[i];
    const radix = d.options.length;
    let digit;
    if (d.hidden && unseen) {
      digit = low % radix;
      low = Math.floor(low / radix);
    } else {
      digit = high % radix;
      high = Math.floor(high / radix);
    }
    out[i] = d.options[digit];
  }
  return out;
}

/**
 * Bitmask of `slotDigits` whose explicit target (`targetLoc` / `originalTarget`)
 * was read by the simulator at or before `r`'s failing line on turn `t`, or -1
 * if `r` cannot establish target independence (solved, rejected, missing data).
 */
function computeReadMask(common, r, t, slotDigits) {
  if (!slotDigits || !slotDigits.length || r.badTurn !== t || !r.diffs?.[0]
    || r.diffs[0].index < 0 || !r.targetRead || r.starts?.[t] === undefined) return -1;
  const start = r.starts[t];
  const failLogAt = turnFailLogAt(common, t, start, r.rawLog.slice(start), r.diffs[0].index, true, false);
  let mask = 0;
  for (const [slotKey, readAt] of r.targetRead) {
    if (readAt > failLogAt) continue;
    for (let i = 0; i < slotDigits.length; i++) {
      if (slotDigits[i].slotKey === slotKey) mask |= (1 << i);
    }
  }
  return mask;
}

/**
 * Whether two variant choice specs agree on every base move, every non-explicit
 * target, and every explicit target slot flagged in `mask`.
 */
function sameUnderMask(a, b, mask) {
  for (let i = 0; i < a.length; i++) {
    if (a[i].base !== b[i].base) return false;
    if ((a[i].target === null || b[i].target === null || (mask & (1 << i))) && a[i].target !== b[i].target) return false;
  }
  return true;
}

// ------------------------------------------------------------ parallel probes

/**
 * Worker threads that run probes ahead of the search.
 *
 * A probe is a pure function of the snapshot it starts from and the pins it is
 * given, so it can run anywhere. The search itself is unchanged: it still asks
 * for one probe at a time, in the same order, against the same budget, and a
 * worker only answers a question before it is asked. What a reconstruction finds
 * therefore never depends on how many threads found it - only how long it took.
 *
 * The pool is sized per machine: `os.availableParallelism()` less the thread the
 * search runs on, and no pool at all below two workers, where the messages would
 * cost more than they save. This file is the workers' entry too.
 */
const PROBE_ROLE = 'reconstruct-probe';

/**
 * Contexts and snapshots one worker holds. Both ends forget the same way - the
 * oldest that the message in hand does not use - so the main thread always
 * knows what a worker still has.
 */
const HELD = 16;
function hold(list, key, inUse) {
  list.push(key);
  const gone = [];
  while (list.length > HELD) {
    const at = list.findIndex(k => !inUse.includes(k));
    gone.push(...list.splice(at, 1));
  }
  return gone;
}

let contextCount = 0;
let snapshotCount = 0;
let workers = null;

/** What a worker needs to replay one reconstruction's turns. */
const contextPayload = ({ formatid, header, segments, plans, reseeds, channel, exact, state0, cutEarly, lenientFrom }) =>
  ({ formatid, header, segments, plans, reseeds, channel, exact, state0, cutEarly, lenientFrom });

function probePool(threads, formatid) {
  const size = Math.max(0, Math.floor(threads) - 1);
  if (size < 2 || !isMainThread) return null;
  if (workers?.size === size) return workers;
  workers?.close();
  workers = createPool(size, formatid);
  return workers;
}

function createPool(size, formatid) {
  const slots = [];
  const waiting = [];
  let jobs = 0;

  const pump = () => {
    for (const slot of slots) {
      if (!slot.ready || slot.busy || slot.dead || !waiting.length) continue;
      const job = waiting.shift();
      const msg = { job: ++jobs, ctx: { id: job.common.id }, snap: { id: job.snap.id }, subs: job.subs, variants: job.variants, radices: job.radices, t: job.t };
      const inUse = [`c${job.common.id}`, `s${job.snap.id}`];
      if (!slot.held.includes(inUse[0])) {
        msg.ctx.payload = contextPayload(job.common);
        hold(slot.held, inUse[0], inUse);
      }
      if (!slot.held.includes(inUse[1])) {
        msg.snap.payload = { ...job.snap, log: undefined, _parsed: undefined };
        hold(slot.held, inUse[1], inUse);
      }
      job.state = 'sent';
      slot.busy = job;
      // Held only while it works: an idle pool never keeps the process alive.
      slot.worker.ref();
      slot.worker.postMessage(msg);
    }
  };

  for (let i = 0; i < size; i++) {
    const worker = new Worker(new URL(import.meta.url), { workerData: { role: PROBE_ROLE, formatid } });
    const slot = { worker, ready: false, busy: null, dead: false, held: [] };
    worker.on('message', (msg) => {
      if (msg.ready) { slot.ready = true; pump(); return; }
      const job = slot.busy;
      slot.busy = null;
      worker.unref();
      if (job) {
        job.state = 'done';
        if (msg.error) job.reject(new Error(msg.error)); else job.resolve(msg.run);
      }
      pump();
    });
    worker.on('error', (err) => {
      slot.dead = true;
      worker.unref();
      if (slot.busy) { slot.busy.reject(err); slot.busy = null; }
    });
    // Listening refs the worker's port, so this comes after the listeners.
    worker.unref();
    slots.push(slot);
  }

  return {
    size,
    submit(common, snap, subs, t) {
      const job = { common, snap, subs, variants: common.variants.slice(), radices: { ...common.radices }, t, state: 'queued' };
      job.promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
      job.promise.catch(() => {});
      waiting.push(job);
      pump();
      return job;
    },
    withdraw(job) {
      const at = waiting.indexOf(job);
      if (at < 0) return false;
      waiting.splice(at, 1);
      return true;
    },
    close() {
      for (const slot of slots) slot.worker.terminate();
    },
  };
}

/**
 * The worker's side: hold what it is sent, answer one probe at a time. The
 * simulator loads its data on the first battle it builds, which costs far more
 * than a probe, so a worker builds one before it says it is ready - until then
 * the search runs its probes itself.
 */
function serveProbes() {
  const held = new Map();
  const order = [];
  const dexes = new Map();
  new Battle({ formatid: workerData.formatid });
  parentPort.on('message', async ({ job, ctx, snap, subs, variants, radices, t }) => {
    try {
      const inUse = [`c${ctx.id}`, `s${snap.id}`];
      for (const [key, payload] of [[inUse[0], ctx.payload], [inUse[1], snap.payload]]) {
        if (!payload) continue;
        held.set(key, payload);
        for (const gone of hold(order, key, inUse)) held.delete(gone);
      }
      const common = held.get(`c${ctx.id}`);
      const from = held.get(`s${snap.id}`);
      if (!dexes.has(common.formatid)) dexes.set(common.formatid, Dex.forFormat(common.formatid));
      const run = await playThrough({ ...common, dex: dexes.get(common.formatid), variants, radices, subs, stopAt: t, from });
      parentPort.postMessage({
        job,
        run: {
          badTurn: run.badTurn, diffs: run.diffs, starts: run.starts, widths: run.widths,
          targetRead: run.targetRead,
          trace: [...run.trace], tail: run.rawLog.slice(from.logAt), subHps: run.subHps,
        },
      });
    } catch (err) {
      parentPort.postMessage({ job, error: String(err?.stack || err) });
    }
  });
  parentPort.postMessage({ ready: true });
}

/**
 * The probes of one turn's search, answered by the pool when it got there first
 * and on this thread otherwise. `ahead` names the probes the search is about to
 * ask for, in the order it will ask; `get` is the asking. A probe still waiting
 * for a worker when it is asked for is taken back and run here, and anything a
 * worker could not answer is run here too, so the pool can only save time. A
 * probe a worker answered counts as a run the search played; one a worker ran
 * ahead that was never asked for does not, so the count is the same for any
 * number of threads.
 */
function prober(common, t) {
  const jobs = new Map();
  const keyOf = subs => Object.keys(subs).map(Number).sort((a, b) => a - b).map(i => `${i}=${subs[i]}`).join(' ');
  return {
    ahead(limit, plans) {
      // A single probe has nothing to overlap. In a serial search
      // don't copy the whole history of pinned draws for every
      // candidate a worker might otherwise have taken.
      if (limit < 2 || common.threads < 3) return;
      const list = [];
      for (const plan of plans()) {
        list.push(plan);
        if (list.length >= limit) break;
      }
      if (list.length < 2) return;
      common.pool ||= probePool(common.threads, common.formatid);
      if (!common.pool) return;
      for (const subs of list) {
        const key = keyOf(subs);
        if (jobs.has(key)) continue;
        const snap = snapshotFor(common, subs, t);
        if (snap) jobs.set(key, common.pool.submit(common, snap, subs, t));
      }
    },
    async get(subs) {
      const job = jobs.size && jobs.get(keyOf(subs));
      // The search itself only ever waits on promises, so a worker's messages
      // are read only when it yields: once, before a queued probe is taken back.
      if (job?.state === 'queued') await new Promise(resolve => setImmediate(resolve));
      if (job && !(job.state === 'queued' && common.pool.withdraw(job))) {
        try {
          const run = await job.promise;
          if (common.tally) common.tally.plays++;
          const out = { ...run, rawLog: job.snap.log.slice(0, job.snap.logAt).concat(run.tail), steer: null, inputLog: null, notes: [], hidden: [] };
          if (common.onRun) common.onRun(out);
          return out;
        } catch { /* run it here */ }
      }
      return runTo(common, subs, t);
    },
    cancel() {
      for (const job of jobs.values()) if (job.state === 'queued') common.pool.withdraw(job);
      jobs.clear();
    },
  };
}

// A Pokemon that changes forme, is cured or loses what its ability raised as it leaves
// (Zero to Hero, Natural Cure, Protosynthesis) says so before the switch that sends another one in.
const LEAVES = /^\|(?:-end\|p[12][a-d]: [^|]+\|ability: |(?:detailschange|-formechange|-curestatus)\|p[12][a-d]: |-(?:end|heal)\|p[12][a-d]: .*\|\[silent\]$)/;

/** The switch that the line at this place belongs to, if one leaves with it. */
export function switchAfter(lines, i) {
  if (!LEAVES.test(lines[i] || '')) return null;
  // Ending an ability can let other abilities announce themselves
  // before the replacement arrives. Stay within that one action.
  let at = i + 1;
  if (lines[i].startsWith('|-end|') && lines[i].includes('|ability: ')) {
    while (lines[at]?.startsWith('|-')) at++;
  }
  const next = lines[at];
  return next && next.startsWith(`|switch|${lines[i].split('|')[2].slice(0, 3)}: `) ? next : null;
}

// A Pokemon's turn to act opens with its move, with what kept it from moving,
// with its confusion or the end of it, with its infatuation, with a Struggle, or with its waking up or thawing. A Z-Power, a change of forme that
// names no cause (Stance Change) and a Chilly Reception are told of just before the move.
const OPENS_ACT = /^\|(move|cant|-zpower)\||^\|-prepare\|.*\|\[premajor\]$|^\|-(?:activate|end)\|[^|]+\|confusion$|^\|-activate\|[^|]+\|move: (?:Attract|Struggle)(?:\||$)|^\|-curestatus\|[^|]+\|(?:(?:slp|frz)\|\[msg\]$|frz\|\[from\] move: )|^\|-formechange\|[^|]+\|[^|]+\|?$/;

export function opensMoveAct(text) {
  if (!OPENS_ACT.test(text)) {
    // A forme change can be the first announcement of a move when
    // the ability that makes it runs during move modification.
    if (!text?.startsWith('|-formechange|')) return false;
    const from = tagsOf(text).from;
    return !!(from?.startsWith('ability: ') && Dex.abilities.get(from.slice(9)).onModifyMove);
  }
  const kind = text.split('|')[1];
  if (kind === 'cant') return !tagsOf(text).of && !tagsOf(text).from;
  if (kind === 'move') {
    const from = tagsOf(text).from;
    return !from || from === 'lockedmove';
  }
  return true;
}

/** Whether a line says what an item or an ability did. */
const announces = text => /^\|-(?:item|enditem|ability)\|/.test(text) || /^(?:item|ability): /.test(tagsOf(text).from);

// A hit can roll both a secondary and a reaction from the other Pokémon.
// Prefer the announcement they hid, even if a later probe rolls the reaction again.
const afterHit = line => /^\|-(?:status|start|unboost|boost)\|/.test(line);
function hidesAnnouncement(line, other) {
  if (!afterHit(line)) return false;
  const { from, of } = tagsOf(line);
  return !from || (of && from.startsWith('ability: ') && !afterHit(other));
}

/** Keep a clue to order or equipment from another play of the same turn. */
function nameBehind(common, t, probe) {
  const [d] = probe.badTurn === t ? probe.diffs : [];
  const expected = d?.expected || '', actual = d?.actual || '', { behind } = common;
  if (d && !(behind?.turn === t && behind.index > d.index) && (announces(actual) ? !announces(expected) :
    opensMoveAct(expected) && opensMoveAct(actual) && expected.split('|')[2] !== actual.split('|')[2])) {
    if (behind?.turn === t && behind.index === d.index && announces(behind.actual) && hidesAnnouncement(actual, behind.actual)) return;
    common.behind = { turn: t, index: d.index, actual };
  }
}

/**
 * How well a run agreed with turn `t`, as `[lines, fields, shared]`.
 *
 * `lines` is how far the turn got before disagreeing - `Infinity` for a turn
 * that matched outright. `fields` counts how much of the disagreeing line is
 * nevertheless right (`-1` for a choice the simulator refused after `lines`
 * agreed, which no die can repair), and it is what keeps the search off a
 * local minimum: one line can need two draws to change together, and a move
 * line that has found its target but not yet its damage is genuinely closer
 * than one that has neither. `shared` counts the fields right in place anywhere
 * in the line, which ranks lines whose kind is still wrong: a Pokemon the
 * replay shows flinching, sorted after a speed tie it lost, needs the tie and
 * the flinch together, and the run that has it moving where the replay has it
 * flinch has its name right.
 */
function scoreOf(run, t) {
  if (run.badTurn === null || run.badTurn > t) return [Infinity, 0, 0];
  if (run.badTurn < t) return [-Infinity, 0, 0];
  const diff = run.diffs[0];
  if (!diff) return [-1, 0, 0];
  if (diff.index < 0) return [diff.prefix ?? 0, -1, 0];
  const wantText = String(diff.expected ?? '');
  const gotText = String(diff.actual ?? '');
  const want = wantText.split('|');
  const got = gotText.split('|');
  if (opensMoveAct(wantText) && opensMoveAct(gotText) && want[2] !== got[2]) {
    return [diff.index, 1, 1];
  }
  // A critical hit nobody was told of is the wrong die, however strong the hit had to be.
  if (got[1] === '-crit' && want[1] !== '-crit') return [diff.index, 0, 0];
  let fields = 0;
  while (fields < want.length && fields < got.length && want[fields] === got[fields]) fields++;
  // Two effects can tie on the same holder. Keep the draw that
  // restored the right effect even if its HP figure needs a new spread.
  if (fields >= 3 && HP_FIELD[want[1]] === 3) {
    const from = tagsOf(wantText).from, actual = tagsOf(gotText).from;
    if (from && actual && from !== actual) fields = 2.5;
  }
  const crossActorMove = want[1] === 'move' && got[1] === 'move' && want[2] !== got[2];
  let shared = 0;
  for (let i = 0; i < want.length && i < got.length; i++) {
    if (crossActorMove && i === 4) continue;
    if (want[i] === got[i]) shared++;
  }
  // Two misses of one spread move are two draws: each target right is closer.
  const [here, there] = [want, got].map(line => /^\[spread\] (.*)$/.exec(line[fields] ?? '')?.[1].split(',').filter(Boolean));
  if (here && there) {
    const wrong = new Set([...here.filter(x => !there.includes(x)), ...there.filter(x => !here.includes(x))]).size;
    fields += 1 / (1 + wrong);
  }
  return [diff.index, fields, shared];
}

const sameMoveHead = (a, b) => {
  const pa = String(a || '').split('|');
  const pb = String(b || '').split('|');
  return pa[1] === 'move' && pb[1] === 'move' && pa[2] === pb[2] && pa[3] === pb[3];
};

// A delayed attack can append [miss] to the last move even after
// another request. A switch does not give Showdown a new move line.
function lastEdit(got, want, at) {
  const miss = got[at] + '|[miss]' === want[at] || want[at] + '|[miss]' === got[at];
  for (let j = at + 1; j < got.length; j++) {
    const kind = got[j].split('|')[1];
    if (miss ? kind === 'move' || kind === '-anim' : ACTION_START.has(kind)) return j;
  }
  return Infinity;
}

/**
 * Which of turn `t`'s draws could change the line the turn disagrees on. A die
 * thrown after that line was written cannot - with one exception: a move line
 * is amended after the fact (`[miss]`, `[still]`, a retarget - `attrLastMove`,
 * `retargetLastMove`), so a move line can stay open across later actions.
 */
function canReach(common, run, t, { strictMove = false } = {}) {
  const diff = run.diffs[0];
  if (!diff || diff.turn !== t || diff.index < 0 || run.starts?.[t] === undefined) return () => true;
  const { wantHard, gotHard } = compareTurn(common, t, run.rawLog.slice(run.starts[t]));
  let limit = diff.index;
  const line = gotHard[limit] || '';
  if (line.startsWith('|-anim|') || (line.startsWith('|move|') && (!strictMove || sameMoveHead(line, wantHard[limit])))) {
    limit = lastEdit(gotHard, wantHard, diff.index);
  }
  if (limit === Infinity) return () => true;
  const reachOf = new Map();
  return (draw) => {
    if (draw.at === undefined) return true;
    let reach = reachOf.get(draw.at);
    if (reach === undefined) {
      reach = compareTurn(common, t, run.rawLog.slice(run.starts[t], draw.at)).gotHard.length;
      reachOf.set(draw.at, reach);
    }
    return reach <= limit;
  };
}

/**
 * Where a run fails inside a turn the evidence proved, under the dice and the
 * choices the proof was read under, as `{ turn, index, expected, actual }`;
 * otherwise null.
 *
 * Stat Point inference reads its proof off a rebuild and hands the next one
 * the turns it proved (`exact`) and the dice that rebuild them, and with them
 * every die that rebuild threw up to the turn it failed on, with the face the
 * proof read it under, and every choice it wrote (`pins.proof`). A run that
 * fails inside the proved part of a proved turn - on a refused choice too,
 * when nothing printed before it disagrees - while every die that could reach
 * the failing line (`canReach`) was thrown on the same turn, from the same
 * range and with the same face as in the proof, and every choice that could
 * reach it is the proof's, played the battle the proof was read off with
 * nothing changed but the Stat Points, to the ones the proof chose: the proof
 * does not fit its own guess. A run that threw a die another way, or wrote
 * another choice, played another battle - a spread that moves the dice, a
 * hidden choice the search had not settled - and is not one.
 */
function brokenProof(common, run, proof) {
  const t = run.badTurn;
  const diff = run.diffs[0];
  if (t === null || !diff || !proof || !common.exact?.has(t)) return null;
  // A rejected choice has index -1, not a position in the log. Its preceding
  // lines can already cover a partial proof, leaving the refusal outside it.
  if (diff.index < 0 && run.starts?.[t] === undefined) return null;
  const compared = compareTurn(common, t, diff.index < 0 ? run.rawLog.slice(run.starts[t]) : []);
  const index = diff.index < 0 ? compared.gotHard.length : diff.index;
  if (!(index < compared.exactUpTo) || !(index < compared.provedUpTo)) return null;
  if (proof.starts?.[t] === undefined || !proof.rawLog) return null;
  const diffs = [{ ...diff, index }];
  const reach = canReach(common, { ...run, diffs }, t);
  const proofReach = canReach(common, { ...proof, diffs }, t);
  // Compare both prefixes at their own log positions. A spread can remove a
  // speed-tie draw: checking only the new run would overlook the proof's extra
  // die, especially when it was the last draw before the disagreeing line.
  const draws = run.trace.filter(d => d.mark < t || (d.mark === t && reach(d)));
  const provedDraws = Object.values(proof.dice).filter(d => d.mark < t || (d.mark === t && proofReach(d)));
  if (draws.length !== provedDraws.length) return null;
  for (const [n, d] of draws.entries()) {
    const p = provedDraws[n];
    if (p.i !== d.i || p.mark !== d.mark || p.from !== d.from || p.to !== d.to || p.chance !== d.chance || p.value !== d.value) return null;
  }
  const choices = run.choices.filter(c => c.turn < t || (c.turn === t && reach(c)));
  const provedChoices = proof.choices.filter(c => c.turn < t || (c.turn === t && proofReach(c)));
  if (choices.length !== provedChoices.length) return null;
  for (const [n, c] of choices.entries()) {
    const p = provedChoices[n];
    if (p.turn !== c.turn || p.side !== c.side || p.choice !== c.choice) return null;
  }
  return { turn: t, index: diff.index, expected: diff.expected ?? null, actual: diff.actual ?? null };
}

const outranks = (a, b) => (a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2]);
const ties = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** Raw log index on turn `t` at which hard line `idx` ends (extended across `|move|`/`|-anim|` when `extendMove` is set). */
function turnFailLogAt(common, t, start, lines, idx, extendMove = true, refused = false) {
  const end = start + lines.length;
  if (!Number.isFinite(idx) || idx < 0 || refused) return end;
  const count = p => compareTurn(common, t, lines.slice(0, p - start)).gotHard.length;
  const { wantHard, gotHard } = compareTurn(common, t, lines);
  const line = gotHard[idx] || '';
  if (extendMove && (line.startsWith('|-anim|') || (line.startsWith('|move|') && sameMoveHead(line, wantHard[idx])))) {
    idx = lastEdit(gotHard, wantHard, idx);
  }
  if (idx >= gotHard.length) return end;
  let lo = start;
  let hi = end;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (count(mid) > idx) hi = mid; else lo = mid + 1; }
  return lo;
}

/**
 * Settle one turn's random draws against the observed lines.
 *
 * Draws are taken in the order the simulator consumed them, because a die
 * cannot change a line that was written before it was thrown - so the earliest
 * disagreeing draw is always the one to fix, and fixing it can never undo
 * anything already agreed. The exception goes first: a draw `steerDice` read
 * off the observed turn and found printing the wrong line. Dice thrown after
 * the line the turn disagrees on are skipped (`canReach`). Each commit moves the
 * draws after it, so the trace is re-read from a fresh run rather than reused.
 *
 * A probe is not repeated when nothing it depended on moved. What changed since
 * it ran is the dice committed since, and a die thrown after the line the probe
 * failed on cannot reach that line: the run up to it is the same run, so it
 * fails there again.
 *
 * `subs` is mutated: it is the accumulated answer, keyed by the draw's position
 * in the battle, and it is what the emitted `>rng at` line carries.
 */
async function resolveTurn(...args) {
  const why = args[6]?.why || 'other';
  const from = eventsNow();
  try {
    return await resolveTurnOnce(...args);
  } finally {
    count('turn searches events', eventsNow() - from);
    count(`turn searches, ${why}`);
    count(`turn searches, ${why} events`, eventsNow() - from);
  }
}

async function resolveTurnOnce(t, common, subs, subTurn, sample, budget, { deferProbeLimit = false, slotDigits = null } = {}) {
  const prevOnRun = common.onRun;
  let unionReadMask = slotDigits && slotDigits.length ? 0 : -1;
  let sampled = false;
  common.onRun = (r) => {
    if (unionReadMask >= 0) {
      const m = computeReadMask(common, r, t, slotDigits);
      if (m < 0) unionReadMask = -1;
      else unionReadMask |= m;
    }
  };
  const origSample = sample;
  sample = {
    ...origSample,
    pick(n) {
      if (n > 1) sampled = true;
      return origSample.pick(n);
    },
  };
  try {
  let run = await runTo(common, subs, t, t);
  let score = scoreOf(run, t);
  let forced = 0;
  let probes = 0;

  const found = new Map();
  const commits = [];
  const moved = [];
  const ownShape = new Map();
  let minCommitted = null;
  const shapeOf = d => (d ? `${d.lo}|${d.hi}|${d.chance}` : null);
  const ask = prober(common, t);
  const remember = (probe) => {
    const start = probe.starts?.[t] ?? 0;
    // With an unwanted secondary rolled away, an action by another Pokemon can
    // still be there, or what an item or ability of the trial's does.
    nameBehind(common, t, probe);
    return {
      score: scoreOf(probe, t),
      diffs: probe.diffs,
      starts: probe.starts,
      rawLog: probe.rawLog,
      since: moved.length,
      start,
      lines: probe.rawLog.slice(start),
      trace: probe.trace.filter(row => row.mark === t),
    };
  };
  const failAt = (rec) => {
    if (rec.fail !== undefined) return rec.fail;
    return (rec.fail = turnFailLogAt(common, t, rec.start, rec.lines, rec.score[0], true, rec.score[1] === -1));
  };
  // Only the prefix of commits that strictly advanced `score[0]` before the
  // turn's stall line is carried into `rewalk`; speculative `fallback` commits
  // at a stall never mask another choice variant.
  let clean = { score, subs: { ...subs }, subTurn: { ...subTurn }, trace: drawsOf(run.trace, t) };
  let choiceHint;
  const noteClean = () => {
    if (score[0] > clean.score[0]) {
      const stopLog = failAt(remember(run));
      const atMap = new Map(drawsOf(run.trace, t).map(d => [d.i, d.at]));
      const cSubs = {};
      const cSubTurn = {};
      for (const [k, v] of Object.entries(subs)) {
        if (subTurn[k] === t && (atMap.get(Number(k)) ?? 0) >= stopLog) continue;
        cSubs[k] = v;
        cSubTurn[k] = subTurn[k];
      }
      clean = { score, subs: cSubs, subTurn: cSubTurn, trace: drawsOf(run.trace, t) };
    }
  };
  const holds = (rec) => {
    if (rec.since === moved.length) return true;
    if (!rec.at) rec.at = new Map(rec.trace.map(row => [row.i, row.at]));
    for (const c of moved.slice(rec.since)) {
      const thrown = rec.at.get(Number(c));
      if (thrown !== undefined && thrown < failAt(rec)) return false;
    }
    return true;
  };
  // A later edit can make the rest of a failed probe matter. Recover
  // its own trace before checking the edit, charging the play only once.
  const materialize = async (key, rec) => {
    const probe = await ask.get(rec.deferred);
    common.tally.plays--;
    const saved = { ...remember(probe), since: rec.since };
    found.set(key, saved);
    return saved;
  };
  const commit = (i, value, shape = null) => {
    const prev = subs[i];
    const prevShape = ownShape.get(i);
    if (prev === undefined) forced++;
    subs[i] = value;
    subTurn[i] = t;
    commits.push({ i, prev, prevShape });
    moved.push(i);
    if (shape) ownShape.set(i, shape);
    minCommitted = minCommitted === null ? i : Math.min(minCommitted, i);
  };
  const dropShifted = async (prevLines) => {
    if (minCommitted === null || !(score[0] > prevLines)) { minCommitted = null; return; }
    const from = minCommitted;
    minCommitted = null;
    const now = new Map(drawsOf(run.trace, t).map(d => [d.i, shapeOf(d)]));
    const stale = [...ownShape].filter(([k, sh]) => k > from && now.get(k) !== sh).map(([k]) => k);
    if (!stale.length) return;
    const cleaned = { ...subs };
    for (const k of stale) delete cleaned[k];
    const check = await runTo(common, cleaned, t, t);
    if (scoreOf(check, t)[0] > prevLines) {
      for (const k of stale) {
        delete subs[k];
        delete subTurn[k];
        ownShape.delete(k);
        moved.push(k);
        forced--;
      }
      run = check;
      score = scoreOf(check, t);
    }
  };
  // A draw that only gets more of the line's fields or shared tokens right
  // without advancing past it is held on trial: it stays when a later draw
  // carries the turn further, and is taken back before two-die search when
  // none does. Field-improving trials are restored if nothing else advances;
  // in-place shared-only trials stay rolled back into `tried` for backtracking.
  let onTrial = null;
  let fieldTrial = null;
  let bestFieldStash = null;
  let tried = null;
  const deadTrials = new Set();
  const deadComboAt = new Set();
  const takeBack = () => {
    tried = { ...tried };
    for (const { i, prev, prevShape } of commits.splice(onTrial.at).reverse()) {
      if (subs[i] === undefined) continue;
      if (prev === undefined) {
        tried[i] = subs[i];
        delete subs[i];
        delete subTurn[i];
        ownShape.delete(i);
        moved.push(i);
        forced--;
      } else {
        subs[i] = prev;
        if (prevShape !== undefined) ownShape.set(i, prevShape);
        else ownShape.delete(i);
        moved.push(i);
      }
    }
    onTrial = null;
  };

  // Wide dice are tried between their ends only when nothing else moves the
  // turn, so a search that never needs it takes the path it always took.
  let wide = false;
  // Whether no die of this turn is why the HP on that line is another. The roll of a hit is
  // asked first. Another one before it on that Pokemon can have left it a point more or less
  // under the same percentage, which is also all that can change what goes by a maximum.
  const beyondDice = (diff, blamed) => {
    const { expected, actual } = { ...diff, ...diff.hit }, apart = hpApart(expected, actual);
    // The log can also end before what came next.
    if (!apart || goesByHp(common, t, diff.index)) return false;
    const who = expected.split('|')[2];
    if (apart > common.directed) return blamed || Boolean(tagsOf(expected).from);
    return blamed && !tagsOf(expected).from && !(observedTurns.get(common.segments[t]) || []).slice(0, diff.index).some(line => HP_FIELD[line.split('|')[1]] && line.split('|')[2] === who);
  };
  // The limit that left a candidate untried, if one did.
  let cut = null;
  while (score[0] !== Infinity && score[0] !== -1 && score[1] !== -1) {
    if (probes >= budget) { cut = 'probes'; break; }
    if (Date.now() >= common.deadline) { cut = 'deadline'; break; }
    let committed = false;
    // A draw that only improves the *fields* tie-break is a guess: it is the way
    // out of a line that needs two draws changed together, but it is never
    // preferred over a draw that carries the turn further outright. So it is
    // held back until the whole scan has failed to find a real advance.
    let fallback = null;

    // Every unsettled draw in the turn is in scope, not just those after the
    // last commit. A move with no named target picks one when the action is
    // queued, at the top of the turn, so the draw that decides it sits below
    // draws that were settled long before the line it spoils shows up.
    // A draw the steer has shown prints the wrong line is the likeliest fix,
    // so those go first; the rest keep the order they were thrown in.
    let reach = canReach(common, run, t, { strictMove: true });
    let all = drawsOf(run.trace, t);
    const wrong = d => !!run.steer?.get(d.i)?.wrong;

    // Every such draw set right at once, first. A spread move that missed one
    // target and hit the other needs both accuracy dice moved, and neither
    // alone brings the line any closer. Flipping an accuracy or hit-count die
    // adds or drops the damage rolls after it, so those wait for the next pass.
    const rawFixes = all.filter(d => subs[d.i] === undefined && reach(d) && wrong(d) && run.steer.get(d.i).reps.length);
    // At the smallest budget, hand an HP mismatch back to the spread
    // picker if the simulator found no matching roll. A different earlier
    // die or choice can still fix this, so signal the cut and let a later
    // search ask that question.
    const diff = run.diffs[0], blamed = all.find(d => reach(d) && wrong(d) && !run.steer.get(d.i).reps.length);
    // What a die after that one mends is a line further down (the next target of a spread move).
    if (diff && (common.directed === true ? !rawFixes.length && blamed && sameButHp(diff.expected, diff.actual) :
      common.directed && !rawFixes.some(d => !blamed || d.i < blamed.i) && beyondDice(diff, Boolean(blamed)) &&
      // The damage roll can be right for a different power selected
      // while preparing the move. Try that draw before changing stats.
      !(blamed && all.some(d => d.preparing && d.i < blamed.i && subs[d.i] === undefined && reach(d))))) {
      count('HP stops handed back after checking the roll');
      cut = 'probes';
      break;
    }
    const shiftFix = rawFixes.find(d => run.steer.get(d.i).shifts);
    const fixes = shiftFix
      ? rawFixes.filter(d => d.i <= shiftFix.i || (run.steer.get(shiftFix.i).accuracy && run.steer.get(d.i).accuracy))
      : rawFixes;
    let trial = null;
    // One alone with a single face to mend its line needs no other to be tried first.
    const sure = common.directed && common.directed !== true && fixes.length === 1 && run.steer.get(fixes[0].i).reps.length === 1;
    if ((fixes.length > 1 || sure) && probes < budget) {
      trial = { ...subs };
      for (const d of fixes) {
        const { reps, groups } = run.steer.get(d.i);
        const faces = reps.flatMap(v => groups.get(v) || [v]);
        trial[d.i] = faces[sample.pick(faces.length)];
      }
    }

    // The probes this scan will ask for, in order, are known before it asks:
    // the workers start on them now.
    let order = [...all.filter(wrong), ...all.filter(d => !wrong(d))];
    // One that no face mends waits for those that one does.
    if (common.directed && common.directed !== true) order = [...order.filter(d => rawFixes.includes(d)), ...order.filter(d => !rawFixes.includes(d))];
    if (common.pool) ask.ahead(budget - probes, function* () {
      if (trial) yield trial;
      for (const draw of order) {
        if (subs[draw.i] !== undefined || !reach(draw)) continue;
        for (const v of candidates(draw, run.steer, wide)) {
          const rec = found.get(`${draw.i}|${v}`);
          if (!rec || !holds(rec)) yield { ...subs, [draw.i]: v };
        }
      }
    });

    if (trial) {
      const probe = await ask.get(trial);
      probes++;
      const after = drawsOf(probe.trace, t);
      let shiftAt = Infinity;
      for (let k = 0; k < Math.min(all.length, after.length); k++) {
        const x = all[k];
        const y = after[k];
        if (x.i !== y.i || x.lo !== y.lo || x.hi !== y.hi || x.chance !== y.chance || x.at !== y.at) {
          shiftAt = Math.min(x.i, y.i);
          break;
        }
      }
      if (shiftAt === Infinity && after.length < all.length) shiftAt = all[after.length].i;
      // Changing an earlier target's outcome can add a line before the
      // next target's check. If Showdown threw the same dice at those
      // ordinals and used every pin, keep the whole advancing trial.
      // Neither half alone need change the amended move line.
      const applied = common.state0.openSheet && shiftAt < Infinity && scoreOf(probe, t)[0] > score[0]
        && fixes.every(d => after.some(q => q.i === d.i && q.value === trial[d.i] &&
          q.lo === d.lo && q.hi === d.hi && q.chance === d.chance && q.chanceNum === d.chanceNum));
      const kept = applied ? fixes : fixes.filter(d => d.i < shiftAt);
      if (applied && fixes.some(d => d.i >= shiftAt)) count('steered pins kept after a log offset changed');
      if (kept.length === fixes.length && outranks(scoreOf(probe, t), score)) {
        ask.cancel();
        const prevLines = score[0];
        for (const d of fixes) commit(d.i, trial[d.i], shapeOf(d));
        run = await runTo(common, subs, t, t);
        score = scoreOf(run, t);
        await dropShifted(prevLines);
        noteClean();
        if (score[0] > prevLines) tried = null;
        if (onTrial && score[0] > onTrial.lines) onTrial = null;
        if (fieldTrial && score[0] > fieldTrial.lines) fieldTrial = null;
        if (bestFieldStash && score[0] > bestFieldStash.lines) bestFieldStash = null;
        continue;
      }
      if (kept.length > 0 && kept.length < fixes.length && probes < budget) {
        const subTrial = { ...subs };
        for (const d of kept) subTrial[d.i] = trial[d.i];
        const subProbe = await ask.get(subTrial);
        probes++;
        if (outranks(scoreOf(subProbe, t), score)) {
          ask.cancel();
          const prevLines = score[0];
          for (const d of kept) commit(d.i, subTrial[d.i], shapeOf(d));
          run = await runTo(common, subs, t, t);
          score = scoreOf(run, t);
          await dropShifted(prevLines);
          noteClean();
          if (score[0] > prevLines) tried = null;
          if (onTrial && score[0] > onTrial.lines) onTrial = null;
          if (fieldTrial && score[0] > fieldTrial.lines) fieldTrial = null;
          if (bestFieldStash && score[0] > bestFieldStash.lines) bestFieldStash = null;
          continue;
        }
      }
    }

    const previous = blamed && run.steer.get(blamed.i).previous;
    if (previous !== undefined) order = [...order.filter(d => d.i === previous), ...order.filter(d => d.i !== previous)];
    single: for (const draw of order) {
      // A pair can suppress one effect and expose another. If the
      // endpoint tried for the last die only matched more fields,
      // try its interior faces before giving up on the pair.
      const endpoint = fieldTrial && commits.length > fieldTrial.at + 1 && commits.at(-1).i === draw.i &&
        !draw.chance && draw.hi - draw.lo + 1 > ROLLS;
      if ((subs[draw.i] !== undefined && draw.i !== previous && !endpoint) || !reach(draw)) continue;
      const same = v => run.steer?.get(draw.i)?.groups.get(v) || [v];

      let best = score;
      const winners = [];
      for (const v of candidates(draw, run.steer, wide)) {
        const key = `${draw.i}|${v}`;
        let rec = found.get(key);
        if (rec?.deferred && rec.since !== moved.length) rec = await materialize(key, rec);
        if (!rec || !holds(rec)) {
          if (probes >= budget) { cut = 'probes'; break; }
          // Once Showdown is calculating a hit on the wrong recipient,
          // another damage roll cannot improve the bare move line. Only
          // reuse this failing score if no unread choice of target needs
          // the probe's subsequent reads. Earlier dice stay in play.
          const line = !common.pool && common.tally.limit == null && run.announced?.get(draw.i);
          const diff = line && run.diffs?.[0];
          const late = line && !draw.chance && draw.hi - draw.lo + 1 === ROLLS && diff?.actual === line &&
            sameMoveHead(line, diff.expected) && /^\|move\|[^|]+\|[^|]+\|p[12][ab]: [^|]+$/.test(diff.expected) &&
            (unionReadMask < 0 || slotDigits.every((digit, i) =>
              (unionReadMask & (1 << i)) || digit.options.every(o => o.target === null)));
          const pins = { ...subs, [draw.i]: v };
          if (late && !globalThis.process?.env?.ENCOREABLE_VERIFY_TARGETS) {
            common.tally.plays++;
            count('damage roll probes reused after a different target');
            rec = { score, since: moved.length, deferred: pins };
          } else {
            const probe = await ask.get(pins);
            if (late) {
              if (!ties(score, scoreOf(probe, t)) || diff.actual !== probe.diffs[0]?.actual) {
                throw new Error(`VERIFY_TARGETS changed roll ${draw.i} on turn ${t}: ${line}`);
              }
              count('damage roll probes verified after a different target');
            }
            rec = remember(probe);
          }
          probes++;
          found.set(key, rec);
          // A secondary may be gone, yet the very next line is still
          // wrong because the simulator ran a different hidden move.
          // Keep the steered die for a separate walk of those choices.
          // Do not mix it into the pins proved by a longer prefix.
          if (common.state0.openSheet && wrong(draw) && slotDigits?.some(d => d.hidden) &&
              rec.score[0] === score[0] && diff?.expected?.startsWith('|cant|') &&
              rec.diffs[0]?.actual !== diff.actual &&
              rec.diffs[0]?.actual?.split('|')[2] === diff.expected.split('|')[2]) {
            choiceHint = { score: rec.score, actual: rec.diffs[0].actual, subs: { ...subs, [draw.i]: v },
              subTurn: { ...subTurn, [draw.i]: t }, trace: drawsOf(rec.trace, t) };
          }
          // A message names no Pokemon or effect, so no line shows a die that came
          // closer to one. The die thrown after it can decide that: which status a
          // contact ability gives, and with it whether Sleep Clause stops it.
          // A silent critical hit can change an HP figure and still need a
          // different roll. In either case try that chance with the next die.
          const first = run.diffs[0], changed = draw.chance && rec.diffs?.[0]?.actual;
          const hp = changed && first?.expected?.startsWith('|-damage|') && changed !== first.actual &&
            sameButHp(first.expected, first.actual) && sameButHp(first.actual, changed);
          if (draw.chance && probes + 2 <= budget && rec.score[0] === score[0] &&
            (hp || first?.expected?.startsWith('|-message|') && changed !== first.actual)) {
            const next = { ...subs, [draw.i]: v };
            const flipped = await runTo(common, next, t, t);
            probes++;
            const later = drawsOf(flipped.trace, t).find(d => d.i > draw.i);
            for (const face of later && !later.chance && later.hi - later.lo < (hp ? ROLLS : 8) ? candidates(later, flipped.steer, false) : []) {
              if (probes >= budget) break;
              const paired = await ask.get({ ...next, [later.i]: face });
              probes++;
              if (scoreOf(paired, t)[0] <= score[0]) continue;
              commit(draw.i, v, shapeOf(draw));
              commit(later.i, face, shapeOf(later));
              count(hp ? 'damage reached by two dice' : 'messages reached by two dice');
              committed = true;
              break single;
            }
          }
          // A spread hit can write two unwanted lines before either
          // target's HP. Removing just the first leaves the second at the
          // same offset. Its die was beyond the original divergence, so
          // steer again from this probe and try the two pins together.
          // Two strikes can also need both pins changed: the first
          // has to leave a different exact HP for the next roll.
          // A new power can need a new damage roll in the same trial.
          const prepared = draw.preparing && first?.expected?.startsWith('|-damage|') && sameButHp(first.expected, rec.diffs[0]?.actual);
          if ((prepared || draw.i === previous || common.state0.openSheet && wrong(draw) && draw.chance) && probes + 2 <= budget
            && rec.score[0] === score[0] && rec.diffs[0]?.actual !== diff?.actual) {
            const next = { ...subs, [draw.i]: v };
            const flipped = await runTo(common, next, t, t);
            probes++;
            const reaches = canReach(common, flipped, t, { strictMove: true });
            for (const later of drawsOf(flipped.trace, t)) {
              if (later.i <= draw.i || next[later.i] !== undefined || !reaches(later)) continue;
              const fix = flipped.steer?.get(later.i);
              if (!fix?.wrong || !fix.reps.length) continue;
              const face = fix.reps[0];
              const paired = await ask.get({ ...next, [later.i]: face });
              probes++;
              if (scoreOf(paired, t)[0] > score[0]) {
                const faces = fix.groups.get(face) || [face];
                commit(draw.i, v, shapeOf(draw));
                commit(later.i, faces[sample.pick(faces.length)], shapeOf(later));
                count('turns advanced by a newly reachable draw');
                committed = true;
                break single;
              }
              break;
            }
          }
        }
        const reach = rec.score;
        if (outranks(reach, best)) { best = reach; winners.length = 0; winners.push(...same(v)); }
        else if (ties(reach, best) && outranks(reach, score)) winners.push(...same(v));
      }
      if (!winners.length) continue;

      // Several rolls can leave a Pokemon on the same displayed percentage. They
      // are equally consistent with what was observed, so the one kept is drawn
      // uniformly among them - this is where the opponent's exact HP is sampled.
      // A draw that matched on its own needs no such treatment: the generator
      // had already picked it uniformly, and it survived the comparison.
      const pick = { i: draw.i, value: winners[sample.pick(winners.length)], best, shape: shapeOf(draw) };
      if (best[0] === score[0]) {
        if (!fallback || outranks(best, fallback.best)) fallback = pick;
        continue;
      }
      commit(pick.i, pick.value, pick.shape);
      committed = true;
      break;
    }

    // Before settling for a draw that only gets more of the line right, the
    // wide dice are tried between their ends.
    ask.cancel();
    if (!committed && !wide) {
      wide = true;
      continue;
    }
    const inPlace = fallback && fallback.best[1] === score[1];
    const fbKey = fallback && `${commits.length}|${score[0]}|${fallback.i}=${fallback.value}`;
    if (!committed && fallback && !deadTrials.has(fbKey) && !(inPlace && onTrial)) {
      if (inPlace) onTrial = { at: commits.length, lines: score[0], key: fbKey };
      else if (!fieldTrial) fieldTrial = { at: commits.length, lines: score[0], key: fbKey };
      commit(fallback.i, fallback.value, fallback.shape);
      committed = true;
    }
    if (!committed && (onTrial || fieldTrial)) {
      if (onTrial) {
        if (onTrial.key) deadTrials.add(onTrial.key);
        takeBack();
      }
      if (fieldTrial) {
        const stashed = [];
        for (const { i, prev, prevShape } of commits.splice(fieldTrial.at).reverse()) {
          if (subs[i] === undefined) continue;
          stashed.unshift({ i, value: subs[i], shape: ownShape.get(i) });
          if (prev === undefined) {
            delete subs[i];
            delete subTurn[i];
            ownShape.delete(i);
            moved.push(i);
            forced--;
          } else {
            subs[i] = prev;
            if (prevShape !== undefined) ownShape.set(i, prevShape);
            else ownShape.delete(i);
            moved.push(i);
          }
        }
        if (stashed.length && fieldTrial.key) deadTrials.add(fieldTrial.key);
        if (stashed.length && (!bestFieldStash || outranks(score, bestFieldStash.score))) {
          bestFieldStash = { lines: fieldTrial.lines, score, entries: stashed };
        }
        fieldTrial = null;
      }
      run = await runTo(common, subs, t, t);
      score = scoreOf(run, t);
      reach = canReach(common, run, t, { strictMove: true });
      all = drawsOf(run.trace, t);
      order = [...all.filter(wrong), ...all.filter(d => !wrong(d))];
    }

    // Two decision dice flipped together: a spread move's secondary that came
    // up on one target and not the other, a speed tie or random target paired
    // with a flinch, or a chance together with a die flipping it exposes or
    // shifts into place (Dire Claw's status pick, Poison Touch or Flame Body
    // behind it, Quick Claw behind Quick Draw, full paralysis behind a flinch).
    // Any non-damage-roll die is in scope: binary/small choices in full, wide
    // and chance dice at their ends.
    let comboFallback = null;
    if (!committed) {
      const isDecision = d => d.chance || d.hi - d.lo + 1 !== ROLLS;
      const endsOf = (d, steer = null) => {
        if (d.noop) return [];
        const fits = steer?.get(d.i);
        if (fits?.suggestion) return candidates(d, steer);
        if (fits) return fits.reps;
        const flip = chanceFlip(d);
        if (flip !== null) return flip;
        return d.chance || d.hi - d.lo + 1 > ROLLS
          ? [d.lo, d.hi].filter(v => v !== d.value)
          : candidates(d);
      };
      const sigOf = d => `${d.lo}-${d.hi}-${d.chance ? 1 : 0}`;
      const before = new Map(all.map(d => [d.i, sigOf(d)]));
      const beforeAt = new Map(all.map(d => [d.i, d.at]));
      const chances = all.filter(d => isDecision(d) && subs[d.i] === undefined);
      const comboSlot = `${commits.length}|${score[0]}`;
      const considerCombo = (entries, probe) => {
        const probeScore = scoreOf(probe, t);
        if (probeScore[0] === score[0] && afterHit(run.diffs[0]?.actual)) nameBehind(common, t, probe);
        if (probeScore[0] > score[0]) {
          for (const [i, v, sh] of entries) commit(i, v, sh);
          committed = true;
          return true;
        }
        if (outranks(probeScore, score) && !deadComboAt.has(comboSlot)) {
          const comboInPlace = probeScore[1] === score[1];
          const comboKey = `${comboSlot}|${entries.map(([i, v]) => `${i}=${v}`).join(',')}`;
          if (!deadTrials.has(comboKey) && !(comboInPlace && onTrial)
            && (!comboFallback || outranks(probeScore, comboFallback.best))) {
            comboFallback = { entries, best: probeScore, key: comboKey, slot: comboSlot };
          }
        }
        return false;
      };
      const splitAfter = (a, rec) => {
        const reachFlip = canReach(common, rec, t, { strictMove: true });
        const same = [];
        const brought = [];
        let shifted = false;
        let movedAt = false;
        for (const b of drawsOf(rec.trace, t)) {
          if (b.i <= a.i) continue;
          if (before.get(b.i) !== sigOf(b)) shifted = true;
          if (beforeAt.get(b.i) !== b.at) movedAt = true;
          if (subs[b.i] !== undefined || !isDecision(b) || !reachFlip(b)) continue;
          const vs = endsOf(b, shifted || movedAt ? null : run.steer);
          if (!vs.length) continue;
          (shifted ? brought : same).push({ b, vs });
        }
        return { reachFlip, same, brought };
      };

      const flips = [];
      for (const a of chances) {
        if (!reach(a)) continue;
        for (const va of endsOf(a, run.steer)) {
          const key = `${a.i}|${va}`;
          let rec = found.get(key);
          if (rec?.deferred) rec = await materialize(key, rec);
          if (!rec || !holds(rec)) {
            if (probes >= budget) { cut = 'probes'; break; }
            const flipped = await ask.get({ ...subs, [a.i]: va });
            probes++;
            rec = remember(flipped);
            found.set(key, rec);
          }
          flips.push({ a, va, rec, ...splitAfter(a, rec) });
        }
        if (cut) break;
      }

      if (!cut) {
        function* pairs() {
          for (const kind of ['same', 'brought']) for (const flip of flips) {
            for (const { b, vs } of flip[kind]) for (const vb of vs) yield { flip, b, vb };
          }
        }
        ask.ahead(budget - probes, function* () {
          for (const { flip: { a, va }, b, vb } of pairs()) yield { ...subs, [a.i]: va, [b.i]: vb };
        });

        const uncovered = [];
        const collectUncovered = (a, va, rec, reachFlip, b, vb, probe) => {
          const recReachSigs = new Map(drawsOf(rec.trace, t).filter(d => d.i > b.i && reachFlip(d)).map(d => [d.i, sigOf(d)]));
          const probeReach = canReach(common, probe, t, { strictMove: true });
          for (const c of drawsOf(probe.trace, t)) {
            if (c.i <= b.i || subs[c.i] !== undefined || !isDecision(c) || !probeReach(c)) continue;
            if (recReachSigs.get(c.i) === sigOf(c)) continue;
            const vcs = endsOf(c);
            if (vcs.length) uncovered.push({ a, va, b, vb, c, vcs });
          }
        };

        for (const { flip: { a, va, rec, reachFlip }, b, vb } of pairs()) {
          if (probes >= budget) { cut = 'probes'; break; }
          const probe = await ask.get({ ...subs, [a.i]: va, [b.i]: vb });
          probes++;
          if (considerCombo([[a.i, va, shapeOf(a)], [b.i, vb, shapeOf(b)]], probe)) break;
          collectUncovered(a, va, rec, reachFlip, b, vb, probe);
        }
        ask.cancel();

        // A pair that clears both a masking proc and a second blocker between
        // it and the real line (Dire Claw + Flame Body before Poison Touch, or
        // two flinches before full paralysis) only brings the third die into
        // reach once both earlier dice are flipped.
        if (!committed && !cut && !comboFallback && uncovered.length) {
          ask.ahead(budget - probes, function* () {
            for (const { a, va, b, vb, c, vcs } of uncovered) {
              for (const vc of vcs) yield { ...subs, [a.i]: va, [b.i]: vb, [c.i]: vc };
            }
          });
          triples: for (const { a, va, b, vb, c, vcs } of uncovered) {
            for (const vc of vcs) {
              if (probes >= budget) { cut = 'probes'; break triples; }
              const probe = await ask.get({ ...subs, [a.i]: va, [b.i]: vb, [c.i]: vc });
              probes++;
              if (considerCombo([[a.i, va, shapeOf(a)], [b.i, vb, shapeOf(b)], [c.i, vc, shapeOf(c)]], probe)) break triples;
            }
          }
          ask.cancel();
        }
      }
    }

    // An earlier hit in this turn on a Pokemon shown as a percentage settled
    // one of the rolls that print that percentage before a later line in the
    // same turn read the exact HP or damage it left - Counter, Mirror Coat or
    // Metal Burst, a recoil or drain, or a second hit on it. Try its other
    // rolls that print the same line, uniformly first, then any shifted draw,
    // and last paired with a later draw, settled or one the flip made
    // reachable.
    const settled = !committed && !cut ? new Set(commits.map(c => c.i).filter(i => subs[i] !== undefined)) : null;
    const sameFace = (steer, i, v) => steer?.get(i)?.groups.get(v) || [v];
    const revisable = settled ? all.filter(d => settled.has(d.i) && reach(d) && !wrong(d) && run.steer?.get(d.i)?.reps.length) : [];
    if (!committed && !cut && revisable.length) {
      for (const d of revisable.slice().reverse()) {
        let best = score;
        const winners = [];
        for (const v of run.steer.get(d.i).reps) {
          if (v === subs[d.i]) continue;
          if (probes >= budget) { cut = 'probes'; break; }
          const probe = await ask.get({ ...subs, [d.i]: v });
          probes++;
          const s = scoreOf(probe, t);
          if (s[0] > best[0] || (s[0] > score[0] && outranks(s, best))) {
            best = s;
            winners.length = 0;
            winners.push(...sameFace(run.steer, d.i, v));
          } else if (s[0] > score[0] && ties(s, best)) {
            winners.push(...sameFace(run.steer, d.i, v));
          }
        }
        if (winners.length) {
          commit(d.i, winners[sample.pick(winners.length)], shapeOf(d));
          committed = true;
          break;
        }
        if (cut) break;
      }
    }

    // A draw committed earlier in this turn's scan can shift onto a later roll
    // of the same shape once an earlier draw before it changes, or pick a face
    // within a percentage band that blocks a later line in the same turn.
    if (!committed && !cut && ownShape.size) {
      reprobe: for (const d of order) {
        if (!ownShape.has(d.i) || !reach(d)) continue;
        const next = { ...subs };
        delete next[d.i];
        const faces = [undefined, ...candidates(d, run.steer, true).filter(v => v !== subs[d.i])];
        for (const v of faces) {
          if (probes >= budget) { cut = 'probes'; break reprobe; }
          const probe = await ask.get(v === undefined ? next : { ...next, [d.i]: v });
          probes++;
          if (scoreOf(probe, t)[0] > score[0]) {
            if (v === undefined) {
              delete subs[d.i];
              delete subTurn[d.i];
              ownShape.delete(d.i);
              moved.push(d.i);
              forced--;
            } else {
              commit(d.i, v, shapeOf(d));
            }
            committed = true;
            break reprobe;
          }
        }
      }
      ask.cancel();
    }

    if (!committed && !cut && revisable.length) {
      paired: for (const a of revisable) {
        for (const va of run.steer.get(a.i).reps) {
          if (va === subs[a.i]) continue;
          if (probes >= budget) { cut = 'probes'; break paired; }
          const flipped = await runTo(common, { ...subs, [a.i]: va }, t, t);
          probes++;
          if (scoreOf(flipped, t)[0] > score[0]) {
            const faces = sameFace(run.steer, a.i, va);
            commit(a.i, faces[sample.pick(faces.length)], shapeOf(a));
            committed = true;
            break paired;
          }
          // A later draw nothing settled yet, whose line the flip made
          // reachable, too: the second hit no roll could print from the HP
          // the first left.
          const later = drawsOf(flipped.trace, t).filter(b => b.i > a.i && flipped.steer?.get(b.i)?.reps.length
            && (settled.has(b.i) || (subs[b.i] === undefined && flipped.steer.get(b.i).wrong)));
          for (const b of later) {
            for (const vb of flipped.steer.get(b.i).reps) {
              if (vb === subs[b.i]) continue;
              if (probes >= budget) { cut = 'probes'; break paired; }
              const probe = await ask.get({ ...subs, [a.i]: va, [b.i]: vb });
              probes++;
              if (scoreOf(probe, t)[0] > score[0]) {
                const fa = sameFace(run.steer, a.i, va);
                const fb = sameFace(flipped.steer, b.i, vb);
                commit(a.i, fa[sample.pick(fa.length)], shapeOf(a));
                commit(b.i, fb[sample.pick(fb.length)], shapeOf(b));
                committed = true;
                break paired;
              }
            }
          }
        }
      }
      ask.cancel();
    }

    if (!committed && !cut && comboFallback) {
      deadComboAt.add(comboFallback.slot);
      if (comboFallback.best[1] === score[1]) onTrial = { at: commits.length, lines: score[0], key: comboFallback.key };
      else fieldTrial = { at: commits.length, lines: score[0], key: comboFallback.key };
      for (const [i, v, sh] of comboFallback.entries) commit(i, v, sh);
      committed = true;
    }

    ask.cancel();
    if (!committed) break;
    const prevLines = score[0];
    run = await runTo(common, subs, t, t);
    score = scoreOf(run, t);
    await dropShifted(prevLines);
    noteClean();
    if (score[0] > prevLines) tried = null;
    if (onTrial && score[0] > onTrial.lines) onTrial = null;
    if (fieldTrial && score[0] > fieldTrial.lines) fieldTrial = null;
    if (bestFieldStash && score[0] > bestFieldStash.lines) bestFieldStash = null;
  }
  // Why the search of this turn ended: the turn reproduces, the simulator
  // refused a choice, a limit left a candidate untried, or every candidate was
  // tried and no die and no pair of them carried the turn further. Only the
  // first two are answers; the rest prove nothing about the guess.
  const ended = score[0] === Infinity ? 'solved' : (score[0] === -1 || score[1] === -1) ? 'refused' : cut || 'stuck';
  if (ended === cut && !(deferProbeLimit && cut === 'probes')) common.limits.add(cut);
  if (onTrial) {
    takeBack();
    run = await runTo(common, subs, t, t);
    score = scoreOf(run, t);
  }
  if (!fieldTrial && bestFieldStash && bestFieldStash.lines === score[0]) {
    for (const { i, value, shape } of bestFieldStash.entries) commit(i, value, shape);
    run = await runTo(common, subs, t, t);
    score = scoreOf(run, t);
  }

  if (common.state0.openSheet && run.diffs[0]?.expected?.startsWith('|cant|') && clean.score[0] === score[0]) {
    clean.actual = run.diffs[0].actual;
  }
  count('turns searched');
  count(score[0] === Infinity ? 'probes on turns the search solved' : 'probes on turns it left unsolved', probes);
  if (score[0] !== Infinity) count('turns left unsolved');
  if (score[0] === Infinity && probes) {
    const within = [1, 4, 16, 40, 75, 150, 600].find(n => probes <= n);
    count(`turns solved after probing, within ${within ?? 'more than 600'} probes`);
  }
  return {
    solved: score[0] === Infinity,
    rejected: score[0] === -1 || score[1] === -1,
    ended,
    forced,
    probes,
    score,
    tried,
    clean: choiceHint?.score[0] === score[0] ? { ...clean, choiceHint } : clean,
    diff: run.diffs[0] || null,
    unionReadMask,
    sampled,
  };
  } finally {
    common.onRun = prevOnRun;
  }
}

/**
 * The turns that moved the HP of the Pokemon a failing line names, latest
 * first, or the turn before the failure when none did.
 *
 * A percentage that will not come out right is rarely the fault of the turn it
 * appears in: the HP behind it was decided the last time the Pokemon actually
 * took damage, which can be many turns earlier - a Pokemon can sit at `35/100`
 * through a Protect, a switch and two turns off the field. Redrawing the turn
 * just before the failure would leave that number exactly where it was. And
 * the HP that turn could leave depends on the HP the hit before it left: a
 * Kingambit on 19% can be on 40 or 41, and which of them a Flamethrower
 * reaches depends on which of 176 and 177 the Ice Punch before it left. So a
 * line that stays out of reach blames each of these turns in its turn.
 *
 * `switch` is deliberately not counted. It shows the HP again; it never sets it.
 */
function blameTurns(segments, t, line, none = [t - 1]) {
  const who = identName(String(line || '').split('|')[2]);
  const out = [];
  if (who) {
    for (let k = t - 1; k >= 1; k--) {
      const moved = segments[k].some((observed) => {
        const parts = observed.split('|');
        return ['-damage', '-heal', '-sethp'].includes(parts[1]) && identName(parts[2]) === who;
      });
      if (moved) out.push(k);
    }
  }
  return out.length ? out : none;
}

/**
 * The other Pokemon a failing line depends on, when its HP is hidden behind a
 * percentage - or null. A damage line depends on the attacker too: Water Spout,
 * Eruption and every pinch ability read the attacker's own HP. A recoil or
 * drain line depends on the victim: its amount is the damage dealt, which the
 * victim's HP decided. Either HP was sampled the last time *that* Pokemon was
 * hit, not the last time the line's own Pokemon was.
 */
function hiddenCulprit(segment, line, channel) {
  const text = String(line || '');
  if (channel === -1 || !/^\|-(damage|heal)\|/.test(text)) return null;
  const tags = tagsOf(text);
  const fromHit = /^(recoil|drain)$/i.test(tags.from || '');
  if (tags.from && !fromHit) return null;
  const at = segment.indexOf(line);
  for (let i = (at < 0 ? segment.length : at) - 1; i >= 0; i--) {
    const parts = String(segment[i]).split('|');
    if (parts[1] !== 'move') continue;
    const who = fromHit ? parts[4] : parts[2];
    return who && who.includes(': ') && identSide(who) !== `p${channel}` ? who : null;
  }
  return null;
}

/**
 * A Pokemon's exact HP at the end of a raw log, or null if it never appears.
 * A line split by side prints the exact HP first and the public one after
 * it: only the first is read, or a Pokemon shown as a percentage would read as
 * that percentage, the same whatever its HP.
 */
function exactHp(rawLog, who) {
  let hp = null;
  for (const [i, line] of rawLog.entries()) {
    if (i >= 2 && String(rawLog[i - 2]).startsWith('|split|')) continue;
    const parts = line.split('|');
    const shown = { '-damage': 3, '-heal': 3, '-sethp': 3, switch: 4, drag: 4, replace: 4, detailschange: 4 }[parts[1]];
    if (shown === undefined || identName(parts[2]) !== who) continue;
    const match = /^(\d+)\/(\d+)/.exec(String(parts[shown] || ''));
    if (match) hp = Number(match[1]);
  }
  return hp;
}

/**
 * Draw one of turn `t`'s dice again, without disturbing what it showed.
 *
 * A percentage hides a range of HP, so a turn that already agrees with the
 * observation usually agrees under several different rolls. Clearing that turn
 * and resolving it again finds nothing - the roll it kept was one the generator
 * offered on its own, so there is nothing to re-derive. Moving it deliberately
 * to another equally consistent value is the only thing that changes the HP a
 * later turn inherits, and it is the same uniform draw over the same consistent
 * set that the forward pass makes. A trial of a guessed team wants a witness, not
 * a fair sample: `toward` draws only among the values that leave more HP (1) or
 * less (-1), where there are any.
 */
async function redrawTurn(t, common, subs, subTurn, sample, budget, who, strict = false, failing = null, tried = null, alternatives = [], spend = () => true, toward = 0) {
  if (!spend(1)) return false;
  const run = await runTo(common, subs, t, t);
  if (scoreOf(run, t)[0] !== Infinity) return false;
  const was = who ? exactHp(run.rawLog, who) : null;

  const options = [];
  const moving = [], aimed = [];
  let probes = 0;
  const draws = drawsOf(run.trace, t);
  const ask = prober(common, t);
  ask.ahead(budget, function* () {
    for (const draw of draws) for (const v of candidates(draw, run.steer)) yield { ...subs, [draw.i]: v };
  });
  for (const draw of draws) {
    for (const v of candidates(draw, run.steer)) {
      if (probes >= budget || !spend(1)) { common.limits.add('redrawProbes'); break; }
      const probe = await ask.get({ ...subs, [draw.i]: v });
      probes++;
      if (scoreOf(probe, t)[0] !== Infinity) continue;
      const faces = run.steer?.get(draw.i)?.groups.get(v) || [v];
      const found = faces.map(value => ({ i: draw.i, value, faces, subHps: probe.subHps }));
      options.push(...found);
      // Most of a turn's dice have nothing to do with the Pokemon that is stuck.
      // Only the ones that actually move its HP are worth spending a backtrack
      // on; the rest would redraw the turn and change nothing that matters.
      const now = who ? exactHp(probe.rawLog, who) : null;
      if (who && now !== was) {
        moving.push(...found);
        if ((now - was) * toward > 0) aimed.push(...found);
      }
    }
  }
  ask.cancel();
  // A die whose face shows nowhere in its own turn - how long Thrash locks its
  // user, how long a sleep or a Taunt lasts, or how much HP a Substitute kept -
  // decides a later one. When no die here moves the stuck Pokemon's HP, the
  // ones that bring the failing turn closer to the observation - or leave a
  // Substitute that fails on a later hit closer to holding or breaking there -
  // are the ones worth a backtrack.
  if (!moving.length && failing !== null && failing > t && options.length && spend(1)) {
    const beforeRun = await runTo(common, { ...subs, ...tried }, failing);
    const before = scoreOf(beforeRun, failing);
    const subLine = l => /^\|(-end|-activate)\|(p[1-4])[a-d]?: ([^|]+)\|(?:move: )?Substitute(\||$)/.exec(String(l || ''));
    const expSub = subLine(beforeRun.diffs[0]?.expected);
    const actSub = subLine(beforeRun.diffs[0]?.actual);
    const sameSub = expSub && actSub && expSub[2] === actSub[2] && expSub[3] === actSub[3]
      && !common.segments.slice(t + 1, failing).some(seg => seg.some((l) => {
        const m = /^\|-start\|(p[1-4])[a-d]?: ([^|]+)\|Substitute(\||$)/.exec(String(l || ''));
        return m && m[1] === expSub[2] && m[2] === expSub[3];
      }));
    const subKey = sameSub ? `${expSub[2]}:${expSub[3]}` : null;
    const wasSub = subKey ? run.subHps?.[subKey] : undefined;
    // The local probe already stood for all faces in its group. Follow
    // it to the later failure once too, but charge, rank and sample every
    // face. A different earlier pin or a new choice layout can change
    // which die this is. Start over for each hidden choice at the failure.
    const scoresWith = extra => {
      let last;
      return async ({ i, value, faces }) => {
        const reuse = last?.faces === faces;
        if (reuse && !common.turnPlays.verify) {
          common.tally.plays++;
          count('redraw scores reused');
          return last.score;
        }
        const share = common.turnPlays && common.tally.limit == null && faces.length > 1 &&
          !Object.keys(extra || {}).some(k => Number(k) < i && extra[k] !== subs[k]);
        const layouts = share && Object.keys(common.radices).length;
        const score = scoreOf(await runTo(common, { ...subs, ...extra, [i]: value }, failing), failing);
        if (reuse) {
          if (score[0] !== last.score[0] || score[1] !== last.score[1]) {
            throw new ProbeVerificationError(`VERIFY_PROBES changed redraw from turn ${t} to ${failing} on die ${i}`);
          }
          count('redraw scores verified');
        }
        last = share && layouts === Object.keys(common.radices).length ? { faces, score } : null;
        return score;
      };
    };
    const afterChoice = scoresWith(tried);
    const subBetter = [];
    for (const option of options) {
      if (!spend(failing - t + 1)) break;
      const after = await afterChoice(option);
      if (after[0] > before[0] || (after[0] === before[0] && after[1] > before[1])) {
        moving.push(option);
      } else if (wasSub !== undefined && option.subHps?.[subKey] !== undefined && after[0] === before[0] && after[1] === before[1]) {
        const delta = expSub[1] === '-activate' ? option.subHps[subKey] - wasSub : wasSub - option.subHps[subKey];
        if (delta > 0) subBetter.push({ option, delta });
      }
    }
    if (!moving.length && subBetter.length) {
      const bestDelta = Math.max(...subBetter.map(x => x.delta));
      moving.push(...subBetter.filter(x => x.delta === bestDelta).map(x => x.option));
    }
    // Such a die can need another of the failing turn's unseen choices with it:
    // a sleep one turn longer only shows when the sleeper's own unseen move is
    // the Protect that puts it first. So under the failing turn's other hidden
    // choices, one of each outcome its search saw, the dice are judged again,
    // on the same budget as the candidates.
    const keep = common.variants[failing];
    for (const alt of alternatives) {
      if (moving.length || probes >= budget) break;
      if (alt === keep) continue;
      if (!spend(1)) break;
      common.variants[failing] = alt;
      const was = scoreOf(await runTo(common, subs, failing), failing);
      const afterAlt = scoresWith(null);
      for (const option of options) {
        if (probes >= budget || !spend(failing - t + 1)) { common.limits.add('redrawProbes'); break; }
        probes++;
        const after = await afterAlt(option);
        if (after[0] > was[0] || (after[0] === was[0] && after[1] > was[1])) moving.push(option);
      }
    }
    common.variants[failing] = keep;
  }
  const pool = aimed.length ? aimed : moving.length ? moving : strict ? [] : options;
  if (!pool.length) return false;

  const chosen = pool[sample.pick(pool.length)];
  subs[chosen.i] = chosen.value;
  subTurn[chosen.i] = t;
  return true;
}

// -------------------------------------------------------------------- the API

// With no disguise user, reading the choices is independent of
// both teams: only the public lines enter the plan. Preserve the
// simulator-derived sheets whenever a trial could need them.
function readTurns({ formatid, packedTeams, channel, guessed, forced, observed, throughTurn, dex, trialPlan, fixedReadings }) {
  const plain = trialPlan && !forced?.size && packedTeams.every(packed => {
    const sets = typeof packed === 'string' && Teams.unpack(packed);
    return sets && sets.every(set => set.ability && toID(set.ability) !== 'illusion');
  });
  const prior = plain && trialPlan.plain;
  if (prior && prior.formatid === formatid && prior.throughTurn === throughTurn &&
      prior.lines.length === observed.length && prior.lines.every((line, i) => line === observed[i])) {
    count('trial turn plans reused');
    return prior;
  }
  const lines = publishedMoves(observed.filter(l => typeof l === 'string'));
  const fullSegments = splitTurns(lines);
  // A delayed miss can annotate the preceding turn's last move.
  // Compare each turn as it was printed at that request. The miss
  // itself is still required when the delayed attack lands.
  if (dex.gen === 3 && lines.some(line => line.startsWith('|-miss|'))) {
    let last;
    for (const segment of fullSegments) for (const [i, line] of segment.entries()) {
      if (/^\|(?:move|-anim)\|/.test(line)) last = { segment, i };
      if (!last || last.segment === segment || !line.startsWith('|-miss|')) continue;
      const target = delayedTarget(segment[i - 1]);
      if (target && target === line.split('|')[3]) {
        last.segment[last.i] = last.segment[last.i].replace(/\|\[miss\]$/, '');
      }
    }
  }
  if (fullSegments.length < 2) throw new Error('observed log has no complete turn');

  // Who was really sent in, and who really acted, is planned from the log with
  // every Illusion seen through; the turns are still compared as shown.
  const sheets = plain ? null : sheetsOf(formatid, packedTeams, channel, guessed);
  const unmasked = unmaskWithSheet(lines, sheets, forced, trialPlan);
  const fullPlans = splitTurns(unmasked.lines).map(s => planSegment(s, dex, expandedFormat(formatid)));
  // A random replacement can draw either teammate and print the
  // same entrance. Retry that draw on its own turn. A short search
  // trial follows its proposed identities, including earlier draws
  // that put the wrong teammate last for a later disguise. Outside
  // that trial require only the replacements the log settles.
  const planned = fixedReadings && Object.values(unmasked.disguises).some(names => names.length);
  if (lines.some(l => l.startsWith('|drag|')) && (planned || lines.some(l => l.startsWith('|replace|')))) {
    const revealed = splitTurns(planned ? unmasked.lines : unmaskIllusion(lines).lines);
    for (const [k, turn] of fullSegments.entries()) for (const [i, line] of turn.entries()) {
      if (!line.startsWith('|drag|')) continue;
      const slot = line.split('|')[2].slice(0, 3);
      if (revealed[k][i] === line && !(planned && unmasked.disguises[identSide(slot)]?.length)) continue;
      if (leftSlot(turn, i, slot)) continue;
      (fullPlans[k].dragged ||= []).push({ slot, actor: revealed[k][i].split('|')[2], line });
    }
  }
  recoverChargeTargets(fullPlans);
  recoverRepeatedTargets(fullPlans, splitTurns(unmasked.lines));
  const segLimit = throughTurn === null ? fullSegments.length : Math.min(fullSegments.length, throughTurn + 1);
  const segments = fullSegments.slice(0, segLimit);
  const plans = fullPlans.slice(0, segLimit);
  const cutEarly = segLimit < fullSegments.length;

  const state0 = {
    reveal: revealOrder(unmasked.lines),
    // Older headers count the preview before the cut. Use the same
    // picked sizes for choosing a party as for comparing the log.
    sizes: teamSizes(battleLines(fullSegments[0])),
    disguises: unmasked.disguises,
    sheets, previews: plain ? new Map() : null,
    rawLines: lines,
    unmaskedLines: unmasked.lines,
  };
  const result = { formatid, throughTurn, lines, segments, plans, cutEarly, state0, avatar: avatars(lines) };
  if (plain) trialPlan.plain = result;
  return result;
}

/**
 * Rebuild an input log from an observed protocol log.
 *
 * @param formatid     e.g. `gen9championsvgc2026regmc`
 * @param packedTeams  both teams, packed, stat points included
 * @param playerNames  both names, as the observed `|player|` lines carry them
 * @param observed     the observed protocol lines
 * @param channel      -1 if the observation is omniscient, 1 or 2 if it is that player's
 *                     view, 0 if it is a spectator's
 * @param seed         the real seed when it is known; otherwise searched
 * @param sampleSeed   fixes the seed search, so a reconstruction is reproducible
 * @param exact        turn -> the same turn's lines with every HP exact, compared on
 *                     the omniscient channel instead. Stat Point inference supplies
 *                     it: where the evidence has proved which exact HP a percentage
 *                     hid, sampling it again can only pick wrong.
 * @param pins         `{ subs, turns, proof }`: draws already settled, by ordinal, and the turn
 *                     each belongs to. Stat Point inference supplies the dice that
 *                     rebuild its proved turns, so only the turn after them is
 *                     searched. A pin on a turn that fails is dropped and searched.
 *                     `proof`, the dice and choices the proof was read under, only
 *                     says whether the first run broke it (`brokenProof`).
 * @param settledRolls  the pins on the turn that fails were worked out for its lines:
 *                     they stay unless the turn gets further without them.
 * @param threads      how many threads the dice search may use, this one included;
 *                     the machine's own count by default. The answer is the same
 *                     for any count.
 * @param deadline     a time from Date.now() past which no turn is searched further and
 *                     the furthest rebuild so far is the answer - for a page that
 *                     waits on it; none by default, so the answer never depends
 *                     on the machine's speed.
 * @returns the input log and the log it prints, the dice it pins, every die its
 *          last run threw as the RNG engine's trace rows (`dice`: `i`, `from`,
 *          `to`, `value`, `mark`, `chance`) and every choice it wrote
 *          (`choices`: `turn`, `side`, `choice`), where its first run broke the
 *          proof it was handed (`brokenProof`), and the `report`. A rebuild
 *          that fails also gives the hidden choices the search walked on the
 *          turn it failed on, the last time it searched it (`variantsTried`:
 *          `turn`, and per variant its index, the choices it wrote on the turn,
 *          `score`, the turn's `scoreOf` with its dice as drawn, by which the
 *          variants are ranked, and `searched`, the score once its dice were
 *          searched, or null) - with `dice`, what a harness that played the
 *          battle needs to hold the search against it, read off runs the
 *          search made anyway. What the search spent is in the report:
 *          `attempts`, every run of the battle the search played - from turn 0
 *          or from a snapshot, here or on a worker, the probes of a redrawn
 *          turn and its look-ahead to the failing one included, and none a
 *          worker ran ahead that was never asked for; `backtracks`, the
 *          earlier turns redrawn for a failing HP figure, and `dieBacktracks`,
 *          those redrawn for any other line - each counts the redraw one past
 *          its budget that ends the search, which is never played. Why it
 *          ended is `stop`: `complete`; `refused`, a choice the simulator
 *          would not take; `choiceRounds`, a turn still asking for choices
 *          after 24 rounds of them; `stuck`, no earlier turn had a die worth
 *          redrawing; `backtracks` or `dieBacktracks`, past their budget;
 *          `deadline`. `limits` names every limit that left a candidate
 *          untried in a search that then failed, even where the rebuild got
 *          past that turn later: `probes`, a turn's dice search; `redrawProbes`,
 *          a redraw's; `variants`, a turn with more combinations of invisible
 *          choices than `maxVariants`; `choiceRounds`; the two backtrack
 *          budgets; `deadline`. Only `complete` is an answer: a rebuild that
 *          stopped any other way proves nothing about the guess.
 */
async function reconstructOnce({
  formatid,
  packedTeams,
  // The sides whose spreads are guesses, whose max HP proves nothing alone.
  guessed = null,
  openSheet = false,
  playerNames,
  observed,
  forced = null,
  throughTurn = null,
  fixedReadings = false,
  stopAtMismatch = false,
  snapshotHint = null,
  trialPlan = null,
  channel = -1,
  seed = null,
  seedPlan = null,
  sampleSeed = 1,
  maxProbes = 4000,
  maxVariants = MAX_VARIANTS,
  variantBudget = maxVariants,
  redrawBudget = Infinity,
  directed = false,
  settledRolls = false,
  samplePriorities = false,
  preferredChoice = null,
  maxBacktracks = 6,
  maxDieBacktracks = DIE_BACKTRACKS,
  exact = null,
  pins = null,
  layouts = null,
  lookahead = false,
  threads = os.availableParallelism(),
  deadline = Infinity,
  recorded = null,
  tally = { plays: 0 },
  limits = new Set(),
  onProgress = () => {},
}) {
  const VERIFY_TARGETS = !!globalThis.process?.env?.ENCOREABLE_VERIFY_TARGETS;
  const dex = Dex.forFormat(formatid);
  const { segments, plans, cutEarly, state0: read, avatar } = readTurns({
    formatid, packedTeams, channel, guessed, forced, observed, throughTurn, dex, trialPlan, fixedReadings: fixedReadings && stopAtMismatch,
  });
  const sample = sampler(sampleSeed);
  const startSeed = seed || sampler(sampleSeed ^ 0x5eed).seed();
  const header = recorded?.header ?? [
    `>start ${JSON.stringify({ formatid, seed: startSeed })}`,
    `>player p1 ${JSON.stringify({ name: playerNames[0], avatar: avatar.p1, team: packedTeams[0] })}`,
    `>player p2 ${JSON.stringify({ name: playerNames[1], avatar: avatar.p2, team: packedTeams[1] })}`,
  ];

  const state0 = { ...read, openSheet };
  const reseeds = new Array(segments.length).fill(null);
  const variants = new Array(segments.length).fill(0);
  for (const [k, v] of Object.entries(pins?.variants || {})) {
    const idx = Number(k);
    if (idx >= 0 && idx < variants.length && v >= 0) variants[idx] = v;
  }
  // Dice pinned after a turn that plays differently have moved. A choice handed
  // in with its layout has not, and is still the first guess for its own turn.
  const carried = layouts ? [...variants] : [];
  const spent = new Array(segments.length).fill(0);
  const subs = {};
  const subTurn = {};
  for (const [i, v] of Object.entries(pins?.subs || {})) {
    if (pins.turns?.[i] === undefined) continue;
    subs[i] = v;
    subTurn[i] = pins.turns[i];
  }

  /** Forget every draw settled from `turn` on, so they can be drawn again. */
  const forget = (turn) => {
    for (const key of Object.keys(subs)) {
      if (subTurn[key] >= turn) { delete subs[key]; delete subTurn[key]; }
    }
  };

  // A source produced by branching had its own RNG reset mid-battle. Where that
  // is known - the rung that supplies the real seed supplies these too - start
  // from it rather than making the search rediscover it.
  for (const { turn, seed: at } of seedPlan || []) {
    if (turn >= 1 && turn < reseeds.length) reseeds[turn] = at;
  }
  const localExact = exact ? new Map(exact) : null;
  const common = {
    header, segments, plans, reseeds, variants, channel, exact: localExact, state0, dex, formatid, cutEarly, deadline,
    directed, guessed,
    id: ++contextCount, snaps: new Map(), threads, pool: null, tally, radices: { ...layouts }, maxVariants, recorded,
    unusedPriorityDraws: stopAtMismatch && expandedFormat(formatid),
    lateRolls: !!trialPlan && stopAtMismatch && expandedFormat(formatid),
    turnPlays: openSheet || (channel === 0 && guessed?.length === 2) || (stopAtMismatch && expandedFormat(formatid))
      ? { turn: null, runs: new Map(), verify: !!globalThis.process?.env?.ENCOREABLE_VERIFY_PROBES }
      : null,
    // Every limit that cut a search short somewhere in this rebuild, even one
    // that later got past the turn some other way (`report.limits`).
    limits,
  };
  let backtracks = 0;
  // A backtrack to a die proved to bring the failing turn closer costs a few
  // probes, not a guess, so it has a budget of its own.
  let dieBacktracks = 0;
  // Changing an earlier die can replay every turn between it and the
  // failure, under every face and again under every invisible choice.
  // Charge that distance across all the scans of this rebuild.
  let redrawsLeft = redrawBudget;
  const spendRedraw = cost => {
    if (redrawsLeft >= cost) { redrawsLeft -= cost; return true; }
    redrawsLeft = 0;
    common.limits.add('redrawProbes');
    return false;
  };
  let forcedDraws = 0;

  // Every variant walked on a turn: up to `variantBudget`, and when unseen
  // choices fill the low digits (`radices`), each visible target choice at
  // one low digit too, so unseen moves never starve a target.
  const variantList = (all, unseen, cap = variantBudget, low = 0) => {
    const w = Math.min(all, cap);
    const out = [...Array(w).keys()];
    if (unseen > 1) {
      for (let v = low; v < all && out.length < w + cap; v += unseen) {
        if (v >= w) out.push(v);
      }
    }
    return out;
  };

  // A short trial often leaves a turn on exactly the choices and
  // pins it entered with. Replaying it again for the partial and again
  // for the final report gives the very same rejection. Reuse only
  // complete runs from turn zero for this one team and observation,
  // with no exact prefixes, tolerance or choice-radix changes.
  const failed = stopAtMismatch && common.turnPlays && !recorded && !localExact && !lookahead &&
    tally.limit == null ? new Map() : null;
  // Only resume a short trial within this reconstruction: same
  // validated teams, same command layout and exactly the same pins
  // up to that turn. A fresh play still verifies any success.
  if (failed && (trialPlan || snapshotHint >= 1)) common.trialPrefixes = new WeakMap();
  const resumeTrial = () => {
    let pick = null;
    for (const [k, list] of common.snaps) {
      if (k < 2 || k <= (pick?.turn || 0)) continue;
      for (const snap of list) {
        const prefix = common.trialPrefixes.get(snap);
        if (!prefix || snap.pins !== pinsBefore(subs, snap.draws)) continue;
        // Zero always selects the first option of every digit. Any
        // other choice needs the same split into high and low digits.
        if (prefix.radices.some((v, i) => snap.variants[i] !== variants[i] ||
            (variants[i] && v !== (common.radices[i] || 0)))) continue;
        pick = snap;
        break;
      }
    }
    return pick;
  };
  const trialKey = () => JSON.stringify([subs, variants, common.radices]);
  const playTrial = async (why, cleared = 0) => {
    const key = failed && trialKey();
    const previous = failed?.get(key);
    if (previous && !common.turnPlays.verify) {
      tally.plays++;
      count('identical failed trials reused');
      return previous;
    }
    const first = failed && why === 'the first' && snapshotHint >= 1;
    const from = common.trialPrefixes && !first && resumeTrial();
    // Discarding carried pins often leaves the same turn to solve.
    // On a cold restart, remember the prefix on the way there.
    const saveAt = first ? snapshotHint : common.trialPrefixes && !from && cleared > 1 &&
      !common.snaps.has(cleared) ? cleared : null;
    let fresh;
    if (from) {
      const radices = { ...common.radices };
      fresh = await playThrough({ ...common, why, subs, from, radices });
      if (fresh.badTurn === null || common.turnPlays.verify) {
        tally.plays--;
        const check = await playThrough({ ...common, why, subs });
        if (common.turnPlays.verify && (turnPlaySignature(check) !== turnPlaySignature(fresh) ||
            JSON.stringify(radices) !== JSON.stringify(common.radices))) {
          throw new ProbeVerificationError(`VERIFY_PROBES changed trial resumed at turn ${from.turn} (${why})`);
        }
        count('trial continuations verified');
        fresh = check;
      } else {
        Object.assign(common.radices, radices);
        count('trial continuations reused');
      }
    } else {
      fresh = await playThrough({ ...common, why, subs, ...(saveAt && { snapshotAt: saveAt }) });
    }
    if (saveAt && common.snaps.has(saveAt)) {
      // Keep exactly the state the first probe would have saved, never
      // a guess about a different team's battle or an unrelated turn.
      if (fresh.badTurn !== saveAt) common.snaps.delete(saveAt);
      else count(first ? 'first trial probe snapshots' : 'cleared trial probe snapshots');
    }
    if (previous) {
      if (turnPlaySignature(previous) !== turnPlaySignature(fresh)) {
        throw new ProbeVerificationError(`VERIFY_PROBES changed failed trial ${why}`);
      }
      count('identical failed trials verified');
    } else if (failed && fresh.badTurn !== null && key === trialKey()) {
      if (failed.size >= 4) failed.delete(failed.keys().next().value);
      failed.set(key, { ...fresh, trace: [...fresh.trace] });
    }
    return fresh;
  };

  let run = await playTrial('the first');
  // Before judging or dropping handed-in pins on a turn with unseen choices,
  // try its other variants: a choice the replay never showed - a fainted or
  // flinched Pokemon's move - can need another slot once a Speed moves, while
  // every die settled on and after that turn still stands.
  if (pins) {
    const recovered = new Set();
    while (run.badTurn !== null && !recovered.has(run.badTurn) && Date.now() < deadline) {
      const t = run.badTurn;
      recovered.add(t);
      const known = localExact?.get(t);
      if (known?.partial && run.diffs[0]?.index >= compareTurn(common, t, []).exactUpTo) break;
      const keep = variants[t] || 0;
      // Trial pins can carry a nonzero choice from a mixed-radix
      // turn. Its first play discovers the width of the hidden choices.
      // Try that same index under the discovered layout before dropping
      // it or any later dice. No other team's state is reused.
      if (stopAtMismatch && common.turnPlays && keep && common.radices[t]) {
        // A changed moveset can have more legal choices than the
        // earlier team. Its old radix makes the last ones unreachable.
        const width = run.slotDigits?.[t]?.reduce((n, d) => d.hidden ? n * d.options.length : n, 1);
        const changed = width > common.radices[t] && !pins.proof;
        if (changed) common.radices[t] = width;
        const aligned = await playTrial('after recovering the choice layout');
        if (aligned.badTurn === null || aligned.badTurn > t) {
          count('choice layouts recovered');
          run = aligned;
          continue;
        }
        if (changed) run = aligned;
      }
      const hasDownstreamPins = Object.keys(subs).some(i => subTurn[i] >= t) || variants.slice(t + 1).some(Boolean);
      if (!hasDownstreamPins && !pins.proof) break;
      // Check the whole ordinary choice walk before judging a proof, even
      // in a cheap round. Reuse a failure only where the changed targets
      // went unread up to that failure, with these same pins.
      const unseen = common.radices[t] || 0;
      const tVariants = variantList(run.widths?.[t] || 1, unseen, pins.proof && known ? maxVariants : variantBudget);
      const digits = run.slotDigits?.[t];
      const failed = [];
      const remember = (v, r) => {
        const mask = computeReadMask(common, r, t, digits);
        if (mask >= 0) failed.push({ mask, spec: variantSpec(digits, unseen, v) });
      };
      remember(keep, run);
      let advanced = false;
      for (const v of tVariants) {
        if (advanced || Date.now() >= deadline) break;
        if (v === keep) continue;
        const spec = failed.length && variantSpec(digits, unseen, v);
        const hit = spec && failed.some(e => sameUnderMask(e.spec, spec, e.mask));
        if (hit && !VERIFY_TARGETS) {
          count('pin recovery plays skipped, unread target');
          continue;
        }
        variants[t] = v;
        const from = eventsNow();
        const probe = await runTo(common, subs, t);
        count('pin recovery plays');
        count('pin recovery plays events', eventsNow() - from);
        advanced = probe.badTurn === null || probe.badTurn > t;
        if (hit && advanced) throw new Error(`VERIFY_TARGETS pin recovery mismatch on turn ${t} v=${v}`);
        if (!hit && !advanced) remember(v, probe);
      }
      if (!advanced) {
        variants[t] = keep;
        break;
      }
      run = await playTrial('after a choice advanced');
    }
  }
  const broken = brokenProof(common, run, pins?.proof);
  // A handed-in pin is only as good as the turn it rebuilds: a spread that
  // throws a different sequence of dice there moves every ordinal after it. On
  // a turn proved only in part, the pins stand as long as that part holds.
  if (run.badTurn !== null && (Object.keys(subs).some(i => subTurn[i] >= run.badTurn) || variants.slice(run.badTurn).some(Boolean))) {
    const t = run.badTurn;
    const known = localExact?.get(t);
    const held = known?.partial && run.diffs[0]?.index >= compareTurn(common, t, []).exactUpTo;
    const clearFrom = held ? t + 1 : t;
    const before = settledRolls && !held && { run, subs: { ...subs }, subTurn: { ...subTurn }, variant: variants[t] };
    if (pins.aimed) console.log('   DROPS from', clearFrom, JSON.stringify(run.diffs[0]).slice(0, 260), 'pins', JSON.stringify(Object.fromEntries(Object.entries(subs).filter(([i]) => subTurn[i] === t))), 'dice', run.trace.filter(r => r.mark === t).map(r => `${r.i}:${r.value}/${r.from},${r.to}`).join(' '));
    forget(clearFrom);
    for (let k = clearFrom; k < variants.length; k++) variants[k] = carried[k] || 0;
    run = await playTrial('after clearing a turn', clearFrom);
    // Rolls worked out for the lines of this very turn stand unless it gets further without
    // them. What comes after those lines is still to be drawn.
    if (before && run.badTurn === t && scoreOf(before.run, t)[0] >= scoreOf(run, t)[0]) {
      for (const [i, value] of Object.entries(before.subs)) if (before.subTurn[i] === t) { subs[i] = value; subTurn[i] = t; }
      variants[t] = before.variant;
      run = before.run;
      count('worked out rolls kept');
    }
  }

  // Backtracking throws away turns that were already right, on the chance that a
  // different draw makes a later one reachable. That gamble does not always pay,
  // so the furthest the search ever got is kept and handed back if it never gets
  // that far again - otherwise a run that solved nine turns can report five.
  let best = null;
  const ahead = (a, b) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
  };
  const remember = () => {
    // Ranked by turn first, then by how far into that turn it got. Ranking on
    // the turn alone would call every attempt a draw - they all stop on the same
    // turn - and keep the first, which is the one that had done no work yet.
    const at = run.badTurn === null
      ? [Infinity, Infinity, 0]
      : [run.badTurn, ...scoreOf(run, run.badTurn)];
    if (!best || ahead(at, best.at)) best = { at, subs: { ...subs }, variants: [...variants] };
  };
  remember();

  // The hidden choices each turn's search walked, the last time it searched
  // that turn: per variant, the choices it wrote on the turn, the score the
  // turn got with its dice as drawn, by which the variants are ranked, and the
  // score once its dice were searched, if they were.
  const variantsAt = new Map();
  const choicesOn = (r, t) => (r.choices || []).filter(c => c.turn === t).map(({ side, choice }) => ({ side, choice }));

  // Why the search ended, when the rebuild did not reproduce the whole log.
  let stop = null;
  // Each earlier choice taken for a turn it carried into, taken once.
  const takenCarry = new Set();
  // How often each failing HP line has been backtracked from, to blame each
  // turn that moved its Pokemon's HP in its turn.
  const blamed = new Map();
  // When an effect prints a different line, try its earlier interval
  // draws before searching every unseen choice of this turn. An ordinary
  // replay from the beginning must pass the line and the entire prefix.
  const checkedEffects = new Set();
  // An earlier draw may not be visible until the turn's last line,
  // after rolling the current turn exhausted its own probe allowance.
  const effectProbes = new Uint8Array(segments.length);
  // Whether the Quick Claw of a turn came up shows only in who goes first, up to its end.
  const retryClaw = async (t, diff) => {
    const row = diff?.index >= 0 && !sameButHp(diff.expected, diff.actual) && run.trace.findLast(d => d.claw === t);
    const key = `${t}|${diff?.index}|claw|${variants[t]}`;
    if (!row || checkedEffects.has(key) || Date.now() >= deadline) return false;
    checkedEffects.add(key);
    const changes = { ...subs, [row.i]: candidates(drawsOf([row], row.mark)[0])[0] };
    const probe = await playThrough({ ...common, why: 'the roll for a Quick Claw', subs: changes });
    // Fixing the order can put the right move here but still leave
    // its [miss] tag for this turn's accuracy draw to settle. It can
    // also put the right holder first with only its HP left to fit.
    const passed = scoreOf(probe, t)[0];
    const now = probe.diffs[0]?.actual;
    // Once the right actor goes first, this turn's status roll can
    // still decide whether the move begins.
    const actor = line => /^\|(?:move|cant)\|([^|]+)\|/.exec(line)?.[1];
    const restored = actor(diff.expected) && actor(diff.expected) !== actor(diff.actual) && actor(diff.expected) === actor(now) &&
      (diff.expected.startsWith('|cant|') || now.startsWith('|cant|'));
    if (passed < diff.index || (passed === diff.index && !restored && !sameButHp(diff.expected, now) &&
        (sameMoveHead(diff.expected, diff.actual) || !sameMoveHead(diff.expected, now)))) return false;
    count('stops passed by the roll for a Quick Claw');
    spent[t] = 0;
    if (subs[row.i] === undefined) forcedDraws++;
    subs[row.i] = changes[row.i];
    subTurn[row.i] = row.mark;
    run = probe;
    remember();
    return true;
  };
  const retryEffect = async (t, diff = run.diffs[0], settled = false) => {
    if (await retryClaw(t, diff)) return true;
    if (!openSheet || t < 2) return false;
    if (!diff || diff.index < 0 || sameButHp(diff.expected, diff.actual)) return false;
    // Two different actors are often a matter of unseen priority. Give
    // those choices a chance before spending the earlier-draw allowance.
    // A later discrepancy under the better choice may name the same
    // effect on a different Pokemon.
    const acting = line => /^\|(?:move|cant)\|(p[12][a-d]):/.exec(line)?.[1];
    // Include a line that starts a Pokémon's action before its move
    // is announced. Its hidden choice can still change its priority.
    const actor = line => opensMoveAct(line) ? line.split('|')[2]?.slice(0, 3) : acting(line);
    const a = actor(diff.expected), b = actor(diff.actual);
    if (a && b && a !== b && (!settled || (acting(diff.expected) && acting(diff.actual)))) return false;
    const holders = new Set([diff.expected, diff.actual].map(l => String(l || '').split('|')[2]?.replace(/^(p[12])[a-d]:/, '$1:')));
    const names = new Set([diff.expected, diff.actual].flatMap(l => String(l || '').split('|').slice(3)
      .map(x => toID(x.replace(/^\[from\] /, '').replace(/^(?:move|ability|item): /, '')))));
    names.delete('');
    const pending = [];
    for (let j = run.trace.length - 1; j >= 0; j--) {
      const d = run.trace[j];
      if (d.noop || d.mark >= t || !(d.mark >= 0)) continue;
      // When one effect expires it may announce a different one. A short
      // interval drawn for the same holder is worth replaying too. Keep
      // bare dice (including damage rolls) out of this wider search.
      const interval = d.holder && holders.has(d.holder) && d.from > 0 && d.to > d.from && d.to - d.from <= 8;
      if (!interval && !names.has(d.effect) && !names.has(d.move)) continue;
      const key = `${t}|${diff.index}|${d.i}|${d.effect}|${variants[t]}`;
      if (checkedEffects.has(key)) continue;
      checkedEffects.add(key);
      const draw = drawsOf([d], d.mark)[0];
      if (draw) pending.push({ d, draw });
    }
    // A shuffle inside an effect carries its name too. Try its own
    // rolls first, then the shuffles. Prefer smaller choices over a
    // large roll for an amount already fixed by a previous line.
    const relevance = ({ d }) => (d.shuffle ? -4 : 0) + (names.has(d.effect) ? 2 : 0)
      + (d.holder && holders.has(d.holder) ? 1 : 0);
    pending.sort((a, b) => relevance(b) - relevance(a) || (a.draw.hi - a.draw.lo) - (b.draw.hi - b.draw.lo));
    const paired = [];
    function* attempts() {
      for (const { d, draw } of pending) {
        for (const value of candidates(draw)) yield { d, value };
        // A tie can mask the effect of this draw. Try the paired pins
        // before spending the rest of the budget on less relevant dice.
        if (paired.length) yield* paired.splice(0);
      }
    }
    for (const { d, value, order, face } of attempts()) {
      if (effectProbes[t] >= Math.min(8, maxProbes)) { common.limits.add('effectProbes'); return false; }
      if (Date.now() >= deadline) return false;
      effectProbes[t]++;
      const changes = { ...subs, [d.i]: value };
      if (order) changes[order.i] = face;
      const why = order ? 'an earlier draw and a tied action' : 'an earlier draw of the differing effect';
      const probe = await playThrough({ ...common, why, subs: changes });
      const passed = scoreOf(probe, t)[0];
      if (passed <= diff.index) {
        // A tied action can hide the earlier die's effect. Try a shuffle
        // the simulator actually threw with that die changed. The two
        // pins together must reproduce a longer prefix.
        if (!order && passed === diff.index && (a || b) && names.has(d.effect) && holders.has(d.holder) &&
            holders.size === 2 && probe.diffs[0]?.actual === diff.actual) {
          const reaches = canReach(common, probe, t, { strictMove: true });
          const shuffles = probe.trace.filter(r => r.mark === t && r.actionOrder && reaches(r));
          for (const tie of drawsOf(shuffles, t).reverse()) {
            for (const v of candidates(tie)) paired.push({ d, value, order: tie, face: v });
          }
        }
        continue;
      }
      count('stops passed by ' + why);
      // The newly reached action can throw more dice. As for a
      // carried choice, let it search them even if the earlier stop
      // spent the turn's last probe. The effect limit still applies.
      spent[t] = 0;
      if (subs[d.i] === undefined) forcedDraws++;
      subs[d.i] = value;
      subTurn[d.i] = d.mark;
      if (order) {
        if (subs[order.i] === undefined) forcedDraws++;
        subs[order.i] = face;
        subTurn[order.i] = t;
      }
      run = probe;
      remember();
      return true;
    }
    return false;
  };
  let solvedAs = null;
  while (run.badTurn !== null) {
    if (Date.now() >= deadline) { stop = 'deadline'; common.limits.add('deadline'); break; }
    const t = run.badTurn;

    onProgress(`turn ${t}: settling draws - observed ${run.diffs[0]?.expected ?? '(nothing)'}`);
    // The simulator amends a move line as the move plays. Try this
    // turn's choices and dice first when its user and move agree. An
    // earlier use of that move can have left several intervals running
    // and a later line can tell us which one needs to change.
    if (!sameMoveHead(run.diffs[0]?.expected, run.diffs[0]?.actual) && await retryEffect(t)) continue;

    let solved = false;
    // The hidden choices the turn came with: not always the first - a turn
    // searched again after a carried choice moved keeps the one it held.
    const entering = variants[t] || 0;
    const walked = [{ variant: entering, choices: choicesOn(run, t), score: scoreOf(run, t), searched: null }];
    const told = /^\|-singleturn\|/.test(run.diffs[0]?.actual);
    variantsAt.set(t, walked);

    // A turn that cannot be finished is still worth what it got through, and
    // trying the next variant means clearing it. So the furthest attempt is held
    // aside and put back if nothing better turns up.
    let partial = null;
    const consider = (score, variant, tried, clean = null) => {
      const at = [t, ...score];
      if (!partial || ahead(at, partial.at)) {
        partial = {
          at,
          variant,
          subs: { ...subs },
          subTurn: { ...subTurn },
          tried,
          clean: clean || { score, subs: { ...subs }, subTurn: { ...subTurn }, trace: [] },
        };
      }
    };

    // Walk every unseen choice once under the turn's dice as drawn before
    // spending probes on one: a flinched or fainted Pokemon's real move that
    // sorts where the replay has it gets further right away. With more than one
    // distinct choice outcome, per-variant probe slices hold budget back so
    // `rewalk` and other priority brackets have probes left; if nothing beats
    // the furthest capped variant, it gets the rest.
    const enteringSubs = { ...subs };
    const enteringSubTurn = { ...subTurn };
    const restoreEntering = () => {
      for (const k of Object.keys(subs)) delete subs[k];
      for (const k of Object.keys(subTurn)) delete subTurn[k];
      Object.assign(subs, enteringSubs);
      Object.assign(subTurn, enteringSubTurn);
    };
    const allVariants = run.widths?.[t] || 1;
    // When the move agrees but its target was never shown, a previous
    // trial may already have found the unseen choice that got us this
    // far. Keep that choice when sampling the other visible targets.
    const unseenForT = common.radices[t] || 0;
    const mismatch = run.diffs[0];
    const keepChoice = stopAtMismatch && unseenForT && sameMoveHead(mismatch?.expected, mismatch?.actual) &&
      !mismatch.expected.split('|')[4];
    let turnVariants = variantList(allVariants, unseenForT, variantBudget, keepChoice ? entering % unseenForT : 0);
    const hasHidden = (run.hidden || []).includes(t) && turnVariants.length > 1;
    const slotDigits = run.slotDigits?.[t]?.length ? run.slotDigits[t] : null;
    const specCache = slotDigits ? new Map() : null;
    const specOf = (v) => {
      if (!slotDigits) return null;
      let s = specCache.get(v);
      if (!s) { s = variantSpec(slotDigits, unseenForT, v); specCache.set(v, s); }
      return s;
    };
    // When the actors disagree, first try changing how the invisible
    // choices sort. The wider search still walks the visible targets.
    const differentActors = diff => {
      const a = /^\|(move|cant)\|(p[12][a-d]):/.exec(diff?.expected);
      const b = /^\|(move|cant)\|(p[12][a-d]):/.exec(diff?.actual);
      return a && b && a[2] !== b[2];
    };
    // In a short closed trial, the first hidden slot's moves and
    // targets can exhaust the budget before a later slot changes
    // priority. A longer move list can push the previous priority
    // past the budget too. Sample as in the open-sheet search.
    const sampleChoices = samplePriorities || (!openSheet && stopAtMismatch && !maxBacktracks &&
      allVariants > variantBudget && (slotDigits?.filter(d => d.hidden).length > 1 || unseenForT > layouts?.[t]));
    const orderFirst = sampleChoices && !maxBacktracks && differentActors(run.diffs[0]);
    // A choice the replay never showed often matters only by where it
    // sorted. In early rounds try one of each simulator priority with
    // each visible target choice. This orders guesses, never excludes a
    // move. The full search and the check of a handed proof stay separate.
    if (sampleChoices && hasHidden && slotDigits) {
      // Form the product directly. A hidden slot's first choice at a
      // different priority can lie beyond the entire linear probe budget,
      // and the usual radix is still in effect on smaller turns.
      const digits = [...slotDigits].sort((a, b) => Number(b.hidden) - Number(a.hidden));
      const strides = new Map();
      let stride = 1;
      for (const d of unseenForT ? digits : slotDigits) {
        strides.set(d, stride);
        stride *= d.options.length;
      }
      // The order can already be right while the move's target or
      // outcome is wrong. Another slot's unseen choice can change that
      // outcome even at the same priority. Try each move before walking
      // the visible targets, as we do for a refused action.
      const onMove = sameMoveHead(run.diffs[0]?.expected, run.diffs[0]?.actual);
      // A stopped action can hide the next mismatch. A later move
      // can check the target's choice even at the same priority.
      const checks = plans[t].order.some(a => a.kind === 'move' && checksChoice(dex.moves.get(a.moveid)));
      const refused = new Set(plans[t].order.filter(a => a.kind === 'cant').map(a => `${a.side}:${a.slot}`));
      // When the move itself agrees, vary its target before the other
      // visible choices. Leave the strides in the simulator's order.
      if (openSheet && onMove) {
        const actor = run.diffs[0].expected.split('|')[2];
        const key = `${identSide(actor)}:${identSlot(actor)}`;
        const rank = d => d.hidden ? 0 : d.slotKey === key ? 1 : 2;
        digits.sort((a, b) => rank(a) - rank(b));
      }
      let sampled = [0];
      for (const d of digits) {
        const { hidden, slotKey, options } = d;
        if (orderFirst && !hidden) continue;
        const seen = new Set();
        const next = [];
        for (const [i, opt] of options.entries()) {
          const key = !orderFirst && (onMove || checks || refused.has(slotKey)) ? opt.base : opt.prio;
          if (hidden && seen.has(key)) continue;
          seen.add(key);
          for (const v of sampled) {
            next.push(v + i * strides.get(d));
            if (next.length >= variantBudget) break;
          }
          if (next.length >= variantBudget) break;
        }
        sampled = next;
      }
      if (sampled.length < allVariants) {
        turnVariants = sampled;
        count('turns sampled by invisible choice priority');
      }
    }
    const turnPinsKey = (s, st) => Object.keys(s)
      .filter(k => st[k] === t)
      .map(Number)
      .sort((a, b) => a - b)
      .map(i => `${i}=${s[i]}`)
      .join(' ');
    const enteringPinsEmpty = turnPinsKey(enteringSubs, enteringSubTurn) === '';
    const ranked = [{
      v: entering,
      score: walked[0].score,
      rejected: run.diffs[0]?.index === -1,
      actual: run.diffs[0]?.actual ?? '',
      prios: run.invisiblePrios?.[t] || [],
    }];
    // A round's first rebuild, given no backtracks, whose turn stops on an HP
    // figure as first played, with no choice the replay never showed: the
    // guessed spreads are the likeliest cause, and
    // the evidence pass settles them next. The turn is searched as it was
    // played and the other choices walked only when a round gets no further.
    // A hidden choice can make the simulator announce a different
    // effect instead of the expected HP change. Walk those choices
    // under the settled dice before blaming the guessed spreads.
    const hpMismatch = diff => ((!openSheet || !hasHidden || /^\|-(damage|heal|sethp)\|/.test(diff?.actual)) &&
        /^\|-(damage|heal|sethp)\|/.test(String(diff?.expected || '')))
      || (openSheet && diff && sameButHp(diff.expected, diff.actual));
    // Two switches in the opposite order can also be the first hint
    // that a spread needs changing. Let the picker try the order before
    // walking targets of all the moves that led up to the replacements.
    const switched = diff => openSheet && samplePriorities &&
      diff?.expected?.startsWith('|switch|') && diff.actual?.startsWith('|switch|') &&
      diff.expected.split('|')[2]?.slice(0, 3) !== diff.actual.split('|')[2]?.slice(0, 3);
    const firstTry = maxBacktracks === 0 && (!hasHidden || variantBudget < maxVariants) &&
      (hpMismatch(run.diffs[0]) || switched(run.diffs[0]));
    // On a partially matched turn a previous round may already have
    // found a hidden move (e.g. one the simulator later refused). Try it
    // first when it ties the default. The ordinary proof and pin checks
    // above never rely on a choice from an unverified turn.
    const preferred = hasHidden && preferredChoice?.turn === t && preferredChoice.variant < allVariants
      ? preferredChoice.variant : entering;
    if (preferred !== entering && !turnVariants.includes(preferred)) turnVariants.unshift(preferred);
    if (firstTry && turnVariants.length > 1) count('turns searched as first played, their other choices left');
    const seenInitial = [];
    if (slotDigits && enteringPinsEmpty) {
      const m0 = computeReadMask(common, run, t, slotDigits);
      if (m0 >= 0) {
        seenInitial.push({
          spec: specOf(entering),
          mask: m0,
          outcome: ranked[0],
        });
      }
    }
    for (const v of firstTry ? [preferred] : turnVariants) {
      if (solved) break;
      if (v === entering) continue;
      const spec = specOf(v);
      const hit = spec ? seenInitial.find(e => sameUnderMask(e.spec, spec, e.mask)) : null;
      if (hit && !VERIFY_TARGETS) {
        count('turn variants skipped, unread target');
        walked.push({ variant: v, choices: [], score: hit.outcome.score, searched: null });
        ranked.push({
          v,
          score: hit.outcome.score,
          rejected: hit.outcome.rejected,
          actual: hit.outcome.actual,
          prios: hit.outcome.prios,
        });
        continue;
      }
      variants[t] = v;
      forget(t);
      const variantFrom = eventsNow();
      const probe = await runTo(common, subs, t);
      count('turn variants played');
      count('turn variants played events', eventsNow() - variantFrom);
      const score = scoreOf(probe, t);
      if (hit && VERIFY_TARGETS) {
        const exp = hit.outcome;
        const ok = probe.badTurn === t && score[0] === exp.score[0] && score[1] === exp.score[1] && score[2] === exp.score[2]
          && (probe.diffs[0]?.index === -1) === exp.rejected && (probe.diffs[0]?.actual ?? '') === exp.actual;
        if (!ok) throw new Error(`VERIFY_TARGETS initial mismatch on turn ${t} v=${v} vs v0=${exp.v}: got ${score}/${probe.diffs[0]?.actual} vs exp ${exp.score}/${exp.actual}`);
      }
      walked.push({ variant: v, choices: choicesOn(probe, t), score, searched: null });
      if (probe.badTurn === null || probe.badTurn > t) { solved = true; break; }
      // A move that is told of before anybody acts (Focus Punch) hides who would have been first with another one.
      if (told) nameBehind(common, t, probe);
      const item = {
        v,
        score,
        rejected: probe.diffs[0]?.index === -1,
        actual: probe.diffs[0]?.actual ?? '',
        prios: probe.invisiblePrios?.[t] || [],
      };
      ranked.push(item);
      if (spec) {
        const m = computeReadMask(common, probe, t, slotDigits);
        if (m >= 0) seenInitial.push({ spec, mask: m, outcome: item });
      }
    }
    ranked.sort((a, b) => (outranks(b.score, a.score) ? 1 : outranks(a.score, b.score) ? -1
      : (a.v === preferred ? -1 : b.v === preferred ? 1 : a.v === entering ? -1 : b.v === entering ? 1 : a.v - b.v)));

    let hitProbes = false;
    const searchedVariants = new Set();
    const cappedVariants = new Set();
    const deadResolved = [];
    const noteDeadResolved = (v, got, cap, fromEmpty) => {
      if (!slotDigits || !fromEmpty || got.solved || got.unionReadMask < 0 || got.ended === 'deadline') return;
      if (got.ended === 'probes' && got.sampled) return;
      const effCap = got.ended === 'probes' ? cap : Infinity;
      deadResolved.push({ v, spec: specOf(v), mask: got.unionReadMask, cap: effCap, score: got.score });
    };
    const searchVariant = async (v, cap) => {
      const rem = maxProbes - spent[t];
      const slice = cap === undefined ? rem : Math.min(rem, cap);
      const got = await resolveTurn(t, common, subs, subTurn, sample, slice, { deferProbeLimit: slice < rem, why: 'a variant of the failing turn', slotDigits });
      spent[t] += got.probes;
      forcedDraws += got.forced;
      if (got.ended === 'probes') { hitProbes = true; cappedVariants.add(v); }
      else cappedVariants.delete(v);
      return got;
    };

    const nonRejectedCount = ranked.filter(r => !r.rejected).length;
    let firstStopDiff = run.diffs[0] || null;
    if (!solved && ranked.length) {
      const first = ranked[0];
      searchedVariants.add(first.v);
      variants[t] = first.v;
      const fromEmpty = first.v !== entering || enteringPinsEmpty;
      if (first.v === entering) restoreEntering();
      else forget(t);
      // A rejected choice is a legality problem, not an RNG one - no die can
      // make the simulator accept a choice it refused.
      if (!first.rejected) {
        const rem = maxProbes - spent[t];
        const cap = nonRejectedCount > 1 ? Math.ceil(rem / 2) : rem;
        const got = await searchVariant(first.v, cap);
        firstStopDiff = got.diff;
        const w = walked.findLast(x => x.variant === first.v);
        if (w) w.searched = got.score;
        if (got.solved) solved = true;
        else {
          if (await retryEffect(t, got.diff, !hasHidden)) continue;
          consider(got.score, first.v, got.tried, got.clean);
          noteDeadResolved(first.v, got, Math.min(rem, cap), fromEmpty);
        }
      } else {
        consider(first.score, first.v, null);
      }
    }
    // A rebuild given no backtracks is a round's first, cheapest try. When its
    // best choice for the turn stops on an HP figure no die of it prints, the
    // likeliest cause is the guessed spreads, which the evidence pass settles
    // next; the turn's other choices are walked only when a round gets no
    // further (a search that stops early proves nothing either way).
    const quick = !solved && maxBacktracks === 0 && (hpMismatch(firstStopDiff) || switched(firstStopDiff));
    if (quick) count(switched(firstStopDiff) ? 'switch orders handed on after the first choice'
      : 'turns handed on after their best choice stopped on an HP figure');

    // The dice the search settled under one hidden choice can be the ones
    // another needs: the damage roll found under a substituted move is the roll
    // a Follow Me or Trick Room needs too, and under the dice as first drawn
    // every choice stopped at that roll alike. So the choices are walked again
    // under the furthest attempt's clean dice, and one that gets past the line
    // it stopped on is searched on with its share of what the turn's budget has left.
    let rewalkedFrom = null;
    const rewalkTried = new Set();
    const rewalkedKeys = new Set();
    if (!firstTry && enteringPinsEmpty) rewalkedKeys.add('');
    const holdFrom = (srcSubs, srcSubTurn) => {
      for (const k of Object.keys(subs)) delete subs[k];
      for (const k of Object.keys(subTurn)) delete subTurn[k];
      Object.assign(subs, srcSubs);
      Object.assign(subTurn, srcSubTurn);
    };
    const rewalk = async (shareFn) => {
      if (solved || !partial || turnVariants.length <= 1 || partial === rewalkedFrom) return false;
      rewalkedFrom = partial;
      const { clean } = partial;
      if (clean.choiceHint) {
        count('hidden choices tested under a steered draw');
        if (await rewalkUnder(shareFn, clean.choiceHint)) return true;
        if (solved) return false;
      }
      return rewalkUnder(shareFn, clean);
    };
    const rewalkUnder = async (shareFn, base) => {
      const baseKey = turnPinsKey(base.subs, base.subTurn);
      if (rewalkedKeys.has(baseKey)) {
        count('rewalks skipped, same pins');
        return false;
      }
      rewalkedKeys.add(baseKey);
      const cleanDraws = new Map((base.trace || []).map(d => [d.i, d]));
      const seenRewalk = [];
      const shifted = new Set();
      let better = null;
      for (const v of turnVariants) {
        if (solved) break;
        if (v === partial.variant) continue;
        const spec = specOf(v);
        const rHit = spec ? seenRewalk.find(e => sameUnderMask(e.spec, spec, e.mask)) : null;
        if (rHit && !VERIFY_TARGETS) {
          count('rewalk variants skipped, unread target');
          continue;
        }
        variants[t] = v;
        holdFrom(base.subs, base.subTurn);
        let probe = await runTo(common, subs, t);
        let score = scoreOf(probe, t);
        let heldSubs = base.subs;
        let heldSubTurn = base.subTurn;
        let pruned = false;
        if (probe.badTurn === t && score[0] < base.score[0] && cleanDraws.size) {
          // A variant that changes an earlier action on turn `t` can shift the
          // ordinals after it or stop before them; drop turn-`t` pins from
          // there on so `partial`'s dice never mask `v`.
          const start = probe.starts?.[t] ?? 0;
          const stopLog = turnFailLogAt(common, t, start, probe.rawLog.slice(start), score[0], false, score[1] === -1);
          let cutOrd = Infinity;
          const observed = drawsOf(probe.trace, t);
          for (const d of observed) {
            const was = cleanDraws.get(d.i);
            if (was && (d.lo !== was.lo || d.hi !== was.hi || d.chance !== was.chance)) {
              cutOrd = Math.min(cutOrd, d.i);
              break;
            }
            if (base.subTurn[d.i] === t && (d.at ?? 0) >= stopLog) {
              cutOrd = Math.min(cutOrd, d.i);
            }
          }
          if (cutOrd < Infinity) {
            pruned = true;
            const prunedSubs = {};
            const prunedSubTurn = {};
            for (const [k, val] of Object.entries(base.subs)) {
              if (base.subTurn[k] === t && Number(k) >= cutOrd) continue;
              prunedSubs[k] = val;
              prunedSubTurn[k] = base.subTurn[k];
            }
            holdFrom(prunedSubs, prunedSubTurn);
            const retry = await runTo(common, subs, t);
            const retryScore = scoreOf(retry, t);
            if (outranks(retryScore, score)) {
              probe = retry;
              score = retryScore;
              heldSubs = prunedSubs;
              heldSubTurn = prunedSubTurn;
            }
            if ((openSheet || guessed) && hasHidden && spec && !rHit && spent[t] < maxProbes && score[0] < base.score[0]) {
              const moves = spec.map(o => o.base).join('|');
              // Restoring an earlier roll can bring the next die back
              // into view. Continue only on a strictly longer prefix.
              let moved = !shifted.has(moves) && shiftedPins(base, observed, t, cutOrd);
              while (moved && spent[t] < maxProbes) {
                shifted.add(moves);
                spent[t]++;
                count('rewalks with shifted dice');
                holdFrom(moved.pins, moved.turns);
                const replay = await runTo(common, subs, t);
                const movedScore = scoreOf(replay, t);
                if (movedScore[0] <= score[0]) {
                  holdFrom(heldSubs, heldSubTurn);
                  break;
                }
                probe = replay;
                score = movedScore;
                heldSubs = moved.pins;
                heldSubTurn = moved.turns;
                count('rewalks advanced by shifted dice');
                moved = score[0] < base.score[0] && shiftedPins(base, drawsOf(probe.trace, t), t, cutOrd);
              }
            }
          }
        }
        if (probe.badTurn === null || probe.badTurn > t) {
          if (rHit && VERIFY_TARGETS) throw new Error(`VERIFY_TARGETS rewalk mismatch on turn ${t}: v=${v} solved while matched v0=${rHit.v} did not`);
          solved = true;
          break;
        }
        if (rHit && VERIFY_TARGETS) {
          if (score[0] !== rHit.score[0] || score[1] !== rHit.score[1] || score[2] !== rHit.score[2]) {
            throw new Error(`VERIFY_TARGETS rewalk score mismatch on turn ${t} v=${v} vs v0=${rHit.v}: ${score} vs ${rHit.score}`);
          }
        }
        if (spec && !pruned && !(searchedVariants.has(v) && outranks(score, partial.at.slice(1)))) {
          const m = computeReadMask(common, probe, t, slotDigits);
          if (m >= 0) seenRewalk.push({ v, spec, mask: m, score });
        }
        if (score[1] === -1) continue;
        const rKey = `${v}|${JSON.stringify(heldSubs)}`;
        if (rewalkTried.has(rKey)) continue;
        // A different invisible move can expose a die at exactly the
        // same line, for the same actor. The number of matching fields
        // need not change. Let the usual die search try that move once.
        const diff = probe.diffs[0];
        const refused = openSheet && hasHidden && base.actual && diff?.expected?.startsWith('|cant|') &&
          diff.actual !== base.actual && diff.actual?.split('|')[2] === diff.expected.split('|')[2] &&
          ties(score, partial.at.slice(1));
        const advances = score[0] > partial.at[1] || (!searchedVariants.has(v) &&
          (outranks(score, partial.at.slice(1)) || refused));
        if (advances && (!better || outranks(score, better.score))) {
          better = { v, score, subs: heldSubs, subTurn: heldSubTurn, rKey };
        }
      }
      if (!solved && better) {
        rewalkTried.add(better.rKey);
        const cap = shareFn();
        variants[t] = better.v;
        holdFrom(better.subs, better.subTurn);
        searchedVariants.add(better.v);
        const got = await searchVariant(better.v, cap);
        const w = walked.findLast(x => x.variant === better.v);
        if (w) w.searched = got.score;
        if (got.solved) solved = true;
        else consider(got.score, better.v, got.tried, got.clean);
        return true;
      }
      return false;
    };

    let orderedRanked = ranked;
    const repSet = new Set();
    if (hasHidden && ranked.length > 1) {
      const unseenRadix = common.radices[t] || 0;
      const highOf = v => (unseenRadix > 1 ? Math.floor(v / unseenRadix) : 0);
      const prioSig = list => (list || []).map(p => `${p.key}:${p.prio}`).join(',');
      const firstItem = ranked[0];
      const basePrio = new Map((firstItem.prios || []).map(p => [p.key, p.prio]));
      const prioDir = new Map();
      let refusedSlot = -1;
      if (firstStopDiff) {
        const slotKeyOf = (line) => {
          const ident = String(line || '').split('|')[2] || '';
          const s = identSide(ident);
          const idx = identSlot(ident);
          return (s === 'p1' || s === 'p2') && idx >= 0 ? `${s}:${idx}` : null;
        };
        const expParts = String(firstStopDiff.expected || '').split('|');
        const actParts = String(firstStopDiff.actual || '').split('|');
        if (openSheet && slotDigits && expParts[1] === 'cant' && actParts[1] === 'move') {
          const sk = slotKeyOf(firstStopDiff.expected);
          refusedSlot = slotDigits.findIndex(d => d.hidden && d.slotKey === sk);
        }
        if (actParts[1] === 'move' && expParts[2] && actParts[2] !== expParts[2]) {
          const sk = slotKeyOf(firstStopDiff.actual);
          if (sk && basePrio.has(sk)) prioDir.set(sk, -1);
        }
        // The expected actor's choice can be hidden even when the
        // move we got belongs to a visible slot. A choice that moved it
        // *too* early on the initial dice may match after settling a tie.
        if (openSheet && (expParts[1] === 'cant' || opensMoveAct(firstStopDiff.expected)) &&
            actParts[1] === 'move' && actParts[2] !== expParts[2]) {
          const sk = slotKeyOf(firstStopDiff.expected);
          if (sk && basePrio.has(sk)) prioDir.set(sk, 1);
        }
      }
      repSet.add(firstItem.v);
      const seenOutcomes = new Set([`${highOf(firstItem.v)}|${prioSig(firstItem.prios)}|${firstItem.score.join(',')}|${firstItem.actual}`]);
      // The first dice may stop every choice on the very same earlier
      // hit. Once past it, try one of each move the simulator might
      // refuse, holding all the other slots at their best choices.
      const firstSpec = refusedSlot >= 0 ? specOf(firstItem.v) : null;
      const triedMoves = firstSpec && new Set([firstSpec[refusedSlot].base]);
      const movePass = [];
      const firstPass = [];
      const secondPass = [];
      for (const item of ranked.slice(1)) {
        const key = `${highOf(item.v)}|${prioSig(item.prios)}|${item.score.join(',')}|${item.actual}`;
        if (firstSpec) {
          const spec = specOf(item.v);
          const move = spec[refusedSlot].base;
          if (!triedMoves.has(move) && spec.every((o, i) => i === refusedSlot || o === firstSpec[i])) {
            triedMoves.add(move);
            seenOutcomes.add(key);
            repSet.add(item.v);
            movePass.push(item);
            continue;
          }
        }
        if (!seenOutcomes.has(key)) {
          seenOutcomes.add(key);
          repSet.add(item.v);
          firstPass.push(item);
        } else {
          secondPass.push(item);
        }
      }
      if (prioDir.size) {
        const dirRank = (item) => {
          for (const p of item.prios || []) {
            const dir = prioDir.get(p.key);
            const bp = basePrio.get(p.key);
            if (!dir || bp === undefined || p.miss > 0) continue;
            if ((dir > 0 && p.prio > bp) || (dir < 0 && p.prio < bp)) return 0;
          }
          return 1;
        };
        movePass.sort((a, b) => dirRank(a) - dirRank(b));
        firstPass.sort((a, b) => dirRank(a) - dirRank(b) || (outranks(b.score, a.score) ? 1 : outranks(a.score, b.score) ? -1 : a.v - b.v));
      }
      orderedRanked = [firstItem, ...movePass, ...firstPass, ...secondPass];
    } else {
      for (const item of ranked) repSet.add(item.v);
    }

    const shareOf = (v = null) => {
      const rem = maxProbes - spent[t];
      const leftReps = orderedRanked.filter(r => !r.rejected && repSet.has(r.v) && !searchedVariants.has(r.v)).length;
      const leftAny = orderedRanked.filter(r => !r.rejected && !searchedVariants.has(r.v)).length;
      if (v !== null && !repSet.has(v)) {
        return cappedVariants.size || leftAny > 1 ? Math.min(rem, Math.max(16, Math.ceil(rem / Math.max(2, leftAny + 1)))) : rem;
      }
      if (leftReps > 1) return Math.min(rem, Math.max(16, Math.ceil(rem / 2)));
      if (leftAny > 1) return Math.min(rem, Math.max(24, Math.ceil((rem * 2) / 3)));
      return rem;
    };

    while (!quick && await rewalk(() => shareOf())) { /* keep advancing while rewalk finds a better variant */ }

    for (const { v, score, rejected } of quick ? [] : orderedRanked) {
      if (solved) break;
      if (searchedVariants.has(v)) continue;
      if (rejected) {
        consider(score, v, null);
        continue;
      }
      const fromEmpty = v !== entering || enteringPinsEmpty;
      const rem = maxProbes - spent[t];
      // With no probes left this would play the same unaltered choice
      // again. We already walked it and have at least as good a partial.
      if (openSheet && rem <= 0 && partial && !outranks(score, partial.at.slice(1))) {
        hitProbes = true;
        searchedVariants.add(v);
        count('turn searches left out with no probes');
        continue;
      }
      const cap = shareOf(v);
      const effCap = Math.min(rem, cap);
      const spec = fromEmpty ? specOf(v) : null;
      const deadHit = spec ? deadResolved.find(e => e.cap >= effCap && sameUnderMask(e.spec, spec, e.mask)) : null;
      if (deadHit && !VERIFY_TARGETS) {
        count('turn variant searches skipped, unread target');
        searchedVariants.add(v);
        continue;
      }
      searchedVariants.add(v);
      variants[t] = v;
      if (v === entering) restoreEntering();
      else forget(t);
      const got = await searchVariant(v, cap);
      if (deadHit && VERIFY_TARGETS && got.solved) {
        throw new Error(`VERIFY_TARGETS resolve mismatch on turn ${t} v=${v} vs v0=${deadHit.v}: v solved while v0 had mask=${deadHit.mask}`);
      }
      walked.findLast(w => w.variant === v).searched = got.score;
      if (got.solved) solved = true;
      else {
        consider(got.score, v, got.tried, got.clean);
        noteDeadResolved(v, got, effCap, fromEmpty);
      }
      if (repSet.has(v)) {
        while (await rewalk(() => shareOf())) { /* advance immediately when a bracket settles dice another needs */ }
      }
    }
    if (!solved && (allVariants > variantBudget || (samplePriorities && turnVariants.length < allVariants))) common.limits.add('variants');

    while (!quick && await rewalk(() => shareOf())) { /* re-check if a later variant settled dice another needs */ }

    if (!quick && !solved && partial && cappedVariants.has(partial.variant) && spent[t] < maxProbes) {
      variants[t] = partial.variant;
      holdFrom(partial.subs, partial.subTurn);
      const got = await searchVariant(partial.variant, maxProbes - spent[t]);
      const w = walked.findLast(x => x.variant === partial.variant);
      if (w) w.searched = got.score;
      if (got.solved) solved = true;
      else consider(got.score, partial.variant, got.tried, got.clean);
      while (await rewalk(() => maxProbes - spent[t])) { /* re-check under the full search's dice */ }
    }
    if (!solved && hitProbes) common.limits.add('probes');

    if (!solved) {
      variants[t] = partial ? partial.variant : 0;
      forget(t);
      if (partial) {
        Object.assign(subs, partial.subs);
        Object.assign(subTurn, partial.subTurn);
      }
      run = await playTrial('after a carried choice partial');
      remember();
      if (run.badTurn === t && await retryEffect(t, run.diffs[0], true)) continue;
    }

    // A choice an earlier turn made and this one carried out - a charging
    // move's target, chosen as it began and seen only where it landed, which a
    // redirection moves - was left at its first guess by that turn's search,
    // since nothing on that turn could tell. So each turn whose stored choice
    // lands here walks its hidden choices again, every die kept, and one that
    // gets this turn further is taken before any die is redrawn.
    if (!quick && !solved && run.diffs[0]?.index !== -1) {
      const from = scoreOf(run, t);
      let carried = false;
      let carryHitProbes = false;
      // The team preview chose who stands in the back of the party, and
      // where; a move that reads them there carries that choice out.
      const carriers = carriedInto(plans, t);
      if ((run.party || []).includes(t) && !carriers.includes(0)) carriers.push(0);
      const readSides = (() => {
        const sides = ['p1', 'p2'].filter(s => (run.partySides || []).some((tag) => {
          const [tk, ts] = String(tag).split(':');
          return ts === s && Number(tk) <= t;
        }));
        return sides.length ? sides : ['p1', 'p2'];
      })();
      const carrySigOf = (r, k, v) => (k === 0
        ? readSides.map(s => (r.choices || []).find(c => c.turn === 0 && c.side === s)?.choice || '').join('|')
        : String(v));
      const savedSnap = carriers.length ? (common.snaps.get(t) || []).slice() : null;
      let carrySpent = 0;
      for (const k of carriers) {
        if (carried) break;
        const keep = variants[k] || 0;
        const keepSig = carrySigOf(run, k, keep);
        const kVariants = variantList(run.widths?.[k] || 1, common.radices[k] || 0);
        const rawProbed = [];
        for (const v of kVariants) {
          if (carried) break;
          if (v === keep || takenCarry.has(`${t}|${k}|${v}`)) continue;
          variants[k] = v;
          const probe = await runTo(common, subs, t);
          carried = probe.badTurn === null || probe.badTurn > t || (probe.badTurn === t && outranks(scoreOf(probe, t), from));
          if (!carried) rawProbed.push({ v, sig: carrySigOf(probe, k, v) });
        }
        if (carried) { takenCarry.add(`${t}|${k}|${variants[k]}`); spent[t] = 0; break; }
        // `from` was reached after `resolveTurn` settled turn `t`'s dice for
        // `keep`, leaving `subs` tailored to `keep` (Beat Up's per-slot base
        // powers, a crit on a later strike) while another carried choice needs
        // turn `t`'s dice settled for itself.
        const seenSigs = new Set([keepSig]);
        const cands = rawProbed.filter(({ sig }) => {
          if (!sig || seenSigs.has(sig) || takenCarry.has(`${t}|${k}|sig:${sig}`)) return false;
          seenSigs.add(sig);
          return true;
        });
        if (cands.length && carrySpent < maxProbes && Date.now() < deadline) {
          for (let idx = 0; idx < cands.length; idx++) {
            if (carried || carrySpent >= maxProbes || Date.now() >= deadline) break;
            const { v, sig } = cands[idx];
            variants[k] = v;
            variants[t] = partial ? partial.variant : entering;
            restoreEntering();
            const carryFrom = eventsNow();
            let pre = await runTo(common, subs, t);
            count('carried choices tried');
            count('carried choices tried events', eventsNow() - carryFrom);
            // The choice can change the dice of the turns it was made on and
            // carried through, not only this one's: a target that left the
            // field before the move began is replaced by a draw
            // (`getRandomTarget`). Those turns' dice are settled again for it,
            // first failing turn first, and put back if it gets nowhere.
            const before = { subs: { ...subs }, subTurn: { ...subTurn } };
            while (pre.badTurn !== null && pre.badTurn >= k && pre.badTurn < t && pre.diffs[0]?.index !== -1 && carrySpent < maxProbes) {
              const bad = pre.badTurn;
              forget(bad);
              const settled = await resolveTurn(bad, common, subs, subTurn, sample, maxProbes - carrySpent, { why: 'an earlier turn a carried choice moved' });
              carrySpent += settled.probes;
              forcedDraws += settled.forced;
              if (!settled.solved) break;
              pre = await runTo(common, subs, t);
              if (pre.badTurn === bad) break;
            }
            if (pre.badTurn === null || pre.badTurn > t) {
              carried = true;
              takenCarry.add(`${t}|${k}|${v}`);
              takenCarry.add(`${t}|${k}|sig:${sig}`);
              break;
            }
            if (pre.badTurn < t || pre.diffs[0]?.index === -1) {
              for (const key of Object.keys(subs)) delete subs[key];
              for (const key of Object.keys(subTurn)) delete subTurn[key];
              Object.assign(subs, before.subs);
              Object.assign(subTurn, before.subTurn);
              continue;
            }
            const rem = maxProbes - carrySpent;
            const left = cands.length - idx;
            const slice = Math.min(rem, Math.max(16, Math.ceil(rem / left)));
            const got = await resolveTurn(t, common, subs, subTurn, sample, slice, { deferProbeLimit: slice < rem, why: 'the failing turn under a carried choice' });
            carrySpent += got.probes;
            forcedDraws += got.forced;
            if (got.ended === 'probes') carryHitProbes = true;
            if (got.solved || outranks(got.score, from)) {
              carried = true;
              takenCarry.add(`${t}|${k}|${v}`);
              takenCarry.add(`${t}|${k}|sig:${sig}`);
              break;
            }
          }
          if (!carried) {
            variants[t] = partial ? partial.variant : 0;
            forget(t);
            if (partial) {
              Object.assign(subs, partial.subs);
              Object.assign(subTurn, partial.subTurn);
            }
          }
        }
        if (carried) { spent[t] = 0; break; }
        variants[k] = keep;
        if ((run.widths?.[k] || 1) > variantBudget) common.limits.add('variants');
      }
      if (!carried && carriers.length) {
        if (savedSnap) common.snaps.set(t, savedSnap);
        else common.snaps.delete(t);
        if (carryHitProbes) common.limits.add('probes');
      }
      if (carried) {
        onProgress(`turn ${t}: a choice made on an earlier turn and carried out here gets it further`);
        run = await playTrial('after a carried choice');
        remember();
        continue;
      }
    }

    if (solved) {
      run = await playTrial('after a turn was solved');
      remember();
      // The search of the turn plays it as the whole game does. Where the game
      // still fails on it with the same choices and dice, it would again.
      const same = run.badTurn === t ? JSON.stringify([t, variants, subs]) : null;
      if (same && same === solvedAs) { stop = 'stuck'; break; }
      solvedAs = same;
      continue;
    }

    // A partial exact prefix on this turn chose one HP among those its first
    // half allowed before its second half had been reached; when the second
    // half needs another, search the whole turn against what the replay shows.
    if (localExact?.get(t)?.partial && run.diffs[0]?.index !== -1) {
      localExact.delete(t);
      common.id = ++contextCount;
      common.snaps.clear();
      variants[t] = entering;
      spent[t] = 0;
      forget(t);
      run = await playTrial('after a partial exact prefix');
      remember();
      continue;
    }

    // A refused choice is not something an earlier turn can be blamed for, and
    // backtracking would only re-draw turns that were already right. Stop and
    // let the report name the turn. One a move still locked is another matter:
    // a die drew how long it would, and its end can go unshown.
    if (run.diffs[0]?.index === -1 && !(run.diffs[0].locked && dieBacktracks < maxDieBacktracks)) {
      stop = run.diffs[0].cap || 'refused';
      if (run.diffs[0].cap) common.limits.add(run.diffs[0].cap);
      break;
    }

    // Exhausted. An HP sampled earlier can make this turn unreachable - the
    // Pokemon that had to faint here survives on the point that was given away -
    // so go back and draw an earlier turn's ambiguity again.
    // Every other backtrack blames the other Pokemon the line depends on, when
    // its HP is hidden and so could have been sampled differently.
    // A line that is no HP figure - a lock, a sleep or a confusion ending a
    // turn early or late - was decided by a die thrown when it began, which
    // showed nothing then. So every earlier turn is tried, latest first, for a
    // die that brings this turn closer, and only such a die is redrawn. So it is
    // for the damage of a trap that ends here instead.
    const [hurtLine, endLine] = [run.diffs[0]?.expected, run.diffs[0]?.actual].map(l => String(l).split('|'));
    const outlasted = hurtLine[1] === '-damage' && endLine[1] === '-end' && hurtLine[2] === endLine[2] &&
      hurtLine.some(part => part.startsWith('[from] ') && part.replace(/^\[from\] (move: )?/, '') === endLine[3]);
    const attacker = !outlasted && hiddenCulprit(segments[t], run.diffs[0]?.expected, channel);
    // A short trial only goes back to turns that can have moved this HP, and by no more than those can.
    const brief = stopAtMismatch && directed && directed !== true, hurt = !brief || blameTurns(segments, t, run.diffs[0]?.expected, []).length;
    const onAttacker = attacker && (backtracks % 2 === 1 || !hurt);
    const line = onAttacker ? `|-damage|${attacker}|` : run.diffs[0]?.expected;
    const stuck = identName(String(line || '').split('|')[2]);
    const hpFigure = !outlasted && /^\|-(damage|heal|sethp)\|/.test(String(line || ''));
    const [wanted, shown] = stopAtMismatch && hpFigure && !onAttacker ? [run.diffs[0].expected, run.diffs[0].actual].map((l) => {
      const p = String(l).split('|');
      return HP_FIELD[p[1]] && p[2] === String(line).split('|')[2] ? hpRank(String(p[HP_FIELD[p[1]]]).split(' ')[0], false)?.rank : undefined;
    }) : [];
    const toward = Math.sign(wanted - shown) || 0;
    // A short whole-team trial never uses a redraw beyond its budget.
    // Do not play all the earlier turns to find a die we cannot take.
    if (stopAtMismatch && (hpFigure ? backtracks >= maxBacktracks : dieBacktracks >= maxDieBacktracks)) {
      stop = hpFigure ? 'backtracks' : 'dieBacktracks';
      common.limits.add(stop);
      break;
    }
    if (brief && hpFigure && (!blameTurns(segments, t, line, []).length ||
      hpApart(run.diffs[0].expected, run.diffs[0].actual) > directed && !goesByHp(common, t, run.diffs[0].index))) {
      stop = 'stuck';
      break;
    }
    // On re-entry an HP discrepancy can come from the hit before
    // the switch. Try that turn first, still scoring each candidate
    // through the return so a different hidden choice cannot slip in.
    const returning = brief && /^\|(?:switch|drag)\|/.test(line) && sameButHp(line, run.diffs[0].actual);
    let back = returning ? blameTurns(segments, t, line)[0] : t - 1;
    if (hpFigure) {
      const turns = blameTurns(segments, t, line);
      const key = `${t}|${line}`;
      const n = blamed.get(key) || 0;
      blamed.set(key, n + 1);
      back = turns[n % turns.length];
    }
    // Choosing an earlier die can entail replaying every turn under every
    // face. Once the budget is spent, no such choice can be played. Report
    // the limit before making that last scan, including on the first round
    // where the HP budget is zero.
    if (openSheet && back >= 0 && (hpFigure ? backtracks >= maxBacktracks : dieBacktracks >= maxDieBacktracks)) {
      stop = hpFigure ? 'backtracks' : 'dieBacktracks';
      common.limits.add(stop);
      count('redraw scans left out at the backtrack limit');
      break;
    }
    // The failing turn's hidden choices, one for each score its search saw.
    const outcomes = [...new Map((variantsAt.get(t) || []).map(w => [JSON.stringify(w.score), w.variant])).values()].slice(0, MAX_OUTCOMES);
    let moved = false;
    const firstBack = back;
    while (back >= 0 && !moved) {
      if (!redrawsLeft) { common.limits.add('redrawProbes'); break; }
      // The later turns keep the dice they settled while a die is judged, so
      // the failing turn gets as far as the line in question: an HP backtrack
      // settles them again afterwards, for the HP it moved, but judges a die
      // whose face shows only later - what a Substitute kept, which a recoil
      // off it reads - against them as they were.
      const later = Object.fromEntries(Object.entries(subs).filter(([key]) => subTurn[key] > back));
      if (hpFigure) forget(back + 1);
      const redrawFrom = eventsNow();
      const scan = trialPlan && back < firstBack && back > 8 ? { ...common, descending: true } : common;
      moved = hpFigure
        ? await redrawTurn(back, scan, subs, subTurn, sample, maxProbes, stuck, onAttacker, t, later, [], spendRedraw, toward)
        : await redrawTurn(back, scan, subs, subTurn, sample, maxProbes, null, true, t, partial?.tried, outcomes, spendRedraw);
      const kind = hpFigure ? 'redraw scans for HP' : 'redraw scans for other lines';
      count(kind);
      count(`${kind} events`, eventsNow() - redrawFrom);
      if (!moved) back--;
    }
    if (!moved) { stop = 'stuck'; break; }
    if (hpFigure ? ++backtracks > maxBacktracks : ++dieBacktracks > maxDieBacktracks) {
      stop = hpFigure ? 'backtracks' : 'dieBacktracks';
      common.limits.add(stop);
      break;
    }
    onProgress(`turn ${t}: unreachable, redrawing turn ${back}`);
    count(hpFigure ? 'rebuild backtracks over an HP figure' : 'rebuild backtracks over a die');
    for (let i = back + 1; i < variants.length; i++) { variants[i] = carried[i] || 0; spent[i] = 0; }
    const backFrom = eventsNow();
    run = await playTrial('after a backtrack');
    count('rebuild backtracks events', eventsNow() - backFrom);
    remember();
  }

  const complete = run.badTurn === null;
  if (!complete) {
    // Best effort: drive every turn regardless, so the artifact exists and the
    // divergence is visible rather than the whole run being lost.
    Object.keys(subs).forEach(key => delete subs[key]);
    Object.assign(subs, best.subs);
    best.variants.forEach((v, i) => { variants[i] = v; });
    run = stopAtMismatch ? await playTrial('the best effort at the end') :
      await playThrough({ ...common, why: 'the best effort at the end', subs, tolerant: true });
  }

  // A rebuild that stops on an HP figure can read on: from that turn, a line
  // that shows only another HP counts as the observed one, and each turn that
  // then disagrees in anything else is searched once, on a small budget, as
  // first played. What it reaches is a lookahead for the evidence (`ahead`:
  // its input log), never this rebuild's answer: it stands on HP the real
  // battle did not.
  let readOn = null;
  const hpStop = /^\|-(damage|heal|sethp)\|/.test(String(run.diffs[0]?.expected || ''));
  if (lookahead && !complete && hpStop && Date.now() < deadline) {
    // Its limits are not the rebuild's: it ran after the answer was settled.
    const kept = { subs: { ...subs }, subTurn: { ...subTurn }, variants: [...variants], limits: new Set(common.limits) };
    const from = eventsNow();
    common.lenientFrom = run.diffs[0].turn;
    common.id = ++contextCount;
    let read = run.ahead;
    if (!read || common.turnPlays?.verify) {
      const fresh = await playThrough({ ...common, why: 'reading on past HP figures', subs });
      if (read) {
        const { badTurn, diffs, inputLog, rawLog, trace } = fresh;
        if (turnPlaySignature(read) !== turnPlaySignature({ badTurn, diffs, inputLog, rawLog, trace })) {
          throw new ProbeVerificationError('VERIFY_PROBES mismatch reading past HP figures');
        }
      }
      read = fresh;
    } else {
      common.tally.plays++;
      count('lookaheads using the best-effort replay');
    }
    const searched = new Set();
    while (read.badTurn !== null && !searched.has(read.badTurn) && read.diffs[0]?.index !== -1 && Date.now() < deadline) {
      const t = read.badTurn;
      searched.add(t);
      const got = await resolveTurn(t, common, subs, subTurn, sample, LOOKAHEAD_PROBES, { why: 'a turn read past HP figures' });
      if (!got.solved) break;
      read = await playThrough({ ...common, why: 'reading on past HP figures', subs });
    }
    readOn = {
      inputLog: read.inputLog, rawLog: read.rawLog, through: read.badTurn ?? segments.length,
      ...(openSheet ? { hints: {
        subs: { ...subs }, turns: Object.fromEntries(read.trace.map(r => [r.i, r.mark])), variants: [...variants],
      } } : {}),
    };
    count('lookahead turns rebuilt past the stop', readOn.through - common.lenientFrom);
    count('lookahead rebuild events', eventsNow() - from);
    common.lenientFrom = Infinity;
    common.id = ++contextCount;
    for (const k of Object.keys(subs)) delete subs[k];
    for (const k of Object.keys(subTurn)) delete subTurn[k];
    Object.assign(subs, kept.subs);
    Object.assign(subTurn, kept.subTurn);
    kept.variants.forEach((v, i) => { variants[i] = v; });
    common.limits = kept.limits;
  }

  const [last] = run.diffs, { behind } = common;
  if (last && behind?.turn === last.turn && behind.index === last.index && (announces(behind.actual) ?
    hidesAnnouncement(last.actual, behind.actual) : !opensMoveAct(last.actual || ''))) last.behind = behind.actual;
  if (last?.index >= 0 && LEAVES.test(last.actual || '')) {
    const lines = onChannel(run.rawLog, channel), entry = switchAfter(lines, lines.indexOf(last.actual, lines.lastIndexOf(`|turn|${last.turn}`)));
    if (entry) last.entry = entry;
  }
  const reorderedSlots = complete && segments.findIndex((segment, k) => {
    // The old log never gave this order, even when the inserted
    // announcement already matches. Do not infer Speed from it.
    if (looseTurns.has(segment) && segment.some(looseStart)) return true;
    const order = delayedTurns.get(segment);
    if (!order) return false;
    if (order.unknownSpeed) return true;
    const printed = battleLines(onChannel(run.rawLog.slice(run.starts[k], run.starts[k + 1]), channel));
    return order(printed) !== observedTurns.get(segment);
  });
  const verifiedThroughTurn = complete ? segments.length - 1 : Math.max(0, (run.diffs[0]?.turn ?? 1) - 1);

  return {
    inputLog: run.inputLog,
    log: onChannel(run.rawLog, -1),
    rawLog: run.rawLog,
    starts: run.starts,
    seed: startSeed,
    pins: { subs: { ...subs }, turns: Object.fromEntries(run.trace.map(r => [r.i, r.mark])), variants: [...variants] },
    // How the choices in `variants` are numbered, by turn (`radices`).
    layouts: Object.fromEntries(variants.flatMap((v, t) => (v ? [[t, common.radices[t] || 0]] : []))),
    dice: run.trace.map(({ i, from, to, value, mark, chance, at }) => ({ i, from, to, value, mark, chance, at })),
    choices: run.choices.map(({ turn, side, choice, at }) => ({ turn, side, choice, at })),
    variantsTried: complete ? null : { turn: last?.turn ?? null, variants: variantsAt.get(last?.turn) || [],
      hidden: run.invisiblePrios?.[last?.turn] || [] },
    brokenProof: broken,
    ahead: readOn,
    partyReads: run.party,
    reseeds: reseeds.map((s, i) => (s ? { turn: i, seed: s } : null)).filter(Boolean),
    report: {
      complete,
      stop: complete ? 'complete' : stop,
      limits: [...common.limits].sort(),
      verifiedThroughTurn,
      ...(reorderedSlots > 0 && { reorderedSlots }),
      turns: segments.length - 1,
      attempts: common.tally.plays,
      backtracks,
      dieBacktracks,
      forcedDraws,
      drawsSeen: run.trace.length,
      variantsUsed: variants.filter(Boolean).length,
      reseedCount: reseeds.filter(Boolean).length,
      diffs: run.diffs,
      widths: run.widths,
      notes: [...new Set(run.notes)],
      hidden: (run.hidden || []).filter(k => k <= (run.badTurn ?? Infinity)),
      ended: run.ended,
      winner: run.winner,
    },
  };
}

/**
 * Search only dice, keeping the recorded commands by turn, with a total play limit.
 * Dice are free here, as in the exact oracle's tree: each forced value must be a
 * legal outcome of its own draw, and no single seed has to produce them all.
 * Only a complete rebuild is a witness; any other stop proves nothing.
 */
export async function reconstructRecorded({ formatid, packedTeams, observed, channel, recorded, maxAttempts }) {
  const tally = { plays: 0, limit: maxAttempts };
  const limits = new Set();
  try {
    const built = await reconstructOnce({ formatid, packedTeams, observed, channel, recorded, tally, limits, threads: 1, maxBacktracks: 2 });
    const { complete, stop, limits: reportLimits } = built.report;
    return { inputLog: complete ? built.inputLog : null, attempts: tally.plays, stop, limits: reportLimits };
  } catch (error) {
    return error === attemptLimit
      ? { inputLog: null, attempts: tally.plays, stop: `rebuild attempt limit (${maxAttempts})`, limits: [...limits].sort() }
      : { inputLog: null, attempts: tally.plays, error: error.message || String(error) };
  }
}

/**
 * Showdown keeps the rule table of a format, but works out that of one which takes back a
 * rule of another (Gen 9 OU) again for every battle. One table serves them all.
 */
export function keepRules(formatid) {
  if (String(formatid).includes('@@@')) return;
  const format = Dex.formats.get(formatid);
  format.ruleTable ||= Dex.forFormat(format).formats.getRuleTable(format);
}

/**
 * Rebuild an input log from an observed protocol log (parameters as above).
 *
 * A side whose sheet has an Illusion user can send it in disguised as any
 * teammate, and a disguise no line gives away is read as the teammate. When
 * the rebuild then fails, each earlier switch-in of that side is tried as the
 * Illusion user, one more at a time, and the reading that reproduces the
 * furthest is kept. One that reproduces no further than the plain reading is
 * not taken: a disguise nothing tells apart stays the teammate. A trial runs
 * without the exact turns and dice it was handed, which were proved under the
 * other reading. The reading kept is handed back as `forced`, to start from
 * next time.
 *
 * `cost` is what every reading tried spent, the kept one's `report` only its
 * own: `trials`, the readings rebuilt, and the sums of their `attempts`,
 * `backtracks` and `dieBacktracks` as `probes`, `backtracks` and
 * `dieBacktracks`, and `limits`, every limit any of them hit. `brokenProof`
 * is the first reading's, the only one handed the proof.
 */
export async function reconstruct(options) {
  keepRules(options.formatid);
  const from = eventsNow();
  try {
    count('rebuilds');
    const result = await reconstructAll(options);
    if ((options.trialPlan || options.snapshotHint >= 1) && options.stopAtMismatch &&
      globalThis.process?.env?.ENCOREABLE_VERIFY_PROBES && Date.now() < (options.deadline ?? Infinity)) {
      const expected = await reconstructAll({ ...options, snapshotHint: null, trialPlan: null });
      verifyTrial(result, expected, options.snapshotHint ? `turn ${options.snapshotHint} snapshot` : 'shared turn plan');
      count('trial probe snapshots verified');
    }
    return result;
  } finally {
    count('rebuilds events', eventsNow() - from);
  }
}

async function reconstructAll(options) {
  const forced = new Set(options.forced || []);
  const cost = { trials: 0, probes: 0, backtracks: 0, dieBacktracks: 0, limits: [] };
  const once = async (opts) => {
    count('rebuild trials');
    const b = await reconstructOnce(opts);
    cost.trials++;
    cost.probes += b.report.attempts;
    cost.backtracks += b.report.backtracks;
    cost.dieBacktracks += b.report.dieBacktracks;
    cost.limits = [...new Set([...cost.limits, ...b.report.limits])].sort();
    return b;
  };
  let best = await once({ ...options, forced });
  const { brokenProof: broken } = best;
  if (best.report.complete || options.fixedReadings) return { ...best, forced: [...forced], cost };
  const lines = options.observed.filter(l => typeof l === 'string');
  const sheets = sheetsOf(options.formatid, options.packedTeams, options.channel ?? -1, options.guessed);
  const analysis = analyseIllusion(lines, sheets);
  const stays = analysis.open;
  const further = (a, b) => {
    const at = r => [r.report.diffs[0]?.turn ?? Infinity, r.report.diffs[0]?.index ?? Infinity];
    const [x, y] = [at(a), at(b)];
    return a.report.complete !== b.report.complete ? a.report.complete : x[0] !== y[0] ? x[0] > y[0] : x[1] > y[1];
  };
  let moved = true;
  while (moved && !best.report.complete) {
    moved = false;
    const baseValid = analysis.valid(forced);
    const failing = (best.report.diffs[0]?.turn ?? Infinity);
    let bestTrial = null;
    let bestAt = null;
    for (const { at, turn } of stays) {
      if (forced.has(at) || (options.throughTurn != null && turn > options.throughTurn) || (baseValid && turn > failing)) continue;
      const nextForced = new Set([...forced, at]);
      if (!analysis.canExtend(nextForced)) continue;
      const tried = await once({ ...options, exact: null, pins: null, forced: nextForced });
      if (further(tried, bestTrial || best)) {
        bestTrial = tried;
        bestAt = at;
        if (tried.report.complete) break;
      }
    }
    if (bestTrial) {
      best = bestTrial;
      forced.add(bestAt);
      moved = true;
    }
  }
  return { ...best, forced: [...forced], cost, brokenProof: broken };
}

/**
 * The unsettled switch-ins of a log that could be an Illusion user in disguise,
 * with `.valid(ats)` and `.canExtend(ats)` checking structural consistency.
 */
export function disguisableStays(formatid, packedTeams, channel, observed, guessed = null) {
  const lines = observed.filter(l => typeof l === 'string');
  const analysis = analyseIllusion(lines, sheetsOf(formatid, packedTeams, channel, guessed));
  const out = analysis.open.map(({ at, turn }) => ({ at, turn }));
  Object.defineProperties(out, {
    valid: { value: analysis.valid },
    canExtend: { value: analysis.canExtend },
  });
  return out;
}

/** Those switch-ins nothing settles, as `{ at, turn, side, name }`. */
export function unsettledDisguises(formatid, packedTeams, channel, observed, guessed = null) {
  const lines = observed.filter(l => typeof l === 'string');
  return analyseIllusion(lines, sheetsOf(formatid, packedTeams, channel, guessed)).open;
}

/** Both teams as set objects, the shape a `.log.json` carries them in. */
export function unpackTeams(packedTeams) {
  return packedTeams.map(t => Teams.unpack(t));
}

if (!isMainThread && workerData?.role === PROBE_ROLE) serveProbes();
