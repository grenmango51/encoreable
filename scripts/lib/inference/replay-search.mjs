/**
 * Find one playable completion of a closed replay. The order and size of
 * this search affect the branch we find, never the possibilities we keep.
 * Every trial plays the choices and dice through Showdown. Reuse an earlier
 * trial's pins only as a starting point for the next replay.
 */
import { createRequire } from 'module';
import { baseFormat, expandedFormat } from '../formats.mjs';
import { announcedMove, battleLines, heldBefore, unmaskIllusion } from '../protocol.mjs';
import { HP_FIELD, ROLLS, SOFT_PRETURN, checksChoice, heldHit, hpRank, identName, identSide, identSlot, opensMoveAct, reconstruct, restoreItems, snapItems, splitTurns, switchAfter, tagsOf, verifyTrial } from '../reconstruct.mjs';
import { maxHpFromLog, playerOptionsFromInputLog } from '../replay-source.mjs';
import { effectMatchesLooked, installClosedLookups, rosterIndexOf } from './equipment.mjs';
import { bodyOf, checkedTeam, guessTeam, happinessFor, hpAt, hpGuess, ivsLeftOpen, legalIvs, legalSet, replayMovePool, trainingFor, variantsByHits, zMoveOptions } from '../replay-teams.mjs';
import { broughtSpecies, formatAbilities, formatGuesses, requiredItems, usualSpreads } from './usage.mjs';
import {
  STAT_IDS, aliveOf, candidateNatures, closestSpread, defaultSpread, freshKnowledge, fullEvs,
  intersectKnowledge, orderSpeeds, spreadAt, tighten, valuesOfKnowledge,
} from './knowledge.mjs';
import { healthDisplays } from './evs.mjs';
import { withDice } from '../rng-control.mjs';
import { printAsBefore } from '../historical-printing.mjs';
import { evidencePass } from './evidence.mjs';
import { count } from './census.mjs';
import { comparedCategory, coveredHistory, fitHits, fitSharedHits, fittingRolls, readCalculation, readHits, rollsFor, spareMove, transferSteps, wished } from './hit-fit.mjs';

const { Battle, BattleStream, Dex, TeamValidator, Teams, toID } = createRequire(import.meta.url)('pokemon-showdown');

const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');

const better = (x, y) => {
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

// Both stop at the same line, as near to it.
const level = (x, y) => [0, 1, 2].every(i => x[i] === y[i]);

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

// The same line but for the stat it names.
const NAMED_STAT = /(atk|def|spa|spd|spe)(?=\||$)/;
const sameButStat = ({ expected, actual }) => expected !== actual &&
  String(expected).replace(NAMED_STAT, '') === String(actual).replace(NAMED_STAT, '');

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
  return { turns, difference };
}

// Whose ability a Pokemon has at this line, or at the end of these lines: one that
// transformed has the ability of the Pokemon it copied, and a Skill Swap trades two.
function copiedFrom(log = [], diff, name) {
  const lines = diff ? log.slice(0, log.indexOf(diff.actual, log.lastIndexOf(`|turn|${diff.turn}`)) + 1) : log;
  const whose = new Map(), of = who => whose.get(who) ?? who;
  for (const line of lines) {
    const [, kind, who, what = ''] = line.split('|');
    if (['switch', 'drag', 'replace'].includes(kind)) whose.delete(who);
    else if (kind === '-transform') whose.set(who, of(what));
    else if (kind === '-activate' && /^(?:move: )?Skill Swap$/.test(what)) {
      const other = tagsOf(line).of, both = [of(who), of(other)];
      if (other) whose.set(who, both[1]).set(other, both[0]);
    }
  }
  return of(name);
}

// Whose ability the one that comes back in at the difference had as it left (Skill Swap).
function leftWith(log = [], diff) {
  const line = log.indexOf(diff.actual, log.lastIndexOf(`|turn|${diff.turn}`)), [, , place, name] = /^\|(switch|drag)\|(p[12][a-d]): ([^|]+)\|/.exec(diff.actual || '') || [];
  if (line < 0 || !name) return;
  // The line before it can say the same for its own side alone.
  const at = log[line - 2]?.startsWith('|split|') ? line - 2 : line;
  const isIn = line => /^\|(?:switch|drag|replace)\|/.test(line), came = log.slice(0, at).findLastIndex(line => isIn(line) && identSide(line.split('|')[2]) === place.slice(0, 2) && identName(line.split('|')[2]) === name);
  const who = log[came]?.split('|')[2], out = came < 0 ? -1 : log.findIndex((line, i) => i > came && i < at && isIn(line) && line.split('|')[2].startsWith(who.slice(0, 3)));
  return out < 0 ? undefined : copiedFrom(log.slice(0, out), null, who);
}

// Try the subjects of the differing lines, then the participants of the
// preceding action. A mismatch orders experiments, it never blames a set.
function focus(diff, turns, slots, log = []) {
  const found = new Set();
  for (const id of diff.refused || []) {
    const actor = slots.find(slot => `${slot.side}:${slot.i}` === id);
    if (actor) found.add(actor);
  }
  // A move that reached other targets names them only by their places.
  for (const slot of spreadParticipants(diff, turns, slots)) found.add(slot);
  const met = new Set();
  const read = line => {
    for (const [who, side, name] of String(line || '').matchAll(/(p[12])[a-d]?: ([^|]+)/g)) {
      for (const slot of slots) if (slot.side === side && slot.name === name) found.add(slot);
      met.add(who);
    }
  };
  // A move that only failed in the trial is followed by whose ability or item
  // stopped it. So is one that was sent back there (Magic Bounce), whose targets
  // are then told on that second move.
  const [wanted, gotten] = [diff.expected, diff.actual].map(line => String(line || ''));
  if (gotten.startsWith('|move|') && (/\|\[still\]/.test(gotten) && !/\|\[still\]/.test(wanted) || wanted.startsWith(`${gotten}|[spread]`))) {
    const why = log[log.indexOf(diff.actual, log.lastIndexOf(`|turn|${diff.turn}`)) + 1];
    if (/[| ](ability|item): /.test(why || '')) read(why);
  }
  read(diff.expected);
  read(diff.actual);
  // The target named by the trial can be different from the one
  // whose guessed equipment prevented the recorded failure.
  const [want, got] = [wanted, gotten].map(line => line.split('|'));
  if (!want[4] && got[4] && failedOnlyIn(want, got)) {
    for (const who of occupants(diff, turns).values()) read(who);
  }
  // Redirection on a charge turn can send the release into the
  // same position even after the redirector has left the field.
  if (differentTarget(want, got) && diff.turn > 0) {
    const turn = diff.turn - 1;
    const index = turns[turn].findLastIndex(line => line.startsWith(`|-prepare|${want[2]}|${want[3]}`));
    if (index >= 0) read(occupants({ turn, index }, turns).get(got[4].slice(0, 3)));
  }
  read(leftWith(log, diff));
  if (diff.index < 0) {
    // At a refused request the shared prefix may be empty. Any active
    // slot might be responsible, including the first to move in doubles.
    for (const line of (turns[diff.turn] || []).slice(diff.prefix || 0)) {
      if (/^\|(move|switch|cant)\|/.test(line)) read(line);
    }
    // So can one that only stands there and lets nobody leave (Magnet Pull).
    if (turns[diff.turn]) for (const slot of standing({ turn: diff.turn, index: diff.prefix || 0 }, turns, slots).values()) if (slot) found.add(slot);
  }
  // Effects that end without naming a holder can refer to an earlier
  // announcement. Try those participants as well as the current pair.
  if (!found.size) {
    const labels = [diff.expected, diff.actual].map(l => l?.split('|')[2]).filter(Boolean);
    const earlier = turns.slice(0, diff.turn).flat().reverse();
    for (const label of labels) {
      const first = earlier.findIndex(line => line.includes(label));
      if (first < 0) continue;
      for (const line of earlier.slice(first, first + 8)) {
        read(line);
        if (found.size || line.startsWith('|turn|')) break;
      }
    }
  }
  const recent = (turns[diff.turn] || []).slice(0, diff.index < 0 ? diff.prefix : diff.index).reverse();
  for (const line of recent) {
    read(line);
    if (line.startsWith('|move|')) break;
  }
  if (found.size < 2) {
    for (const line of turns.slice(0, diff.turn + 1).flat().reverse()) {
      if (/^\|(switch|drag|move)\|/.test(line)) read(line);
      if (found.size >= 3) break;
    }
  }
  // Each of them can have the ability of another one.
  const before = [...turns.slice(0, diff.turn).flat(), ...(turns[diff.turn] || []).slice(0, Math.max(0, diff.index))];
  for (const who of [...met]) if (/^p[12][a-d]/.test(who)) read(copiedFrom(before, null, who));
  return [...found];
}

// The weather a hit was made in, where that makes some types stronger or weaker.
function weatherAt(diff, turns, dex) {
  const said = [...turns.slice(0, diff.turn).flat(), ...turns[diff.turn].slice(0, diff.index)].findLast(line => line.startsWith('|-weather|'));
  const weather = dex.conditions.get(said?.split('|')[2]);
  return weather.onWeatherModifyDamage && weather;
}

// How well a move did tells the type of one whose name in the log leaves it open
// (Hidden Power), and with that whom to change first: its user, not the one it hit.
// So does how much, in a weather that goes by the type.
function mistypedBy(diff, turns, slots, dex) {
  // An ability can absorb the guessed type and heal instead of showing an immunity.
  const absorbed = /^\|-heal\|.*\|\[from\] ability: .*\|\[of\] /.test(diff.actual);
  const lines = [diff.expected, diff.actual].map(String);
  const direct = lines.every(line => line.startsWith('|-damage|') && !tagsOf(line).from) && lines[0].split('|')[2] === lines[1].split('|')[2];
  if (!direct && !absorbed && !weatherAt(diff, turns, dex) && (diff.index < 0 ||
    ![diff.expected, diff.actual].some(line => /^\|-(?:supereffective|resisted|immune)\|/.test(line)))) return;
  const [, , who = '', name] = (turns[diff.turn] || []).slice(0, diff.index).findLast(line => line.startsWith('|move|'))?.split('|') || [];
  return slots.find(x => x.side === identSide(who) && x.name === identName(who) && x.variants.some(v => v.name.startsWith(`${name} `)));
}

function withBoxes(set, patch) {
  const next = { ...set, ...patch };
  if (set.boxes) {
    const boxes = patch.moves ? { ...set.boxes, standIns: patch.moves.filter((m, j) => {
      // A move still on the set keeps its status when slots shift. A single
      // replacement takes the status of the move it displaced.
      if (set.moves.includes(m)) return set.boxes.standIns?.includes(m);
      const gone = set.moves.filter(old => !patch.moves.includes(old));
      return patch.moves.length < set.moves.length || set.boxes.standIns?.includes(gone.length === 1 ? gone[0] : set.moves[j]);
    }) } : set.boxes;
    Object.defineProperty(next, 'boxes', { value: boxes });
  }
  return next;
}

// A legal set need not fill every slot. The optional guesses can
// themselves make a later command unavailable in the simulator.
function withoutFillers(set) {
  const fillers = set.boxes?.standIns;
  if (!fillers?.length) return;
  const moves = set.moves.filter(m => !fillers.includes(m));
  if (moves.length && moves.length < set.moves.length) return moves;
}

function poweredChoice({ built }, slot, dex) {
  const used = built.inputLog?.flatMap(line => line.startsWith(`>${slot.side} `) ? line.slice(4).split(', ') : []).find(part => / zmove$/.test(part));
  return used && dex.moves.get(used.split(' ')[1]);
}

function* alternateBases(set, allow = () => true) {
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

// Two teams can agree on every displayed hit and then disagree by a
// single point on the next heal. Try distinct nearby maxima, even when
// the spread already has zero HP investment. The ordinary validator and
// replay still decide whether the entire change works.
function hpChanges(model, species, current, training, most = Infinity) {
  const set = training.settled(current);
  const investment = set.evs.hp;
  const original = hpAt(model, species, set, investment);
  const candidates = new Map();
  const add = (value, patch, cost) => {
    if (value === original || candidates.get(value)?.cost <= cost) return;
    candidates.set(value, { max: value, patch, cost, distance: Math.abs(value - original) });
  };
  const spreads = (patch, cost) => {
    for (let hp = 0; hp <= training.cap; hp++) {
      const value = hpAt(model, species, set, hp, patch.ivs?.hp);
      // Moving investment costs at least the change to HP itself.
      // Joint edits only fill maxima the simpler trials haven't reached.
      const prior = candidates.get(value);
      if (value === original || prior && (patch.ivs || prior.cost <= cost + Math.abs(hp - investment))) continue;
      const evs = invest(set.evs, 'hp', hp, training.budget);
      const change = STAT_IDS.reduce((sum, s) => sum + Math.abs(evs[s] - set.evs[s]), 0);
      add(value, { ...patch, evs }, cost + change);
    }
  };
  spreads({}, 0);
  if (training.evs) {
    const own = set.ivs?.hp ?? training.ivCap;
    const offer = (ivs, change) => {
      for (const hp of ivs) {
        const patch = { ivs: { ...set.ivs, hp }, ...change };
        const cost = 1 + Math.abs(hp - own);
        const value = hpAt(model, species, set, investment, hp);
        if (!change || !candidates.has(value)) add(value, patch, cost);
        // With gaps between permitted IVs, even trying all of them at
        // zero investment can skip a low maximum. Also vary investment
        // at the two ends of the list to fill in missing maxima.
        if (most === Infinity && hp !== own && (hp === ivs[0] || hp === ivs.at(-1))) spreads(patch, cost);
      }
    };
    const legal = training.ivsOf(set, 'hp', most === Infinity);
    offer(legal);
    // A guessed move may cost the last HP IV. Keep it wherever
    // possible and ask the validator again for the missing values.
    const moves = !legal.includes(training.ivCap) && withoutFillers(current);
    if (moves) {
      const change = { moves, hpType: undefined };
      const extra = training.ivsOf({ ...set, ...change }, 'hp', most === Infinity);
      offer(extra.filter(hp => !legal.includes(hp)), change);
    }
  }
  return [...candidates.values()].sort((a, b) => a.distance - b.distance || a.cost - b.cost)
    .slice(0, most);
}

function nearbyHp(formatid, set, training, most = 16) {
  const model = new Battle({ formatid });
  try {
    return hpChanges(model, model.dex.species.get(set.species), set, training, most).map(x => x.patch);
  } finally { model.destroy(); }
}

// A one-point disagreement on a later display can need a different
// maximum, defence AND nature together. Read the matched history and
// first mismatch with all but one or two of the trial sets held fixed.
// These assumptions are for proposing another whole team only. The
// actual evidence pass starts afresh over all possible hidden sets.
async function* fitSpreads(trial, targets, options, work, finished, forOrder = false) {
  const { sets, built } = trial;
  const { formatid, observed, channel } = options;
  const dex = Dex.forFormat(formatid);
  const candidates = [...new Set(targets)].filter(slot => !slot.pinned).slice(0, 4);
  const current = slot => sets[slot.s][slot.i];
  const names = slot => options.sets[slot.s][slot.i].nature ? [current(slot).nature] :
    [...new Set([current(slot).nature, ...slot.guesses.map(g => g.nature), ...candidateNatures(dex)])];
  const forSlot = candidates.map(slot => ({
    slot, id: `${slot.side}:${slot.i}`, names: names(slot), set: current(slot), cache: new Map(),
  }));
  const simCache = new Map(), pairCache = new Map();
  const inspect = async (group, natures, cache, varyHp = true) => {
    const knowledge = new Map(sets.flatMap((team, s) => team.map((set, i) => {
      const id = `p${s + 1}:${i}`;
      const at = group.findIndex(x => x.id === id);
      const kn = freshKnowledge(set, at < 0);
      if (at >= 0) kn.nature = natures[at];
      return [id, kn];
    })));
    const pass = await evidencePass({
      inputLog: built.inputLog, observed, channel, knowledge, cache, simCache, record: false,
    });
    work.passes++;
    for (const r of pass.recs) {
      const kn = knowledge.get(r.id);
      if (!kn.known) intersectKnowledge(kn, r.keys, r.flat, r.ties);
    }
    orderSpeeds(knowledge, pass.orders || []);
    return group.map(({ slot, id, set }, i) => {
      const kn = knowledge.get(id);
      tighten(kn);
      const prev = fullEvs(set.evs);
      const evs = closestSpread(kn, prev);
      if (!evs) return [];
      const spreads = [evs];
      if (forOrder) {
        const speeds = aliveOf(kn.dom.spe);
        for (const spe of [speeds[0], speeds.at(-1)]) {
          if (spe !== undefined && spe !== evs.spe) {
            const other = spreadAt(kn, 'spe', spe, prev);
            if (other) spreads.push(other);
          }
        }
      } else if (varyHp && !slot.max) {
        const hp = aliveOf(valuesOfKnowledge(kn).values.hp);
        const nearest = hp.filter(h => h !== evs.hp).sort((a, b) => Math.abs(a - prev.hp) - Math.abs(b - prev.hp));
        const ends = [nearest[0], hp[0], hp.at(-1), hp[hp.length >> 1]];
        if (group.length > 1 && hp.length <= 12) ends.push(...nearest);
        for (const h of new Set(ends)) {
          if (h === undefined || h === evs.hp) continue;
          const other = spreadAt(kn, 'hp', h, prev);
          if (other) spreads.push(other);
        }
      }
      return spreads.map(evs => ({ slot, patch: { evs, nature: natures[i] } }));
    });
  };
  for (let n = 0; n < Math.max(0, ...forSlot.map(x => x.names.length)); n++) {
    for (const x of forSlot) {
      if (finished()) return;
      if (n >= x.names.length) continue;
      const [choices] = await inspect([x], [x.names[n]], x.cache);
      for (const edit of choices) yield [edit];
    }
    if (forSlot.length > 1 && !finished()) {
      const pair = forSlot.slice(0, 2);
      for (const at of n ? [1, 0] : [0]) {
        if (finished()) return;
        if (n >= pair[at].names.length) continue;
        const [a, b] = await inspect(pair, pair.map((x, i) => x.names[i === at ? n : 0]), pairCache, !n);
        if (!n) {
          for (const left of a) for (const right of b) yield [left, right];
        } else if (a.length && b.length) {
          yield [a[0], b[0]];
        }
      }
    }
    if (!n) for (const partner of forSlot.slice(2)) {
      if (finished()) return;
      const pair = [forSlot[0], partner];
      const [a, b] = await inspect(pair, pair.map(x => x.names[0]), new Map());
      for (const left of a) for (const right of b) yield [left, right];
    }
  }
}

// The first clue to an earlier draw can be an announcement between
// actions, with no HP change for the ordinary backtrack to follow.
// Try short draws in reverse order and keep the other pins as guesses.
function* priorDraws({ dice, pins }, turn, duration = false) {
  if (!dice || !pins) return;
  let left = 8;
  for (let j = dice.length - 1; j >= 0; j--) {
    const { i, mark, from, to, chance, value } = dice[j];
    // For a duration, try draws with an explicit range before spending
    // the whole budget on target choices and ties.
    if (chance || mark >= turn || mark < 1 || from < 0 || duration && to < 0) continue;
    const low = to < 0 ? 0 : from, high = to < 0 ? from : to;
    if (high - low > 8) continue;
    for (let face = low; face < high; face++) {
      if (face === value) continue;
      yield { ...pins, turns: { ...pins.turns, [i]: mark }, subs: { ...pins.subs, [i]: face } };
      if (!--left) return;
    }
  }
}

// Two draws may print the same HP but leave different exact totals.
// Revisit nearby faces of earlier hits on this recipient, including
// hits before a switch. The raw log and draw shape only order trials:
// another draw of the same size need not be a damage roll.
function* earlierHitPins({ dice, pins, rawLog }, turn, who) {
  if (!dice || !pins || !rawLog || !who) return;
  let left = 4;
  const seen = new Set();
  for (let j = dice.length - 1; j >= 0; j--) {
    const { i, mark, from, to, chance, value, at } = dice[j];
    if (chance || mark > turn || mark < 1 || from !== ROLLS || to !== -1) continue;
    const end = Math.min(rawLog.length, at + 8);
    let pos = at;
    while (pos < end && !rawLog[pos].startsWith('|-damage|')) pos++;
    if (pos >= end || seen.has(pos)) continue;
    const name = rawLog[pos].split('|')[2];
    if (identSide(name) !== identSide(who) || identName(name) !== identName(who)) continue;
    seen.add(pos);
    for (const face of [value + 1, value - 1]) {
      if (face < 0 || face >= ROLLS) continue;
      yield { ...pins, turns: { ...pins.turns, [i]: mark }, subs: { ...pins.subs, [i]: face } };
    }
    if (!--left) return;
  }
}

function withRolls(pins, rolls) {
  return { ...pins, turns: { ...pins.turns, ...rolls.turns }, subs: { ...pins.subs, ...rolls.subs } };
}

// Use the ordinals of the edited battle, where the order draws may
// have changed. Keep all the choices and unrelated rolls it matched.
export function fittedPins({ pins, dice }, { lines }) {
  const rolls = pins && fittingRolls(lines, dice);
  return rolls && withRolls(pins, rolls);
}

// An edit can remove an early tie. A later hit may still need the very
// same roll, now at a different ordinal. Take the longest suffix whose
// turn boundaries agree on a single shift. Try its faces as guesses only.
function rejoinPins(prior, current) {
  if (!prior.dice?.length || !current.pins || !prior.pins) return null;
  const starts = pins => {
    const byTurn = new Map();
    for (const [i, t] of Object.entries(pins.turns)) if (!byTurn.has(t)) byTurn.set(t, Number(i));
    return byTurn;
  };
  const old = starts(prior.pins);
  let shift, turn, at;
  for (const [t, index] of starts(current.pins)) {
    if (t > current.report.diffs[0].turn) break;
    if (!old.has(t)) continue;
    const delta = index - old.get(t);
    if (delta !== shift) { shift = delta; turn = t; at = index; }
  }
  if (!shift) return null;
  const turns = {}, subs = {};
  for (const [i, face] of Object.entries(current.pins.subs)) {
    if (Number(i) >= at) continue;
    turns[i] = current.pins.turns[i];
    subs[i] = face;
  }
  for (const d of prior.dice) {
    if (d.i + shift < at || d.from < 0 || !Number.isInteger(d.value)) continue;
    turns[d.i + shift] = d.mark;
    subs[d.i + shift] = d.value;
  }
  const from = ({ layouts = {} }, keep) => Object.entries(layouts).filter(([t]) => keep(Number(t)));
  return {
    turns, subs, variants: [...current.pins.variants.slice(0, turn), ...prior.pins.variants.slice(turn)],
    layouts: Object.fromEntries([...from(current.pins, t => t < turn), ...from(prior.pins, t => t >= turn)]),
  };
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

// Two actors sometimes take turns in both orders. Try investments for
// which Showdown gives them the same action Speed, keeping their natures.
// Run this on a disposable replay, never on a battle used for evidence.
async function tiedInvestments(base, actors, turn, training) {
  if (!turn || !actors.every(Boolean) || actors.every(slot => slot.pinned)) return [];
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  try {
    for (const line of base.built.inputLog) {
      await stream.write(line);
      const b = stream.battle;
      if (!b?.p2?.team || b.turn < turn) continue;
      if (b.turn !== turn) return [];
      const tables = actors.map(({ s, i, pinned }) => {
        const side = b.sides[s];
        const mon = side.active.find(p => p && p.set === side.team[i]);
        const table = new Map();
        if (!mon) return table;
        const current = fullEvs(base.sets[s][i].evs).spe;
        const saved = mon.storedStats.spe;
        const tested = new Set();
        try {
          const set = { ...mon.set, evs: { ...mon.set.evs } };
          const values = pinned ? [current] : Array.from({ length: training.cap + 1 }, (_, x) => x);
          values.sort((a, b) => Math.abs(a - current) - Math.abs(b - current));
          for (const spe of values) {
            set.evs.spe = spe;
            const stat = b.statModify(mon.species.baseStats, set, 'spe');
            if (spe === current && stat !== saved) return table;
            if (tested.has(stat)) continue;
            mon.storedStats.spe = stat;
            const speed = mon.getActionSpeed();
            tested.add(stat);
            if (!table.has(speed)) table.set(speed, spe);
          }
        } finally { mon.storedStats.spe = saved; }
        return table;
      });
      const edits = [];
      for (const [speed, a] of tables[0]) {
        if (!tables[1].has(speed)) continue;
        const changes = [];
        let cost = 0;
        for (const [k, spe] of [a, tables[1].get(speed)].entries()) {
          const slot = actors[k];
          const prev = fullEvs(base.sets[slot.s][slot.i].evs);
          if (prev.spe === spe) continue;
          cost += Math.abs(spe - prev.spe);
          changes.push({ slot, patch: { evs: invest(prev, 'spe', spe, training.budget) } });
        }
        if (changes.length) edits.push({ cost, changes });
      }
      return edits.sort((a, b) => a.changes.length - b.changes.length || a.cost - b.cost);
    }
    return [];
  } finally { stream.destroy(); await drain; }
}

// A Mega Evolution or a Terastallization goes by Speed as well, before any move.
const evolves = line => /^\|(?:detailschange|-terastallize)\|/.test(line);

/** How fast Showdown has these two act, for every Speed either could have: for
 * two moves where it last put them in order, which a Mega Evolution earlier in
 * the turn can change, for two effects at its end just before the first of those
 * (a Speed Boost is one), and else at the start of the turn or once it is over.
 * `changed` says which of them then had another forme's Speed, `tied` whether they
 * were equally fast in the trial. */
async function paces(trial, turn, { ended = false, moves = false, closing = false, entry = false }, actors) {
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  // One that copied another acts by that one's Speed, which is its slot here.
  const monsOf = b => actors.map(({ side, name, slot }) => b.getSide(side).pokemon.find(p =>
    slot && slot.side === side && slot.name === name ? p.set === p.side.team[slot.i] : p.name === name));
  const table = (b, mon, k) => {
    const saved = mon.storedStats.spe;
    try {
      return (actors[k].speeds || [null]).map(speed => {
        if (speed) mon.storedStats.spe = b.statModify(mon.species.baseStats, { ...mon.set, ...speed.set }, 'spe');
        return mon.getActionSpeed();
      });
    } finally { mon.storedStats.spe = saved; }
  };
  let mons, tables, now, following = false;
  const read = (b) => {
    mons = monsOf(b);
    tables = mons.every(Boolean) ? mons.map((mon, k) => table(b, mon, k)) : null;
    now = mons.map(mon => mon?.getActionSpeed());
  };
  const paced = b => tables && { tables, tied: now[0] === now[1], changed: mons.map(mon =>
    mon.species.baseStats.spe !== b.dex.species.get(mon.set.species).baseStats.spe) };
  const follow = (b) => {
    const { getActionSpeed, runAction } = b;
    let acted = closing;
    b.getActionSpeed = (action) => {
      const k = acted || action.choice !== 'move' ? -1 : mons.indexOf(action.pokemon);
      if (k >= 0) [tables[k], now[k]] = [table(b, mons[k], k), mons[k].getActionSpeed()];
      return getActionSpeed.call(b, action);
    };
    b.runAction = (action) => {
      acted ||= action.choice === 'move' && mons.includes(action.pokemon);
      if (closing && action.choice === 'residual') read(b);
      return runAction.call(b, action);
    };
  };
  try {
    for (const line of trial.built.inputLog) {
      await stream.write(line);
      const b = stream.battle;
      if (!b?.p2?.team) continue;
      if (entry && b.turn === turn && !following) {
        // A switch-in effect can change its own Speed or another
        // entrant's. Read their order before the first effect runs.
        const { fieldEvent } = b;
        b.fieldEvent = function (id, ...args) {
          if (id === 'SwitchIn' && monsOf(this).every(mon => args[0]?.includes(mon))) read(this);
          return fieldEvent.call(this, id, ...args);
        };
        following = true;
      }
      if (tables && (b.turn > turn || b.ended)) break;
      if (tables || !(ended ? b.turn > turn || b.ended : b.turn === turn)) continue;
      read(b);
      if (!tables || !moves && !closing) break;
      follow(b);
    }
    if (!tables && ended && stream.battle?.p2?.team) read(stream.battle);
    return paced(stream.battle);
  } finally { stream.destroy(); await drain; }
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
    const held = ['-enditem', '-item'].includes(want[1]) ? want[3] : /^item: (.+)$/.exec(tagsOf(String(d.expected)).from)?.[1];
    const received = held ? [...owners].filter(([mon]) => mon.item === toID(held)).map(([, slot]) => slot) : [];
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
async function playedAgain(trial, turn, hook) {
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  let hooked = false;
  try {
    for (const command of trial.built.inputLog) {
      await stream.write(command);
      const b = stream.battle;
      if (!b?.p2?.team) continue;
      if (b.turn > turn) break;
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
function withEquipment(trial, slots, patch) {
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
async function timesOf(trial, asked, turn, wanted, { save, reuse } = {}) {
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
  });
  return all;
}

// An item this format allows on that set and that nothing known about it or its teammates rules out.
const canHold = (validator, set, item) => !set.boxes?.barredItems?.includes(item.name) && !validator.checkItem({ ...set, item: item.name }, item, {}) &&
  (requiredItems(validator, set.species)?.has(item.name) ?? true);

// The items that would, without a word, have changed what one of these events did to this
// Pokemon in that turn, and those that would have spared it a part of that: a hit's
// secondary effect, a status, a stat drop, what a weather takes.
const SPARING = ['ModifySecondaries', 'SetStatus', 'TryAddVolatile', 'TryBoost', 'Immunity'];
const sparingItems = (validator, trial, slot, turn, events = SPARING) => changingItems(validator, trial, slot, turn, events, (left, held) => left < held);
async function changingItems(validator, trial, { s, i }, turn, events, wanted) {
  const set = trial.sets[s][i], changing = new Set(), items = validator.dex.items.all().filter(item => item.exists &&
    events.some(id => item[`on${id}`]) && canHold(validator, set, item)).map(item => item.name);
  const much = x => (typeof x === 'number' ? x : x && typeof x === 'object' ? Object.keys(x).length : Number(Boolean(x)));
  await playedAgain(trial, turn, (b) => {
    const { runEvent } = b;
    let asking = false;
    b.runEvent = function (id, target, source, effect, relay, ...rest) {
      if (!asking && b.turn === turn && target?.set === b.sides[s].team[i] && events.includes(id)) {
        asking = true;
        const [held, ...others] = withEach(b, target, [target.item, ...items], () => {
          const lines = b.log.length, fresh = Array.isArray(relay) ? [...relay] : relay && relay.constructor === Object ? { ...relay } : relay;
          const left = much(runEvent.call(this, id, target, source, effect, fresh, ...rest));
          return b.log.length > lines ? Infinity : left;
        });
        items.forEach((name, k) => { if (wanted(others[k], held)) changing.add(name); });
        asking = false;
      }
      return runEvent.call(this, id, target, source, effect, relay, ...rest);
    };
  });
  return [...changing];
}

// Which of these moves a Pokemon could not pick at the start of a turn, as it is and with each item
// that bars some (Assault Vest).
async function barredMoves(validator, trial, { s, i, items: free }, turn, moves) {
  const set = trial.sets[s][i], { dex } = validator, items = free.length ? dex.items.all().filter(item => item.onDisableMove && canHold(validator, set, item)) : [];
  const names = [set.item, ...items.map(item => item.name).filter(name => name !== set.item)];
  let barred;
  await playedAgain(trial, turn, (b) => {
    const { makeRequest } = b;
    b.makeRequest = function (...args) {
      const mon = !barred && this.turn === turn && this.getAllActive().find(x => x.set === this.sides[s].team[i]);
      // Keep the starting item in the proposed team. The first
      // probe needs the item this Pokémon actually holds now.
      if (mon) barred = withEach(this, mon, names.with(0, mon.item), () => {
        const { moveSlots } = mon;
        mon.moveSlots = moves.map(name => ({ ...dex.moves.get(name), move: name, pp: 1, ...moveSlots.find(x => x.id === toID(name)), disabled: false }));
        try {
          this.runEvent('DisableMove', mon);
          for (const { id } of mon.moveSlots) this.singleEvent('DisableMove', this.dex.getActiveMove(id), null, mon);
          return mon.moveSlots.filter(x => x.disabled || x.pp <= 0).map(x => x.move);
        } finally { mon.moveSlots = moveSlots; }
      });
      return makeRequest.apply(this, args);
    };
  });
  return names.map((item, k) => ({ item, moves: barred?.[k] || [] }));
}

// Which abilities or items raised accuracy or may have stopped
// the attack before its roll. Trace each back to a possible donor.
async function sureOf(trial, turn, who) {
  const found = new Map();
  await playedAgain(trial, turn, (b) => {
    const { runEvent } = b, sets = b.sides.flatMap(({ team }, s) => team.map((set, i) => ({ set, s, i })));
    const remember = (mon, field) => {
      const own = sets.filter(({ set }) => toID(set[field]) === mon[field]), its = own.filter(({ set }) => set === mon.set);
      for (const { s, i } of its.length ? its : own) found.set(`${s}:${i}:${field}`, { s, i, field });
    };
    let asking = false;
    b.runEvent = function (id, target, source, effect, relay, ...rest) {
      if (!asking && b.turn === turn && ['ModifyAccuracy', 'Accuracy'].includes(id) && source?.side &&
        source.side.id === identSide(who) && source.name === identName(who) && !source.volatiles.micleberry) {
        asking = true;
        const ask = () => {
          const left = offDice(b, () => runEvent.call(this, id, target, source, effect, relay, ...rest));
          return left === true ? Infinity : Number(left);
        };
        const now = ask();
        for (const mon of b.getAllActive()) for (const field of ['ability', 'item']) {
          const had = mon[field];
          if (!had) continue;
          mon[field] = '';
          const without = ask();
          mon[field] = had;
          if (without < now) remember(mon, field);
        }
        asking = false;
      }
      const answer = runEvent.call(this, id, target, source, effect, relay, ...rest);
      // The guess can stop the move before Showdown even asks about
      // accuracy. Try freeing that target while changing the attacker.
      if (id === 'TryHit' && b.turn === turn && source?.side?.id === identSide(who) &&
          source.name === identName(who) && Array.isArray(answer)) {
        for (const [j, result] of answer.entries()) {
          const mon = target?.[j];
          if (result || !mon?.set) continue;
          for (const field of ['ability', 'item']) {
            const handler = field === 'ability' ? mon.getAbility() : mon.getItem();
            if (handler.onTryHit) remember(mon, field);
          }
        }
      }
      return answer;
    };
  });
  return [...found.values()];
}

function* neighbours(set, stat, dex, fixedNature, training) {
  const evs = set.evs;
  const { cap, budget } = training;
  const steps = training.evs ? [4, 8, 16, 32, 64, 128] : [1, 2, 4, 8, 16];
  for (const v of new Set([0, cap, ...steps.flatMap(x => [evs[stat] - x, evs[stat] + x])])) {
    if (v !== evs[stat] && v >= 0 && v <= cap) yield { evs: invest(evs, stat, v, budget) };
  }
  if (training.evs) {
    const allowed = training.ivsOf(set, stat);
    for (const iv of new Set([allowed[0], allowed.at(-1), training.ivCap - 1, training.ivCap >> 1])) {
      if (!allowed.includes(iv)) continue;
      if (iv !== (set.ivs?.[stat] ?? training.ivCap)) yield { ivs: { ...set.ivs, [stat]: iv } };
    }
  }
  if (fixedNature || stat === 'hp') return;
  const current = dex.natures.get(set.nature);
  const list = dex.natures.all().filter(n => n.plus === stat || n.minus === stat);
  // Start with the smallest edit to the current nature.
  const cost = n => Number(n.plus !== current.plus) + Number(n.minus !== current.minus);
  for (const n of list.sort((a, b) => cost(a) - cost(b))) yield { nature: n.name };
}

// Moving investment and nature together reaches stat values that neither
// edit can reach alone. Let the simulator decide the order or hit.
function extremes(slot, set, stat, dex, fixedNature, training) {
  if (!slot || slot.pinned) return [];
  const current = dex.natures.get(set.nature);
  return [true, false].map(high => {
    const [sign, other] = high ? ['plus', 'minus'] : ['minus', 'plus'];
    const choices = dex.natures.all().filter(n => n[sign] === stat);
    const match = choices.find(n => n[other] === current[other]) || choices[0];
    return {
      nature: fixedNature || match?.name || set.nature,
      evs: invest(set.evs, stat, high ? training.cap : 0, training.budget),
      ...(training.evs && { ivs: { ...set.ivs, [stat]: high ? topIv(training, set, stat) : training.ivsOf(set, stat)[0] } }),
    };
  });
}

// A hit undone by another change can need any amount of one stat: steps over
// its whole range, under the current nature first, then a neutral one, one
// that raises it and one that lowers it.
function levels(set, stat, dex, fixedNature, training) {
  const { cap, budget } = training;
  const steps = [0, 1, 2, 3, 4].map(n => Math.round(cap * n / 4));
  const kinds = [n => !n.plus || n.plus === n.minus, n => n.plus === stat, n => n.minus === stat];
  const natures = fixedNature || stat === 'hp' ? [set.nature] : [...new Set([set.nature,
    ...kinds.map(kind => dex.natures.all().find(kind)?.name).filter(Boolean)])];
  return natures.flatMap(nature => steps.map(v => ({
    nature, evs: invest(set.evs, stat, v, budget), ...(training.evs && { ivs: { ...set.ivs, [stat]: topIv(training, set, stat) } }),
  })));
}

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

function* spreadParticipants(diff, turns, slots) {
  // One recipient can make the move fail and blank its named target.
  // Both lists still tell us whose equipment to try.
  const lines = [diff.expected, diff.actual].map(String);
  if (!sameMove(...lines.map(line => line.split('|')))) return;
  const [want, got] = lines.map(line => tagsOf(line).spread?.split(','));
  if (!want && !got) return;
  // If the move itself gained or lost its spread, Showdown can
  // have checked the user's footing while choosing its targets.
  if (!want || !got) {
    const user = lines[0].split('|')[2];
    const slot = slots.find(x => x.side === identSide(user) && x.name === identName(user));
    if (slot) yield slot;
    return;
  }
  for (const [place, slot] of standing(diff, turns, slots)) if (slot && want.includes(place) !== got.includes(place)) yield slot;
}

const differentTarget = (want, got) => sameMove(want, got) && Boolean(want[4] && got[4]) && want[4] !== got[4];
const aimedMove = (dex, name) => ['normal', 'any', 'adjacentFoe', 'adjacentAlly', 'adjacentAllyOrSelf'].includes(dex.moves.get(name).target);
// Whether a move nobody aims, such as Stealth Rock, only names another target
// than the replay shows. Showdown picks the one it names with a die.
function otherTarget(diff, dex) {
  const [want, got] = [diff.expected, diff.actual].map(line => String(line).split('|'));
  return differentTarget(want, got) && !aimedMove(dex, want[3]);
}

// Who stood in each position just before the replay went another way.
function occupants(diff, turns) {
  const at = new Map();
  for (const line of [...turns.slice(0, diff.turn).flat(), ...turns[diff.turn].slice(0, diff.index)]) {
    const [, kind, who, to] = line.split('|');
    if (kind === 'switch' || kind === 'drag') at.set(who.slice(0, 3), who);
    if (kind !== 'swap') continue;
    const [from, onto] = [who.slice(0, 3), who.slice(0, 2) + 'abc'[to]], other = at.get(onto);
    at.set(onto, at.get(from)).set(from, other);
  }
  return at;
}

function standing(diff, turns, slots) {
  return new Map([...occupants(diff, turns)].map(([position, who]) => [position,
    slots.find(x => who && x.side === identSide(who) && x.name === identName(who))]));
}

// Whether the replay went another way among the effects at the end of a turn.
function atClose(diff, turns) {
  const rest = turns[diff.turn]?.slice(Math.max(0, diff.index)) || [], end = rest.indexOf('|upkeep');
  return end >= 0 && !rest.slice(0, end).some(line => opensMoveAct(line) || /^\|(?:switch|drag)\|/.test(line));
}

// How much of a hit of this type the ability of whoever it is for lets through (Thick Fat).
function easedBy(dex, ability, move) {
  let times = 1;
  const battle = { debug() {}, chainModify: by => { times *= Array.isArray(by) ? by[0] / by[1] : by; } }, handlers = dex.abilities.get(ability);
  for (const kind of ['Atk', 'SpA', 'Damage']) try { handlers[`onSourceModify${kind}`]?.call(battle, 1, {}, {}, move); } catch { /* It goes by something else. */ }
  try { handlers.onSourceBasePower?.call(battle, move.basePower, {}, {}, move); } catch { /* So does this. */ }
  return times;
}

// Whose effect a line tells of. What an ability does to another tells of its holder (Frisk).
function holderOf(line) {
  const [, kind, it] = line.split('|'), { from, of } = tagsOf(line);
  return /^p[12][a-d]: /.test(it) && !(of && kind !== '-ability' && /^ability: /.test(from)) ? it : of;
}

// Whose Speed this Pokemon acts by just before the replay went another way: its
// own, or that of the one it has copied since it came in.
function pacedBy(who, diff, turns, slots) {
  const lines = [...turns.slice(0, diff.turn).flat(), ...turns[diff.turn].slice(0, Math.max(0, diff.index))];
  const last = lines.findLast(line => ['switch', 'drag', '-transform'].some(kind => line.startsWith(`|${kind}|${who}|`)))?.split('|');
  const name = last?.[1] === '-transform' ? last[3] : who;
  return slots.find(x => x.side === identSide(name) && x.name === identName(name));
}

function missedCover(diff) {
  const [held, fell] = [diff.expected, diff.actual].map(line => /^\|-(activate|end)\|([^|]+)\|(?:move: )?Substitute(?:\|\[damage\])?$/.exec(line));
  return held && fell && held[1] !== fell[1] && held[2] === fell[2] && held;
}

const beforeDiff = ({ turn, index }, turns) => turns.slice(0, turn + 1)
  .flatMap((lines, t) => t < turn ? lines : lines.slice(0, index)).reverse();
const previousHP = (who, seen) => seen.find(line => {
  const p = line.split('|');
  return HP_FIELD[p[1]] && identSide(p[2]) === identSide(who) && identName(p[2]) === identName(who);
})?.split('|');

// The hit behind a differing HP display: who dealt it, who took it, and how
// many times larger the damage has to be before some roll shows the loss: just
// so, halfway, and by as much as leaves only the last roll. A drain or a recoil
// is a share of the hit before it. A confused Pokemon that hurts itself deals
// and takes one. A Substitute only shows whether it held, so its hit has no
// amount. Nothing where no hit was shown.
function missedHit({ built }, diff, turns, slots) {
  if (!diff.expected) return;
  const [, kind, who, wanted] = String(diff.expected).split('|');
  const tags = tagsOf(diff.expected);
  const held = missedCover(diff);
  if (held) {
    const more = held[1] === 'end';
    return { target: slots.find(x => x.side === identSide(who) && x.name === identName(who)), more,
      steps: more ? [1.08, 1.2, 1.4] : [0.93, 0.85, 0.7] };
  }
  const drain = kind === '-heal' && tags.from === 'drain' && tags.of, recoil = kind === '-damage' && tags.from === 'Recoil';
  const self = kind === '-damage' && tags.from === 'confusion';
  if (!drain && !recoil && !self && (kind !== '-damage' || tags.from)) return;
  const share = token => {
    const [hp, max] = String(token).split(' ')[0].split('/').map(parseFloat);
    return max ? hp / max : hp;
  };
  const seen = beforeDiff(diff, turns);
  const slotOf = name => slots.find(x => x.side === identSide(name) && x.name === identName(name));
  const last = previousHP(who, seen);
  // A delayed hit goes back to the move that started it.
  const lands = !drain && !recoil && !self && /^\|-end\|[^|]+\|move: (.+)$/.exec(turns[diff.turn]?.[diff.index - 1] || '')?.[1];
  const started = line => { const p = line.split('|'); return p[1] === '-start' && identSide(p[2]) !== identSide(who) && String(p[3]).replace(/^move: /, '') === lands; };
  const delayed = Boolean(lands) && seen.some(started);
  const opens = line => self ? line.startsWith(`|-activate|${who}|confusion`) : delayed ? started(line) : line.startsWith('|move|');
  if (!last || !seen.some(opens)) return;
  const before = share(last[HP_FIELD[last[1]]]);
  // A percentage hides up to a point of the loss, much of a small one and all
  // of a smaller.
  const hidden = /\/100(?!\d)/.test(wanted) ? 0.01 : 0;
  const lost = before - share(wanted) || hidden / 2, played = before - share(String(diff.actual).split('|')[3]) + (diff.over || 0);
  const ratio = lost / played;
  if (!(ratio > 0 && ratio < Infinity)) return;
  // The amount played is one roll's, of the sixteen from 85% to 100%.
  const raw = built.rawLog || [], shown = raw.indexOf(built.report.diffs[0].actual, raw.lastIndexOf(`|turn|${diff.turn}`));
  const rolled = (from, to) => built.dice?.findLast(d => d.at >= from && d.at <= to && d.from === ROLLS && d.to === -1);
  const using = delayed ? raw.findLastIndex((line, i) => i < shown && started(line)) : -1;
  let roll = shown < 0 ? null : delayed ? rolled(raw.lastIndexOf(turns[diff.turn][diff.index - 1], shown), shown) || rolled(0, using) : rolled(0, shown);
  // Endeavor's amount, like a share of the HP left, has no roll and reads no
  // stat of attack or defence. A roll from the hit before is not this one's.
  if (roll && !delayed && roll.at <= raw.findLastIndex((line, i) => i < shown && opens(line))) roll = null;
  const top = ratio * (100 - (roll?.value ?? (ROLLS >> 1))) / 100, bottom = top / 0.85;
  const steps = ratio > 1 ? [Math.max(1.01, top * lost / (lost + hidden)), (top + bottom) / 2, bottom] :
    [Math.min(0.99, bottom * (lost + hidden) / lost), (top + bottom) / 2, top];
  // A Substitute can take the hit without any HP line. In that case
  // the last printed loss could even be the recoil user's own.
  const covered = recoil && /^\|-activate\|[^|]+\|Substitute\|\[damage\]$/.test(seen[0]);
  const dealt = (covered ? seen[0] : recoil ? beforeRecoil(diff, turns) : seen.find(line => line.startsWith('|-damage|')))?.split('|');
  // A drain or a recoil off a knockout is a share of the HP that was left, not
  // of the hit.
  if ((recoil || drain && dealt?.[2] === drain) && /^0 fnt/.test(dealt?.[3])) return;
  const struck = drain || (recoil ? dealt?.[2] : who);
  // A share of the hit is shown out of the maximum of the one it goes to. The
  // hit itself was shown right, so the share also goes by the other maximum.
  return { target: struck && slotOf(struck), taker: struck !== who && slotOf(who), more: ratio > 1, steps,
    ...(struck !== who && { shares: widened(ratio, lost, hidden) }) };
}

// Whether a move reached its target in only one of the two, where nothing but the HP of the
// two decides that (Endeavor), which Showdown's own test of it tells.
function weighsHP(dex, { turn, index, expected, actual }, turns) {
  const refused = [expected, actual].map(line => /^\|-(?:immune|fail)\|[^|]+$/.test(line)), hit = [expected, actual].find((_, k) => !refused[k]);
  if (refused[0] === refused[1] || !/^\|-(?:damage|activate|end)\|/.test(hit)) return false;
  const used = turns[turn].slice(0, index).findLast(line => line.startsWith('|move|')), read = new Set();
  const mon = who => ({ get hp() { read.add(who); return 1; } });
  try { dex.moves.get(used?.split('|')[3]).onTryImmunity?.call({ dex }, mon('target'), mon('user')); } catch { return false; }
  return read.size === 2;
}

// A heal or a passive loss that ends a point off can start from the wrong exact
// HP: the hit before it printed the right percentage, with more or less behind
// it. Steps in that hit's damage as far as the point it is off by. An exact
// display hides nothing.
function hitBefore(diff, turns, slots) {
  const [want, got] = [diff.expected, diff.actual].map(line => String(line).split('|'));
  if (want[1] !== got[1] || want[2] !== got[2] || !HP_FIELD[want[1]] || !/^p[12][a-d]: /.test(want[2])) return;
  const share = token => {
    const [hp, max] = String(token).split(' ')[0].split('/').map(parseFloat);
    return max ? hp / max : hp;
  };
  const about = p => HP_FIELD[p[1]] && identSide(p[2]) === identSide(want[2]) && identName(p[2]) === identName(want[2]);
  const gap = share(got[HP_FIELD[got[1]]]) - share(want[HP_FIELD[want[1]]]);
  if (!/\/100(?!\d)/.test(want[HP_FIELD[want[1]]]) || !gap || Math.abs(gap) > 0.025) return;
  let hit, move, at;
  for (let turn = diff.turn; turn >= 0 && !at; turn--) {
    const lines = turns[turn] || [];
    for (let i = (turn === diff.turn ? diff.index : lines.length) - 1; i >= 0 && !at; i--) {
      const p = lines[i].split('|');
      if (!hit) {
        const { from } = tagsOf(lines[i]);
        if (about(p) && p[1] === '-damage' && (!from || from === 'confusion')) hit = { turn, index: i, after: share(p[3]) };
        if (from === 'confusion' && hit) move = p[2];
      } else if (!move && p[1] === 'move') move = p[2];
      else if (about(p)) at = share(p[HP_FIELD[p[1]]]);
    }
  }
  const lost = at - hit?.after;
  if (!move || !(lost > 0)) return;
  const slotOf = name => slots.find(x => x.side === identSide(name) && x.name === identName(name));
  const line = turns[hit.turn][hit.index];
  return { target: slotOf(want[2]), more: gap > 0, steps: [1 / 3, 2 / 3, 1].map(k => (lost + gap * k) / lost),
    diff: { turn: hit.turn, index: hit.index, expected: line, actual: line } };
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
  const effect = tagsOf(before).from;
  if (/\|0 fnt/.test(before)) return { who, effect, last: tokens.get(who) };
  // When fitting one donor, keep the others' amounts where the
  // simulator always lost the same HP. A knockout can give less.
  const amount = shares.get(constant(`${shareName(before)} ${who}`));
  return { who, effect, other: amount && { amount } };
}

const hpToken = parts => String(parts[HP_FIELD[parts[1]]]).split(' ')[0];

// How many times larger a share of a hit or a heal has to be to print what was
// shown: by as much as it is off, by all that a percentage hides on top of it,
// and halfway.
function widened(ratio, amount, hidden) {
  return [ratio, ratio * (ratio > 1 ? 1 + hidden / amount : 1 - hidden / (amount + hidden)), (1 + ratio) / 2];
}

// A broken Substitute can determine the recoil or drain, even when the
// difference shows up only on a later heal. Try the maximum of its maker,
// who may have passed it on to another occupant of the same position.
function makerBefore(turns, turn, index, target) {
  const before = [...turns.slice(0, turn).flat(), ...turns[turn].slice(0, index)];
  return before.findLast(l => l.startsWith(`|-start|${target.slice(0, 3)}:`) && l.split('|')[3] === 'Substitute')?.split('|')[2];
}

function substituteMaker(diff, turns, who) {
  const lines = turns[diff.turn];
  for (let i = diff.index; i > 0; i--) {
    const line = lines[i];
    if (!line?.startsWith(`|-damage|${who}|`) && !line?.startsWith(`|-heal|${who}|`)) continue;
    if (!['Recoil', 'drain'].includes(tagsOf(line).from)) continue;
    const [, end, target, effect] = lines[i - 1].split('|');
    if (end !== '-end' || effect !== 'Substitute') continue;
    return makerBefore(turns, diff.turn, i - 1, target);
  }
}

// A hit on contact can take HP from the user before the recoil
// of the original hit is announced. Stay within that move.
function beforeRecoil(diff, turns) {
  const who = diff.expected.split('|')[2], lines = turns[diff.turn];
  for (let i = diff.index - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.startsWith('|move|')) break;
    if (line.startsWith('|-damage|') && !line.startsWith(`|-damage|${who}|`)) return line;
  }
}

// Whom the recoil of a knockout goes by: it is a share of the HP that one had left.
function felled(diff, turns) {
  const last = tagsOf(diff.expected).from === 'Recoil' && beforeRecoil(diff, turns)?.split('|');
  return last && /^0 fnt/.test(last[3]) ? last[2] : undefined;
}

// The same for a heal that another Pokemon gave, or that recoil.
function gainOff(diff, turns) {
  const [want, got] = [diff.expected, diff.actual].map(line => String(line).split('|'));
  if (want[1] !== got[1] || want[2] !== got[2] || want[1] !== '-heal' && !(felled(diff, turns) && got[1] === '-damage')) return;
  const last = previousHP(want[2], beforeDiff(diff, turns));
  if (!last) return;
  const [before, ...after] = [last, want, got].map(p => parseFloat(hpToken(p)));
  const [shown, played] = after.map(hp => (hp - before) * (want[1] === '-heal' ? 1 : -1));
  return shown > 0 && played > 0 ? widened(shown / played, shown, /\/100(?!\d)/.test(hpToken(want)) ? 1 : 0) : undefined;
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
function shareName(line, acted = [], dex, sides) {
  const { from, wisher } = tagsOf(line), [, kind, who] = line.split('|'), [, , mover, move] = acted;
  // The simulator identifies fixed hits. Learn the amount from its log
  // just as for a fixed heal, without trying to infer a fraction first.
  if (!from && kind === '-damage' && mover && mover !== who && dex?.moves.get(move).damage) return `hit ${mover} ${move}`;
  // Another one's Wish can go by that one's maximum.
  if (wisher && wisher !== identName(who)) return;
  if (!from && /^-(heal|damage)$/.test(kind) && who === mover && !/\|\[/.test(line)) return `${kind} ${move}`;
  if (!from || /^(Recoil|drain)$/.test(from)) return;
  const starts = sides?.[identSide(who)]?.get(from);
  return starts > 1 ? `${kind} ${from}, applied ${starts} times` : `${kind} ${from}`;
}

// Count how often each cause has affected a holder since entry or status.
// Reapplying a side condition can change its fraction. Keep the samples
// before and after each announcement separate, even on the same holder.
function countCauses(dex) {
  const counts = new Map(), sides = { p1: new Map(), p2: new Map() };
  let acted;
  return (p, line) => {
    const [, kind, holder, effect] = p;
    if (kind === 'move') acted = p;
    if (kind === '-swapsideconditions') [sides.p1, sides.p2] = [sides.p2, sides.p1];
    if ((kind === '-sidestart' || kind === '-sideend') && effect && sides[identSide(holder)]) {
      const field = sides[identSide(holder)], key = effect.replace(/^move: /, '');
      if (kind === '-sideend') field.delete(key);
      else field.set(key, (field.get(key) || 0) + 1);
    }
    if (!line && kind !== '-status') return;
    const side = identSide(holder), who = `${side} ${identName(holder)}`;
    if (/^(?:switch|drag|-status)$/.test(kind)) counts.delete(who);
    if (!line) return;
    const name = shareName(line, acted, dex, sides);
    if (!name) return [name, 0];
    if (!counts.has(who)) counts.set(who, new Map());
    const own = counts.get(who);
    return [name, own.set(name, (own.get(name) || 0) + 1).get(name)];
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
  const before = new Map(), count = countCauses(dex);
  for (let i = 0; i < log.length; i++) {
    const line = log[i];
    const p = line.split('|');
    if (!HP_FIELD[p[1]] || !/^p[12]/.test(p[2])) { count(p); continue; }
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
    const [cause, times] = count(p, line), name = max && was && hp !== max && cause;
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

// The maximum each Pokemon had for most of its lines.
function usualMaxima(log) {
  const counts = new Map();
  for (const line of log) {
    const p = line.split('|');
    if (!HP_FIELD[p[1]] || !/^p[12]/.test(p[2])) continue;
    const who = `${identSide(p[2])} ${identName(p[2])}`, max = Number(hpToken(p).split('/')[1]);
    if (!max) continue;
    if (!counts.has(who)) counts.set(who, new Map());
    counts.get(who).set(max, (counts.get(who).get(max) || 0) + 1);
  }
  return [...counts].map(([who, maxima]) => [who, [...maxima].reduce((a, b) => (b[1] >= a[1] ? b : a))[0]]);
}

// How many of the percentages shown for this Pokemon each maximum cannot print:
// step every HP a display can hide from one line to the next by those shares. An
// unlabelled hit can be of any size. This only says where to look first: a share
// read wrong costs a few trials. What a Leech Seed took from another one can be told
// as `given`: the maximum and the share by `drainedBy`.
export function unshownBy(formatid, set, shares, slot, turns, { returned, tables = new Map(), steps } = {}) {
  const battle = new Battle({ formatid });
  const about = p => HP_FIELD[p[1]] && identSide(p[2]) === slot.side && identName(p[2]) === slot.name;
  const shown = [], tokens = new Map(), count = countCauses(battle.dex);
  battle.reportPercentages = false;
  let before;
  for (const [at, line] of turns.flat().entries()) {
    const p = line.split('|');
    if (about(p)) {
      if (/\/100/.test(line)) battle.reportPercentages = true;
      const left = shares.get(before);
      const after = left !== undefined && p[1] === '-damage' && before.split('|')[2] === p[2] && left;
      const [name, time] = count(p, line);
      const gift = drainedBy(before, line, tokens, shares) || returned?.(before, line);
      const step = steps?.get(at);
      const effect = gift?.effect || step?.heal && tagsOf(line).from;
      shown.push({ at, kind: p[1], token: hpToken(p), name, time, gift, after, effect, ...step });
    } else count(p);
    if (HP_FIELD[p[1]] && /^p[12]/.test(p[2]) && !hpToken(p).startsWith('0')) tokens.set(`${identSide(p[2])} ${identName(p[2])}`, hpToken(p));
    before = line;
  }
  battle.setPlayer('p1', { name: '', team: [set] });
  printAsBefore(battle);
  const mon = battle.sides[0].pokemon[0];
  const fractions = new Map([...new Set(shown.map(x => x.name))].flatMap(name => {
    const keys = [name, `${name} ${slot.side} ${slot.name}`], all = [...keys, ...keys.map(grown)];
    const key = all.find(key => shares.get(key)?.[0] < shares.get(key)?.[1]);
    if (key) return [[name, { parts: fractionsIn(shares.get(key)), grows: !keys.includes(key) }]];
    const amount = shares.get(constant(keys[1]));
    return amount ? [[name, { amount }]] : [];
  }));
  // Ask the proposed item about both a transfer and a recovery
  // on the holder. Either amount can change when the item changes.
  const item = mon.getItem();
  if (item.onTryHeal) for (const step of shown) {
    if (!step.effect) continue;
    item.onTryHeal.call({ chainModify: by => { step.modify = hp => battle.modify(hp, by); } },
      1, mon, null, battle.dex.conditions.get(step.effect));
  }
  // The format and public display mode fix how Showdown prints each
  // maximum. Share its answers across holders in this search order.
  const mode = battle.reportPercentages;
  if (!tables.has(mode)) tables.set(mode, new Map());
  const printed = tables.get(mode);
  const verify = globalThis.process?.env?.ENCOREABLE_VERIFY_FITS ? new Set() : null;
  const displaysAt = max => {
    if (!printed.has(max)) printed.set(max, healthDisplays(mon, false, max));
    else if (verify && !verify.has(max)) {
      const current = healthDisplays(mon, false, max);
      if (JSON.stringify([...printed.get(max)]) !== JSON.stringify([...current])) throw new Error('VERIFY_FITS changed HP displays');
    }
    verify?.add(max);
    return printed.get(max);
  };
  // Without a donor history the last display still bounds what it gave.
  const lastOf = (token, { amount, max, paid }, at) => {
    if (!token) return [amount];
    const possible = paid?.get(at - 1) || (token.endsWith('/' + max) ? [parseInt(token)] : displaysAt(max).get(token));
    const left = possible?.filter(hp => hp <= amount);
    return left?.length ? left : [amount];
  };
  return (max, given, paid) => {
    const displays = displaysAt(max);
    let hidden, previous, wrong = 0;
    for (const { at, portion, kind, token, name, time, modify, heal, rolls: hit, gift: source, after } of shown) {
      const last = previous, held = hidden;
      previous = token;
      let all = displays.get(token) || [];
      // Carry the HP this trial's survival effect left into the next
      // recovery. A percentage can cover several starting values.
      if (after && all.length) {
        if (all.includes(after)) all = [after];
        else wrong++;
      }
      if (token === last && (after === 0 || /^(switch|drag|replace)$/.test(kind))) continue;
      // The final transfer can use only what was left after the earlier
      // losses. The recipient reads the same HP at the preceding line.
      if (paid && held?.length && token === '0') paid.set(at, held);
      hidden = all;
      // Below a hundred HP some percentages are never shown at all.
      if (!all.length && parseFloat(token) > 0) wrong++;
      if (!held?.length || !all.length) continue;
      const simple = fractions.get(name), sign = kind === '-heal' ? 1 : -1;
      const gift = source && given && (given.get(source.who) || source.other);
      // A hit that read only the current HP can separate two values
      // behind the same display. Reuse the roll walk's step here too.
      if (portion) hidden = all.filter(hp => held.some(from => hp === from + portion(from)));
      else if (hit) hidden = all.filter(hp => held.some(from => hit.has(from - hp)));
      else if (simple || gift || heal) {
        // Any less simple share would blur whether half of an odd maximum is cut
        // down or up. The last of its HP can be less than a whole share.
        const raw = gift && source.shares ? source.shares(gift.max) :
          gift ? lastOf(source.last, gift, at) : heal ? [heal(max)].flat() : simple.amount ? [simple.amount] :
          simple.parts.map(by => Math.max(1, Math.floor(max * by + 1e-9)) * (simple.grows ? time : 1));
        const amounts = modify ? raw.map(modify) : raw, most = Math.max(...amounts);
        hidden = all.filter(hp => held.some(from => {
          const moved = (hp - from) * sign;
          return amounts.includes(moved) || hp === max && moved <= most;
        }));
      } else if (!/^\-(heal|damage)$/.test(kind)) continue;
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
  const held = STAT_IDS.filter(s => s === stat || free?.size === 0 || !free?.has(s) &&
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

function sampledStats(battle, set, stat, natures, training) {
  set = training.settled?.(set) ?? set;
  const { baseStats } = battle.dex.species.get(set.species);
  const values = new Set();
  for (const nature of natures) for (const iv of training.evs ? [training.ivsOf(set, stat)[0], topIv(training, set, stat)] : [undefined]) {
    for (let i = 0; i <= 8; i++) {
      const evs = { ...set.evs, [stat]: Math.round(training.cap * i / 8) };
      values.add(battle.statModify(baseStats, { ...set, nature, evs, ivs: { [stat]: iv } }, stat));
    }
  }
  return values;
}

// The spread with the most or the least of one stat that leaves the others as
// they are.
function heldEnd(battle, set, stat, most, natures, training, free) {
  const values = sampledStats(battle, set, stat, natures, training);
  for (const wanted of [...values].sort((a, b) => most ? b - a : a - b)) {
    const patch = heldSpread(battle, set, stat, wanted, natures, training, free);
    if (patch) return patch;
  }
}

const donorOf = line => line?.left || line?.shared?.dealt || line?.gift;

// If the donor had itself gained HP, its maximum may have been
// fitted to an earlier transfer. Another recipient of that transfer
// can need a different item for both amounts to fit.
export function otherRecipients(history, end) {
  const others = new Map(), donor = donorOf(end);
  if (!donor) return others;
  const donors = new Set([donor.who]);
  for (const line of history) {
    if (line.who === donor.who && line.transfer && !line.delayed) donors.add(line.gift.who);
  }
  for (const line of history) {
    const { slot } = line;
    if (line.kind === '-heal' && slot && slot !== end.slot && slot !== donor.slot &&
        donors.has(donorOf(line)?.who)) others.set(slot, line.turn);
  }
  return others;
}

// A hit with neither a roll nor stat inputs can point straight at
// the target's maximum. Leave copies of another holder's HP linked.
function fixedDamage(line, hits) {
  return line.hit && !line.hit.roll && !line.hit.reads.some(Boolean) &&
    hits.some(h => h.turn === line.turn && h.index === line.index && h.exact && !h.given);
}

// The component of the last HP display. A known participant has no
// editable slot, but its HP still constrains the rolls of the others.
function connectedHistory(read, diff) {
  const end = read.lines.at(-1);
  if (!end) return;
  const link = line => line.remainder?.maker || line.intact || donorOf(line) || line.equal || line.meets?.other || line.back?.dealt;
  const links = read.lines.filter(line => link(line)?.who);
  const involved = new Set(read.recipients || [end.who]);
  for (const who of involved) for (const line of links) {
    if (line.who === who) involved.add(link(line).who);
    if (link(line).who === who) involved.add(line.who);
  }
  // A later residual can distinguish two stat values that gave
  // the same displayed recovery, or two rolls before a full heal.
  const later = diff && (end.step || read.recipients) && end.turn === diff.turn && end.index > diff.index;
  const residual = later || fixedDamage(end, read.hits) || !!end.gains?.read || end.step && (!!end.last?.gains?.read ||
    ['switch', 'drag'].includes(end.kind) && end.by > 0 ||
    end.step > 1 && (end.last?.turn < end.turn || ['switch', 'drag'].includes(end.last?.kind)) ||
    end.kind === '-heal' && end.now < end.max && end.line && /^(\d+)\/\1$/.test(hpToken(end.line.split('|'))));
  // Hits on one target can need different inputs, from two attackers
  // or from a Speed read that only one of the attacks makes.
  const mixed = read.twoAttackers || read.lines.some(l => l.who === end.who && l.hit?.pace) &&
    read.lines.some(l => l.who === end.who && l.hit && !l.hit.pace);
  // An unchanged display can require a different earlier roll,
  // even before a switch or a transfer.
  const unchanged = end.hit && end.shown?.[0] > 0 && (end.shown[0] === end.last?.shown?.[0] ||
    end.line === diff?.expected && diff?.actual && end.last?.line && hpToken(end.last.line.split('|')) === hpToken(diff.actual.split('|')));
  if (!residual && !mixed && !unchanged && involved.size < 2) return;
  const history = read.lines.filter(line => involved.has(line.who));
  return { end, history, links, involved, link, later, residual, mixed, unchanged };
}

function linkedHistory(read, moreDonors, diff) {
  const component = connectedHistory(read, !moreDonors && diff);
  if (!component) return;
  const { end, history, links, involved, link, later, residual, mixed, unchanged } = component;
  // Leave independent hits to the spread fit. A later residual
  // can be the first display to distinguish two earlier rolls.
  const last = history.findLast(line => line.who === end.who && (!line.step || link(line)));
  const given = links.findLast(line => line.transfer && line.gift.who === end.who);
  if (!last && !given) return;
  // A residual after an exchange of fixed amounts has no shared
  // roll to repair. Leave those two maxima to the ordinary pair fit.
  if (last !== end && last?.transfer && !history.some(line => line.shared || line.ofRest)) return;
  const partner = (last && (link(last) || last.last?.meets?.other)) || given ||
    end.held === 'both' && links.findLast(line => line.equal?.who === end.who);
  if (!residual && !mixed && !unchanged && !partner && !links.some(line => line.shared?.dealt === last ||
      line.slot && line.slot === last.hit?.reads[0]?.slot && link(line).who === last.who)) return;
  // Even the first share of a hit can pin its roll when the
  // recipient is known and the target's HP is rounded.
  if (partner && last === end && (end.slot || !end.shared) &&
      !end.cover && !end.transfer && !last.equal && !moreDonors && !links.some(line =>
    line !== last && (line.who === last.who || link(line).who === last.who || line.who === partner.who))) return;

  const lines = coveredHistory(history, end.who);
  const inputs = new Map(), key = (slot, stat) => slot && slot.side + ':' + slot.i + ':' + stat;
  const add = ({ slot, stat = 'hp', value }) => {
    if (!slot || slot.pinned || stat === 'hp' && slot.max || inputs.has(key(slot, stat))) return;
    inputs.set(key(slot, stat), { slot, stat, value });
  };
  add(end);
  if (partner) add(partner);
  for (const who of involved) add(history.find(line => line.who === who) || {});
  const reads = line => {
    if (line.gains?.read) return [line.gains.read];
    const hit = line.cover || line.hit;
    return mixed && hit?.pace ? [...hit.reads, ...hit.pace.values()] : hit?.reads || [];
  };
  for (const line of lines.toReversed()) if (!line.spent || line.now) {
    for (const input of reads(line)) if (input) add(input);
  }
  // Only revisit inputs behind the first empty display. A knockout
  // and the change it pays for can be read in a single step.
  const related = failed => {
    const past = new Set([failed, failed.spent].filter(Boolean));
    for (const line of past) {
      const other = link(line) || line.substitute?.maker;
      if (other) past.add(other);
      if (line.last && !line.held && line.last.now !== line.last.max) past.add(line.last);
    }
    const fields = new Set();
    for (const line of past) {
      if (line.cover) fields.add(inputs.get(key(link(line)?.slot, 'hp')));
      for (const input of reads(line).toReversed()) if (input) fields.add(inputs.get(key(input.slot, input.stat)));
      fields.add(inputs.get(key(line.slot, 'hp')));
    }
    fields.delete(undefined);
    return fields;
  };
  // Begin with the maxima and the hit that underlies the disagreement.
  // Other stats only enter the search through an earlier failed display.
  const linked = links.filter(line => involved.has(line.who)).map(link);
  // Reaching full HP starts a new stay, but the original hit still
  // has to fit at the proposed maximum.
  const first = later && history.find(line => line.turn === diff.turn && line.index === diff.index);
  const direct = new Set([last, first, ...linked].filter(Boolean).flatMap(line =>
    line.spent && !line.now ? [] : reads(line).map(r => r?.slot && key(r.slot, r.stat))));
  const roots = [...inputs.values()].filter(f => !end.slot || unchanged || f.stat === 'hp' || f.stat === 'spe' || direct.has(key(f.slot, f.stat)));
  // On the hit after a copy, the next attacker's stat can be the
  // only editable input. Do not start with the two old holders alone.
  const tied = !read.twoAttackers && !unchanged && history.some(line => line.equal || line.meets);
  return { history, end, partner, lines, roots, related, tied, moreDonors, later, residual, mixed, diff };
}

function historyChoices(model, read, start, { end, history, residual, mixed }, { training, formatid, bodyIn, fixed, free }) {
  // A shared amount can point directly at a distant maximum.
  // Prefer it to nearby values when the recipient stays fixed.
  const transfers = [];
  for (const hit of read.hits) {
    if (!hit.exact && !hit.leaves) continue;
    const line = history.find(l => l.turn === hit.turn && l.index === hit.index &&
      (hit.given ? l.ofRest || l.transfer || l.equal : l.hit && !l.hit.roll && !l.hit.reads.some(Boolean)));
    if (!line) continue;
    // Another recipient or a later hit can pin a copied total
    // even when the donor was at full HP.
    if (hit.exact) transfers.push(hit);
    else if (line.copy && (end.last === line || history.some(l => l !== line && l.equal === line.equal))) {
      transfers.push({ ...hit, exact: line.copy });
    }
  }
  return field => {
    const { slot, stat, value } = field;
    const set = field.set = training.settled(start.sets[slot.s][slot.i]);
    if (stat === 'spe') {
      field.wide = speedsOf(model, set, true, training).filter(x => x.value !== value)
        .sort((a, b) => Math.abs(a.value - value) - Math.abs(b.value - value)).slice(0, 24)
        .map(({ v, set: { ivs } }) => ({ evs: invest(set.evs, stat, v, training.budget, undefined, 'hp'), ivs }));
      return field.wide;
    }
    if (stat === 'hp') {
      const body = bodyIn(model, slot, set);
      const holder = history.find(line => line.slot === slot);
      if (!holder) return [];
      const missed = read.missedHP(holder.who);
      const maximum = patch => hpAt(model, body, { ...set, ...patch }, (patch.evs || set.evs).hp);
      // A lone or delayed transfer can point to a distant maximum on either end.
      // Leave larger changes on a repeated direct recipient to the spread fit.
      const nearby = end.transfer && !end.delayed && end.slot === slot && transfers.length > 1 ? 12 : Infinity;
      const all = nearbyHp(formatid, set, training, nearby).filter(patch => !missed(maximum(patch)));
      // Check each maximum against all of its observed transfers
      // while holding the others still. Prefer a change that works
      // on every row. Joint edits can still use the full domain.
      const links = transfers.filter(hit => hit.target === slot || hit.given?.slot === slot);
      if (links.length) {
        const offered = (other, original, sets) => {
          if (!other || sets[other.s][other.i] === start.sets[other.s][other.i]) return original;
          const changed = sets[other.s][other.i];
          return hpAt(model, bodyIn(model, other, changed), changed, changed.evs.hp);
        };
        field.fitting = sets => all.filter(patch => {
          const max = maximum(patch);
          return links.every(({ target, max: original, given, exact }) => {
            const whole = target === slot ? max : offered(target, original, sets);
            const source = given && (given.slot === slot ? max : offered(given.slot, given.value, sets));
            const room = exact.room(whole);
            return room && exact.amounts(given ? source / given.value : 1, [], 1, whole)
              .flat().some(n => n >= room[0] && n <= room[1]);
          });
        });
        const fits = field.fitting(start.sets);
        if (fits.length) {
          field.restricted = all.indexOf(fits[0]) >= 4;
          // Several maxima can agree on a copy or repeated fixed
          // hits. A later attack can distinguish the far end.
          field.first = end.last?.equal || fixedDamage(end, links) ? fits.reverse() : fits;
        }
      }
      // Holding on at one HP can change an earlier HP copy. A
      // larger maximum can hide the extra point on its recipient.
      if (end.held === 'both' && history.some(line => line.slot === slot && line.equal?.who === end.who)) {
        field.first = all.toSorted((a, b) => maximum(b) - maximum(a));
      }
      // A later residual can distinguish the maximum of a Substitute
      // maker who has already switched out. Start at the far end.
      if (end.step && history.some(line => line.remainder?.maker?.slot === slot)) {
        field.first = all.toReversed();
        field.maker = true;
      }
      // With no visible loss on one side, include the uninvested
      // maximum and sample a wider range of offensive inputs.
      const low = end.cover && all.find(patch => patch.evs?.hp < (training.evs ? 4 : 1) && !patch.ivs);
      if (low) all.unshift(low);
      return all;
    }
    const natures = [set.nature];
    if (!set.evs[stat] && !fixed(slot)) {
      for (const nature of model.dex.natures.all()) if (nature.minus === stat) natures.push(nature.name);
    }
    const patches = [1, 2, 3, 4, 8, 12, 16].flatMap(d => [-d, d])
      .map(d => heldSpread(model, set, stat, value + d, natures, training));
    if (!end.slot || !set.evs[stat]) patches.unshift(heldEnd(model, set, stat, false, natures, training, free(slot)));
    const high = training.evs && topIv(training, set, stat);
    if (high > (set.ivs?.[stat] ?? training.ivCap)) patches.unshift({ ivs: { ...set.ivs, [stat]: high } });
    // A later residual or a copied HP total can need a distant
    // endpoint. On other transfers preserve earlier stats first.
    if (end.step && (residual || history.some(line => line.equal))) {
      patches.unshift(heldEnd(model, set, stat, true, natures, training, free(slot)));
    }
    if (mixed) patches.unshift(...[0, training.cap].map(v => ({ evs: invest(set.evs, stat, v, training.budget) })));
    if (end.cover) {
      field.wide = Array.from({ length: 8 }, (_, i) =>
        ({ evs: invest(set.evs, stat, Math.min(training.cap, Math.ceil(training.cap / 8) * i), training.budget, undefined, 'hp') }));
    }
    // A gain can depend on a hidden stat even when the recipient
    // is known. Rank the stat by the uncapped amount Showdown gave
    // and let the same history check both gains and reversals.
    const input = end.gains?.read;
    if (input?.slot === slot && input.stat === stat) {
      const hit = read.hits.find(h => h.raises === input);
      const room = hit?.exact?.room(hit.max);
      if (room && Number.isFinite(room[1])) {
        const range = room.map(n => n / hit.top);
        patches.unshift(scaledStat(model, set, stat, (range[0] + range[1]) / 2, fixed(slot), training, false, range));
      }
    }
    return patches.filter(Boolean);
  };
}

// Search linked displays with one set of rolls. A conflict names the
// first line the private walk could not match. It just guides the next
// edit. Only a validated team played through the log can advance us.
async function fitHistory({ end, partner, lines, roots, related, tied, moreDonors, later, mixed, diff }, start, choices, { replace, training, fit, reach, done }) {
  const queue = [], seen = new Set();
  // Fit every recipient of one total together. When a share of
  // the hit returns to the donor, even one recipient ties both maxima.
  const returns = end.step && partner?.equal?.who === end.who;
  const source = returns ? partner.equal : lines.findLast(l => l.equal && l.who === end.who)?.equal;
  const copies = source?.slot && lines.filter(l => l.equal === source);
  const recipients = copies && (returns || copies.length > 1) &&
    roots.filter(f => f.stat === 'hp' && copies.some(l => l.slot === f.slot));
  if (recipients) roots.sort((a, b) => Number(b.slot === source.slot) - Number(a.slot === source.slot));
  let plays = 0;
  const finished = () => done() || plays >= 5 || seen.size >= 320;
  const visit = async ({ sets, moved, failed }) => {
    for (const field of failed ? related(failed) : roots) {
      if (moved.includes(field)) continue;
      const { slot, stat } = field;
      if (tied && !failed && slot !== end.slot && slot !== partner?.slot) continue;
      const all = field.domain ??= choices(field);
      const donor = recipients && !failed && slot === source.slot && stat === 'hp';
      let patches;
      if (donor && returns) patches = all.toReversed();
      else if (tied && (end.slot || failed) && stat === 'hp') {
        // Equal displays can put a donor far from its guessed maximum.
        // Start at the far end if it was a later step that disagreed.
        // A previous copy can constrain the new maximum too. Check
        // it against the changes already made on this path.
        const fitting = failed && end.step && field.fitting?.(sets);
        const near = fitting?.length ? fitting : !failed && field.first || all;
        patches = slot === end.slot && !end.meets ? near.slice(0, 12) : end.step ? near.toReversed() : near;
      } else if (failed) {
        // A later residual can force the recipient far away from its
        // first maximum. Recompute the size of the knockout drain too.
        const fitting = (moreDonors || end.step && failed.spent?.ofRest && failed.spent.kind === '-heal') && field.fitting?.(sets);
        // On the partner's own hit, allow both nearby changes
        // alongside the low endpoint.
        const width = stat === 'hp' || !end.slot && failed.slot ? 3 : 2;
        patches = field.wide || (fitting?.length ? fitting : all.slice(0, width));
      } else {
        const full = end.remainder || field.maker || (later || moreDonors && slot === end.slot) && stat === 'hp';
        const domain = field.first || all;
        patches = domain.slice(0, full ? Infinity : 16);
        // If the last recipient is fixed, a partner may need both
        // a distant maximum and a low damage stat. Keep the nearby
        // maxima first, then work back from the far end.
        if (!end.slot && stat === 'hp') patches.push(...domain.slice(patches.length).reverse());
      }
      // A returning share can distinguish the two ends of the
      // recipient's range at a single donor maximum.
      const edges = donor && returns ? [-1, 0] : [-1];
      edits: for (let [rank, patch] of patches.entries()) for (const edge of edges) {
        if (finished()) return;
        if (moved.some(f => f.slot === slot)) {
          const set = sets[slot.s][slot.i];
          patch = { evs: invest(set.evs, stat, (patch.evs || field.set.evs)[stat], training.budget),
            ivs: { ...set.ivs, [stat]: (patch.ivs || field.set.ivs)?.[stat] ?? training.ivCap }, nature: patch.nature || set.nature };
        }
        let both = replace(sets, slot, patch);
        const path = [...moved, field];
        if (donor) {
          // Start at the far end of each recipient's compatible
          // maxima. The ordinary single edits still follow.
          for (const other of recipients) {
            other.domain ??= choices(other);
            const change = other.fitting?.(both).at(edge);
            if (!change) continue;
            both = replace(both, other.slot, change);
            path.push(other);
          }
        }
        const id = [...new Set(path.map(f => f.slot))].map(({ s, i }) => {
          const { nature, evs, ivs } = both[s][i];
          return [s, i, nature, ...STAT_IDS.flatMap(k => [evs[k], ivs?.[k]])].join();
        }).sort().join('|');
        if (seen.has(id)) continue;
        seen.add(id);
        let stop;
        const walk = { lines, jointRolls: true, conflict: line => { stop = line; } };
        const trial = await fit(walk, both);
        if (trial) {
          plays++;
          if (reach(trial)) return true;
        } else if (stop && path.length < 4) {
          const next = { sets: both, moved: path, failed: stop, rank };
          // When an equality advances the conflict, continue from the
          // first compatible donor before trying another maximum.
          if (tied && failed && lines.indexOf(stop) > lines.indexOf(failed)) {
            if (await visit(next)) return true;
            // A later discrepancy on the donor itself can still
            // distinguish maxima that fit the copy equally well.
            if (failed.equal?.who !== stop.who) break edits;
          } else if (moreDonors ? !failed && stop.turn === diff.turn && stop.index > diff.index :
              field.restricted || failed && end.cover && (stop !== failed || stat === 'hp')) {
            if (await visit(next)) return true;
          } else if (!tied || !failed) queue.push(next);
        }
      }
    }
  };
  if (await visit({ sets: start.sets, moved: [] })) return true;
  // The combinations with Speed can consume the whole budget on
  // maxima alone. Try each field's first change before its second.
  if (mixed) queue.sort((a, b) => a.rank - b.rank);
  else if (!tied && !end.cover) queue.sort((a, b) => lines.indexOf(b.failed) - lines.indexOf(a.failed));
  for (const node of queue) {
    if (finished()) break;
    if (await visit(node)) return true;
  }
}

// The spread nearest this one whose stat, by the simulator's own formula, is
// so many times what it is, or anything in the range where that leaves the
// other stats alone.
function scaledStat(battle, set, stat, times, fixedNature, training, keepSpeed = false, range = [times, times]) {
  set = training.settled?.(set) ?? set;
  const { baseStats } = battle.dex.species.get(set.species);
  const value = ({ nature = set.nature, evs = set.evs, iv = set.ivs?.[stat] ?? training.ivCap }) =>
    battle.statModify(baseStats, { ...set, nature, evs, ivs: { [stat]: iv } }, stat);
  const goal = value({}) * times;
  const kinds = ['plus', 'minus'].map(sign => battle.dex.natures.all().find(n => n[sign] === stat)?.name).filter(Boolean);
  const paced = name => ['plus', 'minus'].some(sign => battle.dex.natures.get(name)[sign] === 'spe');
  const natures = fixedNature || stat === 'hp' || keepSpeed && paced(set.nature) ? [set.nature] :
    [...new Set([set.nature, 'Serious', ...kinds])].filter(name => !keepSpeed || !paced(name));
  let best;
  for (const nature of natures) {
    for (const iv of training.evs ? new Set([set.ivs?.[stat] ?? training.ivCap, topIv(training, set, stat), training.ivsOf(set, stat)[0]]) : [undefined]) {
      for (let v = 0; v <= training.cap; v += training.evs ? 4 : 1) {
        const cost = Math.abs(value({ nature, evs: { ...set.evs, [stat]: v }, iv }) - goal) * 1000 +
          Math.abs(v - set.evs[stat]) + (nature === set.nature ? 0 : 128);
        if (!best || cost < best.cost) best = { cost, nature, iv, v };
      }
    }
  }
  const spent = STAT_IDS.reduce((sum, s) => sum + (s === stat ? best.v : set.evs[s]), 0);
  const wanted = value({ nature: best.nature, evs: { ...set.evs, [stat]: best.v }, iv: best.iv });
  const every = fixedNature ? [set.nature] : battle.dex.natures.all().map(n => n.name);
  const held = (best.nature !== set.nature || spent > training.budget) && (heldSpread(battle, set, stat, wanted, every, training) ||
    heldSpread(battle, set, stat, goal, every, training, undefined, range.map(times => value({}) * times)));
  return held || { nature: best.nature, evs: invest(set.evs, stat, best.v, training.budget, undefined, keepSpeed ? 'spe' : undefined),
    ...(training.evs && { ivs: { ...set.ivs, [stat]: best.iv } }) };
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

// The stats that two otherwise identical announcements name.
function otherStat(diff) {
  const wanted = String(diff.expected).split('|'), got = String(diff.actual).split('|');
  if (!wanted[3] || wanted[2] !== got[2] || wanted[1] !== got[1]) return;
  const stat = STAT_IDS.find(s => wanted[3].endsWith(s));
  if (!stat) return;
  const other = STAT_IDS.find(s => s !== stat && wanted[3].slice(0, -stat.length) + s === got[3]);
  if (other) return { stat, other };
}

// Rank trials for the stat named on this Pokemon first, leaving Showdown to
// decide what plays.
function namedStat(diff, slot) {
  const who = String(diff.expected).split('|')[2];
  if (!slot.pinned && who?.startsWith(slot.side) && who.endsWith(': ' + slot.name)) return otherStat(diff);
}

function* namedStatTrials(diff, slot, set, dex, fixedNature, training) {
  const hint = namedStat(diff, slot);
  if (!hint) return;
  const { stat } = hint;
  const natures = fixedNature ? [] : dex.natures.all().filter(n => n.plus === stat).map(n => n.name);
  const evs = invest(set.evs, stat, training.cap, training.budget);
  for (const nature of [set.nature, ...natures]) yield { nature, evs };
  for (const nature of natures) yield { nature, evs: fullEvs({ [stat]: training.cap }) };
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
    const key = JSON.stringify([set.species, set.ability, set.moves, stat, { ...set.ivs, [stat]: undefined }]);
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
    const key = JSON.stringify([set.species, set.ability, set.moves, set.ivs]);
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
    // earlier damage. Start with a lock that can explain a fast
    // action without also boosting the damage of ordinary attacks.
    if (!pinned && items.length && !clause && struggled.some(who => identSide(who) === side && identName(who) === name)) {
      const choice = item => item.isChoice && canHold(current, set, item);
      const item = dex.items.all().find(it => it.onModifySpe && choice(it)) ||
        items.map(name => dex.items.get(name)).find(choice) || dex.items.all().find(choice);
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

const TRIALS_PER_TURN = 28, START_LIMIT = 740;
// A search that runs out of teams goes over the orders again with wider
// limits, then on from the best it has for as long as that gets a turn further.
const WIDER = 4, MOST_PASSES = 8;
// The turn from which on the spreads for all the hits so far are solved before anything else is tried.
const LATE = 16;
// Alternate the two openings on each seed before moving to different dice.
const FRESH_STARTS = 3, FRESH_SEED = 100;
// Each goes on from the furthest trial there is. The first one follows an edit through the
// hits before it, which takes a fresh team further than common sets and other equipment do.
const ORDERS = ['chain', 'guided', 'chain', 'repair', 'chain'];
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
 * An earlier hit can be explained by changing either participant. A
 * locally successful edit may make a later observation impossible to
 * match. Go on in a different order before giving up, always from
 * the longest replayed prefix. No trial removes a set from the evidence.
 * `opening` stops after that many trials, and `pause` after the first order:
 * what they return goes on with `more`, which takes what to stop at between two orders.
 */
export async function searchReplay(options, propose = null, { priorityPools = false, opening = 0, pause = false } = {}) {
  if (priorityPools) {
    const sets = options.sets.map((team, s) => options.known?.[s] ? team :
      guessTeam(options.formatid, team, options.battleDate, { trial: true }));
    if (sets.some(team => team.some(set => !set))) return null;
    options = { ...options, sets };
  }
  const start = { ...hypotheses(options), valid: new Map(), misses: new Map(), shares: new Map(), maxed: new Map(),
    trialPlan: {}, retries: {
      redraw: new WeakMap(), full: new WeakMap(),
      failed: failedTrials(256, n => Math.max(1, Math.ceil(n / 1024))),
      // Short edits can repeat hundreds of trials apart. Keep at most
      // 512, using a quarter of the line budget for redraws.
      edits: options.maxTrials == null && failedTrials(64 * 1024, n => Math.max(128, n)),
    } };
  if (priorityPools && start.teams.some((team, s) => !checkedTeam(options.formatid, team, `p${s + 1}`, { trial: true }))) return null;
  const work = searchWork();
  let best;
  let capped = false;
  // A known team anchors the first guesses. In EV doubles, even with
  // both teams hidden, try common sets before fitting linked hits.
  const common = ORDERS.slice(1);
  const commonFirst = options.known.some(Boolean) && options.observed.some(l => typeof l === 'string' && l.startsWith('|poke|')) ||
    start.training.evs && Dex.formats.get(options.formatid).gameType === 'doubles';
  const orders = options.maxTrials != null ? ['guided'] : commonFirst ? common : ORDERS;
  let scale = options.budgetScale ?? 1;
  // The first dice of this start.
  let firstSeed = options.sampleSeed ?? 1;
  // Every order has run out once, so solve the hits before chasing any one.
  let searchedOnce = false;
  const advance = async function* (orders, openingTrials = 0, restart = null) {
    for (const order of orders) {
      if (best && (options.maxTrials != null || Date.now() >= (options.deadline ?? Infinity))) break;
      if (best) {
        const starts = { guided: 'the sets it stopped at', repair: 'paired changes to the longest matching replay',
          chain: 'edits that follow each other through the earlier hits' };
        options.onProgress?.(`Retrying the replay with ${starts[order]} first.`);
      }
      const resume = restart ?? best?.resume ?? null;
      const keep = restart && start.slots.flatMap(({ s, i }) => {
        const set = restart.sets[s][i], before = best.resume.sets[s][i];
        return ['ability', 'item'].filter(field => set[field] !== before[field]).map(field => ({ s, i, field }));
      });
      const search = { ...options, keep, taste: restart?.taste, budgetScale: scale, sampleSeed: resume?.sampleSeed ?? firstSeed, openingTrials, solveFirst: searchedOnce };
      const suggest = order === (options.known.some(Boolean) ? 'guided' : 'repair');
      const trial = await searchOrder(search, start, order, resume, suggest ? propose : null);
      for (const key of Object.keys(work)) work[key] += trial.work[key];
      capped ||= trial.capped;
      if (!best || better(trial.resume.score, best.resume.score)) best = trial;
      if (best.built.report.complete) break;
      yield;
    }
  };
  const outcome = () => {
    const { resume, ...result } = best;
    return { ...result, work, capped };
  };
  // Every later order goes on from the spreads and equipment that the first one settled
  // on, and those hang on where it began and on the dice. Beginning from common sets or
  // with other dice can lead past a line that no further team from the same start explains.
  const afresh = async function* () {
    // With both teams supplied there are no other sets to start from.
    const fixed = options.known.every(Boolean);
    for (let n = 1; n <= FRESH_STARTS && !best.built.report.complete && Date.now() < (options.deadline ?? Infinity); n++) {
      const kept = best;
      best = undefined;
      const seedOffset = fixed ? n : n >> 1;
      firstSeed = (options.sampleSeed ?? 1) + seedOffset * FRESH_SEED;
      searchedOnce = seedOffset > 0;
      const next = !fixed && n % 2 ? (commonFirst ? ORDERS : common) : orders;
      const opening = next === orders ? 'other dice' : next === common ? 'common sets' : 'linked edits';
      options.onProgress?.(`Starting the replay over from ${opening}.`);
      yield* advance(next);
      const [previous, current] = [kept, best].map(trial => trial.resume);
      if (!better(current.score, previous.score)) best = kept;
      // Repeating the very same disagreement with other dice is a
      // reason to widen the team search. Keep trying dice for amounts,
      // rejected requests and different lines at the same position.
      if (start.training.evs && current.sampleSeed !== previous.sampleSeed &&
          current.score[2] === -Infinity && level(current.score, previous.score)) {
        const [a, b] = [previous, current].map(t => t.built.report.diffs[0]);
        if (a.index >= 0 && b.index === a.index && a.expected === b.expected && a.actual === b.actual) break;
      }
    }
  };
  const whole = async function* (first = orders) {
    yield* advance(first);
    // A later effect can call for a change to a much
    // earlier hit. Give that trial a turn at the linked edits, keeping
    // the longest replay if the earlier damage cannot be fitted again.
    if (!best.built.report.complete && best.resume.restart) yield* advance(['chain'], 0, best.resume.restart);
    if (!priorityPools && options.maxTrials == null) yield* afresh();
    scale *= WIDER;
    for (let pass = 1, turn = -1; pass < MOST_PASSES; pass++) {
      if (best.built.report.complete || options.maxTrials != null || Date.now() >= (options.deadline ?? Infinity)) break;
      if (pass > 2 && best.resume.score[0] <= turn) break;
      turn = best.resume.score[0];
      options.onProgress?.(`Searching on from turn ${turn} with ${WIDER} times the teams.`);
      searchedOnce = true;
      yield* advance(pass === 1 ? orders : orders.slice(1));
    }
  };
  // Each step is one order. Go on to the end, or until what is best says to stop.
  const run = async (steps, until) => {
    while (!(await steps.next()).done) {
      if (until?.(outcome())) return { ...outcome(), more: next => run(steps, next) };
    }
    return outcome();
  };
  if (opening || pause) {
    await run(advance(pause ? orders.slice(0, 1) : ['guided'], opening));
    if (best.built.report.complete) return outcome();
    const rest = whole(pause ? orders.slice(1) : orders);
    return { ...outcome(), more: until => run(rest, until) };
  }
  return run(whole());
}

async function searchOrder(options, { teams, slots, training, valid, misses, shares, maxed, turns, difference, retries, trialPlan }, order, resume, propose) {
  const { formatid, observed, channel, known, playerNames, sampleSeed, onProgress = () => {},
    maxProbes = 4000, deadline = Infinity, budgetScale = 1 } = options;
  const displays = new Map();
  const unshownFor = (slot, set, extra) => unshownBy(formatid, set, shares, slot, turns, { tables: displays, ...extra });
  const guided = order === 'guided';
  const validator = TeamValidator.get(formatid);
  const clause = validator.ruleTable.has('itemclause') && validator.dex.formats.get('itemclause').onValidateTeam;
  const inspectStats = trial => statHints(trial, slots, channel, difference(trial));
  const tried = new Set(), halves = {}, readings = new WeakMap();
  const shownBy = name => slots.find(x => x.side === identSide(name) && x.name === identName(name));
  // Later recipients can distinguish donor maxima that print the same
  // early transfers. These names order guesses only. The trial supplies
  // the loss step and tells us which holders to probe for healing items.
  const recipients = new Map(), sharedTransfers = new Set();
  for (const turn of turns) for (const [i, line] of turn.entries()) {
    if (!line.startsWith('|-heal|')) continue;
    const source = drained(turn[i - 1], line);
    if (!source) continue;
    const by = shownBy(source), to = shownBy(line.split('|')[2]);
    if (!to || by === to) continue;
    const key = `${identSide(source)} ${identName(source)}`;
    if (!recipients.has(key)) recipients.set(key, new Set());
    const group = recipients.get(key).add(to);
    if (group.size > 1) {
      if (by) sharedTransfers.add(by);
      for (const slot of group) sharedTransfers.add(slot);
    }
  }
  const pairedEffect = turns.some(turn => turn.some(l => l.startsWith('|-activate|') && l.includes('|[of] ')));
  const sharedHP = turns.some(turn => turn.some(line => line.startsWith('|-sethp|') ||
    line.startsWith('|move|') && validator.dex.moves.get(line.split('|')[3]).damageCallback));
  const linkedHP = sharedHP && recipients.size > 0;
  const lookaheads = new WeakMap();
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
  // Don't commit the whole pass to a local HP improvement.
  // Change to stat edits promptly and keep the other orders available.
  const ceiling = guided ? 192 : START_LIMIT;
  const maxTrials = ((options.maxTrials ?? options.openingTrials) ||
    Math.min(ceiling, 140 + turns.length * TRIALS_PER_TURN)) * budgetScale;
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
  const stoppedActor = line => line?.startsWith('|cant|') || line?.startsWith('|-damage|') &&
    tagsOf(line).from === 'confusion' ? line.split('|')[2] : undefined;
  // A Pokemon that could not move, hit itself or fainted first never shows what it
  // chose, and when it would have moved can depend on that: walk every choice of such
  // a turn where its place in the order is wrong, or was right only under
  // another choice than the first. A move printed without its target hides that too.
  const unshown = (base) => {
    const d = base?.built.report.diffs?.[0];
    const still = d && turns[d.turn]?.map(stoppedActor).filter(Boolean);
    if (!still) return false;
    const lines = [d.expected, d.actual].map(String);
    const ordered = lines.every(opensMoveAct);
    const [want, got] = lines.map(l => l.split('|'));
    const silent = ordered && !turns[d.turn].some(l => opensMoveAct(l) && l.split('|')[2] === got[2]);
    // What a move that never came would have used up ends right there (Charge).
    const idle = stoppedActor(turns[d.turn][d.index - 1]);
    if (idle && [want, got].some(p => p[1]?.startsWith('-') && p[2] === idle)) return true;
    if (want[1] === 'move' && [1, 2, 3].every(i => want[i] === got[i]) && (!want[4] || missedChoice(d))) return true;
    // A choice can still be queued after its user fainted.
    if (failedOnlyIn(got, want) && turns[d.turn].slice(0, d.index).some(l => l.startsWith('|faint|'))) return true;
    if (!still.length && !silent) return false;
    return base.built.pins?.variants?.[d.turn] ||
      ordered && (silent || lines.some(l => still.includes(l.split('|')[2])));
  };
  // A move refused at selection sees the moves held at the start
  // of the turn. One stopped in play can see a later transformation.
  const copiedBy = (side, name, turn, index) => {
    const before = turns.slice(0, turn).flat();
    if (index > 0) before.push(...turns[turn].slice(0, index));
    const is = who => identSide(who) === side && identName(who) === name;
    const [, kind, , into] = (before.findLast(line => /^\|(?:switch|drag|-transform)\|/.test(line) && is(line.split('|')[2])) || '').split('|');
    return kind === '-transform' ? shownBy(into) : slots.find(x => x.side === side && x.name === name);
  };
  // The guessed moves that can get a choice refused: those beside the move it showed (Last
  // Resort), unless its item holds it to another one, and that same move guessed for a foe
  // that knows Imprison, or for the one that foe turned into.
  const refusedFor = trial => {
    const { turn, index, actual, refused = [] } = difference(trial), [, kind, who, effect, stopped] = String(actual).split('|');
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
        const owner = copiedBy(x.side, x.name, turn, kind === 'cant' ? index : 0);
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
  // A local improvement in damage can lose the only explanation for a
  // later forced move. Keep a possible lock for the first order alone.
  const locks = resume ? [] : slots.filter(slot => slot.guessedLock);
  let best = resume;
  const test = async (sets, base, retry, prior = base) => {
    if (locks.length && Number.isFinite(best?.score[2]) && locks.some(({ s, i }) =>
      validator.dex.items.get(best.sets[s][i].item).isChoice && !validator.dex.items.get(sets[s][i].item).isChoice)) return;
    if (options.keep?.some(({ s, i, field }) => sets[s][i][field] !== resume.sets[s][i][field])) return;
    const taste = options.taste;
    if (taste && !taste.natures.includes(sets[taste.s][taste.i].nature)) return;
    const packedTeams = sets.map(pack);
    if (packedTeams.some(x => !x)) {
      if (!base) sets.forEach((team, s) => checkedTeam(formatid, team, `p${s + 1}`, { noStart: !known[s] }));
      return;
    }
    // A full retry can have found that an earlier entrance was a
    // disguise. Keep that reading with the dice while editing the team.
    const forced = retry === 'full' ? options.forced : base?.built.forced ?? options.forced;
    const key = [...forced || [], ...packedTeams].join('\n');
    if (!retry && tried.has(key)) return;
    tried.add(key);
    // Across search orders the same teams can start from different dice
    // or choices. Only reuse a short, unsuccessful trial with the exact
    // same input. It can guide a second edit, never become the witness.
    const remember = base && !retry && options.maxTrials == null;
    if (remember) {
      base.pinsKey ??= JSON.stringify([sampleSeed, base.built.pins]);
      const old = misses.get(key);
      if (old && old.pinsKey === base.pinsKey && !better(old.score, base.score)) {
        work.reused++;
        return { sets, built: old.built, score: old.score, sampleSeed };
      }
    }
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
      (retry ? retries.failed : retries.edits);
    // A later entrance can reveal another cost under a side condition.
    // A hit can also read what earlier transfers left. The lookahead
    // suggests amounts but never advances the trial.
    const ahead = !base && (linkedHP || sharedTransfers.size > 0 && turns.some(t => t.some(line => line.startsWith('|-sidestart|'))));
    const input = short && JSON.stringify([packedTeams, [...forced || []], sampleSeed, pins, layouts, snapshotHint, retry, wide, maxProbes, ahead]);
    const previous = direct ?? (short && short.get(input));
    const check = short && previous && globalThis.process?.env?.ENCOREABLE_VERIFY_PROBES;
    let built = previous && !check ? previous : await reconstruct({
      formatid, observed, channel, packedTeams, playerNames, sampleSeed, deadline, trialPlan, threads: 1, forced,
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
      pins, lookahead: ahead, settledRolls: retry === 'rolls',
      // An unseen choice keeps its number only under the layout it was found in.
      layouts,
      // When one slot changes, the first disagreement often stays on
      // this turn. Save the new team's state there on its way through.
      snapshotHint,
    });
    if (built !== previous && built.pins) built.pins = { ...built.pins, layouts: built.layouts };
    if (!direct) cache?.set(base, built);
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
    const future = linkedHP && built.ahead;
    if (built.ahead) {
      learnShares(shares, extractChannelMessages(built.ahead.rawLog.join('\n'), [-1])[-1], validator.dex);
      built = { ...built, ahead: null };
    }
    for (const [who, max] of usualMaxima(built.log)) {
      const slot = slots.find(slot => `${slot.side} ${slot.name}` === who);
      if (slot) maxed.set(slot, { max, set: sets[slot.s][slot.i] });
    }
    const rank = score(built, channel);
    const trial = { sets, built, score: rank, sampleSeed };
    if (future) lookaheads.set(trial, future);
    // An edit can move the dice after it. Durations drawn before then come out
    // another length, which says nothing about the edit: draw them again. The
    // search does so itself for a team that gets further than the best one.
    let drawn = trial;
    const shifted = base?.score && !retry && rank[0] < base.score[0] && shiftedPins(base.built, built);
    if (shifted) {
      const again = await test(sets, { built: { ...base.built, pins: shifted } }, 'align');
      if (better(again.score, rank)) drawn = again;
    }
    let latest = drawn;
    for (let from = 0, left = 12; left && (retry === 'speeds' || drawn !== trial) && drawn.score[0] !== null && drawn.score[0] < prior?.score?.[0]; left--) {
      const followed = followedPins(prior.built, latest.built, from);
      if (!followed) break;
      from = followed.turn;
      latest = await test(sets, { built: { ...prior.built, pins: followed.pins } }, 'align');
      if (better(latest.score, drawn.score)) drawn = latest;
    }
    // A changed tie can move an earlier damage draw. A recovery
    // several turns later can be the first line to distinguish it.
    if (retry === 'speeds' && drawn.score[0] < prior?.score?.[0] && Number.isFinite(drawn.score[2]) && drawn.built.pins) {
      const read = await hitsOf(drawn, difference(drawn));
      const pins = fittedPins(drawn.built, read);
      if (pins) {
        const again = await test(sets, { built: { ...drawn.built, pins } }, 'rolls');
        if (better(again.score, drawn.score)) drawn = again;
      }
    }
    // It can also put a Pokemon that never showed its choice out of place on a
    // turn the team before it got right: walk the choices of that turn. A spot
    // where that did not help four times is left alone.
    if (base?.score && !retry && better(base.score, drawn.score) && unshown(drawn)) {
      const { turn, index } = drawn.built.report.diffs[0], spot = `${turn}|${index}`;
      const failed = unhelped.get(spot) || 0;
      const again = failed < 4 && await test(sets, drawn, 'walk');
      if (again && better(again.score, drawn.score)) drawn = Object.assign(again, { unwalked: drawn });
      else unhelped.set(spot, failed + 1);
    }
    const unlucky = (d = difference(drawn)) => otherLength(d) || otherHits(d) || otherTarget(d, validator.dex) ||
      retry === 'speeds' && redrawAfterSpeed(d);
    while (base && (!retry || retry === 'speeds') && !better(drawn.score, best.score) && !Number.isFinite(drawn.score[2]) &&
      !drawn.built.report.complete && unlucky()) {
      const redrawn = await test(sets, drawn, 'redraw');
      if (!better(redrawn.score, drawn.score)) break;
      drawn = redrawn;
    }
    // A choice Showdown refused for a guess says nothing about what was asked here: ask it
    // again without that guess.
    for (const { slot, patch } of base && !drawn.built.report.complete ? refusedFor(drawn) : []) {
      const bare = await test(replace(drawn.sets, slot, patch), drawn);
      if (bare && better(bare.score, drawn.score)) return bare;
    }
    if (drawn !== trial) return drawn;
    if (remember && !built.report.complete && !better(rank, base.score) && misses.size < 2400) {
      const { inputLog, pins, report: { diffs } } = built;
      misses.set(key, { pinsKey: base.pinsKey, built: { inputLog, pins, forced: built.forced, report: { diffs } }, score: rank });
    }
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
  best ||= await test(teams);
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
  const redrawn = new Map(), walked = new Set(), solved = new Set();
  const fitted = new Set();
  const chaining = order === 'chain';
  let explored = null;
  // Whether what stopped a trial says which way its stats have to go.
  const readable = trial => Number.isFinite(trial.score[2]) || !trial.built.report.complete &&
    (Boolean(missedHit(trial, difference(trial), turns, slots)) || weighsHP(validator.dex, difference(trial), turns));
  search: while (!best.built.report.complete && !done()) {
    // Other dice took the same teams further. What was tried from the earlier line
    // says nothing about this one.
    if (best.sets === explored) tried.clear();
    explored = best.sets;
    const diff = difference(best);
    if (chaining) order = readable(best) ? 'chain' : 'repair';
    const relevant = focus(diff, turns, slots, best.built.rawLog);
    const raw = best.built.report.diffs[0];
    onProgress(`trial ${work.rebuilds}: turn ${diff.turn}, line ${diff.index}: ${raw.expected} / ${raw.actual}` +
      ` (${best.built.report.stop}, ${best.built.report.attempts} plays)`);
    // Several rolls on an earlier turn may have printed the same HP,
    // or a duration may first show when an effect ends. Try an earlier
    // draw before moving a team that already replayed the whole prefix.
    const [want, got] = [diff.expected, diff.actual].map(line => String(line).split('|'));
    const position = `${diff.turn}|${diff.index}${sameMove(want, got) ? '|move' : ''}`;
    const sameEffect = otherLength(diff);
    // The choice nothing showed may be all that is wrong.
    if (!walked.has(position) && unshown(best)) {
      walked.add(position);
      const replayed = await test(best.sets, best, 'walk');
      if (better(replayed.score, best.score)) {
        best = Object.assign(replayed, { unwalked: best });
        continue;
      }
    }
    // A drag can bring in a teammate with the same public name.
    // Retry that draw without the intended entrant's guessed item:
    // an immediate activation could have hidden the right draw.
    if (want[1] === 'move' && got[1] === 'move' && want[2] === got[2] && want[3] !== got[3] &&
        turns[diff.turn - 1]?.some(l => l.startsWith('|drag|' + want[2] + '|'))) {
      const slot = slots.find(x => x.side === identSide(want[2]) && x.name === identName(want[2]));
      if (slot && !slot.pinned && slot.items.includes('') && best.sets[slot.s][slot.i].item) {
        const bare = await test(replace(best.sets, slot, { item: '' }), best, 'redraw');
        if (bare && better(bare.score, best.score)) {
          best = bare;
          continue;
        }
      }
    }
    const redrawHP = !guided && Number.isFinite(best.score[2]);
    // A changed announcement can be a previously drawn duration, or
    // one more outcome of a multi-way draw on this very turn. Let the
    // simulator retry its choices before disturbing either team.
    const extraDraw = guided && want[1]?.startsWith('-') && got[1]?.startsWith('-') &&
      !HP_FIELD[want[1]] && !HP_FIELD[got[1]] && !sameEffect;
    if ((extraDraw || diff.turn > 1 && (redrawHP || sameEffect)) && !redrawn.has(position)) {
      const replayed = await test(best.sets, best, 'redraw');
      const improved = better(replayed.score, best.score);
      redrawn.set(position, improved);
      if (improved) {
        best = replayed;
        continue;
      }
    }
    const announcement = command => !!command?.startsWith('-') && !HP_FIELD[command];
    const returning = want[1] === '-heal' && got[1] === '-heal' && want[2] === got[2] &&
      turns[diff.turn].slice(0, diff.index).some(line => line.startsWith('|switch|' + want[2] + '|'));
    const earlierHit = (returning || order === 'repair') && best.score[2] >= -2 && best.score[2] < 0;
    const lock = sameEffect && want[1] === 'move' && got[1] === 'move';
    // A lock ending early can hide a second mismatch at the very
    // same line, such as a guessed recovery item on the target.
    const earlyFatigue = got.includes('[fatigue]') && !want.includes('[fatigue]');
    const changed = earlierHit || announcement(want[1]) !== announcement(got[1]);
    if (diff.turn > 1 && (lock || earlyFatigue || options.maxTrials == null && changed)) {
      const guesses = earlierHit ? earlierHitPins(best.built, diff.turn, want[2]) : priorDraws(best.built, diff.turn, lock);
      for (const pins of guesses) {
        if (done()) break;
        const base = { built: { ...best.built, pins } };
        let trial = await test(best.sets, base, returning ? 'rolls' : 'prior');
        // Ending a lock sooner can expose a condition the holder's
        // real ability prevented. Keep the new duration for that trial.
        if (lock && trial && !trial.built.report.complete && difference(trial).actual?.startsWith('|-start|' + want[2] + '|')) {
          const slot = slots.find(x => x.side === identSide(want[2]) && x.name === identName(want[2]));
          for (const ability of slot && !slot.pinned ? slot.abilities : []) {
            if (done()) break;
            if (ability === best.sets[slot.s][slot.i].ability || !validator.dex.abilities.get(ability).onTryAddVolatile) continue;
            const spared = await test(replace(best.sets, slot, { ability }), base, 'prior');
            if (spared && better(spared.score, best.score)) { trial = spared; break; }
          }
        }
        // A roll that leaves the right HP for a later heal can upset
        // recoil. An earlier recoil can depend on the HP of whoever
        // made the Substitute that broke, even after it was passed.
        if (returning && trial && !trial.built.report.complete) {
          const prior = difference(trial);
          // Recoil loses its optional [of] tag in the public protocol.
          if (prior.turn < diff.turn && tagsOf(prior.expected || '').from === 'Recoil' &&
              beforeRecoil(prior, turns)?.startsWith('|-damage|' + want[2] + '|')) {
            const holder = prior.expected.split('|')[2];
            const turn = turns.slice(0, prior.turn).findLastIndex(lines => lines.some(line =>
              line.startsWith(`|-damage|${holder}|`) && tagsOf(line).from === 'Recoil'));
            const maker = turn > 0 && substituteMaker({ turn, index: turns[turn].length - 1 }, turns, holder);
            const slot = maker && slots.find(x => x.side === identSide(maker) && x.name === identName(maker));
            if (slot && !slot.pinned && !slot.max) {
              for (const patch of nearbyHp(formatid, best.sets[slot.s][slot.i], training, 32)) {
                if (done()) break;
                const both = await test(replace(best.sets, slot, patch), { built: { ...best.built, pins } }, 'rolls');
                if (both && better(both.score, best.score)) { trial = both; break; }
              }
            }
          }
        }
        if (trial && (better(trial.score, best.score) ||
            earlyFatigue && level(trial.score, best.score) && !difference(trial).actual?.endsWith('|[fatigue]'))) {
          best = trial;
          continue search;
        }
      }
    }
    let next = best;
    const further = () => next.score[0] > best.score[0] || next.score[1] > best.score[1];
    const retreats = [];
    // And those that stop at the same line with something else in its place.
    const turned = [];
    const noteTurned = (slot, trial, patch) => {
      if (level(trial.score, best.score) && difference(trial).actual !== diff.actual) turned.push({ slot, trial, patch });
    };
    // The first kind again, off the team a refused item was taken from.
    let freed = null;
    // Another ability can bring back what the old one kept away before this line, such
    // as the damage of Spikes. An item can keep that away as well.
    const keptAway = async (slot, trial) => {
      const priority = set => validator.dex.abilities.get(set.ability).onModifyPriority;
      const d = difference(trial), actors = actorsOf(d);
      // An ability explaining the later effectiveness can change an
      // earlier hit or bring out a survival effect. Refit that hit.
      if (d.turn < diff.turn && d.expected?.startsWith('|-damage|') && /^\|-(?:damage|activate|ability|enditem)\|/.test(d.actual) &&
          [diff.expected, diff.actual].some(l => /^\|-(?:resisted|supereffective|immune)\|/.test(l))) {
        await solveHits(trial);
        if (further()) return true;
      }
      // An ability can leave the hit unchanged until a teammate also
      // has an ability it asks about. The teammate may since have left.
      const changed = validator.dex.abilities.get(trial.sets[slot.s][slot.i].ability);
      if (level(trial.score, best.score) && Number.isFinite(trial.score[2]) &&
          Object.values(changed).some(fn => typeof fn === 'function' && /\.hasAbility\b/.test(String(fn)))) {
        const asked = await itemQuestions(trial, d.turn, changed);
        for (const other of slots) {
          if (other === slot || other.pinned || other.s !== slot.s) continue;
          const events = asked.get(`${other.side}:${other.i}`);
          for (const ability of other.abilities) {
            if (ability === trial.sets[other.s][other.i].ability || !events?.has(`#ability:${toID(ability)}`)) continue;
            const paired = !done() && await test(replace(trial.sets, other, { ability }), trial);
            if (!paired) continue;
            if (better(paired.score, next.score)) next = paired;
            if (!further() && readable(paired)) await solveHits(paired);
            if (further()) return true;
          }
        }
      }
      // An ability can restore the missing announcement
      // too early. Keep it while fitting the order of the effects.
      if (d.turn === diff.turn && d.index < diff.index && d.actual === diff.expected && d.actual?.startsWith('|-')) {
        // At upkeep, fit the simulator's Speeds after any boosts
        // before trying other spreads that undo the preceding hits.
        if (closing(d)) {
          const model = new Battle({ formatid }), blocked = new Set();
          const moved = [`${slot.side}:${slot.i}:ability`];
          try {
            await inPlace(model, { trial, moved, blocked });
            // A third actor may need another item to keep the order
            // it had against one of the two on an earlier turn.
            const pair = [d.expected, d.actual].map(line => pacedBy(holderOf(line), d, turns, slots));
            for (const rival of blocked) {
              if (further() || done()) break;
              if (!pair.includes(rival)) await tryRival(model, { trial, moved, rival });
            }
          } finally { model.destroy(); }
        }
        if (further() || await tryOrder(trial)) return true;
      }
      // Restoring priority can put this user ahead of a stopped
      // action, or make its own earlier flinch appear too soon.
      if (actors[1] === slot && priority(trial.sets[slot.s][slot.i]) &&
          [d.expected, d.actual].some(line => line.startsWith('|cant|')) &&
          await tryStopped(trial, [d.expected, d.actual].map(l => l.split('|')), actors)) return true;
      // Giving up a priority ability can explain the effect but put
      // another guessed priority user ahead of this one.
      if (priority(best.sets[slot.s][slot.i]) && !priority(trial.sets[slot.s][slot.i]) &&
          actors[0] === slot) {
        const model = new Battle({ formatid });
        try { await ranked(model, { trial, moved: [`${slot.side}:${slot.i}:swap`] }); }
        finally { model.destroy(); }
        if (further()) return true;
      }
      const actual = String(d.actual), [, kind, who = '', item] = actual.split('|'), { from } = tagsOf(actual);
      if (!better(best.score, trial.score) || !slot.items.length ||
        identSide(who) !== slot.side || identName(who) !== slot.name) return false;
      // Changing ability can enable a guessed item that was silent
      // earlier. Keep the ability and try that slot empty.
      if (kind === '-enditem' && item === trial.sets[slot.s][slot.i].item && slot.items.includes('')) {
        return tryChange(slot, { item: '' }, trial);
      }
      if (!from) return false;
      // The discarded ability may also have hidden the recoil of a
      // guessed item. Keep the new ability while refitting that hit.
      if (from.startsWith('item: ')) return want[1] === '-damage' && solveWithout(trial, slot, 'ability');
      if (from.startsWith('ability: ')) return false;
      // Where the guesses hold none that keeps it away, those the simulator asked for.
      const id = `${slot.side}:${slot.i}`, known = new Set(slot.items);
      for (const item of known) if (await tryChange(slot, { item }, trial)) return true;
      // One it asked for by name (Heavy-Duty Boots) comes before those it only gave a turn.
      const asked = (await inspectStats(trial)).equipment.get(id);
      const named = item => [...asked.values()].some(events => events.has(`#item:${toID(item)}`));
      for (const item of slot.extraItems(asked).filter(item => !known.has(item)).sort((a, b) => named(b) - named(a)).slice(0, 4)) {
        if (await tryChange(slot, { item }, trial)) return true;
      }
      return false;
    };
    // A change that needs a second one can stop long before the trial it was made to. The two
    // together start from the dice of the one that got further: the other never threw the later ones.
    const furtherOf = (trial, prior) => (better(prior.score, trial.score) ? prior : trial);
    // What its item was thought to spare it from (Safety Goggles in a Sandstorm) can have been its ability's
    // doing (Sand Rush), so that it was free to hold another. One answer goes for all that show the same line.
    const sparing = new Map();
    const sparedByAbility = async (trial, base) => {
      if (!trial?.built.report.diffs.length || base && !better(base.score, trial.score)) return trial;
      const { turn, index, expected, actual } = difference(trial), [, kind, who] = String(actual).split('|'), slot = shownBy(who);
      if (!kind?.startsWith('-') || !slot || slot.pinned || String(expected).startsWith(`|${kind}|${who}|`)) return trial;
      const set = trial.sets[slot.s][slot.i];
      let by = slot;
      if (base) {
        const was = base.sets[slot.s][slot.i];
        if (toID(was.item) === toID(set.item) || toID(was.ability) !== toID(set.ability)) return trial;
        // The new item can be announced by another Pokemon's
        // guessed ability before it ever affects a hit.
        if (kind === '-item') {
          const { from, of } = tagsOf(actual), other = of && shownBy(of);
          if (other && from === 'ability: ' + trial.sets[other.s][other.i].ability) by = other;
        }
      } else if (!(kind === '-ability' && actual.split('|')[3] === set.ability) &&
          !(expected?.startsWith('|switch|') && tagsOf(actual).from === 'ability: ' + set.ability)) return trial;
      if (by.pinned) return trial;
      const key = `${by.side}:${by.i}:${turn}:${index}`;
      const abilities = sparing.get(key) || by.abilities.filter(ability => toID(ability) !== toID(trial.sets[by.s][by.i].ability));
      sparing.set(key, []);
      for (const ability of abilities) {
        const again = !done() && await test(replace(trial.sets, by, { ability }), base ?? trial);
        if (!again || !better(again.score, trial.score)) continue;
        sparing.set(key, [ability]);
        return again;
      }
      return trial;
    };
    const hitItems = new Map();
    let itemFallback;
    // A damage item can undo an order that both guessed items
    // slowed down or sped up together. Drop the other one too
    // before spending either holder's investment on Speed.
    const dropRivalItem = (base, trial, slot, raced) => {
      const rival = raced.includes(slot) && raced.find(x => x !== slot);
      if (rival && !rival.pinned && rival.items.includes('') &&
          [slot, rival].every(x => validator.dex.items.get(base.sets[x.s][x.i].item).onModifySpe) && !done()) {
        return test(replace(trial.sets, rival, { item: '' }), base);
      }
    };
    const tryChange = async (slot, patch, base = best, other = null, tiedOrders = null) => {
      if (done()) return true;
      if (patch.item && !patch.ability && slot.working.length) {
        const { ability } = base.sets[slot.s][slot.i];
        const [working] = slot.working;
        if (!slot.working.some(x => toID(x) === toID(ability)) &&
          await tryChange(slot, { ...patch, ability: working }, base, other, tiedOrders)) return true;
      }
      let sets = replace(base.sets, slot, patch);
      if (other) {
        for (const edit of Array.isArray(other) ? other : [other]) sets = replace(sets, edit.slot, edit.patch);
      }
      let trial = await test(sets, base);
      // Fixing which side switches first can expose a guessed
      // ability of the departing Pokemon at the very same line.
      if (trial && want[1] === 'switch' && got[1] === 'switch' && level(trial.score, best.score)) trial = await sparedByAbility(trial);
      else if (patch.item !== undefined && !patch.ability && !other) trial = await sparedByAbility(trial, base);
      // A possible donor can lose the item on an earlier hit if the
      // earlier attacker was guessed empty. Keep the donor and try
      // occupying the slot where that same item now shows up.
      if (patch.item && trial && trial.score[0] <= diff.turn && validator.dex.items.get(patch.item).onHit &&
          tagsOf(String(diff.expected)).from === 'item: ' + patch.item) {
        // If restoring the donor still leaves this item missing, look
        // for its recipient in that trial, even after it left the field.
        if (level(trial.score, best.score)) {
          for (const recipient of (await inspectStats(trial)).received) {
            if (await occupy(trial, recipient, true)) return true;
          }
        }
        const { actual } = difference(trial);
        if (actual?.startsWith('|-damage|') && tagsOf(actual).from === 'item: ' + patch.item &&
            await occupy(trial, shownBy(actual.split('|')[2]))) return true;
      }
      // A replacement item can put an earlier HP line back at a
      // mismatch we already solved by redrawing. Give the changed
      // team the same opportunity before changing its investments.
      if (trial && patch.item !== undefined && base === best && !other && Number.isFinite(trial.score[2]) &&
          trial.score[0] < diff.turn && redrawn.get(trial.score.slice(0, 2).join('|')) && !done()) {
        const replayed = await test(trial.sets, trial, 'redraw');
        if (replayed && better(replayed.score, trial.score)) trial = replayed;
      }
      // Losing priority can put the target's hidden choice first.
      if (trial && patch.ability && base === best && got[1] === '-hint' &&
          trial.score[0] === diff.turn && trial.score[1] < diff.index &&
          await tryReplaced(trial, diff.turn, difference(trial).actual?.split('|'))) return true;
      // A hidden choice can restore the right actor but expose a
      // flinch at the same line. Keep that choice while trying protection.
      if (trial && patch.moves && base === best && level(trial.score, best.score) && want[1] === 'move' &&
          got[2] !== want[2] && difference(trial).actual === `|cant|${want[2]}|flinch` && await trySparing(trial)) return true;
      // Dropping a late guessed move can also undo an earlier order.
      const shorter = patch.moves && patch.moves.length < base.sets[slot.s][slot.i].moves.length;
      if (trial && (shorter || patch.item) && base === best && !other && !trial.built.report.complete) {
        // A promising item can fall short even when moving the stats
        // alone came closer. Fit them together before weaker items.
        if (training.evs && patch.item && patch.item === hitItems.get(slot)?.[0] &&
            trial.score[0] === best.score[0] && trial.score[1] === best.score[1] &&
            trial.score[2] > best.score[2] && !done()) {
          const prior = next;
          await solveHits(trial, [[false, true]]);
          // A match can expose the guessed item immediately or cost
          // its holder the very next choice. Fit the next item instead.
          if (further() && !next.built.report.complete) {
            const d = difference(next);
            if (d.turn === diff.turn && d.index === diff.index + 1 && d.actual?.includes(patch.item) ||
                d.turn === diff.turn + 1 && d.refused?.includes(`${slot.side}:${slot.i}`)) {
              if (!itemFallback || better(next.score, itemFallback.score)) itemFallback = next;
              hitItems.get(slot).shift();
              next = prior;
              // A prior change may have explained more of this hit
              // without the unwanted announcement.
              if (prior.score[2] > trial.score[2] && !done()) await solveHits(prior, [[false, true]]);
            }
          }
          if (further() || done()) return true;
        }
        // A damage item can put its holder behind the target. Removing
        // an unexpected transfer can also uncover a race between two
        // other actors. Fit each newly exposed order once.
        const otherDiff = difference(trial);
        const raced = actorsOf(otherDiff);
        if (raced.includes(slot) && (shorter && behind(trial) || patch.item && hitItems.get(slot)?.includes(patch.item)) ||
            patch.item && got[1] === '-item' && raced.length && level(trial.score, best.score) &&
            !turned.some(t => difference(t.trial).actual === otherDiff.actual)) {
          const both = patch.item && await dropRivalItem(base, trial, slot, raced);
          if (both) {
            if (better(both.score, next.score)) next = both;
            if (!further() && readable(both)) await solveHits(both);
            if (further() || done()) return true;
          }
          const paced = await placed({ trial, moved: [`${slot.side}:${slot.i}:${shorter ? 'moves' : 'item'}`] });
          if (paced && !further()) await solveHits(paced.trial);
          if (further()) return true;
        }
      }
      if (tiedOrders && trial && !done() && trial.score[0] < base.score[0]) {
        const pins = rejoinPins(base.built, trial.built);
        if (pins) {
          const again = await test(sets, { built: { ...base.built, pins } }, 'align');
          if (again && better(again.score, trial.score)) trial = again;
        }
      }
      if (tiedOrders && trial && base === best && trial.score[0] === best.score[0] && trial.score[1] === best.score[1]) {
        tiedOrders.push(trial);
      }
      if (trial && better(trial.score, next.score)) next = trial;
      else if (trial && base === best && Number.isFinite(trial.score[2]) &&
        (trial.score[0] < best.score[0] || resume && trial.score[1] < best.score[1])) {
        if (!other && patch.ability && await keptAway(slot, trial)) return true;
        // A newly selectable move may cost the holder protection
        // from an earlier hit. Refit that hit with the choice available.
        if (patch.moves && patch.item === '' && want[1] === 'cant' && !want[4]) {
          await solveHits(trial);
          if (further()) return true;
        }
        retreats.push({ slot, trial });
      } else if (trial && base === freed?.base && !other && Number.isFinite(trial.score[2])) freed.trials.push({ slot, trial });
      else if (trial && base === best && !other) {
        noteTurned(slot, trial, patch);
        // Another ability can speak of a move only guessed for a foe (Anticipation).
        if (Object.keys(patch).join() === 'ability' && (await keptAway(slot, trial) || identName(String(difference(trial).actual).split('|')[2] || '') === slot.name &&
          await tryForeseen(trial, base))) return true;
      }
      return further();
    };
    // A change can explain this line and undo an earlier one, on this turn or
    // before. Mend that from the changed team: an order by its actors' Speeds,
    // an amount by the stats the simulator read for it.
    const behind = trial => trial.score[0] < best.score[0] ||
      trial.score[0] === best.score[0] && trial.score[1] < best.score[1];
    const mendHit = async (trial, hints) => {
      for (const { slot, stat } of hints) {
        if (slot.pinned) continue;
        const fixed = options.sets[slot.s][slot.i].nature;
        for (const patch of levels(trial.sets[slot.s][slot.i], stat, validator.dex, fixed, training)) {
          if (await tryChange(slot, patch, trial)) return true;
        }
      }
      return false;
    };
    const mend = async (trial) => {
      if (!behind(trial)) return false;
      if (await tryOrder(trial)) return true;
      return Number.isFinite(trial.score[2]) && mendHit(trial, (await inspectStats(trial)).hints);
    };
    // Whether a trial stopped on this Pokemon acting too early or too late. Two
    // that are replaced go in the order of the Speeds of those that left.
    const mover = (line, d) => {
      const [, kind, who] = String(line).split('|');
      if (kind === 'switch') return standing(d, turns, slots).get(who.slice(0, 3));
      return opensMoveAct(line) ? pacedBy(who, d, turns, slots) : undefined;
    };
    const paceOf = (trial, slot) => {
      const d = difference(trial);
      const acts = line => mover(line, d) === slot;
      return acts(d.actual) ? 'early' : acts(d.expected) ? 'late' : undefined;
    };
    // One Speed can move an actor too early and another too late, with the one
    // that fits both neighbours in between. Halve the gap until it is found.
    const betweenSpeeds = async (base, slot, amounts = [], undone = []) => {
      const set = base.sets[slot.s][slot.i], { dex } = validator;
      const at = async (nature, v) => {
        const edited = await test(replace(base.sets, slot, {
          nature, evs: invest(set.evs, 'spe', v, training.budget), ...(training.evs && { ivs: { ...set.ivs, spe: topIv(training, set, 'spe') } }),
        }), base, 'between');
        if (!edited) return;
        if (better(edited.score, next.score)) next = edited;
        if (further()) return 'found';
        if (Number.isFinite(edited.score[2])) (better(edited.score, base.score) ? amounts : undone).push(edited);
        return paceOf(edited, slot);
      };
      const natures = options.sets[slot.s][slot.i].nature ? [set.nature] : new Set([set.nature, 'Serious',
        ...['plus', 'minus'].map(sign => dex.natures.all().find(n => n[sign] === 'spe').name)]);
      for (const nature of natures) {
        let low = 0, high = training.cap;
        const first = !done() && await at(nature, low);
        const last = first && first !== 'found' && !done() && await at(nature, high);
        if (first === 'found' || last === 'found') return true;
        if (!first || !last || first === last) continue;
        while (high - low > (training.evs ? 4 : 1) && !done()) {
          const mid = (low + high) >> 1, state = await at(nature, mid);
          if (state === 'found') return true;
          if (!state) break;
          if (state === first) low = mid;
          else high = mid;
        }
      }
      return false;
    };
    // The stats of this Pokemon that nothing shown before this line can have used.
    const unread = (slot, d) => {
      const free = new Set(['atk', 'def', 'spa', 'spd']);
      const its = who => identSide(who) === slot.side && identName(who) === slot.name;
      let move, by;
      for (const line of [...turns.slice(0, d.turn).flat(), ...turns[d.turn].slice(0, d.index)]) {
        const [, kind, who, name] = line.split('|');
        if (kind === 'move') [by, move] = [who, validator.dex.moves.get(name)];
        if (kind === '-damage' && tagsOf(line).from === 'confusion' && its(who)) for (const s of ['atk', 'def']) free.delete(s);
        // The comparison read even the attacks the holder never
        // used. A new nature can put either above the named stat.
        if (kind === '-start' && its(who) && /^(?:protosynthesis|quarkdrive)(?:atk|def|spa|spd)$/.test(name)) free.clear();
        // What a Substitute costs is no hit.
        if (kind !== '-damage' || !move || move.category === 'Status' || tagsOf(line).from) continue;
        const physical = move.category === 'Physical';
        if (its(by)) free.delete(move.overrideOffensiveStat || (physical ? 'atk' : 'spa'));
        if (its(who)) free.delete(move.overrideDefensiveStat || (physical ? 'def' : 'spd'));
      }
      return free;
    };
    // Two actions in the wrong order can need another Speed on either actor and
    // nothing else, so its other stats stay as they are, or those a hit has used.
    const inOrder = async (model, { trial, moved }) => {
      const d = difference(trial);
      const actors = [d.actual, d.expected].map(line => mover(line, d));
      if (!actors.every(Boolean) || actors[0] === actors[1]) return;
      for (const [i, slot] of actors.entries()) {
        const key = `${slot?.side}:${slot?.i}:spe`;
        if (!slot || slot.pinned || moved.includes(key) || done()) continue;
        const set = trial.sets[slot.s][slot.i];
        // Trick Room turns the order around.
        for (const free of [null, unread(slot, d)]) for (const fast of [i === 1, i !== 1]) {
          const patch = heldEnd(model, set, 'spe', fast, options.sets[slot.s][slot.i].nature ? [set.nature] :
            model.dex.natures.all().map(n => n.name), training, free);
          const paced = patch && await test(replace(trial.sets, slot, patch), trial);
          if (paced && better(paced.score, trial.score)) return { trial: paced, moved: [...moved, key] };
        }
      }
    };
    // One pair in the wrong order can take a Speed that puts another pair wrong,
    // and that one a third. Learn each pair from the trial that got it wrong, and
    // give all of them Speeds that fit every pair met so far. Where none do, whoever was
    // met may need an item for it.
    const crossed = new Set();
    let exposed;
    // When Speed was announced as the best stat, prefer it above
    // every stat still unchanged at that point, unless Speed changed too.
    const rivals = ['atk', 'def', 'spa', 'spd'], swiftest = new Map(), boosted = new Map(), changesForm = new Set();
    for (const line of turns.flat()) {
      const [, kind, who = '', what = ''] = line.split('|'), id = `${identSide(who)}: ${identName(who)}`;
      if (kind === 'detailschange' || kind === '-formechange') changesForm.add(id);
      else if (kind === 'switch' || kind === 'drag') boosted.delete(id);
      else if (/^-(?:boost|unboost|setboost)$/.test(kind)) {
        if (!boosted.has(id)) boosted.set(id, new Set());
        boosted.get(id).add(what);
      } else if (/^-(?:swapboost|copyboost|invertboost)$/.test(kind)) boosted.set(id, new Set(STAT_IDS));
      else if (kind === '-start' && /^(?:protosynthesis|quarkdrive)spe/.test(what)) {
        const changed = boosted.get(id), prior = swiftest.get(id);
        swiftest.set(id, rivals.filter(s => prior?.includes(s) || !changed?.has('spe') && !changed?.has(s)));
      }
    }
    const staysBest = (model, slot, set, nature, value) => (swiftest.get(`${slot.side}: ${slot.name}`) || []).every(s =>
      model.statModify(model.dex.species.get(set.species).baseStats, { ...set, nature, evs: { ...set.evs, [s]: 0 }, ivs: { [s]: training.evs ? training.ivsOf(set, s)[0] : set.ivs?.[s] ?? training.ivCap } }, s) < value);
    const belowSpeed = (model, slot, set, patch) => {
      if (!swiftest.has(`${slot.side}: ${slot.name}`)) return patch;
      const next = { ...set, ...patch, evs: { ...set.evs, ...patch.evs }, ivs: { ...set.ivs, ...patch.ivs } }, { baseStats } = model.dex.species.get(set.species);
      const value = s => model.statModify(baseStats, { ...next, ivs: { [s]: next.ivs[s] ?? training.ivCap } }, s);
      for (const s of rivals) {
        while (value(s) >= value('spe') && next.evs[s] > 0) next.evs[s] = Math.max(0, next.evs[s] - (training.evs ? 4 : 1));
        if (value(s) >= value('spe') && training.evs) next.ivs[s] = training.ivsOf(set, s)[0];
      }
      return { ...patch, evs: next.evs, ...(training.evs && { ivs: next.ivs }) };
    };
    const tryLowerPriority = async (base, slot, line) => {
      if (!slot || slot.pinned || line[1] !== 'move') return false;
      const { dex } = validator, set = base.sets[slot.s][slot.i];
      const shown = dex.moves.get(line[3]), optional = set.boxes?.standIns;
      if (!shown.exists || !optional?.length) return false;
      // The simulator may choose a revealed move for someone that
      // never acted here. An ability can raise every guessed move
      // of one category while leaving another at the same base priority.
      if (!optional.some(m => dex.moves.get(m).id === shown.id)) {
        return unsaid(difference(base).turn, line[2]) && placeOf(shown, set) > shown.priority &&
          tryPriority(base, slot, true, line);
      }
      const required = set.moves.filter(m => !optional.includes(m));
      const pool = replayMovePool(dex, formatid, dex.species.get(set.species).id);
      const later = [...pool].map(m => dex.moves.get(m))
        .filter(m => m.exists && m.priority < shown.priority && !required.includes(m.name))
        .sort((a, b) => a.priority - b.priority);
      for (const move of later) {
        if (await tryChange(slot, { moves: [...required, move.name] }, base)) return true;
      }
      return false;
    };
    const fitOrder = async (model, { trial: base, moved, tie = false, keep, blocked = crossed }) => {
      const speedOf = set => model.statModify(model.dex.species.get(set.species).baseStats, { ...set, ivs: { spe: set.ivs?.spe ?? training.ivCap } }, 'spe');
      const known = new Map(), pairs = [], formes = new Set();
      // Another item can put an earlier turn out of order. The hits
      // matched before that change still need their investments.
      const through = difference(better(best.score, base.score) ? best : base);
      let trial = base, reached;
      while (pairs.length < 10 && !done()) {
        const d = difference(trial);
        const entry = arriving(d), early = preparing(d);
        const lines = entry || early || [d.expected, d.actual].map(String), who = lines.map(holderOf);
        // A faster entrant can be the first to announce a guessed
        // ability. Restoring the old order could undo a later one.
        if (trial !== base && /^ability: /.test(tagsOf(String(d.actual)).from) && !isLater(d)) exposed = trial;
        // Once the right actor goes first, its equipment can still
        // change whether the earlier hit stopped it.
        if (trial !== base && who[0] && who[0] === who[1]) {
          if (!await trySparing(trial)) await missingStop(trial);
        }
        if (!who.every(Boolean) || who[0] === who[1]) return reached;
        const switching = lines.every(line => line.startsWith('|switch|'));
        const evolving = lines.every(evolves);
        if (!entry && !switching && !evolving && !lines.every(opensMoveAct) && !lines.every(line => line.startsWith('|-'))) return reached;
        // The known side has no editable slot. It still supplies the
        // outgoing Speed against which the other side has to fit.
        const active = switching && occupants(d, turns);
        const actors = who.map(ident => {
          const name = switching ? active.get(ident.slice(0, 3)) : ident;
          if (!name) return null;
          const slot = pacedBy(name, d, turns, slots);
          if (!slot || slot.pinned || slot === keep) return { side: identSide(name), name: identName(name) };
          if (!known.has(slot)) {
            const set = training.settled(base.sets[slot.s][slot.i]);
            const now = speedOf(set);
            const fixed = options.sets[slot.s][slot.i].nature;
            const all = speedsOf(model, set, fixed, training, changesForm.has(`${slot.side}: ${slot.name}`));
            const alike = nature => (fixed ? [model.dex.natures.get(nature)] : model.dex.natures.all())
              .filter(n => ['plus', 'minus'].every(sign => (n[sign] === 'spe') === (model.dex.natures.get(nature)[sign] === 'spe')));
            const best = all.filter(x => alike(x.set.nature).some(n => staysBest(model, slot, set, n.name, x.value)));
            known.set(slot, { now, speeds: best.length ? best : all });
          }
          return { side: identSide(name), name: identName(name),
            slot, speeds: known.get(slot).speeds };
        });
        if (!actors.every(Boolean) || !actors.some(actor => actor.slot)) return reached;
        // A replacement goes by the Speed left to the one that fainted.
        const over = switching ? turns[d.turn].slice(0, d.index).includes('|upkeep') :
          !!entry || !early && !evolving && lines.every(line => line.startsWith('|-'));
        const closing = !switching && over && atClose(d, turns);
        const paced = await paces(trial, d.turn, { ended: !tie && over && !closing, moves: lines.every(opensMoveAct), closing, entry }, actors);
        if (!paced) return reached;
        const { tables, tied } = paced;
        for (const [k, { slot }] of actors.entries()) if (slot && paced.changed[k]) formes.add(slot);
        // Told the same twice, the Speeds are not what is wrong, but for two equally fast
        // whose effects then come in an order that no dice change (Leftovers after Grassy Terrain).
        const pair = { first: actors[0].slot, second: actors[1].slot, tables, strict: tied };
        const told = pairs.find(x => x.first === pair.first && x.second === pair.second && JSON.stringify(x.tables) === JSON.stringify(tables));
        if (told && (told.strict || !tied)) return reached;
        if (told) told.strict = true;
        else pairs.push(pair);
        const opposite = { first: pair.second, second: pair.first, tables: [tables[1], tables[0]] };
        if (tie) {
          // Require support in both directions for this pair only.
          pairs.push(opposite);
          tie = false;
        }
        // A shared end-of-turn effect can run in the opposite order
        // to the moves. Let the closest Speeds tie on the first try.
        const prior = closing && turns[d.turn].slice(0, d.index).filter(opensMoveAct).map(holderOf);
        const reverse = prior && prior.indexOf(who[1]) >= 0 && prior.indexOf(who[1]) < prior.indexOf(who[0]) &&
          tagsOf(lines[0]).from === tagsOf(lines[1]).from;
        // A shared recovery can run on both holders before the first
        // holder's next effect. Try a tie before reversing their order.
        const last = closing && turns[d.turn][d.index - 1];
        const sharedHeal = last && !tied && holderOf(last) === who[1] && last.startsWith('|-heal|') &&
          lines[0].startsWith('|-heal|') && tagsOf(last).from && tagsOf(last).from === tagsOf(lines[0]).from;
        // Both meet halfway. Where that undoes an earlier hit, one of them alone
        // may still have the room.
        const meet = async (held, tiedGroup = null) => {
          const speeds = tiedGroup || sharedHeal && orderedSpeeds([...pairs, opposite], known, true, held) ||
            !reverse && orderedSpeeds(pairs, known, false, held) || orderedSpeeds(pairs, known, true, held) ||
            orderedSpeeds(pairs.map(x => ({ ...x, strict: false })), known, true, held);
          let { sets } = base;
          const changed = [], disturbed = [];
          if (!speeds && !held) for (const slot of known.keys()) blocked.add(slot);
          for (const [slot, { value, v, set: { nature, ivs } }] of speeds || []) {
            const set = base.sets[slot.s][slot.i];
            if (value === known.get(slot).now && (!formes.has(slot) || set.nature === nature)) continue;
            changed.push(`${slot.side}:${slot.i}:spe`);
            // Two natures that give one Speed give another forme two.
            const natures = model.dex.natures.all().filter(n => !formes.has(slot) ||
              ['plus', 'minus'].every(sign => (n[sign] === 'spe') === (model.dex.natures.get(nature)[sign] === 'spe')));
            const preserved = heldSpread(model, set, 'spe', value, options.sets[slot.s][slot.i].nature ? [set.nature] :
              natures.map(n => n.name).filter((n, i, all) => staysBest(model, slot, set, n, value) || !all.some(x => staysBest(model, slot, set, x, value))), training, unread(slot, through));
            if (!preserved) disturbed.push(slot);
            sets = replace(sets, slot, belowSpeed(model, slot, set, preserved ||
              { nature, evs: invest(set.evs, 'spe', v, training.budget), ...(training.evs && { ivs }) }));
          }
          // A previous tie may have settled several residual orders.
          // Move its other participants with the one that has to slow down.
          if (tiedGroup) {
            const before = changed.length;
            const value = speeds.get(pair.second).value;
            for (const slot of slots) {
              if (slot.pinned || known.has(slot)) continue;
              const set = training.settled(sets[slot.s][slot.i]);
              if (speedOf(set) !== known.get(pair.second).now) continue;
              const patch = heldSpread(model, set, 'spe', value, [set.nature], training);
              if (!patch) continue;
              sets = replace(sets, slot, patch);
              changed.push(`${slot.side}:${slot.i}:spe`);
            }
            if (changed.length === before) return;
          }
          const played = changed.length && await test(sets, trial, 'speeds', base);
          // The Speed needed for closing effects or replacements
          // can put a hidden choice ahead of the move that stopped it.
          if (played && base === best && behind(played)) {
            const stop = difference(played), actors = actorsOf(stop);
            if (actors.length && (closing || switching && over) && stop.turn === diff.turn &&
                await tryLowerPriority(played, actors[1], stop.actual.split('|'))) return;
            // A stopped action can also need an earlier priority to
            // keep its place when fitting the end of a later turn.
            if (actors.length && (closing || switching && over || atClose(diff, turns)) &&
                (stop.actual.startsWith('|cant|') || stop.expected.startsWith('|cant|')) &&
                await tryStopped(played, [stop.expected, stop.actual].map(l => l.split('|')), actors)) return;
          }
          return played && { trial: played, moved: [...new Set([...moved, ...changed])], both: changed.length > 1, disturbed };
        };
        let step = await meet();
        // An unshown choice may already be faster than the next
        // move. Slow it enough to follow the preceding move too,
        // so it needn't choose a lower priority to get past it.
        if (!step && pair.first && lines[0].startsWith('|cant|') && lines[1].startsWith('|move|')) {
          const earlier = turns[d.turn].slice(0, d.index).findLast(l => l.startsWith('|move|'))?.split('|')[2];
          if (earlier && !who.includes(earlier)) {
            const fixed = { side: identSide(earlier), name: identName(earlier) };
            const before = await paces(trial, d.turn, { moves: true }, [fixed, actors[0]]);
            if (before) {
              pairs.push({ second: pair.first, tables: before.tables });
              step = await meet();
            }
          }
        }
        if (!step) return reached;
        if (closing && training.evs && pair.first && pair.second && pairs.length === 1 && better(base.score, step.trial.score)) {
          // Move the leader as far as possible to disturb the tie as little as possible.
          const leader = known.get(pair.first);
          const speeds = orderedSpeeds(pairs, new Map(known).set(pair.first, { ...leader, now: leader.speeds.at(-1).value }));
          const together = speeds && await meet(null, speeds);
          if (together && better(together.trial.score, step.trial.score)) step = together;
        }
        // An earlier pair can still cost HP or a defence when moving
        // the latest one. Try keeping that participant at its old Speed.
        const hold = [pair.first, pair.second];
        if (training.evs && pairs.length > 1) hold.push(...step.disturbed);
        for (const held of step.both ? new Set(hold) : []) {
          if (!held || !better(base.score, step.trial.score) || done()) continue;
          const alone = await meet(held);
          if (alone && better(alone.trial.score, step.trial.score)) step = alone;
        }
        ({ trial } = step);
        if (Number.isFinite(trial.score[2]) || trial.built.report.complete || better(trial.score, best.score)) return step;
        // Past the order it started from, another one can still be wrong before the best trial's.
        if (better(trial.score, (reached?.trial || base).score)) reached = step;
      }
      return reached;
    };
    // A choice nothing showed may only have moved a wrong order one line on, to
    // where no Speed mends it. The trial before that choice still has the first.
    const allInOrder = async (model, step) => await fitOrder(model, step) ||
      step.trial.unwalked && await fitOrder(model, { ...step, trial: step.trial.unwalked });
    // The priority of a move, which an ability of its user can raise (Prankster).
    const placeOf = (move, { ability }) => validator.dex.abilities.get(ability).onModifyPriority?.call({}, move.priority, { hp: 1, maxhp: 1 }, null, { ...move }) ?? move.priority;
    const replacedMove = (plan, line) => line?.[1] === 'move' &&
      plan?.actions?.[identSide(line[2])]?.some(action => action?.encored && action.user === line[2]);
    const tryReplaced = (base, turn, line, later = true) => replacedMove(trialPlan.plain?.plans[turn], line) &&
      tryPriority(base, shownBy(line[2]), later, line);
    // A stand-in that acted too soon can hide a choice that never
    // executed. Rank alternatives by the Dex and let the simulator
    // decide the order, including any effects that change priority.
    // An action that sleep, a flinch or its own confusion stopped shows no move at
    // all: one of each other priority is enough to find its place.
    const tryStopped = async (base, lines, actors) => {
      const d = difference(base);
      // A choice replaced before execution is invisible too. The
      // observed move need not have the priority of the chosen one.
      const plan = trialPlan.plain?.plans[d.turn];
      const replaced = (who, move) => plan?.order.some(a => a.kind === 'cant' && !a.chosen &&
        a.side === identSide(who) && a.slot === identSlot(who) && a.tried === toID(move));
      // When both choices were stopped, first try restoring their
      // relative order without changing a move that did run.
      const first = actors[0];
      if (base === best && first && !first.pinned && first.items.length &&
          lines.every(l => l[1] === 'cant' && !l[4])) {
        for (const [, item] of paceChanges(first, 1, base.sets)) {
          const trial = !done() && await test(replace(base.sets, first, { item }), base);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          if (!further()) await placed({ trial, moved: [`${first.side}:${first.i}:item`] });
          if (further()) return true;
        }
      }
      // A late hidden move can be the only way to get past a
      // previous action. Speeding that action up lets an ordinary
      // move land between it and the actor that went ahead here.
      if (base === best && lines[0][1] === 'cant' && !lines[0][4]) {
        for (const line of turns[d.turn].slice(0, d.index)) {
          if (!line.startsWith('|move|')) continue;
          const by = mover(line, d);
          if (!by || by.pinned || !by.items.length || actors.includes(by)) continue;
          for (const [, item] of paceChanges(by, 1, base.sets)) {
            if (await tryChange(by, { item }, base)) return true;
            const [fast] = extremes(by, base.sets[by.s][by.i], 'spe', validator.dex, options.sets[by.s][by.i].nature, training);
            if (fast && await tryChange(by, { ...fast, item }, base)) return true;
            // The first stopped actor may also need to slow down
            // to fit between that move and the next action.
            const first = actors[0];
            if (fast && first && !first.pinned) {
              const set = base.sets[first.s][first.i];
              const slow = { evs: invest(set.evs, 'spe', 0, training.budget) };
              // After a Speed boost, zero investment can still leave
              // the stopped actor ahead. Lower its IV at the same time.
              if (training.evs && boosted.get(`${first.side}: ${first.name}`)?.has('spe')) {
                slow.ivs = { ...set.ivs, spe: training.ivsOf(set, 'spe')[0] };
              }
              // The old item can have supplied some of the damage.
              // Refit those hits without losing either Speed change.
              const sets = replace(replace(base.sets, by, { ...fast, item }), first, slow);
              const initial = !done() && await test(sets, base);
              if (initial && better(initial.score, next.score)) next = initial;
              if (further()) return true;
              if (initial && Number.isFinite(initial.score[2])) {
                for (const { slot, stat } of (await inspectStats(initial)).hints) {
                  if (slot !== by || stat === 'spe') continue;
                  const evs = invest(fast.evs, stat, training.cap, training.budget, null, 'spe');
                  const hit = !done() && await test(replace(sets, by, { evs }), initial);
                  if (!hit || !better(hit.score, initial.score)) continue;
                  if (better(hit.score, next.score)) next = hit;
                  // The attack can still need a different IV or a
                  // change on the second target of a spread hit.
                  if (!further() && readable(hit)) {
                    const fitted = await solveHits(hit, undefined, by);
                    if (!further() && level(fitted.score, best.score)) await placed({ trial: fitted, moved: [] });
                  }
                  if (further()) return true;
                }
              }
            }
          }
        }
      }
      // Both choices can be hidden. The one shown second may
      // need a later move even when the first set is known.
      for (const [i, l] of lines.entries()) {
        // A recovery can open the action before a second condition
        // prevents the user from revealing its move.
        const stopped = i === 0 && turns[d.turn][d.index + 1]?.startsWith(`|cant|${l[2]}|`);
        const hidden = l[1] === 'cant' && (!l[4] || replaced(l[2], l[4])) ||
          (stopped || i === 0 && l[1] === '-activate') && unsaid(d.turn, l[2]) ||
          replacedMove(plan, l);
        if (!hidden) continue;
        // A stopped move that used up a condition can already be on the set.
        // Try its Speed before replacing it with a faster guess.
        if (i === 0) {
          const at = d.index + (stoppedActor(d.expected) ? 0 : 1), turn = turns[d.turn];
          const end = turn[at + 1]?.split('|');
          if (stoppedActor(turn[at]) === l[2] && end?.[1] === '-end' && end[2] === l[2] &&
              validator.dex.conditions.get(end[3]?.replace(/^move: /, '')).onMoveAborted) continue;
        }
        if (await tryPriority(base, actors[i], i, l)) return true;
      }
      return false;
    };
    // A guessed item can disable a move or lock in another. Even a
    // later Struggle can suggest a lock that hides this earlier choice.
    const trySelectable = async (base, slot, moves) => {
      if (await tryChange(slot, { moves }, base)) return true;
      const item = validator.dex.items.get(base.sets[slot.s][slot.i].item);
      return slot.items.length && (item.isChoice || item.onDisableMove) && tryChange(slot, { moves, item: '' }, base);
    };
    const tryPriority = async (base, slot, later, line) => {
      if (!slot || slot.pinned) return false;
      const set = base.sets[slot.s][slot.i];
      const optional = set.boxes?.standIns || [];
      const required = set.moves.filter(m => !optional.includes(m));
      // A stolen or copied ability can split a bracket that the
      // original set already covers. Ask with the one at this request.
      const actor = slot.side + ':' + identSlot(line[2]);
      const request = base.built.variantsTried?.hidden.find(p => p.key === actor);
      const places = m => { const move = validator.dex.moves.get(m); return [move.priority, placeOf(move, request || set)]; };
      // The refused replacement might not have been selectable. Try
      // another move of its priority even if the set already shows it.
      const refused = line[1] === 'cant' && line[4];
      const has = set.moves.filter(m => m !== refused).map(m => places(m).join()), known = set.moves.flatMap(places);
      // A condition can stop a guess but let a revealed move of
      // the same priority run. Keep one guess per priority for
      // earlier turns, even if a revealed move also has that place.
      const kept = [...required, ...optional.filter((m, k) =>
        !optional.slice(0, k).some(x => places(x).join() === places(m).join()))].slice(0, 3);
      const kinds = new Map();
      for (const id of set.boxes && required.length < 4 ? replayMovePool(validator.dex, formatid, validator.dex.species.get(set.species).id) : []) {
        const move = validator.dex.moves.get(id), at = places(id), key = `${at} ${move.category === 'Status'}`;
        // A move's own priority callback can separate it from every
        // move of the same listed priority in this particular battle.
        if (move.onModifyPriority && !set.moves.includes(move.name)) kinds.set(id, move);
        else if (move.name !== refused && !has.includes(at.join()) && !kinds.has(key) &&
          (later ? Math.min(...at) < Math.max(...known) : Math.max(...at) > Math.min(...known))) kinds.set(key, move);
      }
      // A late guess can hide an ordinary choice made too fast by a
      // guessed ability. Try the revealed moves without that ability.
      if (!later && line[1] === 'cant' && required.length && optional.some(m => places(m)[1] < 0) &&
          validator.dex.abilities.get(set.ability).onModifySpe) {
        for (const ability of slot.abilities) {
          if (ability !== set.ability && await tryChange(slot, { moves: required, ability }, base)) return true;
        }
      }
      // Changing the priority of a stopped choice can also replace
      // the guessed base of a later powered hit. Try keeping it first.
      const powered = set.boxes?.zOptions && set.moves.find(m => optional.includes(m) &&
        set.boxes.zOptions.some(o => o.move === m && toID(o.item) === toID(set.item)));
      for (const move of kinds.values()) {
        if (powered && required.length < 3 && await trySelectable(base, slot, [...required, powered, move.name])) return true;
        if (await trySelectable(base, slot, [...required, move.name])) return true;
        if (kept.length > required.length && await tryChange(slot, { moves: [...kept, move.name] }, base)) return true;
      }
      // A replacement or a stopped choice can share priority with
      // the preceding move. Fit the earlier user's Speed as well.
      if (!later && (line[1] === 'move' || line[1] === 'cant' && !line[4] && kinds.size)) {
        const d = difference(base);
        const before = turns[d.turn].slice(0, d.index).findLast(l => l.startsWith('|move|') &&
          (line[1] === 'cant' || l.split('|')[4] === line[2]));
        const by = before && mover(before, d);
        if (by && by !== slot) {
          const user = base.sets[by.s][by.i], at = placeOf(validator.dex.moves.get(before.split('|')[3]), user);
          // The ordinary choices below already try the earlier actor's item.
          const matching = line[1] === 'cant' && at === 0 ? [] : [...kinds.values()].filter(move => places(move.id).includes(at));
          const shown = line[1] === 'move' && known.includes(at);
          // Speeding up the preceding actor can undo an earlier order.
          // Try letting the hidden choice come later instead.
          if (line[1] === 'cant' && set.evs.spe) {
            const evs = invest(set.evs, 'spe', 0, training.budget);
            for (const move of matching) {
              if (await tryChange(slot, { moves: [...required, move.name], evs }, base)) return true;
            }
          }
          const edits = !by.pinned && (shown || matching.length) ? extremes(by, user, 'spe', validator.dex, options.sets[by.s][by.i].nature, training) : [];
          for (const patch of edits) {
            if (shown && await tryChange(by, patch, base)) return true;
            for (const move of matching) {
              if (await tryChange(slot, { moves: [...required, move.name] }, base, { slot: by, patch })) return true;
            }
          }
        }
      }
      // With an ordinary one it can still be in the wrong place by its Speed alone.
      const ordinary = [...kinds.values()].sort((a, b) => Math.abs(places(a.id)[1]) - Math.abs(places(b.id)[1])).slice(0, 2);
      const model = ordinary.length && new Battle({ formatid });
      if (model) try {
        for (const move of ordinary) {
          const trial = !done() && await test(replace(base.sets, slot, { moves: [...required, move.name] }), base, 'prior');
          const moved = [`${slot.side}:${slot.i}:swap`];
          const paced = trial && await inPlace(model, { trial, moved });
          // An ordinary choice in place of a late one can get ahead
          // of the previous actor. Keep it while fitting that actor's item.
          if (!paced && !further() && trial && !later && base === best && line[1] === 'cant' && !line[4] &&
              trial.score[0] === diff.turn && trial.score[1] < diff.index && difference(trial).actual === diff.expected) {
            const rival = actorsOf(difference(trial))[0];
            if (rival && !rival.pinned && await tryRival(model, { trial, moved, rival })) return true;
          }
          // What the others gave up for their Speed can be what an earlier hit went by.
          if (paced && !further()) await solveHits(paced.trial);
          if (further()) return true;
        }
      } finally { model.destroy(); }
      return false;
    };
    const sameRecipient = d => String(d.expected).startsWith('|-item|') && String(d.actual).startsWith(`|-item|${d.expected.split('|')[2]}|`);
    // Two actors printed the same kind of line in the opposite order.
    // Ask about their common spreads and both extremes together before
    // trying equipment that could also disturb the following request.
    const tryOrder = async (base, refit = base === best, fixed = null) => {
      const d = difference(base);
      // The recipient of an item can be the same in both logs. The
      // donors can race, and lose their position letters on fainting.
      const donors = sameRecipient(d);
      // Abilities starting again can announce their effects on a
      // partner. Order the two sources when both effects are present.
      const effects = [d.expected, d.actual].map(String);
      const abilities = training.evs && d.turn > 0 && effects.every(line => line.startsWith('|-') &&
        (line.startsWith('|-ability|') || line.includes('|ability: ') || tagsOf(line).from?.startsWith('ability: '))) && isLater(d);
      const lines = effects.map(line => {
        const parts = line.split('|');
        if (abilities) parts[2] = holderOf(line);
        else if (donors || !/^p[12][a-d]: /.test(parts[2])) parts[2] = tagsOf(line).of;
        return parts;
      });
      // A slower guess can make the search pick a preparation for
      // the rival whose move was never seen. Try the old order too.
      const actions = [d.expected, d.actual].every(opensMoveAct) ||
        !!fixed && opensMoveAct(d.expected) && !!announcedMove(validator.dex, lines[1]);
      const switching = lines.every(p => p[1] === 'switch');
      // Different effects can announce simultaneous entrants. Treat their
      // public subjects as order hints, whatever each line calls them.
      const announced = lines.every(p => p[1]?.startsWith('-'));
      const leads = announced && expandedFormat(formatid) && (d.turn === 0 || fixed && arriving(d));
      // The effects at the end of a turn run by Speed too, whatever each prints.
      const residual = training.evs && announced && (order === 'repair' || base !== best) &&
        turns[d.turn].indexOf('|upkeep') > d.index;
      // An actor that moved first may announce an effect second in
      // another sort on this turn. A Speed tie can explain both.
      const reversed = training.evs && announced && d.index >= 0 && isLater(d) &&
        turns[d.turn].slice(0, d.index).findLast(l => l.startsWith('|move|'))?.startsWith(`|move|${lines[1][2]}|`);
      if (!actions && !switching && !leads && !residual && !reversed && !abilities && !(announced && lines[0][1] === lines[1][1])) return false;
      if (!lines.every(p => /^p[12][a-d]?: /.test(p[2])) || lines[0][2] === lines[1][2]) return false;
      // A switch announces the incoming set, and goes by the Speed of the other.
      const active = switching && standing(d, turns, slots);
      const actors = lines.map(p => switching ? active.get(p[2].slice(0, 3)) :
        pacedBy(p[2], d, turns, slots));
      if (chaining && base === best && (actions || switching)) {
        const model = new Battle({ formatid });
        try {
          const ordered = await inOrder(model, { trial: best, moved: [] });
          if (ordered && better(ordered.trial.score, next.score)) next = ordered.trial;
          if (further()) return true;
        } finally { model.destroy(); }
      }
      if (fixed) {
        for (const [i, slot] of actors.entries()) {
          if (!slot || slot.pinned || fixed.includes(slot)) continue;
          const set = base.sets[slot.s][slot.i];
          for (const value of [i === 0 ? training.cap : 0, training.cap >> 1, i === 0 ? 0 : training.cap]) {
            const evs = invest(set.evs, 'spe', value, training.budget, undefined, 'hp');
            if (await tryChange(slot, { evs }, base)) return true;
          }
        }
        return false;
      }
      if (actions && await tryStopped(base, lines, actors)) return true;
      // The order of a stopped action can fit by moving its opponent
      // first, but then their end-of-turn effects run in the wrong order.
      // Let the faster actor choose a later move instead.
      if (reversed && validator.dex.gen <= 3) {
        const stopped = turns[d.turn].slice(0, d.index).findLast(l => l.startsWith(`|cant|${lines[0][2]}|`));
        if (stopped && !stopped.split('|')[4] && await tryPriority(base, actors[0], true, stopped.split('|'))) return true;
      }
      if (actions && await tryLowerPriority(base, actors[1], lines[1])) return true;
      // A forced choice can change which action appears first. Replace
      // the assumed item and try the moves the log actually showed,
      // without optional fillers. Recheck both actors' earlier order.
      if (base === best && order === 'repair' && actions && actors[0]?.items.length && !done()) {
        reads ??= await inspectStats(base);
        const slot = actors[0];
        if (slot === reads.unavailable) {
          const set = base.sets[slot.s][slot.i];
          const shorter = withoutFillers(set);
          const budget = trials() + 72;
          for (const item of slot.items) {
            if (item === set.item) continue;
            for (const moves of shorter ? [shorter, set.moves] : [set.moves]) {
              if (done() || trials() >= budget) break;
              const patch = { moves, item };
              if (await tryChange(slot, patch)) return true;
              for (const actor of actors) {
                if (!actor || actor.pinned) continue;
                const current = base.sets[actor.s][actor.i];
                for (const value of [0, training.cap]) {
                  const evs = invest(current.evs, 'spe', value, training.budget);
                  if (await tryChange(slot, patch, base, { slot: actor, patch: { evs } })) return true;
                }
              }
            }
          }
        }
      }
      if (refit && !done() && (reversed || donors || order === 'repair' && actions)) {
        const tiedOrders = [];
        const tied = await tiedInvestments(base, actors, d.turn, training);
        // An EV-only tie can cost a donor the HP or defence that
        // matched the hit. Try meeting with other IVs or natures too.
        if ((donors || reversed && abilities && !tied.length) && training.evs && !done()) {
          const model = new Battle({ formatid });
          try {
            const step = await fitOrder(model, { trial: base, moved: [], tie: true });
            // Meeting at one Speed can disturb the very hit that
            // triggered the effects. Refit it with the tie in place.
            if (step && Number.isFinite(step.trial.score[2])) await solveHits(step.trial);
            if (step && better(step.trial.score, next.score)) next = step.trial;
            if (further()) return true;
          } finally { model.destroy(); }
        }
        for (const { changes: [edit, other] } of tied.slice(0, 12)) {
          if (await tryChange(edit.slot, edit.patch, base, other, tiedOrders)) return true;
        }
        // A tie that removes one overtaking actor can expose another
        // on the same line. Try moving that actor without undoing
        // the first change or disturbing other investments.
        for (const trial of tiedOrders) {
          const { actual } = difference(trial), p = String(actual).split('|');
          if (!opensMoveAct(actual) || lines.some(l => l[2] === p[2])) continue;
          const slot = slots.find(s => s.side === p[2].slice(0, 2) && s.name === p[2].slice(5));
          if (!slot || slot.pinned) continue;
          const set = trial.sets[slot.s][slot.i];
          for (const value of [0, training.cap]) {
            const evs = invest(set.evs, 'spe', value, training.budget);
            if (await tryChange(slot, { evs }, trial)) return true;
          }
        }
      }
      const edits = actors.map(slot => slot ? extremes(slot, base.sets[slot.s][slot.i], 'spe', validator.dex,
        options.sets[slot.s][slot.i].nature, training) : []);
      // A faster outgoing Pokémon may have fainted before its own
      // choice ran. Try a later priority with the new Speeds so that
      // both the preceding hit and the replacement order can match.
      const lateChoice = async trial => {
        const stop = difference(trial);
        if (stop.turn !== d.turn || stop.index >= d.index) return false;
        const who = occupants(d, turns).get(lines[0][2].slice(0, 3));
        const faint = turns[d.turn].slice(0, d.index).find(l => l === '|faint|' + who);
        return faint && unsaid(d.turn, who) && tryPriority(trial, actors[0], true, faint.split('|'));
      };
      if (switching && base === best && edits[0].length && !edits[1].length && !done()) {
        const trial = await test(replace(base.sets, actors[0], edits[0][0]), base);
        if (trial && better(trial.score, next.score)) { next = trial; return true; }
        if (trial && await lateChoice(trial)) return true;
      }
      // A double switch can need both outgoing investments to
      // change. Preserve those while fixing an earlier order.
      if (switching && base === best && order === 'repair' && expandedFormat(formatid) && edits.every(list => list.length)) {
        const [first, second] = actors;
        for (const value of [0, training.cap >> 2, training.cap >> 1, training.cap - (training.cap >> 2)]) {
          if (done()) return true;
          const set = base.sets[second.s][second.i];
          const evs = invest(set.evs, 'spe', value, training.budget);
          const sets = replace(replace(base.sets, first, { evs: edits[0][0].evs }), second, { evs });
          const changed = await test(sets, base);
          if (!changed) continue;
          if (better(changed.score, next.score)) { next = changed; return true; }
          if (await lateChoice(changed)) return true;
          if (changed.score[0] < best.score[0] && await tryOrder(changed, false, actors)) return true;
        }
      }
      // An ability can put an action first or last whatever the Speeds, and
      // another one leaves the order wrong until a Speed changes too.
      if (base === best && order === 'repair' && actions) {
        for (const slot of actors) {
          if (!slot || slot.pinned) continue;
          for (const ability of slot.abilities) {
            if (done()) return true;
            if (toID(ability) === toID(base.sets[slot.s][slot.i].ability)) continue;
            const changed = await test(replace(base.sets, slot, { ability }), base, 'order');
            if (!changed) continue;
            if (better(changed.score, next.score)) { next = changed; return true; }
            const still = difference(changed);
            if (still.turn !== d.turn || still.index !== d.index || still.actual !== d.actual) continue;
            for (const [i, actor] of actors.entries()) {
              if (!actor || actor.pinned) continue;
              if (await tryChange(actor, { evs: edits[i][i].evs }, changed)) return true;
            }
          }
        }
      }
      // If changing an actor undoes an earlier order, try changing
      // that order's other actor too. Keep this to one earlier turn.
      if (base === best && order === 'repair' && !done()) {
        for (const [i, slot] of actors.entries()) {
          if (!slot || slot.pinned) continue;
          for (const { evs } of edits[i]) {
            if (done()) return true;
            const changed = await test(replace(base.sets, slot, { evs }), base);
            if (!changed) continue;
            if (better(changed.score, next.score)) { next = changed; return true; }
            if (behind(changed) && await tryOrder(changed)) return true;
          }
        }
      }
      // An earlier hit or recoil can depend on the HP investment
      // of the outgoing Pokémon. Pair the proposed change of Speed
      // with another maximum before giving up on the switch order.
      if (switching && base === best && order === 'repair' && !done()) {
        for (const [i, slot] of actors.entries()) {
          if (!slot || slot.pinned || slot.max) continue;
          for (const speed of edits[i]) {
            const set = withBoxes(base.sets[slot.s][slot.i], speed);
            for (const patch of nearbyHp(formatid, set, training).slice(0, 8)) {
              if (await tryChange(slot, { ...speed, ...patch })) return true;
            }
          }
        }
      }
      const fast = [], earlier = retreats.length;
      for (const [i, slot] of actors.entries()) {
        if (!slot || slot.pinned) continue;
        for (const patch of [...slot.guesses, ...edits[i]]) if (await tryChange(slot, patch, base)) return true;
        if (guided) continue;
        if (switching || base !== best || order === 'repair') {
          // A different nature can undo a prior hit even if Speed alone
          // can put the actors in the observed order.
          for (const { evs } of edits[i]) if (await tryChange(slot, { evs }, base)) return true;
        }
        // Moving points out of HP may undo an earlier hit. Give each
        // other investment a chance to pay for the same Speed.
        const { evs } = base.sets[slot.s][slot.i];
        fast[i] = [edits[i][0]];
        for (const donor of STAT_IDS.filter(s => s !== 'spe' && evs[s])) {
          const paid = invest(evs, 'spe', training.cap, training.budget, donor);
          if (fast[i].some(p => STAT_IDS.every(s => p.evs[s] === paid[s]))) continue;
          const patch = { ...edits[i][0], evs: paid };
          fast[i].push(patch);
          if (await tryChange(slot, patch, base)) return true;
        }
      }
      const undone = [];
      if ((actions || switching && chaining) && !guided && (base !== best || order === 'repair')) {
        for (const slot of actors) {
          const amounts = [];
          if (slot && !slot.pinned && await betweenSpeeds(base, slot, [], amounts)) return true;
          undone.push(...amounts.map(trial => ({ slot, trial })));
        }
      }
      if (edits.every(list => list.length)) {
        const displaced = leads ? [] : null;
        for (const i of [0, 1]) {
          if (await tryChange(actors[0], edits[0][i], base, { slot: actors[1], patch: edits[1][1 - i] }, displaced)) return true;
          if (training.evs) {
            // Some move variants constrain IVs. Also try this order
            // leaving both sets' original IVs to the validator.
            const keep = ({ evs, nature }) => ({ evs, nature });
            if (await tryChange(actors[0], keep(edits[0][i]), base, { slot: actors[1], patch: keep(edits[1][1 - i]) }, displaced)) return true;
          }
        }
        // The lead that went first may have been hiding a third
        // announcement. Keep this pair while trying the new actor.
        if (displaced) for (const trial of displaced) {
          if (await tryOrder(trial, false, actors)) return true;
        }
        if (guided) return false;
        // The pair that gives this order can break an earlier one with a third
        // actor, whose own Speed then has to fit between other actions. Where
        // it does and an amount is off next, mend that and hold all three.
        if (actions && base === best && order === 'repair' && !done()) {
          const pair = await test(replace(replace(base.sets, actors[0], edits[0][0]), actors[1], edits[1][1]), base, 'between');
          const missed = pair && behind(pair) && difference(pair);
          for (const line of missed ? [missed.expected, missed.actual] : []) {
            const p = String(line).split('|');
            const third = opensMoveAct(line) && slots.find(x => x.side === identSide(p[2]) && x.name === identName(p[2]));
            if (!third || third.pinned || actors.includes(third)) continue;
            const amounts = [];
            if (await betweenSpeeds(pair, third, amounts)) return true;
            const moved = [...actors, third].map(x => `${x.side}:${x.i}:spe`);
            const from = amounts.sort((a, b) => better(a.score, b.score) ? -1 : better(b.score, a.score) ? 1 : 0)
              .slice(0, 2).map(trial => ({ trial, moved }));
            if (from.length && await chase(from)) return true;
          }
        }
        // Both extreme orders can conflict with the entrance order of
        // a third Pokémon. Try a middle investment on the other actor.
        for (const i of [0, 1]) {
          const slot = actors[1 - i];
          const { evs } = base.sets[slot.s][slot.i];
          for (const value of [training.cap >> 1, training.cap >> 2, training.cap - (training.cap >> 2)]) {
            const patch = { evs: invest(evs, 'spe', value, training.budget) };
            for (const high of fast[i]) {
              if (await tryChange(actors[i], high, base, { slot, patch })) return true;
            }
          }
        }
      }
      // The Speed that puts two actions in order can pay with, or need, stats an
      // amount before them depends on. Mend that amount and hold the Speed.
      if ((actions || switching && chaining) && (base === best || base === freed?.base) && order === 'repair' && resume && !done()) {
        const seen = new Map();
        // The one that acted too early slower, or the other one faster, first.
        const speeds = new Battle({ formatid });
        const speedOf = (set, { baseStats } = speeds.dex.species.get(set.species)) =>
          speeds.statModify(baseStats, { ...set, ivs: { spe: set.ivs?.spe ?? training.ivCap } }, 'spe');
        const aside = ({ slot, trial }) => {
          const [now, was] = [trial, base].map(({ sets }) => speedOf(sets[slot.s][slot.i]));
          return Number(slot === actors[1] ? now >= was : now <= was);
        };
        const from = [...base === best ? retreats.slice(earlier) : freed.trials, ...undone].map(x => ({ ...x, aside: aside(x) }))
          .sort((a, b) => a.aside - b.aside || (better(a.trial.score, b.trial.score) ? -1 : 1))
          .filter(({ slot, trial: { score }, aside }) => {
            const at = [slot.side, slot.i, score[0], score[1], aside].join();
            seen.set(at, (seen.get(at) || 0) + 1);
            return seen.get(at) <= 2;
          }).slice(0, 8).map(({ slot, trial }) => ({ trial, moved: [`${slot.side}:${slot.i}:spe`] }));
        speeds.destroy();
        if (from.length && await chase(from)) return true;
      }
      // One actor's item and the other actor's investment can have to
      // change together. Consult the equipment handlers Showdown looked
      // up while reading Speed, including on earlier turns. If the new
      // item disturbs a previous order, try fixing that order as well.
      if (base === best && order === 'repair' && !done()) {
        reads ??= await inspectStats(base);
        for (const [i, slot] of actors.entries()) {
          if (!slot?.items.length || slot.pinned) continue;
          const current = base.sets[slot.s][slot.i];
          const seen = reads.speedReads.get(`${slot.side}:${slot.i}`) || new Set();
          const extra = slot.extraItems(new Map([[0, seen]]));
          const matches = slot.items.filter(item => effectMatchesLooked(validator.dex, 'item', item, seen));
          const candidates = new Set([...(slot.items.includes('') ? [''] : []), ...matches, ...extra]);
          for (const item of candidates) {
            if (done()) return true;
            if (item === current.item) continue;
            const changed = await test(replace(base.sets, slot, { item }), base);
            if (changed) {
              if (better(changed.score, next.score)) { next = changed; return true; }
              if (await mend(changed)) return true;
            }
            for (const patch of edits[1 - i]) {
              if (await tryChange(slot, { item }, base, { slot: actors[1 - i], patch })) return true;
            }
            const paces = new Set(changed && [paceOf(changed, slot)]);
            // The item alone may have been tried at an earlier stop.
            let held = changed;
            for (const patch of edits[i]) {
              if (done()) return true;
              const end = await test(replace(base.sets, slot, { item, ...patch }), base);
              if (!end) continue;
              if (better(end.score, next.score)) next = end;
              if (further()) return true;
              paces.add(paceOf(end, slot));
              held ??= end;
            }
            // Too slow at one end with this item and too fast at the other.
            if (paces.has('early') && paces.has('late') && await betweenSpeeds(held, slot)) return true;
          }
        }
      }
      // Reassigning Speed can break an earlier hit. Refit the
      // other investments under each nature before asking again.
      if (refit && order === 'repair' && !training.evs && !done()) {
        const open = actors.filter(slot => slot && !slot.pinned);
        const stop = () => done() || work.passes >= 48 * budgetScale;
        for await (const [edit, other] of fitSpreads(base, open, options, work, stop, true)) {
          if (await tryChange(edit.slot, edit.patch, base, other)) return true;
        }
      }

      return false;
    };
    // A boost can follow from the stats of whoever faces the one it names
    // (Download): one of those as high or low as it goes, then the others the
    // other way, first under the nature that took and then under any. What that
    // frees goes to the first again.
    const facing = async () => {
      const made = [];
      if (!otherStat(diff)) return made;
      reads ??= await inspectStats(best);
      const asked = new Map();
      for (const { slot, stat } of reads.hints) {
        if (slot.pinned || stat === 'hp' || stat === 'spe' || slot.side === identSide(want[2])) continue;
        asked.set(slot, [...asked.get(slot) || [], stat]);
      }
      const model = new Battle({ formatid });
      try {
        for (const [slot, stats] of asked) for (const stat of stats) for (const most of [true, false]) for (const mild of [true, false]) {
          const free = unread(slot, diff), moved = [];
          const natures = options.sets[slot.s][slot.i].nature ? [best.sets[slot.s][slot.i].nature] :
            validator.dex.natures.all().map(n => n.name);
          let { sets } = best, last = best;
          for (const s of [stat, ...stats.filter(x => x !== stat), stat]) {
            if (done()) return made;
            const set = sets[slot.s][slot.i];
            const patch = heldEnd(model, set, s, (s === stat) === most, mild && s !== stat ? [set.nature] : natures, training, free);
            if (!patch) break;
            free.delete(s);
            if (!moved.includes(`${slot.side}:${slot.i}:${s}`)) moved.push(`${slot.side}:${slot.i}:${s}`);
            sets = replace(sets, slot, patch);
            const trial = await test(sets, last);
            if (!trial) continue;
            last = trial;
            if (better(trial.score, next.score)) next = trial;
            if (further()) return made;
            if (readable(trial)) made.push({ trial, moved: [...moved] });
          }
        }
      } finally { model.destroy(); }
      return made;
    };
    // One hit can need several stats to move at once: a frailer target takes too
    // much from an earlier attacker, whose other targets then take too little.
    // Follow each edit to the hit it undoes and mend that one with a stat not
    // moved yet, keeping the teams that get furthest at each step.
    // The items that move a missed hit the way it has to go, those that make it
    // about as large as it has to be first.
    const itemsFor = async (trial, read, hit, turn, items) => {
      const weights = await itemWeights(trial, read.by, turn, read.at, items, read.computed);
      const [least, most] = [Math.min(...hit.steps), Math.max(...hit.steps)];
      const off = item => Math.max(0, Math.log(least / weights.get(item)), Math.log(weights.get(item) / most));
      return [...items].filter(item => weights.has(item) && weights.get(item) > 1 === hit.more).sort((a, b) => off(a) - off(b));
    };
    const askedItems = (slot, asked) => new Set([...slot.items.filter(item => effectMatchesLooked(validator.dex, 'item', item, asked)),
      ...slot.extraItems(asked && new Map([[0, asked]]))]);
    // Fit the earlier line the change of item disturbed.
    const restoreEarlier = async (model, base, trial, slot) => {
      if (trial.built.report.complete) return trial;
      const d = difference(trial);
      // The item may have let an earlier move through an immunity.
      // The attacker can also change the move, leaving this holder
      // free to use the item needed for the later hit.
      if (d.actual?.startsWith('|-immune|') && shownBy(d.actual.split('|')[2]) === slot) {
        const move = turns[d.turn]?.slice(0, d.index).findLast(l => l.startsWith('|move|'));
        const user = move && shownBy(move.split('|')[2]);
        if (!user || user.pinned) return trial;
        for (const ability of user.abilities) {
          if (done() || ability === trial.sets[user.s][user.i].ability) continue;
          const again = await test(replace(trial.sets, user, { ability }), base);
          if (again && better(again.score, trial.score)) return again;
        }
      }
      // The lost item may instead have settled an earlier order,
      // including between two recoveries at the end of a turn.
      if (closing(d) && [d.expected, d.actual].some(line => pacedBy(holderOf(line), d, turns, slots) === slot)) {
        return (await allInOrder(model, { trial, moved: [] }))?.trial || trial;
      }
      const raced = actorsOf(d);
      if (!raced.includes(slot)) return trial;
      const both = await dropRivalItem(base, trial, slot, raced);
      if (both && better(both.score, trial.score)) return both;
      for (const ability of slot.abilities) {
        if (done() || !validator.dex.abilities.get(ability).onModifySpe || toID(ability) === toID(trial.sets[slot.s][slot.i].ability)) continue;
        const paced = await test(replace(trial.sets, slot, { ability }), trial);
        if (paced && better(paced.score, trial.score)) return paced;
      }
      // The former rival may simply have been slower. Keep the stats
      // fitted to the earlier hits while trying the order again.
      return (await inOrder(model, { trial, moved: [] }))?.trial || trial;
    };
    // The forme whose HP a slot had in the last trial.
    const bodyIn = (model, slot, set) => {
      const { max, set: played } = maxed.get(slot) || {};
      return played?.species === set.species ? bodyOf(model, played, max) : model.dex.species.get(set.species);
    };
    const hpChoices = (model, trial, slot) => {
      const set = trial.sets[slot.s][slot.i];
      return hpChanges(model, bodyIn(model, slot, set), set, training);
    };
    const coverChanges = (trial, read, hit, target, held) => {
      const model = new Battle({ formatid }), tries = [], { coverHP: source, coverSpeed: pace } = hit;
      try {
        // An earlier hit took its power from Speed. It can leave
        // just enough for the final hit to break the Substitute.
        if (pace && !pace.pinned) {
          const set = trial.sets[pace.s][pace.i], values = speedsOf(model, set, true, training);
          for (let i = 1; i < 10; i++) {
            const { v, set: { ivs } } = values[Math.floor(values.length * i / 10)];
            const evs = invest(set.evs, 'spe', v, training.budget, undefined, 'hp');
            tries.push(replace(trial.sets, pace, { evs, ivs }));
          }
        }
        // When the callback read both current HPs the larger
        // Substitute can break first. Keep an earlier transfer
        // onto the attacker on one pair of maxima, too.
        if (source) {
          const range = slot => {
            if (!slot || slot.pinned || slot.max) return [];
            const missed = read.missedHP(`${slot.side} ${slot.name}`);
            return hpChoices(model, trial, slot).filter(x => !missed(x.max));
          };
          const edge = (a, b) => held ? a.max - b.max : b.max - a.max;
          const high = range(target).sort(edge)[0];
          if (high) tries.push(replace(trial.sets, target, high.patch));
          const prior = read.hits.findLast(x => x.target === source && x.given?.slot && x.exact?.amounts && x.exact.room);
          const donor = prior?.given.slot, donors = range(donor);
          for (const { patch, max } of range(source).sort(edge).reverse()) {
            const room = prior?.exact.room(max);
            const both = room && donors.find(x => prior.exact.amounts(x.max / prior.given.value, [], 1, max).flat()
              .some(n => n >= room[0] && n <= room[1]));
            if (donors.length && !both) continue;
            const sets = replace(trial.sets, source, patch);
            tries.push(both ? replace(sets, donor, both.patch) : sets);
            break;
          }
        }
        return tries;
      } finally { model.destroy(); }
    };
    // The nearest maxima among those that print the most of what was shown.
    const likelyHp = (model, trial, slot, times) => {
      const set = training.settled(trial.sets[slot.s][slot.i]), species = bodyIn(model, slot, set);
      const wrong = unshownFor(slot, set);
      const all = hpChoices(model, trial, slot).map(({ patch, max }) => ({ patch, max, wrong: wrong(max) }));
      const least = Math.min(...all.map(x => x.wrong));
      const likely = all.filter(x => x.wrong === least);
      if (!times || !likely.length) return likely.map(x => x.patch);
      const now = hpAt(model, species, set, set.evs.hp);
      return [...new Set(times.map(by => likely.reduce((a, b) => {
        const off = ({ max }) => Math.abs(max - now * by);
        return off(b) < off(a) ? b : a;
      }).patch))];
    };
    // That maximum with every other stat left as it is, where some spread has both.
    const alone = (model, trial, slot, patch) => {
      const set = training.settled(trial.sets[slot.s][slot.i]);
      if (patch.moves || !patch.evs || STAT_IDS.every(s => s === 'hp' || patch.evs[s] === set.evs[s])) return patch;
      const wanted = hpAt(model, model.dex.species.get(set.species), { ...set, ...patch }, patch.evs.hp);
      return heldSpread(model, set, 'hp', wanted, options.sets[slot.s][slot.i].nature ? [set.nature] :
        model.dex.natures.all().map(n => n.name), training) || patch;
    };
    const guessedHeal = (slot, sets) => slot?.items.length && !slot.pinned &&
      validator.dex.items.get(sets[slot.s][slot.i].item).onTryHeal;
    // The ability that fitted the hits can expose an earlier
    // secondary. Keep the fit while trying protection from an item.
    const protectAfterFit = (trial, start) => {
      if (done()) return false;
      const holder = shownBy(String(difference(trial).actual).split('|')[2]);
      return holder && trial.sets[holder.s][holder.i].ability !== start.sets[holder.s][holder.i].ability &&
        trySparing(trial, [], start);
    };
    const chase = async (from = [{ trial: best, moved: [] }]) => {
      if (!from.length) return false;
      const begun = trials(), limit = begun + (from[0].moved.length ? 160 : 320) * budgetScale;
      const model = new Battle({ formatid });
      let plans = 0;
      // Keep an edit that got further, or say that the search has what it needs.
      const keep = async (step, made) => {
        // The team can be right about an order that only a choice nothing showed
        // still gets wrong.
        if (!Number.isFinite(step.trial.score[2]) && !step.trial.built.report.complete && !done() && unshown(step.trial)) {
          const replayed = await test(step.trial.sets, step.trial, 'walk');
          if (better(replayed.score, step.trial.score)) step = { ...step, trial: Object.assign(replayed, { unwalked: step.trial }) };
        }
        // Putting it in order can undo what this edit reached, so that waits.
        if (better(step.trial.score, next.score)) next = step.trial;
        if (further()) return true;
        const ordered = !Number.isFinite(step.trial.score[2]) && !step.trial.built.report.complete &&
          (await inOrder(model, step) || plans++ < 8 && await allInOrder(model, step));
        const { trial, moved } = ordered || step;
        if (better(trial.score, next.score)) next = trial;
        if (further()) return true;
        if (readable(trial)) made.push({ trial, moved });
        else if (await protectAfterFit(trial, best)) return true;
        // Right about this hit, it can uncover what another item or ability told of there.
        const { actual, turn, index } = difference(trial);
        if (Number.isFinite(trial.score[2]) || turn !== diff.turn || index !== diff.index || uncovered.has(actual)) return false;
        uncovered.add(actual);
        return tryAnnouncement(trial, new Set(moved), made);
      };
      try {
        let front = from;
        for (let depth = 0; depth < 6 && front.length; depth++) {
          const made = [];
          for (const { trial, moved } of front) {
            // The first few steps mend most hits. After those, solve them all.
            if (order === 'chain' && trials() - begun >= 48) {
              await solve();
              if (further()) return true;
            }
            const missed = difference(trial);
            const dealt = missedHit(trial, missed, turns, slots);
            const hit = dealt || hitBefore(missed, turns, slots);
            const { readings, equipment } = hit ? await statHints(trial, slots, channel, hit.diff || missed, false) : {};
            const holders = hit ? [hit.target, hit.taker].filter(Boolean) : focus(missed, turns, slots).filter(x => !x.pinned && !x.max).slice(0, 2);
            // What another Pokemon gave it follows from that one's maximum as well,
            // and HP two of them share out is printed for one after the other.
            const kind = String(missed.expected).split('|')[1];
            const giver = !dealt && (kind === '-heal' ? tagsOf(missed.expected).of || wished(missed.expected, validator.dex) || drained(turns[missed.turn]?.[missed.index - 1], missed.expected) :
              kind === '-damage' ? felled(missed, turns) : kind === '-sethp' && [-1, 1]
              .map(by => turns[missed.turn]?.[missed.index + by]).find(line => line?.startsWith('|-sethp|'))?.split('|')[2]);
            const gave = giver && slots.find(x => x.side === identSide(giver) && x.name === identName(giver));
            if (gave && !holders.includes(gave)) holders.push(gave);
            const times = gave && gainOff(missed, turns);
            const split = gave && kind === '-sethp' && splitOff(trial, missed, turns, channel);
            const hints = [
              ...holders.map(slot => ({ slot, by: slot, stat: 'hp', raises: Boolean(hit?.shares) && slot === hit.target })),
              ...hit ? readings(hit.target) : []];
            for (const read of hints) {
              const { slot, by, stat, at, raises: attack, power } = read;
              const set = trial.sets[slot.s][slot.i];
              if (slot.pinned || stat === 'hp' && slot.max) continue;
              const [step, opposite] = (hit && hit.more === attack ? '+-' : '-+').split('')
                .map(sign => `${slot.side}:${slot.i}:${stat}${sign}`);
              const back = moved.includes(opposite);
              // A maximum can move again while what it is for comes closer.
              const key = split ? `${step}${split.off}` : hit ? step : `${step}${trial.score[2]}`;
              const larger = split ? split.times.get([...split.times.keys()].find(name => identSide(name) === slot.side && identName(name) === slot.name)) :
                times && (slot === gave ? times : times.map(by => 1 / by));
              // One without a direction was set against another stat and stays.
              const spent = moved.includes(key) || moved.includes(`${slot.side}:${slot.i}:${stat}`);
              if (spent && stat === 'hp' || !hit && (spent || moved.includes(step) || back)) continue;
              // An amount no hit dealt follows from the maximum alone. A heal can
              // need one far off: the nearest eight, then eight over the rest.
              const wanted = power ? [...new Set(hit.steps.map(power))].filter(times => times !== 1) :
                (stat === 'hp' && hit?.shares || hit?.steps)?.map(times => attack ? times : 1 / times);
              const patches = spent ? [] : stat !== 'hp' || hit && !hit.diff ? wanted.map(times => scaledStat(model, set, stat, times,
                options.sets[slot.s][slot.i].nature, training, moved.includes(`${slot.side}:${slot.i}:spe`), [Math.min(...wanted), Math.max(...wanted)]))
                : likelyHp(model, trial, slot, larger).filter((_, i, all) => i < 8 ||
                  (i - 7) % Math.max(1, Math.ceil((all.length - 8) / 8)) === 0).map(patch => alone(model, trial, slot, patch));
              // Every percentage a hit left is shown out of this maximum too: the
              // defences those hits used go the other way by as much.
              const shared = stat === 'hp' && (hit?.shares || larger) ? ['def', 'spd'].filter(s => !unread(slot, missed).has(s)) : [];
              const bulky = patch => shared.reduce((made, s) => {
                const next = { ...set, ...made };
                const [now, then] = [set, next].map(x => hpAt(model, bodyIn(model, slot, set), x, x.evs.hp));
                return { ...made, ...scaledStat(model, next, s, now / then, options.sets[slot.s][slot.i].nature, training,
                  moved.includes(`${slot.side}:${slot.i}:spe`)) };
              }, patch);
              const edits = shared.length ? patches.flatMap(patch => [bulky(patch), patch]) : patches;
              // A new maximum can undo the need for the guessed item
              // that made an earlier drain fit on the other participant.
              if (stat === 'hp' && hit?.shares && slot === hit.target && guessedHeal(slot, trial.sets)) {
                edits.unshift(...edits.map(patch => ({ ...patch, item: '' })));
              }
              for (const patch of edits) {
                if (done() || trials() >= limit) return false;
                let edited = await test(replace(trial.sets, slot, patch), trial);
                if (!edited) continue;
                // A new maximum can need another roll of the hit before the heal.
                if ((!hit || split) && !edited.built.report.complete && Number.isFinite(edited.score[2]) &&
                  (gave && better(trial.score, edited.score) || hitBefore(difference(edited), turns, slots))) {
                  const redrawn = await test(edited.sets, edited, 'redraw');
                  if (better(redrawn.score, edited.score)) edited = redrawn;
                }
                // A maximum that leaves the amount as far off explains nothing.
                const same = edited.score[0] === trial.score[0] && edited.score[1] === trial.score[1];
                const nearer = split && same && splitOff(edited, difference(edited), turns, channel)?.off < split.off;
                if ((!hit || hit.diff) && same && !nearer && edited.score[2] <= trial.score[2]) continue;
                if (await keep({ trial: edited, moved: [...moved, key] }, made)) return true;
              }
              // Two hits that want one stat moved both ways can differ by an item
              // alone, and so can one that no value of the stat explains. With
              // another one held, the holder's stats are open again.
              const id = `${by.side}:${by.i}`;
              const atEnd = hit && stat !== 'hp' && patches.length > 0 && patches.every(({ nature, evs, ivs }) => nature === set.nature &&
                STAT_IDS.every(s => evs[s] === set.evs[s] && (ivs?.[s] ?? set.ivs?.[s]) === set.ivs?.[s]));
              if (power || !hit || !back && !spent && !atEnd || moved.includes(`${id}:item`) || !by.items.length) continue;
              const offered = askedItems(by, equipment.get(id)?.get(at));
              for (const item of (await itemsFor(trial, read, hit, (hit.diff || missed).turn, offered)).slice(0, 10)) {
                if (done() || trials() >= limit) return false;
                let edited = await test(replace(trial.sets, by, { item }), trial);
                if (!edited) continue;
                if (better(trial.score, edited.score)) edited = await restoreEarlier(model, trial, edited, by);
                // One that takes the amount past what was shown leaves the rest to
                // the stats it opens again. So does one that undoes an earlier hit.
                const past = edited.score[0] === trial.score[0] && edited.score[1] === trial.score[1] &&
                  missedHit(edited, difference(edited), turns, slots)?.more === !hit.more;
                const undid = better(trial.score, edited.score) &&
                  (readable(edited) || arriving(difference(edited)));
                if ((past || undid || better(edited.score, trial.score)) && await keep({ trial: edited,
                  moved: [...moved.filter(m => !m.startsWith(`${id}:`) || !/[+-]/.test(m)), `${id}:item`] }, made)) return true;
              }
            }
          }
          // The same stats moved by other amounts often stop at the same line:
          // two of each are enough to go on from. Different stats that lead there
          // under the same equipment leave room for four, for others to be tried.
          const kept = new Map();
          front = made.sort((a, b) => better(a.trial.score, b.trial.score) ? -1 : better(b.trial.score, a.trial.score) ? 1 : 0)
            .filter(({ trial, moved }) => {
              const [turn, line] = trial.score;
              const paths = [[2, moved.toSorted()], [4, trial.sets.flat().map(set => [set.item, set.ability])]]
                .map(([most, by]) => [most, `${most} ${turn} ${line} ${by.join()}`]);
              if (paths.some(([most, path]) => kept.get(path) >= most)) return false;
              for (const [, path] of paths) kept.set(path, (kept.get(path) || 0) + 1);
              return true;
            }).slice(0, 12);
        }
        return false;
      } finally { model.destroy(); }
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
    const typed = (slot, { sets } = best) => {
      const set = sets[slot.s][slot.i], packed = pack(sets[slot.s], slot.s);
      const others = variantsOf(slot, set).filter(({ j, name, type }) => (j < 0 ? type !== set.hpType : name !== set.moves[j]));
      if (!others.length) return [];
      // The validator filled in the IVs a set left open.
      const ivs = set.ivs || packed && Teams.unpack(packed)[slot.i]?.ivs;
      const model = new Battle({ formatid });
      try {
        return others.map(({ j, name, type }) => (j < 0 ? { hpType: type, ivs: undefined } : { moves: set.moves.with(j, name), ivs: undefined, hpType: undefined,
          ...typedSpread(model, { ...set, ivs }, name, training, unread(slot, diff)) }));
      } finally { model.destroy(); }
    };
    // A move can go by what no log shows of its user: the first move it knows
    // (Conversion), which was maybe never shown itself, or its happiness, of which
    // the guess is one end.
    const unseen = (slot) => {
      const line = [...(turns[diff.turn] || []).slice(0, diff.index < 0 ? 0 : diff.index), diff.expected].findLast(l => String(l).startsWith('|move|'));
      if (!line || slot.side !== identSide(line.split('|')[2]) || slot.name !== identName(line.split('|')[2])) return [];
      const move = validator.dex.moves.get(tagsOf(line).anim || line.split('|')[3]);
      const reads = field => Object.values(move).some(fn => typeof fn === 'function' && field.test(String(fn)));
      const { species, moves, boxes, happiness = 255 } = best.sets[slot.s][slot.i], { dex } = validator;
      if (!reads(/\.moveSlots\b/)) return reads(/\.happiness\b/) ? [{ happiness: 255 - happiness }] : [];
      const guessed = boxes?.standIns || [], own = moves.filter(m => !guessed.includes(m));
      // Where the guess has none, the move itself fails, a line before that tells its type.
      // A powered status move prints its own boosts before the type.
      let at = diff.index + (diff.expected === line);
      while (turns[diff.turn]?.[at]?.endsWith('|[zeffect]')) at++;
      const told = turns[diff.turn]?.[at];
      const type = told && /^\|-start\|[^|]*\|typechange\|([^|]+)/.exec(told)?.[1];
      const others = type && own.length < 4 ? [...replayMovePool(dex, formatid, dex.species.get(species).id)].map(id => dex.moves.get(id))
        .filter(m => m.type === type && !moves.includes(m.name)).slice(0, 3).map(m => ({ moves: [m.name, ...own, ...guessed.filter(g => moves.includes(g)).slice(0, 3 - own.length)] })) : [];
      return [...(reads(/\.moveSlots\[0\]/) ? moves.slice(1).map(first => ({ moves: [first, ...moves.filter(m => m !== first)] })) : []), ...others];
    };
    // A change that is right for this line can leave the actions here in the wrong
    // order: it gave one another priority, or let the trial get as far as an order
    // that was wrong already. The Speeds then have to fit as well.
    const inPlace = async (model, step) => {
      const d = difference(step.trial);
      if (step.trial.built.report.complete || !actorsOf(d).length && ![closing, relieving, arriving].some(paced => paced(d))) return;
      const paced = await allInOrder(model, step);
      if (paced && better(paced.trial.score, next.score)) next = paced.trial;
      return paced && readable(paced.trial) ? paced : undefined;
    };
    const placed = async (step) => {
      const model = new Battle({ formatid });
      try { return await inPlace(model, step); } finally { model.destroy(); }
    };
    // A holder forced to struggle or prevented from making a second
    // move may be locked into the first. Refit earlier hits as needed.
    const tryLocked = async slot => {
      const current = best.sets[slot.s][slot.i], id = `${slot.side}:${slot.i}`;
      // A copied move need not be in the set. Guessing it there
      // can lock the holder into the copy on an earlier turn.
      const shorter = current.boxes?.standIns?.includes(want[3]) && withoutFillers(current);
      const held = [];
      for (const item of slot.items.length ? validator.dex.items.all() : []) {
        if (!item.isChoice || !canHold(validator, current, item)) continue;
        for (const moves of shorter ? [shorter, current.moves] : [current.moves]) {
          // The same item may have failed on a hit before the lock
          // was visible. Revisit it with the later choices and rolls.
          const sets = replace(best.sets, slot, { item: item.name, moves });
          const trial = !done() && (await test(sets, best) || !done() && await test(sets, best, 'redraw'));
          if (!trial) continue;
          if (better(trial.score, next.score)) { next = trial; return true; }
          if (readable(trial)) held.push({ trial, moved: [`${id}:item`] });
        }
      }
      return chase(held.sort((a, b) => better(a.trial.score, b.trial.score) ? -1 : 1));
    };
    // Guesses on the bench can supply a move when the replay found none.
    // Ask the callback about one move at a time, then replay the whole team.
    const tryBench = async () => {
      // A tied verdict can compare the starting sets of both
      // teams, even those never sent out. Try an item and move
      // shown together by the opponent on an unseen teammate.
      if (want[1] === '-message' && got[1] === '-message' && turns[diff.turn].includes('|tie')) {
        for (const slot of slots) {
          const set = best.sets[slot.s][slot.i];
          if (slot.pinned || !slot.items.length || set.boxes?.entered !== false || set.boxes.shownMoves?.length) continue;
          for (const foe of best.sets[1 - slot.s]) {
            if (!foe.item || foe.boxes?.item === 'assumed') continue;
            for (const move of foe.boxes?.shownMoves || foe.moves) {
              const patch = { moves: [move], item: foe.item };
              if (done() || legalSet(validator, { ...set, ...patch }) && await tryChange(slot, patch)) return true;
            }
          }
        }
        return false;
      }
      const caller = want[1] === 'move' && tagsOf(diff.expected).from?.replace(/^move: /, '');
      if (!caller && !failedOnlyIn(want, got)) return false;
      const { dex } = validator, { onHit } = dex.moves.get(caller || want[3]);
      if (!/\.side\.pokemon\b[^]*\.moveSlots\b/.test(String(onHit))) return false;
      // A call identifies a move in the party, not which teammate knows
      // it. Replace only optional guesses and leave ownership open.
      if (caller) {
        const used = new Set(turns.flat().filter(l => l.startsWith(`|move|${want[2]}|`) &&
          tagsOf(l).from === tagsOf(diff.expected).from).map(l => dex.moves.get(l.split('|')[3]).id));
        for (const slot of slots) {
          if (slot.pinned || slot.side !== identSide(want[2]) || slot.name === identName(want[2])) continue;
          const set = best.sets[slot.s][slot.i];
          const at = set.moves.findLastIndex(m => set.boxes?.standIns?.includes(m) && !used.has(dex.moves.get(m).id));
          if (at < 0 || set.moves.some(m => dex.moves.get(m).id === dex.moves.get(want[3]).id)) continue;
          const moves = set.moves.with(at, want[3]);
          if (legalSet(validator, { ...set, moves }) && await tryChange(slot, { moves })) return true;
        }
        return false;
      }
      const unused = id => onHit.call({ dex, field: { pseudoWeather: {} }, sample: a => a[0], actions: { useMove() {} } },
        { side: { pokemon: [{ moveSlots: [{ id }] }] }, volatiles: {} }) === false;
      const edits = [];
      for (const slot of slots) {
        if (slot.pinned || slot.side !== identSide(want[2]) || slot.name === identName(want[2])) continue;
        const set = best.sets[slot.s][slot.i], optional = set.boxes?.standIns || [];
        if (!optional.length) continue;
        const moves = set.moves.filter(m => !optional.includes(m));
        if (!moves.length) {
          const pool = replayMovePool(dex, formatid, dex.species.get(set.species).id);
          // A teammate that never acted may have been knocked out first.
          const move = pool && [...pool].filter(unused).sort((a, b) => dex.moves.get(a).priority - dex.moves.get(b).priority)[0];
          if (!move) return false;
          moves.push(dex.moves.get(move).name);
        }
        edits.push({ slot, patch: { moves } });
      }
      const first = edits.shift();
      return first && tryChange(first.slot, first.patch, best, edits);
    };
    // The user's other moves can make a choice fail, or give it a move
    // to call when the recording had none.
    const tryFailedMove = async () => {
      if (!failedOnlyIn(got, want) && !failedOnlyIn(want, got)) return false;
      // A failed move can omit the target whose ability it checked.
      // A side-wide callback can also check any active member.
      const move = validator.dex.moves.get(want[3]);
      // A fainted Pokémon can still have a choice waiting in the
      // queue. Its priority decides whether this move sees one left.
      if ([move.onTry, move.onPrepareHit].some(fn => String(fn).includes('.queue.willAct('))) {
        for (const line of turns[diff.turn].slice(0, diff.index)) {
          if (!line.startsWith('|faint|')) continue;
          const faint = line.split('|'), who = faint[2];
          if (unsaid(diff.turn, who) && await tryPriority(best, shownBy(who), failedOnlyIn(got, want), faint)) return true;
        }
      }
      // A move that checks for an item can fail on an empty slot.
      // An exchange can require both slots empty.
      const exchange = /\.takeItem\(/.test(String(move.onHit));
      if (failedOnlyIn(want, got) && got[4] && (exchange || /\.item\b/.test(String(move.onTry)))) {
        const holders = (exchange ? [got[4], got[2]] : [got[4]]).map(shownBy)
          .filter(x => x && !x.pinned && x.items.includes('') && best.sets[x.s][x.i].item);
        if (holders.length) {
          const bare = holders.reduce((sets, slot) => replace(sets, slot, { item: '' }), best.sets);
          const trial = await test(bare, best);
          if (trial && better(trial.score, next.score)) next = trial;
          // The missing item can change the power of an earlier hit.
          if (!further() && trial && readable(trial)) await refitHeld(holders, '');
          if (further()) return true;
        }
      }
      if (/\.hasAbility\b/.test(String(move.onHitSide)) || /\.getAbility\b/.test(String(move.onTryHit))) {
        for (const by of standing(diff, turns, slots).values()) {
          if (!by || by.pinned || move.target === 'allySide' && by.side !== identSide(want[2])) continue;
          for (const ability of by.abilities) {
            if (ability !== best.sets[by.s][by.i].ability && await tryChange(by, { ability })) return true;
          }
        }
      }
      const slot = slots.find(x => x.side === identSide(want[2]) && x.name === identName(want[2]));
      if (slot && !slot.pinned && want.includes('[still]') && !want[4] &&
          (tagsOf(diff.actual).from === 'lockedmove' || turns[diff.turn].slice(0, diff.index).some(line =>
            line.startsWith(`|move|${want[2]}|`) && line.split('|')[3] !== want[3])) && await tryLocked(slot)) return true;
      if (![move.onTry, move.onTryHit, move.onHit].some(fn => /\.moveSlots\b/.test(String(fn)))) return false;
      // Transform copied the guesses too, even if the user itself is known.
      const source = pacedBy(want[2], diff, turns, slots);
      const moves = source && !source.pinned && withoutFillers(best.sets[source.s][source.i]);
      if (!moves) return false;
      if (await tryChange(source, { moves })) return true;
      // A call can check for its own slot without occupying a chosen one.
      return failedOnlyIn(got, want) && !moves.includes(move.name) && await tryChange(source, { moves: [...moves, move.name] });
    };
    // A guessed move may announce itself before its user is stopped.
    // Preserve the choice of attack or status as well as priority:
    // an earlier action could have depended on that choice.
    const tryUntold = async () => {
      const { dex } = validator, announced = announcedMove(dex, got);
      const slot = announced && shownBy(got[2]);
      const set = slot && best.sets[slot.s][slot.i], guessed = set?.boxes?.standIns || [];
      if (!guessed.length || slot.pinned || turns[diff.turn].some(line => line.startsWith(`|move|${got[2]}|`))) return false;
      // Of one that never showed a move every one is a guess.
      const moves = set.moves.filter(name => !guessed.includes(name));
      if (moves.length === set.moves.length) return false;
      const early = move => move.priorityChargeCallback || move.beforeTurnCallback;
      const told = move => Boolean(early(move)) && [early(move), move.condition?.onStart].some(tell => /-singleturn/.test(String(tell)));
      const fits = move => move.id !== announced.id && !told(move);
      const kind = move => [placeOf(move, set), move.category === 'Status'].join('|');
      const kinds = new Map(moves.map(name => dex.moves.get(name)).filter(fits).map(move => [kind(move), null]));
      for (const id of replayMovePool(dex, formatid, dex.species.get(set.species).id)) {
        const move = dex.moves.get(id);
        if (fits(move) && !kinds.has(kind(move))) kinds.set(kind(move), move);
      }
      const others = [...kinds.values()].filter(Boolean)
        .sort((a, b) => Math.abs(placeOf(a, set)) - Math.abs(placeOf(b, set))).map(move => [...moves, move.name]);
      for (const chosen of [...moves.length ? [moves] : [], ...others]) if (await tryChange(slot, { moves: chosen })) return true;
      return false;
    };
    // The choice of one that could not move can still use something up (Charge). Its item can
    // leave the guess no choice that does what the log shows, so it takes an attack that does.
    const tryIdle = async () => {
      const { dex } = validator, idle = stoppedActor(turns[diff.turn]?.[diff.index - 1]);
      const ended = idle && [want, got].find(p => p[1] === '-end' && p[2] === idle);
      const aborted = ended && dex.conditions.get(String(ended[3]).replace(/^move: /, '')).onMoveAborted;
      const slot = aborted && slots.find(x => x.side === identSide(idle) && x.name === identName(idle));
      const set = slot && best.sets[slot.s][slot.i], guessed = set?.boxes?.standIns || [];
      if (!guessed.length || slot.pinned) return false;
      const ends = (move) => {
        let gone = false;
        aborted.call({ dex }, { removeVolatile: () => { gone = true; } }, null, move);
        return gone;
      };
      const own = set.moves.filter(m => !guessed.includes(m)), attack = move => move.category !== 'Status' && !move.flags.charge;
      const others = set.moves.filter(m => guessed.includes(m)).sort((a, b) => attack(dex.moves.get(b)) - attack(dex.moves.get(a))).slice(0, 3 - own.length);
      const fits = [...replayMovePool(dex, formatid, dex.species.get(set.species).id)].map(id => dex.moves.get(id))
        .filter(move => attack(move) && ends(move) === (ended === want) && !set.moves.includes(move.name));
      for (const move of fits.slice(0, 4)) if (await tryChange(slot, { moves: [...own, ...others, move.name] })) return true;
      return false;
    };
    // What stops one kind of move can say so without the move it stopped (Throat Chop): its own
    // handler says which of those that its victim can know it was.
    const tryBlocked = async () => {
      if (want[1] !== 'cant' || want[4]) return false;
      const { dex } = validator, [, cause] = /^move: (.*)/.exec(want[3]) || [], by = cause && dex.moves.get(cause).condition?.onBeforeMove;
      const blocked = got[1] === 'cant' && got[2] === want[2] && got[4];
      const slot = (by || blocked) && slots.find(x => x.side === identSide(want[2]) && x.name === identName(want[2]));
      const set = slot && best.sets[slot.s][slot.i], guessed = set?.boxes?.standIns || [];
      if (!guessed.length || slot.pinned) return false;
      // A guessed move may be stopped before the check seen in the log.
      // Keep its category and priority for the actions already matched.
      if (blocked && guessed.includes(blocked)) {
        const prior = dex.moves.get(blocked);
        const alternatives = [...replayMovePool(dex, formatid, dex.species.get(set.species).id)].map(id => dex.moves.get(id))
          .filter(m => m.category === prior.category && m.priority === prior.priority && !set.moves.includes(m.name));
        for (const move of alternatives.slice(0, 4)) {
          if (await tryChange(slot, { moves: set.moves.map(m => m === blocked ? move.name : m) })) return true;
        }
      }
      if (!by) return false;
      const stops = name => {
        const move = dex.moves.get(name);
        try { return by.call({ dex, add() {} }, { volatiles: {} }, null, { ...move, flags: { ...move.flags } }) === false; } catch { return false; }
      };
      if (set.moves.some(stops)) return false;
      const own = set.moves.filter(m => !guessed.includes(m)), others = set.moves.filter(m => guessed.includes(m)).slice(0, 3 - own.length);
      const fits = [...replayMovePool(dex, formatid, dex.species.get(set.species).id)].map(id => dex.moves.get(id).name).filter(stops);
      for (const move of fits.slice(0, 4)) if (await tryChange(slot, { moves: [...own, ...others, move] })) return true;
      return false;
    };
    // A move can fail unless a foe knows one of its user's moves (Imprison, through Gen 4). Where it
    // failed only in the trial, one of the two shares a move that the other has, or both have one more.
    const trySame = async () => {
      const { dex } = validator, { onTryHit } = dex.moves.get(want[3]);
      const remove = failedOnlyIn(want, got);
      if ((!remove && !failedOnlyIn(got, want)) || !/\.foes\(\)[^]*\.moves\b/.test(String(onTryHit))) return false;
      const slot = slots.find(x => x.side === identSide(want[2]) && x.name === identName(want[2]));
      const parts = x => {
        const { species, moves, boxes } = best.sets[x.s][x.i], guessed = boxes?.standIns || [];
        const own = moves.filter(m => !guessed.includes(m)), room = !x.pinned && own.length < 4;
        return { slot: x, own, guessed: moves.filter(m => guessed.includes(m)), pool: room ? [...replayMovePool(dex, formatid, dex.species.get(species).id)].map(id => dex.moves.get(id).name) : [] };
      };
      const having = ({ slot, own, guessed }, move) => (own.includes(move) || guessed.includes(move) ? null :
        { slot, patch: { moves: [...own, move, ...guessed.slice(0, 3 - own.length)] } });
      for (const foe of slot ? [...standing(diff, turns, slots).values()].filter(x => x && x.side !== slot.side) : []) {
        // The inverse disagreement can come from an optional guess
        // on either side. Both sets can need their guesses removed.
        if (remove) {
          const [first, second] = [slot, foe].flatMap(x => {
            const moves = !x.pinned && withoutFillers(best.sets[x.s][x.i]);
            return moves ? [{ slot: x, patch: { moves } }] : [];
          });
          if (first && await tryChange(first.slot, first.patch, best, second)) return true;
          continue;
        }
        const user = parts(slot), other = parts(foe), before = (turns[diff.turn] || []).slice(diff.index);
        // One that this foe uses from here on was not taken from it.
        const used = [...before, ...turns.slice(diff.turn + 1, diff.turn + 3).flat()].map(line => line.split('|')).filter(p => p[1] === 'move' && identName(p[2]) === foe.name).map(p => p[3]);
        const shared = [...other.own, ...other.guessed].filter(m => user.pool.includes(m));
        const lent = [...user.own, ...user.guessed].filter(m => other.pool.includes(m));
        const both = user.pool.filter(m => other.pool.includes(m));
        const free = [...new Set([...shared, ...lent, ...both])].filter(m => !used.includes(m));
        for (const move of free.slice(0, 6)) {
          const [edit, second] = [having(user, move), having(other, move)].filter(Boolean);
          if (edit && await tryChange(edit.slot, edit.patch, best, second)) return true;
        }
      }
      return false;
    };
    // A move can take the larger of two stats of its user (Tera Blast), and what it sets off tells
    // which one (Weak Armor). Where that went the other way in the trial, the user was trained for it.
    const tryTurned = async (earlier = false) => {
      // The move line itself can show which comparison won. The target's
      // stats can matter just as much as the user's, even on a called move.
      if (sameMove(want, got) && want[4] === got[4] && tagsOf(diff.expected).anim !== tagsOf(diff.actual).anim) {
        reads ??= await inspectStats(best);
        const model = new Battle({ formatid });
        try {
          // The same pair can show opposite animations on successive
          // hits. Ask Showdown where the earlier comparison draws a
          // die, changing only a stat its damage didn't read.
          const original = model.dex.moves.get(want[3]);
          if (comparesAttacks(original) && turns.slice(0, diff.turn).some(turn => turn?.includes(diff.actual))) {
            const { hits } = await hitsOf(best, diff);
            const prior = hits.findLast(h => h.choice?.move.name === want[3] &&
              turns[h.turn].slice(0, h.index).findLast(opensMoveAct) === diff.actual);
            for (const read of prior?.choice.reads || []) {
              const { slot, stat, by } = read;
              if (!slot || slot.pinned || by !== 1 || [prior.raises, prior.against].some(r => r?.slot === slot && r.stat === stat)) continue;
              const { choice } = prior, set = best.sets[slot.s][slot.i];
              const natures = options.sets[slot.s][slot.i].nature ? [set.nature] : model.dex.natures.all().map(n => n.name);
              const values = sampledStats(model, set, stat, natures, training);
              const free = unread(slot, diff);
              for (let v = Math.min(...values), last = Math.max(...values); v <= last; v++) {
                const mon = owner => ({ level: choice.level, getStat: s => {
                  const input = choice.reads.find(x => x.slot === owner && x.stat === s);
                  return input === read ? v : input.value;
                } });
                if (comparedCategory(original, mon(prior.source), mon(prior.target)) !== null) continue;
                const patch = heldSpread(model, set, stat, v, natures, training, free);
                if (patch && (done() || await tryChange(slot, patch))) return true;
              }
            }
          }
          const lowered = [], tied = [];
          // Neither participant alone may be enough. Pair changes that
          // reach the same comparison without disturbing earlier hits.
          const compare = async (slot, patch) => {
            const same = [];
            const advanced = await tryChange(slot, patch, best, null, same);
            if (same.length) {
              const set = same[0].sets[slot.s][slot.i];
              // Pair the spreads before trying to replace either item.
              if (!advanced) for (const other of tied) {
                if (other.slot !== slot && await tryChange(slot, set, best, other)) return true;
              }
              tied.push({ slot, patch: set });
            }
            return advanced;
          };
          // A fast guess can leave no points for a defence. Keep all
          // Speeds first, then let the replay check a slower spread.
          for (const keepSpeed of [true, false]) for (const { slot, stat } of reads.amounts) {
            if (!keepSpeed && further()) return true;
            const set = best.sets[slot.s][slot.i];
            if (!keepSpeed && (!set.evs.spe || !tied.some(t => t.slot !== slot))) continue;
            const natures = options.sets[slot.s][slot.i].nature ? [set.nature] : model.dex.natures.all().map(n => n.name);
            const free = unread(slot, diff);
            if (!keepSpeed) free.add('spe');
            // Two changes can both fix the animation. Prefer the one
            // that also fits the damage that follows.
            for (const most of [true, false]) {
              if (done() || next.built.report.complete) return further();
              const patch = heldEnd(model, set, stat, most, natures, training, free);
              if (!most && patch && keepSpeed) lowered.push({ slot, stat, low: patch, natures, free });
              if (patch) await compare(slot, patch);
            }
          }
          // A guessed item may have paid for an earlier hit. Trade
          // it for investment in the stat now being compared.
          if (!further()) for (const { slot, stat } of reads.amounts) {
            const set = best.sets[slot.s][slot.i];
            if (!set.item || !slot.items.includes('')) continue;
            const fixed = options.sets[slot.s][slot.i].nature;
            for (const patch of levels(set, stat, model.dex, fixed, training)) {
              if (done() || await compare(slot, { ...patch, item: '' })) return further();
            }
          }
          // A comparison can require both stats of one participant to
          // change. Lower one first so the other can spend what it frees.
          if (!further()) for (const { slot, stat, low, natures, free } of lowered) {
            for (const other of reads.amounts) {
              if (other.slot !== slot || other.stat === stat || done()) continue;
              const high = heldEnd(model, { ...best.sets[slot.s][slot.i], ...low }, other.stat, true, natures, training, free);
              if (high && await compare(slot, high)) return true;
            }
          }
        } finally { model.destroy(); }
        if (further()) return true;
      }
      const { dex } = validator, line = [...(turns[diff.turn] || []).slice(0, Math.max(0, diff.index))].findLast(l => opensMoveAct(l));
      const [, kind, who, name] = String(line).split('|'), move = kind === 'move' && dex.moves.get(name);
      // A matched HP line can still have used the wrong category.
      // A target's reaction can distinguish two hidden base moves.
      const reaction = !earlier && [want, got].find(p => p[1] === '-activate' && p[3]?.startsWith('ability: ') &&
        /\.category\b/.test(String(dex.abilities.get(p[3].slice(9)).onDamagingHit)));
      if (reaction && move?.isZ) {
        const by = shownBy(who), set = by && best.sets[by.s][by.i];
        const base = set && !by.pinned && poweredChoice(best, by, dex);
        if (base) {
          const edits = [...alternateBases(set, m => dex.moves.get(m).category !== base.category)];
          if (await trySecondaries(best, edits.map(patch => replace(best.sets, by, patch)), reaction[2])) return true;
        }
      }
      let slot;
      if (earlier) {
        // A previous hit can fit only by weakening the same defence
        // this hit needs raised. Retry its user on the other attack
        // before spending the search on the current two participants.
        if (tagsOf(diff.expected).from || !best.sets.some(team => team.some(set =>
          set.moves.some(name => comparesAttacks(dex.moves.get(name)))))) return false;
        const { lines } = await hitsOf(best, diff);
        const last = lines.at(-1), defence = last?.hit?.reads[1];
        if (!defence) return false;
        const prior = lines.findLast(({ hit, slot }) => slot === last.slot && hit?.reads[1]?.stat === defence.stat &&
          hit.reads[0]?.slot !== last.hit.reads[0]?.slot && hit.used && comparesAttacks(dex.moves.get(hit.used.id)));
        slot = prior?.hit.reads[0]?.slot;
      } else if (comparesAttacks(move)) {
        slot = slots.find(x => x.side === identSide(who) && x.name === identName(who));
      }
      const set = slot && best.sets[slot.s][slot.i];
      if (!set || slot.pinned || options.sets[slot.s][slot.i].nature) return false;
      const model = new Battle({ formatid });
      try {
        const { baseStats } = dex.species.get(set.species), value = stat => model.statModify(baseStats, { ...set, ivs: { [stat]: set.ivs?.[stat] ?? training.ivCap } }, stat);
        const [less, more] = value('atk') > value('spa') ? ['atk', 'spa'] : ['spa', 'atk'], { plus, minus } = dex.natures.get(set.nature);
        const evs = invest(set.evs, more, Math.max(set.evs[less], set.evs[more]), training.budget, less);
        // Raising the other attack while keeping the same lowered stat
        // can preserve an earlier order that a neutral nature loses.
        const natures = dex.natures.all().filter(n => n.minus === less || !n.plus || n.plus === more && n.minus === minus)
          .sort((a, b) => (b.plus === plus) - (a.plus === plus) || (b.plus === more) - (a.plus === more));
        const patches = natures.slice(0, 3).map(nature => ({ nature: nature.name, evs: { ...evs, [less]: 0 } }));
        // A boost already in play can keep the same attack ahead even
        // after moving its investment. Try the other category at both IV limits.
        if (training.evs) {
          const nature = natures.find(n => n.plus === more && n.minus === less);
          const ivs = { ...set.ivs, [less]: training.ivsOf(set, less)[0], [more]: topIv(training, set, more) };
          if (nature) patches.push({ nature: nature.name, ivs, evs: invest({ ...evs, [less]: 0 }, more, training.cap, training.budget) });
        }
        // Keep the new attack when replacing a guessed lock that
        // strengthened the other one.
        if (reaction && slot.items.length && dex.items.get(set.item).isChoice) {
          const event = more === 'atk' ? 'onModifyAtk' : 'onModifySpA';
          const item = dex.items.all().find(it => it.isChoice && it[event] && canHold(validator, set, it));
          if (item && item.name !== set.item) patches.unshift(...patches.map(p => ({ ...p, item: item.name })));
        }
        for (const patch of patches) {
          const trial = !done() && await test(replace(best.sets, slot, patch), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          const fitted = !further() && readable(trial) ? await solveHits(trial) : trial;
          if (further()) return true;
          // Changing the category can make a guessed ability announce
          // itself on a hit that matched before. Refit without that guess.
          const quiet = await sparedByAbility(fitted);
          if (quiet === fitted) continue;
          if (better(quiet.score, next.score)) next = quiet;
          if (!further() && readable(quiet)) await solveHits(quiet);
          if (further()) return true;
        }
      } finally { model.destroy(); }
      return false;
    };
    // Somebody else who stands there can make a hit larger or smaller by an ability (Friend Guard).
    const tryBystanders = async () => {
      const swings = ability => Object.keys(validator.dex.abilities.get(ability))
        .some(key => /^on(?:Ally|Any|Foe)(?:BasePower|Modify(?:Damage|Atk|Def|SpA|SpD))$/.test(key));
      const hit = missedHit(best, diff, turns, slots);
      if (!hit) return false;
      const active = new Set(standing(diff, turns, slots).values());
      const alternatives = slot => {
        const now = best.sets[slot.s][slot.i].ability;
        return slot.abilities.filter(a => toID(a) !== toID(now) && (swings(a) || swings(now)));
      };
      for (const slot of active) {
        if (!slot || slot.pinned || relevant.includes(slot)) continue;
        for (const ability of alternatives(slot)) if (await tryChange(slot, { ability })) return true;
      }
      // An earlier hit may have needed protection from a partner
      // that has since left. Refit that hit with the partner in place.
      if (!hit.target || active.size <= 2) return false;
      for (const slot of slots) {
        if (slot.pinned || slot.side !== hit.target.side || active.has(slot)) continue;
        const abilities = alternatives(slot);
        if (!abilities.length) continue;
        const { hits } = await hitsOf(best, diff);
        if (!hits.some(h => h.target === hit.target && [...standing(h, turns, slots).values()].includes(slot))) continue;
        for (const ability of abilities) {
          const trial = await test(replace(best.sets, slot, { ability }), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          if (!further() && readable(trial) && trial.score[0] < diff.turn) await solveHits(trial);
          if (further() || done()) return true;
        }
      }
      return false;
    };
    // A target that never showed its choice may have chosen no move the guesses for it hold: a
    // Sucker Punch that hit takes an attack, one that failed a move that it cannot be used on.
    const tryAttacks = async () => {
      const { dex } = validator, missed = missedChoice(diff), used = dex.moves.get(want[3]);
      // This probe supplies only the queued action. A different
      // callback can need a real Pokemon or the full battle.
      if (!missed && !checksChoice(used)) return false;
      // The line of one that failed does not say which foe it was used on.
      const aimed = missed ? [want[4]] : failedOnlyIn(want, got) ? [...new Set([got[4], ...[...standing(diff, turns, slots)]
        .filter(([place, x]) => x && x.side !== identSide(want[2])).map(([place, x]) => `${place}: ${x.name}`)])].filter(whom => unsaid(diff.turn, whom)) : [];
      for (const whom of aimed) {
        const slot = slots.find(x => x.side === identSide(whom) && x.name === identName(whom));
        const set = slot && best.sets[slot.s][slot.i], optional = set?.boxes?.standIns || [];
        if (!optional.length || slot.pinned) continue;
        const required = set.moves.filter(m => !optional.includes(m));
        const refused = move => used.onTry?.call({ dex, queue: { willMove: () => ({ choice: 'move', move }) } }, { volatiles: {} }, { volatiles: {} }) === false;
        const fitting = [...replayMovePool(dex, formatid, dex.species.get(set.species).id)].map(id => dex.moves.get(id)).filter(move => !move.flags.charge &&
          (missed ? move.category !== 'Status' && move.priority >= 0 : move.priority < used.priority && refused(move)));
        // A known attack can be disabled on this request. A guessed
        // one may also act too early under the current ability.
        const actor = `${slot.side}:${identSlot(whom)}`;
        const request = best.built.variantsTried?.hidden.find(p => p.key === actor);
        const place = move => placeOf(move, request || set);
        for (const usual of [true, false]) {
          const fits = fitting.filter(move => !place(move) === usual);
          if (fits.some(move => set.moves.includes(move.name) && !request?.disabled.includes(move.id))) continue;
          const { isChoice, onDisableMove } = slot.items.length ? dex.items.get(set.item) : {};
          for (const move of fits.filter(move => !set.moves.includes(move.name)).slice(0, 4)) {
            // An earlier flinch can already depend on the priority
            // of a guessed attack. Keep it alongside the new choice.
            const prior = set.moves.find(m => optional.includes(m) && place(dex.moves.get(m)) !== place(move));
            const moves = prior && required.length < 3 ? [...required, prior, move.name] : [...required, move.name];
            if (await tryChange(slot, { moves })) return true;
            // What it is only guessed to hold can keep it from choosing that (Assault Vest, a Choice item),
            // and its hits then need something else.
            if (!isChoice && !(onDisableMove && move.category === 'Status')) continue;
            const bare = !done() && await test(replace(best.sets, slot, { moves, item: '' }), best);
            if (!bare) continue;
            if (better(bare.score, next.score)) next = bare;
            // Unlocking the target can expose a redirect on this
            // turn or undo the order that required its old item.
            if (!further() && level(bare.score, best.score) && await trySparing(bare)) return true;
            const paced = !further() && bare.score[0] < diff.turn &&
              await placed({ trial: bare, moved: [`${slot.side}:${slot.i}:item`] });
            const start = paced?.trial || bare;
            const fitted = !further() && readable(start) && await solveHits(start);
            if (fitted && !further()) await solveHolding(fitted);
            if (further()) return true;
          }
        }
      }
      return false;
    };
    // An ability can tell what it saw among its foes' moves when it came in, those never
    // shown as well (Anticipation, Forewarn). Its own handler says which of the moves a
    // foe can know make it tell that, or which guesses made it speak only in the trial.
    const tryForeseen = async (base = best, prior = base) => {
      const d = base === best ? diff : difference(base), [want, got] = [d.expected, d.actual].map(line => String(line).split('|'));
      const { dex } = validator, abilityOf = p => dex.abilities.get(String(p[3]).replace(/^ability: /, ''));
      const tells = p => ['-ability', '-activate'].includes(p[1]) && /\.moveSlots\b/.test(String(abilityOf(p).onStart));
      const by = [want, got].find(tells), side = by && identSide(by[2]);
      const holder = by && base.sets[Number(side[1]) - 1]?.find(set => (set.name || set.species) === identName(by[2]));
      if (!holder) return false;
      const { types } = dex.species.get(holder.species), { of } = tagsOf(String(d.expected));
      const told = (...moves) => {
        const said = [], foes = moves.map(move => ({ moveSlots: [{ move }], hpType: dex.moves.get(move).type }));
        abilityOf(by).onStart.call({ dex, sample: list => list[0], add: (...line) => said.push(line) }, { types, getTypes: () => types, foes: () => foes });
        return said[0];
      };
      // A known foe can show a teammate's guessed moves after
      // copying it, even after that teammate has fainted.
      const owner = who => copiedBy(identSide(who), identName(who), d.turn, d.index);
      const foes = [...new Set([...occupants(d, turns).values()].filter(who => who && identSide(who) !== side)
        .map(owner))].filter(x => x && !x.pinned && base.sets[x.s][x.i].boxes?.standIns?.length);
      const required = x => base.sets[x.s][x.i].moves.filter(m => !base.sets[x.s][x.i].boxes.standIns.includes(m));
      const without = async spoken => {
        const [first, second] = foes.map(slot => ({ slot, patch: { moves: base.sets[slot.s][slot.i].moves.filter(m => required(slot).includes(m) || !spoken(m)) } }))
          .filter(({ slot, patch }) => patch.moves.length && patch.moves.length < base.sets[slot.s][slot.i].moves.length);
        if (!first || base === best) return !!first && await tryChange(first.slot, first.patch, best, second);
        // With the ability, that can still leave this line to be put right by another change.
        const trial = !done() && await test([first, ...second ? [second] : []].reduce((sets, { slot, patch }) => replace(sets, slot, patch), base.sets), furtherOf(base, prior));
        if (trial && better(trial.score, next.score)) next = trial;
        else if (trial && by !== want) noteTurned(shownBy(by[2]), trial, { ability: holder.ability });
        return further();
      };
      // One that the log tells of a little later is only in the wrong place.
      if (by !== want) return !isLater(d) && without(told);
      const named = want[4] && !want[4].startsWith('[') ? toID(want[4]) : '';
      // It names one of several: a guess that it would have named instead is none of them.
      if (named && got[2] === want[2] && tells(got) && await without(m => toID(String(told(named, m)?.[3])) !== named)) return true;
      if (base !== best) return false;
      for (const slot of foes) {
        if (of && slot !== owner(of)) continue;
        const set = best.sets[slot.s][slot.i], own = required(slot), others = set.moves.filter(m => !own.includes(m)).slice(0, 3 - own.length);
        const fits = [...replayMovePool(dex, formatid, dex.species.get(set.species).id)].map(id => dex.moves.get(id))
          .filter(move => !set.moves.includes(move.name) && told(move.name) && (!named || move.id === named));
        for (const move of fits.slice(0, 4)) {
          if (await tryChange(slot, { moves: [...own, ...others, move.name] })) return true;
          if (named && others.length && await tryChange(slot, { moves: [...own, move.name] })) return true;
        }
      }
      return false;
    };
    // Keep at most one earlier hit for the extra pass. These changes
    // guide only that retry and never restrict the next starting team.
    const retryEarlier = (trial, taste) => {
      // The hit can precede the effect within the same turn.
      const earlier = trial.score[0] < diff.turn || trial.score[0] === diff.turn && trial.score[1] < diff.index;
      if (training.evs && earlier && Number.isFinite(trial.score[2]) &&
          (!best.restart || better(trial.score, best.restart.score))) best.restart = { ...trial, taste };
    };
    // A berry confuses one whose nature dislikes its taste (Wiki Berry). Its own handler
    // says which natures do. The stats the battle has used stay as they are where they
    // can, and otherwise the hits before are fitted again.
    const tryTaste = async () => {
      const [sick, well] = [want, got].map(p => p[1] === '-start' && p[3] === 'confusion');
      if (sick === well) return false;
      const who = (sick ? want : got)[2], { dex } = validator;
      const slot = slots.find(x => x.side === identSide(who) && x.name === identName(who));
      const eaten = turns[diff.turn].slice(Math.max(0, diff.index - 2), diff.index).find(line => line.startsWith(`|-enditem|${who}|`));
      const { onEat } = dex.items.get(eaten?.split('|')[3]);
      if (!slot || slot.pinned || options.sets[slot.s][slot.i].nature || !/\.getNature\(/.test(String(onEat))) return false;
      const confuses = nature => {
        let does = false;
        onEat.call({ heal() {} }, { baseMaxhp: 1, getNature: () => nature, addVolatile: id => { does ||= id === 'confusion'; } });
        return does;
      };
      const natures = dex.natures.all().filter(nature => confuses(nature) === sick).map(n => n.name);
      const model = new Battle({ formatid });
      try {
        const set = best.sets[slot.s][slot.i], ivs = { spe: set.ivs?.spe ?? training.ivCap };
        const speed = model.statModify(dex.species.get(set.species).baseStats, { ...set, ivs }, 'spe');
        const patch = heldSpread(model, set, 'spe', speed, natures, training, unread(slot, diff));
        const { plus } = dex.natures.get(set.nature);
        const same = natures.filter(name => dex.natures.get(name).plus === plus).slice(0, 4);
        // The taste can require lowering the very stat our guess
        // raised. Try the other bonuses when none can preserve it.
        const choices = same.length || patch ? same : natures.slice(0, 4);
        for (const edit of [patch, ...choices.map(nature => ({ nature }))]) {
          if (!edit) continue;
          const trial = !done() && await test(replace(best.sets, slot, edit), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          if (further()) return true;
          retryEarlier(trial, { s: slot.s, i: slot.i, natures });
          // A changed defence can first miss long before the berry.
          // Fit every hit up to the meal together, with its nature held.
          if (training.evs && better(best.score, trial.score) && !done()) {
            const read = await hitsOf(best, diff);
            const fit = fitHits(model, read.hits, trial.sets, { training, only: slot, fixed: () => true,
              near: true, health: true, paces: read.paces, ranks: read.ranks, chains: read.chains, splits: read.splits, steps: 3800 });
            if (fit.length && !fit.unfit && !fit.unpaced) {
              const kept = await testFit(model, read, best, replace(trial.sets, slot, fit[0].patch));
              if (kept && better(kept.score, next.score)) next = kept;
              if (further()) return true;
            }
          }
          // Refitting an earlier hit can otherwise give the eater
          // the very nature we just changed to match the berry.
          const [rival, early] = actorsOf(difference(trial));
          const fitted = readable(trial) || rival ? await solveHits(trial, undefined, slot) : trial;
          if (further()) return true;
          // The eater may now outrun the attacker. A faster item
          // can cost the attacker damage on the very same hit.
          if (early === slot && rival && !rival.pinned) {
            for (const [, item] of paceChanges(rival, 1, trial.sets)) {
              const paced = !done() && await test(replace(trial.sets, rival, { item }), trial);
              if (!paced) continue;
              if (better(paced.score, next.score)) next = paced;
              if (!further() && readable(paced)) await solveHits(paced, undefined, slot);
              if (further()) return true;
            }
          }
          // Removing confusion can expose a secondary or the attacker's
          // own item at the same line. Keep the eater's corrected spread.
          if (level(fitted.score, best.score) && difference(fitted).actual !== diff.actual &&
              (await trySparing(fitted) || await tryUnspared(fitted) || await tryAnnouncement(fitted))) return true;
        }
      } finally { model.destroy(); }
      return false;
    };
    // The items Showdown asked about by their names (Heavy-Duty Boots) for the last thing that
    // happened to this Pokemon.
    const namedItems = (set, events) => [...events || []].filter(event => /^#item:\w/.test(event))
      .map(event => validator.dex.items.get(event.slice(6))).filter(item => item.exists && canHold(validator, set, item))
      .map(item => item.name);
    const askedByName = async (trial, slot) => {
      const { equipment } = await inspectStats(trial), set = trial.sets[slot.s][slot.i];
      const [, events] = [...equipment.get(`${slot.side}:${slot.i}`) || []].reduce((a, b) => (b[0] > a[0] ? b : a), [-1, []]);
      return namedItems(set, events).filter(item => item !== set.item);
    };
    // An item one Pokemon needs can bring back what the one it had kept away before: what an
    // item did that another was only guessed to hold (Rocky Helmet). Without that one as well,
    // the hits can need other stats.
    const solveWithout = async (trial, slot, field = 'item') => {
      const kept = [];
      if (await tryAnnouncement(trial, new Set([`${slot.side}:${slot.i}:${field}`]), kept)) return true;
      for (const { trial } of kept.filter(x => Number.isFinite(x.trial.score[2])).sort((a, b) => (better(a.trial.score, b.trial.score) ? -1 : 1)).slice(0, 2)) {
        await solveHits(trial);
        if (further()) return true;
      }
      return false;
    };
    // A hit's secondary can appear as a stat gain when Showdown
    // reverses the drop. Leave unrelated boosts to the order search.
    const possibleSecondary = ([, kind, who, effect], d = diff) => {
      // A secondary's hit callback can start a condition that
      // announces itself with an activation instead of a start.
      if (kind === '-activate' && validator.dex.conditions.get(effect).onStart) {
        const move = turns[d.turn]?.slice(0, d.index).findLast(l => !l.startsWith('|-'));
        if (!move?.startsWith('|move|') || !validator.dex.moves.get(move.split('|')[3]).secondaries?.some(s => s.onHit)) return false;
      } else if (kind !== '-boost') return ['-unboost', '-status', '-start'].includes(kind);
      const hit = turns[d.turn]?.slice(0, d.index).findLast(l => !l.startsWith('|-') || l.startsWith(`|-damage|${who}|`));
      return hit?.startsWith('|-damage|') && !tagsOf(hit).from;
    };
    const reacts = from => from?.startsWith('item: ') && validator.dex.items.get(from.slice(6)).onDamagingHit;
    // A missing item announcement can follow a hit already matched
    // without that item. Keep the item while fitting the hit again.
    const fitItem = async (slot, item, base = best, sets = base.sets) => {
      const trial = item != null && !done() && await test(replace(sets, slot, { item }), base);
      if (!trial) return false;
      if (better(trial.score, next.score)) next = trial;
      if (!further() && readable(trial)) await solveHits(trial);
      return further();
    };
    const plainItem = set => validator.dex.items.all().find(it => !it.isNonstandard &&
      !Object.values(it).some(value => typeof value === 'function') && canHold(validator, set, it))?.name;
    const occupy = async (base, slot) => {
      if (!slot || slot.pinned || !slot.items.length) return false;
      const set = base.sets[slot.s][slot.i];
      if (set.item) return false;
      // A common item may announce itself or be spent before the hit.
      return fitItem(slot, plainItem(set), base);
    };
    // A restored item can be taken on an earlier hit. Keep it on
    // the donor by filling the recipient's guessed empty slot.
    const keepOnHolder = (trial, by) => {
      const { expected, actual } = difference(trial);
      return actual?.startsWith('|-item|') && !expected?.startsWith('|-item|') &&
        shownBy(tagsOf(actual).of) === by && occupy(trial, shownBy(actual.split('|')[2]));
    };
    // What a move did to one Pokemon only in the trial (a flinch, a drop, a status) can be
    // what its item or its ability spares it. Without the one it had, the hits before it
    // can need other stats. It can then uncover the same on the next one that move hit, or
    // what an item or an ability that was only a guess does there.
    const trySparing = async (base = best, before = [], prior = base) => {
      const d = difference(base), [want, got] = [d.expected, d.actual].map(line => String(line).split('|'));
      const slot = slots.find(x => x.side === identSide(got[2]) && x.name === identName(got[2])), id = slot && `${slot.side}:${slot.i}`;
      const { from = '', of } = tagsOf(String(d.actual));
      // Check the attacker's protection even when the item that
      // caused the damage belongs to the target.
      const hurt = got[1] === '-damage' && from && (!/^(?:item|ability): /.test(from) || of && reacts(from));
      // A move's activation may come before the entrant's own ability.
      // Ask about the items checked there before a guess hides that check.
      const activated = got[1] === '-activate' && got[3]?.startsWith('move: ') && got[3] !== want[3];
      if (!slot || slot.pinned || before.includes(id)) return false;
      // On a stopped action [from] names what called the move.
      // An earlier hit can still have caused the flinch.
      const effect = got[1] === 'cant' ? got[3] === 'flinch' : !from && possibleSecondary(got, d);
      // A prevented weather loss can leave another loss on the same
      // holder, even with exactly the same displayed HP.
      const same = got[1] === want[1] && got[2] === want[2] && (!hurt || from === tagsOf(d.expected).from);
      // A chosen move can reach its original target because the user
      // is immune to what would have drawn it away.
      // A failure can hide the redirector's name altogether.
      const hidden = failedOnlyIn(got, want) && want[4] && turns[d.turn].slice(0, d.index).some(l => {
        const [, kind, , move] = l.split('|');
        return kind === 'move' && validator.dex.moves.get(move).condition?.onFoeRedirectTarget;
      });
      const redirected = (differentTarget(want, got) || hidden) && aimedMove(validator.dex, want[3]);
      // A guessed item can cancel the ability announced on an immunity
      // line. Removing it can also upset an earlier order.
      const set = base.sets[slot.s][slot.i];
      const immune = want[1] === '-immune' && want[2] === got[2] && got[1] === '-damage' &&
        tagsOf(d.expected).from === `ability: ${set.ability}` && set.item;
      if (!activated && !redirected && !immune && (!hurt && !effect || same)) return false;
      // A partner removes the hazard or the replay shows the effect
      // later. Try the order before hiding the effect with an item.
      if (arriving(d)) {
        if (want[1] === '-sideend') return false;
        const later = turns[d.turn].indexOf(d.actual, d.index + 1);
        if (later >= 0 && turns[d.turn].slice(d.index, later).every(l => l.startsWith('|-'))) return false;
      }
      // A status already present can cost HP in just the trial. Changing
      // the ability that spares its holder can upset earlier hits on an ally.
      const cause = hurt && validator.dex.conditions.get(from).effectType;
      const status = cause === 'Status';
      const events = redirected ? ['Immunity'] : activated || immune ? [] : status ? ['Damage'] : [...SPARING, ...hurt ? ['Damage'] : []];
      const spares = (ability, by) => events.some(event => validator.dex.abilities.get(ability)[`on${by}${event}`]);
      // An ability can spare an ally the same (Flower Veil).
      const allies = slots.filter(x => x.s === slot.s && !x.pinned).flatMap(by => by.abilities.filter(ability => ability !== base.sets[by.s][by.i].ability && spares(ability, 'Ally')).map(ability => ({ by, patch: { ability } })));
      const pace = immune && validator.dex.items.get(set.item).onModifySpe;
      const samePace = pace && pacingItems(slot, set).get(String(pace));
      const items = status || !slot.items.length ? [] : immune ? (samePace ? [samePace, ''] : ['']) : redirected ? await sparingItems(validator, base, slot, d.turn, events) :
        [...await askedByName(base, slot), ...activated || hurt && cause !== 'Weather' ? [] : await sparingItems(validator, base, slot, d.turn)];
      const spared = [];
      const abilities = slot.abilities.filter(ability => ability !== set.ability && spares(ability, ''));
      const edits = [...items.map(item => ({ item })), ...abilities.map(ability => ({ ability }))];
      // The replay can show one secondary but not another on the same
      // recipient. The ability that blocks the recorded one may need to
      // go while an item keeps the other one out, or vice versa.
      const exchange = want[2] === got[2] && spares(set.ability, '') &&
        (possibleSecondary(want, d) || want[1] === 'cant' && want[3] === 'flinch');
      if (exchange || SPARING.some(event => validator.dex.items.get(set.item)[`on${event}`])) {
        // An item that granted immunity to an earlier loss can give
        // way to an ability that prevents damage at a different event.
        const immunity = validator.dex.items.get(set.item).onImmunity;
        const choices = slot.abilities.filter(a => a !== set.ability &&
          (exchange || abilities.includes(a) || immunity && validator.dex.abilities.get(a).onDamage));
        for (const item of items) for (const ability of choices) edits.push({ item, ability });
      }
      // A silent exchange or transformation can put a different
      // Pokémon's ability on the holder when the loss happens.
      if (hurt) {
        const by = shownBy(copiedFrom(base.built.rawLog, d, got[2]));
        if (by && by !== slot && !by.pinned) for (const ability of by.abilities) {
          if (ability !== base.sets[by.s][by.i].ability && spares(ability, '')) allies.push({ by, patch: { ability } });
        }
      }
      // Try both partners' abilities before replacing an item suggested
      // by another observation, such as a terrain's duration.
      const changes = [...edits.map(patch => ({ by: slot, patch })), ...allies];
      if (set.boxes?.assumedItems?.includes(set.item)) {
        changes.sort((a, b) => Number('item' in a.patch) - Number('item' in b.patch));
      }
      for (const { by, patch } of changes) {
        const trial = !done() && await test(replace(base.sets, by, patch), furtherOf(base, prior));
        if (!trial) continue;
        if (better(trial.score, next.score)) next = trial;
        // One that leaves every hit before it as it was comes before new stats for another.
        if (further()) return true;
        spared.push({ by, patch, trial });
      }
      for (const { by, patch, trial } of spared) {
        if (patch.item && await keepOnHolder(trial, by)) return true;
        // The item that fitted an earlier order may be the one we
        // just replaced. Refit that order with the protection in place.
        let solved = trial;
        // The old item can have hidden a secondary on an earlier hit.
        // Try the attacker's modifier with the new protection in place.
        if (patch.item && better(base.score, trial.score) && shownBy(String(difference(trial).actual).split('|')[2]) === by &&
            await tryModified(trial, base)) return true;
        // Sparing the second recipient can expose the two actions in
        // the wrong order without advancing the matched line at all.
        if ((better(base.score, trial.score) || before.length && level(base.score, trial.score)) &&
            (actorsOf(difference(trial)).includes(by) || arriving(difference(trial)))) {
          const paced = await placed({ trial, moved: [`${by.side}:${by.i}:${Object.keys(patch)[0]}`] });
          if (further()) return true;
          if (paced) solved = await solveHits(paced.trial);
        } else if ((chaining || activated || status) && readable(trial)) solved = await solveHits(trial);
        if (further() || chaining && !readable(trial) && await solveWithout(trial, by)) return true;
        // Spared it, the turn can still go on in the wrong order.
        if (base === best) noteTurned(by, trial, patch);
        if (!level(solved.score, base.score) || difference(solved).actual === d.actual) continue;
        // The item that prevented the secondary can be taken on the
        // same hit. A Speed tie can put the recorded donor first.
        if (sameRecipient(difference(solved)) && await tryOrder(solved, true)) return true;
        // Sparing the drop can put the holder ahead of the move that
        // knocked it out. Keep that correction for the hidden choice,
        // unless the replay itself shows the effect later in the turn.
        if (!turns[d.turn].includes(d.actual, d.index) && actorsOf(difference(solved))[1] === slot) {
          if (base === best && want[1] === 'cant' && await tryOrder(solved, true)) return true;
          const model = new Battle({ formatid });
          try { if (await tryLater(model, solved)) return true; } finally { model.destroy(); }
        }
        const moved = [...before, id];
        if (await trySparing(solved, moved) || await tryAnnouncement(solved, new Set([...before.flatMap(id => [`${id}:item`, `${id}:ability`]), ...Object.keys(patch).map(field => `${by.side}:${by.i}:${field}`)]))) return true;
      }
      return false;
    };
    // A flinch is announced only when the target tries to move.
    // Any earlier hit on it can be responsible, including an ally’s.
    const hitsBeforeEffect = (who = want[2], d = diff) => {
      const hits = new Set();
      let move;
      for (const line of turns[d.turn].slice(0, d.index)) {
        const parts = line.split('|');
        if (parts[1] === 'move') move = parts;
        if (move && parts[1] === '-damage' && parts[2] === who &&
          !tagsOf(line).from && move[2] !== who) hits.add(move);
      }
      return [...hits].reverse();
    };
    const trySecondaries = async (base, others, who = want[2], prior = base) => {
      for (const sets of others) {
        const trial = !done() && await test(sets, prior);
        // An ability change can disturb an earlier hit on another
        // target. Refit it too on a direct retry of the best team.
        if (!trial) continue;
        if (base === best && sets.some((team, s) => team.some((set, i) => set.ability !== best.sets[s][i].ability))) {
          retryEarlier(trial);
        }
        let canFit = readable(trial);
        if (better(best.score, trial.score)) {
          const d = difference(trial);
          // A stronger hit can now trigger a guessed survival effect.
          // Keep the modifier and try fitting the hit below that threshold.
          if (!canFit && d.expected?.startsWith('|-damage|') && d.actual) {
            const log = trial.built.rawLog;
            const held = log && heldHit(log, log.lastIndexOf(d.actual));
            canFit = held && held.split('|')[2] === d.expected.split('|')[2];
          }
          // Restoring a secondary can expose the attacker's item.
          // Restoring contact can expose an earlier defender's too.
          const { from, of } = tagsOf(String(d.actual));
          const actor = from?.startsWith('item: ') && shownBy(d.actual.split('|')[2]);
          if (actor) {
            const now = sets[actor.s][actor.i], was = base.sets[actor.s][actor.i];
            if (now.ability !== was.ability && await solveWithout(trial, actor, 'ability')) return true;
            if (of && now.item !== was.item && await solveWithout(trial, actor)) return true;
          }
          if (!level(trial.score, best.score) && (!canFit ||
              prior !== best && d.turn !== diff.turn && d.expected?.split('|')[2] !== who)) continue;
        }
        if (better(trial.score, next.score)) next = trial;
        const fit = !further() && canFit ? await solveHits(trial) : trial;
        if (further()) return true;
        // Suppressing contact can reveal a guessed recovery at the
        // very same line. Keep the modifier and its refitted hit.
        const line = level(fit.score, best.score) && difference(fit).actual;
        if (line && line.startsWith('|-heal|') && tagsOf(line).from?.startsWith('item: ') && await tryAnnouncement(fit)) return true;
      }
      return false;
    };
    // The attacker itself may change the move before the hit, even
    // when the target's item is in plain view.
    const tryModified = async (base = best, prior = base) => {
      const d = difference(base), got = String(d.actual).split('|');
      // The move user's ability can suppress the user's item after
      // the hit. Another holder's guessed item can hide the same line.
      const user = base === best && want[1] === '-damage' && shownBy(want[2]);
      if (user && !user.pinned && user.abilities.length) {
        const set = base.sets[user.s][user.i], { dex } = validator;
        if (set.item && tagsOf(d.expected).from === `item: ${set.item}` && dex.items.get(set.item).onAfterMoveSecondarySelf &&
            dex.abilities.get(set.ability).onModifyMove) {
          const other = got[1] === '-enditem' && shownBy(got[2]);
          const sets = other && !other.pinned && other.items.length && base.sets[other.s][other.i].item === got[3] ?
            replace(base.sets, other, { item: '' }) : base.sets;
          const edits = user.abilities.filter(a => a !== set.ability).map(ability => replace(sets, user, { ability }));
          if (await trySecondaries(base, edits)) return true;
        }
      }
      // A replacement may carry the priority of a choice the log never
      // showed. Changing the ability can break an earlier immunity.
      if (base === best && (got[1] === '-hint' || want[1] === '-hint')) {
        const previous = turns[d.turn]?.[d.index - 1]?.split('|');
        if (await tryReplaced(base, d.turn, previous) ||
            want[1] === '-hint' && await tryReplaced(base, d.turn, previous, false)) return true;
      }
      // A modifier of the move's priority can also change which
      // targets it reaches. An immunity may start with a hint.
      if (base === best && [want, got].some(parts => parts[1] === '-immune' || parts[1] === '-hint')) {
        const [, kind, who, name, foe] = (turns[d.turn]?.[d.index - 1] || '').split('|');
        const by = kind === 'move' && shownBy(who);
        if (by && !by.pinned && by.abilities.length) {
          const move = validator.dex.moves.get(name), set = base.sets[by.s][by.i];
          const target = foe && shownBy(foe);
          for (const ability of by.abilities) {
            if (placeOf(move, { ability }) === placeOf(move, set)) continue;
            // Losing priority can put the target's previous move first
            // if a guessed item locked it into repeating that choice.
            if (target && !target.pinned && target.items.length && validator.dex.items.get(base.sets[target.s][target.i].item).isChoice &&
                await tryChange(by, { ability }, base, { slot: target, patch: { item: '' } })) return true;
            if (!by.items.length) continue;
            // Even the fastest spread can need a different item.
            const first = validator.dex.items.get(set.item).onFractionalPriority ? '' : set.item;
            const [fast] = extremes(by, set, 'spe', validator.dex, options.sets[by.s][by.i].nature, training);
            for (const item of [first, ...paceChanges(by, 1, base.sets).map(x => x[1])]) {
              if (await tryChange(by, { ability, item })) return true;
              if (fast && await tryChange(by, { ability, item, ...fast })) return true;
            }
          }
        }
      }
      // A guessed item can add another hit. Removing it changes
      // the dice even for the hits before the count. Refit those too.
      if (base === best && want[1] === '-hitcount') {
        const move = hitsBeforeEffect()[0], by = move && shownBy(move[2]);
        if (by && !by.pinned && by.items.includes('') && base.sets[by.s][by.i].item) {
          return trySecondaries(base, [replace(base.sets, by, { item: '' })]);
        }
      }
      const flinch = got[1] === 'cant' && got[3] === 'flinch';
      // Modifying a move can also avoid an ability's reaction to a hit.
      // The new item may change how much the preceding hit took.
      const tags = tagsOf(String(d.actual)), source = got[1] === '-activate' ? got[3] : tags.from;
      const triggered = /^ability: (.+)$/.exec(source)?.[1];
      // Contact can trigger a held item in only one log. A move
      // modifier can also let a hit through a protection effect.
      const shown = tagsOf(String(d.expected));
      // A modifier of the attack may suppress the attacker's own
      // item after a hit. Try the other abilities and refit the hit.
      if (base === best && want[1] === '-damage' && shown.from?.startsWith('item: ') && shown.from !== tags.from &&
          validator.dex.items.get(shown.from.slice(6)).onAfterMoveSecondarySelf) {
        const by = shownBy(want[2]);
        if (by && !by.pinned && by.abilities.length) {
          const current = base.sets[by.s][by.i].ability;
          if (validator.dex.abilities.get(current).onModifyMove && await trySecondaries(base,
            by.abilities.filter(a => a !== current).map(ability => replace(base.sets, by, { ability })))) return true;
        }
      }
      const held = shown.of && reacts(shown.from);
      const stopped = base === best && want[1] === '-activate' && want[3]?.startsWith('move: ') &&
        validator.dex.moves.get(want[3].slice(6)).condition?.onTryHit;
      const reaction = held || stopped || reacts(source) || triggered && validator.dex.abilities.get(triggered).onDamagingHit;
      // A modifier can suppress a stat change on the attacker
      // itself as well as on the target. Refit the hit with it.
      const change = base === best && [d.actual, d.expected].find(l => /^\|-(?:un)?boost\|/.test(l) && !tagsOf(l).from)?.split('|');
      const lastMove = change && turns[d.turn].slice(0, d.index).findLast(opensMoveAct)?.split('|');
      const stat = lastMove?.[1] === 'move' && validator.dex.moves.get(lastMove[3]).secondaries?.some(s =>
        (lastMove[2] === change[2] ? s.self : s)?.boosts?.[change[3]]);
      if (!reaction && !flinch && !stat && (base === best || !possibleSecondary(got, d))) return false;
      const others = [], target = held ? shown.of : stopped ? want[2] : reaction && tags.of || got[2];
      const hits = stat ? [lastMove] : hitsBeforeEffect(target, d);
      const last = stopped && turns[d.turn][d.index - 1]?.split('|');
      if (last?.[1] === 'move' && last[4] === target) hits.push(last);
      for (const move of hits) {
        if (!reaction && !validator.dex.moves.get(move[3]).secondaries?.length) continue;
        const by = shownBy(move[2]);
        if (!by || by.pinned) continue;
        const set = base.sets[by.s][by.i];
        for (const ability of by.abilities) {
          if (ability !== set.ability && (validator.dex.abilities.get(ability).onModifyMove ||
              stat && validator.dex.abilities.get(set.ability).onModifyMove)) {
            others.push(replace(base.sets, by, { ability }));
          }
        }
        if (held && by.items.includes('') && set.item) others.push(replace(base.sets, by, { item: '' }));
        if (reaction && by.items.length) for (const item of validator.dex.items.all()) {
          if (item.onModifyMove && item.name !== set.item && canHold(validator, set, item)) {
            others.push(replace(base.sets, by, { item: item.name }));
          }
        }
      }
      return trySecondaries(base, others, target, prior);
    };
    const missingStop = trial => want[1] === 'cant' && level(trial.score, best.score) &&
      difference(trial).actual?.startsWith(`|move|${want[2]}|`) && tryUnspared(trial);
    // What a move did to one only in the replay is what the item spares it that it was given for
    // something earlier (Covert Cloak). Another one can spare it that alone (Clear Amulet).
    const tryUnspared = async (base = best) => {
      const got = String(difference(base).actual).split('|');
      const slot = (want[1] === 'cant' ? want[3] === 'flinch' : possibleSecondary(want)) &&
        slots.find(x => x.side === identSide(want[2]) && x.name === identName(want[2]));
      const set = slot && base.sets[slot.s][slot.i], { dex } = validator, spares = (item, by = '') => SPARING.some(event => item[`on${by}${event}`]);
      if (!slot || got[1] === want[1] && got[2] === want[2]) return false;
      // Restoring the second entrant's effect can put it before
      // the first. Keep the item change when trying the other order.
      if (!slot.pinned && slot.items.length && set.item && arriving(diff)) {
        const trial = await test(replace(base.sets, slot, { item: '' }), base);
        if (trial && better(trial.score, next.score)) next = trial;
        // Different effects can also announce the two entrants.
        if (trial && !further() && arriving(difference(trial)) && !await tryOrder(trial)) {
          await placed({ trial, moved: [] });
        }
        if (further()) return true;
      }
      // An ally can silently prevent a status even when it came from
      // a named ability. Try removing that protection on its holder.
      for (const by of standing(diff, turns, slots).values()) {
        if (by?.s !== slot.s || by.pinned || !by.abilities.length) continue;
        const held = base.sets[by.s][by.i].ability;
        if (!spares(dex.abilities.get(held), 'Ally')) continue;
        for (const ability of by.abilities) if (ability !== held && await tryChange(by, { ability }, base)) return true;
      }
      // A named ability can inflict a status that the guessed item
      // blocked along with an earlier drop on the same move.
      const source = tagsOf(diff.expected).from;
      if (source && !(want[1] === '-status' && source.startsWith('ability: '))) return false;
      const others = [];
      const protectedByItem = !slot.pinned && slot.items.length && spares(dex.items.get(set.item));
      if (protectedByItem) {
        // If removing the protection exposes an earlier secondary,
        // try changing the earlier attacker with the item still off.
        const bare = !done() && await test(replace(base.sets, slot, { item: '' }), base);
        if (bare && better(bare.score, next.score)) next = bare;
        if (further() || bare && better(base.score, bare.score) && await tryModified(bare)) return true;
        for (const item of dex.items.all()) {
          if (item.name !== set.item && spares(item) && canHold(validator, set, item)) others.push(replace(base.sets, slot, { item: item.name }));
        }
        // Before, it can have been the ability of an ally that spared it that (Flower Veil).
        for (const by of slots.filter(x => x.s === slot.s && !x.pinned)) for (const ability of by.abilities) {
          if (spares(dex.abilities.get(ability), 'Ally')) others.push(replace(replace(base.sets, slot, { item: '' }), by, { ability }));
        }
      }
      // A secondary can be lost when the move is prepared or when the
      // target receives it. Its item can hide the same secondary.
      const moves = want[1] === 'cant' ? hitsBeforeEffect() :
        [turns[diff.turn].slice(0, diff.index).findLast(line => line.startsWith('|move|'))?.split('|')];
      for (const move of moves) {
        if (source || !move || !dex.moves.get(move[3]).secondaries?.length) continue;
        const by = shownBy(move[2]), user = by && base.sets[by.s][by.i];
        const from = user && by !== slot && !by.pinned && dex.abilities.get(user.ability).onModifyMove ?
          by.abilities.filter(a => a !== user.ability) : [];
        const to = !slot.pinned && spares(dex.abilities.get(set.ability)) ? slot.abilities.filter(a => a !== set.ability) : [];
        for (const ability of [...from, null]) {
          const sets = ability ? replace(base.sets, by, { ability }) : base.sets;
          for (const target of to) others.push(replace(sets, slot, { ability: target }));
          if (ability && protectedByItem) others.push(replace(sets, slot, { item: '' }));
          if (ability) others.push(sets);
        }
      }
      return trySecondaries(base, others);
    };
    // Where no spreads fit a hit, one it met can have got more from every drain before that than it
    // would by itself (Big Root). Showdown says for whom such an item would have changed one.
    const solveHealed = async () => {
      const before = [...turns.slice(0, diff.turn).map((lines, turn) => [turn, lines]), [diff.turn, turns[diff.turn].slice(0, diff.index)]];
      for (const slot of readable(best) ? relevant.filter(x => !x.pinned && x.items.length) : []) {
        const [turn] = before.findLast(([, lines]) => lines.some(line => line.startsWith('|-heal|') && !/\|\[from\] (?:item|ability): /.test(line) &&
          identSide(line.split('|')[2]) === slot.side && identName(line.split('|')[2]) === slot.name)) || [];
        if (turn !== undefined && await tryHealing(slot, turn)) return;
      }
    };
    // Changing an item to fit a recovery or restore a target can expose
    // an earlier effect. The holder or an ally may have prevented it.
    const displacedProtection = (trial, slot) => better(best.score, trial.score) && !readable(trial) &&
      shownBy(difference(trial).actual?.split('|')[2]) === slot && trySparing(trial, [], best);
    // Fit a shared donor before trying each recovery in isolation.
    // A fresh Substitute can also fix the maker's maximum. In that
    // case check it against earlier shares before moving either alone.
    const matchingChange = want[1] === got[1] && want[2] === got[2] && Number.isFinite(best.score[2]);
    // A hit on the recipient can read the HP that earlier transfers
    // left. If a recovery also depends on a damage roll, let the roll
    // fit try first. A maximum alone cannot predict that payment.
    const throughHit = lines => lines.some(line => line.portion &&
      [...recipients.values()].some(group => group.has(line.slot)) &&
      !lines.some(other => other.slot === line.slot && (other.shared || other.ofRest)));
    const pairedEarly = matchingChange && (sharedTransfers.has(shownBy(want[2])) ||
      linkedHP && throughHit((await hitsOf(best, diff)).lines));
    const tryHealers = async () => {
      if (!matchingChange) return false;
      const { from, of } = tagsOf(diff.expected);
      const cover = (from === 'drain' || from === 'Recoil') && turns[diff.turn][diff.index - 1]?.startsWith('|-end|') &&
        (await hitsOf(best, diff)).lines.at(-1);
      const fresh = cover?.remainder?.earlier.length === 0;
      if (fresh || pairedEarly) {
        await solvePaired(best, fresh ? cover : undefined);
        if (further() || done()) return true;
      }
      if (fresh) {
        await solveHits(best, [[true, true]]);
        if (further() || done()) return true;
      }
      if (want[1] !== '-heal') return false;
      const slot = shownBy(want[2]), donor = of && shownBy(of);
      // A fixed recipient leaves the donor's maximum to explain the
      // return hit. Try the paired edit first in that case. Otherwise
      // a refit on the recipient can spare the wider search.
      const linked = order === 'guided' && from === 'drain' && guessedHeal(donor, best.sets);
      const fixed = !slot || slot.pinned;
      if (linked && fixed && await chase()) return true;
      // Before changing an item, try the whole history with the
      // current equipment. A hit from full HP can tie the maximum
      // to the very next drain even before any transfer is seen.
      if (!fixed && slot.items.length) {
        const first = sharedHP && from === 'drain' && (await hitsOf(best, diff)).lines.at(-1)?.last;
        if (drained(turns[diff.turn][diff.index - 1], diff.expected) || first?.portion && first.last?.now === first.max) {
          await solveHits(best, [[true, true], [true, false]]);
          if (further() || done()) return true;
        }
      }
      // A knockout gives the donor's remaining HP to a second
      // recipient. The first drain may have needed a healing item
      // to leave that little HP behind on a smaller maximum.
      if (from === 'drain' && donor && parseInt(got[3]) > parseInt(want[3])) {
        const { lines } = await hitsOf(best, diff);
        const end = lines.at(-1);
        if (end?.left) for (const [other, turn] of otherRecipients(lines, end)) {
          if (await tryHealing(other, turn, { through })) return true;
        }
      }
      if (await tryHealing(slot, diff.turn, { through, current: true })) return true;
      // An item guessed for an earlier heal can belong to either
      // end of this transfer. Refit the earlier hits without it.
      for (const holder of new Set([slot, donor])) {
        if (done() || further()) break;
        if (!holder || !guessedHeal(holder, best.sets)) continue;
        const bare = await test(replace(best.sets, holder, { item: '' }), best, 'redraw');
        if (!bare) continue;
        if (better(bare.score, next.score)) next = bare;
        const fitted = !further() && readable(bare) && await solveHits(bare);
        if (fitted && !further()) await solveSwapped(fitted);
      }
      if (linked && !fixed && !done() && !further()) await chase();
      return further();
    };
    // The first recovery from a spread hit or a pair of residual
    // transfers can match with HP that leaves no room for the second.
    const receipt = line => tagsOf(line).from === 'drain' || line.includes('|[silent]');
    let through = diff.index;
    if (want[1] === '-heal' && Number.isFinite(best.score[2])) {
      const turn = turns[diff.turn];
      for (let i = diff.index + 1; i < turn.length && !turn[i].startsWith('|move|'); i++) {
        if (turn[i].startsWith(`|-heal|${want[2]}|`) && receipt(turn[i])) through = i;
      }
    }
    const moreDonors = through > diff.index && receipt(diff.expected);
    // Keep speculative observations local. After the mismatch the
    // simulator must still identify the same HP changes and recipients.
    const readThrough = async (start, index) => {
      const read = await readHits(start, slots, turns, channel, { ...diff, through: index }, { ...halves });
      const end = read.lines.at(-1);
      if (end?.turn === diff.turn && end.index === index &&
          read.lines.every(l => l.turn < diff.turn || l.index <= diff.index || l.line)) return read;
    };
    // An earlier hit on each of two holders can read the same
    // rewritten stat. On return one may be using its natural value.
    const writtenPair = (hits, hit) => {
      for (const field of ['raises', 'against']) {
        const own = hit?.[field];
        if (!own?.slot) continue;
        const prior = hits.find(h => h[field]?.written === own.slot && h[field].stat === own.stat)?.[field];
        if (!prior) continue;
        const peer = hits.find(h => h[field]?.written && h[field].written !== own.slot &&
          h[field].stat === own.stat && h[field].value === prior.value)?.[field].written;
        if (peer && !peer.pinned) return { own, peer, field };
      }
    };
    const tryHistory = async read => {
      const model = new Battle({ formatid });
      try {
        await solveHistory(model, read, best, trial => {
          if (better(trial.score, next.score)) next = trial;
          return further();
        });
        return further() || done();
      } finally { model.destroy(); }
    };
    const combinedHeal = (read, d) => read.splits.some(group => group.shortfall && group.key === `${d.turn}|${d.index}`);
    // Use the defence Showdown read on this hit. The item is a
    // suggestion until the whole battle replays with it.
    const defenceItems = ({ slot, stat }, sets = best.sets) => {
      const key = 'onModify' + validator.dex.stats.shortNames[stat];
      return validator.dex.items.all().filter(item => item[key] && canHold(validator, sets[slot.s][slot.i], item));
    };
    const refitDefence = async (defence, maxima) => {
      const { slot } = defence;
      for (const item of defenceItems(defence)) {
        if (item.name === best.sets[slot.s][slot.i].item) continue;
        if (done() || await refitHeld([slot], item.name, { maxima })) return true;
      }
    };
    // A single shared roll can demand more HP on the target than
    // earlier hits would allow with their attacker's guessed gear.
    // Keep the new maximum while refitting those hits. The other
    // recipient may need a small adjustment to its own maximum too.
    const refitShare = async (read, end) => {
      const dealt = end.shared?.dealt, target = dealt?.slot, user = end.slot;
      if (!training.evs || !target || !user || target === user || [target, user].some(x => x.pinned || x.max)) return false;
      const change = parseFloat(want[3]) - parseFloat(got[3]);
      // A smaller target can pay for a smaller drain, but only if
      // something softens the hit. Try the opposite HP endpoints
      // with an item on the defence Showdown read, then refit both.
      const defence = end.shared.hit.reads[1];
      if (end.shared.sign > 0 && change < 0 && target.items.length && defence?.slot === target) {
        const maxima = new Map([[target, 0], [user, training.cap]]);
        if (await refitDefence(defence, maxima)) return true;
      }
      if (!(end.shared.sign * change > 0)) return false;
      const previous = read.hits.filter(h => h.target === target && h.source && h.source !== user && h.turn < end.turn)
        .map(h => h.source);
      const by = previous.find((slot, i) => !slot.pinned && slot.items.length && slot.abilities.length > 1 && previous.indexOf(slot) !== i);
      if (!by) return false;
      const model = new Battle({ formatid });
      try {
        const missed = read.missedHP(dealt.who);
        const choices = hpChoices(model, best, target)
          .filter(x => x.patch.evs && !x.patch.ivs && x.max > dealt.max && !missed(x.max))
          .sort((a, b) => b.max - a.max).slice(0, 2);
        if (!choices.length) return false;
        const gear = new Map(), own = best.sets[user.s][user.i];
        await offerItems(gear, best, by, partOf(read, by));
        for (const ability of by.abilities) {
          if (ability === best.sets[by.s][by.i].ability) continue;
          for (const { patch } of gear.get(by) || []) {
            if (done()) return true;
            const again = withEquipment(best, [by], { ...patch, ability });
            const hits = await readHits(again, slots, turns, channel, diff);
            for (const [i, choice] of choices.entries()) {
              if (done()) return true;
              const maxima = new Map([[target, choice.patch.evs.hp], [user, own.evs.hp]]);
              const { played } = await refitEquipment(model, best, again, { maxima, seed: i + 1 }, hits, 'redraw');
              if (further() || done()) return true;
              if (played?.score[0] !== diff.turn || played.score[1] !== diff.index) continue;
              for (const patch of nearbyHp(formatid, played.sets[user.s][user.i], training, 3)) {
                if (done() || await tryChange(user, patch, played)) return true;
              }
            }
          }
        }
        return false;
      } finally { model.destroy(); }
    };
    // A guessed ability can leave too little room for bulk after
    // fitting Speed, or change a residual loss. Try a damage
    // modifier early only when none of the sampled maxima explains
    // the HP history. This orders guesses, never rules one out.
    const tryHitAbility = async read => {
      const last = read.lines.at(-1), slot = last?.slot;
      if (!slot?.abilities.length || slot.pinned || !(last.ofRest || last.step)) return;
      const held = best.sets[slot.s][slot.i].ability;
      const modifies = name => validator.dex.abilities.get(name).onDamage;
      const speed = read.paces.some(({ fast, slow }) => fast.slot === slot && fast.by < slow.by);
      const loss = last.step && last.kind === '-damage' && (modifies(held) || slot.abilities.some(modifies));
      if (!speed && !loss) return;
      const model = new Battle({ formatid });
      try {
        const missed = read.missedHP(last.who);
        const change = loss && missed(last.max) && (slot.max || hpChoices(model, best, slot).every(({ max }) => missed(max)));
        const at = turns[diff.turn].findLastIndex(line => /^\|-(?:heal|damage)\|/.test(line) && line.split('|')[2] === want[2]);
        for (const ability of slot.abilities) {
          if (ability === held || !(speed && validator.dex.abilities.get(ability).onModifySpe ||
              change && (modifies(ability) || modifies(held)))) continue;
          if (done()) return true;
          const again = withEquipment(best, [slot], { ability });
          const later = at > diff.index && await readThrough(again, at);
          const { played } = await refitEquipment(model, best, again, { steps: 6000 }, later);
          if (played && !further() && !done() && readable(played)) await solveHits(played, [[true, true]]);
          if (further() || done()) return true;
        }
      } finally { model.destroy(); }
    };
    let fixedShare;
    const tryShared = async () => {
      if (done() || !Number.isFinite(best.score[2]) || !['-heal', '-damage', '-sethp'].includes(want[1])) return false;
      const direct = want[1] === '-damage' && !tagsOf(diff.expected).from;
      // Earlier targets can already require this much power. If
      // the next one spent its bulk on Speed to beat the attacker,
      // try slowing the attacker and refit the hits together.
      if (direct && turns[diff.turn][diff.index - 1]?.startsWith('|-damage|') && parseFloat(want[3]) > parseFloat(got[3])) {
        const read = await hitsOf(best, diff);
        const hit = read.hits.find(h => h.key === `${diff.turn}|${diff.index}`), user = hit?.raises?.slot, target = hit?.target;
        if (user?.items.length && !user.pinned && target && !target.pinned && best.sets[target.s][target.i].evs.spe &&
            read.paces.some(p => p.fast.slot === target && p.slow.slot === user)) {
          for (const [, item] of paceChanges(user, -1, best.sets)) {
            if (done() || await refitHeld([user], item, { steps: 6000 })) return true;
          }
        }
      }
      // To keep the same damage across a boost, the attacker may
      // need to ignore it and the target to soften both hits.
      if (direct && diff.turn > 1) {
        const line = turns[diff.turn].slice(0, diff.index).findLast(l => l.startsWith('|move|'));
        const user = line && shownBy(line.split('|')[2]), target = shownBy(want[2]);
        if (line && target && !target.pinned) {
          const set = best.sets[target.s][target.i];
          for (const ability of target.abilities) {
            // An ability that normally disables the item may itself
            // have been suppressed for only some of the hits. Ask
            // about the item with that ability in place throughout.
            if (target.items.length && !target.working.includes(ability)) {
              const own = partOf(await hitsOf(best, diff), target).filter(hit => hit.target === target);
              if (own.length > 1) {
                const gear = new Map();
                await offerItems(gear, best, target, own, ability);
                const through = turns[diff.turn][diff.index + 1]?.startsWith('|-damage|') && diff.index + 1;
                for (const { patch, by } of gear.get(target) || []) {
                  if (![...by.values()].includes(1)) continue;
                  const again = withEquipment(best, [target], { ...patch, ability });
                  if (await refitChanged(again, { near: true, through }) || done()) return true;
                }
              }
            }
            // Ignoring the attacker's boosts can expose an earlier
            // hazard. Refit with items checked on the way in.
            if (ability === set.ability || !validator.dex.abilities.get(ability).onAnyModifyBoost) continue;
            const boost = `|-boost|${line.split('|')[2]}|`;
            if (!turns.slice(0, diff.turn + 1).some(t => t.some(l => l.startsWith(boost)))) continue;
            const items = target.items.length ? namedItems(set, await questionsOf(best, target)) : [];
            for (const item of new Set([...items, set.item])) {
              if (await refitChanged(withEquipment(best, [target], { ability, item }), { steps: 6000 }) || done()) return true;
            }
          }
        }
        if (user && target && user !== target && !user.pinned && !target.pinned && target.abilities.length) {
          const { dex } = validator;
          for (const ability of user.abilities) {
            if (!dex.abilities.get(ability).onAnyModifyBoost) continue;
            const prev = turns.slice(0, diff.turn).findLastIndex(t => t.includes(line));
            if (prev < 1 || !turns.slice(prev, diff.turn + 1).some(t => t.some(l => l.startsWith(`|-boost|${want[2]}|`)))) continue;
            const move = dex.moves.get(line.split('|')[3]);
            const changed = replace(best.sets, user, { ability });
            for (const other of target.abilities) {
              if (easedBy(dex, other, move) === 1) continue;
              const again = withEquipment(withEquipment(best, [user], { ability }), [target], { ability: other });
              if (await refitChanged(again, { steps: 4000 }, { ...best, sets: changed }) || done()) return true;
            }
          }
        }
      }
      if (direct && (sharedHP || diff.turn > 1 && pairedEffect)) {
        const read = await hitsOf(best, diff), { hits } = read, end = read.lines.at(-1);
        // A copy or shared reset ties the next hit to both HP values,
        // even across a change of attacker.
        if (end?.hit && (end.last?.equal || end.last?.meets) && await tryHistory({ ...read, twoAttackers: true })) return true;
        if (diff.turn > 1 && pairedEffect && writtenPair(hits, hits.find(h => h.turn === diff.turn && h.index === diff.index))) {
          await solveHits(best, [[false, true]]);
          if (done() || further()) return true;
        }
      }
      // A direct hit can expose a wrong maximum on either end of
      // an earlier drain. Check the same linked history in that case.
      const details = (!direct || slots.some(slot => guessedHeal(slot, best.sets))) && await hitsOf(best, diff);
      // A later HP change can distinguish the category of a powered
      // hit. Keep the whole history for the spread fit, even if the
      // new base would already miss the first display.
      if (slots.some(({ s, i }) => best.sets[s][i].boxes?.zOptions?.length)) {
        const read = details || await hitsOf(best, diff);
        for (const { hit, slot: target, turn, index } of read.lines) {
          if (!hit?.used?.isZ || turn === diff.turn) continue;
          const end = read.lines.at(-1);
          // A knockout drain or recoil can be the first display to
          // distinguish the donor's HP after an earlier powered hit.
          const paid = target && target === donorOf(end)?.slot;
          if (!paid && target !== end.slot) continue;
          const slot = read.hits.find(h => h.turn === turn && h.index === index)?.source;
          if (!slot || slot.pinned) continue;
          const set = best.sets[slot.s][slot.i], base = poweredChoice(best, slot, validator.dex);
          if (!base) continue;
          for (const patch of alternateBases(set, m => (paid || set.moves.includes(m)) && validator.dex.moves.get(m).category !== base.category)) {
            const move = patch.moves[set.moves.indexOf(base.name)];
            if (!move) continue;
            const again = withEquipment(best, [slot], patch);
            again.built.inputLog = again.built.inputLog.map(line => line.startsWith(`>${slot.side} `) ?
              line.replace(`move ${base.id} zmove`, `move ${toID(move)} zmove`) : line);
            if (await refitChanged(again, { steps: 6000 }) || done()) return true;
          }
        }
      }
      if (details && combinedHeal(details, diff)) {
        await solveHits(best, [[true, true], [true, false]]);
        if (further() || done()) return true;
      }
      if (details && await tryHitAbility(details)) return true;
      const component = details ? connectedHistory(details) : null;
      // When the recipient of a share has a known set, only the
      // original target can move. Otherwise fit the recipient first.
      fixedShare = component?.end.slot ? null : component?.end.shared?.dealt;
      const first = direct ? diff.index : fixedShare?.turn === diff.turn && fixedShare.line ? fixedShare.index : -1;
      const tryLater = async () => {
        if (first < 0 || moreDonors) return false;
        // A hit can leave several amounts behind the same display.
        // Look ahead when at least two subsequent changes bear on
        // the answer, either on the target or sharing the hit's roll.
        const turn = turns[diff.turn], hp = line => /^\|-(?:heal|damage)\|/.test(line);
        const lastDisplay = at => {
          const target = turn[at].split('|')[2];
          return turn.findLastIndex((line, i) => i >= at && hp(line) && line.split('|')[2] === target);
        };
        let index = lastDisplay(first), lastTarget;
        // An earlier transfer already ties the recipient's HP to
        // another hit. Even one later display can pin the intervening
        // roll. Refit the whole chain with the current equipment.
        if (direct && index > first && turn.slice(0, first).some(l => l.startsWith(`|-heal|${want[2]}|`) && receipt(l))) {
          if (await refitHeld([], null, { through: index, near: true }) || done()) return true;
        }
        if (index <= diff.index || !turn.slice(first + 1, index).some(hp)) {
          // Either hit can be the first mismatch. When the turn opens
          // with two hits on one recipient, fit both rolls against one
          // spread before changing the target or either attacker alone.
          const begin = turn.findIndex(hp);
          if (direct && begin >= 0 && begin < index && !turn.slice(begin + 1, index).some(hp) &&
              [begin, index].every(i => turn[i].startsWith(`|-damage|${want[2]}|`) && !tagsOf(turn[i]).from)) {
            const read = index > first ? await readThrough(best, index) : await hitsOf(best, diff);
            const end = read?.lines.at(-1), prior = end?.last;
            if (end?.slot && !end.slot.pinned && end.hit && prior?.hit && prior.turn === diff.turn &&
                prior.index === begin && end.hit.source !== prior.hit.source &&
                // A knockout from a fresh bar gives only a bound on
                // the second hit. Leave that to the ordinary fit.
                (end.shown?.[0] > 0 || prior.last?.now !== prior.last?.max) &&
                await tryHistory({ ...read, twoAttackers: true })) return true;
          }
          // A spread attack ties its recipients through the same set.
          // Try their rolls and maxima together, including any later
          // change on the last one, before moving either in isolation.
          const move = direct && turn.slice(0, first).findLast(line => line.startsWith('|move|'));
          if (!move || !tagsOf(move).spread) return false;
          for (let i = first + 1; i < turn.length && !turn[i].startsWith('|move|'); i++) {
            if (turn[i].startsWith('|-damage|') && !tagsOf(turn[i]).from && turn[i].split('|')[2] !== want[2]) lastTarget = i;
          }
          if (!lastTarget) return false;
          index = lastDisplay(lastTarget);
        }
        const read = await readThrough(best, index), end = read?.lines.at(-1);
        if (!end || !end.slot || end.slot.pinned ||
            !read.lines.some(l => l.turn === diff.turn && l.index === diff.index && l.line)) return false;
        // A transfer can need an item that changes an earlier heal.
        // Fit the hit at the same maximum as both recoveries.
        if (direct && end.transfer && end.kind === '-heal') return tryHealing(end.slot, diff.turn, { through: index });
        if (end.gains || end.transfer) return false;
        if (lastTarget) {
          const hits = read.lines.filter(l => l.turn === diff.turn && l.index >= first && l.index <= lastTarget && l.hit);
          const source = hits[0]?.hit.source;
          if (!source || hits[0].index !== first || hits.at(-1).index !== lastTarget || hits.some(l => l.hit.source !== source)) return false;
          read.recipients = hits.map(l => l.who);
        } else if (!end.step || end.step === 1 && end.last?.now !== end.max && !read.lines.some(l => l.turn === diff.turn &&
            l.shared?.dealt?.who === end.who && l.shared.dealt.index === first)) return false;
        return tryHistory(read);
      };
      if (await tryLater()) return true;
      if (!component) return false;
      const { history, end } = component;
      if (await refitShare(details, end)) return true;
      // A guessed healing item can fit the earlier transfers on
      // different maxima. Refit the whole chain without those guesses,
      // even if the mismatch is on a different holder or a later hit.
      const holders = new Set(end.meets ? [end.slot, end.meets.other.slot] : []);
      for (const line of history) {
        if (line.kind === '-heal' && donorOf(line) && line.slot !== end.slot) holders.add(line.slot);
      }
      const guessed = [...holders].filter(slot => guessedHeal(slot, best.sets));
      if (guessed.length && !done()) {
        if (await refitHeld(guessed, '')) return true;
        // A smaller maximum can fit the drain without the item but
        // take too much damage on the recipient's own earlier hit.
        for (const slot of guessed) {
          const earlier = history.findLast(line => line.hit?.reads[1]?.slot === slot);
          if (earlier && await refitDefence(earlier.hit.reads[1])) return true;
        }
      }
      // The first disagreement can be a later residual on either end
      // of the transfer, even when the giver is no longer active.
      if (!retriedRolls && !done() && (end.gains || end.meets || end.gift || moreDonors || end.step ||
          donorOf(end) && history.some(line => line !== end && (donorOf(line) || line.equal)))) {
        // With a supplied team there may be just one maximum to fit.
        // Otherwise try to preserve both maxima before freeing them.
        if (end.meets) await solveHits(best, known.some(Boolean) ? [[true, true], [true, false]] : [[false, true], [true, true]]);
        else await solveHits(best);
        if (further() || done()) return true;
      }
      // A later residual may be the first display to distinguish a
      // larger drain on a larger maximum. Rounding can move the
      // display either way. Try refitting both if the rolls failed.
      if (!done() && end.step && end.slot && end.kind === '-damage') {
        const gain = history.findLast(line => line.slot === end.slot && line.transfer && !line.delayed);
        if (gain && await tryHealing(end.slot, gain.turn, { through: diff.index })) return true;
      }
      if (!end.transfer || !(parseInt(got[3]) > parseInt(want[3]))) return false;
      for (const [slot, turn] of otherRecipients(history, end)) if (await tryHealing(slot, turn)) return true;
      return false;
    };
    // A changed item can affect several recoveries. Fit the shared
    // hit or the sequence of transfers under that item in one go.
    const tryHealing = async (slot, turn, { through, current } = {}) => {
      if (!slot || slot.pinned || !slot.items.length || done()) return false;
      const wanted = current ? (given, held) => given !== held && Number.isFinite(given) : (given, held) => given > held;
      const items = await changingItems(validator, best, slot, turn, ['TryHeal'], wanted);
      if (!items.length) return false;
      const heal = current && (await hitsOf(best, diff)).lines.at(-1);
      const linked = current ? heal?.shared || through > diff.index : through !== undefined;
      for (const item of items) {
        if (!linked) {
          // A single recovery may already fit, or the new item
          // can uncover an earlier effect that an ally prevented.
          const trial = await test(replace(best.sets, slot, { item }), best);
          if (!trial) continue;
          if (await displacedProtection(trial, slot)) return true;
          if (better(trial.score, next.score)) next = trial;
          if (further() || done()) return true;
          // A worse amount on this same line is a poor lead. An
          // earlier mismatch can point to the hit we need to refit.
          if (current && !behind(trial) && better(best.score, trial.score)) continue;
          if (!heal || heal.gains) {
            if (readable(trial)) await solveHits(trial);
            if (further() || done()) return true;
            continue;
          }
        }
        // A recovery linked to a hit can need a larger change to
        // both sets. Otherwise start close to the matched stats.
        if (await refitHeld([slot], item, { through, near: !heal?.shared }) || done()) return true;
      }
      return false;
    };
    // One that flinched only in the log can have been hit by a move that needs an item
    // or an ability for that (King's Rock, Stench). The hits it was given another one
    // for can then need other stats.
    const flinches = async () => {
      const made = [];
      if (want[1] !== 'cant' || want[3] !== 'flinch' || got[1] === 'cant' && got[3] === 'flinch') return made;
      const { dex } = validator;
      const mentionsFlinch = effect => Object.values(effect).some(fn => typeof fn === 'function' && /["']flinch["']/.test(String(fn)));
      const target = shownBy(want[2]);
      const held = target && best.sets[target.s][target.i];
      const alternatives = target && !target.pinned && mentionsFlinch(dex.abilities.get(held.ability)) ?
        target.abilities.filter(a => a !== held.ability) : [];
      // A later flinch can have just one of these hits behind it.
      // Prefer a change that can explain both, keeping the others.
      const sources = [...new Set(hitsBeforeEffect().map(move => shownBy(move[2])))];
      const alone = new Set();
      if (sources.length > 1) for (let turn = diff.turn + 1; turn < turns.length; turn++) {
        const index = turns[turn].indexOf(`|cant|${want[2]}|flinch`);
        if (index < 0) continue;
        const hits = hitsBeforeEffect(want[2], { turn, index });
        if (hits.length === 1) alone.add(shownBy(hits[0][2]));
      }
      for (const slot of sources.sort((a, b) => alone.has(b) - alone.has(a))) {
        if (!slot || slot.pinned) continue;
        const set = best.sets[slot.s][slot.i];
        const patches = [...slot.items.length ? dex.items.all().filter(item => mentionsFlinch(item) && item.name !== set.item &&
          canHold(validator, set, item)).map(item => ({ item: item.name })) : [],
        ...slot.abilities.filter(ability => ability !== set.ability && mentionsFlinch(dex.abilities.get(ability))).map(ability => ({ ability }))];
        for (const patch of patches) {
          const trial = !done() && await test(replace(best.sets, slot, patch), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          if (further()) return made;
          // A guessed ability on the recipient can stop even the
          // extra secondary the new item or ability supplies.
          if (alternatives.length && await trySecondaries(trial, alternatives.map(ability => replace(trial.sets, target, { ability })))) return made;
          // Another one can have gone ahead of it, so that nothing shows here until the Speeds fit as well.
          const own = { trial, moved: [`${slot.side}:${slot.i}:${Object.keys(patch)[0]}`] }, step = readable(trial) ? own : await placed(own);
          if (further()) return made;
          // Keep the new source while removing an item that blocks
          // its secondary, or puts the recipient ahead of the hit.
          const item = held && !target.pinned && target.items.length && dex.items.get(held.item);
          if ((item?.onModifySecondaries || item?.onModifySpe && got[1] === 'move' && got[2] !== want[2]) &&
              await tryChange(target, { item: '' }, trial)) return made;
          // A guessed late move can put the flinch after a knockout.
          // Refit Speed for the moves actually shown with this item.
          const moves = held && !target.pinned && got[1] === 'move' && got[2] !== want[2] && withoutFillers(held);
          if (moves && !done()) {
            const trimmed = await test(replace(trial.sets, target, { moves }), trial);
            if (trimmed && better(trimmed.score, next.score)) next = trimmed;
            if (trimmed && !further()) await placed({ trial: trimmed, moved: own.moved });
            if (further()) return made;
          }
          if (step) made.push(step);
        }
      }
      return made;
    };
    // One that does nothing stands for all that were not seen to do anything.
    const idleItem = set => validator.dex.items.all().find(item => !item.isChoice && !item.zMove && !item.megaStone &&
      !item.itemUser && !Object.values(item).some(x => typeof x === 'function') && canHold(validator, set, item));
    // One that missed only in the log can have been given what makes its moves sure to hit.
    const missers = async () => {
      const made = [], reached = line => line.includes('[miss]') ? [] : line.find(tag => tag.startsWith('[spread]'))?.slice(9).split(',').filter(Boolean) || [''];
      // After a preparation, Showdown can mark the animation as the miss.
      if (!['move', '-anim'].includes(want[1]) || [1, 2, 3].some(i => want[i] !== got[i]) ||
        reached(want).length >= reached(got).length) return made;
      const attempt = async (base, slot, patch) => {
        const trial = !done() && await test(replace(base.sets, slot, patch), base);
        if (!trial) return;
        if (better(trial.score, next.score)) next = trial;
        // Giving up a Speed ability to miss can let the target
        // act first. Fit that order with the new ability in place.
        if (!further()) {
          const own = { trial, moved: [`${slot.side}:${slot.i}:${Object.keys(patch)[0]}`] };
          if (readable(trial)) made.push(own);
          else if (actorsOf(difference(trial)).length) {
            const step = await placed(own);
            if (step) made.push(step);
            if (!further() && patch.ability && slot.items.length && difference(trial).expected === diff.expected) {
              for (const [, item] of paceChanges(slot, 1, trial.sets)) {
                const worn = !done() && await attempt(trial, slot, { item });
                if (!worn || further()) break;
              }
            }
          }
        }
        return trial;
      };
      // A guessed empty slot can prevent the attack altogether.
      // Let the move run before looking for what made it miss.
      let start = best;
      if (failedOnlyIn(got, want) && want[4] && /\.item\b/.test(String(validator.dex.moves.get(want[3]).onTry))) {
        const slot = shownBy(want[4]), set = slot && !slot.pinned && slot.items.length && best.sets[slot.s][slot.i];
        if (set && !set.item) {
          const idle = idleItem(set);
          const worn = idle && await attempt(best, slot, { item: idle.name });
          if (further() || done()) return made;
          if (worn && difference(worn).expected === diff.expected) start = worn;
        }
      }
      const bases = [start];
      for (const { s, i, field } of await sureOf(start, diff.turn, want[2])) {
        const slot = slots.find(x => x.s === s && x.i === i);
        if (!slot || slot.pinned) continue;
        const held = start.sets[s][i][field];
        for (const value of (field === 'ability' ? slot.abilities : slot.items.length ? ['', ...slot.items].slice(0, 6) : []).filter(x => toID(x) !== toID(held))) {
          const trial = await attempt(start, slot, { [field]: value });
          if (further()) return made;
          if (!trial) continue;
          const d = difference(trial);
          if (d.turn === diff.turn && d.index === diff.index && d.actual === difference(start).actual) bases.push(trial);
        }
      }
      const { dex } = validator, at = standing(diff, turns, slots), dodges = effect => effect.onModifyAccuracy;
      // Even after giving up a guaranteed hit, the attack can still
      // need its user's own accuracy modifier to miss.
      const user = at.get(want[2].slice(0, 3));
      if (user && !user.pinned) for (const ability of user.abilities) {
        if (!dex.abilities.get(ability).onSourceModifyAccuracy) continue;
        for (const base of bases) {
          if (base.sets[user.s][user.i].ability === ability) continue;
          await attempt(base, user, { ability });
          if (further()) return made;
        }
      }
      // Or the one it missed has what makes others miss (Bright Powder).
      const spread = reached(got).filter(place => place && !reached(want).includes(place)).map(place => at.get(place));
      for (const slot of new Set(spread.length ? spread : [slots.find(x => x.side === identSide(want[4] || '') && x.name === identName(want[4] || ''))])) {
        const set = slot && !slot.pinned && best.sets[slot.s][slot.i];
        if (!set) continue;
        // An ability may only change accuracy for some moves or weather.
        // Its presence doesn't settle what the holder carried.
        const item = slot.items.length && !dodges(dex.items.get(set.item)) &&
          dex.items.all().find(item => dodges(item) && canHold(validator, set, item));
        const abilities = slot.abilities.filter(ability => ability !== set.ability && dodges(dex.abilities.get(ability)));
        for (const patch of [...abilities.map(ability => ({ ability })), ...item ? [{ item: item.name }] : []]) {
          await attempt(best, slot, patch);
          if (further()) return made;
        }
      }
      return made;
    };
    // One item for each way of changing the Speed of its holder, and one that has it go behind
    // everyone of its priority whatever their Speeds (Lagging Tail). None of them prints a line.
    const pacingItems = (slot, set) => {
      const kinds = new Map();
      // Either actor can be holding a guessed Speed item. Try the
      // empty slot before introducing another effect on an earlier hit.
      if (slot.items.length && validator.dex.items.get(set.item).onModifySpe) kinds.set('', '');
      for (const item of slot.items.length ? validator.dex.items.all() : []) {
        const place = typeof item.onFractionalPriority === 'number' ? item.onFractionalPriority : undefined, handler = String(item.onModifySpe ?? place);
        if ((item.onModifySpe || place) && item.name !== set.item && !kinds.has(handler) &&
          canHold(validator, set, item)) kinds.set(handler, item.name);
      }
      // Gens 2 and 3 ask for theirs by its name where they take the Speed of an action.
      const claw = validator.dex.gen <= 3 && slot.items.length && validator.dex.items.get('quickclaw');
      if (claw && claw.name !== set.item && canHold(validator, set, claw)) kinds.set(claw.id, claw.name);
      return kinds;
    };
    // Where no Speeds put two actions in the order shown, one of the two may hold an
    // item that changes its Speed, or one that an earlier order ties them to. Such an
    // item can still need other Speeds with it.
    const tryPacers = async (model) => {
      // First an ability that only the guess gave one of the two, or a third one they were
      // placed by (Unburden): every Speed fitted since goes by that.
      const { dex } = validator, paces = ability => [dex.abilities.get(ability), dex.abilities.get(ability).condition || {}]
        .some(x => x.onModifySpe || x.onModifyPriority || x.onFractionalPriority);
      // Two that switch go by those they take the place of.
      const switching = [want, got].every(p => p[1] === 'switch') && standing(diff, turns, slots);
      const two = switching ? [want, got].map(p => switching.get(p[2].slice(0, 3))) :
        closing(diff) ? [want, got].map(p => pacedBy(p[2], diff, turns, slots)) : actors;
      const seen = new Set([...turns.slice(0, diff.turn).flat(), ...turns[diff.turn].slice(0, diff.index)]
        .filter(line => line.startsWith('|move|')).map(line => line.split('|')[2]).map(who => identSide(who) + identName(who)));
      for (const slot of slots) {
        // A replacement reveals the outgoing Speed even of one
        // knocked out before its first move.
        if (!seen.has(slot.side + slot.name) && !(switching && two.includes(slot))) continue;
        if (slot.pinned || !paces(best.sets[slot.s][slot.i].ability)) continue;
        // A different ability may announce itself before this order.
        // Another that leaves Speed alone can still fit the prefix.
        for (const ability of slot.abilities) {
          if (done()) return;
          if (paces(ability)) continue;
          const trial = await test(replace(best.sets, slot, { ability }), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          // Its other Speeds can take points a hit was fitted with, and then the order here
          // is still to be mended.
          // Losing that Speed may only restore an earlier order once
          // the other actor's guessed priority has changed as well.
          const moved = [`${slot.side}:${slot.i}:ability`];
          const paced = !further() && (await inPlace(model, { trial, moved }) ||
            !further() && await ranked(model, { trial, moved }, 1));
          const fitted = paced && !further() && await solveHits(paced.trial);
          if (fitted && !further()) await inPlace(model, { trial: fitted, moved });
          if (further()) return true;
        }
      }
      const pairs = [];
      for (const slot of new Set([...two, ...crossed])) {
        const set = slot && best.sets[slot.s][slot.i];
        // One of its abilities can change its Speed as well (Slush Rush), and says more than an
        // item that makes up for it on the other one (Iron Ball).
        for (const ability of slot && !slot.pinned ? slot.abilities : []) {
          // A copied ability can turn a Speed item on or off for its
          // new holder, even when its original holder never used one.
          if (toID(ability) === toID(set.ability)) continue;
          if (!dex.abilities.get(ability).onModifySpe && slot.working.includes(ability) === slot.working.includes(set.ability)) continue;
          const trial = !done() && await test(replace(best.sets, slot, { ability }), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          const step = { trial, moved: [`${slot.side}:${slot.i}:ability`] };
          // The outgoing Pokémon may have needed a different ability
          // to move first earlier. Refit the hits it made with that
          // ability before comparing the replacement Speeds again.
          const paced = !further() && await inPlace(model, step);
          const ordered = paced?.trial || trial;
          if (switching && !further() && readable(ordered)) {
            const fitted = await solveHits(ordered);
            if (fitted && !further()) await inPlace(model, { ...step, trial: fitted });
          }
          // The faster actor can still be behind an ability that changed
          // the other move's priority. Try the two abilities together.
          if (!further() && actors[0] === slot && actorsOf(difference(trial))[0] === slot) await ranked(model, step, 1);
          if (further()) return true;
        }
        if (!slot || slot.pinned) continue;
        for (const item of pacingItems(slot, set).values()) {
          const trial = !done() && await test(replace(best.sets, slot, { item }), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          // The right actor now goes first but its guessed equipment
          // can still prevent the flinch that stopped it in the log.
          if (await missingStop(trial)) return true;
          const moved = [`${slot.side}:${slot.i}:item`];
          const placed = !further() && await inPlace(model, { trial, moved });
          const contenders = !further() && !placed && actorsOf(difference(trial));
          // Delaying one actor can reveal a third ahead of the same
          // expected move. Try delaying that one as well.
          const third = contenders && slot === actors[1] && contenders[0] === actors[0] && contenders[1];
          if (third && third !== slot && !third.pinned) pairs.push({ trial, moved, rival: third });
          const rival = contenders && contenders.find(x => x && x !== slot);
          if (rival && !rival.pinned) pairs.push({ trial, moved, rival });
          // The other one can still be ahead by an ability that it was only guessed to have (Prankster).
          const behind = rival && !rival.pinned && dex.abilities.get(trial.sets[rival.s][rival.i].ability).onModifyPriority && await ranked(model, { trial, moved }, 1);
          if (behind && !further() && readable(behind.trial)) await solveHits(behind.trial);
          if (further()) return true;
          // Where it went ahead before this, that was then by an ability of its own (Prankster).
          for (const ability of further() || actorsOf(difference(trial))[0] !== slot ? [] : slot.abilities.filter(x => x !== set.ability && dex.abilities.get(x).onModifyPriority)) {
            const both = !done() && await test(replace(best.sets, slot, { item, ability }), best);
            if (both && better(both.score, next.score)) next = both;
            if (both && !further()) await inPlace(model, { trial: both, moved: [...moved, `${slot.side}:${slot.i}:ability`] });
          }
          // An earlier hit can have been fitted with the item this one takes the place of.
          const ordered = placed?.trial || trial;
          const fitted = !further() && readable(ordered) && await solveHits(ordered);
          if (fitted && !further()) await inPlace(model, { trial: fitted, moved });
          // Or with the ability that went with that item.
          if (fitted && !further()) await solveHolding(fitted, undefined, moved);
          if (further()) return true;
        }
      }
      // Where neither alone is enough, a team made for it can have given both such an item (Trick Room).
      // A new item can also put its holder ahead of a different rival on
      // an earlier turn. That rival could have gone first by an ability.
      for (const pair of pairs) if (await tryRival(model, pair)) return true;
      return false;
    };
    const tryRival = async (model, { trial, moved, rival }) => {
      for (const patch of [
        ...rival.abilities.filter(a => a !== trial.sets[rival.s][rival.i].ability && validator.dex.abilities.get(a).onModifySpe).map(ability => ({ ability })),
        ...Array.from(pacingItems(rival, trial.sets[rival.s][rival.i]).values(), item => ({ item })),
      ]) {
        const both = !done() && await test(replace(trial.sets, rival, patch), trial);
        if (!both) continue;
        if (better(both.score, next.score)) next = both;
        const step = { trial: both, moved: [...moved, `${rival.side}:${rival.i}:${patch.ability ? 'ability' : 'item'}`] };
        const paced = further() || readable(both) ? step : await inPlace(model, step);
        const fitted = !further() && paced && readable(paced.trial) && await solveHits(paced.trial);
        if (fitted && !further()) await inPlace(model, { trial: fitted, moved: step.moved });
        if (further()) return true;
      }
      return false;
    };
    // One that went ahead only in the trial, and never acted this turn, was dragged
    // out or knocked out first, or flinched. It had chosen something that comes later than every
    // move it is known by, and than the action shown here. Confusion
    // or waking can give away that early action before the move line.
    const tryLater = async (model, base = best) => {
      const d = difference(base), [want, got] = [d.expected, d.actual].map(line => String(line).split('|')), actors = actorsOf(d);
      const slot = actors[1], { dex } = validator;
      // One that was asleep shows what it chose in the next line, if at all (Sleep Talk).
      const after = turns[d.turn]?.[d.index + 1] || '', shown = want[1] === 'move' ? want[3] : after.startsWith(`|move|${want[2]}|`) && after.split('|')[3];
      // A powered status move names its base move in the animation.
      // Its priority still limits the choice that had to go later.
      const baseMove = want[1] === '-zpower' && tagsOf(after).anim;
      const last = shown && dex.moves.get(baseMove && shown === 'Z-' + baseMove ? baseMove : shown);
      const set = slot && base.sets[slot.s][slot.i], optional = set?.boxes?.standIns || [];
      // An Encore before it acts puts another move in the place of the one it had chosen.
      const its = turns[d.turn]?.slice(0, turns[d.turn].findIndex((line, k) => k >= d.index && line.startsWith(`|move|${got[2]}|`)) + 1), encored = its?.includes(`|-start|${got[2]}|Encore`);
      // A check before execution can open the trial action before the move itself.
      if ((shown ? !last.exists : want[1] !== 'cant') || !opensMoveAct(d.actual) || !set || slot.pinned ||
        !encored && turns[d.turn].slice(d.index).map(line => line.split('|')).some(p => p[2] === got[2] && (p[1] === 'move' || p[1] === 'cant' && p[4]))) return false;
      const required = set.moves.filter(m => !optional.includes(m)), kinds = new Map();
      // An exchange can raise the queued move's priority after
      // the request. Ask with the ability it received as well.
      const source = shownBy(copiedFrom(turns[d.turn].slice(0, d.index), null, got[2]));
      const acting = source && source !== slot ? base.sets[source.s][source.i] : set;
      const place = (move, x = acting) => placeOf(move, x);
      // A nominally slower choice can be disabled. Use the priorities
      // Showdown gave the moves available at this request.
      const actor = `${slot.side}:${identSlot(got[2])}`;
      const requestOf = trial => trial.built.variantsTried?.hidden.find(p => p.key === actor);
      const { lowest, disabled, prio } = requestOf(base) || {};
      if (lowest == null) return false;
      // A stopped choice can hide the move entirely. Only ask an
      // ability about priority when it has a move to inspect.
      const latest = last ? Math.max(last.priority, actors[0] ? place(last, base.sets[actors[0].s][actors[0].i]) : 0) : 0;
      // A disabled move can have a powered alternative. A knockout
      // before it acts hides both the choice and the crystal.
      if (slot.items.length && lowest > latest && disabled?.length) {
        for (const id of disabled) {
          if (place(dex.moves.get(id)) > latest) continue;
          for (const { item } of zMoveOptions(formatid, set.species, null, id)) {
            if (item === set.item || !canHold(validator, set, dex.items.get(item))) continue;
            const trial = !done() && await test(replace(base.sets, slot, { item }), base);
            if (!trial) continue;
            if (better(trial.score, next.score)) next = trial;
            if (further()) return true;
            // A powered choice can restore the priority bracket but
            // still go first. Refit the order with the crystal held.
            if (requestOf(trial)?.lowest <= latest) {
              await inPlace(model, { trial, moved: [`${slot.side}:${slot.i}:item`] });
              if (further()) return true;
              break;
            }
          }
        }
      }
      // Removing every unusable filler still leaves an empty move slot.
      if (required.length >= 4) return false;
      // A move that inspected this choice can rule out the slowest
      // option. Try alternatives below the priority that got this far.
      const checked = prio > lowest && turns[d.turn].slice(0, d.index).some(line => {
        const [, kind, , move, to] = line.split('|');
        return kind === 'move' && to === got[2] && /\.queue\.willMove\(/.test(String(dex.moves.get(move).onTry));
      });
      const raised = acting !== set && got[1] === 'move' ? place(dex.moves.get(got[3])) : -Infinity;
      const earlier = Math.max(checked ? prio : lowest, raised);
      for (const id of replayMovePool(dex, formatid, dex.species.get(set.species).id)) {
        const move = dex.moves.get(id), key = `${place(move)} ${move.category === 'Status'}`;
        if (place(move) < earlier && place(move) <= latest && !kinds.has(key) && !set.moves.includes(move.name)) kinds.set(key, move);
      }
      for (const move of [...kinds.values()].sort((a, b) => Math.abs(place(a)) - Math.abs(place(b)))) {
        const moves = [...required, ...optional.slice(0, 3 - required.length), move.name];
        // What it is only guessed to hold can keep it from choosing that (Assault Vest).
        for (const item of slot.items.length && set.item ? [set.item, ''] : [set.item]) {
          const trial = !done() && await test(replace(base.sets, slot, { moves, item }), base);
          if (!trial) break;
          // A lower priority can put the stopped actor behind a third
          // Pokémon too. Try the original priority with other Speeds.
          if (trial.score[0] === d.turn && trial.score[1] > d.index && actorsOf(difference(trial))[0] === slot) {
            const step = { trial: base, moved: [] }, rival = actors[0];
            await inPlace(model, step);
            if (!further() && rival && !rival.pinned) await tryRival(model, { ...step, rival });
          }
          if (better(trial.score, next.score)) next = trial;
          const moved = [`${slot.side}:${slot.i}:swap`, ...(item === set.item ? [] : [`${slot.side}:${slot.i}:item`])];
          if (!further()) await inPlace(model, { trial, moved });
          if (further()) return true;
          if (requestOf(trial)?.lowest <= place(move)) break;
        }
      }
      return false;
    };
    // Or it had to go ahead: a Choice item that it was only guessed to hold left it nothing
    // but the move it had used before. Without that item its hits can need another one.
    const tryUnlocked = async (base = best) => {
      const diff = difference(base), got = String(diff.actual).split('|');
      // A lock on a prior choice can let the target switch
      // before the attacker has a chance to intercept it.
      if (got[1] === 'switch' && diff.expected?.startsWith('|-activate|')) {
        const name = diff.expected.split('|')[3]?.replace(/^move: /, '');
        const hit = turns[diff.turn].slice(diff.index + 1).find(l => l.startsWith('|move|'))?.split('|');
        const by = hit && hit[3] === name && validator.dex.moves.get(name).beforeTurnCallback && shownBy(hit[2]);
        return releaseLock(base, by);
      }
      // A choice can announce itself on the departing target before
      // its user is stopped. Try releasing the opposing user's lock.
      const triggered = got[1] === '-activate' && diff.expected?.startsWith('|switch|');
      const move = got[1] === 'move' ? got[3] : (triggered || got[1] === '-singleturn') && got[3]?.replace(/^move: /, '');
      if (!move || triggered && !validator.dex.moves.get(move).beforeTurnCallback) return false;
      const who = triggered ? turns[diff.turn].slice(diff.index + 1).find(line =>
        line.startsWith('|cant|') && identSide(line.split('|')[2]) !== identSide(got[2]))?.split('|')[2] : got[2];
      if (!who) return false;
      const slot = actorsOf(diff)[1] || shownBy(who);
      const before = [...turns.slice(0, diff.turn).flat(), ...turns[diff.turn].slice(0, diff.index)]
        .findLast(line => /^\|(?:move|switch|drag)\|/.test(line) && line.split('|')[2] === who);
      // A second move called while locked can fail in the trial.
      // Undo the lock and repair the order its item had maintained.
      const blocked = before?.startsWith('|move|') && failedOnlyIn(got, String(diff.expected).split('|'));
      if (!blocked && before?.split('|')[3] !== move) return false;
      return releaseLock(base, slot, blocked);
    };
    const releaseLock = async (base, slot, blocked = false) => {
      if (!slot || slot.pinned || !slot.items.length || !validator.dex.items.get(base.sets[slot.s][slot.i].item).isChoice) return false;
      const diff = difference(base);
      const trial = !done() && await test(replace(base.sets, slot, { item: '' }), base);
      if (!trial) return false;
      if (better(trial.score, next.score)) next = trial;
      const moved = [`${slot.side}:${slot.i}:item`];
      if (further()) return true;
      // Either partner can be locked into a move ahead of the same
      // knockout. Each retry frees one more choice.
      const other = difference(trial);
      if (other.turn === diff.turn && other.index === diff.index && other.actual !== diff.actual &&
        await tryUnlocked(trial)) return true;
      if (blocked || arriving(other)) await placed({ trial, moved });
      const fitted = !further() && readable(trial) && await solveHits(trial), step = fitted && { trial: fitted, moved };
      // With other moves to choose from it can have been the slower one.
      if (step && !further() && !readable(fitted)) await placed(step);
      // What it held can still have made its hits larger.
      if (!further() && fitted) await solveHolding(fitted);
      return further();
    };
    // A boost can go to the best stat of the one it is for, and name it
    // (Protosynthesis, Beast Boost). At a cap the trial can omit both
    // the ability and its boost. Read the wanted stat from the following
    // line and the missing one from Showdown's comparison.
    const boostAfter = want[1] === '-ability' && want[4] === 'boost' && turns[diff.turn]?.[diff.index + 1];
    const missingBoost = boostAfter && boostAfter.startsWith(`|-boost|${want[2]}|`) && boostAfter.split('|')[3];
    const tryBest = async () => {
      const { dex } = validator;
      if (!missingBoost && !sameButStat(diff)) return [];
      const stat = missingBoost || NAMED_STAT.exec(diff.expected)?.[1];
      if (!STAT_IDS.includes(stat)) return [];
      let now = missingBoost ? undefined : NAMED_STAT.exec(diff.actual)?.[1];
      const slot = slots.find(x => x.side === identSide(want[2]) && x.name === identName(want[2]));
      const patches = new Map();
      // Ask the comparison that made the announcement. A prior drop
      // can make an otherwise unattainable stat the best. Lower only
      // the competitors Showdown still names, one at a time.
      if (slot && !slot.pinned) await playedAgain(best, diff.turn, b => {
        const side = b.sides[slot.s], mon = side.pokemon.find(p => p.set === side.team[slot.i]);
        if (!mon) return;
        const { getBestStat } = mon;
        mon.getBestStat = function (unboosted, unmodified) {
          const top = getBestStat.apply(this, arguments);
          if (b.turn !== diff.turn || !unmodified || this.transformed || top === stat) return top;
          now ??= top;
          if (top !== now) return top;
          const set = best.sets[slot.s][slot.i], probe = Object.create(this);
          // A Speed tie on an earlier turn may still require the
          // nature's increase, but the wanted stat can lose its drop.
          const currentNature = dex.natures.get(set.nature);
          const natures = options.sets[slot.s][slot.i].nature ? [set.nature] :
            [set.nature, ...dex.natures.all().filter(n => n.plus === stat ||
              currentNature.minus === stat && n.plus === 'spe' && n.minus !== stat).map(n => n.name)];
          const ask = () => getBestStat.call(probe, unboosted, unmodified);
          // A previous order can have left the announced stat
          // below what even full investment can rescue.
          const current = this.set.ivs[stat];
          const high = training.evs && current < training.ivCap ? training.ivsOf(set, stat).at(-1) : current;
          const values = high > current ? [current, high] : [current];
          for (const targetIV of values) for (const nature of natures) for (const part of [0, 1, 2, 3, 4]) {
            for (const rest of [set.evs, { ...set.evs, [now]: 0 }]) {
              const amount = Math.max(rest[stat], Math.round(training.cap * part / 4));
              // Preserve the earlier order when lowering Speed. Otherwise
              // keep the maximum used for earlier damage and recoveries.
              const evs = invest(rest, stat, amount, training.budget, now, now === 'spe' ? now : 'hp');
              const patch = { nature, evs }, next = { ...this.set, ...patch, ivs: { ...this.set.ivs, [stat]: targetIV } };
              probe.storedStats = b.spreadModify(this.species.baseStats, next);
              const lowered = new Map();
              let rival = ask();
              while (training.evs && rival !== stat && !lowered.has(rival)) {
                lowered.set(rival, evs[rival]);
                next.ivs[rival] = training.ivsOf(set, rival)[0];
                evs[rival] = 0;
                probe.storedStats[rival] = b.statModify(this.species.baseStats, next, rival);
                rival = ask();
              }
              if (rival !== stat) continue;
              // Keep as much of each IV and investment as the
              // comparison permits. Earlier hits can depend on both.
              let changed = Number(targetIV !== current);
              for (const [s, spent] of lowered) {
                for (const iv of training.ivsOf(set, s).toReversed()) {
                  if (iv > this.set.ivs[s]) continue;
                  next.ivs[s] = iv;
                  probe.storedStats[s] = b.statModify(this.species.baseStats, next, s);
                  if (ask() === stat) break;
                }
                if (next.ivs[s] !== this.set.ivs[s]) changed++;
                let low = 0, high = spent;
                while (low < high) {
                  evs[s] = Math.ceil((low + high) / 2);
                  probe.storedStats[s] = b.statModify(this.species.baseStats, next, s);
                  if (ask() === stat) low = evs[s];
                  else high = evs[s] - 1;
                }
                evs[s] = low;
                probe.storedStats[s] = b.statModify(this.species.baseStats, next, s);
              }
              if (changed) patch.ivs = next.ivs;
              const cost = STAT_IDS.reduce((sum, s) => sum + Math.abs(evs[s] - set.evs[s]), 0) / training.cap +
                Number(nature !== set.nature) + 2 * changed;
              // When no spread keeps Speed exactly, a small drop
              // can still preserve the order of earlier moves.
              const speedChange = now === 'spe' ? Math.abs(probe.storedStats.spe - this.storedStats.spe) : 0;
              patches.set(JSON.stringify(patch), { patch, cost, speedChange });
            }
          }
          return top;
        };
      });
      if (!patches.size) {
        if (missingBoost) return [];
        // What another ability compared may be the stats of the one it faces.
        const fitted = await solveHits();
        if (fitted && !further()) await solveSwapped(fitted);
        return [];
      }
      const made = [];
      let raced = 0;
      for (const { patch, speedChange } of [...patches.values()].sort((a, b) => a.speedChange - b.speedChange || a.cost - b.cost).slice(0, 16)) {
        const trial = !done() && await test(replace(best.sets, slot, patch), best);
        if (!trial) continue;
        if (better(trial.score, next.score)) next = trial;
        if (further()) return [];
        // The new spread can reverse an earlier comparison of both
        // partners. Fit it again with this spread as the starting point.
        if (behind(trial) && sameButStat(difference(trial))) {
          await solveHits(trial, [[false, true]]);
          if (further()) return [];
        }
        // Giving up Speed can expose a partner's guessed equipment
        // before this boost. Keep the spread while changing that guess.
        const d = difference(trial);
        const earlier = d.turn === diff.turn && d.index < diff.index && d.actual?.startsWith('|-');
        if (now === 'spe' && earlier && !isLater(d) && await tryAnnouncement(trial)) return [];
        // A field change can activate both abilities just as an entrance
        // can. Keep the new spread and try moving the other participant.
        if ((diff.turn === 0 || arriving(d) || earlier && isLater(d) || speedChange && opensMoveAct(d.expected)) &&
            await tryOrder(trial, false, [slot])) return [];
        const step = { trial, moved: [`${slot.side}:${slot.i}:${stat}`] };
        if (readable(trial)) {
          // Keep the new attack and its Speed tie while asking if
          // more HP and a different defence restore the earlier hit.
          if (now === 'spe' && !speedChange && behind(trial) && d.expected?.startsWith('|-damage|')) {
            const target = shownBy(d.expected.split('|')[2]);
            if (target && target !== slot && !target.pinned && !target.max) {
              const model = new Battle({ formatid });
              try {
                const maxima = new Map([[target, training.cap]]);
                await refitEquipment(model, best, withEquipment(best, [slot], patch), { only: target, maxima, steps: 3800 });
              } finally { model.destroy(); }
              if (further()) return [];
            }
          }
          // A spread that wins the comparison can lose an earlier hit.
          // Refit both together from the last trial that saw the comparison.
          if (!made.length && behind(trial) && d.expected?.startsWith('|-damage|')) {
            await solveSwapped(best);
            if (further()) return [];
          }
          made.push(step);
        }
        // Giving up Speed can reverse the order of two entrances
        // before the best stat is announced.
        if (now === 'spe' && arriving(d)) {
          await placed(step);
          if (further()) return [];
        }
        // Raising Speed can overtake a rival that acted first. Drop
        // a guessed Speed item even if the rival's set is known.
        if (stat !== 'spe' || raced >= 2) continue;
        // An earlier shared field effect can be the only comparison
        // this Speed reverses. Try the rival's equipment there too.
        const end = closing(d) && shownBy(d.actual.split('|')[2]) === slot;
        if (!end && paceOf(trial, slot) !== 'early') continue;
        raced++;
        if (slot.items.length && dex.items.get(trial.sets[slot.s][slot.i].item).onModifySpe) {
          const freed = !done() && await test(replace(trial.sets, slot, { item: '' }), trial);
          if (freed && better(freed.score, next.score)) next = freed;
          // The order can now be right but the new nature changed an
          // earlier hit. Refit it without giving up the nature again.
          if (freed && !further() && readable(freed)) await solveHits(freed, [[false, true], [true, true]], slot);
          if (further()) return [];
        }
        const rival = end ? shownBy(d.expected.split('|')[2]) : mover(d.expected, d);
        if (!rival || rival.pinned) continue;
        const model = new Battle({ formatid });
        try { if (await tryRival(model, { ...step, rival })) return []; }
        finally { model.destroy(); }
      }
      // The hits and the order it moved in can need others to change along with it.
      if (!further()) {
        await solveHits();
        await solvePaceItems();
      }
      if (further()) return [];
      return made.sort((a, b) => better(a.trial.score, b.trial.score) ? -1 : 1).slice(0, 8);
    };
    // An ability that lets its holder go ahead (Prankster) can put it before one that has the same,
    // and that one before a third. So each of the two at the next such place gets it, or loses it.
    const ranked = async (model, { trial: base, moved }, depth = 3) => {
      const goesAhead = ability => validator.dex.abilities.get(ability).onModifyPriority, [first, second] = actorsOf(difference(base));
      const made = [];
      for (const [slot, want] of [[first, true], [second, false]]) {
        const set = slot && !slot.pinned && base.sets[slot.s][slot.i], id = slot && `${slot.side}:${slot.i}`;
        const ability = set && Boolean(goesAhead(set.ability)) !== want && !moved.some(x => x.startsWith(`${id}:`)) && slot.abilities.find(x => Boolean(goesAhead(x)) === want);
        const trial = ability && !done() && await test(replace(base.sets, slot, { ability }), base);
        if (!trial) continue;
        if (better(trial.score, next.score)) next = trial;
        if (further()) return;
        const step = { trial, moved: [...moved, `${id}:swap`] };
        if (readable(trial)) return step;
        const paced = await inPlace(model, step);
        if (further() || paced) return paced;
        made.push(step);
      }
      for (const step of depth > 1 ? made : []) {
        const kept = await ranked(model, step, depth - 1);
        if (further() || kept) return kept;
      }
    };
    // Another ability, or another variant of a move, can be what this line needs
    // and still undo the hits its holder was fitted to before it. Each of those
    // is a place for the chain to start.
    const swaps = async (model, actors = null) => {
      const made = [];
      for (const slot of actors || relevant.filter(x => !x.pinned)) {
        const set = best.sets[slot.s][slot.i], moved = [`${slot.side}:${slot.i}:swap`];
        const abilities = slot.abilities.filter(a => toID(a) !== toID(set.ability));
        const patches = abilities.map(ability => ({ ability }));
        // A guessed item can send its user last as soon as it loses
        // priority. Retry without both guesses to keep an earlier order.
        const { dex } = validator;
        if (slot.items.includes('') && dex.items.get(set.item).onFractionalPriority && dex.abilities.get(set.ability).onModifyPriority) {
          for (const ability of abilities) if (!dex.abilities.get(ability).onModifyPriority) patches.push({ ability, item: '' });
        }
        if (!actors) patches.push(...typed(slot), ...unseen(slot));
        for (const patch of patches) {
          if (done()) return [];
          const trial = await test(replace(best.sets, slot, patch), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          if (further()) return [];
          if (readable(trial) && better(best.score, trial.score)) made.push({ trial, moved });
          noteTurned(slot, trial, patch);
          if (patch.ability && await keptAway(slot, trial)) return [];
          const paced = patch.ability && (await inPlace(model, { trial, moved }) ||
            !further() && validator.dex.abilities.get(patch.ability).onModifyPriority && await ranked(model, { trial, moved }));
          if (further()) return [];
          if (paced) made.push(paced);
        }
      }
      return made.sort((a, b) => better(a.trial.score, b.trial.score) ? -1 : better(b.trial.score, a.trial.score) ? 1 : 0).slice(0, 12);
    };
    // An ability and an item can both be wrong at one line, and so can two
    // abilities, or either with the order of the next two moves. A change that
    // puts something else there, and still not what was shown, may have mended one.
    const together = async (model, abilities = false) => {
      const seenThere = new Set();
      for (const { slot, trial, patch } of actors.length ? [] : turned) {
        const fields = Object.keys(patch).join(), other = difference(trial);
        if (!(abilities ? ['ability'] : ['item', 'ability']).includes(fields) || seenThere.has(other.actual) || seenThere.size >= 4) continue;
        seenThere.add(other.actual);
        await inPlace(model, { trial, moved: [`${slot.side}:${slot.i}:swap`] });
        if (further()) return true;
        const limit = trials() + 24;
        for (const partner of focus(other, turns, slots, trial.built.rawLog).filter(x => !x.pinned)) {
          for (const change of [...partner.abilities.map(ability => ({ ability })), ...abilities ? [] : partner.items.map(item => ({ item }))]) {
            if (trials() >= limit) break;
            if (partner === slot && change[fields] !== undefined) continue;
            if (await tryChange(partner, change, trial)) return true;
          }
        }
      }
      return false;
    };
    // An effect only the trial has, a hit's secondary one too, can be one an item
    // keeps away. Showdown asked about that item just before it, and the holder
    // may have been given another for an earlier hit.
    const spared = async model => {
      const made = [], { from } = tagsOf(String(diff.actual));
      const slot = slots.find(x => x.side === identSide(got[2]) && x.name === identName(got[2]));
      if (!from && !possibleSecondary(got) || /^(item|ability): /.test(from) ||
        !slot?.items.length || got[1] === want[1] && got[2] === want[2]) return made;
      reads ??= await inspectStats(best);
      const asked = [...reads.equipment.get(`${slot.side}:${slot.i}`) || []].sort((a, b) => b[0] - a[0])[0]?.[1];
      const set = best.sets[slot.s][slot.i], held = set.item;
      const items = asked ? slot.items.filter(item => effectMatchesLooked(validator.dex, 'item', item, asked)) : [];
      const named = namedItems(set, asked);
      for (const item of new Set([...named, ...items, ...slot.extraItems(asked && new Map([[0, asked]]))].slice(0, 10))) {
        const trial = item !== held && !done() && await test(replace(best.sets, slot, { item }), best);
        if (!trial) continue;
        if (better(trial.score, next.score)) next = trial;
        if (further()) return [];
        const step = { trial, moved: [`${slot.side}:${slot.i}:item`] };
        const kept = readable(trial) ? step : await inPlace(model, step);
        if (further()) return [];
        if (kept) made.push(kept);
        // Kept away, it can uncover an ability that the holder doesn't have either.
        else if (level(trial.score, best.score) && difference(trial).actual !== diff.actual &&
          await tryAnnouncement(trial, new Set(step.moved), made)) return [];
      }
      return made;
    };
    // Several lead effects may be absent from the log. Removing only
    // the first can expose a different holder's announcement on exactly
    // the same line. Follow that line while it names a new hidden slot.
    let announcements = 0;
    const uncovered = new Set([diff.actual]);
    const tryAnnouncement = async (base, changed = new Set(), undone = []) => {
      const d = difference(base);
      const actual = d.actual || '';
      const [, kind, who, name] = actual.split('|');
      const tags = tagsOf(actual);
      // A different ability or protection from hazards can expose
      // the right announcement, now naming a guessed move instead.
      if (base !== best && kind === '-activate' && actual !== diff.actual &&
          tags.of && d.expected?.startsWith(`|-activate|${who}|${name}|`) && await tryForeseen(base, best)) return true;
      const effect = kind === '-activate' ? name : tags.from;
      // A copy names the acquired ability first. The copier's own
      // ability is the one to retry if the announcement is absent.
      const ability = /^ability: (.+)$/.exec(effect)?.[1] || (kind === '-ability' && name);
      const item = ['-item', '-enditem'].includes(kind) ? name : /^item: (.+)$/.exec(effect)?.[1];
      // A field effect that ended too early, or lasted too long: the item that
      // makes it last is on whoever set it, who may have left since. It can
      // also wait behind an announcement.
      if (!ability && !item) {
        // Silencing one entrant can expose an effect another avoided.
        // Try the items Showdown checked on the new recipient.
        const recipient = changed.size && ['-activate', '-damage'].includes(kind) && shownBy(who);
        if (recipient && recipient.items.length && !changed.has(`${recipient.side}:${recipient.i}:item`)) {
          for (const item of await askedByName(base, recipient)) {
            if (await tryChange(recipient, { item }, base)) return true;
          }
        }
        const ended = [d.expected, d.actual].some(l => /^\|-(?:weather\|none|fieldend|sideend)\b/.test(l));
        // So can a partial trap (Grip Claw).
        const freed = [d.expected, d.actual].some(l => /^\|-end\|.*\|\[partiallytrapped\]/.test(l));
        if (!freed && (!changed.size && !ended || /p[12][a-d]: /.test(d.expected + d.actual))) return false;
        const { questions } = await inspectStats(base);
        const asked = new Map();
        for (const slot of slots) {
          const set = base.sets[slot.s][slot.i], checked = questions.get(`${slot.side}:${slot.i}`);
          // Even a confirmed extender can be disabled by a guessed ability.
          if (!slot.pinned && checked?.has(toID(set.item)) && slot.working.length && !slot.working.includes(set.ability) &&
              await tryChange(slot, { ability: slot.working[0] }, base)) return true;
          if (!slot.items.length || changed.has(`${slot.side}:${slot.i}:item`)) continue;
          for (const id of checked || []) asked.set(id, [...asked.get(id) || [], slot]);
        }
        // Showdown asks everyone about some items, and only whoever set the
        // effect about the one that makes it last.
        for (const [id, holders] of [...asked].sort((a, b) => a[1].length - b[1].length)) {
          for (const slot of holders) {
            if (announcements >= 16 || done()) return false;
            const held = toID(base.sets[slot.s][slot.i].item) === id;
            const trial = await test(replace(base.sets, slot, { item: held ? '' : validator.dex.items.get(id).name }), base);
            if (!trial) continue;
            announcements++;
            if (better(trial.score, next.score)) next = trial;
            if (further()) return true;
            const moved = `${slot.side}:${slot.i}:item`, other = difference(trial);
            // The field need not last longer, but an earlier hit
            // may still require that its user held something.
            if (held && readable(trial) && await occupy(trial, slot)) return true;
            // The item it replaces can have kept its holder slow (Iron Ball), so that only other Speeds go with this one.
            const step = readable(trial) ? { trial, moved: [moved] } : await placed({ trial, moved: [moved] });
            if (further()) return true;
            if (step) undone.push(step);
            // Another effect can end there as well, by an item of its own.
            if (other.turn === d.turn && other.index === d.index && other.actual !== actual &&
              await tryAnnouncement(trial, new Set([...changed, moved]), undone)) return true;
          }
        }
        return false;
      }
      const field = ability ? 'ability' : 'item';
      const gave = shownBy(item && tags.of);
      // An ability can announce someone else's item. If the ability
      // itself was seen, try an empty slot on the named holder.
      if (kind === '-item' && ability && gave && who !== tags.of && !gave.abilities.length) {
        const owner = shownBy(who);
        if (owner?.items.length && !owner.pinned && toID(base.sets[owner.s][owner.i].item) === toID(item) &&
            await tryChange(owner, { item: '' }, base)) return true;
      }
      // What an item did to another one names its holder last (Rocky Helmet).
      const holder = ability && kind !== '-ability' || gave && toID(base.sets[gave.s][gave.i].item) === toID(item) ? tags.of || who : who;
      const slot = shownBy(ability ? copiedFrom(base.built.rawLog, d, holder) : holder);
      if (!slot || changed.has(`${slot.side}:${slot.i}:${field}`)) return false;
      const current = base.sets[slot.s][slot.i];
      if (toID(current[field]) !== toID(ability || item)) return false;
      const offered = ability ? slot.abilities : slot.items;
      if (!offered.length) return false;
      const others = list => [...new Set(list)].filter(value => toID(value) !== toID(current[field]));
      let choices = others(ability ? offered : ['', ...offered]), weighed = Boolean(ability);
      while (choices.length) {
        const [value] = choices;
        choices = choices.filter(x => x !== value);
        if (announcements >= 16 || done()) return false;
        // With all of them known by now, the last one still tells how the hit it was given for misses.
        const sets = replace(base.sets, slot, { [field]: value });
        const trial = await test(sets, base) || !weighed && !choices.length && await test(sets, base, 'again');
        if (!trial) continue;
        announcements++;
        if (better(trial.score, next.score)) { next = trial; return true; }
        const other = difference(trial), step = { trial, moved: [`${slot.side}:${slot.i}:${field}`] };
        // Removing the item can let its holder take one earlier.
        // Keep the slot occupied without adding a new effect, even
        // when a second holder would announce at this same line.
        if (item && !value && other.actual?.startsWith('|-item|') && shownBy(other.actual.split('|')[2]) === slot) {
          const plain = plainItem(current);
          if (plain) choices = others([plain, ...choices]);
        }
        if (readable(trial)) undone.push(step);
        // A guessed item can hide the order of two real effects.
        // Keep the empty slot while placing them or an earlier move.
        else if (actorsOf(other).length || !value && closing(other)) {
          if (base === best && level(base.score, trial.score) && other.expected.startsWith('|cant|') &&
              await tryOrder(trial)) return true;
          const earlier = await placed(step);
          if (further()) return true;
          if (earlier) undone.push(earlier);
        }
        // Restoring an ability that checks opposing moves can block
        // a move that only had priority under our guessed ability.
        if (ability && validator.dex.abilities.get(value).onFoeTryMove) {
          const [got, want] = [other.actual, other.expected].map(line => String(line).split('|'));
          const by = failedOnlyIn(got, want) && shownBy(want[2]);
          if (by && !by.pinned && validator.dex.abilities.get(trial.sets[by.s][by.i].ability).onModifyPriority) {
            for (const ability of by.abilities) {
              if (ability !== trial.sets[by.s][by.i].ability && await tryChange(by, { ability }, trial)) return true;
            }
          }
        }
        // The ability can have spared its holder something before (Inner Focus), which an item did.
        if (ability && better(base.score, trial.score)) {
          if (await trySparing(trial, [], base)) return true;
          // Restoring the ability can expose an earlier contact.
          // Refit the move user's hits with the longer trial's dice.
          if (base === best && validator.dex.abilities.get(value).onDamagingHit && await tryModified(trial, base)) return true;
        }
        // The hit the item was given for: others that make it larger or smaller
        // the same way come before the usual ones.
        const hit = !weighed && missedHit(trial, other, turns, slots);
        if (hit) {
          weighed = true;
          const { readings, equipment } = await statHints(trial, slots, channel, hit.diff || other, false);
          const read = readings(hit.target).find(({ by }) => by === slot);
          if (read) {
            const items = askedItems(slot, equipment.get(`${slot.side}:${slot.i}`)?.get(read.at));
            choices = others([...(await itemsFor(trial, read, hit, (hit.diff || other).turn, items)).slice(0, 8), ...choices]);
          }
        }
        // It can also speak of a move only guessed for a foe (Anticipation).
        if (ability && identName(String(other.actual).split('|')[2] || '') === slot.name && await tryForeseen(trial, base)) return true;
        if (other.turn !== diff.turn || other.index !== diff.index || other.actual === actual) continue;
        if (base === best) noteTurned(slot, trial, { [field]: value });
        // Removing the announcement can expose another entrant's hazard on the same line.
        if (base === best && ability && level(trial.score, best.score) && await trySparing(trial)) return true;
        if (await tryAnnouncement(trial, new Set([...changed, `${slot.side}:${slot.i}:${field}`]), undone)) return true;
        // Or a move that nothing showed, which now comes too soon.
        if (base === best && actorsOf(other).length) {
          const model = new Battle({ formatid });
          try {
            if (await tryLater(model, trial)) return true;
            // With the entrance silent, another guessed ability can
            // still put the wrong move first at the same line.
            await ranked(model, step, 1);
            if (further()) return true;
            // The silent entrant can expose an order that needs
            // another actor to give up its guessed Speed item.
            if (ability) for (const rival of actorsOf(other)) {
              if (rival?.items.length && validator.dex.items.get(trial.sets[rival.s][rival.i].item).onModifySpe &&
                  await tryRival(model, { ...step, rival })) return true;
            }
            // Taking off a guessed item can expose a wrong order at the
            // very same line. Try the empty slot with the right Speed
            // before a different item locks its holder into this move.
            if (!value) {
              await inPlace(model, { trial, moved: [`${slot.side}:${slot.i}:swap`] });
              if (further()) return true;
            }
          } finally { model.destroy(); }
        }
        // The announced item can prevent a different effect from asking
        // about equipment. Consult the questions from the empty slot too.
        if (!ability && !value) {
          const { equipment } = await inspectStats(trial);
          const looked = equipment.get(`${slot.side}:${slot.i}`);
          for (const events of looked?.values() || []) {
            for (const event of events) {
              if (!event.startsWith('#item:')) continue;
              const candidate = validator.dex.items.get(event.slice(6));
              if (candidate.exists) choices = others([...choices, candidate.name]);
            }
          }
        }
      }
      return false;
    };
    let reads;
    const tryStats = async () => {
      reads ??= await inspectStats(best);
      for (const { slot, stat } of reads.hints) {
        const current = best.sets[slot.s][slot.i];
        const fixed = options.sets[slot.s][slot.i].nature;
        const ends = guided || stat === 'hp' ? [] : extremes(slot, current, stat, validator.dex, fixed, training);
        for (const patch of [...neighbours(current, stat, validator.dex, fixed, training), ...ends]) {
          if (await tryChange(slot, patch)) return true;
        }
      }
      return false;
    };
    // One can struggle with moves to spare because a foe knows them as well and sealed them
    // (Imprison): the move it was held to (Encore), or all of them.
    const trySealed = async () => {
      const names = (line, { side, name }) => identSide(line.split('|')[2]) === side && identName(line.split('|')[2]) === name;
      const rest = (turns[diff.turn] || []).slice(Math.max(0, diff.index)), before = turns.slice(0, diff.turn).flat();
      const forced = rest.filter(line => /^\|move\|[^|]*\|Struggle\|/.test(line));
      // A transformation can leave the user with a guessed move from
      // the copied set even after that opponent has left the field.
      for (const line of forced) {
        const source = pacedBy(line.split('|')[2], diff, turns, slots);
        if (!source || source.pinned || names(line, source)) continue;
        const moves = withoutFillers(best.sets[source.s][source.i]);
        if (moves && await tryChange(source, { moves })) return true;
      }
      // A called move can report that it ran out of PP while the
      // caller still has some. Revisit earlier opponents in that case too.
      const empty = want[1] === 'cant' && want[3] === 'nopp';
      const struggled = empty ? shownBy(want[2]) : slots.find(x => forced.some(line => names(line, x)));
      if (!struggled) return false;
      // A legal alternative may have played instead of a refusal.
      if (want[1] === 'move' && want[3] === 'Struggle' && got[1] === 'move' && got[2] === want[2] &&
          got[3] !== want[3] && !struggled.pinned && await tryLocked(struggled)) return true;
      const shown = ({ s, i }) => { const { moves, boxes } = best.sets[s][i]; return moves.filter(move => !boxes?.standIns?.includes(move)); };
      const last = before.findLast(line => line.startsWith('|move|') && names(line, struggled))?.split('|')[3];
      const { dex } = validator;
      for (const foe of slots.filter(x => x.side !== struggled.side && !x.pinned)) {
        // A previous opponent can have taken extra PP. The user
        // may also have been locked into that move by an unseen item.
        for (const ability of foe.abilities) {
          if (!dex.abilities.get(ability).onDeductPP || ability === best.sets[foe.s][foe.i].ability ||
              !before.some(line => /^\|(?:switch|drag)\|/.test(line) && names(line, foe))) continue;
          if (await tryChange(foe, { ability })) return true;
          if (empty || struggled.pinned || !struggled.items.length) continue;
          const set = best.sets[struggled.s][struggled.i];
          for (const item of dex.items.all()) {
            if (item.isChoice && item.name !== set.item && canHold(validator, set, item) &&
                await tryChange(struggled, { item: item.name }, best, { slot: foe, patch: { ability } })) return true;
          }
        }
        if (empty) continue;
        const told = before.findLast(line => /^\|(?:switch|drag)\||^\|-start\|[^|]*\|(?:move: )?Imprison$/.test(line) && names(line, foe));
        if (!told?.startsWith('|-start|')) continue;
        for (const sealed of [[last], shown(struggled)]) {
          const moves = [...new Set([...shown(foe), ...sealed.filter(Boolean)])];
          if (moves.length <= 4 && moves.length > shown(foe).length && await tryChange(foe, { moves })) return true;
        }
      }
      if (empty) return false;
      // Or an item bars all it knows (Assault Vest), or a foe did (Taunt), where it was only guessed to know another.
      const own = shown(struggled), { species, item: held } = best.sets[struggled.s][struggled.i];
      const pool = struggled.pinned ? [] : [...replayMovePool(validator.dex, formatid, validator.dex.species.get(species).id)].map(id => validator.dex.moves.get(id).name);
      for (const { item, moves: barred } of pool.length ? await barredMoves(validator, best, struggled, diff.turn, [...new Set([...own, ...pool])]) : []) {
        if (!barred.length || !own.every(move => barred.includes(move))) continue;
        // DisableMove can bar a move this team cannot legally bring.
        // With none revealed, take the first legal one it barred.
        let candidate;
        for (const moves of own.length ? [own] : barred.map(move => [move])) {
          const sets = replace(best.sets, struggled, { moves, ...item !== held && { item } });
          if (pack(sets[struggled.s], struggled.s)) { candidate = sets; break; }
        }
        const trial = candidate && !done() && await test(candidate, best);
        if (!trial) continue;
        if (better(trial.score, next.score)) next = trial;
        // A hidden disable can both force Struggle and leave it
        // behind another action. Keep the disable while fitting Speeds.
        if (!further() && !readable(trial) && want[1] === '-activate' && names(diff.expected, struggled)) {
          const paced = await placed({ trial, moved: [`${struggled.side}:${struggled.i}:item`] });
          if (paced && !further()) await solveHits(paced.trial);
        }
        if (!further() && readable(trial)) await solveHits(trial);
        if (further()) return true;
      }
      // A replacement for a disabled move can be accepted by the trial
      // even though the replay's holder was locked into that move.
      return last && !struggled.pinned && want[1] === '-activate' && want[3] === 'move: Struggle' &&
        names(diff.expected, struggled) && tryLocked(struggled);
    };
    const namesActor = /p[12][a-d]: /.test([diff.expected, diff.actual].join(' '));
    // Either log can announce a field change while the other names
    // the next actor. The earlier holder need not still be active.
    const field = [diff.expected, diff.actual].some(line => /^\|-/.test(line) && !/p[12][a-d]: /.test(line));
    // Changing the item on a slot whose choice Showdown refused can
    // disturb a previous turn. Repair that earlier order or hit while
    // the new item is still in place. None of this is an exclusion.
    // A named refusal also needs a legal choice. A guessed item
    // can leave the simulator offering only a different move.
    // A preparation can be the first line of the refused choice.
    const triedMove = want[1] === 'cant' ? want[4] : want[1] === '-prepare' && announcedMove(validator.dex, want)?.name;
    // Both choices can be stopped. The refusal still identifies
    // a different move from the one our item allowed.
    const offered = got[1] === 'move' ? got[3] : got[1] === 'cant' && got[4];
    const named = triedMove && offered && got[2] === want[2] && offered !== triedMove && shownBy(want[2]);
    const mendRefused = async () => {
      for (const { slot, patch } of refusedFor(best)) if (await tryChange(slot, patch)) return true;
      // A forced Struggle can also hide a transformation: Showdown
      // omits the option, and the user may faint before showing a move.
      const struggled = got[1] === '-activate' && got[3] === 'move: Struggle' ? shownBy(got[2]) :
        ['-terastallize', '-mega'].includes(want[1]) && unsaid(diff.turn, want[2]) && shownBy(want[2]);
      const slot = named || struggled;
      for (const id of slot ? [`${slot.side}:${slot.i}`] : diff.refused || []) {
        const refused = relevant.find(slot => `${slot.side}:${slot.i}` === id);
        if (!refused) continue;
        const current = best.sets[refused.s][refused.i];
        const moves = withoutFillers(current);
        if (moves && await tryChange(refused, { moves })) return true;
        // Something can bar all it is thought to know (a Taunt), where it still had an attack to
        // choose. An Encore put the move of the log in its place.
        const { dex } = validator, attacks = move => dex.moves.get(move).category !== 'Status';
        const own = moves || (current.boxes?.standIns?.length ? [] : current.moves);
        // Even its only known attack may be disabled.
        if (struggled && !refused.pinned && own.length < 4) {
          const pool = [...replayMovePool(dex, formatid, dex.species.get(current.species).id)].map(id => dex.moves.get(id))
            .filter(move => attacks(move) && !move.priority && !move.flags.charge && !current.moves.includes(move.name));
          for (const { name } of pool.slice(0, 2)) if (await trySelectable(best, refused, [...own, name])) return true;
        }
        // One that left while something held it there got out by an item (Shed Shell), or was
        // held by an ability only guessed for a foe (Shadow Tag, Arena Trap).
        if (turns[diff.turn]?.some(line => line.startsWith(`|switch|${refused.side}`))) {
          for (const item of refused.items.length ? dex.items.all().filter(item => item.onTrapPokemon && canHold(validator, current, item)) : []) {
            if (await tryChange(refused, { item: item.name })) return true;
          }
          const holds = ability => dex.abilities.get(ability).onFoeTrapPokemon;
          for (const foe of slots.filter(x => x.side !== refused.side && !x.pinned && holds(best.sets[x.s][x.i].ability))) {
            for (const ability of foe.abilities.filter(ability => !holds(ability))) if (await tryChange(foe, { ability })) return true;
          }
        }
        // One that struggled with moves to spare could only pick the one that
        // ran out: the item that holds it to a move may undo its earlier hits.
        if (diff.refused?.includes(id) && turns[diff.turn]?.some(line => {
          const [, kind, who, name] = line.split('|');
          return kind === 'move' && toID(name) === 'struggle' && identSide(who) === refused.side && identName(who) === refused.name;
        })) {
          if (await tryLocked(refused)) return true;
        }
        if (!refused.items.length || !current.item) continue;
        // The empty slot may already have failed before we reached the
        // refusal. We need that trial's earlier mismatch and its reads,
        // even if the same team has been tested with other pins.
        if (done()) return true;
        let free = await test(replace(best.sets, refused, { item: '' }), best, 'refusal');
        if (!free) continue;
        if (free.built.report.complete) { next = free; return true; }
        if (named && readable(free)) {
          await solveHolding(free, undefined, [id + ':item']);
          if (further() || done()) return true;
        }
        // Both guessed items can have raised Speed. Removing the
        // one that locked a choice then leaves its rival too early.
        if (paceOf(free, refused) === 'late') {
          const d = difference(free), rival = mover(d.actual, d);
          if (rival?.items.length && !rival.pinned && dex.items.get(free.sets[rival.s][rival.i].item).onModifySpe &&
              await tryChange(rival, { item: '' }, free)) return true;
        }
        // A move that needs its target to hold something (Poltergeist) says that it is another item.
        const [asked, failed] = [difference(free).expected, difference(free).actual].map(line => String(line).split('|'));
        if (asked[1] === 'move' && failed.includes('[still]') && !asked.includes('[still]') && asked.slice(1, 4).join() === failed.slice(1, 4).join() &&
          identSide(asked[4]) === refused.side && identName(asked[4]) === refused.name && /\.item\b/.test(String(dex.moves.get(asked[3]).onTry))) {
          const others = refused.items.filter(item => item && item !== current.item && !dex.items.get(item).isChoice);
          const idle = idleItem(current);
          for (const item of [...others.slice(0, 3), ...idle ? [idle.name] : []]) {
            const worn = !done() && await test(replace(best.sets, refused, { item }), best, 'refusal');
            if (worn && better(worn.score, free.score)) free = worn;
          }
        }
        if (better(free.score, next.score)) { next = free; return true; }
        // The hits so far were fitted with that item, and so was who acted first (Choice Scarf):
        // both at once, without it.
        if (chaining && (readable(free) || actorsOf(difference(free)).length === 2)) {
          await solveHits(free, readable(free) ? undefined : [[false, true, true], [true, true, true], [true, false, true]]);
          if (further()) return true;
        }
        freed = chaining && { base: free, trials: [] };
        if (await tryOrder(free, true)) return true;
        freed = null;
        if (chaining) {
          let step = { trial: free, moved: ['item'] };
          if (!Number.isFinite(free.score[2])) {
            const model = new Battle({ formatid });
            try { step = await inOrder(model, step); } finally { model.destroy(); }
            if (step && better(step.trial.score, next.score)) { next = step.trial; return true; }
          }
          // The hits so far were fitted with that item. All of them at once, without it, and
          // then one after the other.
          if (step && Number.isFinite(step.trial.score[2])) {
            await solveHits(step.trial);
            if (further()) return true;
          }
          if (step && readable(step.trial) && await chase([step])) return true;
        }
        // The item had made one of two faster in an earlier turn, which an
        // ability of either can explain as well (Gale Wings, Unburden), at times only
        // with other Speeds (Slush Rush).
        const model = new Battle({ formatid });
        try {
          for (const slot of actorsOf(difference(free))) {
            for (const ability of slot && !slot.pinned ? slot.abilities : []) {
              const trial = toID(ability) !== toID(free.sets[slot.s][slot.i].ability) && !done() && await test(replace(free.sets, slot, { ability }), free);
              if (!trial) continue;
              if (better(trial.score, next.score)) next = trial;
              // In order again, a hit since can still have been fitted with the other ability (Hustle).
              const made = { trial, moved: ['item', `${slot.side}:${slot.i}:ability`] };
              const step = !further() && (readable(trial) ? made : await inPlace(model, made));
              if (further() || chaining && step && await chase([step])) return true;
            }
          }
        } finally { model.destroy(); }
        if (!Number.isFinite(free.score[2])) continue;
        const { hints, readings, equipment } = await inspectStats(free);
        if (order === 'repair' && !training.evs) {
          const targets = [refused, ...hints.map(h => h.slot)];
          const limit = work.passes + 72 * budgetScale;
          const stop = () => done() || work.passes >= limit;
          for await (const [edit, other] of fitSpreads(free, targets, options, work, stop)) {
            if (await tryChange(edit.slot, edit.patch, free, other)) return true;
          }
        }
        const earlier = hints.find(h => h.slot === refused && h.stat !== 'hp');
        if (earlier) {
          // Use the simulator's equipment questions from the earlier
          // hit. At the refused request the hit never got to run.
          const set = free.sets[refused.s][refused.i];
          const stat = earlier.stat;
          const fixed = options.sets[refused.s][refused.i].nature;
          const ends = extremes(refused, set, stat, validator.dex, fixed, training);
          // An assumed ability on the other participant can be
          // hiding the effect of this item. Try both changes together.
          if (order === 'repair') {
            for (const slot of new Set(hints.map(h => h.slot))) {
              if (slot === refused || slot.pinned) continue;
              for (const ability of slot.abilities) {
                if (toID(ability) === toID(free.sets[slot.s][slot.i].ability)) continue;
                if (await tryChange(slot, { ability }, free)) return true;
                for (const { evs } of ends) {
                  for (const nature of new Set([set.nature, fixed || 'Serious'])) {
                    if (await tryChange(slot, { ability }, free, { slot: refused, patch: { evs, nature } })) return true;
                  }
                }
              }
            }
          }
          const reads = equipment.get(id);
          const previous = best.sets[refused.s][refused.i].item;
          // A guessed lock can stand in for two smaller boosts. Ask
          // Showdown which other items and abilities changed this hit.
          if (training.evs && dex.items.get(previous).isChoice && refused.abilities.length > 1) {
            const miss = difference(free), hit = missedHit(free, miss, turns, slots);
            const read = hit && readings(hit.target).find(x => x.by === refused);
            if (read) {
              const names = [...askedItems(refused, reads?.get(read.at))].filter(name => !dex.items.get(name).isChoice);
              const [held, innate] = await timesOf(free, [
                { slot: refused, field: 'item', names }, { slot: refused, field: 'ability', names: refused.abilities },
              ], miss.turn, at => at === read.at);
              for (const [ability, factor] of innate[0]?.weights || []) {
                if ((factor > 1) !== hit.more) continue;
                for (const [item, weight] of held[0]?.weights || []) {
                  if (done()) return true;
                  if ((weight > 1) !== hit.more) continue;
                  for (const spread of ends) if (await tryChange(refused, { item, ability, ...spread }, free)) return true;
                }
              }
            }
          }
          const items = new Set(['', ...refused.items, ...refused.extraItems(reads, previous).slice(0, 8),
            ...refused.extraItems(reads).slice(0, 20)]);
          // A different item on the actor can support the earlier
          // action only after the other participant also changes.
          // Rank candidate items by that earlier replay, and spend
          // the first few paired trials on the closest ones.
          if (resume) {
            const related = hints.filter(h => h.slot !== refused);
            const attempts = [];
            for (const item of items) {
              if (done() || !related.length) break;
              if (item === previous) continue;
              const trial = item ? await test(replace(free.sets, refused, { item }), free) : free;
              if (!trial) continue;
              if (better(trial.score, next.score)) { next = trial; return true; }
              if (Number.isFinite(trial.score[2])) attempts.push(trial);
            }
            attempts.sort((a, b) => better(a.score, b.score) ? -1 : better(b.score, a.score) ? 1 : 0);
            for (const trial of attempts.slice(0, 6)) {
              for (const { slot, stat } of related) {
                const current = trial.sets[slot.s][slot.i];
                const fixed = options.sets[slot.s][slot.i].nature;
                const patches = stat === 'hp' ? [...neighbours(current, stat, validator.dex, fixed, training)].slice(0, 2)
                  : [...extremes(slot, current, stat, validator.dex, fixed, training), ...slot.guesses.slice(0, 3)];
                for (const patch of patches) if (await tryChange(slot, patch, trial)) return true;
              }
            }
          }
          for (const item of items) {
            if (item === previous) continue;
            for (const spread of ends) {
              if (await tryChange(refused, { item, ...spread }, free)) return true;
            }
          }
        }
        if (await mendHit(free, hints)) return true;
        const first = trials();
        for (const { slot, stat } of hints.sort((a, b) => Number(a.stat === 'hp') - Number(b.stat === 'hp'))) {
          const set = free.sets[slot.s][slot.i];
          for (const patch of [...slot.guesses, ...neighbours(set, stat, validator.dex, options.sets[slot.s][slot.i].nature, training)]) {
            if (trials() - first >= 56) break;
            if (await tryChange(slot, patch, free)) return true;
          }
        }
      }
      return false;
    };
    // How many lines of a slot each maximum cannot print.
    const unshownIn = () => {
      const missing = new Map();
      return slot => {
        if (!missing.has(slot)) {
          const counts = new Map(), count = unshownFor(slot, best.sets[slot.s][slot.i]);
          missing.set(slot, max => counts.get(max) ?? counts.set(max, count(max)).get(max));
        }
        return missing.get(slot);
      };
    };
    // Other dice for the same sets, as long as they get further.
    const otherDice = async trial => {
      while (!trial.built.report.complete && !done()) {
        const other = await test(trial.sets, trial, 'redraw');
        if (!better(other.score, trial.score)) break;
        trial = other;
      }
      return trial;
    };
    // The same spreads with other rolls can be enough. What a roll does is
    // only worked out until it is played, so an equal trial can teach the next.
    const otherRolls = async (trial, reach) => {
      let d = difference(trial), read = await hitsOf(trial, d);
      const refused = new Set();
      for (let rolls, same = 0; same < 3 && !done() && trial.built.pins && (rolls = fittingRolls(read.lines, trial.built.dice, refused));) {
        const { built } = trial;
        const start = { built: { ...built, pins: withRolls(built.pins, rolls) } };
        let again = await test(trial.sets, start, 'rolls');
        // The turn can also ask for them to be drawn anew with the rest of it.
        if (!better(again.score, trial.score)) {
          const anew = await test(trial.sets, start, 'prior');
          if (better(anew.score, again.score)) again = anew;
        }
        for (const [i, face] of Object.entries(rolls.subs)) if (again.built.pins?.subs[i] !== face) refused.add(`${i} ${face}`);
        // A duration drawn in between can come out another length on the way to the next hit.
        if (!again.built.report.complete && otherLength(difference(again)) && better(again.score, trial.score)) again = await otherDice(again);
        if (better(trial.score, again.score)) break;
        if (reach(again)) return { trial: again, reached: true };
        if (better(again.score, trial.score)) refused.clear();
        else same++;
        trial = again;
        d = difference(trial);
        read = await hitsOf(trial, d);
      }
      return { trial, d, read };
    };
    const paceChanges = (slot, way, sets) => [...pacingItems(slot, sets[slot.s][slot.i]).values()].flatMap((item) => {
      let by = 1;
      try { validator.dex.items.get(item).onModifySpe?.call({ chainModify: x => { by *= [x].flat().reduce((a, b) => a / b); } }, 100, { volatiles: {} }); } catch { /* It asks for more of its holder. */ }
      return Math.sign(by - 1) === way ? [[slot, item, by]] : [];
    });
    // The others that an order ties to one of these two, with each item that changes their Speeds and by how much.
    const besideOf = ({ fast, slow }, paces, sets) => {
      const beside = new Map(paces.flatMap(pace => (pace.slow.slot === fast.slot ? [[pace.fast.slot, 1]] : pace.fast.slot === slow.slot ? [[pace.slow.slot, -1]] : [])));
      const others = [...beside].filter(([slot]) => slot && !slot.pinned && slot !== fast.slot && slot !== slow.slot);
      // Before removing a third holder's item and disturbing an
      // earlier hit, try the empty slot on the actor that was late.
      if (others.some(([slot]) => sets[slot.s][slot.i].item) && fast.slot && !fast.slot.pinned && !sets[fast.slot.s][fast.slot.i].item) {
        others.unshift([fast.slot, 1]);
      }
      return others.flatMap(([slot, way]) => paceChanges(slot, way, sets));
    };
    // Where no spreads fit all the hits, one of them can be the work of another one: note each time
    // in the field that could have been an Illusion, and without which they fit (`doubts.asked`, by
    // the line it stops at). They always do without the one it stops in, so that one goes last.
    const doubtStays = (trial, { hits, chains }, fits) => {
      const { stays, asked } = options.doubts || {}, { turn, index } = trial.built.report.diffs[0], key = `${turn}|${index}`;
      if (!stays?.length || asked.has(key)) return;
      const found = [];
      for (const { at, side, name, slot, turn: came, line } of stays) {
        const from = turns[came]?.indexOf(line);
        if (!(from >= 0)) continue;
        const leaves = (x, i) => /^\|(?:switch|drag)\|/.test(x) && x.split('|')[2].startsWith(slot) && i;
        const left = turns.findIndex((lines, t) => t >= came && lines.some((x, i) => (t > came || i > from) && leaves(x, i + 1)));
        const until = left < 0 ? null : [left, turns[left].findIndex((x, i) => (left > came || i > from) && leaves(x, i + 1))];
        const during = (t, i) => (t > came || t === came && i > from) && (!until || t < until[0] || t === until[0] && i < until[1]);
        const its = one => one && one.side === side && one.name === name;
        const others = hits.filter(hit => !(during(hit.turn, hit.index) && [hit.target, hit.raises?.slot, hit.against?.slot, hit.given?.slot].some(its)));
        if (others.length === hits.length) continue;
        const rest = chains.map(chain => (its(chain.slot) ? { ...chain, items: chain.items.filter(({ place }) => !during(...place.split('|').map(Number))) } : chain));
        if (fits(others, rest)) found.push({ at, now: during(turn, index), less: hits.length - others.length });
      }
      asked.set(key, found.sort((a, b) => a.now - b.now || a.less - b.less).map(({ at }) => at));
    };
    const testFit = (model, read, trial, sets, retry) => {
      const { pins, dice } = trial.built;
      const rolls = pins && rollsFor(model, read, dice, sets, trial.sets, training);
      if (!rolls) return read.jointRolls ? null : test(sets, best, retry);
      const next = withRolls(pins, rolls);
      return test(sets, { ...trial, pinsKey: undefined, built: { ...trial.built, pins: next } }, retry);
    };
    // A guessed item can tie several HP changes together. Replay the
    // same choices with the new items before fitting the hits and rolls.
    const refitHeld = (holders, item, settings) => refitChanged(withEquipment(best, holders, { item }), settings);
    const refitChanged = async (again, { through, ...settings } = {}, start = best) => {
      const model = new Battle({ formatid });
      try {
        // A later transfer can distinguish maxima that reproduce
        // the earlier recovery under the changed item.
        const later = through > diff.index && await readThrough(again, through);
        await refitEquipment(model, start, again, settings, later);
        return further();
      } finally { model.destroy(); }
    };
    const fitEquipment = async (model, start, again, settings, later) => {
      const changed = again.sources.reduce((sets, slot) => replace(sets, slot, again.patch), start.sets);
      const other = later || await readHits(again, slots, turns, channel, difference(start));
      const patches = fitHits(model, other.hits, changed, { training, fixed: slot => Boolean(options.sets[slot.s][slot.i].nature),
        health: true, paces: other.paces, ...settings, ranks: other.ranks, chains: other.chains, splits: other.splits });
      const sets = patches.reduce((sets, { slot, patch }) => replace(sets, slot, patch), changed);
      return { changed, other, sets };
    };
    const refitEquipment = async (model, start, again, settings, later, retry) => {
      const { changed, other, sets } = await fitEquipment(model, start, again, settings, later);
      const played = await testFit(model, other, { ...start, sets: changed }, sets, retry);
      if (played && better(played.score, next.score)) next = played;
      return { changed, other, played };
    };
    // `by` says how many times larger each hit gets with each of them.
    const offer = (gear, slot, field, names, own, times) => {
      const alike = new Map();
      for (const name of names) {
        // One whose set is known has no slot here.
        const on = target => id => (target ? id === `${target.s}:${target.i}` : !slots.some(x => id === `${x.s}:${x.i}`));
        // A delayed hit can read an item or ability before it lands,
        // even against a different target. Use that simulator call.
        const by = own.map(hit => {
          const { turn, at, target } = field !== 'moves' && hit.computed || hit;
          return times.find(x => x.turn === turn && x.at === at && on(target)(x.target))?.weights.get(name) ?? 1;
        });
        const key = by.map(x => x.toFixed(3)).join();
        if (alike.has(key)) alike.get(key).names.push(name);
        else if (by.some(x => x !== 1) && by.every(x => x > 0)) {
          alike.set(key, { names: [name], get patch() { return { [field]: this.names[0] }; }, own, by: new Map(own.map(({ key }, i) => [key, by[i]])) });
        }
      }
      if (alike.size) gear.set(slot, [...gear.get(slot) || [], ...alike.values()]);
    };
    // The attacker's item can affect a hit even when both stats belong to the target.
    const partOf = (read, slot) => read.hits.filter(hit => hit.at !== undefined &&
      (hit.source === slot || hit.raises?.slot === slot || (hit.computed || hit).target === slot));
    const hitQuestions = new WeakMap();
    const questionsOf = async (start, slot) => {
      if (!hitQuestions.has(start)) hitQuestions.set(start, await itemQuestions(start, difference(start).turn));
      return hitQuestions.get(start).get(`${slot.side}:${slot.i}`);
    };
    const offerItems = async (gear, start, slot, own, ability) => {
      const asked = await questionsOf(start, slot);
      // One that does nothing can be what a hit asks for as well.
      const base = ability ? withEquipment(start, [slot], { ability, item: '' }) : start;
      const held = ability ? '' : start.sets[slot.s][slot.i].item;
      const items = [...new Set([...askedItems(slot, asked), ...slot.items])].filter(item => toID(item) !== toID(held));
      offer(gear, slot, 'item', items, own, await itemTimes(base, slot, items, Math.max(...own.map(hit => hit.turn))));
    };
    // Spreads for all the hits so far at once. A line the answer still gets wrong
    // bounds the hit behind it for the next one.
    const paceItems = new Map();
    const tryPaceItem = (slot, item) => {
      if (!paceItems.has(slot)) paceItems.set(slot, new Set());
      paceItems.get(slot).add(item);
    };
    const solveHistory = async (model, read, start, reach) => {
      if (!start.built.pins) return;
      if (moreDonors) read = await readThrough(start, through) || read;
      const history = linkedHistory(read, moreDonors, diff);
      if (!history) return;
      const { end, lines, partner } = history, { slot } = end, holder = partner?.slot;
      // The first drain can fit with a healing item only because
      // an earlier hit took too much. Try an item on the defence
      // Showdown read there, then fit both histories as usual.
      const last = end.cover || end.shared?.hit;
      const earlier = start === best && !moreDonors && last && guessedHeal(slot, start.sets) &&
        holder !== slot && holder?.items?.length && !holder.pinned &&
        lines.find(l => l.hit && l.hit.source !== last.source && l.hit.reads[1]?.slot === holder);
      if (earlier) {
        const bare = replace(start.sets, slot, { item: '' });
        for (const item of defenceItems(earlier.hit.reads[1], bare)) {
          const patch = { item: item.name };
          const again = withEquipment(withEquipment(start, [slot], { item: '' }), [holder], patch);
          const other = await readHits(again, slots, turns, channel, difference(start));
          const sets = replace(bare, holder, patch);
          if (await solveHistory(model, other, { ...start, sets }, reach) || done()) return true;
        }
      }
      const choices = historyChoices(model, read, start, history, {
        training, formatid, bodyIn, fixed: slot => options.sets[slot.s][slot.i].nature, free: slot => unread(slot, diff),
      });
      const advanced = await fitHistory(history, start, choices, {
        replace, training, reach, done, fit: (walk, sets) => testFit(model, walk, start, sets, 'rolls'),
      });
      // A healing item may have fitted an earlier drain only because
      // both maxima were wrong. Refit the entire chain without it.
      if (advanced || done() || moreDonors || !end.step || !guessedHeal(slot, start.sets) ||
          !lines.some(line => line.slot === slot && line.ofRest && line.kind === '-heal')) return advanced;
      // Changing both maxima can also require different damage stats.
      const again = withEquipment(start, [slot], { item: '' });
      const { changed: sets, other, played } = await refitEquipment(model, start, again);
      if (played && reach(played) || done()) return true;
      return solveHistory(model, other, { ...start, sets }, reach);
    };
    // A switch can hide the earlier hit that left the donor with
    // another Pokémon's exact HP. Keep that third history in the fit.
    const earlierDonor = last => {
      let line = last?.ofRest && last.left?.last;
      while (line?.kind === 'switch' && line.last?.now === line.now) line = line.last;
      return line?.left || line?.equal;
    };
    let retriedRolls = false;
    const solveHits = async (start = best, passes = [[false, true], [true, true], [true, false], [true, false, true]], keepNature) => {
      const fixed = slot => slot === keepNature || Boolean(options.sets[slot.s][slot.i].nature);
      const model = new Battle({ formatid }), bounds = new Map(), turned = new Map(), unshown = unshownIn();
      const share = ({ raises, against, given, max }) => (raises?.value ?? 1) * (given?.value ?? 1) / (against?.value ?? 1) / max;
      let top = start;
      const reach = trial => {
        if (better(trial.score, top.score)) top = trial;
        if (better(trial.score, next.score)) next = trial;
        return further();
      };
      // What led here can be enough by itself.
      if (reach(start)) return top;
      try {
        // The least that mends it first, then spreads from anywhere. The Speeds only move
        // where a hit cannot be right with them as they are.
        // Two that acted in the wrong order need other Speeds from the first.
        let unfit = 0, crossed = actorsOf(difference(start)).length === 2;
        for (const [health, near, paced] of passes) {
          if (paced && !unfit && !crossed) continue;
          const known = new Map(), chains = new Map(), paces = new Map();
          let trial = start, furthest = null, worn = false;
          // Each answer starts from the last, as long as they get anywhere.
          for (let round = 0, idle = 0; idle < 1; round++) {
            if (trial === best && !retriedRolls && Number.isFinite(trial.score[2])) {
              const first = await hitsOf(trial, difference(trial));
              retriedRolls = true;
              if (await solveHistory(model, first, trial, reach) || done()) return top;
            }
            const rolled = await otherRolls(trial, reach), { d, read } = rolled;
            trial = rolled.trial;
            if (rolled.reached || done()) return top;
            // With both orders visible, taking points for Speed can
            // spoil an earlier hit. Refit that one holder with its item
            // while every other spread still plays the matched turns.
            if (read.reversed && paced && !health && !round) {
              for (const { slot } of [read.reversed[1].fast, read.reversed[1].slow]) {
                if (!slot || slot.pinned || !slot.items.length) continue;
                const own = partOf(read, slot);
                if (!own.length) continue;
                const gear = new Map();
                await offerItems(gear, trial, slot, own);
                if (!gear.size) continue;
                const fit = fitHits(model, read.hits, trial.sets, { training, only: slot, gear, paces: read.reversed,
                  fixed, ranks: read.ranks, chains: read.chains, splits: read.splits, steps: 3800 });
                if (!fit.length || fit.unpaced || fit.unfit) continue;
                const edited = await test(replace(trial.sets, slot, fit[0].patch), trial, 'speeds');
                if (edited && reach(edited) || done()) return top;
              }
            }
            // Giving a target the Speed to beat an earlier holder
            // can leave it too few points to survive a later hit.
            if (start === best && !round && !health && !paced) {
              const hit = read.hits.find(hit => hit.key === `${d.turn}|${d.index}`), hurt = hit?.target;
              // The comparison can be the line that failed. In that case
              // a hit can give way before the order does on a faster spread.
              const highest = read.turned?.first?.stat === 'spe' && read.turned.slot;
              // Raising this defence can mean an earlier attacker also
              // needs more power to reproduce its hit on the same target.
              const ranked = new Set();
              if (hit) for (const rank of read.ranks) {
                if (rank.slot && rank.first.stat === 'spe' && read.hits.some(h => h.raises?.slot === rank.slot &&
                    (h === hit || hurt && h.target === hurt && h.against?.stat === hit.against?.stat) &&
                    rank.others.some(r => r.stat === h.raises.stat))) ranked.add(rank.slot);
              }
              for (const { fast, slow: { slot } } of read.paces) {
                if (hurt && fast.slot === hurt && slot?.items.length && !slot.pinned &&
                    validator.dex.items.get(trial.sets[slot.s][slot.i].item).onModifySpe) tryPaceItem(slot, '');
                // An announced highest Speed also caps the attack that
                // fits below it. An earlier faster rival can hold the
                // item that leaves room for both to rise.
                if ((ranked.has(slot) || highest && highest === slot) && fast.slot?.items.length && !fast.slot.pinned) {
                  for (const [, item] of paceChanges(fast.slot, 1, trial.sets)) tryPaceItem(fast.slot, item);
                }
              }
            }
            for (const hit of read.hits) known.set(hit.key, hit);
            // Drop conflicting guesses from earlier trials before adding
            // this reading, which can have seen both orders.
            for (const { fast, slow, asked } of read.paces) if (asked) {
              for (const [key, other] of paces) {
                if (other.fast.slot === slow.slot && other.slow.slot === fast.slot && other.fast.by / other.slow.by <= slow.by / fast.by + 1e-9) paces.delete(key);
              }
            }
            for (const pace of read.paces) {
              const { fast, slow, asked } = pace, was = paces.get(pace.key);
              if (!was || slow.by / fast.by >= was.slow.by / was.fast.by) paces.set(pace.key, { ...pace, asked: asked || was?.asked });
            }
            for (const chain of read.chains) {
              const key = `${chain.slot.side}:${chain.slot.i} ${chain.body} ${read.chains.filter(x => x.slot === chain.slot).indexOf(chain)}`;
              if (!(chains.get(key)?.items.length > chain.items.length)) chains.set(key, chain);
            }
            const hitAt = ({ turn, index }) => read.hits.find(hit => hit.key === `${turn}|${index}`);
            // One that goes by the user's HP has no roll to read a direction from.
            const [want, got] = [d.expected, d.actual].map(line => parseFloat(String(line).split('|')[3]));
            // A heal by a stat or by another one's maximum has none either.
            const at = hitAt(d), missed = at?.held ? { more: false } : at?.weighed !== undefined ? at.weighed !== null && { more: at.weighed } :
              at?.leaves !== undefined || at?.gained ? want !== got && { more: want < got === !at.gained } : missedHit(trial, d, turns, slots);
            const back = !(missed && hitAt(d)) && hitBefore(d, turns, slots);
            const hit = hitAt(back ? back.diff : d);
            let more = (back || missed)?.more ?? (hit?.given && gainOff(d, turns)?.[0] > 1);
            if (hit?.leaves && more != null) more = !more;
            // An effect that compared two stats can have gone the other way (Download).
            const other = more == null && sameButStat(d) && read.turned;
            if (read.overtaken) crossed = true;
            if (other) turned.set(`${d.turn}|${d.index}`, other);
            // The order is asked for along with the paces.
            else if (!read.overtaken || !paced) {
              // One whose maximum never prints a line there asks for another, whatever led to it.
              const measured = hit && more != null;
              if (!measured && !(health && (combinedHeal(read, d) ||
                  read.chains.some(({ slot, max }) => !slot.max && unshown(slot)(max))))) break;
              if (measured) {
                const bound = bounds.get(hit.key) || {}, x = share(hit);
                // Where some of its rolls already took that much, a weaker hit can do it as
                // well as a stronger one: only the same again cannot.
                const [least, most] = [hit.top * hit.low / hit.max, hit.top / hit.max];
                const within = least < hit.takes[1] && hit.takes[0] < most;
                // One that already takes more than the lines leave room for is not to take more
                // yet: there is another maximum behind them.
                const beyond = more ? least >= hit.takes[1] : most <= hit.takes[0];
                // At the edge of what a heal can be, hardly any whole number of HP prints both lines.
                const step = within && hit.gained ? 1 + Math.min(0.02, (hit.takes[1] - hit.takes[0]) / most / 4) : 1.002;
                if ((within || beyond) && !hit.gained) bound.apart = [...bound.apart || [], x];
                else if (more) bound.floor = Math.max(bound.floor || 0, x * step);
                else bound.ceiling = Math.min(bound.ceiling || Infinity, x / step);
                bounds.set(hit.key, bound);
              }
            }
            const asked = [...known.values()].map(hit => {
              const { floor = 0, ceiling = Infinity, apart = [] } = bounds.get(hit.key) || {}, x = share(hit);
              return { ...hit, floor: floor / x, ceiling: ceiling / x, apart: apart.map(by => Math.log(by / x)) };
            });
            const answer = seed => fitHits(model, asked, trial.sets, { training, fixed, health,
              // After the ordinary fit held power fixed, let the chain
              // change it with the IVs. Replay then measures the new hit.
              refitPower: chaining && Boolean(resume), near: near || round > 0, unshown, ranks: [...read.ranks, ...turned.values()], paces: paced && [...paces.values()], chains: [...chains.values()], splits: read.splits, seed });
            // Working one out again from other numbers costs far less than a trial.
            let patches = answer(round + 1);
            const amiss = ({ unfit, unpaced }) => unfit + (crossed ? unpaced : 0);
            // No other seed fits what cannot fit, and where two found nothing better than they began
            // with, neither does a third.
            for (let again = 1, still = patches.still; amiss(patches) > patches.fewest && again < 4; again++) {
              const other = answer(round + 1 + 97 * again);
              if (amiss(other) < amiss(patches)) patches = other;
              else if (still && other.still) break;
              still = other.still;
            }
            // Where no Speeds put those two in the order shown, a third one that has to stay between
            // or outside of them can hold what changes its own (Choice Scarf).
            const crossing = paced && patches.unpaced && !worn && [...paces.values()].find(({ asked }) => asked);
            for (const [slot, item, by] of crossing ? besideOf(crossing, [...paces.values()], trial.sets) : []) {
              const were = new Map(paces);
              for (const [key, pace] of paces) {
                const [fast, slow] = [pace.fast, pace.slow].map(end => (end.slot === slot ? { ...end, by: end.by * by } : end));
                paces.set(key, { ...pace, fast, slow });
              }
              const other = answer(round + 1);
              if (!other.unpaced && other.unfit <= patches.unfit) {
                patches = Object.assign(other.some(x => x.slot === slot) ? other.map(x => (x.slot === slot ? { slot, patch: { ...x.patch, item } } : x)) : [...other, { slot, patch: { item } }], { unfit: other.unfit });
                worn = true;
                break;
              }
              paces.clear();
              for (const [key, pace] of were) paces.set(key, pace);
            }
            ({ unfit } = patches);
            if (unfit && health && !round) {
              doubtStays(trial, { hits: asked, chains: [...chains.values()] }, (hits, chains) => !fitHits(model, hits, trial.sets, { training,
                fixed, health, near, unshown, ranks: read.ranks, chains, splits: read.splits, seed: 1 }).unfit);
            }
            if (!patches.length) break;
            // The rolls that print every line so far at those spreads, as far as they can be told.
            let sets = patches.reduce((sets, { slot, patch }) => replace(sets, slot, patch), trial.sets);
            // Of some Pokemon (from Pokemon GO) Showdown takes odd IVs only, but for the Speed.
            const lowered = patches.filter(({ slot: { s }, patch }) => patch.ivs && !pack(sets[s], s));
            for (const { slot, patch } of lowered) sets = replace(sets, slot, { ivs: Object.fromEntries(Object.entries(patch.ivs).map(([stat, iv]) => [stat, stat === 'spe' ? iv : iv | 1])) });
            let played = await testFit(model, read, trial, sets, crossed && 'speeds');
            if (!played) break;
            // If fitting the natural value undoes an earlier hit,
            // try the opposite edit on the other holder. The replay
            // checks whether this preserves the rewritten inputs.
            const earlier = !done() && better(trial.score, played.score) && hitAt(difference(played));
            const pair = earlier && writtenPair(read.hits, hit);
            if (pair && [pair.own.slot, pair.peer].includes(earlier[pair.field]?.written)) {
              const { own: { slot, stat, value }, peer } = pair;
              const natural = set => model.statModify(model.dex.species.get(set.species).baseStats,
                { ...set, ivs: { [stat]: set.ivs?.[stat] ?? training.ivCap } }, stat);
              const delta = natural(sets[slot.s][slot.i]) - value;
              const set = sets[peer.s][peer.i], natures = fixed(peer) ? [set.nature] : model.dex.natures.all().map(n => n.name);
              const patch = delta && heldSpread(model, set, stat, natural(trial.sets[peer.s][peer.i]) - delta, natures, training, unread(peer, d));
              const both = patch && await testFit(model, read, trial, replace(sets, peer, patch));
              if (both && better(both.score, played.score)) played = both;
            }
            // The hit before a heal that is off can have been any roll that printed
            // the same.
            played = await otherDice(played);
            if (reach(played)) return top;
            // Keep the spread fitting both the hits and the announcement.
            // A different Speed can restore an earlier end-of-turn order.
            if (other?.slot && closing(difference(played))) {
              const ordered = await fitOrder(model, { trial: played, moved: [], keep: other.slot });
              if (ordered && reach(ordered.trial)) return top;
            }
            if (!furthest || better(played.score, furthest)) [furthest, idle] = [played.score, 0];
            else idle++;
            trial = played;
          }
        }
        return top;
      } finally { model.destroy(); }
    };
    // No spread does it where that hit takes another ability or item as well. The hits
    // before it then have to fit again, all of them at once. `moved` stays as it is.
    const solveHolding = async (start, passes, moved = []) => {
      if (!readable(start)) return;
      const missed = difference(start), hit = missedHit(start, missed, turns, slots) || hitBefore(missed, turns, slots);
      if (!hit) return;
      const { readings, equipment } = await statHints(start, slots, channel, hit.diff || missed, false), by = new Map();
      for (const x of readings(hit.target)) if (!x.by.pinned && !by.has(x.by)) by.set(x.by, x);
      const sooner = trial => (trial.score[0] - start.score[0] || trial.score[1] - start.score[1]) < 0;
      // An ability can have kept out what an item then has to (Magic Guard).
      const covered = async (slot, trial) => {
        if (!trial || done() || !slot.items.length || moved.includes(`${slot.side}:${slot.i}:item`) || !sooner(trial)) return trial;
        // Removing the guessed item or replacing it may restore only
        // part of the prefix. Keep the furthest hit for the spread fit.
        const bare = trial.sets[slot.s][slot.i].item && await test(replace(trial.sets, slot, { item: '' }), trial);
        if (bare && !sooner(bare)) return bare;
        let kept = bare && better(bare.score, trial.score) ? bare : trial;
        const asked = (await inspectStats(trial)).equipment.get(`${slot.side}:${slot.i}`) || [];
        const events = new Set([...asked].sort((a, b) => b[0] - a[0]).slice(0, 2).flatMap(([, looked]) => [...looked]));
        for (const item of [...askedItems(slot, events)].slice(0, 8)) {
          if (done()) break;
          const other = await test(replace(trial.sets, slot, { item }), trial);
          if (other && !sooner(other)) return other;
          if (other && Number.isFinite(other.score[2]) && better(other.score, kept.score)) kept = other;
        }
        return kept;
      };
      const fit = async (slot, patch) => {
        let edited = await test(replace(start.sets, slot, patch), start);
        if (patch.ability) edited = await covered(slot, edited);
        if (edited && better(edited.score, next.score)) next = edited;
        if (edited && !further() && !readable(edited) && sooner(edited)) {
          // A larger hit can set off an item that was only a guess (Focus Sash).
          const undone = [];
          announcements = 12;
          await tryAnnouncement(edited, new Set(Object.keys(patch).map(field => `${slot.side}:${slot.i}:${field}`)), undone);
          edited = undone[0]?.trial;
        }
        if (!further() && edited && readable(edited)) await solveHits(edited, passes);
        return further() || done();
      };
      for (const slot of by.keys()) {
        for (const ability of slot.abilities) {
          if (toID(ability) !== toID(start.sets[slot.s][slot.i].ability) && await fit(slot, { ability })) return;
        }
      }
      for (const [slot, read] of by) {
        if (!slot.items.length || moved.includes(`${slot.side}:${slot.i}:item`)) continue;
        const offered = askedItems(slot, equipment.get(`${slot.side}:${slot.i}`)?.get(read.at));
        for (const item of (await itemsFor(start, read, hit, (hit.diff || missed).turn, offered)).slice(0, 6)) {
          if (done() || await fit(slot, { item })) return;
        }
      }
    };
    // The hits can also ask for another item in the hands of one that has no part in the
    // missed line: only with it do any spreads fit them all, under maxima that print every
    // line. Another maximum moves every hit on that Pokemon, so those are set first. Showdown
    // says how many times larger each of its hits gets, so that only an item that lets them
    // fit costs a trial.
    const solveSwapped = async (start) => {
      if (!readable(start) && (start.built.report.complete || !sameButStat(difference(start)))) return;
      const missed = difference(start), read = await hitsOf(start, missed), model = new Battle({ formatid }), unshown = unshownIn();
      // What an effect compared the other way there is asked for as well.
      const ranks = [...read.ranks, ...sameButStat(missed) && read.turned ? [read.turned] : []];
      const struck = [...new Set(read.hits.map(hit => hit.target))].filter(slot => slot && !slot.pinned && !slot.max);
      const lost = (slot, set) => unshown(slot)(hpAt(model, bodyIn(model, slot, set), set, set.evs.hp));
      // The investment nearest to this one whose maximum prints the most lines.
      const printing = (slot, sets) => {
        const set = sets[slot.s][slot.i], { hp } = set.evs, step = training.evs ? 4 : 1;
        const lines = lost(slot, set), all = lines ? Array.from({ length: (training.evs ? 252 : training.cap) / step + 1 }, (_, n) => n * step)
          .map(hp => ({ hp, lines: lost(slot, { ...set, evs: { ...set.evs, hp } }) })) : [];
        return all.filter(x => x.lines < lines).sort((a, b) => a.lines - b.lines || Math.abs(a.hp - hp) - Math.abs(b.hp - hp))[0];
      };
      const maxima = new Map(struck.map(slot => [slot, printing(slot, start.sets)?.hp]).filter(([, hp]) => hp !== undefined));
      const jointHP = [];
      const settings = { training, fixed: slot => Boolean(options.sets[slot.s][slot.i].nature),
        health: true, paces: read.paces, ranks, chains: read.chains, splits: read.splits };
      const fit = (hits, steps, maxima, gear, seed) => {
        const patches = fitHits(model, hits, start.sets, { ...settings, gear, seed, jointHP: !maxima && !gear && jointHP, unshown, steps, maxima });
        const sets = patches.reduce((sets, { slot, patch }) => replace(sets, slot, patch), start.sets);
        return { sets, off: patches.unfit || struck.some(slot => printing(slot, sets)) };
      };
      try {
        if (!read.hits.length) return;
        // A typed move can keep the last HP IV out of reach. If the
        // highest maximum fits every recovery and fixed hit, refit the
        // earlier attacks with that maximum and a compatible IV pattern.
        const fixed = read.hits.find(hit => hit.turn === missed.turn && hit.index === missed.index && !hit.raises && !hit.against);
        const holder = fixed?.target;
        if (training.evs && struck.includes(holder) && holder.variants.length) {
          const set = training.settled(start.sets[holder.s][holder.i]);
          const high = { ...set, ivs: { ...set.ivs, hp: training.ivCap }, evs: invest(set.evs, 'hp', training.cap, training.budget) };
          if (lost(holder, set) && !lost(holder, high)) {
            for (const { j, name } of variantsOf(holder, set)) {
              if (j < 0 || done()) continue;
              const patch = typedSpread(model, high, name, training, unread(holder, missed));
              if (!patch || lost(holder, { ...high, ...patch })) continue;
              const sets = replace(start.sets, holder, { ...patch, moves: set.moves.with(j, name), hpType: undefined });
              const trial = await testFit(model, read, start, sets, 'redraw');
              if (!trial) continue;
              if (better(trial.score, next.score)) next = trial;
              if (!further() && readable(trial)) await solveHits(trial, [[false, true], [false, false]]);
              if (further() || done()) return;
            }
          }
        }
        // The answers before it were asked for with more to suit. One that fits every hit
        // as they are is worth its trial.
        const asIs = fit(read.hits);
        if (!asIs.off) {
          const first = asIs.sets !== start.sets && (read.lines.some(line => line.equal)
            ? await testFit(model, read, start, asIs.sets) : await test(asIs.sets, start));
          const reach = trial => { if (better(trial.score, next.score)) next = trial; return further(); };
          const drawn = first && await otherDice(first), played = drawn && !reach(drawn) && (await otherRolls(drawn, reach)).trial;
          if (played && !further() && better(played.score, start.score) && readable(played)) await solveHits(played);
          // A spread that restores the announced best stat can undo
          // an earlier hit whose power also reads Speed. Try changing
          // just that IV in the direction the move's callback suggests.
          if (played && training.evs && !further() && sameButStat(missed) && readable(played)) {
            const hit = missedHit(played, difference(played), turns, slots);
            if (hit) for (const { slot, power } of (await inspectStats(played)).readings(hit.target)) {
              if (!power || slot.pinned || done()) continue;
              const times = hit.steps.map(power).find(x => x !== 1);
              if (!times) continue;
              const set = training.settled(played.sets[slot.s][slot.i]);
              const spe = training.ivsOf(set, 'spe').at(times < 1 ? 0 : -1);
              if (spe === set.ivs?.spe) continue;
              const trial = await test(replace(played.sets, slot, { ivs: { ...set.ivs, spe } }), played);
              if (trial && reach(trial)) return;
            }
          }
          return;
        }
        const found = [];
        if (maxima.size) {
          const { sets, off } = fit(read.hits, undefined, maxima);
          if (!off) found.push(sets);
        }
        const again = options.solveFirst && !found.length && maxima.size && !done() && withoutAttackingItems(start, read.hits, maxima);
        if (again) {
          await refitEquipment(model, start, again, { near: true, unshown, maxima });
          if (further() || done()) return;
        }
        // What each other item would have made of the hits. Those that do the same to every
        // one are one question.
        const gear = new Map();
        for (const slot of found.length ? [] : slots) {
          const own = slot.pinned || !slot.items.length ? [] : partOf(read, slot);
          if (own.length) await offerItems(gear, start, slot, own);
        }
        // A shared amount can fix several maxima together. The
        // earlier hit on one of them can then need both another
        // item and another ability on the attacker.
        for (const group of jointHP) {
          for (const patches of fitSharedHits(model, read.hits, start.sets, settings, group, gear)) {
            if (done()) return;
            const sets = patches.reduce((sets, { slot, patch }) => replace(sets, slot, patch), start.sets);
            const trial = await testFit(model, read, start, sets, 'redraw');
            if (trial && better(trial.score, next.score)) next = trial;
            if (further() || done()) return;
          }
          const sets = group.reduce((sets, [slot, hp]) => replace(sets, slot, {
            evs: invest(sets[slot.s][slot.i].evs, 'hp', hp, training.budget),
          }), start.sets);
          const first = !done() && await test(sets, start);
          if (!first) continue;
          if (better(first.score, next.score)) next = first;
          if (further() || done()) return;
          const d = difference(first), hit = read.hits.find(hit => hit.key === `${d.turn}|${d.index}`);
          const by = hit?.raises?.slot;
          if (!gear.has(by) || !group.some(([slot]) => slot === hit.target)) continue;
          for (const { patch } of gear.get(by)) for (const ability of by.abilities) {
            if (ability === sets[by.s][by.i].ability) continue;
            const played = await test(replace(sets, by, { ...patch, ability }), start);
            if (played && better(played.score, next.score)) next = played;
            if (further() || done()) return;
          }
        }
        // No log shows which move a crystal powered, only what became of it: another one has another power.
        for (const slot of found.length ? [] : slots) {
          const { dex } = validator, set = start.sets[slot.s][slot.i], guessed = set.boxes?.standIns || [], shown = set.moves.filter(m => !guessed.includes(m));
          const nameOf = hit => turns[hit.turn].slice(0, hit.index).findLast(line => line.startsWith('|move|'))?.split('|')[3];
          const own = slot.pinned ? [] : partOf(read, slot).filter(hit => hit.raises?.slot === slot && dex.moves.get(nameOf(hit)).isZ);
          const base = own.length && poweredChoice(start, slot, dex);
          if (!base?.zMove?.basePower) continue;
          const others = [...new Set(zMoveOptions(formatid, set.species, nameOf(own[0])).map(({ move }) => move))].map(name => dex.moves.get(name))
            .filter(move => move.id !== base.id && move.category === base.category && move.zMove?.basePower && (set.moves.includes(move.name) || shown.length < 4))
            .sort((a, b) => set.moves.includes(b.name) - set.moves.includes(a.name));
          const by = new Map(others.map(move => [set.moves.includes(move.name) ? set.moves : [...shown, move.name, ...guessed].slice(0, 4), move.zMove.basePower / base.zMove.basePower]));
          offer(gear, slot, 'moves', by.keys(), own, own.map(({ turn, at, target }) => ({ turn, at, target: target && `${target.s}:${target.i}`, weights: by })));
        }
        const refit = async first => {
          let played = await otherDice(first);
          // The item that fitted the hits can also have changed the order
          // of two entrants' effects before either chose a move.
          if (!played.built.report.complete && (arriving(difference(played)) || closing(difference(played)))) {
            played = (await fitOrder(model, { trial: played, moved: [] }))?.trial || played;
          }
          if (better(played.score, next.score)) next = played;
          if (further()) return played;
          if (readable(played)) return solveHits(played);
          if (await protectAfterFit(played, start)) return next;
          // Fitting the hits can cost one of the two its Speed item.
          // Try restoring that order through the other holder instead.
          const pair = actorsOf(difference(played));
          for (const [i, slot] of pair.entries()) {
            const rival = pair[1 - i];
            if (!slot || !rival || rival.pinned || start.sets[slot.s][slot.i].item === played.sets[slot.s][slot.i].item) continue;
            if (await tryRival(model, { trial: played, rival, moved: [`${slot.side}:${slot.i}:item`] })) return next;
          }
          return played;
        };
        const alone = new Set();
        const swapEach = async () => {
          for (let again = true, n = 0; again && n < 8; n++) {
            again = false;
            // All of them at once, then one at a time.
            for (let seed = 1; gear.size && !found.length && seed < 4; seed++) {
              const { sets, off } = fit(read.hits, undefined, maxima, gear, seed);
              if (!off) found.push(sets);
            }
            for (const [slot, worn] of found.length ? [] : gear) for (const { patch, own, by } of worn) {
              if (alone.has(by)) continue;
              const heavier = new Map(own.map(hit => [hit, { ...hit, top: hit.top * by.get(hit.key),
                ...(hit.exact && { exact: { of: hit.exact.of, room: hit.exact.room, loose: true, amounts: hit.exact.amounts && ((times, stats, rest = 1) => hit.exact.amounts(times * by.get(hit.key), stats, rest * by.get(hit.key))) } }) }]));
              const { sets, off } = fit(read.hits.map(hit => heavier.get(hit) || hit), 8000, maxima);
              if (off) alone.add(by);
              else found.push(replace(sets, slot, patch));
            }
            for (const sets of found.splice(0).slice(0, 6)) {
              if (done()) return true;
              const first = await sparedByAbility(await test(sets, start), start);
              if (first && await retryEquipment(gear, start, first, { dex: validator.dex, difference, refit })) again = true;
              if (further()) return true;
            }
          }
          return done();
        };
        if (await swapEach()) return;
        // Nor does it take an item: an ability changes hits as well, those of others too (Friend Guard).
        const asked = slots.filter(slot => !slot.pinned).map(slot => ({ slot, field: 'ability',
          names: slot.abilities.filter(ability => toID(ability) !== toID(start.sets[slot.s][slot.i].ability)) })).filter(({ names }) => names.length);
        const dealt = read.hits.filter(hit => hit.at !== undefined), before = [...gear.values()].flat().length;
        const times = dealt.length && asked.length ? await timesOf(start, asked, Math.max(...dealt.map(hit => hit.turn))) : [];
        times.forEach((times, k) => offer(gear, asked[k].slot, 'ability', asked[k].names, dealt, times));
        if ([...gear.values()].flat().length > before) await swapEach();
      } finally { model.destroy(); }
    };
    // Or for another type of a move no log shows the type of (Hidden Power). In Gen 3 that
    // says which two stats its hits go by. Of those that go by the same, one is enough.
    const solveTyped = async (start, paired = false) => {
      if (!readable(start) || !slots.some(slot => slot.variants.length)) return;
      const { dex } = validator, { hits } = await hitsOf(start, difference(start));
      const moveOf = hit => toID(turns[hit.turn].slice(0, hit.index).findLast(line => line.startsWith('|move|'))?.split('|')[3]);
      const model = new Battle({ formatid }), unshown = unshownIn();
      // How many of its hits no spreads fit. That costs far less than to play the answers.
      const amiss = async (trial) => {
        const read = await hitsOf(trial, difference(trial));
        return fitHits(model, read.hits, trial.sets, { training, fixed: slot => Boolean(options.sets[slot.s][slot.i].nature), health: !paired, unshown,
          paces: read.paces, ranks: read.ranks, chains: read.chains, splits: read.splits }).unfit;
      };
      let most;
      try {
        for (const slot of slots) {
          const set = start.sets[slot.s][slot.i], { types } = dex.species.get(set.species);
          const variants = variantsOf(slot, set);
          const held = variants.find(({ j, name }) => name === set.moves[j]) ||
            variants.find(({ j, name }) => j >= 0 && toID(set.moves[j]) === dex.moves.get(name).id);
          if (!held) continue;
          const dealt = hits.filter(hit => hit.raises?.slot === slot && moveOf(hit) === dex.moves.get(held.name).id);
          if (!dealt.length || paired && !dealt.some(hit => hit.turn === difference(start).turn)) continue;
          if (!(most ??= await amiss(start))) return;
          // A single effectiveness message covers distinct multipliers.
          // Keep the readings of every previous target in the comparison.
          const bodies = new Set(dealt.map(hit => hit.against?.species || hit.body).filter(Boolean));
          const effect = type => [...bodies].map(body => dex.getEffectiveness(type, dex.species.get(body).types)).join();
          const goesBy = ({ category, type }) => `${category} ${types.includes(type)} ${effect(type)}`;
          const before = dex.moves.get(held.name), tested = new Set(held.name === set.moves[held.j] ? [goesBy(before)] : []);
          // Another ability of one it hit can go by the type as well (Thick Fat).
          const struck = [...new Set(dealt.map(hit => hit.target))].filter(x => x && !x.pinned);
          const answers = typed(slot, start).flatMap(patch => {
            const move = dex.moves.get(patch.moves[held.j]), by = goesBy(move), sets = replace(start.sets, slot, patch);
            return [{ by, sets }, ...struck.flatMap(other => {
              const worn = easedBy(dex, start.sets[other.s][other.i].ability, move);
              return other.abilities.filter(ability => easedBy(dex, ability, move) !== worn)
                .map(ability => ({ by: `${by} ${other.side}:${other.i}:${easedBy(dex, ability, move)}`, sets: replace(sets, other, { ability }) }));
            })];
          });
          for (const { by, sets } of answers) {
            if (tested.has(by)) continue;
            if (done()) return;
            tested.add(by);
            const trial = await test(sets, start, 'redraw');
            if (!trial) continue;
            if (better(trial.score, next.score)) next = trial;
            if (!further() && readable(trial)) {
              const passes = paired ? [[false, true], [false, false]] : undefined;
              // A weaker type can leave room for the item another hit needed.
              const move = dex.moves.get(sets[slot.s][slot.i].moves[held.j]);
              if (move.category === before.category && effect(move.type) !== effect(before.type)) await solveHolding(trial, passes);
              if (!further() && await amiss(trial) < most) await solveHits(trial, passes);
            }
            if (further()) return;
          }
        }
      } finally { model.destroy(); }
    };
    // A transfer can tie one maximum to several others. Use the
    // loss step from the same simulator history as the roll fit.
    const solvePaired = async (start, cover) => {
      if (!Number.isFinite(start.score[2])) return;
      // A later donor can share the same recipient. Read only the
      // turns before the first difference other than HP. Keep these
      // observations out of the accepted prefix and the cached history.
      const future = pairedEarly && !cover && lookaheads.get(start);
      const read = future?.through > diff.turn ? await readHits({ built: future }, slots, turns, channel,
        { ...diff, turn: future.through - 1, through: Infinity }, { ...halves }) : await hitsOf(start, diff);
      const transfers = read.lines.filter(line => line.transfer && !line.delayed && line.slot && line.gift?.step &&
        (line.gift.slot || pairedEarly && known[Number(line.gift.who[1]) - 1]));
      if (!transfers.length) return;
      const recipient = shownBy(want[2]), from = drained(turns[diff.turn][diff.index - 1], diff.expected);
      const donor = from && shownBy(from);
      const model = new Battle({ formatid }), found = [];
      const nearer = (a, b) => (a.wrong - b.wrong || a.off - b.off) <= 0 ? a : b;
      try {
        const steps = transferSteps(read, turns);
        const groups = [], backTo = cover?.remainder.maker;
        const choicesFor = (slot, giving = false, returned) => {
          const set = training.settled(start.sets[slot.s][slot.i]), species = bodyIn(model, slot, set);
          const now = hpAt(model, species, set, set.evs.hp);
          const values = [{ max: now }, ...slot.max || slot.pinned ? [] : hpChoices(model, start, slot)];
          const gear = [{}];
          if (!giving && !slot.pinned && slot.items.length) {
            if (guessedHeal(slot, start.sets)) gear.push({ item: '' });
            // Offer items that receive this event even when the trial
            // stopped before this holder entered. The same HP walk
            // asks the item how much the transfer would return.
            if (pairedEarly || slot === backTo?.slot) {
              for (const item of validator.dex.items.all()) {
                if (item.exists && item.onTryHeal && item.name !== set.item && canHold(validator, set, item)) gear.push({ item: item.name });
              }
            }
          }
          return gear.flatMap(change => {
            const check = unshownFor(slot, { ...set, ...change }, { returned, steps });
            return values.map(({ patch, max }) => ({ slot, check, max, item: change.item ?? set.item, off: Math.abs(max / now - 1),
              patch: 'item' in change ? { ...patch, ...change } : patch }));
          });
        };
        for (const [key, gains] of Map.groupBy(transfers, line => line.gift.who)) {
          const { gift } = gains.at(-1), by = gift.slot;
          const getters = new Set(gains.map(line => line.slot));
          if (pairedEarly) for (const slot of recipients.get(key) || []) getters.add(slot);
          if (![...getters].some(to => !to.pinned && !to.max)) continue;
          const portion = gift.stay.steps[gift.step - 1];
          if (!portion) continue;
          // If the recipient made the Substitute that paid for a
          // return hit, score both directions at the same maxima.
          if (cover && (cover.slot !== by || !getters.has(backTo.slot))) continue;
          const returned = cover && ((before, line) => before === turns[diff.turn][diff.index - 1] &&
            tagsOf(line).from === tagsOf(diff.expected).from &&
            { who: backTo.who, shares: hp => cover.remainder.sharesOf(cover.remainder.size(hp)) });
          // A supplied team has no editable slot. Its simulator maximum
          // is the only donor option for this fit.
          const theirs = by ? choicesFor(by, true, returned) : [{ max: gift.max, off: 0, check: () => 0 }];
          // Equal amounts can leave different HP for the last transfer.
          // Keep the closest proposal for each response to the recipients.
          const gifts = new Map();
          const missed = read.missedHP(key);
          for (const one of theirs) {
            const loss = portion(one.max), amount = Math.abs(Array.isArray(loss) ? loss[0] : loss);
            const paid = new Map();
            const wrong = (cover ? 0 : one.check(one.max, null, paid)) + missed(one.max);
            const answer = { key, ...one, wrong, amount, paid };
            const id = cover ? one.max : paid.size ? JSON.stringify([amount, ...paid]) : amount;
            gifts.set(id, gifts.has(id) ? nearer(gifts.get(id), answer) : answer);
          }
          // Rank donors together when one recipient needs both. Keep
          // reciprocal transfers separate and fall back to independent
          // guesses if the product is large. No set is ruled out here.
          const options = [...gifts.values()];
          const peer = pairedEarly && !cover && groups.find(g =>
            [...getters].some(to => g.getters.has(to)) && !g.getters.has(by) &&
            !g.donors.some(slot => getters.has(slot)) && g.plans.length * options.length <= 256);
          if (peer) {
            peer.donors.push(by);
            for (const to of getters) peer.getters.add(to);
            peer.plans = peer.plans.flatMap(plan => options.map(x => [...plan, x]));
          } else groups.push({ donors: [by], getters, plans: options.map(x => [x]) });
        }
        // Given all amounts, score each recipient once per maximum.
        // Item Clause links the recipients, so keep an answer per item
        // there and ask Showdown about the combination.
        for (const { donors, getters, plans } of groups) {
          if (![...donors, ...getters].some(slot => slot && (slot === recipient || slot === donor))) continue;
          const each = [...getters].map(slot => choicesFor(slot));
          const all = plans.map(plan => {
            const given = new Map(plan.map(one => [one.key, one]));
            const [one] = plan;
            const score = x => {
              const back = x.slot === backTo?.slot ? one.check(one.max, new Map([[backTo.who, x]])) : 0;
              return { ...x, wrong: x.check(x.max, given) + back };
            };
            let teams = [plan];
            for (const choices of each) {
              const fits = choices.map(score);
              const options = clause ? [...Map.groupBy(fits, x => x.item).values()].map(g => g.reduce(nearer)) : [fits.reduce(nearer)];
              teams = teams.flatMap(team => options.flatMap(x => {
                const next = [...team, x];
                if (clause && x.item && clause.call(validator, next.filter(y => y.slot?.s === x.slot.s), validator.format, {})?.length) return [];
                return [next];
              }));
            }
            return teams.map(parts => ({
              patches: parts.filter(x => x.patch).map(x => [x.slot, x.patch]),
              wrong: parts.reduce((n, x) => n + x.wrong, 0), off: parts.reduce((n, x) => n + x.off, 0),
            })).reduce(nearer, { patches: [], wrong: Infinity, off: Infinity });
          });
          const least = Math.min(...all.map(x => x.wrong));
          found.push(...all.filter(x => x.wrong === least && x.patches.length));
        }
        for (const { patches } of found.sort((a, b) => a.off - b.off).slice(0, 12)) {
          if (done()) return;
          const sets = patches.reduce((sets, [slot, patch]) => replace(sets, slot, {
            ...alone(model, start, slot, patch), ...('item' in patch ? { item: patch.item } : {}),
          }), start.sets);
          if (sets.some((team, s) => !pack(team, s))) continue;
          const paired = await test(sets, start, 'redraw');
          if (!paired) continue;
          if (better(paired.score, next.score)) next = paired;
          if (!further() && readable(paired)) {
            await solveHits(paired, [[false, true], [false, false]]);
            if (!further()) await solveTyped(paired, true);
          }
          if (further()) return;
        }
      } finally { model.destroy(); }
    };
    const solvePaceItems = async () => {
      for (const [slot, items] of paceItems) for (const item of items) {
        if (further() || done()) return true;
        const edited = await test(replace(best.sets, slot, { item }), best);
        if (edited && better(edited.score, next.score)) next = edited;
        if (edited && !further() && readable(edited)) await solveHits(edited);
      }
    };
    const solve = async () => {
      if (solved.has(position)) return;
      solved.add(position);
      const fitted = await solveHits();
      if (await solvePaceItems()) return;
      if (!further()) await tryTurned();
      if (!further()) await solveHealed();
      if (!further()) await solveSwapped(fitted);
      if (!further()) await solveTyped(fitted);
      if (!further() && !pairedEarly) await solvePaired(best);
      // An amount that goes by the maximum alone can be off by a point because only a
      // few maxima print every line. The hits then follow from each of those. That takes
      // many trials, so every order goes first.
      if (!options.solveFirst || further()) return;
      if (missedHit(best, diff, turns, slots)) return solveHolding(fitted);
      const [, kind, who] = diff.expected.split('|');
      const holder = slots.find(x => x.side === identSide(who) && x.name === identName(who));
      if (!HP_FIELD[kind] || !holder || holder.pinned || holder.max || !Number.isFinite(best.score[2])) return;
      // Each maximum played tells more of what share an effect gives, and with it which
      // others are likely.
      const begun = new Set(), likeliest = () => {
        const model = new Battle({ formatid });
        try {
          const patch = begun.size < 12 && likelyHp(model, best, holder).find(patch => !begun.has(JSON.stringify(patch)));
          return patch && begun.add(JSON.stringify(patch)) && alone(model, best, holder, patch);
        } finally { model.destroy(); }
      };
      for (let patch; (patch = likeliest());) {
        if (done()) return;
        const sets = replace(best.sets, holder, patch);
        if (sets.some((team, s) => !pack(team, s))) continue;
        // The hits before it usually need other rolls under another maximum.
        const start = await test(sets, best, 'redraw');
        if (better(start.score, next.score)) next = start;
        if (further()) return;
        if (!readable(start)) continue;
        const fitted = await solveHits(start, [[false, true], [false, false], [false, false, true]]);
        if (!further()) await solveHolding(fitted, [[false, true], [false, false], [false, false, true]]);
        if (further()) return;
      }
    };
    let mended = false;
    // Two actions in the wrong order.
    const actorsOf = d => {
      const lines = [d.expected, d.actual].map(String), opens = lines.every(evolves) ? evolves : opensMoveAct;
      const [first, second] = lines.map(line => opens(line) && line.split('|')[2]);
      return first && second && first !== second ?
        [first, second].map(who => slots.find(x => x.side === identSide(who) && x.name === identName(who))) : [];
    };
    // Two effects of two Pokemon at the end of a turn.
    const closing = d => {
      const [want, got] = [d.expected, d.actual].map(line => String(line).split('|'));
      return [want, got].every(p => p[1]?.startsWith('-') && /^p[12][a-d]: /.test(p[2])) && want[2] !== got[2] && atClose(d, turns) && isLater(d);
    };
    // What only the trial has is not in the wrong place.
    const isLater = ({ turn, index, actual }) => {
      const effect = line => [...line.split('|', 3), tagsOf(line).from].join('|');
      return turns[turn].slice(index + 1).some(line => effect(line) === effect(actual));
    };
    // A hidden choice can skip the second preparation and match
    // one more line than the right choices made in the wrong order.
    // Try the order of the two announcements before anybody acts.
    const preparing = d => {
      const told = line => line?.startsWith('|-singleturn|') && announcedMove(validator.dex, line.split('|'));
      if (!told(d.expected)) return;
      if (told(d.actual) && holderOf(d.actual) !== holderOf(d.expected)) return [d.expected, d.actual];
      const first = turns[d.turn]?.[d.index - 1];
      if (told(first) && holderOf(first) !== holderOf(d.expected)) return [first, d.expected];
    };
    // Two effects of two Pokemon that came in together.
    const arriving = d => {
      if (!String(d.expected).startsWith('|-')) return;
      const before = turns[d.turn].slice(0, d.index), came = new Set();
      for (let k = before.findLastIndex(line => /^\|(?:switch|move)\|/.test(line)); before[k]?.startsWith('|switch|'); k--) came.add(before[k].split('|')[2]);
      if (came.size < 2) return;
      // The second effect can be silent if it ran first, before the
      // other changed the field. Try the order of the two in the log.
      const previous = before.at(-1);
      // An entrant that removes a side condition can prevent the
      // other entrant's effect altogether, leaving no later line.
      const lines = String(d.actual).startsWith('|-') && (d.expected.startsWith('|-sideend|') || isLater(d)) ? [d.expected, d.actual]
        : previous?.split('|')[1] === d.expected.split('|')[1] && [previous, d.expected];
      if (lines) {
        const [first, second] = lines.map(holderOf);
        if (first !== second && came.has(first) && came.has(second)) return lines;
      }
      // Showdown runs simultaneous entrances in one runSwitch action.
      // A follow-up check can concern just its first entrant. If the
      // activation after entry damage is missing, try that holder first.
      const who = holderOf(d.expected);
      if (came.size === 2 && came.has(who) && d.expected.startsWith('|-activate|') &&
          previous?.startsWith('|-damage|') && holderOf(previous) === who) {
        return [d.expected, before.findLast(line => line.startsWith('|switch|') && holderOf(line) !== who)];
      }
    };
    // Two that switch in, where nothing but the Speeds of those they relieve decides who is first.
    const relieving = d => {
      const [want, got] = [d.expected, d.actual].map(line => String(line).split('|'));
      return [want, got].every(p => p[1] === 'switch') && want[2] !== got[2];
    };
    const actors = actorsOf(diff);
    const misplaced = actors.filter(slot => slot && !slot.pinned);
    const tryEarlierItems = async slot => {
      if (!slot.items.length) return false;
      reads ??= await inspectStats(best);
      for (const id of reads.questions.get(`${slot.side}:${slot.i}`) || []) {
        if (await tryChange(slot, { item: validator.dex.items.get(id).name })) return true;
      }
    };
    experiments: {
      // A returning Pokémon can have needed its item to keep the
      // ability Showdown checked when it left several turns ago.
      const returning = ['switch', 'drag'].includes(want[1]) && want[1] === got[1] && want[2] === got[2] &&
        Number.isFinite(best.score[2]) && shownBy(want[2]);
      // A gain between displays can also need earlier rolls
      // and the maximum that works across several returns.
      if (returning && !returning.pinned && validator.dex.abilities.get(best.sets[returning.s][returning.i].ability).onSwitchOut &&
          (await tryEarlierItems(returning) || await tryHistory(await hitsOf(best, diff)))) break experiments;
      // An optional move can make Showdown lower an IV used on this
      // hit. Try the opening spread without that move before changing it.
      if (best.sets === teams && training.evs && want[1] === '-damage') for (const slot of relevant) {
        const set = teams[slot.s][slot.i], moves = !slot.pinned && withoutFillers(set);
        const ivs = moves && training.settled(set).ivs;
        if (!ivs || ivs === set.ivs) continue;
        const hit = (await hitsOf(best, diff)).hits.find(hit => hit.key === position);
        if (![hit?.raises, hit?.against].some(read => read?.slot === slot && ivs[read.stat] < training.ivCap)) continue;
        const patch = { moves, hpType: undefined }, shorter = { ...set, ...patch };
        if (training.settled(shorter) === shorter && await tryChange(slot, patch)) break experiments;
      }
      // An item removed by a hit can itself have powered that hit.
      // Refit the damage before a later reaction hides the removal.
      if (want[1] === 'faint' && got[1] === '-enditem' && got[2] === want[2] &&
          tagsOf(diff.actual).from?.startsWith('move: ') && turns[diff.turn][diff.index - 1]?.startsWith(`|-damage|${got[2]}|`)) {
        const slot = shownBy(got[2]);
        if (slot && !slot.pinned && slot.items.includes('') && toID(best.sets[slot.s][slot.i].item) === toID(got[3]) &&
            await refitHeld([slot], '', { near: true, steps: 2400 })) break experiments;
      }
      // A repeated attack can change power across turns or even
      // within one turn. Refit its rolls with the item from the start.
      if (want[1] === '-damage' && Number.isFinite(best.score[2]) && !tagsOf(diff.expected).from) {
        const before = [...(turns[diff.turn - 2] || []), ...(turns[diff.turn - 1] || []),
          ...turns[diff.turn].slice(0, diff.index)].filter(l => l.startsWith('|move|'));
        const [, , who, move] = before.at(-1)?.split('|') || [];
        const user = who && shownBy(who);
        if (user?.items.length && !user.pinned && before.filter(l => l.startsWith(`|move|${who}|${move}|`)).length > 2) {
          for (const item of validator.dex.items.all().filter(remembersMoves)) {
            const set = best.sets[user.s][user.i];
            if (item.name === set.item || !canHold(validator, set, item)) continue;
            if (!done() && await refitHeld([user], item.name, { near: true, steps: 2400 })) break experiments;
            const trial = !done() && await test(replace(best.sets, user, { item: item.name }), best);
            if (!trial) continue;
            if (better(trial.score, next.score)) next = trial;
            if (!further() && readable(trial)) await solveHits(trial);
            if (further()) break experiments;
          }
        }
      }
      // A hit may take a point off the display in just one log.
      // There is no visible amount to scale in the other one.
      if (want[1] === '-damage' && got[1] === want[1] && got[2] === want[2]) {
        const last = previousHP(want[2], beforeDiff(diff, turns));
        if (last && [hpToken(want), hpToken(got)].includes(hpToken(last))) {
          await solveHits(best);
          if (further() || done()) break experiments;
        }
      }
      // An expiry can come after both holders healed, even though its
      // holder healed first. Try the earlier duration draw with equal
      // action Speeds so the simulator can interleave the effects.
      if (want[1] === '-end' && got[1] === 'upkeep' && validator.dex.conditions.get(want[3]).durationCallback) {
        const [first, second] = turns[diff.turn].slice(diff.index - 2, diff.index).map(line => line.split('|'));
        if (first?.[1] === '-heal' && second?.[1] === '-heal' && first[2] === want[2] && second[2] !== first[2]) {
          const actors = [first, second].map(p => pacedBy(p[2], diff, turns, slots));
          for (const { changes } of (await tiedInvestments(best, actors, diff.turn, training)).slice(0, 3)) {
            const sets = changes.reduce((sets, { slot, patch }) => replace(sets, slot, patch), best.sets);
            if (done()) break experiments;
            const trial = await test(sets, best, 'redraw');
            if (trial && better(trial.score, next.score)) next = trial;
            if (further()) break experiments;
          }
        }
      }
      // A consumed item can select the first eligible move in the set.
      // Put it just ahead of the other candidate first. An earlier
      // use may have picked a third move that still has to come first.
      if (want[1] === '-activate' && want[4] !== got[4] && [1, 2, 3].every(i => want[i] === got[i])) {
        const slot = shownBy(want[2]);
        const moves = slot && !slot.pinned && best.sets[slot.s][slot.i].moves;
        if (moves && moves.includes(got[4]) && moves.indexOf(want[4]) > 0) {
          const rest = moves.filter(m => m !== want[4]), at = rest.indexOf(got[4]);
          if (at > 0 && at < moves.indexOf(want[4]) && await tryChange(slot, { moves: rest.toSpliced(at, 0, want[4]) })) break experiments;
          if (await tryChange(slot, { moves: [want[4], ...rest] })) break experiments;
        }
      }
      const source = tagsOf(String(diff.expected));
      const named = /^item: (.+)$/.exec(source.from)?.[1];
      if (named) {
        const slot = shownBy(source.of || want[2]);
        if (slot && !slot.pinned && slot.items.includes(named) && best.sets[slot.s][slot.i].item !== named &&
            await fitItem(slot, named)) break experiments;
      }
      // A duration item may have given way to one that changed damage
      // or recovery. Refit both the holder’s attacks and its own HP.
      if (training.evs && /^\|-(?:weather\|none|fieldend|sideend)\b/.test(diff.actual)) {
        for (const by of slots) {
          const set = best.sets[by.s][by.i];
          for (const item of set.boxes?.assumedItems || []) {
            if (done()) break experiments;
            if (by.pinned || !item || set.item === item || !by.items.includes(item)) continue;
            const trial = await test(replace(best.sets, by, { item }), best);
            if (!trial) continue;
            if (better(trial.score, next.score)) next = trial;
            if (further()) break experiments;
            if (!Number.isFinite(trial.score[2])) {
              if (await keepOnHolder(trial, by)) break experiments;
              // The displaced item may have set an earlier order.
              const paced = await placed({ trial, moved: [`${by.side}:${by.i}:item`] });
              if (paced && !further()) await solveHits(paced.trial);
              if (further()) break experiments;
              continue;
            }
            const read = await hitsOf(trial, difference(trial)), last = read.lines.at(-1);
            if (last?.slot !== by && last?.hit?.reads[0]?.slot !== by) continue;
            // An ally can reduce only the later hit. Try the restored
            // item with each ally ability that changes this hit.
            if (validator.format.gameType === 'doubles' && last.hit && last.slot) {
              const allies = slots.filter(slot => !slot.pinned && slot.s === last.slot.s && slot !== last.slot)
                .map(slot => ({ slot, field: 'ability', names: slot.abilities.filter(a => a !== trial.sets[slot.s][slot.i].ability) }))
                .filter(({ names }) => names.length);
              const times = allies.length ? await timesOf(trial, allies, last.turn, at => at === last.hit.at) : [];
              for (const [k, rows] of times.entries()) for (const { weights } of rows) for (const ability of weights.keys()) {
                if (await tryChange(allies[k].slot, { ability }, trial)) break experiments;
              }
            }
            // Keep the extender during the retry of earlier hits.
            // A damage item could fit them but lose the duration again.
            retryEarlier(trial);
            // A spread attack or a switch can put several recipients
            // under the damage item. Refit their rolls together.
            if (await refitHeld([by], item, { near: true, steps: 1200 })) break experiments;
          }
        }
      }
      // A refusal to lose an item may be silent with an empty slot.
      if (want[1] === '-activate' && want[3]?.startsWith('ability: ') &&
          validator.dex.abilities.get(want[3].slice(9)).onTakeItem) {
        const holder = shownBy(want[2]);
        if (await occupy(best, holder)) break experiments;
        // An attacker with an item of its own may never try to take this one.
        for (const [, , who] of hitsBeforeEffect()) {
          const by = shownBy(who);
          if (!holder || !by || by.pinned || !by.items.length) continue;
          const set = best.sets[holder.s][holder.i];
          if (!set.item && (holder.pinned || !holder.items.length)) continue;
          const sets = set.item ? best.sets : replace(best.sets, holder, { item: plainItem(set) });
          if (await fitItem(by, '', best, sets)) break experiments;
        }
      }
      // A silent transfer can leave an item unavailable for a later
      // removal or exchange. An unexpected transfer can also take
      // away an item suggested by a later effect. Try occupying the
      // recipient's empty slot before discarding the donor's item.
      const missing = want[1] === '-enditem' && got[1] !== '-enditem' && source.of ||
        want[1] === '-item' && got[1] === '-enditem' && want[2] === got[2] && got.includes('[silent]');
      const donor = got[1] === '-item' && want[1] !== '-item' && shownBy(tagsOf(diff.actual).of);
      const keep = donor && best.sets[donor.s][donor.i].boxes?.assumedItems?.includes(got[3]);
      // A silent transfer on a hit can also take an item away
      // before a later residual. The recipient may be on the bench.
      const residual = want[1] === '-damage' && named && source.from !== tagsOf(String(diff.actual)).from &&
        !!validator.dex.items.get(named).onHit;
      if (residual) {
        // The item may have passed on a hit before either participant
        // switched. Try its possible donors even on the bench. An
        // ability that spared the donor earlier can change the hit.
        const holder = shownBy(want[2]);
        for (const by of slots) {
          const set = best.sets[by.s][by.i];
          if (by === holder || by.pinned || !set.boxes?.assumedItems?.includes(named) || !by.items.includes(named)) continue;
          if (await tryChange(by, { item: named })) break experiments;
          for (const ability of by.abilities) {
            if (ability === set.ability || !validator.dex.abilities.get(ability).onDamage || done()) continue;
            const again = withEquipment(best, [by], { item: named, ability });
            if (await refitChanged(again, { near: true })) break experiments;
          }
        }
      }
      // An unexpected residual can come from an item that moved on
      // contact. Change the guessed donor and refit the hit that passed it.
      const { from: cause, of: giver } = tagsOf(String(diff.actual));
      const passedItem = got[1] === '-damage' && /^item: (.+)$/.exec(cause)?.[1];
      if (passedItem && passedItem !== named && validator.dex.items.get(passedItem).onHit) {
        for (const by of slots) {
          if (by.pinned || !by.items.length || best.sets[by.s][by.i].item !== passedItem) continue;
          if (await tryChange(by, { item: '' }) || await refitHeld([by], '', { near: true })) break experiments;
        }
      }
      const recipients = missing || residual ? (await inspectStats(best)).received : keep ? [shownBy(got[2])] : [];
      for (const slot of recipients) if (await occupy(best, slot)) break experiments;
      // A one-turn priority roll can reverse both moves and residuals.
      // Fitting the moves by a Speed tie first can strand the residuals.
      if (actors[0]?.items.length && !actors[0].pinned && validator.dex.gen <= 3) {
        const slot = actors[0], set = best.sets[slot.s][slot.i];
        const item = pacingItems(slot, set).get('quickclaw');
        if (item && await tryChange(slot, { item })) break experiments;
      }
      // A Pokemon that left in disguise can first show its name off
      // the field, as a target or when the party is cured. Try it on
      // the slot the simulator named, leaving the disguise alone.
      const off = want.findIndex((field, i) => field !== got[i]);
      if (off >= 2 && /^p[12]: ./.test(want[off]) && got[off]?.startsWith(want[off].slice(0, 4)) &&
          want.length === got.length && want.every((field, i) => i === off || field === got[i])) {
        // An unnamed forme prints its base species, even if the set
        // still has the full forme as its placeholder name.
        for (const slot of slots) {
          if (slot.pinned || slot.side !== identSide(got[off])) continue;
          const { name, species } = best.sets[slot.s][slot.i];
          const shown = name && name !== species ? name : validator.dex.species.get(species).baseSpecies;
          if (shown === identName(got[off]) && await tryChange(slot, { name: identName(want[off]) })) break experiments;
        }
      }
      if (await tryFailedMove() || await tryBench() || await tryUntold() || await tryIdle() || await tryBlocked() || await trySame() || !readable(best) && await tryTurned() || await trySealed() || await tryAttacks() || await tryBystanders() || await tryForeseen() || await tryTaste()) break experiments;
      // An earlier refusal can fit by Speed alone. A later one that
      // announces its move can need the original Speed back and a
      // different priority on the earlier turn.
      if (got[1] === 'cant' && got[2] === want[2] && announcedMove(validator.dex, want)) {
        const slot = shownBy(want[2]);
        if (slot && !slot.pinned) {
          const set = best.sets[slot.s][slot.i];
          for (const value of [0, training.cap]) {
            const evs = invest(set.evs, 'spe', value, training.budget);
            const trial = await test(replace(best.sets, slot, { evs }), best);
            if (trial && better(trial.score, next.score)) next = trial;
            if (further() || trial && behind(trial) && await tryOrder(trial)) break experiments;
          }
        }
      }
      // A guessed item can change what weather the user sees when
      // preparing a move, or reactivate its ability as it leaves.
      const missedPreparation = want[1] === '-anim' && got[1] !== '-anim' &&
        turns[diff.turn][diff.index - 1]?.startsWith(`|-prepare|${want[2]}|`);
      const leaving = want[1] === 'switch' && got[1] === '-activate' && want[2].slice(0, 3) === got[2].slice(0, 3);
      // A survival item can stay silent until the hit is strong
      // enough to knock out its holder. Try the attacker's ability
      // and the spread again without that item.
      const survived = training.evs && want[1] === '-damage' && want[3] === '0 fnt' && got[1] === '-damage' &&
        got[2] === want[2] && !source.from && !tagsOf(diff.actual).from;
      if (missedPreparation || leaving || survived) {
        const user = shownBy(leaving ? got[2] : want[2]);
        const item = user?.items.length && !user.pinned && best.sets[user.s][user.i].item;
        const hook = survived ? 'onDamage' : leaving && 'onEnd';
        if (item && (!hook || validator.dex.items.get(item)[hook])) {
          const bare = await test(replace(best.sets, user, { item: '' }), best);
          if (bare && better(bare.score, next.score)) next = bare;
          if (bare && !further() && readable(bare)) {
            await solveHolding(bare, undefined, [`${user.side}:${user.i}:item`]);
            if (!further() && !await mend(bare)) await solveHits(bare);
          }
          if (further()) break experiments;
        }
      }
      // Start with the HP history when the move itself supplies an
      // amount or an earlier common HP ties two histories together.
      if (['-damage', '-heal'].includes(want[1]) && Number.isFinite(best.score[2])) {
        const lines = turns[diff.turn];
        const at = tagsOf(diff.expected).from ? lines.slice(0, diff.index).findLastIndex(line =>
          line.startsWith(`|-damage|${want[2]}|`) && !tagsOf(line).from) : diff.index;
        const previous = lines[at - 1]?.split('|');
        const move = previous?.[1] === 'move' && validator.dex.moves.get(previous[3]);
        if (move?.damage || move?.damageCallback ||
            lines.slice(0, diff.index).some(line => line.startsWith(`|-sethp|${want[2]}|`))) {
          const read = await hitsOf(best, diff);
          if (read.lines.at(-1)?.last?.meets || read.hits.some(h => h.turn === diff.turn && h.index === at &&
              (h.given || move?.damage && h.exact && !h.raises && !h.against))) {
            await solveHits(best, [[true, true], [true, false]]);
            if (further()) break experiments;
          }
        }
      }
      // A guessed item can add a hit on someone else or an extra
      // recovery. Try removing it before changing the order.
      const extraHeal = got[1] === '-heal' && (want[1] !== '-heal' || want[2] !== got[2]);
      if (/^item: /.test(cause) && (giver && giver !== got[2] || extraHeal) && await tryAnnouncement(best)) break experiments;
      // Removing an ability or an item that charged its holder can
      // change an earlier hit. Refit it before changing the next actor.
      const cost = got[1] === '-damage' && /^item: /.test(cause) && !giver && got[2] !== want[2];
      if (cost || /^ability: /.test(cause)) {
        const earlier = [];
        if (await tryAnnouncement(best, new Set(), earlier)) break experiments;
        for (const { trial } of earlier) if (behind(trial)) {
          await solveHits(trial);
          if (further()) break experiments;
        }
      }
      // Earlier hits may already fix both spreads. If this move reads
      // happiness, use Showdown's stronger end and the HP the trial left
      // to bisect the guesses. Only a replay can accept one.
      if (want[1] === '-damage' && got[1] === want[1] && got[2] === want[2] && !tagsOf(diff.expected).from) {
        const [, , who, name] = turns[diff.turn].slice(0, diff.index).findLast(l => l.startsWith('|move|'))?.split('|') || [];
        const strong = name && happinessFor(validator.dex, [name]), slot = strong != null && shownBy(who);
        if (slot && !slot.pinned) {
          // A weaker move can mask both the Attack needed for the
          // user's later moves and the bulk needed for another hit,
          // even if the user has already attacked someone else.
          const first = !turns.slice(0, diff.turn).some(turn => turn.some(l => l.startsWith(`|move|${who}|`)));
          if (first || chaining && training.evs && !shownBy(want[2])?.pinned &&
              turns.slice(diff.turn + 1).some(turn => turn.some(l => l.startsWith(`|-damage|${want[2]}|`) && !tagsOf(l).from))) {
            await solveHits(best, [[false, true], [false, false]]);
            if (further()) break experiments;
          }
          // The weakest end can leave the same display as a nearby
          // choice without forcing a lower Attack on the next hit.
          if (parseInt(want[3]) > parseInt(got[3])) {
            const weak = await test(replace(best.sets, slot, { happiness: 255 - strong }), best);
            if (weak && better(weak.score, next.score)) next = weak;
            if (further()) break experiments;
          }
          for (let lo = 1, hi = 254; lo <= hi && !done();) {
            const happiness = (lo + hi) >> 1;
            const played = await test(replace(best.sets, slot, { happiness }), best);
            if (!played) break;
            if (better(played.score, next.score)) next = played;
            if (further()) break experiments;
            const d = difference(played), actual = d.actual?.split('|');
            if (d.turn !== diff.turn || d.index !== diff.index || actual?.[1] !== '-damage' || actual[2] !== want[2]) break;
            if ((parseInt(actual[3]) < parseInt(want[3])) === (strong === 255)) hi = happiness - 1;
            else lo = happiness + 1;
          }
        }
      }
      // A repeated hit can need an earlier roll to fit the last
      // display, even within one turn. Try those dice first.
      const damaged = line => line.startsWith(`|-damage|${want[2]}|`);
      if (guided && want[1] === '-damage' && !tagsOf(diff.expected).from && Number.isFinite(best.score[2]) &&
          (turns[diff.turn].slice(0, diff.index).filter(damaged).length >= 2 ||
           turns.slice(0, diff.turn).filter(lines => lines.some(damaged)).length >= 2)) {
        await otherRolls(best, trial => {
          if (better(trial.score, next.score)) next = trial;
          return further();
        });
        if (further() || done()) break experiments;
      }
      // A forced choice suggests a lock but does not tell which
      // stat it changed. Refit the hits with the other locks.
      if (want[1] === '-damage' && Number.isFinite(best.score[2]) && slots.some(s => s.guessedLock)) {
        const last = (await hitsOf(best, diff)).lines.at(-1);
        const by = last?.hit?.reads[0]?.slot, set = by?.guessedLock && best.sets[by.s][by.i];
        if (set && validator.dex.items.get(set.item).isChoice) {
          for (const item of validator.dex.items.all()) {
            if (!item.isChoice || item.name === set.item || !canHold(validator, set, item)) continue;
            if (done() || await refitHeld([by], item.name, { near: true, steps: 2400 })) break experiments;
          }
        }
      }
      // A guessed item can build up over earlier attacks. If removing
      // it spoils a previous hit, fit the new history through this one.
      if (want[1] === '-damage' && diff.turn > 1 && Number.isFinite(best.score[2])) {
        for (const slot of relevant) {
          if (slot.pinned || !slot.items.length || !validator.dex.items.get(best.sets[slot.s][slot.i].item).condition?.onTryMove) continue;
          const { hits } = await hitsOf(best, diff);
          if (!hits.some(h => h.turn === diff.turn && h.index === diff.index && h.raises?.slot === slot)) continue;
          const bare = await test(replace(best.sets, slot, { item: '' }), best);
          if (bare && better(bare.score, next.score)) next = bare;
          if (bare && behind(bare) && !done()) await refitHeld([slot], '', { near: true });
          if (further() || done()) break experiments;
        }
      }
      if (await trySparing() || await tryModified() || await tryUnspared() || await tryHealers() || await tryShared()) break experiments;
      // A sequence of recoveries may require exact amounts on
      // earlier hits. An item applied after the roll can produce
      // numbers that scaling the hit before the roll never reaches.
      // A gain on leaving first becomes visible on the next entry.
      if (returning || want[1] === '-heal' && got[1] === want[1] && got[2] === want[2] &&
          Number.isFinite(best.score[2]) && readable(best)) {
        const read = await hitsOf(best, diff), end = read.lines.at(-1);
        const recovered = new Set(read.lines.filter(l => l.who === end?.who && l.hit && l.stay.steps.length)
          .map(l => `${l.turn}|${l.index}`));
        const earlier = end?.step && recovered.size > 1 ? read.hits.filter(h =>
          h.raises?.slot && h.exact?.amounts && recovered.has(h.key)) : [];
        // A fixed loss between two returns can leave just one
        // earlier attack to change.
        const needed = returning && earlier.length < recovered.size ? 1 : 2;
        for (const [slot, hits] of Map.groupBy(earlier, h => h.raises.slot)) {
          if (done() || hits.length < needed || slot.pinned || !slot.items.length) continue;
          const gear = new Map();
          await offerItems(gear, best, slot, hits);
          for (const { names } of gear.get(slot) || []) {
            const item = names.find(name => validator.dex.items.get(name).onModifyDamage);
            if (done() || item && await refitHeld([slot], item, { near: true, steps: 6000 })) break experiments;
          }
        }
      }
      const stopped = [...await flinches(), ...further() ? [] : await missers()];
      if (further() || chaining && stopped.length && await chase(stopped)) break experiments;
      // A type immunity can also be the reason a spread move skipped
      // a recipient. Ask Showdown with other items at the original check.
      // Entry hazards and terrain can read the holder's item
      // directly when checking groundedness.
      const conditionName = want[1] === '-activate' ? want[3]?.replace(/^move: /, '') :
        ['-damage', '-heal'].includes(want[1]) && (got[1] !== want[1] || got[2] !== want[2]) && tagsOf(diff.expected).from;
      const effect = conditionName && validator.dex.conditions.get(conditionName);
      const affected = (effect?.onSwitchIn || effect?.effectType === 'Terrain') && shownBy(want[2]);
      const immune = got[1] === '-immune' && got[2] === want[2] && want[1] !== got[1] && shownBy(got[2]);
      const action = immune && turns[diff.turn].slice(0, diff.index).findLast(l => l.startsWith('|move|'))?.split('|');
      const move = immune ? action?.[3] : want[3];
      // Try a modifier on this attack before giving its target an
      // item that would let other attacks through as well.
      const user = action && shownBy(action[2]);
      if (user && !user.pinned) {
        const edits = user.abilities.filter(a => a !== best.sets[user.s][user.i].ability && validator.dex.abilities.get(a).onModifyMove)
          .map(ability => replace(best.sets, user, { ability }));
        if (await trySecondaries(best, edits)) break experiments;
      }
      const target = affected || immune;
      for (const slot of target ? [target] : spreadParticipants(diff, turns, slots)) {
        if (slot.pinned || !slot.items.length) continue;
        let items, abilities;
        await playedAgain(best, diff.turn, b => {
          const side = b.sides[slot.s], mon = side.pokemon.find(p => p.set === side.team[slot.i]);
          if (!mon) return;
          const { isGrounded, runImmunity } = mon;
          const probing = () => b.turn === diff.turn && (affected ? b.effect?.id === effect.id : b.activeMove?.name === move);
          const changed = (ask, now, names, field) => {
            const answers = withEach(b, mon, names, ask, field);
            return names.filter((_, i) => answers[i] !== now);
          };
          if (!affected) mon.runImmunity = function (source, message) {
            const hit = runImmunity.call(this, source, message);
            if (!hit && !items?.length && probing()) {
              // A constant false handler is still a handler.
              items = changed(() => runImmunity.call(mon, source), hit,
                b.dex.items.all().filter(item => item.onNegateImmunity !== undefined).map(item => item.name));
            }
            return hit;
          };
          mon.isGrounded = function (...args) {
            const ask = () => isGrounded.apply(this, args), now = ask();
            if (!items && probing()) {
              if (mon.item && withEach(b, mon, [''], ask)[0] !== now) items = [''];
              else items = changed(ask, now, b.dex.items.all().map(item => item.name));
              // The item may explain a later announcement. Keep it
              // if a different ability changes the same grounding check.
              const set = best.sets[slot.s][slot.i];
              if (set.boxes?.assumedItems?.includes(set.item)) abilities = changed(ask, now, slot.abilities, 'ability');
            }
            return now;
          };
        });
        for (const ability of abilities || []) if (await tryChange(slot, { ability })) break experiments;
        // A guessed item can prevent a hazard without changing
        // groundedness, even when the previous entrant's effects
        // have already matched in full.
        if (affected && !items?.includes('') && best.sets[slot.s][slot.i].item && (effect.onSwitchIn || arriving(diff))) {
          items = ['', ...(items || [])];
        }
        for (const item of items || []) {
          if (done()) break experiments;
          const trial = await test(replace(best.sets, slot, { item }), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          if (await displacedProtection(trial, slot)) break experiments;
          // Restoring the targets can displace an item that
          // accounted for an earlier hit. Refit it with the new item.
          if (!further() && readable(trial)) await solveHits(trial);
          // Restoring a missing end-of-turn effect can put it ahead of another.
          if (!further() && closing(difference(trial)) && await tryOrder(trial)) break experiments;
          if (!further() && (arriving(difference(trial)) || actorsOf(difference(trial)).includes(slot))) await placed({ trial, moved: [] });
          if (further()) break experiments;
        }
      }
      // A refused HP comparison can need both maxima to change.
      if (weighsHP(validator.dex, diff, turns)) {
        await solveHits();
        if (further()) break experiments;
      }
      // Even if only one type fits, earlier hits can fix the user's
      // Attack while the power of this move still varies with its IVs.
      if (validator.dex.gen < 6 && want[1] === '-damage' && Number.isFinite(best.score[2]) && !tagsOf(diff.expected).from) {
        const [, , who, name] = turns[diff.turn].slice(0, diff.index).findLast(l => l.startsWith('|move|'))?.split('|') || [];
        const slot = shownBy(who), set = slot && !slot.pinned && best.sets[slot.s][slot.i];
        const selected = set && set.moves.find(move => move.startsWith(`${name} `) && validator.dex.moves.get(move).id === toID(name));
        // A single effectiveness message covers distinct damage multipliers.
        // Try the other one before changing the target's earlier hits.
        if (selected && parseFloat(want[3]) > 0 && /^\|-(supereffective|resisted)\|/.test(turns[diff.turn][diff.index - 1])) {
          const target = best.sets[Number(want[2][1]) - 1]?.find(s => (s.name || s.species) === identName(want[2])), { dex } = validator;
          if (target) {
            const { types } = dex.species.get(target.species);
            const effect = name => dex.getEffectiveness(dex.moves.get(name).type, types);
            const before = effect(selected), index = set.moves.indexOf(selected);
            for (const patch of typed(slot)) {
              if (!patch.moves) continue;
              const after = effect(patch.moves[index]);
              if (after === before || Math.sign(after) !== Math.sign(before)) continue;
              if (Math.sign(after - before) !== Math.sign(parseFloat(got[3]) - parseFloat(want[3]))) continue;
              const trial = await test(replace(best.sets, slot, patch), best);
              if (!trial) continue;
              if (better(trial.score, next.score)) next = trial;
              if (further()) break experiments;
              // A knockout hides how far the stronger variant overshot.
              // Refit it too when the two hits bracket the recorded HP.
              const changed = difference(trial);
              if (!better(trial.score, best.score) && !(changed.turn === diff.turn && changed.index === diff.index &&
                  changed.actual === `|-damage|${want[2]}|0 fnt` && parseFloat(got[3]) > parseFloat(want[3]))) continue;
              await solveHits(trial, [[false, true]]);
              if (further()) break experiments;
            }
          }
        }
        // A stat change or a new target can distinguish two categories
        // that fit the first hit. Adjust the power with the category.
        const repeated = `|move|${who}|${name}|`;
        if (selected && !weatherAt(diff, turns, validator.dex) && turns.slice(0, diff.turn).some(lines => lines.some(line => line.startsWith(repeated)))) {
          const index = set.moves.indexOf(selected);
          for (const patch of typed(slot)) {
            if (!patch.moves || validator.dex.moves.get(patch.moves[index]).category === validator.dex.moves.get(selected).category) continue;
            const model = new Battle({ formatid });
            try {
              for (const [i, stat] of STAT_IDS.entries()) for (const second of STAT_IDS.slice(0, i)) {
                const edited = typedSpread(model, training.settled(set), patch.moves[index], training, unread(slot, diff), [stat, second]);
                if (edited && await tryChange(slot, { ...patch, ...edited })) break experiments;
              }
            } finally { model.destroy(); }
            break;
          }
        }
        // Another type can change which attacking stat Showdown reads.
        // Try the user's other abilities with that change before fitting IVs.
        if (selected && slot.abilities.length > 1) {
          const index = set.moves.indexOf(selected);
          for (const patch of typed(slot)) {
            if (!patch.moves || validator.dex.moves.get(patch.moves[index]).category === validator.dex.moves.get(selected).category) continue;
            for (const ability of slot.abilities) {
              if (ability !== set.ability && await tryChange(slot, { ...patch, ability })) break experiments;
            }
          }
        }
        if (selected && turns.slice(0, diff.turn).some(lines => lines.some(line => {
          if (!line.startsWith(`|move|${who}|`)) return false;
          const move = line.split('|')[3];
          return move !== name && validator.dex.moves.get(move).category === validator.dex.moves.get(selected).category;
        }))) {
          const own = TeamValidator.fillStats(training.settled(set).ivs, training.ivCap);
          const singles = STAT_IDS.map(stat => ({ ...own, [stat]: own[stat] ^ 2 }));
          for (const ivs of singles) if (await tryChange(slot, { ivs })) break experiments;
          // Two IVs can change the power further while leaving the
          // stat used by the earlier attack intact.
          for (const [i, ivs] of singles.entries()) for (const stat of STAT_IDS.slice(0, i)) {
            if (await tryChange(slot, { ivs: { ...ivs, [stat]: own[stat] ^ 2 } })) break experiments;
          }
        }
      }
      const mistyped = mistypedBy(diff, turns, slots, validator.dex);
      if (mistyped && !mistyped.pinned) {
        const { dex } = validator, made = [], { moves: held, ivs, hpType: own } = best.sets[mistyped.s][mistyped.i];
        const hit = best.sets[Number(want[2]?.[1]) - 1]?.find(set => (set.name || set.species) === identName(want[2]));
        const damage = want[1] === '-damage' && got[1] === '-damage';
        const { types } = dex.species.get(hit?.species), weather = damage && weatherAt(diff, turns, dex);
        const effect = ({ type }) => dex.getImmunity(type, types) ? Math.sign(dex.getEffectiveness(type, types)) : null;
        const inWeather = move => {
          let times = 1;
          weather.onWeatherModifyDamage.call({ debug() {}, chainModify: by => { times = Array.isArray(by) ? by[0] / by[1] : by; } }, 1,
            { effectiveWeather: () => weather.id }, { effectiveWeather: () => weather.id, hasItem: () => false }, { ...move });
          return times;
        };
        const shown = ({ moves, hpType }) => {
          const j = moves?.findIndex(move => !held.includes(move)), now = own || dex.getHiddenPower({ hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31, ...ivs }).type;
          const [move, before] = (moves ? [moves[j], held[j]] : [hpType, now].map(type => `Hidden Power ${type}`)).map(name => dex.moves.get(name));
          if (!hit) return false;
          if (damage) {
            // The same effectiveness line covers both a single and a
            // double weakness or resistance. Try the other magnitude.
            if (effect(move) !== effect(before)) return false;
            const direction = Math.sign(parseFloat(got[3]) - parseFloat(want[3]));
            return direction && (Math.sign(dex.getEffectiveness(move, types) - dex.getEffectiveness(before, types)) === direction ||
              weather && Math.sign(inWeather(move) - inWeather(before)) === direction);
          }
          return effect(move) === (want[1] === '-immune' ? null : { '-supereffective': 1, '-resisted': -1 }[want[1]] ?? 0);
        };
        // An ability of the one it hit can go by the type as well (Thick Fat).
        const struck = weather && slots.find(x => !x.pinned && x.side === identSide(want[2]) && x.name === identName(want[2]));
        const abilities = struck ? struck.abilities.filter(ability => toID(ability) !== toID(hit.ability)) : [];
        for (const patch of typed(mistyped).filter(shown)) {
          for (const ability of ['', ...abilities]) {
            const sets = replace(best.sets, mistyped, patch);
            const trial = !done() && await test(ability ? replace(sets, struck, { ability }) : sets, best);
            if (!trial) continue;
            if (better(trial.score, next.score)) next = trial;
            if (further()) break experiments;
            if (readable(trial)) made.push({ trial, moved: [`${mistyped.side}:${mistyped.i}:swap`] });
          }
        }
        // Its IVs can undo an earlier hit, which the chain then mends.
        if (chaining && made.length &&
          await chase(made.sort((a, b) => better(a.trial.score, b.trial.score) ? -1 : 1).slice(0, 8))) break experiments;
        for (const { trial } of weather ? made : []) {
          await solveHits(trial);
          if (further()) break experiments;
        }
      }
      // If the Substitute broke too soon or too late, refit earlier
      // hits with the maker's maximum held at the appropriate end.
      const cover = missedCover(diff);
      if (cover) {
        const endpoint = async (base, who, high, retry) => {
          const slot = who && shownBy(who);
          if (!slot || slot.pinned || slot.max || done()) return;
          const set = base.sets[slot.s][slot.i];
          const patch = extremes(slot, set, 'hp', validator.dex, set.nature, training)[high ? 0 : 1];
          const trial = await test(replace(base.sets, slot, patch), base, retry);
          if (!trial) return;
          if (better(trial.score, next.score)) next = trial;
          if (!further() && trial.score[0] < diff.turn && readable(trial)) {
            return solveHits(trial, [[false, true], [false, false]]);
          }
        };
        const maker = makerBefore(turns, diff.turn, diff.index, cover[2]);
        const read = readable(best) && await hitsOf(best, diff);
        const hit = read && read.hits.find(x => x.turn === diff.turn && x.index === diff.index && (x.coverHP || x.coverSpeed));
        if (hit && !done()) {
          for (const sets of coverChanges(best, read, hit, maker && shownBy(maker), cover[1] === 'activate')) {
            const trial = await test(sets, best);
            if (trial && better(trial.score, next.score)) next = trial;
            if (further() || done()) break experiments;
          }
        }
        const fit = await endpoint(best, maker, cover[1] === 'activate');
        // An earlier transfer onto the maker may now need a different
        // maximum on the other participant, too.
        if (fit && !further() && fit.score[0] < diff.turn && Number.isFinite(fit.score[2])) {
          const d = difference(fit);
          const giver = d.expected?.startsWith('|-heal|') && drained(turns[d.turn]?.[d.index - 1], d.expected);
          if (giver) await endpoint(fit, giver, gainOff(d, turns)?.[0] > 1, 'redraw');
        }
        if (further()) break experiments;
      }
      if (!Number.isFinite(best.score[2]) && (missingBoost || String(diff.actual).startsWith('|-'))) {
        const made = await tryBest();
        if (further() || chaining && await chase(made)) break experiments;
      }
      // HP shown as one comes back is what it left with and what its ability gave it
      // on the way out (Regenerator).
      const returned = [];
      if (chaining && returning && !returning.pinned) {
        const model = new Battle({ formatid });
        try { returned.push(...await swaps(model, [returning])); } finally { model.destroy(); }
        if (further()) break experiments;
      }
      // Two effects of two Pokemon at the end of a turn or as they come in: nothing but who was faster.
      if (closing(diff) || arriving(diff) || preparing(diff)) {
        const model = new Battle({ formatid });
        try {
          const step = await allInOrder(model, { trial: best, moved: [] });
          if (step && better(step.trial.score, next.score)) next = step.trial;
          // The Speeds that put them in order can have taken points that a hit before was fitted with.
          if (step && !further() && readable(step.trial)) await solveHits(step.trial);
          if (!step && exposed && !further()) {
            const undone = [];
            await tryAnnouncement(exposed, new Set(), undone);
            for (const edit of undone) if (!further()) await solveHits(edit.trial);
          }
          if (!further() && !chaining) await tryPacers(model);
        } finally { model.destroy(); }
        if (further()) break experiments;
      }
      // A crystal can give the same move from two different categories.
      // Let the simulator reread which stats the hit uses before fitting it
      // together with the other hits, even if the change loses an earlier HP line.
      if (order === 'chain' && want[1] === '-damage') for (const slot of relevant) {
        const set = best.sets[slot.s][slot.i];
        if (slot.pinned || !set.boxes?.zOptions?.length) continue;
        const base = poweredChoice(best, slot, validator.dex);
        if (!base) continue;
        for (const patch of alternateBases(set, name => validator.dex.moves.get(name).category !== base.category)) {
          if (done()) break experiments;
          const trial = await test(replace(best.sets, slot, patch), best, 'redraw');
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          if (!further() && readable(trial)) await solveHits(trial);
          if (further()) break experiments;
        }
      }
      // Try the priority of a choice the log never named before changing
      // Speeds and having to refit all the hits those spreads took.
      if (actors.length && await tryStopped(best, [want, got], actors)) break experiments;
      if (order === 'chain') {
        // Late in a long battle any change to one set moves a hit somewhere before it, so the
        // spreads for all of them together come first.
        // A transfer can need both maxima and the hits preceding it.
        const transfer = want[1] === '-heal' && drained(turns[diff.turn]?.[diff.index - 1], diff.expected) ||
          want[1] === '-damage' && felled(diff, turns) && earlierDonor((await hitsOf(best, diff)).lines.at(-1));
        if (options.solveFirst || (transfer || best.score[0] >= LATE) && readable(best)) await solve();
        if (further() || want[1] === '-damage' && await tryTurned(true) || await chase()) break experiments;
        const model = new Battle({ formatid });
        try { if (await chase([...returned, ...await swaps(model)])) break experiments; } finally { model.destroy(); }
        await solve();
        break experiments;
      }
      if (!actors.length && await tryUnlocked()) break experiments;
      // They need a move nothing showed, or other Speeds, or another ability,
      // before any item is worth a trial.
      if (chaining && actors.length) {
        const model = new Battle({ formatid });
        try { if (await tryLater(model) || await tryUnlocked()) break experiments; } finally { model.destroy(); }
        // Other Speeds move what is left for the hits, so solve them all together.
        if (actors.every(Boolean) && !solved.has(position)) {
          solved.add(position);
          await solveHits(best, [[false, true, true], [true, true, true], [true, false, true]]);
          if (further()) break experiments;
        }
      }
      if (!chaining && actors.length) {
        const model = new Battle({ formatid });
        try {
          if (await tryLater(model) || await tryUnlocked()) break experiments;
          const step = await inOrder(model, { trial: best, moved: [] }) || await allInOrder(model, { trial: best, moved: [] });
          if (step && better(step.trial.score, next.score)) next = step.trial;
          if (!further()) await tryPacers(model);
          if (!further()) await swaps(model, misplaced);
        } finally { model.destroy(); }
        if (further()) break experiments;
      }
      // The order of two switches says nothing but who was faster.
      if (relieving(diff)) {
        const model = new Battle({ formatid });
        try {
          const step = await allInOrder(model, { trial: best, moved: [] });
          if (step && better(step.trial.score, next.score)) next = step.trial;
          if (!further() && chaining && !solved.has(position)) {
            solved.add(position);
            await solveHits(best, [[false, true, true], [true, true, true], [true, false, true]]);
          }
          if (!further()) await tryPacers(model);
        } finally { model.destroy(); }
        if (further()) break experiments;
      }
      // A refused choice names the slot to change. Start there once the ordinary
      // edits have had their turn: a sweep over items leaves nothing for it.
      if (named || chaining && diff.refused?.length) {
        mended = true;
        if (await mendRefused()) break experiments;
      } else if (chaining) {
        const model = new Battle({ formatid }), made = returned, told = [], held = [];
        try {
          made.push(...await swaps(model));
          if (await together(model, true)) break experiments;
          made.push(...await facing());
          held.push(...await spared(model));
          made.push(...held);
          if (further()) break experiments;
          if (field && await tryAnnouncement(best, new Set(), told)) break experiments;
          made.push(...told);
          const step = await allInOrder(model, { trial: best, moved: [] });
          if (step && better(step.trial.score, next.score)) next = step.trial;
          else if (step) made.push(step);
          if (!further() && actors.every(Boolean) && crossed.size) await tryPacers(model);
        } finally { model.destroy(); }
        if (further() || await chase(made)) break experiments;
        // The item that makes an effect last can be right although the hits then need more
        // than one other change, and so can one that a Knock Off does not take.
        const missing = new Map([...told, ...held].filter(x => Number.isFinite(x.trial.score[2]))
          .reverse().map(x => [`${x.moved} ${x.trial.score} ${difference(x.trial).actual}`, x]));
        for (const { trial, moved } of [...missing.values()].reverse().slice(0, 4)) {
          const solved = await solveHits(trial);
          if (further()) break experiments;
          await solveHolding(solved, undefined, moved);
          if (further()) break experiments;
        }
        // So can one that Showdown asked about here by its name (Heavy-Duty Boots), where the
        // hits before were fitted with another.
        const { equipment } = actors.length ? { equipment: new Map() } : await inspectStats(best);
        for (const slot of relevant.filter(x => !x.pinned && x.items.length)) {
          const asked = [...equipment.get(`${slot.side}:${slot.i}`) || []].sort((a, b) => b[0] - a[0]).flatMap(([, events]) => [...events]);
          for (const id of [...new Set(asked.filter(event => /^#item:\w/.test(event)).map(event => event.slice(6)))].slice(0, 6)) {
            const item = validator.dex.items.get(id);
            const trial = !done() && item.exists && toID(best.sets[slot.s][slot.i].item) !== id && await test(replace(best.sets, slot, { item: item.name }), best);
            if (!trial) continue;
            // It can be all that was wrong.
            if (better(trial.score, next.score)) next = trial;
            if (further()) break experiments;
            if (!readable(trial) && await solveWithout(trial, slot)) break experiments;
            if (!readable(trial) || !Number.isFinite(trial.score[2])) continue;
            await solveHits(trial);
            if (further()) break experiments;
          }
        }
      }
      if (!guided && await tryOrder(best)) break experiments;
      const undone = [];
      if (await tryAnnouncement(best, new Set(), undone)) break experiments;
      // An item that told of itself (Life Orb) was guessed for the hits before it. Those are
      // solved again without it, and can then ask for another one. The same goes for an
      // ability (Solar Power), in whose place its holder has another. Without the one, the
      // other can tell of itself there.
      const bared = async (from, before = '') => {
        const { actual } = difference(from), told = String(actual).split('|'), { from: cause, of: giver } = tagsOf(String(actual));
        // A damaging ability and a taken item can both name their
        // holder last, even without a position after a knockout.
        const said = [cause, ['-item', '-enditem'].includes(told[1]) && `item: ${told[3]}`, told[1] === '-ability' && `ability: ${told[3]}`];
        const by = shownBy(giver);
        const teller = by && ['ability', 'item'].some(field => said.includes(`${field}: ${from.sets[by.s][by.i][field]}`)) ? by : shownBy(told[2]);
        for (const field of teller && !teller.pinned ? ['item', 'ability'] : []) {
          const { [field]: now, ability } = from.sets[teller.s][teller.i], abilities = teller.abilities.filter(other => toID(other) !== toID(ability)).map(ability => ({ ability }));
          // One that it is known to hold can say nothing beside another ability (Sheer Force).
          const others = field === 'item' && teller.items.length ? [{ item: '' }] : abilities;
          const key = `${position}|${before}${now}`;
          if (!now || !others.length || solved.has(key) || !said.includes(`${field}: ${now}`)) continue;
          solved.add(key);
          for (const other of others) {
            let bare = await test(replace(from.sets, teller, other), from, 'redraw');
            if (bare && better(bare.score, next.score)) next = bare;
            if (further()) return true;
            // Taking away an item shown on the recipient can first
            // disturb the former holder's place in an earlier turn.
            if (bare && by === teller && told[1] === '-item' && field === 'item' && !readable(bare)) {
              const paced = await placed({ trial: bare, moved: [`${by.side}:${by.i}:swap`] });
              if (further()) return true;
              if (paced) bare = paced.trial;
            }
            if (bare && readable(bare)) {
              bare = await solveHits(bare);
              if (!further()) await solveSwapped(bare);
            }
            // Only after refitting the first holder's hit can a
            // different holder be named at the same announcement.
            if (bare && !before && !further() && !readable(bare)) await bared(bare, `${now}|`);
            if (further()) return true;
          }
        }
        return false;
      };
      if ((chaining || got[1] === '-item' && giver) && await bared(best)) break experiments;
      // What was announced may have been guessed for an earlier amount, which
      // then needs other stats.
      if (chaining && await chase(undone.sort((a, b) => better(a.trial.score, b.trial.score) ? -1 : 1).slice(0, 8))) break experiments;
      // A small residual discrepancy can be the first visible sign
      // that two otherwise indistinguishable HP maxima differ. Nearby
      // maxima come from the simulator, including at a zero HP spend:
      // first of all those that print the most of what was shown.
      if (best.score[2] >= -2 && best.score[2] < 0) {
        const [, kind, who] = diff.expected.split('|');
        // The second half of a shared HP change can be the first
        // discrepancy even when only the other maximum needs to move.
        const pair = kind === '-sethp' && splitOff(best, diff, turns, channel);
        // A public nickname can refer to either of two regional
        // formes. Try the nearby maxima on both candidate slots.
        for (const name of pair ? pair.times.keys() : [who]) for (const slot of pair ? slots : relevant) {
          if (!HP_FIELD[kind] || slot.side !== identSide(name) || slot.name !== identName(name) || slot.pinned || slot.max) continue;
          const set = best.sets[slot.s][slot.i];
          const model = new Battle({ formatid }), likely = likelyHp(model, best, slot);
          model.destroy();
          // A whole run of neighbours can leave the same display.
          // Try the farthest equally good maximum after the nearest.
          if (likely.length > 16) likely.splice(1, 0, likely.pop());
          if (likely.length < 16) likely.push(...nearbyHp(formatid, set, training));
          for (const patch of likely.slice(0, 16)) {
            if (await tryChange(slot, patch)) break experiments;
          }
        }
      }
      // If earlier hits already pin the holder's bulk quite closely, a
      // later display can need a new nature AND a compensating investment.
      // Ask the simulator about just that holder before trying all orders.
      if (order === 'guided' && !training.evs && Number.isFinite(best.score[2]) &&
          (want[1] === '-heal' || want[1] === '-sethp' || want[1] === '-damage' && tagsOf(diff.expected).from) &&
          !fitted.has(position)) {
        fitted.add(position);
        const holder = relevant.find(x => x.side === want[2].slice(0, 2) && x.name === want[2].slice(5));
        if (holder && !holder.pinned) {
          const stop = () => done() || work.passes >= 24 * budgetScale;
          for await (const [edit] of fitSpreads(best, [holder], options, work, stop)) {
            if (await tryChange(holder, edit.patch)) break experiments;
          }
        }
      }
      if (!mended && await mendRefused()) break experiments;
      for (const slot of relevant) {
        const { s, i } = slot;
        for (const patch of namedStatTrials(diff, slot, best.sets[s][i], validator.dex, options.sets[s][i].nature, training)) {
          if (await tryChange(slot, patch)) break experiments;
        }
        const first = retreats.length;
        for (const patch of [...typed(slot), ...unseen(slot)]) if (await tryChange(slot, patch)) break experiments;
        // Another variant can have been taken to explain an earlier hit that
        // was the item's or the spread's doing. From each that falls short of
        // that hit's amount alone, try those with it.
        for (const { trial } of retreats.slice(first)) {
          for (const item of slot.items) if (await tryChange(slot, { item }, trial)) break experiments;
          for (const { evs, nature } of slot.guesses) if (await tryChange(slot, { evs, nature }, trial)) break experiments;
        }
        for (const patch of alternateBases(best.sets[slot.s][slot.i])) if (await tryChange(slot, patch)) break experiments;
      }
      for (const slot of relevant) {
        for (const item of slot.items) if (await tryChange(slot, { item })) break experiments;
        for (const ability of slot.abilities) if (await tryChange(slot, { ability })) break experiments;
      }
      if (turned.length) {
        const model = new Battle({ formatid });
        try {
          if (await together(model)) break experiments;
        } finally { model.destroy(); }
      }
      for (const slot of relevant) {
        for (const spread of slot.guesses) if (await tryChange(slot, spread)) break experiments;
      }
      if (guided && await tryOrder(best)) break experiments;
      reads ??= await inspectStats(best);
      const { equipment } = reads;
      // An item that matched an earlier hit can announce itself on the
      // very next line. Try other items with the same callbacks actually
      // consulted by Showdown before exploring unrelated holders.
      const actual = String(diff.actual || '');
      const [, kind, who, name] = actual.split('|');
      const announced = ['-item', '-enditem'].includes(kind) ? name : /^item: (.+)$/.exec(tagsOf(actual).from)?.[1];
      if (announced) {
        const holder = relevant.find(slot => slot.side === who?.slice(0, 2) && slot.name === who.slice(5) &&
          toID(best.sets[slot.s][slot.i].item) === toID(announced));
        if (holder) {
          const reads = equipment.get(`${holder.side}:${holder.i}`);
          for (const item of holder.extraItems(reads, announced).slice(0, 16)) {
            if (await tryChange(holder, { item })) break experiments;
          }
        }
      }
      if (!namesActor || field) for (const slot of slots) if (await tryEarlierItems(slot)) break experiments;
      const extras = new Map(relevant.map(slot => [slot, slot.extraItems(equipment.get(`${slot.side}:${slot.i}`))]));
      const missedBy = missedHit(best, diff, turns, slots);
      // When changing either stat alone falls short, try both ends
      // together. Showdown decides whether any roll then fits.
      const tryEnds = async () => {
        if (!training.evs) return false;
        // A survival item can announce itself before the damage line.
        // Try a weaker hit even though no HP figure is available yet.
        const held = want[1] === '-damage' && got[1] === '-enditem' && want[2] === got[2] &&
          validator.dex.items.get(got[3]).onDamage;
        if (!missedBy && !held) return false;
        const pair = reads.readings(missedBy ? missedBy.target : shownBy(want[2])).filter(r => r.calculation);
        if (pair.length === 2 && pair[0].slot === pair[1].slot) {
          if (pair[0].stat === pair[1].stat) return false;
          // Both inputs can belong to the same set. Free the points
          // from one before raising the other under a single nature.
          const [high, low] = pair[0].raises === Boolean(missedBy?.more) ? pair : pair.slice().reverse();
          const { slot } = high, set = best.sets[slot.s][slot.i], { dex } = validator;
          const nature = options.sets[slot.s][slot.i].nature ||
            dex.natures.all().find(n => n.plus === high.stat && n.minus === low.stat)?.name;
          const lowered = extremes(slot, set, low.stat, dex, nature, training)[1];
          const raised = lowered && extremes(slot, { ...set, ...lowered }, high.stat, dex, nature, training)[0];
          return raised && tryChange(slot, raised);
        }
        if (pair.length === 2) {
          const [a, b] = pair.map(({ slot, stat, raises }) => ({ slot, stat,
            patch: extremes(slot, best.sets[slot.s][slot.i], stat, validator.dex,
              options.sets[slot.s][slot.i].nature, training)[raises === Boolean(missedBy?.more) ? 0 : 1] }));
          if (!a.patch || !b.patch) return false;
          if (await tryChange(a.slot, a.patch, best, b)) return true;
          // An event ability can force a high IV. Another ability may
          // change nothing on its own but allow the lower stat we need.
          const [{ slot, stat, patch }, other] = pair[0].raises === Boolean(missedBy?.more) ? [b, a] : [a, b];
          const set = best.sets[slot.s][slot.i];
          if (!training.ivsOf(set, stat, true)[0]) return false;
          for (const ability of slot.abilities) {
            const iv = training.ivsOf({ ...set, ability }, stat)[0];
            if (iv >= patch.ivs[stat]) continue;
            if (await tryChange(slot, { ...patch, ability, ivs: { ...patch.ivs, [stat]: iv } }, best, other)) return true;
          }
        }
      };
      // A later heal from a move may need the current spreads. Try a single
      // item that changed this hit in the simulator before moving both stats.
      const heals = missedBy && training.evs && turns[diff.turn]?.some((line, i) => i > diff.index &&
        line.startsWith(`|-heal|${want[2]}|`) && !line.includes('|[from]'));
      if (!heals && await tryEnds()) break experiments;
      for (const read of missedBy ? reads.readings(missedBy.target) : []) {
        const { by } = read;
        const list = extras.get(by);
        if (list?.length > 1) {
          const fits = await itemsFor(best, read, missedBy, diff.turn, list);
          hitItems.set(by, fits);
          if (heals && fits.length && await tryChange(by, { item: fits[0] })) break experiments;
          extras.set(by, [...new Set([...fits, ...list])]);
        }
      }
      if (heals && await tryEnds()) break experiments;
      // Try the neighbouring spreads before replaying a list of items
      // when the simulator found none that moved this hit the right way.
      const statsFirst = hitItems.size && [...hitItems.values()].every(list => !list.length);
      if (statsFirst && await tryStats()) break experiments;
      for (let i = 0; i < 16; i++) {
        for (const [slot, list] of extras) {
          if (list[i] && await tryChange(slot, { item: list[i] })) break experiments;
        }
      }
      if (!statsFirst && await tryStats()) break experiments;
      for (const slot of relevant) {
        for (const item of slot.items) {
          for (const spread of slot.guesses.slice(0, 3)) if (await tryChange(slot, { item, ...spread })) break experiments;
        }
      }
      if (next !== best) break experiments;
      for (const [slot, list] of extras) {
        for (const item of list.slice(16)) if (await tryChange(slot, { item })) break experiments;
      }
    }
    if (!further() && itemFallback) next = itemFallback;
    if (next === best && !done()) {
      const full = await test(best.sets, best, 'full');
      if (better(full.score, best.score)) next = full;
    }
    // A redraw can fit an isolated share with no spread change.
    // If it cannot, revisit the original hit with its recipient.
    if (next === best && fixedShare && !retriedRolls && !done()) await solveHits(best);
    if (next === best) break;
    best = next;
  }
  const unknownSpreads = sets => sets.map((team, s) => team.map((set, i) => withBoxes(set, {
    nature: options.sets[s][i].nature, evs: options.sets[s][i].evs,
  })));
  if (propose && !best.built.report.complete &&
      Number.isFinite(best.score[2]) && Date.now() < deadline) {
    onProgress('Trying the simulator’s stat constraints under the current equipment guesses.');
    // Two hidden parties make a joint nature search expensive. Use
    // their trial natures as a starting hypothesis for this pass only.
    const candidate = await propose(known.some(Boolean) ? unknownSpreads(best.sets) : best.sets);
    for (const k of Object.keys(work)) work[k] += candidate.work[k] || 0;
    if (candidate.built?.inputLog?.length && (candidate.built.report.complete ||
        candidate.built.report.diffs?.length && better(score(candidate.built, channel), best.score)) && Date.now() < deadline) {
      const players = playerOptionsFromInputLog(candidate.built.inputLog);
      const proposed = best.sets.map((team, s) => {
        if (known[s]) return team;
        const from = Teams.unpack(players[s].team);
        return team.map((set, i) => withBoxes(set, { evs: fullEvs(from[i].evs), nature: from[i].nature }));
      });
      // Take only the investments. Keep the original sets, let the
      // format validator see the whole team, then try the candidate's
      // dice with no inherited proofs or exact lines.
      const fresh = await test(proposed, candidate, 'redraw');
      if (fresh && better(fresh.score, best.score)) best = fresh;
    }
  }
  const sets = unknownSpreads(best.sets);
  const picks = best.sets.map((team, s) => team.map((set, i) => ({
    ...fullEvs(set.evs), ...(!sets[s][i].nature ? { nature: set.nature } : {}),
  })));
  onProgress(`${trials()} trial teams: ${best.built.report.complete ? 'rebuilt' : 'stopped at turn ' + best.score[0]}`);
  return { sets, picks, built: best.built, work, capped: done(), resume: best };
}
