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
 *   4. a turn that no choice and no die here makes print what was observed ends
 *      the trial. What to change then, in the teams or earlier, is the matter of
 *      the search that asked for it (`inference/replay-search.mjs`).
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

import { createRequire } from 'module';

import { announcedMove, battleLines, beatUpOff, CALLED_BACK, curedInOrder, firstDivergence, heldBefore, heldHit, illusionStays, permutations, publishedAbilities, unmaskIllusion } from './protocol.mjs';
import { expandedFormat } from './formats.mjs';
import { install, traceOn, markDraws, atLine } from './rng-control.mjs';
import { count, eventsNow } from './inference/census.mjs';
import { shownAbilities } from './inference/usage.mjs';
import { broughtForward, hpAt, poweredBase, trainingFor } from './replay-teams.mjs';
import { delayedOrder, delayedTarget } from './older-logs.mjs';
import { BENCHED_NAME, printAsBefore } from './historical-printing.mjs';
import { beforeStart, holdTo, shownAt } from './hold.mjs';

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
 * moves it, so the charge turn keeps its other targets as variants.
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

function unmaskWithSheet(lines, sheets, forced) {
  if (!sheets) return unmaskIllusion(lines, null, forced);
  const fullForced = new Map(Array.from(forced || [], at => [at]));
  for (const side of ['p1', 'p2']) {
    const sheet = sheets[side];
    if (!sheet?.members.some(m => m.illusion)) continue;
    for (const [at, as] of trialDisguises(lines, sheets, side)) fullForced.set(at, as);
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
    // Where the one of this name stands.
    named(name) {
      const parts = name.split(','), from = parts.indexOf('') + 1, left = members.slice();
      let index = 0;
      for (const one of parts.slice(from, parts.indexOf('', from))) {
        const at = left.indexOf(Number(one));
        if (at < 0) return -1;
        left.splice(at, 1);
        index += at * ways[left.length];
      }
      return left.length ? -1 : index;
    },
  };
}

const orderName = x => `${[...x.chosen, '', ...x.back, '', ...x.ends]}`;

// In a historical trial a bench cure can still name the last disguise.
// Only use a unique status match to order the party. Compare the original lines.
function benchCures(unmasked, lines) {
  const out = unmasked.slice();
  const shown = new Map(), ill = new Map();
  for (const [i, line] of out.entries()) {
    const [, kind, who, what, hp] = String(line).split('|'), [, side, slot, name] = /^(p[1-4])([a-d]?): (.+)$/.exec(who) || [];
    if (!side) continue;
    let mon = `${side}: ${name}`;
    if (kind === '-curestatus' && !slot && !ill.has(mon)) {
      const possible = [...ill.keys()].filter(one => one.startsWith(side) && shown.get(one) === name && ill.get(one) === what);
      if (possible.length === 1) {
        mon = possible[0];
        out[i] = line.replace(who, () => mon);
      }
    }
    const enters = kind === 'switch' || kind === 'drag', token = enters ? hp : /^-(?:damage|heal|sethp)$/.test(kind) ? what : '';
    if (enters) shown.set(mon, String(lines[i]).split('|')[2].slice(5));
    if (kind === '-status') ill.set(mon, what);
    if (token) {
      const status = token.split(' ')[1];
      if (status && status !== 'fnt') ill.set(mon, status);
      else ill.delete(mon);
    }
    if (kind === '-curestatus' || kind === 'faint') ill.delete(mon);
  }
  return out;
}

