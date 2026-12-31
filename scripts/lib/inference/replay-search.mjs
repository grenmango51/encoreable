/**
 * Find one playable completion of a closed replay. The order and size of
 * this search affect the branch we find, never the possibilities we keep.
 * Every trial plays the choices and dice through Showdown. Reuse an earlier
 * trial's pins only as a starting point for the next replay.
 */
import { createRequire } from 'module';
import { baseFormat } from '../formats.mjs';
import { battleLines, heldBefore, unmaskIllusion } from '../protocol.mjs';
import { HP_FIELD, SOFT_PRETURN, heldHit, hpRank, identName, identSide, opensMoveAct, reconstruct, restoreItems, snapItems, splitTurns, switchAfter, tagsOf, verifyTrial } from '../reconstruct.mjs';
import { maxHpFromLog } from '../replay-source.mjs';
import { effectMatchesLooked, installClosedLookups, rosterIndexOf } from './equipment.mjs';
import { checkedTeam, guessTeam, hpAt, hpGuess, ivsLeftOpen, legalIvs, legalSet, trainingFor, variantsByHits } from '../replay-teams.mjs';
import { broughtSpecies, formatAbilities, formatGuesses, requiredItems, usualSpreads } from './usage.mjs';
import {
  STAT_IDS, defaultSpread, fullEvs,
  } from './knowledge.mjs';
import { healthDisplays } from './evs.mjs';
import { withDice } from '../rng-control.mjs';
import { printAsBefore } from '../historical-printing.mjs';

import { count } from './census.mjs';
import { holdAgain } from '../hold.mjs';
import { heldSearch } from './held-search.mjs';

import { fittingRolls, readCalculation, readHits, spareMove } from './hit-fit.mjs';

const { Battle, BattleStream, Dex, TeamValidator, Teams, toID } = createRequire(import.meta.url)('pokemon-showdown');

const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');