// The orders a side's bench can stand in, the likeliest first.
function previewOrders(bench, team, leads, sideId, state, beatUps) {
  const duplicate = new Set(bench).size < bench.length;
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
    return { options: benchOrders(known, need ? pool : []), front };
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
  // The hits of a Beat Up tell it too, each as strong as the one it goes by.
  const hits = options.length > 1 && partyHits && beatUps();
  let off;
  if (hits) {
    const { strengths, scale, screen } = hits;
    off = new Map(options.map(opt => {
      const order = [...front, ...opt.back, ...opt.ends];
      const profile = { measured: [], bounded: [] };
      const score = beatUpOff(order.map(at => bench[at]), order.map(at => strengths[at]), state.unmaskedLines, sideId, scale, screen, profile);
      return [opt, { score, measured: profile.measured.join(), all: `${profile.measured}|${profile.bounded}` }];
    }));
    options.sort((a, b) => off.get(a).score - off.get(b).score);
  }
  // So does a cure of the whole team, which names them in the order they stand in. Nothing in that is an estimate.
  if (options.length > 1 && cures) {
    const fits = opt => curedInOrder([...front, ...opt.back, ...opt.ends].map(at => bench[at]), state.unmaskedLines, sideId);
    options.sort((a, b) => Number(fits(b)) - Number(fits(a)));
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
  if (!hits) return { options, front };
  // A single measured hit gives every order the same score. Try each
  // sequence of strengths it could have read, then vary the hidden
  // hits (a substitute or a knockout). Keep all orders available.
  const next = new Set();
  for (const key of ['measured', 'all']) {
    const seen = new Set();
    for (const opt of options) {
      if (next.size === 12) break;
      const signature = off.get(opt)[key];
      if (seen.has(signature)) continue;
      seen.add(signature);
      next.add(orderName(opt));
    }
  }
  return { options, front, next: [`${state.guard}|${sideId}`, [...next]] };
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
    // The same in every play of a trial.
    const { options, front } = state.orders[sideId] ||= previewOrders(bench, request.side.pokemon, side.active.length, sideId, state, () => {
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
    const { back, chosen, ends } = options.length > 1 ? state.pick(options, orderName, true, sideId) : options.at(0);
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
      const shown = action?.recovered;
      const loc = shown && action.target ? targetLoc(side, action.target) : null;
      const hint = plan.hints?.[sideId][i] || order[at]?.tried;
      const named = order[at]?.chosen && slot.moves.some(m => m.id === hint && !m.disabled);
      const crystal = !action && !transform && slot.canZMove;
      const fitting = id => {
        const [lo, hi, prio] = priorityRange(battle, sideId, i, id, plan);
        return { prio, miss: hi < minPrio ? minPrio - hi : lo > maxPrio ? lo - maxPrio : 0 };
      };
      const usable = slot.moves
        .map((m, j) => {
          // A powered choice can be offered even when its ordinary
          // slot is disabled. Being knocked out hides it completely.
          const powered = m.disabled && crystal?.[j];
          const { prio, miss } = fitting(powered ? toID(powered.move) : m.id);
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
      // A Z-Crystal can take from a move the priority that puts it too early.
      if (crystal && !named && usable.every(m => m.miss)) {
        const powered = usable.filter(m => !m.powered && crystal[m.j] && !fitting(toID(crystal[m.j].move)).miss);
        usable.unshift(...powered.map(m => ({ ...m, powered: crystal[m.j] })));
      }
      const options = [];
      for (const m of usable) {
        const mode = m.powered ? ' zmove' : transform;
        for (const suffix of targetOptions(side, i, m.powered?.target || m.target, loc)) {
          options.push({ id: `${m.id}${suffix}${mode}`, str: `move ${m.j + 1}${suffix}${mode}` });
        }
      }
      if (!options.length) return 'pass';
      return state.pick(options, x => x.id, true, ownKey).str;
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
    // Several moves can become the same Z-Move, and the replay names only that.
    if (matches.length > 1) state.invisible = true;
    const which = `${sideId}:${i}:move`, at = matches.length > 1 ? state.pick(matches, j => slot.moves[j]?.id, true, which) : matches[0] ?? -1;
    for (const j of matches) if (j !== at) (state.alike ||= []).push({ [`${state.guard}|${which}`]: slot.moves[j]?.id });
    // Imprison disables a foe's moves without telling its player: the request
    // still offers them, and choosing one makes the Pokemon Struggle.
    // The choice is read before it is turned into Struggle, so a move that
    // takes a target is written with one.
    if (at < 0 && action.moveid === 'struggle' && slot.moves.length) {
      (state.unspent ||= []).push(actor.fullname);
      return `move 1${targetOptions(side, i, slot.moves[0].target)[0]}${transform}`;
    }
    if (at < 0) {
      // The simulator is not offering the move the log says was used. That is a
      // real divergence, not something to paper over.
      if (actor) (state.disabled ||= []).push(actor);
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
      const extra = suffix => side.foe.active[Number(suffix) - 1]?.getAbility().onDeductPP;
      const unseen = (!action.target || guess) && options.length > 1, dear = unseen && options.find(s => Number(s) > 0 && extra(s));
      if (dear && extra(options[0])) {
        const free = options.findIndex(s => Number(s) > 0 && !extra(s));
        if (free > 0) options.unshift(...options.splice(free, 1));
      }
      if (action.redirected && options[0] === ` ${loc > 0 ? '+' : ''}${loc}`) options.push(options.shift());
      // A fainted target can lose the letter of its position but
      // still name the ally's side. Prefer a legal choice on that side.
      if (loc === null && action.target && identSide(action.target) === sideId) {
        options.sort((a, b) => Number(b.startsWith(' -')) - Number(a.startsWith(' -')));
      }
      suffix = state.pick(options, s => s, false, `${sideId}:${i}`);
      // The one that costs more, for a replay that shows later that the PP ran out.
      if (dear && !extra(suffix) && !state.open.at(-1).digit) (state.cheap ||= []).push({ of: actor.fullname, pick: { [`${state.guard}|${sideId}:${i}`]: dear } });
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

/** How many other ways to fill in what a turn does not show are tried at once, each with one choice changed. */
const MOST_CHOICES = 96;

/** A damage roll has sixteen faces; face 0 is full damage. */
export const ROLLS = 16;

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
  for (const { i, from, to, value, mark, at, chance, chanceNum, noop } of trace || []) {
    if (mark !== seg || from < 0) continue;
    const lo = to < 0 ? 0 : from;
    const hi = (to < 0 ? from : to) - 1;
    if (hi <= lo) continue;
    rows.push({ i, lo, hi, value, at, chance: !!chance, chanceNum: chanceNum ?? null, noop: !!noop });
  }
  return rows;
}

/**
 * The faces worth trying for one draw.
 *
 * Accuracy, a critical hit and every other chance are `random(d) < n` (`sim/prng.ts:116`), so the
 * other side of the line is one face. A small range is tried in full: a damage roll, a number of hits,
 * a length of sleep, the order of a speed tie. A wide one that is no chance is cut into bands by what
 * reads it (Effect Spore's sleep, paralysis or poison out of a hundred), so it is tried at eighths.
 *
 * One that `steer` has read off the replay is tried at the faces that print it: for a damage roll
 * one for each HP it could leave.
 */
function facesOf(draw, steer = null) {
  const { i, lo, hi, value, chance, chanceNum, noop } = draw, read = steer?.get(i), span = hi - lo + 1;
  if (noop) return [];
  if (read?.suggestion) return [...new Set([...read.reps, ...facesOf(draw)])];
  if (read) return read.reps;
  if (chanceNum !== null && lo === 0) return chanceNum <= 0 || chanceNum >= span ? [] : [value < chanceNum ? hi : lo];
  const faces = span <= ROLLS ? Array.from({ length: span }, (_, k) => lo + k)
    : [...new Set([lo, hi, ...(chance ? [] : Array.from({ length: 7 }, (_, k) => lo + Math.round((span - 1) * (k + 1) / 8)))])];
  return faces.filter(v => v !== value);
}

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

// The observed turn stays what it is over every rebuild.
const abilityTurns = new WeakMap(), observedTurns = new WeakMap(), delayedTurns = new WeakMap(), looseTurns = new WeakSet();

/**
 * A turn as the observed log has it (`wantHard`) and as the rebuilt one printed
 * it (`gotHard`), on the lines the comparison is made on. The pre-turn allowlist
 * only applies before turn 1.
 */
function compareTurn({ segments, channel }, k, slice) {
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
  const gotHard = hard(onChannel(slice, channel));
  wantHard = delayedTurns.get(seen)?.(gotHard) ?? wantHard;
  if (looseTurns.has(seen)) wantHard = placeInsertions(wantHard, gotHard);
  return { wantHard, gotHard };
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
function steerDice(battle, { at, turn, compare, channel, out }) {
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
    // flipped yet differs only in that slot while it is in flight. `[still]` takes
    // the target out of the line.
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
        const unmoved = head.split('|', 4).join('|') + '||[still]';
        if (head === wantHard[i] || (i === moving && (String(wantHard[i]).startsWith(`${head}|`) || wantHard[i] === unmoved))) continue;
      }
      return null;
    }
    let end = gotHard.length;
    while (end < wantHard.length && !ACTION_START.has(wantHard[end].split('|')[1])) end++;
    return { wantHard, exactUpTo, from: gotHard.length, end };
  }

  // Two actions that only a draw puts in order were drawn in the order they show. Every sort
  // of the queue draws again, so what an earlier one said of them no longer counts.
  const { speedSort } = battle, ordered = new Map();
  battle.speedSort = function (list, ...by) {
    const from = st.draws;
    speedSort.call(this, list, ...by);
    if (list !== this.queue.list || at.k !== turn || st.dry || st.draws === from) return;
    for (const x of list) { out.delete(ordered.get(x)); ordered.delete(x); }
    const now = standing(), lines = now?.wantHard.slice(now.from), faces = new Map(st.trace.slice(-(st.draws - from)).map(d => [d.i, d.value]));
    for (let s = 0, end = 1, i = from; now && s < list.length; i += end - s - 1, s = end++) {
      while (end < list.length && !this.comparePriority(list[s], list[end])) end++;
      const group = list.slice(s, end), shown = new Map(group.map(x => [x, shownAt(this.dex, x, lines)])), shows = x => shown.get(x) < Infinity;
      const first = group.filter(shows).sort((a, b) => shown.get(a) - shown.get(b)), want = group.map(x => (shows(x) ? first.shift() : x));
      // The shuffle puts one after another in its place, so undone it gives the order it began with.
      for (let k = group.length - 2; k >= 0; k--) { const face = faces.get(i + k) - s; [group[k], group[face]] = [group[face], group[k]]; }
      for (let k = 0; k < group.length - 1; k++) {
        const face = group.indexOf(want[k]);
        if (face + s !== faces.get(i + k)) {
          out.set(i + k, { reps: [face + s], groups: new Map(), wrong: true, shifts: true });
          ordered.set(want[k], i + k);
        }
        [group[k], group[face]] = [group[face], group[k]];
      }
    }
  };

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
      } else if (at.k === turn && (battle.event?.id === 'StallMove' || battle.event?.id === 'Restart')) {
        // Whether another Protect in a row holds shows in the line behind the move. One that holds and has nobody to
        // change places with (Ally Switch) fails after it, and says by what.
        const i = st.draws, now = standing(), held = now && now.wantHard[now.from] !== `|-fail|${battle.event.target}`;
        const result = origChance.call(this, n, d), entry = now && chanceEntry({ i, n, d }, held);
        if (entry) out.set(i, entry);
        return result;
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
function takeSnapshot(battle, { k, subs, variants, logAt, starts, gear, open, notes, hidden, alike, cheap }) {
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
    gear: gear.slice(0, k),
    open: open.slice(0, k),
    notes: notes.slice(),
    hidden: hidden.slice(),
    alike: alike.slice(),
    cheap: cheap.slice(),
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
    for (let k = 0; k < at; k++) if ((common.variants[k] || 0) !== snap.variants[k]) return false;
    return sameDice(snap, subs);
  };
  // Where none fits at the turn, the latest earlier turn's that does, so the play
  // goes over the few turns between instead of the whole battle.
  for (let at = t; at >= 1; at--) {
    const snap = common.snaps.get(at)?.find(snap => usable(snap, at));
    if (snap) { count(at === t ? 'snapshots used' : 'snapshots from an earlier turn used'); return snap; }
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

/**
 * Replay the whole battle under a given set of per-turn seeds.
 *
 * Stops at the first turn whose emitted lines disagree with the observed ones.
 * With `steer`, that turn's damage, crit and accuracy dice
 * are read off the observed turn as they are thrown (`steerDice`).
 *
 * A run that stops at turn `t` takes a snapshot of the battle when turn `t`
 * begins, and a later run that stops there under the same earlier choices and
 * pins starts from it (`from`). Such a run replays one turn instead of all of
 * them. It carries the snapshot's recipe, not its own, so it has no input log:
 * only a run from turn 0 produces one.
 *
 * `tally.plays` counts the run.
 */
async function playThrough(options) {
  const kind = options.from ? 'plays from a turn'
    : `plays from the start, ${options.stopAt === undefined ? `through every turn, ${options.why || 'other'}` : options.stopAt === 0 ? 'through the first turn' : 'to a later turn'}`;
  const before = eventsNow();
  try {
    return await playThroughOnce(options);
  } finally {
    count(kind);
    count(`${kind} events`, eventsNow() - before);
  }
}

async function playThroughOnce({ header, segments, plans, reseeds, variants, subs, channel, state0, dex, stopAt, steer = null, snaps = null, from = null, tally, guessed = null, hold = false, picks = null }) {
  tally.plays++;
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
  if (!from) {
    const recordInput = battle.inputLog.push;
    battle.inputLog.push = function (line, ...rest) {
      const m = /^>(p[1-4]) (.*)$/.exec(String(line));
      const raw = m && written[m[1]];
      const fixed = raw && (raw === 'default' || /\bmove struggle\b/.test(m[2]) && !/\bstruggle\b/.test(raw)) ? `>${m[1]} ${raw}` : line;
      return recordInput.call(this, fixed, ...rest);
    };
  }
  const trace = traceOn(battle);
  // Each draw also records how long the log was when it was thrown: a die
  // cannot change a line written before it.
  const push = trace.push;
  trace.push = row => push.call(trace, {
    ...row, at: battle.log.length,
    shuffle: !!battle.__rng?.shuffle,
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

  const compare = (k, slice) => compareTurn({ segments, channel }, k, slice);
  const at = { k: 0, logAt: 0 };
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
  if (steered) steerDice(battle, { at, turn: steer, compare, channel, out: steered });
  const holding = () => holdTo(battle, () => { const { wantHard: want, gotHard: got } = compare(at.k, battle.log.slice(at.logAt)); return { want, got }; }, channel);
  if (hold && from) holding();
  else if (hold) beforeStart(battle, holding);
  if (!from) await stream.write(header.slice(1).join('\n'));

  const notes = from ? from.notes.slice() : [];
  // The turns where a choice the replay never showed was substituted.
  const hidden = from ? from.hidden.slice() : [];
  // The other choices, each by its turn, for which the replay would show the same.
  const alike = from ? from.alike.slice() : [];
  // The uses of a move whose target nothing shows, each taken for the one that costs less PP.
  const cheap = from ? from.cheap.slice() : [];
  // Each choice written, with how long the log was when it was: like a die, a
  // choice cannot change a line written before it.
  const choices = [];
  const diffs = [];
  const open = from ? from.open.slice() : [];
  const starts = from ? from.starts.slice() : [];
  // What each holds as a turn begins. Showdown can say nothing where that changes hands (a Sticky Barb).
  const gear = from ? from.gear.slice() : [];
  const picked = [], plain = [];
  let badTurn = null;
  let logAt = from ? from.logAt : 0;

  for (let k = from ? from.turn : 0; k < segments.length; k++) {
    if (snaps && (!from || k > from.turn) && k === stopAt && k >= 1) {
      const snap = takeSnapshot(battle, { k, subs, variants, logAt, starts, gear, open, notes, hidden, alike, cheap });
      if (snap) {
        if (roster || battle.sides.some(side => side.pokemon.length !== side.team.length)) {
          snap.roster = battle.sides.map(side => side.pokemon.map(p => slotOf(side, p)));
        }
        keepSnapshot(snaps, k, snap);
      }
    }
    markDraws(battle, k);
    at.k = k;
    at.logAt = logAt;
    starts[k] = logAt;
    gear[k] = Object.fromEntries(battle.sides.flatMap(side => side.pokemon.map(p => [p.fullname, p.item])));
    if (k >= 1 && reseeds[k]) await sendLine(`>reseed ${reseeds[k]}`);

    // `variant` is a mixed-radix counter over all that the replay leaves open in the turn: each
    // choice reads one digit of it, in the order they come up.
    const variant = variants?.[k] || 0;
    const state = {
      reveal: state0.reveal,
      sizes: state0.sizes,
      disguises: state0.disguises,
      sheets: state0.sheets,
      rawLines: state0.rawLines,
      unmaskedLines: state0.unmaskedLines,
      orders: state0.orders ||= {},
      forced: { p1: [...plans[k].forced.p1], p2: [...plans[k].forced.p2] },
      unsatisfied: null,
      selfSwitchLast: selfSwitchLast(dex),
      open: [],
      guard: 0,
      // One of these for what the replay leaves open. What an earlier trial found goes first, by its
      // name: another set can change their order, and then a number would mean another one. `plain`
      // is the number of what was chosen where none goes first.
      place: 1,
      pick(options, nameOf, hidden, key) {
        const which = `${this.guard}|${key}`, told = picks?.[k]?.[which], { length } = options;
        const known = told === undefined ? -1 : options.named ? options.named(told) : options.findIndex(x => `${nameOf(x)} `.startsWith(`${told} `) || told[0] === ' ' && nameOf(x).endsWith(told));
        const digit = length > 1 ? Math.floor(variant / this.place) % length : 0, at = digit > known ? digit : digit ? digit - 1 : known;
        const one = options.at(at);
        if (known >= 0 || at) (picked[k] ??= {})[which] = nameOf(one);
        plain[k] = (plain[k] || 0) + this.place * at;
        if (length > 1) this.open.push({ place: this.place, length, digit, hidden });
        this.place *= length;
        return one;
      },
    };

    // Drive this turn until the simulator moves past it. A battle that ended
    // without a Pokemon deciding it ends here once everything before its
    // `|win|` has been printed.
    const ending = k === segments.length - 1 ? forcedEnding(segments[k], battle.sides) : null;
    state.closing = k === segments.length - 1 && /^\|(?:win\||tie)/.test(battleLines(segments[k]).at(-1));
    // One saved before it was over says no more than what it had printed by then: nothing is chosen after that.
    const unended = k === segments.length - 1 && k > 0 && !state.closing;
    let guard = 0;
    while (!battle.ended) {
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
        state.accepted = waiting.reduce((n, side) => n + side.choice.actions.length, 0);
        break;
      }
      if (state.unsatisfied) break;
    }

    open[k] = state.open;
    if (state.invisible && !hidden.includes(k)) hidden.push(k);
    for (const pick of state.alike || []) alike.push({ [k]: pick });
    for (const use of state.cheap || []) cheap.push({ turn: k, ...use });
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
    const finished = !found && k === segments.length - 1;
    // `cap` marks a turn our own guard gave up on, which no refusal decided.
    const diff = state.unsatisfied && !finished
      ? (early || { index: -1, prefix: gotHard.length, expected: state.unsatisfied, actual: '',
        ...(state.refused?.length ? { refused: state.refused, accepted: state.accepted, locked: state.locked } : {}), ...(state.cap ? { cap: state.cap } : {}) }) : found;

    if (diff) {
      const describe = (diff, lines) => {
        if (state.unspent) diff.unspent = state.unspent;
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
      diffs.push(describe(diff, gotHard));
      badTurn = k;
      break;
    }
    if (stopAt !== undefined && k >= stopAt) break;
  }

  const result = {
    badTurn,
    diffs,
    open,
    starts,
    gear,
    notes,
    hidden,
    alike,
    cheap,
    picked,
    plain,
    trace,
    choices,
    steer: steered,
    inputLog: from ? null : [...battle.inputLog],
    rawLog: [...battle.log],
    turn: battle.turn,
    ended: battle.ended,
    winner: battle.winner || null,
  };

  if (stream) {
    stream.destroy?.();
    await Promise.race([drain, Promise.resolve()]);
  }
  return result;
}

/** A run up to turn `t`, from that turn's snapshot when one fits. */
const runTo = (common, subs, t, steer = null) => playThrough({ ...common, subs, stopAt: t, steer, from: snapshotFor(common, subs, t) });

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
  // One that fails names no target, and can still have been aimed right. One that names another was not.
  if (sameMoveHead(wantText, gotText) && want[4] && got[4] && want[4] !== got[4]) shared = fields - 1;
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
 * Where in the log a play that went wrong on turn `t` had finished the line it went wrong on. A die
 * thrown after that cannot change the line, so only the earlier ones are worth trying. A move line is
 * amended as the move plays (`[miss]`, `[still]`, another target), so one that names the right user
 * and move stays open until the next one.
 */
function stopsAt(common, run, t) {
  const [diff] = run.diffs, start = run.starts?.[t];
  if (run.badTurn !== t || !diff || diff.index < 0 || start === undefined) return Infinity;
  const { wantHard, gotHard } = compareTurn(common, t, run.rawLog.slice(start)), line = gotHard[diff.index] || '';
  const last = line.startsWith('|-anim|') || sameMoveHead(line, wantHard[diff.index]) ? lastEdit(gotHard, wantHard, diff.index) : diff.index;
  if (last >= gotHard.length) return Infinity;
  let lo = start, hi = run.rawLog.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (compareTurn(common, t, run.rawLog.slice(start, mid)).gotHard.length > last) hi = mid; else lo = mid + 1;
  }
  return lo;
}

const outranks = (a, b) => (a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2]);

/**
 * Settle the turn `t` that `run` went wrong on: the choices the replay does not show, unless they
 * are to stay (`choosing`), and the dice.
 *
 * `steerDice` reads off the replay what most dice of the turn have to show, and those that show
 * something else are put right at once. Where that is not the end of the turn, every other choice is
 * played like that, and the one that gets furthest is kept: the move of a Pokemon that flinched or
 * fainted sorts where the replay has it or does not. Then each die is tried alone, and two changes
 * together: another choice or another face of a die, and a die looked for in the play that gives. A
 * flinch can hide the paralysis behind it, a hit can need the one before it to leave other HP, and a
 * move only shows where it sorts once a flinch stops it. The first change that prints more of the
 * turn is kept, and the search goes on from there, for at most `budget` plays.
 *
 * `subs` is the answer so far, by the place of each die in the battle, and is added to. The rolls for
 * a Quick Claw that decide who goes first on this turn were thrown before it, and count as its own.
 */
async function settleTurn(t, run, choosing, common, subs, subTurn, sample, budget) {
  const { variants } = common, early = drawsOf(run.trace.map(d => ({ ...d, mark: d.claw })), t);
  // The plays made under the choice that is kept, by die and face.
  const seen = new Map();
  let plays = 0;
  const late = () => Date.now() >= common.deadline, spent = () => plays >= budget || late();
  // No die makes the simulator take a choice that it refused.
  const passed = ({ score }) => score[0] === Infinity, refused = ({ score }) => score[0] < 0 || score[1] === -1;
  const play = async (dice, steer = null, choice = variants[t]) => {
    plays++;
    const kept = variants[t];
    variants[t] = choice;
    try {
      return await runTo(common, { ...subs, ...dice }, t, steer);
    } finally {
      variants[t] = kept;
    }
  };
  const open = (run) => {
    const end = stopsAt(common, run, t), wrong = d => !!run.steer.get(d.i)?.wrong;
    const dice = [...early, ...drawsOf(run.trace, t).filter(d => d.at < end)];
    // Those the replay shows to be wrong come first, and those settled before come last.
    return [...dice.filter(wrong), ...dice.filter(d => !wrong(d) && !(d.i in subs)), ...dice.filter(d => !wrong(d) && d.i in subs)];
  };
  // The turn with one of its choices changed, in every way: those that nothing showed first, and
  // the likelier of each before the rest of any.
  const others = (run, variant) => {
    const out = [], left = choosing ? run.open[t].toSorted((a, b) => Number(!!b.hidden) - Number(!!a.hidden)) : [];
    for (let n = 1; left.some(x => n < x.length); n++) for (const { place, length, digit } of left) {
      if (n < length && out.push(variant + ((digit + n) % length - digit) * place) === MOST_CHOICES) return out;
    }
    return out;
  };
  // Rolls that leave the same HP play out alike, and each counts where one is picked.
  const alike = (run, i, v) => run.steer.get(i)?.groups.get(v) || [v];
  const pick = faces => faces[sample.pick(faces.length)];

  // The dice that the replay shows to be wrong, as they have to be.
  const putRight = now => {
    const told = d => now.steer.get(d.i);
    // A hit put in or taken out moves the dice behind it, so those wait.
    const wrong = open(now).filter(d => told(d)?.wrong && told(d).reps.length), shift = wrong.find(d => told(d).shifts);
    const fixes = shift ? wrong.filter(d => d.i <= shift.i || told(shift).accuracy && told(d).accuracy) : wrong;
    return Object.fromEntries(fixes.map(d => [d.i, pick(told(d).reps.flatMap(v => alike(now, d.i, v)))]));
  };

  // What the other choices came to, until anything else changes.
  let tried = [];
  async function further(now, score) {
    const dice = open(now), ways = [];
    // What gets more of the line right is kept where nothing prints more of the turn, such as the
    // order of two effects behind a wrong HP figure: it tells what the figure is about.
    let near = { score };
    const passes = (way, got) => {
      if (outranks(got, near.score)) near = { ...way, score: got };
      return got[0] > score[0];
    };
    for (const d of dice) {
      let best = score[0], faces = [];
      for (const v of facesOf(d, now.steer)) {
        const key = `${d.i}=${v}`;
        if (!seen.has(key)) {
          if (spent()) break;
          const run = await play({ [d.i]: v });
          seen.set(key, { run, score: scoreOf(run, t) });
        }
        const got = seen.get(key).score, way = { dice: { [d.i]: v }, after: d.i, score: got };
        if (got[0] > best) { best = got[0]; faces = []; }
        if (passes(way, got) && got[0] === best) faces.push(...alike(now, d.i, v));
        ways.push(way);
      }
      if (faces.length) return { dice: { [d.i]: pick(faces) } };
    }
    ways.sort((a, b) => (outranks(b.score, a.score) ? 1 : outranks(a.score, b.score) ? -1 : 0));
    const hp = HP_FIELD[String(now.diffs[0].expected).split('|')[1]] === 3;
    for (const way of [...tried.length ? tried : others(now, variants[t]).map(choice => ({ choice })), ...ways]) {
      if (spent()) break;
      const first = way.run || await play(way.dice, t, way.choice);
      if (passes(way, scoreOf(first, t))) return way;
      for (const d of open(first)) {
        // A damage roll the replay says nothing of is no way out of a line that shows no HP.
        if (d.i <= way.after || !hp && !first.steer.has(d.i) && !d.chance && d.hi - d.lo + 1 === ROLLS) continue;
        for (const v of facesOf(d, first.steer)) {
          if (spent()) break;
          const both = { ...way, dice: { ...way.dice, [d.i]: pick(alike(first, d.i, v)) } };
          if (passes(both, scoreOf(await play({ ...way.dice, [d.i]: v }, null, way.choice), t))) return both;
        }
      }
    }
    return near.score === score ? null : near;
  }

  // One choice, with its dice put right until none is left to. The number of hits alone need not
  // print more: the dice behind it wait for it. One of two can even print less of the line (a drop
  // that the one target has to be spared and the other not).
  const straight = async (choice, dice = {}) => {
    for (let best = null; ;) {
      const run = await play(dice, t, choice), now = { run, score: scoreOf(run, t), choice, dice };
      if (best?.score[0] > now.score[0]) return best;
      if (!best || !outranks(best.score, now.score)) best = now;
      const fixes = passed(now) || refused(now) || late() ? {} : putRight(run);
      if (Object.keys(fixes).every(i => i in dice)) return best;
      dice = { ...dice, ...fixes };
    }
  };
  const keep = ({ dice = {}, choice }) => {
    for (const [i, v] of Object.entries(dice)) { subs[i] = v; subTurn[i] = t; }
    if (choice !== undefined && choice !== variants[t]) { variants[t] = choice; seen.clear(); }
    // A play is not made again while every die changed since was thrown after the line it stopped on.
    for (const [key, rec] of seen) {
      rec.stops ??= stopsAt(common, rec.run, t);
      rec.thrown ??= new Map([...early, ...rec.run.trace].map(d => [String(d.i), d.at]));
      if (Object.keys(dice).some(i => rec.thrown.get(i) < rec.stops)) seen.delete(key);
    }
  };
  const walked = new Set();
  let now = await straight(variants[t]);
  for (;;) {
    keep(now);
    if (passed(now)) break;
    // The dice before the line that a choice stops on are right under every other one. What a team
    // shows of itself before anything is chosen goes by none.
    if (!walked.has(now.choice) && !/^\|poke\|/.test(now.run.diffs[0].expected)) {
      walked.add(now.choice);
      tried = [];
      const kept = now, before = plays;
      for (const choice of others(now.run, now.choice)) {
        if (passed(now) || late()) break;
        const other = await straight(choice, kept.dice);
        tried.push(other);
        if (outranks(other.score, now.score)) now = other;
      }
      plays = before;
      // Another one can have to change with it.
      if (now !== kept) continue;
    }
    if (refused(now) || spent()) break;
    const found = await further(now.run, now.score);
    if (!found) break;
    keep(found);
    tried = [];
    now = await straight(variants[t]);
  }
  count('turns searched');
  count('plays to settle a turn', plays);
}

// -------------------------------------------------------------------- the API

function readTurns({ formatid, packedTeams, channel, guessed, forced, observed, dex }) {
  const lines = publishedMoves(observed.filter(l => typeof l === 'string'));
  const segments = splitTurns(lines);
  // A delayed miss can annotate the preceding turn's last move.
  // Compare each turn as it was printed at that request. The miss
  // itself is still required when the delayed attack lands.
  if (dex.gen === 3 && lines.some(line => line.startsWith('|-miss|'))) {
    let last;
    for (const segment of segments) for (const [i, line] of segment.entries()) {
      if (/^\|(?:move|-anim)\|/.test(line)) last = { segment, i };
      if (!last || last.segment === segment || !line.startsWith('|-miss|')) continue;
      const target = delayedTarget(segment[i - 1]);
      if (target && target === line.split('|')[3]) {
        last.segment[last.i] = last.segment[last.i].replace(/\|\[miss\]$/, '');
      }
    }
  }
  if (segments.length < 2) throw new Error('observed log has no complete turn');

  // Who was really sent in, and who really acted, is planned from the log with
  // every Illusion seen through; the turns are still compared as shown.
  const sheets = sheetsOf(formatid, packedTeams, channel, guessed);
  const unmasked = unmaskWithSheet(lines, sheets, forced);
  const plans = splitTurns(unmasked.lines).map(s => planSegment(s, dex, expandedFormat(formatid)));
  // A random replacement can draw either teammate and print the
  // same entrance. Retry that draw on its own turn. A trial
  // follows its proposed identities, including earlier draws
  // that put the wrong teammate last for a later disguise. Without
  // any, require only the replacements the log settles.
  const planned = Object.values(unmasked.disguises).some(names => names.length);
  if (lines.some(l => l.startsWith('|drag|')) && (planned || lines.some(l => l.startsWith('|replace|')))) {
    const revealed = splitTurns(planned ? unmasked.lines : unmaskIllusion(lines).lines);
    for (const [k, turn] of segments.entries()) for (const [i, line] of turn.entries()) {
      if (!line.startsWith('|drag|')) continue;
      const slot = line.split('|')[2].slice(0, 3);
      if (revealed[k][i] === line && !(planned && unmasked.disguises[identSide(slot)]?.length)) continue;
      if (leftSlot(turn, i, slot)) continue;
      (plans[k].dragged ||= []).push({ slot, actor: revealed[k][i].split('|')[2], line });
    }
  }
  recoverChargeTargets(plans);
  recoverRepeatedTargets(plans, splitTurns(unmasked.lines));
  const state0 = {
    reveal: revealOrder(unmasked.lines),
    // Older headers count the preview before the cut. Use the same
    // picked sizes for choosing a party as for comparing the log.
    sizes: teamSizes(battleLines(segments[0])),
    disguises: unmasked.disguises,
    sheets,
    rawLines: lines,
    unmaskedLines: planned && formatid.includes(toID(BENCHED_NAME)) ? benchCures(unmasked.lines, lines) : unmasked.lines,
  };
  return { segments, plans, state0, avatar: avatars(lines) };
}

/**
 * One trial: play these teams against an observed protocol log, settling the
 * choices it does not show and the dice turn by turn, up to the first turn that
 * nothing here makes print what was observed.
 *
 * @param formatid     e.g. `gen9championsvgc2026regmc`
 * @param packedTeams  both teams, packed, stat points included
 * @param guessed      the sides whose spreads are guesses, whose max HP proves nothing alone
 * @param playerNames  both names, as the observed `|player|` lines carry them
 * @param observed     the observed protocol lines
 * @param forced       the lines where an Illusion user was sent in under another name
 * @param channel      -1 if the observation is omniscient, 1 or 2 if it is that player's
 *                     view, 0 if it is a spectator's
 * @param seed         the real seed when it is known, and `seedPlan` those a branched
 *                     battle was given later, as `{ turn, seed }`
 * @param sampleSeed   fixes every die and pick otherwise, so a trial is reproducible
 * @param pins         `{ subs, turns, variants }`: draws already settled, by ordinal, and the turn
 *                     each belongs to. What is pinned from the turn that fails on is dropped and
 *                     searched.
 * @param picks        what another trial chose where the replay says nothing
 * @param hold         whether the battle is held to the replay (`hold.mjs`)
 * @param maxProbes    how many plays may go into the dice of one turn
 * @param deadline     a time from Date.now() past which no turn is searched further
 * @returns the input log and the log it prints, the dice it pins, every die its
 *          last run threw as the RNG engine's trace rows (`dice`: `i`, `from`,
 *          `to`, `value`, `mark`, `chance`), every choice it wrote
 *          (`choices`: `turn`, `side`, `choice`) and the `report`: its `attempts` are
 *          the plays it took, from turn 0 or from a snapshot, and `stop` is why it ended:
 *          `complete`; `refused`, a choice the simulator would not take; `choiceRounds`,
 *          a turn still asking for choices after 24 rounds of them; `deadline`; or `stuck`.
 *          Only `complete` is an answer: any other stop proves nothing about the teams.
 */
export async function reconstruct(options) {
  keepRules(options.formatid);
  const from = eventsNow();
  try {
    count('rebuilds');
    return await reconstructOnce(options);
  } finally {
    count('rebuilds events', eventsNow() - from);
  }
}

async function reconstructOnce({
  formatid, packedTeams, guessed = null, playerNames, observed, forced = null, channel = -1, seed = null, seedPlan = null, sampleSeed = 1,
  pins = null, picks = null, hold = false, maxProbes = 4000, deadline = Infinity, onProgress = () => {},
}) {
  const dex = Dex.forFormat(formatid);
  forced = new Set(forced || []);
  const { segments, plans, state0, avatar } = readTurns({ formatid, packedTeams, channel, guessed, forced, observed, dex });
  const sample = sampler(sampleSeed);
  const startSeed = seed || sampler(sampleSeed ^ 0x5eed).seed();
  const header = [
    `>start ${JSON.stringify({ formatid, seed: startSeed })}`,
    `>player p1 ${JSON.stringify({ name: playerNames[0], avatar: avatar.p1, team: packedTeams[0] })}`,
    `>player p2 ${JSON.stringify({ name: playerNames[1], avatar: avatar.p2, team: packedTeams[1] })}`,
  ];

  const reseeds = new Array(segments.length).fill(null);
  const variants = new Array(segments.length).fill(0);
  for (const [k, v] of Object.entries(pins?.variants || {})) {
    const idx = Number(k);
    if (idx >= 0 && idx < variants.length && v >= 0) variants[idx] = v;
  }
  const subs = {};
  const subTurn = {};
  for (const [i, v] of Object.entries(pins?.subs || {})) {
    if (pins.turns?.[i] === undefined) continue;
    subs[i] = v;
    subTurn[i] = pins.turns[i];
  }

  // A source produced by branching had its own RNG reset mid-battle. Where that
  // is known - the rung that supplies the real seed supplies these too - start
  // from it rather than making the search rediscover it.
  for (const { turn, seed: at } of seedPlan || []) {
    if (turn >= 1 && turn < reseeds.length) reseeds[turn] = at;
  }
  const common = {
    header, segments, plans, reseeds, variants, channel, state0, dex, formatid, deadline,
    guessed, hold, picks, snaps: new Map(), tally: { plays: 0 },
  };

  let run = await playThrough({ ...common, why: 'the first', subs });
  // A handed-in pin is only as good as the turn it rebuilds: a spread that
  // throws a different sequence of dice there moves every ordinal after it.
  if (run.badTurn !== null && (Object.keys(subs).some(i => subTurn[i] >= run.badTurn) || variants.slice(run.badTurn).some(Boolean))) {
    for (const i of Object.keys(subs)) if (subTurn[i] >= run.badTurn) { delete subs[i]; delete subTurn[i]; }
    variants.fill(0, run.badTurn);
    run = await playThrough({ ...common, why: 'after clearing a turn', subs });
  }

  // Those of one that struggles here in the replay and was still offered a move in the trial, the latest first.
  const spentMore = ({ badTurn, diffs: [d] }, cheap) => cheap.filter(use => use.turn < badTurn && d?.unspent?.includes(use.of)).reverse();
  // No snapshot says what was picked before it.
  const choose = to => { if (to !== picks) { common.picks = picks = to; common.snaps = new Map(); } };

  // Why the search ended, when the rebuild did not reproduce the whole log.
  let stop = null;
  for (let t = run.badTurn, last = -1; t !== null; last = t, t = run.badTurn) {
    if (Date.now() >= deadline) { stop = 'deadline'; break; }
    // As many of its targets as it takes were the other one.
    const before = picks;
    let fits = null;
    for (const { turn, pick } of spentMore(run, run.cheap)) {
      const was = picks;
      choose({ ...picks, [turn]: { ...picks?.[turn], ...pick } });
      const next = await playThrough({ ...common, why: 'after more PP was spent', subs });
      if (next.badTurn !== null && next.badTurn < t) choose(was);
      else if (next.badTurn !== t || !spentMore(next, run.cheap).length) { fits = next; break; }
    }
    if (fits) { run = fits; t = -1; continue; }
    choose(before);
    // The search of a turn plays it as the whole game does. Where the game still fails on it, it would again.
    if (t <= last) { stop = run.diffs[0]?.index === -1 ? run.diffs[0].cap || 'refused' : 'stuck'; break; }
    onProgress(`turn ${t}: settling draws - observed ${run.diffs[0]?.expected ?? '(nothing)'}`);

    // Where the turn stops on an HP figure the guessed spreads are the likeliest cause, and the
    // choices that only show where a hit landed are left.
    const hp = /^\|-(?:damage|heal|sethp)\|/.test(String(run.diffs[0]?.expected || ''));
    await settleTurn(t, run, !hp || run.hidden.includes(t), common, subs, subTurn, sample, maxProbes);
    run = await playThrough({ ...common, why: 'after a turn was searched', subs });
  }

  const complete = run.badTurn === null;
  const [last] = run.diffs;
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

  return {
    inputLog: run.inputLog,
    log: onChannel(run.rawLog, -1),
    rawLog: run.rawLog,
    starts: run.starts,
    gear: run.gear,
    seed: startSeed,
    forced: [...forced],
    pins: { subs: { ...subs }, turns: Object.fromEntries(run.trace.map(r => [r.i, r.mark])), variants: variants.map((v, k) => (v || picks?.[k] ? run.plain[k] ?? v : v)) },
    // What was chosen where the first guess did not do, by turn and then by who and when.
    picks: Object.fromEntries(Object.entries(run.picked).filter(([k]) => k <= (run.badTurn ?? Infinity))),
    dice: run.trace.map(({ i, from, to, value, mark, chance, at }) => ({ i, from, to, value, mark, chance, at })),
    choices: run.choices.map(({ turn, side, choice, at }) => ({ turn, side, choice, at })),
    reseeds: reseeds.map((s, i) => (s ? { turn: i, seed: s } : null)).filter(Boolean),
    report: {
      complete,
      stop: complete ? 'complete' : stop,
      verifiedThroughTurn: complete ? segments.length - 1 : Math.max(0, (run.diffs[0]?.turn ?? 1) - 1),
      ...(reorderedSlots > 0 && { reorderedSlots }),
      turns: segments.length - 1,
      attempts: common.tally.plays,
      forcedDraws: Object.keys(subs).length,
      drawsSeen: run.trace.length,
      diffs: run.diffs,
      open: run.open,
      // What could have been chosen without a word of it here: the party in another order, or the other move behind a Z-Move.
      alike: [...Object.values(state0.orders || {}).flatMap(({ next: [which, names] = ['', []] }) =>
        names.filter(name => name !== (run.picked[0]?.[which] ?? names[0])).map(name => ({ 0: { [which]: name } }))), ...run.alike || []],
      notes: [...new Set(run.notes)],
      hidden: (run.hidden || []).filter(k => k <= (run.badTurn ?? Infinity)),
      ended: run.ended,
      winner: run.winner,
    },
  };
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