export const better = (x, y) => {
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

const sameMove = (want, got) => want[1] === 'move' && [1, 2, 3].every(i => want[i] === got[i]);
// A changed Speed tie can shift a draw even when the same actor
// still moves first. A different actor needs another order instead.
export function redrawAfterSpeed({ expected, actual }) {
  const lines = [expected, actual];
  return sameMove(...lines.map(line => String(line).split('|'))) ||
    !lines.every(line => opensMoveAct(line) || String(line).startsWith('|switch|'));
}
const failedOnlyIn = (got, want) => sameMove(want, got) && got.includes('[still]') && !want.includes('[still]');

function score(built, channel) {
  if (built.report.complete) return [Infinity, Infinity, 0, 0];
  const d = built.report.diffs[0];
  // Resolving a refused request is progress even when the first move
  // then plays in a different order, and so is getting another slot's choice
  // accepted first. Keep the matched lines worth more.
  const at = [d.turn, d.index < 0 ? (d.prefix ?? 0) - 0.5 + (d.accepted ?? 0) / 10 : d.index];
  const { expected, actual } = { ...d, ...d.hit };
  const want = String(expected || '').split('|');
  const got = String(actual || '').split('|');
  // The right Pokemon using the right move is nearer than another one's turn, even
  // where it hits and the replay shows a miss.
  if (sameMove(want, got)) at[1] += 0.25;
  // Hitting a Substitute without breaking it is closer to breaking
  // it than bypassing it altogether, and conversely when it held.
  if (missedCover({ expected, actual })) at[1] += 0.25;
  // The HP a Rocky Helmet left is no nearer to what recoil should have.
  if (want[2] && want[2] === got[2] && want[1] === got[1] && tagsOf(expected || '').from === tagsOf(actual || '').from) {
    const exact = channel === -1 || want[2].startsWith(`p${channel}`);
    const value = p => hpRank((p[HP_FIELD[p[1]]] || '').split(' ')[0], exact);
    const a = value(want), b = value(got);
    // Behind a knockout there is no HP to compare, only how far the hit went past it.
    const past = (d.over || 0) * (exact ? a?.max || 0 : 200);
    if (a && b) return [...at, -Math.abs(a.rank - b.rank) - past, 0];
  }
  // Where a guessed item gives itself away, a team without it that stops at the same line is nearer.
  const byItem = line => line[1] === '-enditem' || tagsOf(line.join('|')).from?.startsWith('item: ');
  return [...at, -Infinity, byItem(got) && !byItem(want) ? -1 : 0];
}

// A later replacement can identify the actor whose displayed name
// differed at an earlier hit or speed sort. Use that identity when
// choosing a set to edit. So can `unmasked`, the log under a reading of a
// disguise nothing gave away. Scoring and replay still use the public lines.
function searchContext(observed, unmasked) {
  // A difference counts without the lines that never have to match before the first turn.
  const split = log => splitTurns(log).map((turn, t) => t ? turn : turn.filter(line => !SOFT_PRETURN.has(line.split('|')[1])));
  const lines = battleLines(observed);
  const visible = split(lines);
  const turns = unmasked ? split(battleLines(unmasked)) : visible;
  const unlike = trial => {
    let d = trial.built.report.diffs[0];
    const seen = d.expected;
    if (d.behind) d = { ...d, actual: d.behind };
    else if (d.hit) d = { ...d, ...d.hit };
    if (turns === visible || d.index < 0 || !d.expected || visible[d.turn]?.[d.index] !== seen) return d;
    const expected = d.expected === seen ? turns[d.turn][d.index] : heldHit(turns[d.turn], d.index) || d.expected;
    // The trial's line can be about another one in disguise than the line expected.
    const real = new Map();
    for (let t = 0; t <= d.turn; t++) {
      for (const [i, line] of (t < d.turn ? visible[t] : visible[t].slice(0, d.index + 1)).entries()) {
        const [, kind, who] = line.split('|');
        if (!/^p[12][a-d]: /.test(who) || !['switch', 'drag', 'replace', 'move'].includes(kind)) continue;
        const is = turns[t]?.[i]?.split('|')[2];
        if (!is || is === who) real.delete(who);
        else real.set(who, is);
      }
    }
    const actual = real.size && d.actual ? d.actual.split('|').map(field => real.get(field) || field).join('|') : d.actual;
    return expected === d.expected && actual === d.actual ? d : { ...d, expected, actual };
  };
  // What one says as it leaves is as much of the order as the switch it belongs to.
  const difference = trial => {
    const d = unlike(trial), entry = d.index >= 0 && switchAfter(turns[d.turn] || [], d.index);
    // Revealing a disguise just before announcing Z-Power is
    // already the user's turn to move.
    if (d.expected?.startsWith('|replace|') && opensMoveAct(d.actual)) {
      const who = d.expected.split('|')[2], lines = turns[d.turn];
      if (lines[d.index + 1] === `|-end|${who}|Illusion` && lines[d.index + 2] === `|-zpower|${who}`) {
        return { ...d, expected: lines[d.index + 2] };
      }
    }
    if (!entry && !d.entry) return d;
    const [expected, actual] = [entry || d.expected, d.entry || d.actual];
    // Of one and the same switch, only one of the two was announced (a Natural Cure).
    return [expected, actual].every(line => String(line).startsWith('|switch|')) && expected.slice(0, 11) !== actual.slice(0, 11) ? { ...d, expected, actual } : d;
  };
  return { turns, visible, difference };
}

function withBoxes(set, patch) {
  const next = { ...set, ...patch };
  if (set.boxes) {
    const boxes = patch.moves ? { ...set.boxes, standIns: patch.moves.filter((m, j) => {
      // A move still on the set keeps its status when slots shift. A single
      // replacement takes the status of the move it displaced.
      if (set.moves.includes(m)) return set.boxes.standIns?.includes(m);
      const gone = set.moves.filter(old => !patch.moves.includes(old));
      return patch.moves.length < set.moves.length || !gone.length || set.boxes.standIns?.includes(gone.length === 1 ? gone[0] : set.moves[j]);
    }) } : set.boxes;
    Object.defineProperty(next, 'boxes', { value: boxes });
  }
  return next;
}

// A legal set need not fill every slot. The optional guesses can
// themselves make a later command unavailable in the simulator.
export function withoutFillers(set) {
  const fillers = set.boxes?.standIns;
  if (!fillers?.length) return;
  const moves = set.moves.filter(m => !fillers.includes(m));
  if (moves.length && moves.length < set.moves.length) return moves;
}

export function* alternateBases(set, allow = () => true) {
  const { zOptions = [], copiedBases = [], standIns } = set.boxes || {};
  const powered = zOptions.filter(o => toID(o.item) === toID(set.item)).map(o => o.move);
  // Several slots can offer the same powered move. Put each first
  // in turn, even when the log has shown all four ordinary moves.
  const firstBase = set.moves.findIndex(m => powered.includes(m));
  if (firstBase >= 0) for (const [j, move] of set.moves.entries()) {
    if (j <= firstBase || !powered.includes(move) || !allow(move)) continue;
    yield { moves: set.moves.with(j, set.moves[firstBase]).with(firstBase, move) };
  }
  if (!standIns?.length || !powered.length && !copiedBases.length) return;
  const bases = [...powered, ...copiedBases];
  const j = set.moves.findIndex(m => standIns.includes(m) && bases.includes(m));
  const at = j >= 0 ? j : set.moves.findIndex(m => standIns.includes(m));
  if (at < 0) return;
  // A short trial can stop after the first matching slot misses an HP
  // display. Put the candidate ahead of earlier moves with the same offer.
  const rest = set.moves.toSpliced(at, 1);
  const first = rest.findIndex(m => bases.includes(m));
  for (const move of bases) {
    if (!set.moves.includes(move) && allow(move)) yield { moves: rest.toSpliced(first < 0 ? at : Math.min(first, at), 0, move) };
  }
}

// For example, Hidden Power is logged under its shared id. The Dex
// lists its typed variants separately. Try them as team inputs and let
// TeamValidator decide which IVs they require and which sets are legal.
// The variant held now is one of them: a search that left it can return.
// Where some allow all its hits by how well they did, no other is tried.
function moveVariants(dex, set, prior, lines, side) {
  if (!set.boxes) return [];
  const variants = [];
  for (const [j, name] of set.moves.entries()) {
    const move = dex.moves.get(name);
    // A guessed variant can still determine the type of a called hit.
    const guessed = set.boxes.standIns?.includes(name);
    if (guessed && toID(name) === move.id) continue;
    const shown = variantsByHits(dex, lines, side, set.name || set.species, dex.moves.get(move.id)).filter(x => x.fits === x.all);
    if (guessed && !shown.length) continue;
    for (const other of dex.moves.all()) {
      if (other.id !== move.id || toID(other.name) === move.id || shown.length && !shown.some(x => x.name === other.name)) continue;
      const rank = prior?.moves.indexOf(toID(other.name)) ?? -1;
      variants.push({ j, name: other.name, rank: rank < 0 ? Infinity : rank });
    }
  }
  // Since Gen 5 one that transforms keeps the type of its own IVs for the move it copies.
  // An untransformed caller also uses its own IVs, even in older formats.
  if (dex.gen >= 5 || set.moves.some(m => dex.moves.get(m).callsMove)) for (const move of copiedMoves(dex, lines, side, set)) {
    const kinds = dex.moves.all().filter(other => other.id === move.id && toID(other.name) !== move.id);
    if (!kinds.length) continue;
    const shown = variantsByHits(dex, lines, side, set.name || set.species, move).filter(x => x.fits === x.all);
    for (const { name, type } of kinds) if (!shown.length || shown.some(x => x.name === name)) variants.push({ j: -1, name, type, rank: Infinity });
  }
  return variants.length > 1 || variants.some(v => v.name !== set.moves[v.j]) ? variants.sort((a, b) => a.rank - b.rank) : [];
}

// Moves used under the set's name without occupying a starting slot.
function copiedMoves(dex, lines, side, set) {
  const name = set.name || set.species, copied = new Set();
  let other = false;
  for (const line of lines) {
    const [, kind, who = '', what] = line.split('|');
    if (identSide(who) !== side || identName(who) !== name) continue;
    if (['switch', 'drag', 'replace'].includes(kind)) other = false;
    else if (kind === '-transform') other = true;
    else if (kind === 'move' && (other ? dex.gen >= 5 : tagsOf(line).from?.startsWith('move: ')) &&
        !set.moves.some(m => dex.moves.get(m).id === dex.moves.get(what).id)) copied.add(dex.moves.get(what));
  }
  return copied;
}

/** Move investment into one stat without assuming every point was spent. */
function invest(evs, stat, value, budget, first, preserve) {
  const next = { ...evs, [stat]: value };
  let excess = STAT_IDS.reduce((sum, s) => sum + next[s], -budget);
  const donors = STAT_IDS.filter(s => s !== stat && s !== preserve).sort((a, b) =>
    Number(b === first) - Number(a === first) || next[b] - next[a]);
  for (const s of donors) {
    if (excess <= 0) break;
    const take = Math.min(excess, next[s]);
    next[s] -= take;
    excess -= take;
  }
  return next;
}

export function withRolls(pins, rolls) {
  return { ...pins, turns: { ...pins.turns, ...rolls.turns }, subs: { ...pins.subs, ...rolls.subs } };
}

// Use the ordinals of the edited battle, where the order draws may
// have changed. Keep all the choices and unrelated rolls it matched.
export function fittedPins({ pins, dice }, { lines }) {
  const rolls = pins && fittingRolls(lines, dice);
  return rolls && withRolls(pins, rolls);
}

// An edit can add a die early or take one away: a tie between two Pokemon that
// have yet to appear is enough. Every die after it then has another number.
// Move them all by the first difference, or say there is none.
function shiftedPins(prior, current) {
  if (!prior.dice?.length || !current.dice?.length || !prior.pins || !current.pins) return null;
  const starts = dice => {
    const byTurn = new Map();
    for (const { i, mark } of dice) if (!byTurn.has(mark)) byTurn.set(mark, i);
    return byTurn;
  };
  const old = starts(prior.dice);
  const moved = [...starts(current.dice)].find(([t, i]) => t >= 1 && old.has(t) && old.get(t) !== i);
  if (!moved) return null;
  const [turn, at] = moved, shift = at - old.get(turn);
  const turns = {}, subs = {};
  for (const [i, face] of Object.entries(current.pins.subs)) if (Number(i) < at) {
    turns[i] = current.pins.turns[i];
    subs[i] = face;
  }
  for (const { i, mark, from, value } of prior.dice) if (mark >= turn && from >= 0 && Number.isInteger(value)) {
    turns[i + shift] = mark;
    subs[i + shift] = value;
  }
  return { ...prior.pins, turns, subs };
}

// Two equally fast Pokemon throw for the order of every sort they meet in, so their
// dice move in every turn, and in the middle of it. In the first turn after `from` that
// has other dice than before, hand each the face that `prior` drew for it, past the
// orders only one of the two threw for. Every die after them moves as far as the last.
function followedPins(prior, current, from) {
  if (!prior.dice?.length || !current.dice?.length || !prior.pins || !current.pins) return null;
  const byTurn = ({ dice }) => Map.groupBy(dice, d => d.mark);
  const before = byTurn(prior), after = byTurn(current), stop = current.report.diffs?.[0]?.turn;
  const alike = (a, b) => a.from === b.from && a.to === b.to && a.chance === b.chance;
  const orders = d => d.from >= 0 && d.to > 0;
  for (let turn = Math.max(1, from + 1); turn <= stop; turn++) {
    const old = before.get(turn), now = after.get(turn);
    if (!old || !now) continue;
    const given = [];
    let k = 0, j = 0, moved = false;
    while (k < old.length && j < now.length) {
      if (alike(old[k], now[j])) given.push([now[j++], old[k++].value]);
      else if (orders(old[k]) === orders(now[j])) break;
      else {
        moved = true;
        if (orders(now[j])) given.push([now[j], now[j++].value]);
        else k++;
      }
    }
    if (!moved) continue;
    const end = dice => dice.at(-1).i + 1, shift = (now[j]?.i ?? end(now)) - (old[k]?.i ?? end(old));
    const turns = {}, subs = {};
    const pin = (i, mark, value) => { if (Number.isInteger(value)) { turns[i] = mark; subs[i] = value; } };
    for (const [i, face] of Object.entries(current.pins.subs)) if (Number(i) < now[0].i) pin(i, current.pins.turns[i], face);
    for (const [d, value] of given) if (d.from >= 0) pin(d.i, turn, value);
    for (const d of prior.dice) if (d.from >= 0 && d.i >= (old[k]?.i ?? end(old))) pin(d.i + shift, d.mark, d.value);
    return { turn, pins: { ...prior.pins, turns, subs } };
  }
  return null;
}

// The highest IV it can have there: the type of a Hidden Power can rule out 31.
const topIv = (training, set, stat) => training.ivsOf(set, stat).at(-1);

/** One way to get each Speed, per nature when the forme can change. */
export function speedsOf(battle, set, fixedNature, training, changesForm = false) {
  set = training.settled?.(set) ?? set;
  const { baseStats } = battle.dex.species.get(set.species);
  const natures = fixedNature ? [set.nature] : new Set([set.nature, 'Serious',
    ...['plus', 'minus'].map(sign => battle.dex.natures.all().find(n => n[sign] === 'spe').name)]);
  const found = new Map();
  for (const nature of natures) {
    for (const iv of training.evs ? new Set([set.ivs?.spe ?? training.ivCap, topIv(training, set, 'spe'), training.ivsOf(set, 'spe')[0]]) : [undefined]) {
      for (let v = 0; v <= training.cap; v += training.evs ? 4 : 1) {
        const evs = { ...set.evs, spe: v }, ivs = training.evs ? { ...set.ivs, spe: iv } : set.ivs;
        const value = battle.statModify(baseStats, { ...set, nature, evs, ivs: ivs || {} }, 'spe');
        // Equal on entry need not mean equal after a forme change.
        const key = changesForm ? `${value}|${nature}` : value;
        if (!found.has(key)) found.set(key, { value, v, set: { nature, evs, ivs: ivs || {} } });
      }
    }
  }
  return [...found.values()].sort((a, b) => a.value - b.value);
}

/** One Speed for each Pokemon that puts every pair in the order shown, each as
 * near what it has as the others leave it. Nothing where none does. Two shown
 * in both orders can only be equally fast, and Showdown's dice decide, but for a
 * pair marked `strict`. One of them can be told to keep the Speed it has. */
export function orderedSpeeds(pairs, known, ties = false, held = null) {
  const before = (fast, slow, strict) => ties && !strict ? fast >= slow : fast > slow;
  const open = new Map([...known].map(([slot, { now, speeds }]) =>
    [slot, speeds.map((_, i) => i).filter(i => slot !== held || speeds[i].value === now)]));
  const settle = () => {
    for (let changed = true; changed;) {
      changed = false;
      for (const { first, second, tables, strict } of pairs) {
        const paces = [first, second].map((slot, k) => (slot ? open.get(slot) : [0]).map(i => tables[k][i]));
        // Opposite orders on the very same tables require equality.
        // An intermediate Speed can be absent after a boost.
        const equal = ties && pairs.some(p => p.first === second && p.second === first &&
          p.tables[0] === tables[1] && p.tables[1] === tables[0]);
        const least = Math.min(...paces[1]), most = Math.max(...paces[0]);
        for (const [slot, k, fits] of [[first, 0, x => before(x, least, strict)], [second, 1, x => before(most, x, strict)]]) {
          if (!slot) { if (!fits(tables[k][0])) return false; continue; }
          const other = equal && new Set(paces[1 - k]);
          const kept = open.get(slot).filter(i => fits(tables[k][i]) && (!other || other.has(tables[k][i])));
          if (!kept.length) return false;
          if (kept.length < open.get(slot).length) { open.set(slot, kept); changed = true; }
        }
      }
    }
    return true;
  };
  if (!settle()) return;
  // Two in the wrong order meet halfway, again and again until all pairs fit.
  const near = (slot, value, fits = () => true) => open.get(slot).filter(fits).reduce((a, b) => {
    const off = i => Math.abs(known.get(slot).speeds[i].value - value);
    return a === undefined || off(b) < off(a) ? b : a;
  }, undefined);
  const at = new Map([...known].map(([slot, { now }]) => [slot, near(slot, now)]));
  const valueAt = slot => known.get(slot).speeds[at.get(slot)].value;
  for (let round = 0, wrong = true; wrong && round < 64; round++) {
    wrong = false;
    for (const { first, second, tables, strict } of pairs) {
      const [fast, slow] = [first, second].map((slot, k) => tables[k][slot ? at.get(slot) : 0]);
      if (before(fast, slow, strict)) continue;
      wrong = true;
      const middle = !first ? fast - (ties && !strict ? 0 : 1) : !second ? slow : (fast + slow) / 2;
      if (first) at.set(first, near(first, valueAt(first), i => before(tables[0][i], middle, strict)) ?? at.get(first));
      if (second) at.set(second, near(second, valueAt(second), i => tables[1][i] <= middle) ?? at.get(second));
    }
  }
  for (const slot of known.keys()) {
    open.set(slot, [near(slot, valueAt(slot))]);
    if (!settle()) return;
  }
  return new Map([...open].map(([slot, [i]]) => [slot, known.get(slot).speeds[i]]));
}

/** Ask the simulator which stats this trial used just before the difference.
 * These are search hints only. For example, an earlier change of item can
 * bring different stats into a hit. They never enter the evidence pass. */
/**
 * How the power of a hit follows the Speed of one of its two Pokemon (Gyro Ball), by
 * the move's own formula: the times the Speed nearest to what it is that make it so
 * many times as strong.
 */
function powerBySpeed(battle, [source, target, move], mon) {
  if (!move?.basePowerCallback) return;
  const { getStat } = mon, { prng } = battle;
  const at = (times) => {
    mon.getStat = function (stat, ...args) { return getStat.call(this, stat, ...args) * (stat === 'spe' ? times : 1); };
    // Two effects on one Speed are asked in an order Showdown can draw.
    try { return withDice(battle, prng.clone(), () => move.basePowerCallback.call(battle, source, target, move)); } finally { Object.assign(mon, { getStat }); }
  };
  const now = at(1);
  if (!(now > 0) || at(4) === at(1 / 4)) return;
  const curve = Array.from({ length: 141 }, (_, i) => Math.abs(i - 70) / 50 * Math.sign(i - 70)).sort((a, b) => Math.abs(a) - Math.abs(b))
    .map(log => [Math.exp(log), at(Math.exp(log)) / now]);
  return wanted => curve.reduce((a, b) => Math.abs(b[1] - wanted) < Math.abs(a[1] - wanted) - 1e-9 ? b : a)[0];
}

export async function statHints(trial, slots, channel, d) {
  const want = String(d.expected || '').split('|');
  // Two switch or residual-effect lines can show different actors. In
  // that case keep the order reads, even though both lines contain HP.
  const hp = Number.isFinite(trial.score[2]) && hpRank(want[HP_FIELD[want[1]]]?.split(' ')[0], false);
  const hits = [];
  const queries = [];
  const questions = new Map();
  const speedReads = new Map();
  let unavailable;
  let readingSpeed = false;
  // The hit being worked out. Showdown reads the stat behind it before the one
  // against it, whichever two stats a move uses and whoever they belong to.
  let striking;
  // Through Gen 4 a delayed hit (Doom Desire) is worked out when the move is used.
  const waiting = [];
  const owners = new Map();
  // A transformed Pokemon plays with the stats of the one it copied, which has
  // no slot on a supplied team.
  const copied = new Map();
  let lookups;
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  let hooked = false;
  try {
    for (const command of trial.built.inputLog) {
      await stream.write(command);
      const b = stream.battle;
      if (!lookups && b) lookups = installClosedLookups(b, (pid, event) => {
        if (b.turn === d.turn) queries.push({ pid, event, at: b.log.length });
        else striking?.asked.push({ pid, event });
        if (readingSpeed && !['#grounded', '#item:*'].includes(event)) {
          if (!speedReads.has(pid)) speedReads.set(pid, new Set());
          speedReads.get(pid).add(event);
        }
        // The duration of a field or side effect can be decided on a
        // much earlier turn by a Pokémon that has long since left.
        if (b.turn < d.turn && event.startsWith('#item:') && event !== '#item:*') {
          if (!questions.has(pid)) questions.set(pid, new Set());
          questions.get(pid).add(event.slice(6));
        }
      });
      if (!b?.p2?.team) continue;
      if (b.turn > d.turn) break;
      // A refused action can look like an order error if the simulator
      // offered just one different move. Read the actual request.
      if (b.turn === d.turn && want[1] === 'move' && /^p[12][a-d]: /.test(want[2]) && want[3] && !unavailable) {
        const side = b.getSide(want[2].slice(0, 2));
        const i = side.active.findIndex(mon => mon?.getSlot() === want[2].slice(0, 3));
        const offered = side.activeRequest?.active?.[i]?.moves;
        const move = b.dex.moves.get(want[3]).id;
        if (offered && !offered.some(m => !m.disabled && m.id === move)) {
          unavailable = slots.find(x => x.side === side.id && side.active[i].set === side.team[x.i]);
        }
      }
      if (hooked) continue;
      hooked = true;
      const damage = b.actions.getDamage;
      b.actions.getDamage = function (...args) {
        const previous = striking;
        const hit = striking = { struck: owners.get(args[1]), reads: 0, asked: [], stats: [] };
        try {
          // A passed volatile takes damage with the current holder's
          // defences but may have got its HP from the one that left.
          const effect = b.effectState;
          if (b.turn === d.turn && effect?.target === args[1] && Number.isFinite(effect.hp)) {
            const slot = owners.get(effect.source);
            if (slot && !slot.pinned && !slot.max && slot !== hit.struck) hits.push({ slot, stat: 'hp', at: b.log.length });
          }
          const dealt = damage.apply(this, args);
          if (b.turn < d.turn && args[2]?.flags?.futuremove && hit.stats.length) waiting.push({ ...hit, dealt, turn: b.turn });
          const from = b.turn === d.turn && !hit.reads && typeof args[2]?.damage === 'number' && waiting.findLast(x => x.dealt === args[2].damage);
          if (from) {
            const at = b.log.length;
            hits.push(...from.stats.map(read => ({ ...read, at, struck: hit.struck, computed: { turn: from.turn, at: read.at } })));
            queries.push(...from.asked.map(ask => ({ ...ask, at })));
          }
          // A hit can change when a different maximum puts its
          // attacker on the other side of a power threshold.
          const [user, , move] = args, slot = owners.get(user);
          if (b.turn === d.turn && slot && !slot.pinned && !slot.max && user.hp < user.maxhp &&
              [move?.basePowerCallback, b.dex.abilities.get(user.ability).onBasePower, b.dex.items.get(user.item).onBasePower]
                .some(fn => /\.(?:hp|maxhp)\b/.test(String(fn)))) {
            hits.push({ slot, stat: 'hp', at: b.log.length, calculation: true });
          }
          if (b.turn === d.turn) for (const mon of striking.paced || []) {
            const power = powerBySpeed(b, args, mon);
            if (power) hits.push({ slot: owners.get(mon), by: owners.get(mon), stat: 'spe', at: b.log.length, struck: striking.struck, power });
          }
          return dealt;
        } finally { striking = previous; }
      };
      const confused = b.actions.getConfusionDamage;
      b.actions.getConfusionDamage = function (mon, ...args) {
        const previous = striking;
        striking = { struck: owners.get(mon), reads: 0, asked: [], stats: [] };
        try { return confused.call(this, mon, ...args); } finally { striking = previous; }
      };
      for (const slot of slots) {
        const mon = b.sides[slot.s].pokemon.find(p => p.set === b.sides[slot.s].team[slot.i]);
        if (!mon) continue;
        owners.set(mon, slot);
        lookups.hookMon(mon, `${slot.side}:${slot.i}`);
        const { transformInto } = mon;
        mon.transformInto = function (other, ...args) {
          const from = copied.get(other) || slots.find(x => other.set === b.sides[x.s].team[x.i]);
          const done = transformInto.call(this, other, ...args);
          if (done) copied.set(mon, from);
          return done;
        };
        for (const method of ['calculateStat', 'getStat']) {
          const base = mon[method];
          mon[method] = function (stat, ...args) {
            if (stat === 'spe' && striking && !mon.transformed && !slot.pinned) (striking.paced ??= new Set()).add(mon);
            const owner = mon.transformed && stat !== 'hp' && copied.has(mon) ? copied.get(mon) : slot;
            const calculation = method === 'calculateStat';
            const role = calculation && striking && { struck: striking.struck, raises: !striking.reads++ };
            if (!owner || owner.pinned) return base.call(this, stat, ...args);
            const read = { slot: owner, by: slot, stat, at: b.log.length, calculation, plain: !calculation && !striking, ...role };
            if (b.turn === d.turn) hits.push(read);
            else striking?.stats.push(read);
            const previous = readingSpeed;
            if (stat === 'spe') readingSpeed = true;
            try {
              return calculation ? readCalculation(this, base, read, args) : base.call(this, stat, ...args);
            } finally { readingSpeed = previous; }
          };
        }
      }
      // A supplied team has no slots, but which read is a hit's first counts its own.
      for (const mon of b.getAllPokemon()) {
        if (owners.has(mon)) continue;
        const { calculateStat } = mon;
        mon.calculateStat = function (...args) {
          if (striking) striking.reads++;
          return calculateStat.apply(this, args);
        };
      }
    }
    const log = stream.battle.log;
    const start = log.indexOf(`|turn|${d.turn}`) + 1;
    const end = d.index < 0 ? d.prefix ?? 0 : d.index;
    const before = new Map();
    const seenBefore = at => {
      if (!before.has(at)) before.set(at, battleLines(extractChannelMessages(log.slice(start, at).join('\n'), [channel])[channel]).length);
      return before.get(at);
    };
    const equipment = new Map();
    // Showdown adds a miss to a move's line after it printed that.
    const last = end + Number(sameMove(...[d.expected, d.actual].map(line => String(line).split('|'))));
    for (const { pid, event, at } of queries) {
      if (at < start || seenBefore(at) > last || event === '#grounded' || event === '#item:*') continue;
      if (!equipment.has(pid)) equipment.set(pid, new Map());
      const byLine = equipment.get(pid);
      // What changes a hit at its end is asked once the log says how effective it is
      // (Life Orb), which belongs to that hit as well.
      for (let line = at; ; line--) {
        if (!byLine.has(line)) byLine.set(line, new Set());
        byLine.get(line).add(event);
        if (!/^\|-(?:supereffective|resisted|crit)\|/.test(log[line - 1])) break;
      }
    }
    // Stats that a move read for something other than a hit, such as how much it heals.
    const amounts = hits.filter(({ plain, stat, at }) => {
      if (!plain || stat === 'spe' || stat === 'hp' || at < start || seenBefore(at) > end) return false;
      const next = log.findIndex((line, i) => i >= at && line.startsWith('|move|'));
      return next < 0 || seenBefore(next) >= end;
    });
    const hints = [];
    if (hp) {
      const who = d.expected.split('|')[2];
      const slot = slots.find(slot => !slot.pinned && !slot.max && slot.side === who.slice(0, 2) && slot.name === who.slice(5));
      if (slot) hints.push({ slot, stat: 'hp' });
    }
    // The latest reading of each side of a hit on this Pokemon, or without one
    // on the supplied team, whose hits still tell the attacker's stat.
    const readings = struck => [...new Set([h => h.raises === false, h => h.raises, ...slots.map(slot => h => h.power && h.slot === slot)]
      .map(wanted => hits.find(h => h.struck === struck && wanted(h) && h.at >= start && seenBefore(h.at) <= end)))].filter(Boolean);
    for (const { slot, stat, at, calculation, power } of hits.reverse()) {
      if (power || at < start || (hp && !calculation)) continue;
      if (seenBefore(at) > end || hints.some(h => h.slot === slot && h.stat === stat)) continue;
      hints.push({ slot, stat });
    }
    const received = ['-enditem', '-item'].includes(want[1]) ? [...owners].filter(([mon]) => mon.item === toID(want[3])).map(([, slot]) => slot) : [];
    return { hints, readings, amounts, equipment, questions, speedReads, unavailable, received };
  } finally { stream.destroy(); await drain; }
}

/**
 * How many times larger a hit gets with each of these items in the hands of one
 * of its two Pokemon, by Showdown's own damage for it, all with the same dice. An
 * item that leaves the hit as it was is left out. This plays the trial again and
 * throws that replay away, so it only says which items are worth a trial.
 */
export async function itemWeights(trial, slot, turn, at, items, computed) {
  // Probe equipment when Showdown calculated the hit, even if its
  // damage appeared turns later on another recipient.
  if (computed) ({ turn, at } = computed);
  const all = await itemTimes(trial, slot, items, turn, log => log <= at);
  return all.at(-1)?.weights || new Map();
}

// Plays the trial again up to a turn, with `hook` put in once the battle has its teams.
async function playedAgain(trial, turn, hook, visible, channel) {
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  let hooked = false;
  try {
    for (const command of trial.built.inputLog) {
      await stream.write(command);
      const b = stream.battle;
      if (!b?.p2?.team) continue;
      if (b.turn > turn) break;
      if (!hooked && trial.built.held) holdAgain(b, visible, channel);
      if (!hooked) hook(b);
      hooked = true;
    }
  } finally { stream.destroy(); await drain; }
}

// A holder can take its first hit long before it deals one. Collect
// the simulator's equipment questions over the whole prefix in one pass.
export async function itemQuestions(trial, turn, by) {
  const questions = new Map();
  await playedAgain(trial, turn, battle => {
    const lookups = installClosedLookups(battle, (pid, event) => {
      if (by && (battle.effect?.effectType !== by.effectType || battle.effect.id !== by.id)) return;
      if (event === '#grounded' || event === '#item:*') return;
      if (!questions.has(pid)) questions.set(pid, new Set());
      questions.get(pid).add(event);
    });
    for (const side of battle.sides) for (const mon of side.pokemon) {
      lookups.hookMon(mon, `${side.id}:${rosterIndexOf(mon)}`);
    }
  });
  return questions;
}

// What `ask` answers while the battle's dice stay where they are: every roll is the highest and
// nothing is a critical hit. Handlers that tie in Speed are shuffled by the generator itself.
const STILL = { random: () => 0, randomChance: () => false, sample: list => list[0], shuffle: () => {} };
const offDice = (b, ask) => withDice(b, STILL, ask);

// What `ask` answers with each of these items in this Pokemon's hands, or with each of these
// abilities. Nothing it does stays, and it moves no dice.
function withEach(b, mon, names, ask, field = 'item') {
  // A damage callback can advance a volatile even when its item
  // does nothing. Restore the same state before each question and
  // before letting the real hit run.
  const saved = snapItems([...new Set([mon, ...b.getAllActive()])]);
  const { itemState, ability, abilityState } = mon, state = `${field}State`, lines = b.log.length;
  return offDice(b, () => names.map((name) => {
    const id = toID(name);
    // The old item can act through a condition it installed on entry.
    // Leave it out of the dry swap. restoreItems puts it back for the hit.
    if (field === 'item' && id !== mon.item && mon.volatiles[mon.item]?.sourceEffect === mon.getItem()) {
      delete mon.volatiles[mon.item];
    }
    Object.assign(mon, { [field]: id, [state]: { ...mon[state], id } });
    try { return ask(); } finally {
      Object.assign(mon, { itemState, ability, abilityState });
      restoreItems(saved);
      b.log.length = lines;
    }
  }));
}

// Replay from the start with just this equipment changed, leaving the
// original log and its dice available for the next trial.
export function withEquipment(trial, slots, patch) {
  const inputLog = trial.built.inputLog.map(line => {
    if (!line.startsWith('>player ')) return line;
    const own = slots.filter(slot => line.startsWith(`>player p${slot.s + 1} `));
    if (!own.length) return line;
    const prefix = `>player p${own[0].s + 1} `;
    const player = JSON.parse(line.slice(prefix.length));
    if (!player.team) return line;
    const team = Teams.unpack(player.team);
    for (const { i } of own) Object.assign(team[i], patch);
    return prefix + JSON.stringify({ ...player, team: Teams.pack(team) });
  });
  return { built: { inputLog }, sources: slots, patch };
}

// A new maximum can leave only one or two amounts for each earlier
// hit. Scaling a roll by an item's effect can miss those amounts.
// Ask again without the attackers' guessed items together.
export function withoutAttackingItems(trial, hits, maxima) {
  const sources = [...new Set(hits.filter(hit => maxima.has(hit.target)).map(hit => hit.raises?.slot))]
    .filter(slot => slot && !slot.pinned && slot.items.length && trial.sets[slot.s][slot.i].item);
  if (sources.length > 1) return withEquipment(trial, sources, { item: '' });
}

const remembersMoves = item => item.onStart && item.condition?.onTryMove;

// The same for each of its hits, up to a turn or in that one alone.
export async function itemTimes(trial, slot, items, turn, wanted) {
  const asked = { slot, field: 'item', names: [...items] };
  const amounts = [];
  const [hits] = await timesOf(trial, [asked], turn, wanted, { save: amounts });
  // A condition installed on entry can remember earlier attacks. Putting
  // the item in the holder's hands at getDamage cannot recreate that
  // history. Replay the same choices with it from the start, using a
  // change only as a hint for the same hit at the same place.
  for (const item of asked.history || []) {
    const otherTrial = withEquipment(trial, [slot], { item });
    const [other] = await timesOf(otherTrial, [{ slot, field: 'item', names: [] }], turn, wanted, { reuse: amounts });
    for (const [j, hit] of hits.entries()) {
      const next = other[j];
      if (next?.turn !== hit.turn || next.at !== hit.at || next.target !== hit.target || next.move !== hit.move) continue;
      if (next.held !== hit.held) hit.weights.set(item, next.held / hit.held);
    }
  }
  return hits;
}

// For each of these slots, how many times larger the hits get with each of these items or
// abilities: its own hits, and with an ability all those dealt while it was there.
async function timesOf(trial, asked, turn, wanted, { save, reuse, visible, channel } = {}) {
  const all = asked.map(() => []);
  const attacked = new Map();
  await playedAgain(trial, turn, (b) => {
    const setOf = new Map(b.sides.flatMap(({ team }, s) => team.map((set, i) => [set, `${s}:${i}`])));
    const holder = (save || reuse) && b.sides[asked[0].slot.s].team[asked[0].slot.i];
    let index = 0;
    const { getDamage } = b.actions;
    b.actions.getDamage = function (source, target, move, ...rest) {
      const id = toID(move);
      const previous = attacked.get(source);
      attacked.set(source, id);
      for (const [k, { slot: { s, i }, field, names }] of !wanted || b.turn === turn && wanted(b.log.length) ? asked.entries() : []) {
        const mon = (field === 'item' ? [source, target] : b.getAllActive()).find(x => x?.set === b.sides[s].team[i]);
        if (!mon) continue;
        if (field === 'item' && mon === source && id && previous === id && !asked[k].history) {
          asked[k].history = names.filter(name => {
            const item = b.dex.items.get(name);
            return remembersMoves(item) && item.id !== mon.item;
          });
        }
        const [held, ...others] = withEach(b, mon, [mon[field], ...names], () => Number(getDamage.call(this, source, target, spareMove(move), true)), field);
        const weights = names.map((name, k) => [name, others[k] / held]).filter(([, times]) => times >= 0 && times !== 1);
        if (held > 0) all[k].push({ turn: b.turn, at: b.log.length, target: setOf.get(target.set), move: id, held, weights: new Map(weights) });
      }
      // The new item alone can KO an earlier target and lose the hit
      // we're weighing. Keep the trial's rolls and HP for this probe,
      // even on turns before the question. A real retry still has to
      // fit all the hits with the item and a legal spread.
      const amount = getDamage.call(this, source, target, move, ...rest);
      if (holder && source.set === holder && amount > 0) {
        const key = `${b.turn}|${b.log.length}|${setOf.get(target.set)}|${id}`;
        save?.push({ key, amount });
        const prior = reuse?.[index++];
        if (prior?.key === key) return prior.amount;
      }
      return amount;
    };
  }, visible, channel);
  return all;
}

// An item this format allows on that set and that nothing known about it or its teammates rules out.
export const canHold = (validator, set, item) => !set.boxes?.barredItems?.includes(item.name) && !validator.checkItem({ ...set, item: item.name }, item, {}) &&
  (requiredItems(validator, set.species)?.has(item.name) ?? true);

// Moving investment and nature together reaches stat values that neither
// edit can reach alone. Let the simulator decide the order or hit.
// How an effect works, whatever type, stat or amount it does that for. One of each will do at first.
export const workings = effect => Object.entries(effect).filter(([, fn]) => typeof fn === 'function')
  .map(([name, fn]) => name + String(fn).replace(/(["'`]).*?\1|\d+/g, '')).sort().join();

// Both lines name the same effect on the same Pokemon and only one ends it: a
// duration drawn earlier came out another length. So it did when both end it and
// only one was silent: there it had run out, here whoever caused it had left.
// A move that locks its user can end without a line: then the choice after it
// is refused, or only one of the two lines says that the move was locked in.
function otherLength(diff) {
  if (diff.locked) return true;
  const [want, got] = [diff.expected, diff.actual].map(line => String(line).split('|'));
  if (!want[2] || want[2] !== got[2]) return false;
  // Once it has ended its user can choose another move.
  if (want[1] === 'move' && got[1] === 'move') return want.includes('[from] lockedmove') !== got.includes('[from] lockedmove');
  return want[3] && want[3] === got[3] && (want[1] !== got[1] || want[1] === '-end' && want.includes('[silent]') !== got.includes('[silent]'));
}

// Whether the same move only landed on other targets than the replay shows. Two
// misses at once are two dice, and the move is one line whichever hit.
function otherHits(diff) {
  const [want, got] = [diff.expected, diff.actual].map(line => String(line).split('|[spread]'));
  return want[0].startsWith('|move|') && want[0] === got[0] && want.length === 2 && got.length === 2;
}

const differentTarget = (want, got) => sameMove(want, got) && Boolean(want[4] && got[4]) && want[4] !== got[4];
const aimedMove = (dex, name) => ['normal', 'any', 'adjacentFoe', 'adjacentAlly', 'adjacentAllyOrSelf'].includes(dex.moves.get(name).target);
// Whether a move nobody aims, such as Stealth Rock, only names another target
// than the replay shows. Showdown picks the one it names with a die.
function otherTarget(diff, dex) {
  const [want, got] = [diff.expected, diff.actual].map(line => String(line).split('|'));
  return differentTarget(want, got) && !aimedMove(dex, want[3]);
}

function missedCover(diff) {
  const [held, fell] = [diff.expected, diff.actual].map(line => /^\|-(activate|end)\|([^|]+)\|(?:move: )?Substitute(?:\|\[damage\])?$/.exec(line));
  return held && fell && held[1] !== fell[1] && held[2] === fell[2] && held;
}

// A heal with no source of its own can take the previous loss.
// A named recovery may follow unrelated damage on contact.
function drained(before, heal) {
  const [, kind, who] = String(before).split('|');
  if (kind === '-damage' && heal.startsWith('|-heal|') && !tagsOf(heal).from && tagsOf(before).of === heal.split('|')[2]) return who;
}
// Whom, and what HP it was shown with before that took the last of it.
function drainedBy(before, heal, tokens, shares) {
  const donor = drained(before, heal);
  if (!donor) return;
  const who = `${identSide(donor)} ${identName(donor)}`;
  if (/\|0 fnt/.test(before)) return { who, last: tokens.get(who) };
  // When fitting one donor, keep the others' amounts where the
  // simulator always lost the same HP. A knockout can give less.
  const amount = shares.get(constant(`${shareName(before)} ${who}`));
  return { who, other: amount && { amount } };
}

const hpToken = parts => String(parts[HP_FIELD[parts[1]]]).split(' ')[0];

// How many times larger a share of a hit or a heal has to be to print what was
// shown: by as much as it is off, by all that a percentage hides on top of it,
// and halfway.
function widened(ratio, amount, hidden) {
  return [ratio, ratio * (ratio > 1 ? 1 + hidden / amount : 1 - hidden / (amount + hidden)), (1 + ratio) / 2];
}

// HP that two Pokemon share out is printed for one after the other, each out of
// its own maximum, so the two lines say how many times the one maximum is the
// other. How many times larger each has to be if the other stays, by name, and
// how far off the two lines are together.
export function splitOff(trial, diff, turns, channel) {
  const { [channel]: lines, [-1]: exact } = extractChannelMessages((trial.built.rawLog || []).join('\n'), [channel, -1]);
  const at = lines.indexOf(diff.actual, lines.lastIndexOf(`|turn|${diff.turn}`));
  const shares = [];
  let off = 0;
  for (const by of at < 0 ? [] : [-1, 0, 1]) {
    const [want, got] = [turns[diff.turn][diff.index + by], lines[at + by]].map(line => String(line).split('|'));
    if (want[1] !== '-sethp' || got[1] !== '-sethp' || want[2] !== got[2]) continue;
    const [shown, played] = [want, got].map(p => parseFloat(hpToken(p)));
    off += Math.abs(shown - played);
    if (shown && played) {
      shares.push({ name: want[2], by: played / shown, hidden: /\/100(?!\d)/.test(hpToken(want)) ? 1 / shown : 0, shown: hpToken(want),
        full: [want, got].every(p => (([hp, max]) => hp === max)(hpToken(p).split('/'))) });
    }
  }
  if (shares.length !== 2) return null;
  // One that ends up at full HP does not show how much there was for it. The other one
  // does, by what each of them had before: that of the full one is a share of its maximum.
  const full = shares.findIndex(share => share.full), rest = shares[1 - full];
  if (full >= 0 && rest && !rest.full) {
    const split = line => line.startsWith(`|-sethp|${rest.name}|`);
    let left = lines.slice(0, at + 2).filter(split).length;
    const end = exact.findIndex(line => split(line) && !--left);
    const before = exact.slice(0, exact[end - 1]?.startsWith('|-sethp|') ? end - 1 : end).map(line => line.split('|'));
    const had = parseFloat(hpToken(before.findLast(p => HP_FIELD[p[1]] && identSide(p[2]) === identSide(shares[full].name) && identName(p[2]) === identName(shares[full].name))));
    const [now, max] = hpToken(exact[end].split('|')).split('/').map(Number), [shown, of] = rest.shown.split('/').map(Number);
    const times = [0, 0.5, 0.99].map(under => 1 + 2 * ((shown - (rest.hidden && under)) / of * max - now) / had).filter(x => x > 0);
    if (had && times.length) return { times: new Map([[shares[full].name, times], [rest.name, times.map(x => 1 / x)]]), off };
  }
  const hidden = shares[0].hidden + shares[1].hidden;
  return { times: new Map(shares.map(({ name, by }, i) => [name, widened(by / shares[1 - i].by, 1, hidden)])), off };
}

// An amount that follows from the maximum, named by its cause: one that names none
// is that of its Pokemon's own move just before (Soft-Boiled, Substitute).
function shareName(line, acted = '', dex) {
  const { from, wisher } = tagsOf(line), [, kind, who] = line.split('|'), [, , mover, move] = acted.split('|');
  // The simulator identifies fixed hits. Learn the amount from its log
  // just as for a fixed heal, without trying to infer a fraction first.
  if (!from && kind === '-damage' && mover && mover !== who && dex?.moves.get(move).damage) return `hit ${mover} ${move}`;
  // Another one's Wish can go by that one's maximum.
  if (wisher && wisher !== identName(who)) return;
  if (!from && /^-(heal|damage)$/.test(kind) && who === mover && !/\|\[/.test(line)) return `${kind} ${move}`;
  return from && !/^(Recoil|drain)$/.test(from) && `${kind} ${from}`;
}

// How many times each cause has done that to a Pokemon since it came in or got its status.
function countCauses() {
  const counts = new Map();
  return (p, name) => {
    const who = `${identSide(p[2])} ${identName(p[2])}`;
    if (/^(?:switch|drag|-status)$/.test(p[1])) counts.delete(who);
    if (!name) return 0;
    if (!counts.has(who)) counts.set(who, new Map());
    const own = counts.get(who);
    return own.set(name, (own.get(name) || 0) + 1).get(name);
  };
}
const grown = key => `${key}, more every time`;
const constant = key => `${key}, same amount`;

// Such an amount is the same share of any maximum, cut to a whole number. Read
// off a trial's log what each cause's share can be. Every other maximum a trial
// plays narrows it; one that is no fixed share ends up with none left. It can still
// be one for each Pokemon: Stealth Rock and Salt Cure go by its type. Or it is one that
// is taken once more every time (Toxic).
export function learnShares(shares, log, dex) {
  const before = new Map(), count = countCauses();
  let acted;
  for (let i = 0; i < log.length; i++) {
    const line = log[i];
    const p = line.split('|');
    if (p[1] === 'move') acted = line;
    if (p[1] === '-status') count(p);
    if (!HP_FIELD[p[1]] || !/^p[12]/.test(p[2])) continue;
    const who = `${identSide(p[2])} ${identName(p[2])}`, was = before.get(who);
    const [hp, max] = hpToken(p).split('/').map(Number);
    before.set(who, max ? hp : 0);
    // Keep what a survival effect left in this trial. At low levels even
    // one remaining HP can print as different percentages.
    const held = hp === 1 && heldBefore(log, i);
    if (held) shares.set(log[i - held], hp);
    // A hit absorbed by the announced effect can still print a damage line.
    if (hp && hp === was && p[1] === '-damage' && log[i - 1]?.startsWith('|-activate|' + p[2] + '|')) {
      shares.set(log[i - 1], 0);
    }
    const cause = shareName(line, acted, dex), times = count(p, cause), name = max && was && hp !== max && cause;
    if (!name) continue;
    const lost = Math.abs(hp - was);
    const narrow = (key, amount) => {
      const share = shares.get(key) || [0, 1];
      shares.set(key, Number.isInteger(amount) ? [Math.max(share[0], amount / max), Math.min(share[1], (amount + 1) / max)] : [1, 0]);
    };
    // When no fraction fits, a named change can still have moved
    // the same number of HP at every maximum tried on this holder.
    const flat = constant(`${name} ${who}`);
    shares.set(flat, !shares.has(flat) || shares.get(flat) === lost ? lost : null);
    if (name.startsWith('hit ')) continue;
    for (const key of [name, `${name} ${who}`]) {
      narrow(key, lost);
      narrow(grown(key), lost / times);
    }
  }
}

// The simple fractions a share can be: up to twice the smallest denominator, as one
// small maximum cannot tell 1/16 from 1/15.
function fractionsIn([from, to]) {
  const found = new Set();
  for (let q = 1, last = Infinity; q <= last; q++) {
    for (let p = Math.ceil(from * q - 1e-9); p / q < to - 1e-12; p++) {
      if (last === Infinity) last = 2 * q;
      found.add(p / q);
    }
  }
  return [...found];
}

// How many of the percentages shown for this Pokemon each maximum cannot print:
// step every HP a display can hide from one line to the next by those shares. An
// unlabelled hit can be of any size. This only says where to look first: a share
// read wrong costs a few trials. What a Leech Seed took from another one can be told
// as `given`: the maximum and the share by `drainedBy`.
export function unshownBy(formatid, set, shares, slot, turns) {
  const battle = new Battle({ formatid });
  const about = p => HP_FIELD[p[1]] && identSide(p[2]) === slot.side && identName(p[2]) === slot.name;
  const shown = [], names = [], times = [], gifts = [], afterEffect = [], tokens = new Map(), count = countCauses();
  let acted, before;
  for (const line of turns.flat()) {
    const p = line.split('|');
    if (p[1] === 'move') acted = line;
    if (p[1] === '-status') count(p);
    if (about(p)) {
      const left = shares.get(before);
      afterEffect.push(left !== undefined && p[1] === '-damage' && before.split('|')[2] === p[2] && left);
      shown.push(line);
      names.push(shareName(line, acted, battle.dex));
      times.push(count(p, names.at(-1)));
      gifts.push(drainedBy(before, line, tokens, shares));
    }
    if (HP_FIELD[p[1]] && /^p[12]/.test(p[2]) && !hpToken(p).startsWith('0')) tokens.set(`${identSide(p[2])} ${identName(p[2])}`, hpToken(p));
    before = line;
  }
  battle.reportPercentages = shown.some(line => /\/100/.test(line));
  battle.setPlayer('p1', { name: '', team: [set] });
  printAsBefore(battle);
  const mon = battle.sides[0].pokemon[0];
  const fractions = new Map([...new Set(names)].flatMap(name => {
    const keys = [name, `${name} ${slot.side} ${slot.name}`], all = [...keys, ...keys.map(grown)];
    const key = all.find(key => shares.get(key)?.[0] < shares.get(key)?.[1]);
    if (key) return [[name, { parts: fractionsIn(shares.get(key)), grows: !keys.includes(key) }]];
    const amount = shares.get(constant(keys[1]));
    return amount ? [[name, { amount }]] : [];
  }));
  // What the one that gets it holds can change how much that is (Big Root).
  let by;
  mon.getItem().onTryHeal?.call({ chainModify: (x) => { by = x; } }, 1, mon, null, battle.dex.conditions.get('leechseed'));
  const got = hp => (by ? battle.modify(hp, by) : hp);
  // The last transfer is capped by the HP the donor still had.
  // Ask the same simulator for both displays, including formats
  // where a public percentage rounds down.
  const printed = new Map();
  const displaysAt = max => {
    if (!printed.has(max)) printed.set(max, healthDisplays(mon, false, max));
    return printed.get(max);
  };
  const lastOf = (token, { amount, max }) => {
    if (!token) return [amount];
    const possible = token.endsWith('/' + max) ? [parseInt(token)] : displaysAt(max).get(token);
    const left = possible?.filter(hp => hp <= amount);
    return left?.length ? left : [amount];
  };
  return (max, given) => {
    const displays = displaysAt(max);
    let hidden, token, wrong = 0;
    for (const [i, line] of shown.entries()) {
      const p = line.split('|'), last = token, held = hidden;
      token = hpToken(p);
      let all = displays.get(token) || [];
      // Carry the HP this trial's survival effect left into the next
      // recovery. A percentage can cover several starting values.
      if (afterEffect[i] && all.length) {
        if (all.includes(afterEffect[i])) all = [afterEffect[i]];
        else wrong++;
      }
      if (token === last && (afterEffect[i] === 0 || /^(switch|drag|replace)$/.test(p[1]))) continue;
      hidden = all;
      // Below a hundred HP some percentages are never shown at all.
      if (!all.length && parseFloat(token) > 0) wrong++;
      if (!held?.length || !all.length) continue;
      const simple = fractions.get(names[i]), sign = p[1] === '-heal' ? 1 : -1;
      const gift = gifts[i] && given && (given.get(gifts[i].who) || gifts[i].other);
      if (simple || gift) {
        // Any less simple share would blur whether half of an odd maximum is cut
        // down or up. The last of its HP can be less than a whole share.
        const amounts = gift ? lastOf(gifts[i].last, gift).map(got) : simple.amount ? [simple.amount] :
          simple.parts.map(by => Math.max(1, Math.floor(max * by + 1e-9)) * (simple.grows ? times[i] : 1)), most = Math.max(...amounts);
        hidden = all.filter(hp => held.some(from => {
          const moved = (hp - from) * sign;
          return amounts.includes(moved) || hp === max && moved <= most;
        }));
      } else if (!/^\-(heal|damage)$/.test(p[1])) continue;
      else hidden = all.filter(hp => held.some(from => (hp - from) * sign > 0));
      if (!hidden.length) { wrong++; hidden = all; }
    }
    return wrong;
  };
}

// The spread nearest this one with one stat at another value and the rest as
// they are. A full budget takes the points for one stat from another, and a new
// nature moves two: either undoes hits already matched. Another nature can often
// pay for all of them. Nothing where none does. An attack no move uses is free,
// and so is what the caller says. With a range, the nearest value in it will do.
export function heldSpread(battle, set, stat, wanted, natures, training, free, range = [wanted, wanted]) {
  set = training.settled?.(set) ?? set;
  const { baseStats } = battle.dex.species.get(set.species);
  const value = (s, nature, v, iv) => battle.statModify(baseStats,
    { ...set, nature, evs: { ...set.evs, [s]: v }, ivs: { [s]: iv } }, s);
  const own = s => set.ivs?.[s] ?? training.ivCap;
  const used = category => (set.moves || []).some(m => battle.dex.moves.get(m).category === category);
  const held = STAT_IDS.filter(s => s === stat || !free?.has(s) &&
    (s !== 'atk' && s !== 'spa' || used(s === 'atk' ? 'Physical' : 'Special')));
  const others = held.filter(s => s !== stat);
  const goals = new Map(others.map(s => [s, value(s, set.nature, set.evs[s], own(s))]));
  const step = training.evs ? 4 : 1;
  let best;
  for (const nature of natures) {
    const evs = { ...set.evs }, ivs = { ...set.ivs };
    let moved = nature === set.nature ? 0 : 1, left = training.budget, off = 0;
    // The others first, then the stat itself with what they leave.
    for (const s of [...others, stat]) {
      const [least, most] = s === stat ? range : [goals.get(s), goals.get(s)];
      let found = nature === set.nature && s !== stat && { v: evs[s], iv: ivs[s] };
      for (const iv of found ? [] : training.evs ? new Set([own(s), topIv(training, set, s), ...(s === stat ? [training.ivsOf(set, s)[0]] : [])]) : [own(s)]) {
        for (let v = 0; v <= Math.min(training.cap, left); v += step) {
          const now = value(s, nature, v, iv);
          if (now > most) break;
          if (now < least) continue;
          const far = s === stat ? Math.abs(now - wanted) : 0;
          if (!found || far < found.far || far === found.far && v < found.v) found = { v, iv, far };
        }
      }
      // The end IVs can straddle the goal at zero EVs. This also
      // happens on a stat we're preserving when the new nature no
      // longer lowers it.
      if (!found && training.evs) {
        for (const iv of training.ivsOf(set, s)) {
          const now = value(s, nature, 0, iv);
          if (now < least || now > most) continue;
          const far = s === stat ? Math.abs(now - wanted) : 0;
          if (!found || far < found.far) found = { v: 0, iv, far };
        }
      }
      left -= found ? found.v : Infinity;
      if (left < 0) break;
      if (s === stat) off = found.far;
      moved += Math.abs(found.v - set.evs[s]);
      evs[s] = found.v;
      if (training.evs && found.iv !== undefined) ivs[s] = found.iv;
    }
    if (left < 0) continue;
    for (const s of STAT_IDS) if (!held.includes(s)) { evs[s] = Math.min(evs[s], left); left -= evs[s]; }
    if (!best || off < best.off || off === best.off && moved < best.moved) best = { off, moved, patch: { nature, evs, ...(training.evs && { ivs }) } };
  }
  return best?.patch;
}

// The IVs decide the type of a Hidden Power. Those nearest this set's that give
// it another one, with every stat the battle has read left as it is, or as near as
// they can: a Speed as low as it gets is one more with the odd IV of a Grass.
export function typedSpread(battle, set, name, training, free, toggle = []) {
  if (!training.evs || !set.ivs) return;
  const { baseStats } = battle.dex.species.get(set.species), { type } = battle.dex.moves.get(name);
  const used = category => (set.moves || []).some(m => battle.dex.moves.get(m).category === category);
  const value = (s, v, iv) => battle.statModify(baseStats, { ...set, evs: { ...set.evs, [s]: v }, ivs: { [s]: iv } }, s);
  const own = s => set.ivs[s] ?? training.ivCap;
  const loose = STAT_IDS.filter(s => free?.has(s) || (s === 'atk' || s === 'spa') && !used(s === 'atk' ? 'Physical' : 'Special'));
  const adjusted = (s, flip) => {
    const iv = own(s) ^ flip ^ (toggle.includes(s) ? 2 : 0), goal = value(s, set.evs[s], own(s));
    if (loose.includes(s)) return [s, { iv, v: set.evs[s], off: 0 }];
    let found;
    for (let v = 0; v <= training.cap; v += 4) {
      const off = Math.abs(value(s, v, iv) - goal), nearer = off - (found?.off ?? Infinity);
      if (nearer < 0 || nearer === 0 && Math.abs(v - set.evs[s]) < Math.abs(found.v - set.evs[s])) found = { iv, v, off };
    }
    return [s, found];
  };
  const other = new Map(STAT_IDS.map(s => adjusted(s, 1)));
  const fixed = new Map(toggle.map(s => adjusted(s, 0)));
  let best;
  for (let mask = 0; mask < 64; mask++) {
    const changed = STAT_IDS.filter((_, k) => mask >> k & 1);
    const ivs = Object.fromEntries(STAT_IDS.map(s => [s, changed.includes(s) ? other.get(s).iv : own(s)]));
    for (const [s, x] of fixed) if (!changed.includes(s)) ivs[s] = x.iv;
    if (battle.dex.getHiddenPower(ivs).type !== type) continue;
    const evs = { ...set.evs };
    for (const [s, x] of fixed) evs[s] = x.v;
    for (const s of changed) evs[s] = other.get(s).v;
    let over = STAT_IDS.reduce((sum, s) => sum + evs[s], -training.budget);
    for (const s of loose) { const take = Math.max(0, Math.min(over, evs[s])); evs[s] -= take; over -= take; }
    if (over > 0) continue;
    let off = changed.reduce((sum, s) => sum + other.get(s).off, 0);
    for (const [s, x] of fixed) if (!changed.includes(s)) off += x.off;
    const cost = off * 1e4 + changed.length * 4 + STAT_IDS.reduce((sum, s) => sum + Math.abs(evs[s] - set.evs[s]), 0);
    if (!best || cost < best.cost) best = { cost, patch: { ivs, evs } };
  }
  return best?.patch;
}

const donorOf = line => line?.left || line?.shared?.dealt || line?.gift;

// If the donor had itself gained HP, its maximum may have been
// fitted to an earlier transfer. Another recipient of that transfer
// can need a different item for both amounts to fit.
export function otherRecipients(history, end) {
  const others = new Map(), donors = new Set([end.gift.who]);
  for (const line of history) {
    if (line.who === end.gift.who && line.transfer && !line.delayed) donors.add(line.gift.who);
  }
  for (const line of history) {
    const { slot } = line;
    if (line.kind === '-heal' && slot && slot !== end.slot && slot !== end.gift.slot &&
        donors.has(donorOf(line)?.who)) others.set(slot, line.turn);
  }
  return others;
}

// Showdown sometimes requires the builder to signal an intentional level
// or spread. Try a one-point edit to an invalid guess, followed by the
// validator probe's investment. Never change a supplied or pinned spread.
function legalStart(validator, set, guesses, training) {
  const accepts = patch => legalSet(validator, { ...set, ...patch });
  if (accepts(guesses[0])) return;
  for (const guess of guesses) {
    if (accepts(guess)) return guesses.unshift(guess);
    for (const stat of STAT_IDS) {
      for (const change of [1, -1]) {
        const n = guess.evs[stat] + change;
        if (n < 0 || n > training.cap) continue;
        const patch = { ...guess, evs: { ...guess.evs, [stat]: n } };
        if (accepts(patch)) return guesses.unshift(patch);
      }
    }
  }
  const probe = { nature: set.nature || 'Serious', evs: fullEvs({ hp: 1 }) };
  if (accepts(probe)) guesses.unshift(probe);
}

// Ask Showdown which options the proposed lead has before a move.
function asLead(formatid, set, ask) {
  const battle = new Battle({ formatid });
  try {
    for (const side of ['p1', 'p2']) battle.setPlayer(side, { name: side, team: [{ ...set }] });
    const mon = battle.sides[0].pokemon[0];
    mon.isActive = true;
    return ask(mon);
  } finally { battle.destroy(); }
}

// A guessed item can announce itself, refuse a choice or force one. An
// earlier hit can hide the announcement until the new spreads fit it.
// Rotate the guesses for this search only, keeping every candidate in evidence.
export async function retryEquipment(gear, start, first, { dex, difference, refit }) {
  const showsItself = ({ sets, ...trial }) => {
    if (!trial.built.report.diffs.length) return false;
    const { actual, refused = [] } = difference(trial), says = String(actual);
    return [...gear].some(([slot, worn]) => {
      const set = sets[slot.s][slot.i], field = ['item', 'ability'].find(field => set[field] !== start.sets[slot.s][slot.i][field]), name = set[field];
      const by = name && (says.includes(name) || refused.includes(`${slot.side}:${slot.i}`) || field === 'item' && dex.items.get(name).isChoice &&
        new RegExp(`^\\|move\\|${slot.side}[a-d]: `).test(says) && identName(says.split('|')[2]) === slot.name) && worn.find(x => x.patch[field] === name);
      if (!by) return false;
      by.names.shift();
      const left = worn.filter(x => x.names.length);
      return left.length ? gear.set(slot, left) : gear.delete(slot);
    });
  };
  return showsItself(first) || showsItself(await refit(first));
}

function comparesAttacks(move) {
  return move?.onModifyMove && ['atk', 'spa'].every(stat => new RegExp(`getStat\\(["']${stat}["']`).test(String(move.onModifyMove)));
}

function hypotheses({ formatid, known, sets, observed, battleDate, pin, unmasked }) {
  const dex = Dex.forFormat(formatid);
  const usage = formatGuesses(formatid, battleDate);
  // A proposed disguise can give the same displayed name two
  // distinct maxima. Seed each set from its own entrance.
  const maxima = maxHpFromLog(unmasked ?? observed);
  // Use the same actors to choose a move variant and to repair its
  // hits. The apparent target can resist what hit its impersonator.
  if (!unmasked && observed.some(line => line.startsWith('|replace|'))) unmasked = unmaskIllusion(observed).lines;
  const model = new Battle({ formatid });
  const current = TeamValidator.get(formatid);
  // An event or the type of a Hidden Power can fix IVs. An edit that asks for
  // another is no legal set, so the lowest one to ask for is not always zero.
  const allowed = new Map();
  const ivsOf = (set, stat, all = false) => {
    const key = JSON.stringify([set.species, set.ability, set.moves, set.hpType, stat, { ...set.ivs, [stat]: undefined }]);
    if (!allowed.has(key)) {
      const legal = legalIvs(current, set, stat, training.ivCap);
      // Through Gen 5 the second bit of each IV makes the power of a Hidden Power, so prefer it at full power.
      const strong = dex.gen < 6 && set.moves?.some(move => dex.moves.get(move).id.startsWith('hiddenpower')) ? legal.filter(iv => iv & 2) : [];
      allowed.set(key, { legal, preferred: strong.length ? strong : legal });
    }
    return all ? allowed.get(key).legal : allowed.get(key).preferred;
  };
  const training = { ...trainingFor(formatid), ivsOf };
  // Edits start from the IVs the set has in battle, also where it leaves them to Showdown.
  const given = new Map();
  training.settled = (set) => {
    if (!training.evs) return set;
    const key = JSON.stringify([set.species, set.ability, set.moves, set.hpType, set.ivs]);
    if (!given.has(key)) given.set(key, ivsLeftOpen(current, set, training.ivCap));
    return given.get(key) ? { ...set, ivs: { ...given.get(key) } } : set;
  };
  const old = usage && usage.format !== baseFormat(formatid) ? TeamValidator.get(usage.format) : null;
  const slots = [];
  const clause = current.ruleTable.has('itemclause') && dex.formats.get('itemclause').onValidateTeam;
  const popular = new Map();
  for (const row of Object.values(usage?.sets || {})) {
    for (const item of row.items) popular.set(item, (popular.get(item) || 0) + 1);
  }
  // Even an uncredited immunity can come from an item. Keep its
  // hint for the opening guess, but let the search try other types.
  const variantLines = (unmasked ?? observed).map(line => line.startsWith('|-immune|') ? '|' : line);
  const struggled = observed.filter(line => /^\|move\|[^|]+\|Struggle\|/.test(line)).map(line => line.split('|')[2]);
  const teams = sets.map((team, s) => team.map((set, i) => {
    if (known[s]) return set;
    // Unpacking a team can omit its default level. The private
    // stat probes need the level the validator will play it at.
    if (!set.level) set = withBoxes(set, { level: current.ruleTable.defaultLevel });
    // What its teammates are known to hold can be all that the clause lets the team have of it.
    const shown = clause && set.boxes?.item === 'assumed' ? team.filter(other => other.item && other.boxes?.item !== 'assumed') : [];
    const taken = shown.map(other => other.item).filter(item => clause.call(current, [...shown, { ...set, item }], current.format, {})?.length);
    if (taken.length) set = Object.defineProperty({ ...set }, 'boxes', { value: { ...set.boxes, barredItems: [...set.boxes.barredItems || [], ...taken] } });
    const side = `p${s + 1}`;
    const name = set.name || set.species;
    const pinned = pin?.id === `${side}:${i}`;
    // A whole set was supplied for this slot. Even moves with multiple
    // variants sharing their public ID must stay exactly as supplied.
    if (pinned && !set.boxes) return withBoxes(set, { evs: pin.evs });
    const prior = usage?.sets[broughtSpecies(dex, set.species)];
    const species = dex.species.get(set.species);
    const max = maxima.get(`${side} ${name}`);
    const usual = usualSpreads(usage?.spreads, dex, set);
    // A hit can fit either category until several recoveries later.
    // Prefer a common spread trained for the other revealed attacks
    // when they all use the same category. Ignore guessed moves.
    if (!pinned && training.evs && usual.length > 1) {
      const shown = set.moves.filter(m => !set.boxes?.standIns?.includes(m)).map(m => dex.moves.get(m));
      if (shown.some(comparesAttacks)) {
        const fixed = shown.filter(m => m.category !== 'Status' && !comparesAttacks(m));
        if (fixed.length && fixed.every(m => m.category === fixed[0].category)) {
          const [more, less] = fixed[0].category === 'Special' ? ['spa', 'atk'] : ['atk', 'spa'];
          const at = usual.findIndex(g => g.evs[more] > g.evs[less]);
          if (at > 0) usual.unshift(...usual.splice(at, 1));
        }
      }
    }
    const spreads = pinned ? [
      ...(pin.seeds || []).map(seed => ({ ...seed, evs: pin.evs })),
      ...[...new Set([...usual.map(u => u.nature), ...dex.natures.all().map(n => n.name)])]
        .map(nature => ({ evs: pin.evs, nature })),
    ] : [...usual, {
      evs: defaultSpread(dex, set, undefined, training.evs ? 252 : training.cap, training.budget),
    }];
    if (max && !pinned) {
      // As elsewhere in the search, a printed maximum only seeds a guess.
      let hp = hpGuess(model, set, max);
      let ivs;
      // Some private openings show a maximum no investment can reach
      // with the default IV. Ask Showdown about the other IVs too.
      if (hp === undefined && training.evs && !species.maxHP) {
        for (let iv = training.ivCap; iv >= 0; iv--) {
          ivs = { ...set.ivs, hp: iv };
          hp = hpGuess(model, { ...set, ivs }, max);
          if (hp !== undefined) break;
        }
      }
      if (hp !== undefined) for (const u of spreads) {
        u.evs = invest(u.evs, 'hp', hp, training.budget);
        if (ivs) u.ivs = ivs;
      }
    }
    // A previous regulation has no meaningful ranking for newly legal items.
    const extra = old && set.boxes?.item === 'assumed' ? dex.items.all().filter(item =>
      (!item.megaStone || item.megaStone[species.baseSpecies]) &&
      !current.checkItem({ ...set, item: item.name }, item, {}) &&
      old.checkItem({ ...set, item: item.name }, old.dex.items.get(item.id), {})).map(it => it.name) : [];
    const barred = set.boxes?.barredItems || [], required = requiredItems(current, set.species);
    // A required item is as good as shown. For an unsettled disguise,
    // retry every item suggested by the log, even one missing from usage.
    // A hit can use up its user's item silently. Start with one
    // whose type fits the hits, preferring a strong same-type move.
    const spent = set.boxes?.spent;
    const used = spent ? variantsByHits(dex, unmasked ?? observed, side, name, spent, spent.items)
      .sort((a, b) => b.fits - a.fits || species.types.includes(b.type) - species.types.includes(a.type) || b.basePower - a.basePower)
      .filter(x => canHold(current, set, dex.items.get(x.name))).map(x => x.name) : [];
    const items = set.boxes?.item === 'assumed' && required?.size !== 1
      ? [...new Set([...(set.boxes.assumedItems || []), ...used, ...(prior?.items || []), '', ...extra, set.item]
        .map(id => dex.items.get(id).name || ''))].filter(item => !barred.includes(item) && (required?.has(item) ?? true)) : [];
    const abilities = set.boxes?.ability === 'assumed' ? formatAbilities(current, set) : [];
    const guesses = spreads.map(({ evs, nature, ivs }) => ({
      evs: fullEvs(evs), nature: set.nature || nature || 'Serious', ...(ivs && { ivs }),
    }));
    // Typed moves and event sets may require particular IVs. Let the
    // validator fill them if the first proposed IVs conflict.
    while (pinned && guesses.length > 1 && !legalSet(current, { ...set, ...guesses[0] })) guesses.shift();
    // The IVs of a typed move can take a point of HP off the maximum printed.
    if (max && training.evs && !pinned) for (const guess of guesses) {
      const filled = { ...set, ...guess, ...(guess.ivs && { ivs: { ...guess.ivs } }) };
      // A low maximum can suggest an HP IV incompatible with the
      // other IVs of a typed move. Start again with the validator's
      // own choices before looking for a compatible combination.
      if (current.validateSet(filled, {})?.length && guess.ivs) {
        delete guess.ivs;
        filled.ivs = set.ivs && { ...set.ivs };
        current.validateSet(filled, {});
      }
      if (hpAt(model, species, filled, guess.evs.hp) === max) continue;
      let hp = hpGuess(model, filled, max);
      // Other IVs can give it the same type and leave that point where it is.
      const typed = hp === undefined && set.moves.map(name => dex.moves.get(name)).find(move => move.id === 'hiddenpower' && move.type !== 'Normal');
      const masks = typed ? Array.from({ length: 64 }, (_, mask) => STAT_IDS.filter((_, k) => mask >> k & 1)).sort((a, b) => a.length - b.length) : [];
      for (const lower of masks) {
        const ivs = Object.fromEntries(STAT_IDS.map(s => [s, training.ivCap - lower.includes(s)]));
        if (dex.getHiddenPower(ivs).type !== typed.type || !legalSet(current, { ...filled, ivs })) continue;
        hp = hpGuess(model, { ...filled, ivs }, max);
        if (hp === undefined) continue;
        filled.ivs = ivs;
        break;
      }
      if (hp !== undefined) Object.assign(guess, { evs: invest(guess.evs, 'hp', hp, training.budget), ivs: TeamValidator.fillStats(filled.ivs, training.ivCap) });
    }
    // Matching the printed maximum may spend the last EV, so check
    // the actual opening spread after any IV and investment edits.
    if (training.evs && !pinned) legalStart(current, set, guesses, training);
    // Rank further items by what the simulator asked about near the
    // mismatch. An untried item is still in the evidence domain.
    const extraItems = (queries, like = null) => {
      if (!queries || !items.length) return [];
      const recent = [...queries.values()].reverse().map(events => !like ? events :
        new Set([...events].filter(event => effectMatchesLooked(dex, 'item', like, new Set([event])))));
      return dex.items.all().filter(item => item.exists && !items.includes(item.name) && (!item.megaStone || item.megaStone[species.baseSpecies])
        && canHold(current, set, item))
        .map(item => ({ item, rank: recent.findIndex(events => effectMatchesLooked(dex, 'item', item.id, events)) }))
        .filter(x => x.rank !== -1)
        .sort((a, b) => a.rank - b.rank || (popular.get(b.item.id) || 0) - (popular.get(a.item.id) || 0))
        .map(x => x.item.name);
    };
    const variants = moveVariants(dex, set, prior, variantLines, side);
    const working = abilities.filter(ability => !asLead(formatid, { ...set, ability, item: 'Leftovers' }, p => p.ignoringItem()));
    slots.push({ s, i, name, side, items, abilities, guesses, pinned, max, extraItems, variants, working });
    // A forced move late in a stay may reveal an item needed for
    // earlier damage. Try the lock before fitting those hits.
    if (!pinned && items.length && !clause && struggled.some(who => identSide(who) === side && identName(who) === name)) {
      const choice = item => item.isChoice && canHold(current, set, item);
      const item = items.map(name => dex.items.get(name)).find(choice) || dex.items.all().find(choice);
      if (item) {
        slots.at(-1).guessedLock = true;
        return withBoxes(set, { ...guesses[0], item: item.name });
      }
    }
    // A guessed ability can suppress a visible item effect.
    // A guessed item can hide the transformation the player used.
    // Prefer a compatible start, leaving every candidate available.
    if (!pinned && set.boxes?.item === 'read' && set.item && working.length && !working.includes(set.ability) &&
        observed.some(line => line.startsWith('|-') && tagsOf(line).from === 'item: ' + set.item &&
          line.split('|')[2]?.startsWith(side) && identName(line.split('|')[2]) === name) &&
        legalSet(current, { ...set, ...guesses[0], ability: working[0] })) {
      return withBoxes(set, { ...guesses[0], ability: working[0] });
    }
    if (!pinned && set.boxes?.teraType === 'read' && set.item && items.includes('') &&
        !asLead(formatid, set, p => p.canTerastallize) && legalSet(current, { ...set, ...guesses[0], item: '' })) {
      return withBoxes(set, { ...guesses[0], item: '' });
    }
    // A move may gain its user's type through an unannounced ability.
    // Try that before compensating with a different defence on the target.
    if (!pinned && training.evs && set.boxes?.shownMoves?.length) for (const ability of abilities) {
      if (ability === set.ability || !dex.abilities.get(ability).onModifyType) continue;
      const changes = asLead(formatid, { ...set, ability }, mon => set.boxes.shownMoves.some(shown => {
        const move = dex.getActiveMove(shown);
        if (move.category === 'Status' || mon.hasType(move.type)) return false;
        mon.battle.singleEvent('ModifyType', mon.getAbility(), mon.abilityState, mon, null, move, move);
        return mon.hasType(move.type) && variantsByHits(dex, unmasked ?? observed, side, name, move, [move])
          .some(hit => hit.fits === hit.all);
      }));
      if (changes && legalSet(current, { ...set, ...guesses[0], ability })) return withBoxes(set, { ...guesses[0], ability });
    }
    return withBoxes(set, guesses[0]);
  }));
  model.destroy();
  return { teams, slots, training, ...searchContext(observed, unmasked) };
}

const TRIALS_PER_TURN = 28, MOST_TRIALS = 740;
// A search that gets no further begins again with other dice. After that it goes on from the best
// there is with more trials, for as long as that reaches a later turn.
const STARTS = 3, FRESH_SEED = 100, WIDER = 4, MOST_PASSES = 8;
const searchWork = () => ({ rounds: 0, rebuilds: 0, reused: 0, probes: 0, backtracks: 0, dieBacktracks: 0, passes: 0, fallback: 0 });

// Keep failed trials within a budget of log lines and draws. Edits
// and redraws have separate queues so a long scan of new teams cannot
// displace the redraws that other orders will ask for again.
function failedTrials(limit, charge) {
  const saved = new Map();
  let size = 0;
  const weight = result => charge(result.rawLog.length + result.dice.length);
  return {
    get: input => saved.get(input),
    add(input, result) {
      saved.set(input, result);
      size += weight(result);
      while (size > limit) {
        const [key, old] = saved.entries().next().value;
        size -= weight(old);
        saved.delete(key);
      }
    },
  };
}

/**
 * Looks for teams, choices and dice under which Showdown prints the replay. No trial removes a set
 * from the evidence. `opening` returns after the first search, of at most that many trials where it
 * is a number. What it returns goes on with `more`, which takes what to stop at between two searches.
 */
export async function searchReplay(options, { priorityPools = false, opening = false } = {}) {
  if (priorityPools) {
    const sets = options.sets.map((team, s) => options.known?.[s] ? team :
      guessTeam(options.formatid, team, options.battleDate, { trial: true }));
    if (sets.some(team => team.some(set => !set))) return null;
    options = { ...options, sets };
  }
  const start = { ...hypotheses(options), valid: new Map(), shares: new Map(), trialPlan: {},
    retries: { redraw: new WeakMap(), full: new WeakMap(), failed: failedTrials(256, n => Math.max(1, Math.ceil(n / 1024))) } };
  if (priorityPools && start.teams.some((team, s) => !checkedTeam(options.formatid, team, `p${s + 1}`, { trial: true }))) return null;
  const { onProgress = () => {}, sampleSeed = 1, budgetScale = 1 } = options, work = searchWork();
  let best, capped = false;
  const search = async (from, given) => {
    const trial = await searchFrom({ ...options, budgetScale, sampleSeed: from?.sampleSeed ?? sampleSeed, ...given }, start, from);
    if (trial.built.held) throw new Error('a held play is no answer');
    for (const key of Object.keys(work)) work[key] += trial.work[key];
    capped ||= trial.capped;
    if (!best || better(trial.resume.score, best.resume.score)) best = trial;
    return trial.resume;
  };
  const steps = async function* () {
    const over = () => best.built.report.complete || Date.now() >= (options.deadline ?? Infinity);
    const short = Number(opening) > 1;
    let last = await search(null, short && { openingTrials: opening });
    yield;
    if (short) yield await search(best.resume);
    if (options.maxTrials != null) return;
    for (let n = 1; n < STARTS && !priorityPools && !over(); n++) {
      onProgress('Starting the replay over with other dice.');
      const next = await search(null, { sampleSeed: sampleSeed + n * FRESH_SEED }), [a, b] = [last, next].map(trial => trial.built.report.diffs?.[0]);
      yield;
      // Where other dice end at the very same two lines, more of them would too.
      if (!over() && a.turn === b.turn && a.index === b.index && a.index >= 0 && a.expected === b.expected && a.actual === b.actual) break;
      last = next;
    }
    for (let pass = 0, turn = -1; pass < MOST_PASSES && !over() && (pass < 2 || best.resume.score[0] > turn); pass++) {
      turn = best.resume.score[0];
      onProgress(`Searching on from turn ${turn} with ${WIDER} times the teams.`);
      yield await search(best.resume, { budgetScale: budgetScale * WIDER });
    }
  };
  const outcome = () => {
    const { resume, ...result } = best;
    return { ...result, work, capped };
  };
  // Go on to the end, or until what is best says to stop.
  const all = steps(), run = async until => {
    while (!(await all.next()).done) if (until?.(outcome())) return { ...outcome(), more: run };
    return outcome();
  };
  if (!opening) return run();
  const first = await run(() => true);
  return first.built.report.complete ? { ...first, more: undefined } : first;
}

async function searchFrom(options, { teams, slots, training, valid, shares, turns, visible, difference, retries, trialPlan }, resume) {
  const { formatid, observed, channel, known, playerNames, sampleSeed, onProgress = () => {},
    maxProbes = 4000, deadline = Infinity, budgetScale = 1 } = options;
  const validator = TeamValidator.get(formatid);
  const clause = validator.ruleTable.has('itemclause') && validator.dex.formats.get('itemclause').onValidateTeam;
  const tried = new Set(), halves = {}, readings = new WeakMap();
  // Several fits start at the very same trial, with the same dice
  // and first difference. A later drain or recoil can teach us how a
  // share is rounded. Re-read the trial if either answer has changed.
  const hitsOf = async (trial, diff) => {
    let saved = readings.get(trial);
    if (!saved || saved.gain !== halves[1] || saved.loss !== halves[-1]) {
      const read = await readHits(trial, slots, turns, channel, diff, halves);
      readings.set(trial, saved = { read, gain: halves[1], loss: halves[-1] });
    } else count('hit readings reused');
    // Keep each fit's scratch tables off the saved observations.
    const { read } = saved;
    return { ...read, hits: read.hits.map(hit => hit.exact ? { ...hit, exact: { ...hit.exact } } : hit) };
  };
  const work = searchWork();
  const maxTrials = ((options.maxTrials ?? options.openingTrials) ||
    Math.min(MOST_TRIALS, 140 + turns.length * TRIALS_PER_TURN)) * budgetScale;
  const trials = () => work.rebuilds + work.reused;
  const done = () => trials() >= maxTrials || Date.now() >= deadline;
  const pack = (team, s) => {
    const key = Teams.pack(team);
    if (!valid.has(key)) {
      const legal = checkedTeam(formatid, team, `p${s + 1}`, { trial: true });
      // Before 7ad9c4519 the validator retained an explicit gender even
      // on a genderless species. Keep the public entrance after validation
      // so the simulator sees the same gender throughout the battle.
      if (legal && validator.dex.gen <= 5 && options.battleDate && options.battleDate < '2025-09-25T19:28:06.000Z') {
        for (const [i, set] of legal.entries()) {
          const shown = options.sets[s][i];
          if (set.gender !== 'N' || shown?.species !== set.species || !['M', 'F'].includes(shown.gender)) continue;
          if (observed.some(line => {
            const [, kind, who, details] = line.split('|');
            return (kind === 'switch' || kind === 'drag') && identSide(who) === `p${s + 1}` &&
              identName(who) === (shown.name || shown.species) && details.split(', ').includes(shown.gender);
          })) set.gender = shown.gender;
        }
      }
      valid.set(key, legal && Teams.pack(legal));
    }
    return valid.get(key);
  };
  // One that flinched or slept never said what it had chosen.
  const unsaid = (turn, whom) => !turns[turn].some((line) => {
    const [, kind, who, , move] = line.split('|');
    return who === whom && (kind === 'move' || kind === 'cant' && move);
  });
  // A move that failed only in the trial can go by what its target had chosen (Sucker
  // Punch), and by the priority of that (Upper Hand). One knocked out before it acted
  // never showed it.
  const missedChoice = ({ turn, expected, actual }) => {
    const [want, got] = [expected, actual].map(line => String(line).split('|'));
    return failedOnlyIn(got, want) && unsaid(turn, want[4]);
  };
  // A Pokemon that could not move, hit itself or fainted first never shows what it
  // chose, and when it would have moved can depend on that: walk every choice of such
  // a turn where its place in the order is wrong, or was right only under
  // another choice than the first. A move printed without its target hides that too.
  const unshown = (base) => {
    const d = base?.built.report.diffs?.[0];
    const still = d && turns[d.turn]?.filter(l => l.startsWith('|cant|') || l.startsWith('|-damage|') &&
      tagsOf(l).from === 'confusion').map(l => l.split('|')[2]);
    if (!still) return false;
    const lines = [d.expected, d.actual].map(String);
    const ordered = lines.every(opensMoveAct);
    const [want, got] = lines.map(l => l.split('|'));
    const silent = ordered && !turns[d.turn].some(l => opensMoveAct(l) && l.split('|')[2] === got[2]);
    // What a move that never came would have used up ends right there (Charge).
    const [, stopped, idle] = String(turns[d.turn][d.index - 1]).split('|');
    if (stopped === 'cant' && [want, got].some(p => p[1]?.startsWith('-') && p[2] === idle)) return true;
    if (want[1] === 'move' && [1, 2, 3].every(i => want[i] === got[i]) && (!want[4] || missedChoice(d))) return true;
    // A choice can still be queued after its user fainted.
    if (failedOnlyIn(got, want) && turns[d.turn].slice(0, d.index).some(l => l.startsWith('|faint|'))) return true;
    if (!still.length && !silent) return false;
    return base.built.pins?.variants?.[d.turn] ||
      ordered && (silent || lines.some(l => still.includes(l.split('|')[2])));
  };
  // Whose moves one has as a turn begins: those of the Pokemon it transformed into, or its own.
  const copiedBy = (slot, turn) => {
    const is = (who, x) => identSide(who) === x.side && identName(who) === x.name;
    const [, kind, , into] = (turns.slice(0, turn).flat().findLast(line => /^\|(?:switch|drag|-transform)\|/.test(line) && is(line.split('|')[2], slot)) || '').split('|');
    return kind === '-transform' && slots.find(x => is(into, x)) || slot;
  };
  // The guessed moves that can get a choice refused: those beside the move it showed (Last
  // Resort), unless its item holds it to another one, and that same move guessed for a foe
  // that knows Imprison, or for the one that foe turned into.
  const refusedFor = trial => {
    const { turn, actual, refused = [] } = difference(trial), [, kind, who, effect, stopped] = String(actual).split('|');
    // One left with nothing but Struggle was refused it as well, and so was one whose choice
    // came to nothing in battle.
    const struggled = (kind === '-activate' && effect === 'move: Struggle' || kind === 'cant' && effect.startsWith('move: ') && stopped) && slots.find(x => x.side === identSide(who) && x.name === identName(who));
    return (struggled ? [struggled] : slots.filter(x => refused.includes(`${x.side}:${x.i}`))).flatMap(slot => {
      const set = trial.sets[slot.s][slot.i];
      // Even a refused move had to be selectable before the turn began.
      const shown = (turns[turn] || []).flatMap(line => {
        const [, kind, who, move, tried] = line.split('|');
        if (identSide(who) !== slot.side || identName(who) !== slot.name) return [];
        if (kind === 'move') return [move];
        return kind === 'cant' && tried && move.startsWith('move: ') ? [tried] : [];
      });
      // Try removing the foe's matching guess before stripping the
      // user's alternatives. A later knockout can hide one of those.
      const edits = [];
      for (const x of slots) {
        if (x.side === slot.side || !trial.sets[x.s][x.i].moves.some(m => validator.dex.moves.get(m).condition?.onFoeDisableMove)) continue;
        const owner = copiedBy(x, turn);
        if (!owner || owner === slot || owner.pinned) continue;
        const set = trial.sets[owner.s][owner.i], guessed = set.boxes?.standIns || [];
        const moves = set.moves.filter(m => !guessed.includes(m) || !shown.includes(m));
        if (moves.length && moves.length < set.moves.length) edits.push({ slot: owner, patch: { moves } });
      }
      // Dropping the user's other moves can turn a refused choice
      // into Struggle and leave only a priority move for a later turn.
      // First try keeping those moves without the item that disables one.
      const item = validator.dex.items.get(set.item);
      const moves = !slot.pinned && !item.isChoice && withoutFillers(set);
      if (moves && slot.items.length && item.onDisableMove) edits.push({ slot, patch: { item: '' } });
      if (moves) edits.push({ slot, patch: { moves } });
      return edits;
    });
  };
  const unhelped = new Map();
  // A trial can be held to the replay in what only the spreads decide (`hold.mjs`). Such a one never is the answer.
  const test = async (sets, base, retry, prior = base, hold = false) => {
    const packedTeams = sets.map(pack);
    if (packedTeams.some(x => !x)) {
      if (!base) sets.forEach((team, s) => checkedTeam(formatid, team, `p${s + 1}`, { noStart: !known[s] }));
      return;
    }
    // A full retry can have found that an earlier entrance was a
    // disguise. Keep that reading with the dice while editing the team.
    const forced = retry === 'full' ? options.forced : base?.built.forced ?? options.forced;
    const said = base?.built.said, key = [hold, said && JSON.stringify(said), ...forced || [], ...packedTeams].join('\n');
    if (!retry && tried.has(key)) return;
    tried.add(key);
    // A later search order can resume the same trial and ask for the
    // same dice search. Reconsider refused choices in the new order.
    const cache = base?.sets === sets && base.sampleSeed === sampleSeed ? retries[retry] : null;
    const direct = cache?.get(base);
    const wide = unshown(base);
    const pins = base?.built.pins, layouts = pins?.layouts ?? base?.built.layouts;
    const snapshotHint = base?.built.report.diffs?.[0]?.turn;
    // Different orders can ask for the same edit or retry. Even an
    // edit that advanced one order can fail in another. Share only the
    // simulator result. Each visit still spends a trial, reads its log,
    // and tries its own follow-ups. Disguise searches schedule competing
    // readings by rebuild count, so leave those alone.
    const short = retry !== 'full' && !direct && !pins?.proof && !options.doubts && deadline === Infinity &&
      retry && retries.failed;
    const input = short && JSON.stringify([hold, said, packedTeams, [...forced || []], sampleSeed, pins, layouts, snapshotHint, retry, wide, maxProbes]);
    const previous = direct ?? (short && short.get(input));
    const check = short && previous && globalThis.process?.env?.ENCOREABLE_VERIFY_PROBES;
    const built = previous && !check ? previous : await reconstruct({
      formatid, observed, channel, packedTeams, playerNames, sampleSeed, deadline, trialPlan, threads: 1, forced, hold, said,
      guessed: known.flatMap((k, s) => k ? [] : [`p${s + 1}`]),
      ...(retry === 'full' ? { maxProbes } : retry === 'redraw' ? {
        maxProbes: Math.min(96, maxProbes), maxBacktracks: 3, maxDieBacktracks: 1,
        maxVariants: 8, stopAtMismatch: true, fixedReadings: true,
      } : {
        // A doubles turn can need many dice. Walking many choices as well costs
        // more than the trial can tell, except where the choice is what is asked.
        // Spreads worked out for a whole battle, with other Speeds, deal every die anew.
        maxProbes: Math.min(retry === 'speeds' ? 384 : wide && retry !== 'walk' ? 32 : 96, maxProbes), maxBacktracks: 0, maxDieBacktracks: 0,
        maxVariants: retry === 'walk' ? 96 : wide ? 24 : 4, stopAtMismatch: true, fixedReadings: true,
      }),
      // Where no roll of a hit comes near, no die before it is why.
      ...(retry !== 'full' && { directed: 0.03 }),
      pins, settledRolls: retry === 'rolls',
      // An unseen choice keeps its number only under the layout it was found in.
      layouts,
      // When one slot changes, the first disagreement often stays on
      // this turn. Save the new team's state there on its way through.
      snapshotHint,
    });
    if (built !== previous && built.pins) built.pins = { ...built.pins, layouts: built.layouts };
    Object.assign(built, { held: hold, said });
    if (!direct && !hold) cache?.set(base, built);
    if (previous) {
      if (check) verifyTrial(previous, built, 'repeated trial');
      if (short) count(retry ? 'repeated retries reused' : 'repeated edits reused');
      work.reused++;
    } else {
      if (short && !built.report.complete) short.add(input, built);
      work.rebuilds++;
      for (const k of ['probes', 'backtracks', 'dieBacktracks']) work[k] += built.cost[k];
    }
    learnShares(shares, built.log, validator.dex);
    const rank = score(built, channel);
    const trial = { sets, built, score: rank, sampleSeed };
    // An edit can move the dice after it. Durations drawn before then come out
    // another length, which says nothing about the edit: draw them again. The
    // search does so itself for a team that gets further than the best one.
    let drawn = trial;
    const shifted = base?.score && !retry && rank[0] < base.score[0] && shiftedPins(base.built, built);
    if (shifted) {
      const again = await test(sets, { built: { ...base.built, pins: shifted } }, 'align', undefined, hold);
      if (better(again.score, rank)) drawn = again;
    }
    let latest = drawn;
    for (let from = 0, left = 12; left && (retry === 'speeds' || drawn !== trial) && drawn.score[0] !== null && drawn.score[0] < prior?.score?.[0]; left--) {
      const followed = followedPins(prior.built, latest.built, from);
      if (!followed) break;
      from = followed.turn;
      latest = await test(sets, { built: { ...prior.built, pins: followed.pins } }, 'align', undefined, hold);
      if (better(latest.score, drawn.score)) drawn = latest;
    }
    // A changed tie can move an earlier damage draw. A recovery
    // several turns later can be the first line to distinguish it.
    if (retry === 'speeds' && drawn.score[0] < prior?.score?.[0] && Number.isFinite(drawn.score[2]) && drawn.built.pins) {
      const read = await hitsOf(drawn, difference(drawn));
      const pins = fittedPins(drawn.built, read);
      if (pins) {
        const again = await test(sets, { built: { ...drawn.built, pins } }, 'rolls', undefined, hold);
        if (better(again.score, drawn.score)) drawn = again;
      }
    }
    // It can also put a Pokemon that never showed its choice out of place on a
    // turn the team before it got right: walk the choices of that turn. A spot
    // where that did not help four times is left alone.
    if (base?.score && !retry && !hold && better(base.score, drawn.score) && unshown(drawn)) {
      const { turn, index } = drawn.built.report.diffs[0], spot = `${turn}|${index}`;
      const failed = unhelped.get(spot) || 0;
      const again = failed < 4 && await test(sets, drawn, 'walk', undefined, hold);
      if (again && better(again.score, drawn.score)) drawn = Object.assign(again, { unwalked: drawn });
      else unhelped.set(spot, failed + 1);
    }
    const unlucky = (d = difference(drawn)) => otherLength(d) || otherHits(d) || otherTarget(d, validator.dex) ||
      retry === 'speeds' && redrawAfterSpeed(d);
    while (base && (!retry || retry === 'speeds') && !better(drawn.score, best.score) && !Number.isFinite(drawn.score[2]) &&
      !drawn.built.report.complete && unlucky()) {
      const redrawn = await test(sets, drawn, 'redraw', undefined, hold);
      if (!better(redrawn.score, drawn.score)) break;
      drawn = redrawn;
    }
    // A choice Showdown refused for a guess says nothing about what was asked here: ask it
    // again without that guess.
    for (const { slot, patch } of base && !drawn.built.report.complete ? refusedFor(drawn) : []) {
      const bare = await test(replace(drawn.sets, slot, patch), drawn, undefined, undefined, hold);
      if (bare && better(bare.score, drawn.score)) return bare;
    }
    if (drawn !== trial) return drawn;
    return trial;
  };
  const fullHps = new Map();
  const fullHp = ({ species, level, evs, ivs }) => {
    const key = [species, level, evs.hp, ivs?.hp].join();
    if (!fullHps.has(key)) {
      const model = new Battle({ formatid });
      try { fullHps.set(key, hpAt(model, model.dex.species.get(species), { species, level, evs, ivs }, evs.hp)); } finally { model.destroy(); }
    }
    return fullHps.get(key);
  };
  // Move an assumed item off another slot if the validator's clause requires
  // it. Fixed equipment never moves. The whole changed team is revalidated.
  const replace = (current, slot, patch) => {
    const { s, i } = slot;
    // A maximum the replay prints stays as it is: what a patch takes from it comes from the other stats.
    const was = current[s][i], after = { ...was, ...patch };
    if (slot.max && patch.evs && patch.evs.hp < was.evs.hp && fullHp(was) === slot.max && fullHp(after) !== slot.max) {
      const evs = { ...patch.evs, hp: was.evs.hp }, [raised] = STAT_IDS.filter(x => x !== 'hp').sort((a, b) => (evs[b] - was.evs[b]) - (evs[a] - was.evs[a]));
      if (fullHp({ ...after, evs }) === slot.max) patch = { ...patch, evs: invest(evs, 'hp', evs.hp, training.budget, undefined, raised) };
    }
    const next = current.slice();
    const team = next[s] = current[s].slice();
    // A one-stat change must preserve the other IVs selected by
    // Showdown for the last legal team, including a typed move.
    if (patch.ivs && STAT_IDS.some(stat => patch.ivs[stat] == null)) {
      const packed = pack(team, s);
      const ivs = packed && Teams.unpack(packed)[i]?.ivs;
      if (ivs) patch = { ...patch, ivs: { ...ivs, ...patch.ivs } };
    }
    team[i] = withBoxes(team[i], patch);
    // Showdown takes a set with nothing invested for a mistake. One EV, or another neutral
    // nature where every point counts, says it is none and changes no stat.
    const { evs, nature } = team[i];
    if (evs && !STAT_IDS.some(stat => evs[stat])) {
      if (training.evs) team[i] = withBoxes(team[i], { evs: { ...evs, hp: 1 } });
      else if (nature === 'Serious') team[i] = withBoxes(team[i], { nature: 'Hardy' });
    }
    // A guessed move may be legal only with the old ability. Keep the
    // moves the log requires and let the team validator check the edit.
    if (!slot.pinned && !patch.moves && patch.ability && patch.ability !== was.ability) {
      const moves = withoutFillers(team[i]);
      if (moves && !legalSet(validator, team[i])) team[i] = withBoxes(team[i], { moves });
    }
    // A fitted spread can lose the EV that told the validator the lower
    // level was intentional. Restore it only on a refused trial spread.
    if (training.evs && patch.evs && !slot.pinned && was.level < validator.ruleTable.maxLevel &&
        !legalSet(validator, team[i])) {
      const stat = STAT_IDS.find(s => evs[s] < training.cap && !(evs[s] % 4));
      if (stat) team[i] = withBoxes(team[i], { evs: { ...evs, [stat]: evs[stat] + 1 } });
    }
    if (patch.item && clause) {
      for (const [j, other] of team.entries()) {
        if (j === i || other.boxes?.item !== 'assumed' || toID(other.item) !== toID(patch.item)) continue;
        if (clause.call(validator, [team[i], other], validator.format, {})?.length) team[j] = withBoxes(other, { item: '' });
      }
    }
    return next;
  };
  let best = resume || await test(teams, undefined, undefined, undefined, true);
  // A new reading of a late disguise can leave the entire opening
  // intact. Replay the earlier guesses once under the new identities,
  // keeping this reading's moves, revealed equipment and pinned sets.
  const prior = !resume && options.doubts?.previous;
  if (prior && !best.built.report.complete && !done() &&
      prior.built.report.diffs[0].turn > best.built.report.diffs[0].turn) {
    delete options.doubts.previous;
    let kept = teams;
    for (const slot of slots) {
      const { s, i } = slot, was = prior.sets[s][i], set = teams[s][i];
      if (slot.pinned || set.species !== was?.species || set.name !== was.name) continue;
      const { nature = was.nature, ...evs } = prior.picks[s][i];
      kept = replace(kept, slot, { nature, evs, ivs: was.ivs,
        ...slot.abilities.includes(was.ability) && { ability: was.ability },
        ...slot.items.includes(was.item) && { item: was.item } });
    }
    // The guesses cross readings, but the prior disguise would undo the
    // very change of identity this search is testing.
    const carried = await test(kept, { ...prior, built: { ...prior.built, forced: options.forced } }, 'redraw');
    if (carried && better(carried.score, best.score)) best = carried;
  }
  // The stats of this Pokemon that nothing shown before this line can have used.
  const unread = (slot, d) => {
    const free = new Set(['atk', 'def', 'spa', 'spd']);
    const its = who => identSide(who) === slot.side && identName(who) === slot.name;
    let move, by;
    for (const line of [...turns.slice(0, d.turn).flat(), ...turns[d.turn].slice(0, d.index)]) {
      const [, kind, who, name] = line.split('|');
      if (kind === 'move') [by, move] = [who, validator.dex.moves.get(name)];
      if (kind === '-damage' && tagsOf(line).from === 'confusion' && its(who)) for (const s of ['atk', 'def']) free.delete(s);
      // It was shown to be its best one (Protosynthesis).
      if (kind === '-start' && its(who)) free.delete(/^(?:protosynthesis|quarkdrive)(\w+)/.exec(name)?.[1]);
      // What a Substitute costs is no hit.
      if (kind !== '-damage' || !move || move.category === 'Status' || tagsOf(line).from) continue;
      const physical = move.category === 'Physical';
      if (its(by)) free.delete(move.overrideOffensiveStat || (physical ? 'atk' : 'spa'));
      if (its(who)) free.delete(move.overrideDefensiveStat || (physical ? 'def' : 'spd'));
    }
    return free;
  };
  // Every other variant of a move this slot could have. The set's IVs, and the type
  // the validator noted in it, belong to the one it has now.
  // Editing an earlier move can shift this one, or remove a
  // guessed one altogether. A copied move has no slot to find.
  const variantsOf = (slot, set) => slot.variants.map(v => {
    if (v.j < 0) return v;
    const id = validator.dex.moves.get(v.name).id;
    const j = set.moves.findIndex(m => validator.dex.moves.get(m).id === id);
    return j < 0 ? null : { ...v, j };
  }).filter(Boolean);
  const typed = (slot, { sets } = best, d = difference(best)) => {
    const set = sets[slot.s][slot.i], packed = pack(sets[slot.s], slot.s);
    const others = variantsOf(slot, set).filter(({ j, name, type }) => (j < 0 ? type !== set.hpType : name !== set.moves[j]));
    if (!others.length) return [];
    // The validator filled in the IVs a set left open.
    const ivs = set.ivs || packed && Teams.unpack(packed)[slot.i]?.ivs;
    const model = new Battle({ formatid });
    try {
      return others.map(({ j, name, type }) => (j < 0 ? { hpType: type, ivs: undefined } : { moves: set.moves.with(j, name), ivs: undefined, hpType: undefined,
        ...typedSpread(model, { ...set, ivs }, name, training, unread(slot, d)) }));
    } finally { model.destroy(); }
  };
  const { settle, solve } = heldSearch({ options, slots, training, validator, turns, visible, difference, channel, shares, halves, work, done, replace, unsaid, unread, typed, fullHp,
    play: (sets, from, retry, hold) => test(sets, from, retry, undefined, hold),
    astray: trial => { const d = difference(trial); return otherLength(d) || otherHits(d) || otherTarget(d, validator.dex) ? ['redraw'] : []; } });
  best = await solve(await settle(best));
  const unknownSpreads = sets => sets.map((team, s) => team.map((set, i) => withBoxes(set, {
    nature: options.sets[s][i].nature, evs: options.sets[s][i].evs,
  })));
  const sets = unknownSpreads(best.sets);
  const picks = best.sets.map((team, s) => team.map((set, i) => ({
    ...fullEvs(set.evs), ...(!sets[s][i].nature ? { nature: set.nature } : {}),
  })));
  onProgress(`${trials()} trial teams: ${best.built.report.complete ? 'rebuilt' : 'stopped at turn ' + best.score[0]}`);
  return { sets, picks, built: best.built, work, capped: done(), resume: best };
}
