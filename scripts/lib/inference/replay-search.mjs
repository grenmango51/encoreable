/**
 * Find one playable completion of a closed replay. The order and size of
 * this search affect the branch we find, never the possibilities we keep.
 * Every trial plays the choices and dice through Showdown. Reuse an earlier
 * trial's pins only as a starting point for the next replay.
 */
import { createRequire } from 'module';
import { baseFormat, expandedFormat } from '../formats.mjs';
import { battleLines, unmaskIllusion } from '../protocol.mjs';
import { HP_FIELD, ROLLS, SOFT_PRETURN, heldHit, hpRank, identName, identSide, identSlot, opensMoveAct, reconstruct, splitTurns, switchAfter, tagsOf } from '../reconstruct.mjs';
import { maxHpFromLog, playerOptionsFromInputLog } from '../replay-source.mjs';
import { effectMatchesLooked, installClosedLookups } from './equipment.mjs';
import { bodyOf, checkedTeam, guessTeam, hpAt, hpGuess, ivsLeftOpen, legalIvs, legalSet, replayMovePool, trainingFor, variantsByHits, zMoveOptions } from '../replay-teams.mjs';
import { broughtSpecies, formatAbilities, formatGuesses, requiredItems, usualSpreads } from './usage.mjs';
import {
  STAT_IDS, aliveOf, candidateNatures, cloneKnowledge, closestSpread, defaultSpread, freshKnowledge, fullEvs,
  intersectKnowledge, orderSpeeds, pinKnowledge, restrictKnowledge, spreadAt, tighten, valuesOfKnowledge,
} from './knowledge.mjs';
import { applyJoints, indexJoints } from './joints.mjs';
import { evProposals, healthDisplays } from './evs.mjs';
import { atLine, withDice } from '../rng-control.mjs';
import { printAsBefore } from '../historical-printing.mjs';
import { evidencePass, replayRaw } from './evidence.mjs';
import { fitHits, fittingRolls, readHits, rollsFor, spareMove, wished } from './hit-fit.mjs';

const { Battle, BattleStream, Dex, TeamValidator, Teams, toID } = createRequire(import.meta.url)('pokemon-showdown');

const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');

const better = (x, y) => {
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

// Both stop at the same line, as near to it.
const level = (x, y) => [0, 1, 2].every(i => x[i] === y[i]);

const sameMove = (want, got) => want[1] === 'move' && [1, 2, 3].every(i => want[i] === got[i]);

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
  const turns = unmasked ? split(battleLines(unmasked)) : lines.some(line => line.startsWith('|replace|')) ?
    split(unmaskIllusion(lines).lines) : visible;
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
  for (const slot of changedTargets(diff, turns, slots)) found.add(slot);
  const met = new Set();
  const read = line => {
    for (const [who, side, name] of String(line || '').matchAll(/(p[12])[a-d]?: ([^|]+)/g)) {
      const slot = slots.find(x => x.side === side && x.name === name);
      if (slot) found.add(slot);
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
  const lines = [diff.expected, diff.actual].map(String);
  if (diff.index < 0 || !lines.every(line => line.startsWith('|-damage|') && !tagsOf(line).from) || lines[0].split('|')[2] !== lines[1].split('|')[2]) return;
  const said = [...turns.slice(0, diff.turn).flat(), ...turns[diff.turn].slice(0, diff.index)].findLast(line => line.startsWith('|-weather|'));
  const weather = dex.conditions.get(said?.split('|')[2]);
  return weather.onWeatherModifyDamage && weather;
}

// How well a move did tells the type of one whose name in the log leaves it open
// (Hidden Power), and with that whom to change first: its user, not the one it hit.
// So does how much, in a weather that goes by the type.
function mistypedBy(diff, turns, slots, dex) {
  if (!weatherAt(diff, turns, dex) && (diff.index < 0 ||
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

function* alternateBases(set) {
  const { zOptions, standIns } = set.boxes || {};
  if (!zOptions?.length || !standIns?.length) return;
  const bases = zOptions.filter(o => toID(o.item) === toID(set.item)).map(o => o.move);
  const j = set.moves.findIndex(m => standIns.includes(m) && bases.includes(m));
  const at = j >= 0 ? j : set.moves.findIndex(m => standIns.includes(m));
  if (at < 0) return;
  // A short trial can stop after the first matching slot misses an HP
  // display. Put the candidate ahead of earlier moves with the same offer.
  const rest = set.moves.toSpliced(at, 1);
  const first = rest.findIndex(m => bases.includes(m));
  for (const move of bases) {
    if (!set.moves.includes(move)) yield { moves: rest.toSpliced(first < 0 ? at : Math.min(first, at), 0, move) };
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
    if (set.boxes.standIns?.includes(name)) continue;
    const move = dex.moves.get(name), shown = variantsByHits(dex, lines, side, set.name || set.species, dex.moves.get(move.id)).filter(x => x.fits === x.all);
    for (const other of dex.moves.all()) {
      if (other.id !== move.id || toID(other.name) === move.id || shown.length && !shown.some(x => x.name === other.name)) continue;
      const rank = prior?.moves.indexOf(toID(other.name)) ?? -1;
      variants.push({ j, name: other.name, rank: rank < 0 ? Infinity : rank });
    }
  }
  // Since Gen 5 one that transforms keeps the type of its own IVs for the move it copies.
  if (dex.gen >= 5) for (const move of copiedMoves(dex, lines, side, set)) {
    const kinds = dex.moves.all().filter(other => other.id === move.id && toID(other.name) !== move.id);
    const shown = variantsByHits(dex, lines, side, set.name || set.species, move).filter(x => x.fits === x.all);
    for (const { name, type } of kinds) if (!shown.length || shown.some(x => x.name === name)) variants.push({ j: -1, name, type, rank: Infinity });
  }
  return variants.length > 1 || variants.some(v => v.name !== set.moves[v.j]) ? variants.sort((a, b) => a.rank - b.rank) : [];
}

// The moves of a set's own name that it used only while it was another Pokemon.
function copiedMoves(dex, lines, side, set) {
  const name = set.name || set.species, copied = new Set();
  let other = false;
  for (const line of lines) {
    const [, kind, who = '', what] = line.split('|');
    if (identSide(who) !== side || identName(who) !== name) continue;
    if (['switch', 'drag', 'replace'].includes(kind)) other = false;
    else if (kind === '-transform') other = true;
    else if (other && kind === 'move' && !set.moves.some(m => dex.moves.get(m).id === dex.moves.get(what).id)) copied.add(dex.moves.get(what));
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
function nearbyHp(formatid, set, training, most = 16) {
  const model = new Battle({ formatid });
  try {
    const species = model.dex.species.get(set.species);
    const investment = set.evs.hp;
    const original = hpAt(model, species, set, investment);
    const candidates = new Map();
    const add = (value, patch, cost) => {
      if (value === original || candidates.get(value)?.cost <= cost) return;
      candidates.set(value, { patch, cost, distance: Math.abs(value - original) });
    };
    for (let hp = 0; hp <= training.cap; hp++) {
      const evs = invest(set.evs, 'hp', hp, training.budget);
      const cost = STAT_IDS.reduce((sum, s) => sum + Math.abs(evs[s] - set.evs[s]), 0);
      add(hpAt(model, species, set, hp), { evs }, cost);
    }
    if (training.evs) {
      for (const hp of training.ivsOf(set, 'hp')) {
        const ivs = { ...set.ivs, hp };
        const cost = 1 + Math.abs(hp - (set.ivs?.hp ?? training.ivCap));
        add(hpAt(model, species, set, investment, hp), { ivs }, cost);
        // When an earlier hit lowered the IV as well as the investment,
        // either change alone can miss the maximum a later transfer needs.
        if (most === Infinity) for (const end of [0, training.cap]) {
          const value = hpAt(model, species, set, end, hp);
          if (value === original || candidates.has(value)) continue;
          add(value, { ivs, evs: invest(set.evs, 'hp', end, training.budget) }, cost + Math.abs(end - investment));
        }
      }
    }
    return [...candidates.values()].sort((a, b) => a.distance - b.distance || a.cost - b.cost)
      .slice(0, most).map(entry => entry.patch);
  } finally { model.destroy(); }
}

// Consecutive HP lines can show different Pokémon. Changing either
// maximum can alter both displays. Collect the partners here and in
// earlier pairs involving this holder. Only the simulator decides
// whether the amounts are linked.
function relatedHealth(diff, turns, slots) {
  const [, kind, who] = String(diff.expected).split('|');
  if (!HP_FIELD[kind] || diff.index < 0) return [];
  const identify = name => slots.find(x => x.side === name?.slice(0, 2) && x.name === name.slice(5));
  const holder = identify(who);
  const pairs = [];
  for (let t = diff.turn; t >= 1 && pairs.length < 3; t--) {
    let subject;
    for (const line of (turns[t] || []).slice(0, t === diff.turn ? diff.index + 1 : undefined).reverse()) {
      const [, type, name] = line.split('|');
      if (['move', 'switch', 'drag', 'cant', 'upkeep'].includes(type)) subject = undefined;
      if (!HP_FIELD[type] || !type.startsWith('-')) continue;
      const partner = subject === who ? identify(name) : name === who ? identify(subject) : null;
      if (partner && partner !== holder && !partner.max && !partner.pinned && !pairs.includes(partner)) pairs.push(partner);
      subject = name;
    }
  }
  return pairs;
}

// A change of maximum can disturb an earlier hit or the order before
// it. Offer the partners named on those actions as additional variables.
// The log only orders the guesses. A target need not be the recipient.
function earlierPartners(diff, turns, slots, targets) {
  const found = new Set(targets);
  for (let t = diff.turn; t >= 1 && found.size < 5; t--) {
    for (const line of (turns[t] || []).slice(0, t === diff.turn ? diff.index : undefined).reverse()) {
      if (!line.startsWith('|move|')) continue;
      const actors = [...line.matchAll(/(p[12])[a-d]: ([^|]+)/g)].map(([, side, name]) =>
        slots.find(x => x.side === side && x.name === name)).filter(Boolean);
      if (actors.some(x => targets.includes(x))) for (const slot of actors) found.add(slot);
    }
  }
  return [...found];
}

// Choose whole teams using the same evidence pass as the regular
// rounds. When pursuing an HP change, paying for the new investment
// with Speed can move several other actors before the disputed hit.
async function* fitTogether(trial, targets, slots, options, work, finished, refit = false) {
  const { sets, built } = trial;
  const { observed, channel, formatid } = options;
  const { cap } = trainingFor(formatid);
  const keyOf = slot => `${slot.side}:${slot.i}`;
  const variable = new Map(slots.filter(slot => !slot.pinned).map(slot => [keyOf(slot), slot]));
  const actors = new Set(targets.filter(x => !x.pinned).map(keyOf));
  if (actors.size < 2 || finished()) return;
  const knowledge = new Map(sets.flatMap((team, s) => team.map((set, i) => {
    const id = `p${s + 1}:${i}`;
    const kn = freshKnowledge(set, !variable.has(id));
    kn.nature = set.nature;
    return [id, kn];
  })));
  const pass = await evidencePass({
    inputLog: built.inputLog, observed, channel, knowledge, cache: new Map(), simCache: new Map(), record: false, joints: true,
    lenient: refit, fixedParty: refit,
  });
  work.passes++;
  for (const r of pass.recs) {
    const kn = knowledge.get(r.id);
    if (!kn.known) intersectKnowledge(kn, r.keys, r.flat, r.ties);
  }
  const links = indexJoints(pass.joints || []);
  const orders = pass.orders || [];
  // What a pair or star last removed nothing from carries over to a proposal:
  // its Pokemon only lose spreads from here, and most are not touched by it.
  const still = new Map();
  // One pass over the pairs is enough for a proposal, which only a rebuild
  // judges: whole stars and further rounds cost more than they redirect.
  const settle = (map, idle, whole = false) => {
    for (let n = 0; n < (whole ? 4 : 1); n++) {
      let moved = links.length && applyJoints(map, links, orders, idle, whole ? idle : null);
      moved = orderSpeeds(map, orders) || moved;
      for (const kn of map.values()) if (!kn.known) moved = tighten(kn) || moved;
      if (!moved) break;
    }
  };
  settle(knowledge, still, true);
  // A third Pokémon's Speed can constrain both of the hit's
  // participants. Follow only orders Showdown actually reported.
  for (let old; actors.size !== old;) {
    old = actors.size;
    for (const { fast, slow } of orders) if (actors.has(fast) || actors.has(slow)) {
      if (variable.has(fast)) actors.add(fast);
      if (variable.has(slow)) actors.add(slow);
    }
  }
  // A changed item can disturb a hit several turns before a
  // disagreement. Also allow the participants of those hits to move.
  if (refit) {
    for (let old; actors.size !== old;) {
      old = actors.size;
      for (const { attacker, defender } of links) if (actors.has(attacker) || actors.has(defender)) {
        if (variable.has(attacker)) actors.add(attacker);
        if (variable.has(defender)) actors.add(defender);
      }
    }
  }
  // Make the most constrained choice first. After each choice the
  // remaining spreads must still agree with its damage and order.
  const maxima = new Map();
  for (const id of actors) {
    const hp = aliveOf(valuesOfKnowledge(knowledge.get(id)).values.hp);
    if (!hp.length) return;
    maxima.set(id, hp);
  }
  const priority = [...actors].sort((a, b) => maxima.get(a).length - maxima.get(b).length);
  const propose = (first, value, range = null) => {
    const map = cloneKnowledge(knowledge);
    const idle = new Map(still);
    if (range) {
      map.set(first, range);
      settle(map, idle);
    }
    const edits = [];
    for (const id of new Set([first, ...priority])) {
      const slot = variable.get(id);
      const kn = map.get(id);
      const prev = fullEvs(sets[slot.s][slot.i].evs);
      const evs = value == null || id !== first ? closestSpread(kn, prev) :
        refit ? spreadAt(kn, 'hp', value, prev) : closestSpread(kn, { ...prev, spe: value });
      if (!evs) return;
      if (STAT_IDS.some(k => prev[k] !== evs[k])) edits.push({ slot, patch: { evs } });
      pinKnowledge(kn, evs);
      kn.known = true;
      settle(map, idle);
    }
    if (edits.length) return edits;
  };
  // Several consecutive HP displays may leave few maxima. Each can
  // still require changes to both defence and earlier attacks.
  // Propagate the pair before choosing a whole spread for anyone.
  const first = keyOf(targets[0]);
  if (!refit && !options.priorFit && maxima.get(first)?.length <= 8 && links.some(j => j.defender === first)) {
    const prev = sets[targets[0].s][targets[0].i].evs;
    let remaining = 24;
    for (const hp of maxima.get(first)) {
      const range = restrictKnowledge(knowledge.get(first), 'hp', hp);
      const { values } = valuesOfKnowledge(range);
      const axes = ['def', 'spd'].map(stat => ({ stat, choices: aliveOf(values[stat]) }));
      for (const { stat, choices } of axes.sort((a, b) => a.choices.length - b.choices.length)) {
        if (choices.length === 1 || choices.length > 12) continue;
        choices.sort((a, b) => Math.abs(a - prev[stat]) - Math.abs(b - prev[stat]));
        for (const v of choices.slice(0, 3)) {
          if (finished()) return;
          const edits = propose(first, null, restrictKnowledge(range, stat, v));
          if (edits) yield edits;
          if (!--remaining) break;
        }
        if (!remaining) break;
      }
      if (!remaining) break;
    }
  }
  for (const id of priority) {
    for (const value of refit ? maxima.get(id) : [null, 0, cap >> 1, cap]) {
      if (finished()) return;
      const edits = propose(id, value);
      if (edits) yield edits;
    }
  }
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
function* priorDraws({ dice, pins }, turn) {
  if (!dice || !pins) return;
  let left = 8;
  for (let j = dice.length - 1; j >= 0; j--) {
    const { i, mark, from, to, chance, value } = dice[j];
    if (chance || mark >= turn || mark < 1 || from < 0) continue;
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

// Count public hits, regardless of how many private HP lines
// the simulator emitted alongside each one.
function repeatedDamage(turns, diff, recipient) {
  let n = 0;
  const prefix = `|-damage|${recipient}|`;
  for (let t = 0; t <= diff.turn; t++) {
    const lines = turns[t] || [];
    for (let i = 0; i < lines.length && (t < diff.turn || i <= diff.index); i++) {
      if (lines[i].startsWith(prefix) && ++n >= 2) return true;
    }
  }
  return false;
}

// A second loss after a direct hit may depend on the first one.
// Let the simulator link them under the current trial's equipment.
function precedingHit(diff, turns, slots) {
  const prior = turns[diff.turn]?.[diff.index - 1];
  if (!prior?.startsWith('|-damage|') || tagsOf(prior).from ||
      !diff.expected?.startsWith('|-damage|') || !tagsOf(diff.expected).from) return;
  const target = prior.split('|')[2];
  if (target === diff.expected.split('|')[2]) return;
  return slots.find(x => !x.pinned && !x.max && x.side === identSide(target) && x.name === identName(target));
}

// When the first HP line names the recipient of the second, the
// simulator can depend on both investments even across opposing sides.
function priorHolder(diff, turns, slots) {
  const [, kind, who] = String(diff.expected).split('|');
  const line = turns[diff.turn]?.[diff.index - 1];
  if (!HP_FIELD[kind] || !line?.startsWith('|-') || tagsOf(line).of !== who) return;
  const [, type, donor] = line.split('|');
  if (HP_FIELD[type]) return slots.find(x => !x.pinned && !x.max &&
    x.side === identSide(donor) && x.name === identName(donor));
}

// Some delayed effects name the earlier teammate without an
// active slot. Use the label as a hint only, including after a switch.
function namedPartners(diff, slots) {
  const [, kind, who] = String(diff.expected).split('|');
  if (!who || !HP_FIELD[kind]) return [];
  const labels = new Set(Object.values(tagsOf(diff.expected)));
  return slots.filter(x => !x.pinned && !x.max && x.side === identSide(who) &&
    x.name !== identName(who) && labels.has(x.name));
}

function* partnerEdits(teams, partner, who, hints, training, replace, stats) {
  const set = teams[partner.s][partner.i];
  const sizes = new Set([training.cap, 0, ...partner.guesses.map(g => g.evs.hp),
    ...[16, -16, 32, -32, 48, -48].map(n => set.evs.hp + n)]);
  const changeHP = (current, hp) =>
    replace(current, partner, { evs: invest(set.evs, 'hp', hp, training.budget) });
  for (const hp of sizes) {
    if (hp >= 0 && hp <= training.cap) yield changeHP(teams, hp);
  }
  // Changing the other maximum can break an earlier hit. Also
  // change one of the investments read in its damage calculation.
  if (stats?.size) {
    for (const step of [32, -32, 64, -64, 96, -96, 16, -16]) {
      for (const stat of stats) {
        const value = set.evs[stat] + step;
        if (value < 0 || value > training.cap) continue;
        for (const hp of sizes) {
          if (hp < 0 || hp > training.cap) continue;
          const evs = invest({ ...set.evs, [stat]: value }, 'hp', hp, training.budget, null, stat);
          yield replace(teams, partner, { evs });
        }
      }
    }
  }
  // The recipient may need a different maximum too, with points
  // transferred to or from a stat Showdown read during a hit.
  for (const { slot, stat } of hints) {
    if (stat === 'hp' || slot.pinned || slot.max ||
        slot.side !== identSide(who) || slot.name !== identName(who)) continue;
    const evs = teams[slot.s][slot.i].evs;
    for (const change of [64, -64, 32, -32, 16, -16, 128, -128]) {
      const hp = evs.hp - change, value = evs[stat] + change;
      if (Math.min(hp, value) < 0 || Math.max(hp, value) > training.cap) continue;
      const current = replace(teams, slot, { evs: { ...evs, hp, [stat]: value } });
      for (const other of [training.cap, set.evs.hp, ...partner.guesses.slice(0, 3).map(g => g.evs.hp)]) {
        yield changeHP(current, other);
      }
    }
  }
}

// When the first disagreement moves earlier, the rebuild forgets
// the later dice too. Try its first changed turn with the previous
// witness's choices and rolls after it. These are replay guesses.
function keepLaterPins(prior, current, turn) {
  if (!prior.pins || !current.pins || !prior.dice || !current.dice) return;
  let changed;
  const pins = { ...prior.pins, turns: { ...prior.pins.turns }, subs: { ...prior.pins.subs } };
  for (const [k, d] of current.dice.entries()) {
    if (d.mark >= turn || changed !== undefined && d.mark !== changed) break;
    const was = prior.dice[k];
    if (!was || d.i !== was.i || d.mark !== was.mark || d.from !== was.from || d.to !== was.to) return;
    if (d.value === was.value || d.from < 0 || !Number.isInteger(d.value)) continue;
    changed = d.mark;
    pins.turns[d.i] = d.mark;
    pins.subs[d.i] = d.value;
  }
  if (changed !== undefined) return pins;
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
async function paces(trial, turn, { ended = false, moves = false, closing = false }, actors) {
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
  let mons, tables, now;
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
        const least = Math.min(...paces[1]), most = Math.max(...paces[0]);
        for (const [slot, k, fits] of [[first, 0, x => before(x, least, strict)], [second, 1, x => before(most, x, strict)]]) {
          if (!slot) { if (!fits(tables[k][0])) return false; continue; }
          const kept = open.get(slot).filter(i => fits(tables[k][i]));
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

export async function statHints(trial, slots, channel, d, earlierHits) {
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
  let readingHit;
  // The hit being worked out. Showdown reads the stat behind it before the one
  // against it, whichever two stats a move uses and whoever they belong to.
  let striking;
  // Through Gen 4 a delayed hit (Doom Desire) is worked out when the move is used.
  const waiting = [];
  const earlierTargets = new Map(), owners = new Map();
  // A transformed Pokemon plays with the stats of the one it copied, which has
  // no slot on a supplied team.
  const copied = new Map();
  const damageReads = new Map(), statReads = new Map();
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
        if (readingHit && !['#grounded', '#item:*'].includes(event)) {
          if (!damageReads.has(pid)) damageReads.set(pid, new Set());
          damageReads.get(pid).add(event);
        }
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
        const previous = [readingHit, striking];
        const hit = striking = { struck: owners.get(args[1]), reads: 0, asked: [], stats: [] };
        readingHit = earlierHits && b.turn < d.turn && { source: args[0], target: striking.struck };
        try {
          const dealt = damage.apply(this, args);
          if (b.turn < d.turn && args[2]?.flags?.futuremove && hit.stats.length) waiting.push({ ...hit, dealt });
          const from = b.turn === d.turn && !hit.reads && typeof args[2]?.damage === 'number' && waiting.findLast(x => x.dealt === args[2].damage);
          if (from) {
            const at = b.log.length;
            hits.push(...from.stats.map(read => ({ ...read, at, struck: hit.struck })));
            queries.push(...from.asked.map(ask => ({ ...ask, at })));
          }
          if (b.turn === d.turn) for (const mon of striking.paced || []) {
            const power = powerBySpeed(b, args, mon);
            if (power) hits.push({ slot: owners.get(mon), by: owners.get(mon), stat: 'spe', at: b.log.length, struck: striking.struck, power });
          }
          return dealt;
        } finally { [readingHit, striking] = previous; }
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
            if (readingHit && calculation) {
              if (!statReads.has(owner)) statReads.set(owner, new Set());
              statReads.get(owner).add(stat);
              if (readingHit.source === mon && readingHit.target && readingHit.target.side !== slot.side) {
                if (!earlierTargets.has(owner)) earlierTargets.set(owner, new Map());
                const byStat = earlierTargets.get(owner);
                if (!byStat.has(stat)) byStat.set(stat, new Set());
                byStat.get(stat).add(readingHit.target);
              }
            }
            const previous = readingSpeed;
            if (stat === 'spe') readingSpeed = true;
            try { return base.call(this, stat, ...args); } finally { readingSpeed = previous; }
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
    return { hints, readings, amounts, equipment, questions, speedReads, damageReads, statReads, earlierTargets, unavailable };
  } finally { stream.destroy(); await drain; }
}

/**
 * How many times larger a hit gets with each of these items in the hands of one
 * of its two Pokemon, by Showdown's own damage for it, all with the same dice. An
 * item that leaves the hit as it was is left out. This plays the trial again and
 * throws that replay away, so it only says which items are worth a trial.
 */
export async function itemWeights(trial, slot, turn, at, items) {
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

// What `ask` answers while the battle's dice stay where they are: every roll is the highest and
// nothing is a critical hit. Handlers that tie in Speed are shuffled by the generator itself.
const STILL = { random: () => 0, randomChance: () => false, sample: list => list[0], shuffle: () => {} };
const offDice = (b, ask) => withDice(b, STILL, ask);

// What `ask` answers with each of these items in this Pokemon's hands, or with each of these
// abilities. Nothing it does stays, and it moves no dice.
function withEach(b, mon, names, ask, field = 'item') {
  const { item, itemState, ability, abilityState, lastItem, usedItemThisTurn, ateBerry } = mon, lines = b.log.length, state = `${field}State`;
  return offDice(b, () => names.map((name) => {
    const id = toID(name);
    Object.assign(mon, { [field]: id, [state]: { ...mon[state], id } });
    try { return ask(); } finally {
      Object.assign(mon, { item, itemState, ability, abilityState, lastItem, usedItemThisTurn, ateBerry });
      b.log.length = lines;
    }
  }));
}

// The same for each of its hits, up to a turn or in that one alone.
export async function itemTimes(trial, slot, items, turn, wanted) {
  const asked = { slot, field: 'item', names: [...items] };
  const [hits] = await timesOf(trial, [asked], turn, wanted);
  // A condition installed on entry can remember earlier attacks. Putting
  // the item in the holder's hands at getDamage cannot recreate that
  // history. Replay the same choices with it from the start, using a
  // change only as a hint for the same hit at the same place.
  for (const item of asked.history || []) {
    const prefix = `>player p${slot.s + 1} `;
    const inputLog = trial.built.inputLog.map(line => {
      if (!line.startsWith(prefix)) return line;
      const player = JSON.parse(line.slice(prefix.length));
      if (!player.team) return line;
      const team = Teams.unpack(player.team);
      team[slot.i].item = item;
      return prefix + JSON.stringify({ ...player, team: Teams.pack(team) });
    });
    const [other] = await timesOf({ built: { inputLog } }, [{ slot, field: 'item', names: [] }], turn, wanted);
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
async function timesOf(trial, asked, turn, wanted) {
  const all = asked.map(() => []);
  const attacked = new Map();
  await playedAgain(trial, turn, (b) => {
    const setOf = new Map(b.sides.flatMap(({ team }, s) => team.map((set, i) => [set, `${s}:${i}`])));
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
            return item.onStart && item.condition?.onTryMove && item.id !== mon.item;
          });
        }
        const [held, ...others] = withEach(b, mon, [mon[field], ...names], () => Number(getDamage.call(this, source, target, spareMove(move), true)), field);
        const weights = names.map((name, k) => [name, others[k] / held]).filter(([, times]) => times >= 0 && times !== 1);
        if (held > 0) all[k].push({ turn: b.turn, at: b.log.length, target: setOf.get(target.set), move: id, held, weights: new Map(weights) });
      }
      return getDamage.call(this, source, target, move, ...rest);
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
const sparingItems = (validator, trial, slot, turn) => changingItems(validator, trial, slot, turn, SPARING, (left, held) => left < held);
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
      if (mon) barred = withEach(this, mon, names, () => {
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

// Why no die could have made a move miss in that turn: the abilities and items without
// which Showdown answers with a lower accuracy, and the sets that brought them. One can
// have come to its holder in battle (Skill Swap).
async function sureOf(trial, turn, who) {
  const found = new Map();
  await playedAgain(trial, turn, (b) => {
    const { runEvent } = b, sets = b.sides.flatMap(({ team }, s) => team.map((set, i) => ({ set, s, i })));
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
          if (!(without < now)) continue;
          const own = sets.filter(({ set }) => toID(set[field]) === had), its = own.filter(({ set }) => set === mon.set);
          for (const { s, i } of its.length ? its : own) found.set(`${s}:${i}:${field}`, { s, i, field });
        }
        asking = false;
      }
      return runEvent.call(this, id, target, source, effect, relay, ...rest);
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

function* changedTargets(diff, turns, slots) {
  if (!otherHits(diff)) return;
  const [want, got] = [diff.expected, diff.actual].map(line => line.split('|[spread] ')[1].split(','));
  for (const [place, slot] of standing(diff, turns, slots)) if (slot && want.includes(place) !== got.includes(place)) yield slot;
}

// Whether a move nobody aims, such as Stealth Rock, only names another target
// than the replay shows. Showdown picks the one it names with a die.
function otherTarget(diff, dex) {
  const [want, got] = [diff.expected, diff.actual].map(line => String(line).split('|'));
  return want[1] === 'move' && want.slice(0, 4).join() === got.slice(0, 4).join() && Boolean(want[4] && got[4]) && want[4] !== got[4] &&
    !['normal', 'any', 'adjacentFoe', 'adjacentAlly', 'adjacentAllyOrSelf'].includes(dex.moves.get(want[3]).target);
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

// The hit behind a differing HP display: who dealt it, who took it, and how
// many times larger the damage has to be before some roll shows the loss: just
// so, halfway, and by as much as leaves only the last roll. A drain or a recoil
// is a share of the hit before it. A confused Pokemon that hurts itself deals
// and takes one. A Substitute only shows whether it held, so its hit has no
// amount. Nothing where no hit was shown.
function missedHit({ built }, diff, turns, slots) {
  const [, kind, who, wanted] = String(diff.expected).split('|');
  const tags = tagsOf(diff.expected);
  const [held, fell] = [diff.expected, diff.actual].map(line => /^\|-(activate|end)\|([^|]+)\|(?:move: )?Substitute(?:\|\[damage\])?$/.exec(line));
  if (held && fell && held[1] !== fell[1] && held[2] === fell[2]) {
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
  const seen = turns.slice(0, diff.turn + 1).flatMap((lines, t) => t < diff.turn ? lines : lines.slice(0, diff.index)).reverse();
  const slotOf = name => slots.find(x => x.side === identSide(name) && x.name === identName(name));
  const last = seen.find(line => {
    const p = line.split('|');
    return HP_FIELD[p[1]] && identSide(p[2]) === identSide(who) && identName(p[2]) === identName(who);
  })?.split('|');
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
  const dealt = seen.find(line => line.startsWith('|-damage|'))?.split('|');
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
  const refused = [expected, actual].map(line => /^\|-immune\|[^|]+$/.test(line)), hit = [expected, actual].find((_, k) => !refused[k]);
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

// Leech Seed heals without saying from whom: the line before it does.
function drained(before, heal) {
  const [, kind, who] = String(before).split('|');
  if (kind === '-damage' && tagsOf(before).of === heal.split('|')[2]) return who;
}
// Whom, and what HP it was shown with before that took the last of it.
function drainedBy(before, heal, tokens) {
  const who = drained(before, heal), key = who && `${identSide(who)} ${identName(who)}`;
  return who && { who: key, last: /\|0 fnt/.test(before) && tokens.get(key) };
}

const hpToken = parts => String(parts[HP_FIELD[parts[1]]]).split(' ')[0];

// How many times larger a share of a hit or a heal has to be to print what was
// shown: by as much as it is off, by all that a percentage hides on top of it,
// and halfway.
function widened(ratio, amount, hidden) {
  return [ratio, ratio * (ratio > 1 ? 1 + hidden / amount : 1 - hidden / (amount + hidden)), (1 + ratio) / 2];
}

// Whom the recoil of a knockout goes by: it is a share of the HP that one had left.
function felled(diff, turns) {
  const last = tagsOf(diff.expected).from === 'Recoil' && turns[diff.turn].slice(0, diff.index).findLast(line => line.startsWith('|-damage|'))?.split('|');
  return last && /^0 fnt/.test(last[3]) ? last[2] : undefined;
}

// The same for a heal that another Pokemon gave, or that recoil.
function gainOff(diff, turns) {
  const [want, got] = [diff.expected, diff.actual].map(line => String(line).split('|'));
  if (want[1] !== got[1] || want[2] !== got[2] || want[1] !== '-heal' && !(felled(diff, turns) && got[1] === '-damage')) return;
  const seen = [...turns.slice(0, diff.turn).flat(), ...turns[diff.turn].slice(0, diff.index)].map(line => line.split('|'));
  const last = seen.findLast(p => HP_FIELD[p[1]] && identSide(p[2]) === identSide(want[2]) && identName(p[2]) === identName(want[2]));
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
function shareName(line, acted = '') {
  const { from, wisher } = tagsOf(line), [, kind, who] = line.split('|'), [, , mover, move] = acted.split('|');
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
export function learnShares(shares, log) {
  const before = new Map(), count = countCauses();
  let acted;
  for (const line of log) {
    const p = line.split('|');
    if (p[1] === 'move') acted = line;
    if (p[1] === '-status') count(p);
    if (!HP_FIELD[p[1]] || !/^p[12]/.test(p[2])) continue;
    const who = `${identSide(p[2])} ${identName(p[2])}`, was = before.get(who);
    const [hp, max] = hpToken(p).split('/').map(Number);
    before.set(who, max ? hp : 0);
    const cause = shareName(line, acted), times = count(p, cause), name = max && was && hp !== max && cause;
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

// What a share of this maximum takes, or the HP a display can hide where it takes the last.
function lastOf(token, { amount, max }) {
  const [shown, of] = String(token || '').split('/').map(parseFloat);
  if (!of) return [amount];
  const step = of === max ? 0 : of === 48 ? 2 : 1, all = [];
  for (let hp = Math.max(1, Math.ceil((shown - step) / of * max)); hp <= Math.min(amount, (shown + (of === 48 ? 1 : 0)) / of * max + 1e-9); hp++) all.push(hp);
  return all.length ? all : [amount];
}

// How many of the percentages shown for this Pokemon each maximum cannot print:
// step every HP a display can hide from one line to the next by those shares. An
// unlabelled hit can be of any size. This only says where to look first: a share
// read wrong costs a few trials. What a Leech Seed took from another one can be told
// as `given`: the maximum and the share by `drainedBy`.
export function unshownBy(formatid, set, shares, slot, turns) {
  const about = p => HP_FIELD[p[1]] && identSide(p[2]) === slot.side && identName(p[2]) === slot.name;
  const shown = [], names = [], times = [], gifts = [], tokens = new Map(), count = countCauses();
  let acted, before;
  for (const line of turns.flat()) {
    const p = line.split('|');
    if (p[1] === 'move') acted = line;
    if (p[1] === '-status') count(p);
    if (about(p)) {
      shown.push(line);
      names.push(shareName(line, acted));
      times.push(count(p, names.at(-1)));
      gifts.push(drainedBy(before, line, tokens));
    }
    if (HP_FIELD[p[1]] && /^p[12]/.test(p[2]) && !hpToken(p).startsWith('0')) tokens.set(`${identSide(p[2])} ${identName(p[2])}`, hpToken(p));
    before = line;
  }
  const battle = new Battle({ formatid });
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
  return (max, given) => {
    const displays = healthDisplays(mon, false, max);
    let hidden, token, wrong = 0;
    for (const [i, line] of shown.entries()) {
      const p = line.split('|'), last = token, held = hidden;
      token = hpToken(p);
      const all = displays.get(token) || [];
      if (/^(switch|drag|replace)$/.test(p[1]) && token === last) continue;
      hidden = all;
      // Below a hundred HP some percentages are never shown at all.
      if (!all.length && parseFloat(token) > 0) wrong++;
      if (!held?.length || !all.length) continue;
      const simple = fractions.get(names[i]), sign = p[1] === '-heal' ? 1 : -1;
      const gift = gifts[i] && given?.get(gifts[i].who);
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
export function typedSpread(battle, set, name, training, free) {
  if (!training.evs || !set.ivs) return;
  const { baseStats } = battle.dex.species.get(set.species), { type } = battle.dex.moves.get(name);
  const used = category => (set.moves || []).some(m => battle.dex.moves.get(m).category === category);
  const value = (s, v, iv) => battle.statModify(baseStats, { ...set, evs: { ...set.evs, [s]: v }, ivs: { [s]: iv } }, s);
  const own = s => set.ivs[s] ?? training.ivCap;
  const loose = STAT_IDS.filter(s => free?.has(s) || (s === 'atk' || s === 'spa') && !used(s === 'atk' ? 'Physical' : 'Special'));
  const other = new Map(STAT_IDS.map(s => {
    const iv = own(s) ^ 1, goal = value(s, set.evs[s], own(s));
    if (loose.includes(s)) return [s, { iv, v: set.evs[s], off: 0 }];
    let found;
    for (let v = 0; v <= training.cap; v += 4) {
      const off = Math.abs(value(s, v, iv) - goal), nearer = off - (found?.off ?? Infinity);
      if (nearer < 0 || nearer === 0 && Math.abs(v - set.evs[s]) < Math.abs(found.v - set.evs[s])) found = { iv, v, off };
    }
    return [s, found];
  }));
  let best;
  for (let mask = 0; mask < 64; mask++) {
    const changed = STAT_IDS.filter((_, k) => mask >> k & 1);
    const ivs = Object.fromEntries(STAT_IDS.map(s => [s, changed.includes(s) ? other.get(s).iv : own(s)]));
    if (battle.dex.getHiddenPower(ivs).type !== type) continue;
    const evs = { ...set.evs };
    for (const s of changed) evs[s] = other.get(s).v;
    let over = STAT_IDS.reduce((sum, s) => sum + evs[s], -training.budget);
    for (const s of loose) { const take = Math.max(0, Math.min(over, evs[s])); evs[s] -= take; over -= take; }
    if (over > 0) continue;
    const off = changed.reduce((sum, s) => sum + other.get(s).off, 0);
    const cost = off * 1e4 + changed.length * 4 + STAT_IDS.reduce((sum, s) => sum + Math.abs(evs[s] - set.evs[s]), 0);
    if (!best || cost < best.cost) best = { cost, patch: { ivs, evs } };
  }
  return best?.patch;
}

// The spread with the most or the least of one stat that leaves the others as
// they are.
function heldEnd(battle, set, stat, most, natures, training, free) {
  set = training.settled?.(set) ?? set;
  const { baseStats } = battle.dex.species.get(set.species);
  const values = new Set();
  for (const nature of natures) for (const iv of training.evs ? [training.ivsOf(set, stat)[0], topIv(training, set, stat)] : [undefined]) {
    for (let i = 0; i <= 8; i++) {
      const evs = { ...set.evs, [stat]: Math.round(training.cap * i / 8) };
      values.add(battle.statModify(baseStats, { ...set, nature, evs, ivs: { [stat]: iv } }, stat));
    }
  }
  for (const wanted of [...values].sort((a, b) => most ? b - a : a - b)) {
    const patch = heldSpread(battle, set, stat, wanted, natures, training, free);
    if (patch) return patch;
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

// If one replay shows a knockout, try both participants at the edges
// of their investments. Keep earlier HP displays intact where possible.
function pairedEdges(hints, trial, given, dex, training) {
  const pair = hints.filter(h => h.stat !== 'hp' && !h.slot.pinned).slice(0, 2);
  if (pair.length !== 2 || pair[0].slot === pair[1].slot) return [];
  return pair.map(({ slot, stat }) => {
    const set = trial.sets[slot.s][slot.i];
    const fixed = given[slot.s][slot.i].nature;
    const donor = STAT_IDS.filter(k => k !== stat && k !== 'hp').sort((a, b) => set.evs[b] - set.evs[a])[0];
    const ends = extremes(slot, set, stat, dex, fixed, training);
    return [training.cap, 0].flatMap((v, i) => {
      const evs = invest(set.evs, stat, v, training.budget, donor);
      return [...new Set([set.nature, ends[i].nature])].map(nature => ({ slot, patch: { evs, nature } }));
    });
  });
}

// Sample the nearest fits and both ends of the cost order. The proposal
// already paid for HP and the other stat as a pair.
async function* healthEdits(trial, given, slot, diff, channel, training, options) {
  const set = trial.sets[slot.s][slot.i];
  const observed = extractChannelMessages(trial.built.rawLog.join('\n'), [channel])[channel];
  const rows = await evProposals(trial, given, slot, diff, observed, channel, training, options);
  if (!rows.length) return;
  const candidates = new Set([rows[0], rows.at(-1), rows[1], rows[Math.floor(rows.length / 2)], ...rows]);
  for (const { hp, ivs, stat, v, nature, estimated, rolls } of [...candidates].filter(Boolean).slice(0, 20)) {
    const spread = stat ? { ...set.evs, [stat]: v } : set.evs;
    const evs = invest(spread, 'hp', hp, training.budget, null, stat);
    const original = trial.built.pins;
    let pins;
    if (original && rolls?.length) {
      const subs = { ...original.subs };
      for (const [at, face] of rolls) {
        if (original.turns[at] == null || subs[at] === face) continue;
        subs[at] = face;
        pins = { ...original, subs };
      }
    }
    yield { patch: { evs, nature: nature || set.nature, ...(ivs && { ivs }) }, estimated, pins, repeated: rolls?.length > 1 };
  }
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

// Klutz leaves its holder's item without effect: no item tells itself apart
// from another there, whatever hit it is tried on.
function stopsItem(formatid, set, ability) {
  const battle = new Battle({ formatid });
  try {
    for (const side of ['p1', 'p2']) battle.setPlayer(side, { name: side, team: [{ ...set, ability, item: 'Leftovers' }] });
    const mon = battle.sides[0].pokemon[0];
    mon.isActive = true;
    return mon.ignoringItem();
  } finally { battle.destroy(); }
}

function hypotheses({ formatid, known, sets, observed, battleDate, pin, unmasked }) {
  const dex = Dex.forFormat(formatid);
  const usage = formatGuesses(formatid, battleDate);
  const maxima = maxHpFromLog(observed);
  const model = new Battle({ formatid });
  const current = TeamValidator.get(formatid);
  // An event or the type of a Hidden Power can fix IVs. An edit that asks for
  // another is no legal set, so the lowest one to ask for is not always zero.
  const allowed = new Map();
  const ivsOf = (set, stat) => {
    const key = JSON.stringify([set.species, set.moves, stat, { ...set.ivs, [stat]: undefined }]);
    if (!allowed.has(key)) {
      const legal = legalIvs(current, set, stat, training.ivCap);
      // Through Gen 5 the second bit of each IV makes the power of a Hidden Power, and nobody gives that away.
      const strong = dex.gen < 6 && set.moves?.some(move => dex.moves.get(move).id.startsWith('hiddenpower')) ? legal.filter(iv => iv & 2) : [];
      allowed.set(key, strong.length ? strong : legal);
    }
    return allowed.get(key);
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
  const teams = sets.map((team, s) => team.map((set, i) => {
    if (known[s]) return set;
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
    // The one item that its forme cannot be without is as good as shown.
    const items = set.boxes?.item === 'assumed' && required?.size !== 1
      ? [...new Set([...(prior?.items || []), '', ...extra, set.item].map(id => dex.items.get(id).name || ''))].filter(item => !barred.includes(item) && (required?.has(item) ?? true)) : [];
    const abilities = set.boxes?.ability === 'assumed' ? formatAbilities(current, set) : [];
    const guesses = spreads.map(({ evs, nature, ivs }) => ({
      evs: fullEvs(evs), nature: set.nature || nature || 'Serious', ...(ivs && { ivs }),
    }));
    // Typed moves and event sets may require particular IVs. Let the
    // validator fill them if the first proposed IVs conflict.
    while (pinned && guesses.length > 1 && !legalSet(current, { ...set, ...guesses[0] })) guesses.shift();
    if (training.evs && !pinned) legalStart(current, set, guesses, training);
    // The IVs of a typed move can take a point of HP off the maximum printed.
    if (max && training.evs && !pinned) for (const guess of guesses) {
      const filled = { ...set, ...guess, ...(guess.ivs && { ivs: { ...guess.ivs } }) };
      current.validateSet(filled, {});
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
    const variants = moveVariants(dex, set, prior, observed, side);
    slots.push({ s, i, name, side, items, abilities, guesses, pinned, max, extraItems, variants,
      working: abilities.filter(ability => !stopsItem(formatid, set, ability)) });
    return withBoxes(set, guesses[0]);
  }));
  model.destroy();
  return { teams, slots, training, ...searchContext(observed, unmasked) };
}

// A prior can put several effects on the field that never happened.
// Clearing just one may still lose the opening. Try a legal team with
// every optional, unobserved item absent together as a separate start.
function withoutAssumedItems(formatid, teams, slots) {
  const validator = TeamValidator.get(formatid);
  const empty = teams.map(team => team.slice());
  let changed = false;
  for (const { s, i, items } of slots) {
    const set = teams[s][i];
    if (!set.item || !items.includes('')) continue;
    const candidate = withBoxes(set, { item: '' });
    if (!legalSet(validator, candidate)) continue;
    empty[s][i] = candidate;
    changed = true;
  }
  if (changed && empty.every((team, s) => checkedTeam(formatid, team, `p${s + 1}`, { trial: true }))) return empty;
}

const TRIALS_PER_TURN = 28, START_LIMIT = 740;
// A search that runs out of teams goes over the orders again with wider
// limits, then on from the best it has for as long as that gets a turn further.
const WIDER = 4, MOST_PASSES = 8;
// The turn from which on the spreads for all the hits so far are solved before anything else is tried.
const LATE = 16;
// How often a search that got nowhere starts over from other dice, and how far
// apart their seeds are.
const FRESH_STARTS = 3, FRESH_SEED = 100;
const ONWARD = ['guided', 'chain', 'recover', 'finish', 'linked', 'joint', 'repair', 'chain', 'fit'];
const searchWork = () => ({ rounds: 0, rebuilds: 0, reused: 0, probes: 0, backtracks: 0, dieBacktracks: 0, passes: 0, fallback: 0 });

/**
 * An earlier hit can be explained by changing either participant. A
 * locally successful edit may make a later observation impossible to
 * match. Start again in a different order before giving up, retaining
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
  const start = { ...hypotheses(options), valid: new Map(), misses: new Map(), shares: new Map(), maxed: new Map(), trialPlan: {} };
  if (priorityPools && start.teams.some((team, s) => !checkedTeam(options.formatid, team, `p${s + 1}`, { trial: true }))) return null;
  const work = searchWork();
  let best, earlyTrial, otherHealth, otherKO;
  let capped = false;
  const orders = options.maxTrials == null ?
    ['guided', 'chain', 'recover', 'stats', 'finish', 'linked', 'usage', 'joint', 'local', 'trade', 'empty', 'repair', 'chain', 'fit'] : ['usage'];
  let retrace = true;
  let scale = options.budgetScale ?? 1;
  // The first dice of this start, and the trials spent before it.
  let firstSeed = options.sampleSeed ?? 1, earlier = 0;
  // Every order has run out once, so solve the hits before chasing any one.
  let searchedOnce = Boolean(process.env.ONCE);
  const advance = async function* (orders, openingTrials = 0) {
    for (const order of orders) {
      if (best && (options.maxTrials != null || Date.now() >= (options.deadline ?? Infinity))) break;
      if (order === 'usage' && !retrace) continue;
      // Try a repair near the end of a game, at a named transfer or
      // on a larger HP discrepancy. Keep the ordinary restarts.
      let fitHealth = order === 'repair' && start.training.evs;
      if (order === 'finish') {
        if (!start.training.evs) continue;
        const { built, score } = best.resume;
        const nearEnd = score[0] >= 6 && score[0] >= start.turns.length - 4;
        if (nearEnd && Number.isFinite(score[2]) && built.report.diffs[0].expected.startsWith('|-heal|')) fitHealth = true;
        if (!nearEnd && !(Number.isFinite(score[2]) && namedPartners(built.report.diffs[0], start.slots).length)) {
          if (!Number.isFinite(score[2]) || score[2] >= -2 ||
              score[0] < 3 && !precedingHit(built.report.diffs[0], start.turns, start.slots)) continue;
          fitHealth = true;
        }
      }
      if ((order === 'fit' || order === 'joint' || order === 'linked') && start.training.evs) continue;
      // A close HP change on a second participant can call for a
      // group fit even in the opening. The next restart stays available.
      if (order === 'linked') {
        const { score } = best.resume;
        if (!expandedFormat(options.formatid) || score[0] < 2 || score[2] < -4 ||
          !relatedHealth(start.difference(best.resume), start.turns, start.slots).length) continue;
      }
      // A knockout gives little guidance on how far off a hit was.
      // First check whether another ability fits with an earlier hit.
      if (order === 'recover') {
        if (start.training.evs || options.known.some(Boolean) || best.resume.score[0] < 3 ||
            !Number.isFinite(best.resume.score[2])) continue;
        const { expected, actual } = best.built.report.diffs[0];
        if (!/\|0 fnt(?:\||$)/.test(actual) && !/\|0 fnt(?:\||$)/.test(expected)) continue;
      }
      // Before changing a locally good explanation of a close display
      // or a different actor, try the interacting spreads together. Keep
      // the earlier start if that route stalls.
      if (order === 'joint') {
        const { score, built } = best.resume;
        if (score[0] < 3) continue;
        // Public HP ranks leave a step between adjacent percentages
        // for coloured bars. Include two percentage points either way.
        if (score[2] < -4) {
          const { expected, actual } = built.report.diffs[0];
          const actors = [expected, actual].map(line => opensMoveAct(String(line)) && /^\|[^|]*\|(p[12][a-d]): /.exec(line)?.[1]);
          if (!actors.every(Boolean) || actors[0] === actors[1]) continue;
        }
      }
      // A chance announcement can hide the HP difference that would
      // guide an investment trade. In that case retry from another
      // reproducible seed. Keep misses separate between seed searches.
      let sampleSeed = firstSeed;
      if (order === 'trade' && !Number.isFinite(best.resume.score[2])) {
        const diff = best.resume.built.report.diffs[0];
        const want = String(diff.expected).split('|'), got = String(diff.actual).split('|');
        if (!HP_FIELD[want[1]] || want[2] !== got[2] || !got[1]?.startsWith('-')) continue;
        sampleSeed++;
      }
      if (order === 'fit' && !best.beforeProposal && !Number.isFinite(best.resume.score[2])) continue;
      const teams = order === 'empty' ? withoutAssumedItems(options.formatid, start.teams, start.slots) : start.teams;
      if (!teams) continue;
      if (best) {
        const starts = { guided: 'the sets it stopped at', usage: 'common sets', stats: 'stat changes', trade: 'different investment trades',
          recover: 'abilities that change an earlier hit', linked: 'a joint fit to linked HP changes',
          finish: 'a repair of the matching prefix', joint: 'a joint fit to the earlier hits',
          local: 'smaller edits', empty: 'empty hidden item slots',
          repair: 'paired changes to the longest matching replay',
          chain: 'edits that follow each other through the earlier hits',
          fit: 'spreads that fit the earlier hits under the current equipment' };
        options.onProgress?.(`Retrying the replay with ${starts[order]} first.`);
      }
      // A proposal can advance through several hits at once, committing
      // to a spread that cannot explain a later one. Also fit from the
      // earlier disagreement so those hits can be solved together.
      const early = order === 'linked' || order === 'recover' || order === 'joint' || order === 'finish';
      // A search paused after its opening goes on from what that reached.
      const onward = order === 'guided' && best;
      const resumes = early || onward || order === 'repair' || order === 'chain' || order === 'fit' ? [best.resume] : [null];
      // When the proposal moved several turns, first try the spreads
      // under the original equipment. Save the wider item and defence
      // search for the new disagreement if the prefix still fails.
      const prior = order === 'fit' && best.beforeProposal;
      if (prior) resumes.unshift(prior);
      if (order === 'repair' && otherHealth && level(best.resume.score, otherHealth.score)) {
        resumes.unshift(otherHealth);
      }
      if (order === 'finish' && otherKO && level(best.resume.score, otherKO.score)) {
        resumes.push(otherKO);
      }
      // The hits that a fit in a group got further with have not all been solved together yet.
      if (order === 'chain' && earlyTrial && better(earlyTrial.resume.score, best.resume.score)) resumes[0] = earlyTrial.resume;
      for (const resume of resumes) {
        // A new announcement or rejected request after a proposal needs
        // paired edits first. The earlier fit is still available below.
        const follow = order === 'linked' && resume !== best.resume;
        const paired = follow || order === 'fit' && !Number.isFinite(resume.score[2]);
        const search = { ...options, budgetScale: scale, sampleSeed: resume?.sampleSeed ?? sampleSeed, priorFit: resume === prior, openingTrials, solveFirst: searchedOnce };
        if (fitHealth || follow) {
          // A successful repair can borrow at most one start from the
          // allowance for stats, usage, local, trade and empty.
          const limit = START_LIMIT * scale;
          search.healthBudget = Math.max(0, Math.min(5 * limit - (work.rebuilds + work.reused - earlier), limit));
        }
        const suggest = order === 'recover' || order === (options.known.some(Boolean) ? 'guided' : 'repair');
        const trial = await searchOrder(search, { ...start, teams },
          resume && resume === otherHealth ? 'finish' : follow && Number.isFinite(resume.score[2]) ? 'chain' : paired ? 'repair' : order,
          resume, suggest ? propose : null);
        if (order === 'guided') retrace = trial.redirected || trial.capped;
        for (const key of Object.keys(work)) work[key] += trial.work[key];
        capped ||= trial.capped;
        if (early && !trial.built.report.complete) {
          // If the group fit reached a later turn, repair the new
          // disagreement before leaving this explanation behind.
          if (order === 'linked' && !follow && trial.resume.score[0] > resume.score[0]) {
            resumes.push(trial.resume);
          }
          if (!earlyTrial || better(trial.resume.score, earlyTrial.resume.score)) earlyTrial = trial;
          continue;
        }
        // A different maximum can miss a teammate's delayed effect by
        // the same amount in the other direction. Try that starting
        // point as well when the two replays match through the same hit.
        if (start.training.evs && !resume && best && Number.isFinite(trial.resume.score[2]) &&
            level(trial.resume.score, best.resume.score)) {
          const [a, b] = [trial, best].map(t => t.resume.built.report.diffs[0]);
          if (a.expected === b.expected && a.actual !== b.actual && namedPartners(a, start.slots).length) {
            otherHealth = trial.resume;
          }
        }
        // A knockout does not show how far off the hit was, so two starts that
        // end on the same one rank alike. Keep the second one too.
        if (start.training.evs && best && trial.resume !== best.resume && trial.resume.score[0] >= 3 &&
            level(trial.resume.score, best.resume.score)) {
          const { expected, actual } = trial.resume.built.report.diffs[0];
          if (expected.startsWith('|-damage|') && expected.endsWith('|0 fnt') !== actual.endsWith('|0 fnt')) otherKO = trial.resume;
        }
        if (!best || better(trial.resume.score, best.resume.score)) best = trial;
        if (best.built.report.complete || Date.now() >= (options.deadline ?? Infinity)) break;
      }
      if (best.built.report.complete) break;
      yield;
    }
  };
  const furthest = () => earlyTrial && better(earlyTrial.resume.score, best.resume.score) ? earlyTrial : best;
  const outcome = () => {
    const { resume, beforeProposal, ...result } = furthest();
    return { ...result, work, capped };
  };
  // Which spreads the first hits suggest hangs on the dice they were tried with,
  // and every later order goes on from there. Other dice can lead past a line that
  // no further team from the same start explains.
  const afresh = async function* () {
    for (let n = 1; n <= FRESH_STARTS && !best.built.report.complete && Date.now() < (options.deadline ?? Infinity); n++) {
      const previous = furthest().resume;
      const kept = [best, earlyTrial, otherHealth, otherKO];
      best = earlyTrial = otherHealth = otherKO = undefined;
      retrace = true;
      firstSeed = (options.sampleSeed ?? 1) + n * FRESH_SEED;
      earlier = work.rebuilds + work.reused;
      searchedOnce = true;
      options.onProgress?.('Starting the replay over from other dice.');
      yield* advance(orders);
      const current = furthest().resume;
      if (!better(best.resume.score, kept[0].resume.score)) [best, earlyTrial, otherHealth, otherKO] = kept;
      // Repeating the very same disagreement with other dice is a
      // reason to widen the team search. Keep trying dice for amounts,
      // rejected requests and different lines at the same position.
      if (start.training.evs && current.score[2] === -Infinity && level(current.score, previous.score)) {
        const [a, b] = [previous, current].map(t => t.built.report.diffs[0]);
        if (a.index >= 0 && b.index === a.index && a.expected === b.expected && a.actual === b.actual) {
          firstSeed = (options.sampleSeed ?? 1) + FRESH_STARTS * FRESH_SEED;
          break;
        }
      }
    }
  };
  const whole = async function* (first = orders) {
    yield* advance(first);
    if (!priorityPools && options.maxTrials == null) yield* afresh();
    scale *= WIDER;
    for (let pass = 1, turn = -1; pass < MOST_PASSES; pass++) {
      if (best.built.report.complete || options.maxTrials != null || Date.now() >= (options.deadline ?? Infinity)) break;
      if (earlyTrial && better(earlyTrial.resume.score, best.resume.score)) best = earlyTrial;
      if (pass > 2 && best.resume.score[0] <= turn) break;
      turn = best.resume.score[0];
      options.onProgress?.(`Searching on from turn ${turn} with ${WIDER} times the teams.`);
      retrace = searchedOnce = true;
      yield* advance(pass === 1 ? orders : ONWARD);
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

async function searchOrder(options, { teams, slots, training, valid, misses, shares, maxed, turns, difference, trialPlan }, order, resume, propose) {
  const { formatid, observed, channel, known, playerNames, sampleSeed, onProgress = () => {},
    maxProbes = 4000, deadline = Infinity, budgetScale = 1 } = options;
  const guided = order === 'guided' || order === 'empty';
  const usageFirst = order === 'usage' || guided;
  let redirected = false;
  if (true) console.log('ORDER', order, resume ? 'resume' : '');
  const validator = TeamValidator.get(formatid);
  const clause = validator.ruleTable.has('itemclause') && validator.dex.formats.get('itemclause').onValidateTeam;
  const inspectStats = (trial, earlier = order === 'fit') =>
    statHints(trial, slots, channel, difference(trial), earlier);
  const tried = new Set(), halves = {};
  const work = searchWork();
  // Don't commit the whole first pass to a local HP improvement.
  // Change to stat edits promptly and keep the original orders available.
  const finishing = order === 'finish';
  const ceiling = order === 'linked' ? 320 : order === 'joint' ? 128 : order === 'guided' ? 192 : START_LIMIT;
  if (finishing) order = 'repair';
  const maxTrials = ((options.maxTrials ?? options.openingTrials) ||
    Math.min(ceiling, 140 + turns.length * TRIALS_PER_TURN)) * budgetScale;
  const trials = () => work.rebuilds + work.reused;
  // Only extend a repair that has reached a later turn.
  const credit = () => options.healthBudget && resume ? Math.min(options.healthBudget,
    Math.max(0, best.score[0] - resume.score[0]) * TRIALS_PER_TURN * budgetScale) : 0;
  const done = () => trials() >= maxTrials + credit() || Date.now() >= deadline ||
    finishing && trials() >= 192 * budgetScale && best.score[0] === resume.score[0] && best.score[1] === resume.score[1];
  const pack = (team, s) => {
    const key = Teams.pack(team);
    if (!valid.has(key)) {
      const legal = checkedTeam(formatid, team, `p${s + 1}`, { trial: true });
      valid.set(key, legal && Teams.pack(legal));
    }
    return valid.get(key);
  };
  // One that flinched or slept never said what it had chosen.
  const unsaid = (turn, whom) => !turns[turn].some((line) => {
    const [, kind, who, , move] = line.split('|');
    return who === whom && (kind === 'move' || kind === 'cant' && move);
  });
  const failedOnlyIn = (got, want) => want[1] === 'move' && [1, 2, 3].every(i => want[i] === got[i]) && got.includes('[still]') && !want.includes('[still]');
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
      return slots.map(x => {
        if (x === slot) return { slot: x, moves: !validator.dex.items.get(set.item).isChoice && withoutFillers(set) };
        const seals = x.side !== slot.side && trial.sets[x.s][x.i].moves.some(m => validator.dex.moves.get(m).condition?.onFoeDisableMove);
        const owner = seals && copiedBy(x, turn), { moves = [], boxes } = owner ? trial.sets[owner.s][owner.i] : {}, guessed = boxes?.standIns || [];
        return { slot: owner, moves: owner !== slot && guessed.some(m => shown.includes(m)) && moves.filter(m => !guessed.includes(m) || !shown.includes(m)) };
      }).filter(({ slot: x, moves }) => x && !x.pinned && moves?.length);
    });
  };
  const unhelped = new Map();
  let best0 = null;
  const test = async (sets, base, retry, prior = base) => {
    const packedTeams = sets.map(pack);
    const dbg = msg => { if (true) { const was = (base?.sets ? base : best0)?.sets; const ch = []; if (was) sets.forEach((t, x) => t.forEach((m, y) => { const o = was[x][y]; for (const k of ['item', 'ability', 'nature', 'moves', 'evs', 'ivs']) if (JSON.stringify(m[k]) !== JSON.stringify(o?.[k])) ch.push(`p${x+1}.${m.species}.${k}=${JSON.stringify(m[k])}`); })); console.log('   test', retry || '', ch.join(' ').slice(0, 300), '=>', msg); } };
    if (packedTeams.some(x => !x)) { dbg('ILLEGAL');
      if (!base) sets.forEach((team, s) => checkedTeam(formatid, team, `p${s + 1}`, { noStart: !known[s] }));
      return;
    }
    const key = packedTeams.join('\n');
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
    const wide = unshown(base), began = Date.now();
    const built = await reconstruct({
      formatid, observed, channel, packedTeams, playerNames, sampleSeed, deadline, trialPlan, threads: 1, forced: options.forced,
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
      pins: base?.built.pins, settledRolls: retry === 'rolls',
      // An unseen choice keeps its number only under the layout it was found in.
      layouts: base?.built.pins?.layouts ?? base?.built.layouts,
      // When one slot changes, the first disagreement often stays on
      // this turn. Save the new team's state there on its way through.
      snapshotHint: base?.built.report.diffs?.[0]?.turn,
    });
    if (built.pins) built.pins = { ...built.pins, layouts: built.layouts };
    learnShares(shares, built.log);
    for (const [who, max] of usualMaxima(built.log)) {
      const slot = slots.find(slot => `${slot.side} ${slot.name}` === who);
      if (slot) maxed.set(slot, { max, set: sets[slot.s][slot.i] });
    }
    work.rebuilds++;
    for (const k of ['probes', 'backtracks', 'dieBacktracks']) work[k] += built.cost[k];
    const rank = score(built, channel);
    const trial = { sets, built, score: rank, sampleSeed };
    dbg(JSON.stringify(rank) + ' ' + String(built.report.diffs?.[0]?.actual).slice(0, 60) + ` #${built.cost.probes}p ${Date.now() - began}ms`);
    best0 ||= trial;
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
    // Several Speeds put in order at once deal the dice of a turn out anew, so
    // there any line but the next actor's can be a die.
    const unlucky = (d = difference(drawn)) => otherLength(d) || otherHits(d) || otherTarget(d, validator.dex) ||
      retry === 'speeds' && ![d.expected, d.actual].every(line => opensMoveAct(line) || String(line).startsWith('|switch|'));
    while (base && (!retry || retry === 'speeds') && !better(drawn.score, best.score) && !Number.isFinite(drawn.score[2]) &&
      !drawn.built.report.complete && unlucky()) {
      const redrawn = await test(sets, drawn, 'redraw');
      if (!better(redrawn.score, drawn.score)) break;
      drawn = redrawn;
    }
    // A choice Showdown refused for a guess says nothing about what was asked here: ask it
    // again without that guess.
    for (const { slot, moves } of base && !drawn.built.report.complete ? refusedFor(drawn) : []) {
      const bare = await test(replace(drawn.sets, slot, { moves }), drawn);
      if (bare && better(bare.score, drawn.score)) return bare;
    }
    if (drawn !== trial) return drawn;
    if (remember && !built.report.complete && !better(rank, base.score) && misses.size < 2400) {
      const { inputLog, pins, report: { diffs } } = built;
      misses.set(key, { pinsKey: base.pinsKey, built: { inputLog, pins, report: { diffs } }, score: rank });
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
    if (patch.item && clause) {
      for (const [j, other] of team.entries()) {
        if (j === i || other.boxes?.item !== 'assumed' || toID(other.item) !== toID(patch.item)) continue;
        if (clause.call(validator, [team[i], other], validator.format, {})?.length) team[j] = withBoxes(other, { item: '' });
      }
    }
    return next;
  };
  let best = resume || await test(teams);
  const redrawn = new Set(), walked = new Set(), solved = new Set();
  const fitted = new Set();
  const fitting = order === 'fit' || order === 'joint' || order === 'linked';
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
    // A fitted group can reach a later choice in the wrong order.
    // Retry that order before returning to the next hit.
    if (fitting) order = Number.isFinite(best.score[2]) ? 'fit' : 'repair';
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
    const redrawHP = order === 'trade' ? best.score[2] >= -2 : !usageFirst && Number.isFinite(best.score[2]);
    // A changed announcement can be a previously drawn duration, or
    // one more outcome of a multi-way draw on this very turn. Let the
    // simulator retry its choices before disturbing either team.
    const extraDraw = (guided || order === 'stats') && want[1]?.startsWith('-') && got[1]?.startsWith('-') &&
      !HP_FIELD[want[1]] && !HP_FIELD[got[1]] && !sameEffect;
    if ((extraDraw || diff.turn > 1 && (redrawHP || sameEffect)) && !redrawn.has(position)) {
      redrawn.add(position);
      const replayed = await test(best.sets, best, 'redraw');
      if (better(replayed.score, best.score)) {
        if (extraDraw) redirected = true;
        best = replayed;
        continue;
      }
    }
    const announcement = command => !!command?.startsWith('-') && !HP_FIELD[command];
    const earlierHit = order === 'repair' && best.score[2] >= -2 && best.score[2] < 0;
    if (options.maxTrials == null && diff.turn > 1 && (earlierHit || announcement(want[1]) !== announcement(got[1]))) {
      const guesses = earlierHit ? earlierHitPins(best.built, diff.turn, want[2]) : priorDraws(best.built, diff.turn);
      for (const pins of guesses) {
        if (done()) break;
        const trial = await test(best.sets, { built: { ...best.built, pins } }, 'prior');
        if (trial && better(trial.score, best.score)) {
          redirected = true;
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
    // A better fit for one holder can spoil a recovery on the
    // other side. Replay the edited commands with the proposed dice
    // before the ordinary reconstruction redraws those earlier hits.
    const editedTrial = async (sets, slot, pins, allowChangedEnd = false, also = null) => {
      if (!pins?.subs || !best.built.inputLog.some(line => line.startsWith('>rng at '))) return;
      const replacements = new Map();
      for (const { side, s } of also ? [slot, also] : [slot]) {
        const team = pack(sets[s], s);
        if (!team) return;
        replacements.set(`>player ${side} `, team);
      }
      const inputLog = best.built.inputLog.map(line => {
        if (line.startsWith('>rng at ')) return atLine(pins.subs);
        for (const [prefix, team] of replacements) {
          if (line.startsWith(prefix)) return prefix + JSON.stringify({ ...JSON.parse(line.slice(prefix.length)), team });
        }
        return line;
      });
      const rawLog = await replayRaw(inputLog);
      if (!allowChangedEnd && rawLog.length !== best.built.rawLog.length) return;
      return { sets, built: { inputLog, rawLog, pins } };
    };
    const refitTransfer = async (sets, slot, other, pins) => {
      const base = await editedTrial(sets, slot, pins);
      if (!base) return;
      const previousLog = best.built.rawLog;
      work.passes++;
      const given = options.sets[other.s][other.i];
      for await (const edit of healthEdits(base, given, other, diff, channel, training, { previousLog })) {
        if (done()) break;
        const teams = replace(sets, other, edit.patch);
        const trial = { built: { ...best.built, pins: edit.pins || pins } };
        const played = await test(teams, trial, 'prior');
        if (played && better(played.score, next.score)) next = played;
        if (played?.built.report.complete) return true;
      }
      return further();
    };
    // Two recipients can depend on one earlier attack stat. Try a
    // change there with the previous hits on both recipients refitted.
    const refitPair = async (slot, links) => {
      for (const [source, byStat] of links) for (const [stat, hit] of byStat) {
        if (hit.size < 2 || !hit.has(slot)) continue;
        const other = [...hit].find(p => p !== slot && !p.max && !p.pinned);
        if (!other) continue;
        const set = best.sets[source.s][source.i];
        if (source.pinned || source.max || !Number.isInteger(set.evs[stat])) continue;
        for (const step of [-8, -16, -32, -64, 8, 16, 32, 64]) {
          if (done() || work.passes >= 36 * budgetScale) return;
          const value = set.evs[stat] + step;
          if (value < 0 || value > training.cap) continue;
          const evs = invest(set.evs, stat, value, training.budget);
          const base = await editedTrial(replace(best.sets, source, { evs }), source, best.built.pins);
          if (!base) continue;
          let trials = [{ sets: base.sets, pins: base.built.pins }];
          for (const target of [slot, other]) {
            const given = options.sets[target.s][target.i];
            const fits = [];
            work.passes++;
            const prior = { previousLog: best.built.rawLog };
            for await (const edit of healthEdits(base, given, target, diff, channel, training, prior)) {
              for (const hold of trials) {
                const pins = { ...hold.pins, subs: { ...hold.pins.subs } };
                for (const [i, v] of Object.entries(edit.pins?.subs || {})) {
                  if (base.built.pins.subs[i] !== v) pins.subs[i] = v;
                }
                fits.push({ sets: replace(hold.sets, target, edit.patch), pins });
              }
              if (fits.length >= 4) break;
            }
            if (fits.length || target === slot) trials = fits;
            if (!trials.length) break;
          }
          for (const { sets, pins } of trials) {
            if (done()) return;
            const played = await test(sets, { built: { ...best.built, pins } }, 'prior');
            if (played && better(played.score, next.score)) next = played;
            if (further()) return true;
          }
        }
        break;
      }
    };
    // A hit can require both a different ability on its recipient and
    // different rolls on previous hits taken under that ability. Ask
    // about the repeated attack stat first, then an earlier teammate.
    const refitAbility = async (holder, history) => {
      const current = best.sets[holder.s][holder.i];
      const events = history.damageReads.get(`${holder.side}:${holder.i}`);
      const source = history.hints.find(({ slot, stat }) =>
        history.earlierTargets.get(slot)?.get(stat)?.has(holder))?.slot;
      if (!events || !source || source.max || source.pinned) return;
      const seen = ability => effectMatchesLooked(validator.dex, 'ability', ability, events);
      const partner = [...history.earlierTargets].find(([p, byStat]) =>
        p !== source && !p.pinned && !p.max && [...byStat.values()].some(t => t.has(holder)))?.[0];
      const stat = history.hints.find(h => h.slot === holder && h.stat !== 'hp')?.stat;
      const changes = [{}];
      if (stat && current.ivs?.[stat] != null && current.ivs[stat] !== training.ivCap &&
          options.sets[holder.s][holder.i].ivs?.[stat] == null) {
        changes.push({ ivs: { [stat]: training.ivCap } });
      }
      const edits = async (base, slot) => {
        if (!slot || done() || work.passes >= 36 * budgetScale) return [];
        const given = options.sets[slot.s][slot.i];
        const mode = { outgoing: true, previousLog: best.built.rawLog, lastHit: slot === source };
        const found = [];
        work.passes++;
        for await (const edit of healthEdits(base, given, slot, diff, channel, training, mode)) {
          if (slot !== source || edit.repeated) found.push(edit);
          if (found.length === 4) break;
        }
        return found;
      };
      for (const ability of holder.abilities) {
        if (ability === current.ability || !seen(current.ability) && !seen(ability)) continue;
        for (const patch of changes) {
          if (done() || work.passes >= 36 * budgetScale) return;
          const offered = replace(best.sets, holder, { ability, ...patch });
          const base = await editedTrial(offered, holder, best.built.pins, true);
          if (!base) continue;
          const first = await edits(base, source);
          if (!first.length) continue;
          const second = await edits(base, partner);
          if (!second.length) {
            second.push(null);
            // The partner's earlier hit may have needed a guessed
            // item only under the old ability. Refit without it too.
            if (!done() && work.passes < 36 * budgetScale &&
                partner?.items.includes('') && offered[partner.s][partner.i].item) {
              const plain = replace(offered, partner, { item: '' });
              const replay = await editedTrial(plain, holder, best.built.pins, true, partner);
              if (replay) for (const edit of await edits(replay, partner)) {
                second.push({ ...edit, patch: { ...edit.patch, item: '' } });
              }
            }
          }
          for (const a of first) for (const b of second) {
            if (done()) return;
            let teams = replace(offered, source, a.patch);
            if (b) teams = replace(teams, partner, b.patch);
            const pins = base.built.pins;
            const subs = { ...pins.subs, ...a.pins?.subs };
            for (const [k, v] of Object.entries(b?.pins?.subs || {})) {
              if (v !== pins.subs[k]) subs[k] = v;
            }
            const prior = { built: { ...best.built, pins: { ...pins, subs } } };
            const trial = await test(teams, prior, 'prior');
            if (trial && better(trial.score, next.score)) next = trial;
            if (further()) return true;
          }
          break;
        }
      }
    };
    // Another ability can bring back what the old one kept away before this line, such
    // as the damage of Spikes. An item can keep that away as well.
    const keptAway = async (slot, trial) => {
      const actual = String(difference(trial).actual), [, , who = ''] = actual.split('|'), { from } = tagsOf(actual);
      if (!better(best.score, trial.score) || !from || /^(?:item|ability): /.test(from) || !slot.items.length ||
        identSide(who) !== slot.side || identName(who) !== slot.name) return false;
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
    const shownBy = name => slots.find(x => x.side === name?.slice(0, 2) && x.name === name.slice(5));
    // What its item was thought to spare it from (Safety Goggles in a Sandstorm) can have been its ability's
    // doing (Sand Rush), so that it was free to hold another. One answer goes for all that show the same line.
    const sparing = new Map();
    const sparedByAbility = async (trial, base) => {
      if (!trial?.built.report.diffs.length || !better(base.score, trial.score)) return trial;
      const { turn, index, expected, actual } = difference(trial), [, kind, who] = String(actual).split('|'), slot = shownBy(who);
      if (!kind?.startsWith('-') || !slot || slot.pinned || String(expected).startsWith(`|${kind}|${who}|`)) return trial;
      const was = base.sets[slot.s][slot.i], set = trial.sets[slot.s][slot.i], key = `${slot.side}:${slot.i}:${turn}:${index}`;
      if (toID(was.item) === toID(set.item) || toID(was.ability) !== toID(set.ability)) return trial;
      const abilities = sparing.get(key) || slot.abilities.filter(ability => toID(ability) !== toID(set.ability));
      sparing.set(key, []);
      for (const ability of abilities) {
        const again = !done() && await test(replace(trial.sets, slot, { ability }), base);
        if (!again || !better(again.score, trial.score)) continue;
        sparing.set(key, [ability]);
        return again;
      }
      return trial;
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
      if (patch.item !== undefined && !patch.ability && !other) trial = await sparedByAbility(trial, base);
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
        retreats.push({ slot, trial, changedItem: patch.item !== undefined, changedAbility: patch.ability !== undefined });
      } else if (trial && base === freed?.base && !other && Number.isFinite(trial.score[2])) freed.trials.push({ slot, trial });
      else if (trial && base === best && !other) {
        noteTurned(slot, trial, patch);
        // Another ability can speak of a move only guessed for a foe (Anticipation).
        if (Object.keys(patch).join() === 'ability' && (await keptAway(slot, trial) || identName(String(difference(trial).actual).split('|')[2] || '') === slot.name &&
          await tryForeseen(trial, base))) return true;
      }
      return further();
    };
    // Changing an estimated maximum can disturb an earlier attack.
    // Ask which items the simulator consulted there, keep the ones
    // that changed the hit, then vary the other investment with them.
    const refitAttack = async (slot, changed) => {
      const limit = trials() + 120;
      const useful = new Map();
      for (const trial of [changed.at(-1), changed[0], ...changed.slice(1, -1).reverse()]) {
        if (done() || trials() >= limit) break;
        const { hints, equipment } = await inspectStats(trial);
        if (!hints.some(h => h.slot === slot && h.stat === 'hp')) continue;
        for (const { slot: other, stat } of hints) {
          if (other === slot || stat === 'hp' || other.pinned) continue;
          const current = trial.sets[other.s][other.i];
          let items = useful.get(other);
          if (!items) {
            items = new Set([current.item]);
            useful.set(other, items);
            const gear = equipment.get(`${other.side}:${other.i}`);
            const asked = new Set([...(gear?.values() || [])].flatMap(events => [...events]));
            const matches = other.items.filter(item => effectMatchesLooked(validator.dex, 'item', item, asked));
            for (const item of new Set([...matches, ...other.extraItems(gear)])) {
              if (done() || trials() >= limit) break;
              if (item === current.item) continue;
              const altered = await test(replace(trial.sets, other, { item }), trial);
              if (!altered) continue;
              if (better(altered.score, next.score)) next = altered;
              if (further()) return true;
              const prior = difference(trial);
              const mismatch = difference(altered);
              if (mismatch?.turn === prior.turn && mismatch.index === prior.index &&
                  mismatch.actual !== prior.actual) items.add(item);
            }
          }
          for (const item of items) {
            for (const v of new Set([current.evs[stat], 0, training.cap, 32, 96, 160, 224, 64, 128, 192])) {
              const evs = invest(current.evs, stat, v, training.budget);
              if (await tryChange(other, { item, evs }, trial)) return true;
            }
          }
        }
      }
      return false;
    };
    // An ability change can undo a prior hit on a different
    // opponent. Try both ends of that opponent's investment before
    // the larger search over items on the current turn.
    if (order === 'recover') {
      candidates: {
        const reads = await inspectStats(best);
        for (const changed of new Set(reads.hints.map(h => h.slot))) {
          if (changed.pinned) continue;
          for (const ability of changed.abilities) {
            if (done()) break candidates;
            if (toID(ability) === toID(best.sets[changed.s][changed.i].ability)) continue;
            const trial = await test(replace(best.sets, changed, { ability }), best);
            if (!trial) continue;
            if (better(trial.score, next.score)) { next = trial; break candidates; }
            if (trial.score[0] >= best.score[0] || !Number.isFinite(trial.score[2])) continue;
            for (const { slot, stat } of (await inspectStats(trial)).hints) {
              if (slot === changed || stat === 'hp') continue;
              const fixed = options.sets[slot.s][slot.i].nature;
              const ends = extremes(slot, trial.sets[slot.s][slot.i], stat, validator.dex, fixed, training);
              for (const patch of [...slot.guesses.slice(0, 3), ...ends]) {
                if (await tryChange(slot, patch, trial)) break candidates;
              }
            }
          }
        }
      }
      best = next;
      break search;
    }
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
    // One that was shown to have its Speed for its best stat (Quark Drive) keeps the others below it.
    const swiftest = new Set(turns.flat().map(line => /^\|-start\|(p[12])[a-d]: ([^|]*)\|(?:protosynthesis|quarkdrive)spe/.exec(line)?.slice(1).join(': ')));
    // Without a boost since it came in, only a Speed that the others can stay below under some nature goes with that.
    const unaided = new Set(), boosted = new Set(), changesForm = new Set();
    for (const line of turns.flat()) {
      const [, kind, who = '', what = ''] = line.split('|'), id = `${identSide(who)}: ${identName(who)}`;
      if (kind === 'detailschange' || kind === '-formechange') changesForm.add(id);
      else if (kind === 'switch' || kind === 'drag') boosted.delete(id);
      else if (/^-(?:boost|unboost|setboost|swapboost|copyboost|invertboost)$/.test(kind)) boosted.add(id);
      else if (kind === '-start' && /^(?:protosynthesis|quarkdrive)spe/.test(what) && !boosted.has(id)) unaided.add(id);
    }
    const staysBest = (model, slot, set, nature, value) => !unaided.has(`${slot.side}: ${slot.name}`) || ['atk', 'def', 'spa', 'spd'].every(s =>
      model.statModify(model.dex.species.get(set.species).baseStats, { ...set, nature, evs: { ...set.evs, [s]: 0 }, ivs: { [s]: training.evs ? training.ivsOf(set, s)[0] : set.ivs?.[s] ?? training.ivCap } }, s) < value);
    const belowSpeed = (model, slot, set, patch) => {
      if (!swiftest.has(`${slot.side}: ${slot.name}`)) return patch;
      const next = { ...set, ...patch, evs: { ...set.evs, ...patch.evs }, ivs: { ...set.ivs, ...patch.ivs } }, { baseStats } = model.dex.species.get(set.species);
      const value = s => model.statModify(baseStats, { ...next, ivs: { [s]: next.ivs[s] ?? training.ivCap } }, s);
      for (const s of ['atk', 'def', 'spa', 'spd']) {
        while (value(s) >= value('spe') && next.evs[s] > 0) next.evs[s] = Math.max(0, next.evs[s] - (training.evs ? 4 : 1));
        if (value(s) >= value('spe') && training.evs) next.ivs[s] = training.ivsOf(set, s)[0];
      }
      return { ...patch, evs: next.evs, ...(training.evs && { ivs: next.ivs }) };
    };
    const fitOrder = async (model, { trial: base, moved }) => {
      const known = new Map(), pairs = [], formes = new Set();
      // Another item can put an earlier turn out of order. The hits
      // matched before that change still need their investments.
      const through = difference(better(best.score, base.score) ? best : base);
      let trial = base, reached;
      while (pairs.length < 10 && !done()) {
        const d = difference(trial);
        const entry = arriving(d);
        const lines = entry || [d.expected, d.actual].map(String), who = lines.map(holderOf);
        // In its place at last, it can still flinch from what hit it before that.
        if (trial !== base && who[0] && who[0] === who[1]) await trySparing(trial);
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
          if (!slot || slot.pinned) return { side: identSide(name), name: identName(name) };
          if (!known.has(slot)) {
            const set = base.sets[slot.s][slot.i];
            const now = model.statModify(model.dex.species.get(set.species).baseStats, { ...set, ivs: { spe: set.ivs?.spe ?? training.ivCap } }, 'spe');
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
          !!entry || !evolving && lines.every(line => line.startsWith('|-'));
        const closing = !switching && over && atClose(d, turns);
        const paced = await paces(trial, d.turn, { ended: over && !closing, moves: lines.every(opensMoveAct), closing }, actors);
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
        // A shared end-of-turn effect can run in the opposite order
        // to the moves. Let the closest Speeds tie on the first try.
        const prior = closing && turns[d.turn].slice(0, d.index).filter(opensMoveAct).map(holderOf);
        const reverse = prior && prior.indexOf(who[1]) >= 0 && prior.indexOf(who[1]) < prior.indexOf(who[0]) &&
          tagsOf(lines[0]).from === tagsOf(lines[1]).from;
        // Both meet halfway. Where that undoes an earlier hit, one of them alone
        // may still have the room.
        const meet = async held => {
          const speeds = !reverse && orderedSpeeds(pairs, known, false, held) || orderedSpeeds(pairs, known, true, held) ||
            orderedSpeeds(pairs.map(x => ({ ...x, strict: false })), known, true, held);
          let { sets } = base;
          const changed = [];
          if (!speeds && !held) for (const slot of known.keys()) crossed.add(slot);
          for (const [slot, { value, v, set: { nature, ivs } }] of speeds || []) {
            const set = base.sets[slot.s][slot.i];
            if (value === known.get(slot).now && (!formes.has(slot) || set.nature === nature)) continue;
            changed.push(`${slot.side}:${slot.i}:spe`);
            // Two natures that give one Speed give another forme two.
            const natures = model.dex.natures.all().filter(n => !formes.has(slot) ||
              ['plus', 'minus'].every(sign => (n[sign] === 'spe') === (model.dex.natures.get(nature)[sign] === 'spe')));
            sets = replace(sets, slot, belowSpeed(model, slot, set, heldSpread(model, set, 'spe', value, options.sets[slot.s][slot.i].nature ? [set.nature] :
              natures.map(n => n.name).filter((n, i, all) => staysBest(model, slot, set, n, value) || !all.some(x => staysBest(model, slot, set, x, value))), training, unread(slot, through)) ||
              { nature, evs: invest(set.evs, 'spe', v, training.budget), ...(training.evs && { ivs }) }));
          }
          const played = changed.length && await test(sets, trial, 'speeds', base);
          return played && { trial: played, moved: [...new Set([...moved, ...changed])], both: changed.length > 1 };
        };
        let step = await meet();
        if (!step) return reached;
        for (const held of step.both ? [pair.first, pair.second] : []) {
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
    // A stand-in that acted too soon can hide a choice that never
    // executed. Rank alternatives by the Dex and let the simulator
    // decide the order, including any effects that change priority.
    // An action that sleep, a flinch or its own confusion stopped shows no move at
    // all: one of each other priority is enough to find its place.
    const tryStopped = async (base, lines, actors) => {
      const d = difference(base), hurt = tagsOf(turns[d.turn]?.[d.index + 1] || '').from === 'confusion';
      // A choice replaced before execution is invisible too. The
      // observed move need not have the priority of the chosen one.
      const actions = trialPlan.plain?.plans[d.turn]?.actions;
      const stopped = lines.findIndex((l, i) => l[1] === 'cant' && !l[4] ||
        i === 0 && hurt && l[1] === '-activate' && l[3] === 'confusion' ||
        l[1] === 'move' && actions?.[identSide(l[2])]?.some(action => action?.encored && action.user === l[2]));
      const slot = actors[stopped];
      if (!slot || slot.pinned) return false;
      const set = base.sets[slot.s][slot.i];
      const optional = set.boxes?.standIns || [];
      const required = set.moves.filter(m => !optional.includes(m));
      const priority = m => validator.dex.moves.get(m).priority;
      // An ability can move some of them forward (Gale Wings).
      const places = m => { const move = validator.dex.moves.get(m); return [move.priority, placeOf(move, set)]; };
      const has = set.moves.map(m => places(m).join()), known = set.moves.flatMap(places);
      // A guess can also be what put its place on an earlier turn right, and
      // stays: one of each priority, as far as there is room.
      const kept = [...required, ...optional].filter((m, k, all) => k < required.length || !all.slice(0, k).some(x => priority(x) === priority(m))).slice(0, 3);
      const kinds = new Map();
      for (const id of set.boxes && required.length < 4 ? replayMovePool(validator.dex, formatid, validator.dex.species.get(set.species).id) : []) {
        const move = validator.dex.moves.get(id), at = places(id), key = `${at} ${move.category === 'Status'}`;
        if (!has.includes(at.join()) && !kinds.has(key) &&
          (stopped ? Math.min(...at) < Math.max(...known) : Math.max(...at) > Math.min(...known))) kinds.set(key, move);
      }
      const locked = slot.items.length && validator.dex.items.get(set.item).isChoice;
      for (const move of kinds.values()) {
        const moves = [...required, move.name];
        if (await tryChange(slot, { moves }, base)) return true;
        // A guessed item can lock the user to a different move. A
        // new priority alone will not change what the simulator offers.
        if (locked && await tryChange(slot, { moves, item: '' }, base)) return true;
        if (kept.length > required.length && await tryChange(slot, { moves: [...kept, move.name] }, base)) return true;
      }
      // With an ordinary one it can still be in the wrong place by its Speed alone.
      const ordinary = [...kinds.values()].sort((a, b) => Math.abs(places(a.id)[1]) - Math.abs(places(b.id)[1])).slice(0, 2);
      const model = ordinary.length && new Battle({ formatid });
      if (model) try {
        for (const move of ordinary) {
          const trial = !done() && await test(replace(base.sets, slot, { moves: [...required, move.name] }), base, 'prior');
          const paced = trial && await inPlace(model, { trial, moved: [`${slot.side}:${slot.i}:swap`] });
          // What the others gave up for their Speed can be what an earlier hit went by.
          if (paced && !further()) await solveHits(paced.trial);
          if (further()) return true;
        }
      } finally { model.destroy(); }
      return false;
    };
    // Two actors printed the same kind of line in the opposite order.
    // Ask about their common spreads and both extremes together before
    // trying equipment that could also disturb the following request.
    const tryOrder = async (base, refused = false, fixed = null) => {
      const d = difference(base);
      const lines = [d.expected, d.actual].map(line => {
        const parts = String(line).split('|');
        if (!/^p[12][a-d]: /.test(parts[2])) parts[2] = tagsOf(String(line)).of;
        return parts;
      });
      const actions = [d.expected, d.actual].every(opensMoveAct);
      const switching = lines.every(p => p[1] === 'switch');
      // Different effects can announce the two leads. Treat their
      // public subjects as order hints, whatever each line calls them.
      const announced = lines.every(p => p[1]?.startsWith('-'));
      const leads = d.turn === 0 && expandedFormat(formatid) && announced;
      // The effects at the end of a turn run by Speed too, whatever each prints.
      const residual = training.evs && announced && (order === 'repair' || base !== best) &&
        turns[d.turn].indexOf('|upkeep') > d.index;
      if (!actions && !switching && !leads && !residual && !(announced && lines[0][1] === lines[1][1])) return false;
      if (!lines.every(p => /^p[12][a-d]: /.test(p[2])) || lines[0][2] === lines[1][2]) return false;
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
          for (const value of [i === 0 ? training.cap : 0, training.cap >> 1]) {
            const evs = invest(set.evs, 'spe', value, training.budget);
            if (await tryChange(slot, { evs }, base)) return true;
          }
        }
        return false;
      }
      if (actions && await tryStopped(base, lines, actors)) return true;
      if (actions && actors[1] && !actors[1].pinned && lines[1][1] === 'move') {
        const slot = actors[1], set = base.sets[slot.s][slot.i];
        const { dex } = validator;
        const shown = dex.moves.get(lines[1][3]);
        const optional = set.boxes?.standIns;
        if (shown.exists && optional?.some(m => dex.moves.get(m).id === shown.id)) {
          const required = set.moves.filter(m => !optional.includes(m));
          const pool = replayMovePool(dex, formatid, dex.species.get(set.species).id);
          const later = [...pool].map(m => dex.moves.get(m))
            .filter(m => m.exists && m.priority < shown.priority && !required.includes(m.name))
            .sort((a, b) => a.priority - b.priority);
          for (const move of later) {
            if (await tryChange(slot, { moves: [...required, move.name] }, base)) return true;
          }
        }
      }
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
      if ((base === best || refused) && order === 'repair' && !done() && actions) {
        const tiedOrders = [];
        const tied = await tiedInvestments(base, actors, d.turn, training);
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
        if (usageFirst) continue;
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
      if ((actions || switching && chaining) && !usageFirst && (base !== best || order === 'repair')) {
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
        if (usageFirst) return false;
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
      if ((base === best || refused) && order === 'repair' && !training.evs && !done()) {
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
    const itemsFor = async (trial, by, hit, turn, at, items) => {
      const weights = await itemWeights(trial, by, turn, at, items);
      const [least, most] = [Math.min(...hit.steps), Math.max(...hit.steps)];
      const off = item => Math.max(0, Math.log(least / weights.get(item)), Math.log(weights.get(item) / most));
      return [...items].filter(item => weights.has(item) && weights.get(item) > 1 === hit.more).sort((a, b) => off(a) - off(b));
    };
    const askedItems = (slot, asked) => new Set([...slot.items.filter(item => effectMatchesLooked(validator.dex, 'item', item, asked)),
      ...slot.extraItems(asked && new Map([[0, asked]]))]);
    // The item let go can have been what put an earlier order right (Choice Scarf).
    // With another one, an ability that changes its Speed can.
    const repaced = async (trial, slot) => {
      if (trial.built.report.complete || !actorsOf(difference(trial)).includes(slot)) return trial;
      for (const ability of slot.abilities) {
        if (done() || !validator.dex.abilities.get(ability).onModifySpe || toID(ability) === toID(trial.sets[slot.s][slot.i].ability)) continue;
        const paced = await test(replace(trial.sets, slot, { ability }), trial);
        if (paced && better(paced.score, trial.score)) return paced;
      }
      return trial;
    };
    // The forme whose HP a slot had in the last trial.
    const bodyIn = (model, slot, set) => {
      const { max, set: played } = maxed.get(slot) || {};
      return played?.species === set.species ? bodyOf(model, played, max) : model.dex.species.get(set.species);
    };
    // The nearest maxima among those that print the most of what was shown.
    const likelyHp = (model, trial, slot, times) => {
      const set = trial.sets[slot.s][slot.i], species = bodyIn(model, slot, set);
      const wrong = unshownBy(formatid, set, shares, slot, turns);
      const all = nearbyHp(formatid, set, training, Infinity).map(patch => {
        const next = { ...set, ...patch };
        return { patch, wrong: wrong(hpAt(model, species, next, next.evs.hp)) };
      });
      const least = Math.min(...all.map(x => x.wrong));
      const likely = all.filter(x => x.wrong === least);
      if (!times || !likely.length) return likely.map(x => x.patch);
      const now = hpAt(model, species, set, set.evs.hp);
      return [...new Set(times.map(by => likely.reduce((a, b) => {
        const off = ({ patch }) => Math.abs(hpAt(model, species, { ...set, ...patch }, (patch.evs || set.evs).hp) - now * by);
        return off(b) < off(a) ? b : a;
      }).patch))];
    };
    // That maximum with every other stat left as it is, where some spread has both.
    const alone = (model, trial, slot, patch) => {
      const set = trial.sets[slot.s][slot.i];
      if (!patch.evs || STAT_IDS.every(s => s === 'hp' || patch.evs[s] === set.evs[s])) return patch;
      const wanted = hpAt(model, model.dex.species.get(set.species), { ...set, ...patch }, patch.evs.hp);
      return heldSpread(model, set, 'hp', wanted, options.sets[slot.s][slot.i].nature ? [set.nature] :
        model.dex.natures.all().map(n => n.name), training) || patch;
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
            // A move can heal by a stat instead (Strength Sap).
            const amounts = !hit && !giver && kind === '-heal' && !tagsOf(missed.expected).from ?
              (await statHints(trial, slots, channel, missed, false)).amounts : [];
            // What is given is a share of the giver's maximum, shown out of the taker's.
            const times = (gave || amounts.length) && gainOff(missed, turns);
            const split = gave && kind === '-sethp' && splitOff(trial, missed, turns, channel);
            const hints = [...times ? amounts : [],
              ...holders.map(slot => ({ slot, by: slot, stat: 'hp', raises: Boolean(hit?.shares) && slot === hit.target })),
              ...hit ? readings(hit.target) : []];
            for (const { slot, by, stat, at, raises: attack, power } of hints) {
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
              const wanted = power ? [...new Set(hit.steps.map(power))].filter(times => times !== 1) : stat === 'hp' || hit ? (stat === 'hp' && hit?.shares || hit?.steps)?.map(times => attack ? times : 1 / times) : times;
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
              for (const patch of shared.length ? patches.flatMap(patch => [bulky(patch), patch]) : patches) {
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
              for (const item of (await itemsFor(trial, by, hit, (hit.diff || missed).turn, at, offered)).slice(0, 10)) {
                if (done() || trials() >= limit) return false;
                let edited = await test(replace(trial.sets, by, { item }), trial);
                if (!edited) continue;
                if (better(trial.score, edited.score)) edited = await repaced(edited, by);
                // One that takes the amount past what was shown leaves the rest to
                // the stats it opens again. So does one that undoes an earlier hit.
                const past = edited.score[0] === trial.score[0] && edited.score[1] === trial.score[1] &&
                  missedHit(edited, difference(edited), turns, slots)?.more === !hit.more;
                const undid = better(trial.score, edited.score) && readable(edited);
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
    const typed = (slot, { sets } = best) => {
      const set = sets[slot.s][slot.i], packed = pack(sets[slot.s], slot.s);
      const others = slot.variants.filter(({ j, name, type }) => (j < 0 ? type !== set.hpType : name !== set.moves[j]));
      if (!others.length) return [];
      // The validator filled in the IVs a set left open.
      const ivs = set.ivs || packed && Teams.unpack(packed)[slot.i]?.ivs;
      const model = new Battle({ formatid });
      try {
        return others.map(({ j, name, type }) => (j < 0 ? { hpType: type } : { moves: set.moves.with(j, name), ivs: undefined, hpType: undefined,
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
      const told = turns[diff.turn]?.[diff.index + (diff.expected === line)];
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
    // A move that failed only in the trial can go by every move its user knows (Last
    // Resort): the guesses for the ones not shown are what it failed for.
    const tryFewer = async () => {
      const slot = want[1] === 'move' && got[1] === 'move' && want[2] === got[2] && want[3] === got[3] &&
        String(diff.actual).includes('|[still]') && !String(diff.expected).includes('|[still]') &&
        slots.find(x => x.side === identSide(want[2]) && x.name === identName(want[2]));
      const set = slot && best.sets[slot.s][slot.i], optional = set?.boxes?.standIns || [];
      const moves = set ? set.moves.filter(m => !optional.includes(m)) : [];
      return moves.length > 0 && !slot.pinned && moves.length < set.moves.length &&
        /\.moveSlots\b/.test(String(validator.dex.moves.get(want[3]).onTry)) && await tryChange(slot, { moves });
    };
    // Some moves are told of before anybody acts (Focus Punch). Where only the trial tells of
    // one, for a Pokemon that was stopped or knocked out before it showed its choice, it had
    // chosen another: one of each priority is enough to find when that would have come.
    const tryUntold = async () => {
      const { dex } = validator, early = move => move.priorityChargeCallback || move.beforeTurnCallback;
      const told = move => Boolean(early(move)) && [early(move), move.condition?.onStart].some(tell => /-singleturn/.test(String(tell)));
      const slot = got[1] === '-singleturn' && told(dex.moves.get(String(got[3]).replace(/^move: /, ''))) &&
        slots.find(x => x.side === identSide(got[2]) && x.name === identName(got[2]));
      const set = slot && best.sets[slot.s][slot.i], guessed = set?.boxes?.standIns || [];
      if (!guessed.length || slot.pinned || turns[diff.turn].some(line => line.startsWith(`|move|${got[2]}|`))) return false;
      // Of one that never showed a move every one is a guess.
      const moves = set.moves.filter(name => !guessed.includes(name));
      if (moves.length === set.moves.length) return false;
      const kinds = new Map(moves.map(name => dex.moves.get(name)).filter(move => !told(move)).map(move => [placeOf(move, set), null]));
      for (const id of replayMovePool(dex, formatid, dex.species.get(set.species).id)) {
        const move = dex.moves.get(id), place = placeOf(move, set);
        if (!told(move) && !kinds.has(place)) kinds.set(place, move);
      }
      const others = [...kinds].filter(([, move]) => move).sort(([a], [b]) => Math.abs(a) - Math.abs(b)).map(([, move]) => [...moves, move.name]);
      for (const chosen of [...moves.length ? [moves] : [], ...others]) if (await tryChange(slot, { moves: chosen })) return true;
      return false;
    };
    // The choice of one that could not move can still use something up (Charge). Its item can
    // leave the guess no choice that does what the log shows, so it takes an attack that does.
    const tryIdle = async () => {
      const { dex } = validator, [, stopped, idle] = String(turns[diff.turn]?.[diff.index - 1]).split('|');
      const ended = stopped === 'cant' && [want, got].find(p => p[1] === '-end' && p[2] === idle);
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
      const { dex } = validator, [, cause] = want[1] === 'cant' && !want[4] && /^move: (.*)/.exec(want[3]) || [], by = cause && dex.moves.get(cause).condition?.onBeforeMove;
      const slot = by && slots.find(x => x.side === identSide(want[2]) && x.name === identName(want[2]));
      const set = slot && best.sets[slot.s][slot.i], guessed = set?.boxes?.standIns || [];
      if (!guessed.length || slot.pinned) return false;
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
      if (!failedOnlyIn(got, want) || !/\.foes\(\)[^]*\.moves\b/.test(String(onTryHit))) return false;
      const slot = slots.find(x => x.side === identSide(want[2]) && x.name === identName(want[2]));
      const parts = x => {
        const { species, moves, boxes } = best.sets[x.s][x.i], guessed = boxes?.standIns || [];
        const own = moves.filter(m => !guessed.includes(m)), room = !x.pinned && own.length < 4;
        return { slot: x, own, guessed: moves.filter(m => guessed.includes(m)), pool: room ? [...replayMovePool(dex, formatid, dex.species.get(species).id)].map(id => dex.moves.get(id).name) : [] };
      };
      const having = ({ slot, own, guessed }, move) => (own.includes(move) || guessed.includes(move) ? null :
        { slot, patch: { moves: [...own, move, ...guessed.slice(0, 3 - own.length)] } });
      for (const foe of slot ? [...standing(diff, turns, slots).values()].filter(x => x && x.side !== slot.side) : []) {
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
    const tryTurned = async () => {
      // The move line itself can show which comparison won. The target's
      // stats can matter just as much as the user's, even on a called move.
      if (sameMove(want, got) && want[4] === got[4] && tagsOf(diff.expected).anim !== tagsOf(diff.actual).anim) {
        reads ??= await inspectStats(best);
        const model = new Battle({ formatid });
        try {
          for (const { slot, stat } of reads.amounts) {
            const set = best.sets[slot.s][slot.i];
            const natures = options.sets[slot.s][slot.i].nature ? [set.nature] : model.dex.natures.all().map(n => n.name);
            const free = unread(slot, diff);
            // Two changes can both fix the animation. Prefer the one
            // that also fits the damage that follows.
            for (const most of [true, false]) {
              if (done() || next.built.report.complete) return further();
              const patch = heldEnd(model, set, stat, most, natures, training, free);
              if (patch) await tryChange(slot, patch);
            }
          }
          // A guessed item may have paid for an earlier hit. Trade
          // it for investment in the stat now being compared.
          if (!further()) for (const { slot, stat } of reads.amounts) {
            const set = best.sets[slot.s][slot.i];
            if (!set.item || !slot.items.includes('')) continue;
            const fixed = options.sets[slot.s][slot.i].nature;
            for (const patch of levels(set, stat, model.dex, fixed, training)) {
              if (done() || await tryChange(slot, { ...patch, item: '' })) return further();
            }
          }
        } finally { model.destroy(); }
        if (further()) return true;
      }
      const { dex } = validator, line = [...(turns[diff.turn] || []).slice(0, Math.max(0, diff.index))].findLast(l => opensMoveAct(l));
      const [, kind, who, name] = String(line).split('|'), move = kind === 'move' && dex.moves.get(name);
      if (!move || !['atk', 'spa'].every(stat => new RegExp(`getStat\\(["']${stat}["']`).test(String(move.onModifyMove)))) return false;
      const slot = slots.find(x => x.side === identSide(who) && x.name === identName(who)), set = slot && best.sets[slot.s][slot.i];
      if (!set || slot.pinned || options.sets[slot.s][slot.i].nature) return false;
      const model = new Battle({ formatid });
      try {
        const { baseStats } = dex.species.get(set.species), value = stat => model.statModify(baseStats, { ...set, ivs: { [stat]: set.ivs?.[stat] ?? training.ivCap } }, stat);
        const [less, more] = value('atk') > value('spa') ? ['atk', 'spa'] : ['spa', 'atk'], { plus } = dex.natures.get(set.nature);
        const evs = invest(set.evs, more, Math.max(set.evs[less], set.evs[more]), training.budget, less);
        const natures = dex.natures.all().filter(n => n.minus === less || !n.plus).sort((a, b) => (b.plus === plus) - (a.plus === plus) || (b.plus === more) - (a.plus === more));
        for (const nature of natures.slice(0, 3)) {
          const trial = !done() && await test(replace(best.sets, slot, { nature: nature.name, evs: { ...evs, [less]: 0 } }), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          if (!further() && readable(trial)) await solveHits(trial);
          if (further()) return true;
        }
      } finally { model.destroy(); }
      return false;
    };
    // Somebody else who stands there can make a hit larger or smaller by an ability (Friend Guard).
    const tryBystanders = async () => {
      const swings = ability => Object.keys(validator.dex.abilities.get(ability))
        .some(key => /^on(?:Ally|Any|Foe)(?:BasePower|Modify(?:Damage|Atk|Def|SpA|SpD))$/.test(key));
      for (const slot of missedHit(best, diff, turns, slots) ? standing(diff, turns, slots).values() : []) {
        if (!slot || slot.pinned || relevant.includes(slot)) continue;
        const now = best.sets[slot.s][slot.i].ability;
        for (const ability of slot.abilities) {
          if (toID(ability) !== toID(now) && (swings(ability) || swings(now)) && await tryChange(slot, { ability })) return true;
        }
      }
      return false;
    };
    // A target that never showed its choice may have chosen no move the guesses for it hold: a
    // Sucker Punch that hit takes an attack, one that failed a move that it cannot be used on.
    const tryAttacks = async () => {
      const { dex } = validator, missed = missedChoice(diff), used = dex.moves.get(want[3]);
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
        for (const usual of [true, false]) {
          const fits = fitting.filter(move => !move.priority === usual);
          if (fits.some(move => set.moves.includes(move.name))) continue;
          const { isChoice, onDisableMove } = slot.items.length ? dex.items.get(set.item) : {};
          for (const move of fits.slice(0, 4)) {
            const moves = [...required, move.name];
            if (await tryChange(slot, { moves })) return true;
            // What it is only guessed to hold can keep it from choosing that (Assault Vest, a Choice item),
            // and its hits then need something else.
            if (!isChoice && !(onDisableMove && move.category === 'Status')) continue;
            const bare = !done() && await test(replace(best.sets, slot, { moves, item: '' }), best);
            if (!bare) continue;
            if (better(bare.score, next.score)) next = bare;
            const fitted = !further() && readable(bare) && await solveHits(bare);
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
      const foes = [...standing(d, turns, slots).values()].filter(x => x && x.side !== side && !x.pinned &&
        base.sets[x.s][x.i].boxes?.standIns?.length);
      const required = x => base.sets[x.s][x.i].moves.filter(m => !base.sets[x.s][x.i].boxes.standIns.includes(m));
      const without = async spoken => {
        const [first, second] = foes.map(slot => ({ slot, patch: { moves: base.sets[slot.s][slot.i].moves.filter(m => required(slot).includes(m) || !spoken(m)) } }))
          .filter(({ slot, patch }) => patch.moves.length && patch.moves.length < base.sets[slot.s][slot.i].moves.length);
        if (!first || base === best) return !!first && await tryChange(first.slot, first.patch, best, second);
        // With the ability, that can still leave this line to be put right by another change.
        const trial = !done() && await test([first, ...second ? [second] : []].reduce((sets, { slot, patch }) => replace(sets, slot, patch), base.sets), furtherOf(base, prior));
        if (trial && better(trial.score, next.score)) next = trial;
        else if (trial) noteTurned(slots.find(x => x.side === side && x.name === identName(by[2])), trial, { ability: holder.ability });
        return further();
      };
      // One that the log tells of a little later is only in the wrong place.
      if (by !== want) return !isLater(d) && without(told);
      if (base !== best) return false;
      const named = want[4] && !want[4].startsWith('[') ? toID(want[4]) : '';
      // It names one of several: a guess that it would have named instead is none of them.
      if (named && got[2] === want[2] && tells(got) && await without(m => toID(String(told(named, m)?.[3])) !== named)) return true;
      for (const slot of foes) {
        if (of && !(slot.side === identSide(of) && slot.name === identName(of))) continue;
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
        if (patch && await tryChange(slot, patch)) return true;
        const { plus } = dex.natures.get(set.nature);
        for (const nature of natures.filter(name => dex.natures.get(name).plus === plus).slice(0, 4)) {
          const trial = !done() && await test(replace(best.sets, slot, { nature }), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          if (!further() && readable(trial)) await solveHits(trial);
          if (further()) return true;
        }
      } finally { model.destroy(); }
      return false;
    };
    // The items Showdown asked about by their names (Heavy-Duty Boots) for the last thing that
    // happened to this Pokemon.
    const askedByName = async (trial, slot) => {
      const { equipment } = await inspectStats(trial), set = trial.sets[slot.s][slot.i];
      const [, events] = [...equipment.get(`${slot.side}:${slot.i}`) || []].reduce((a, b) => (b[0] > a[0] ? b : a), [-1, []]);
      return [...events].filter(event => /^#item:\w/.test(event)).map(event => validator.dex.items.get(event.slice(6)))
        .filter(item => item.exists && item.name !== set.item && canHold(validator, set, item)).map(item => item.name);
    };
    // An item one Pokemon needs can bring back what the one it had kept away before: what an
    // item did that another was only guessed to hold (Rocky Helmet). Without that one as well,
    // the hits can need other stats.
    const solveWithout = async (trial, slot) => {
      const kept = [];
      if (await tryAnnouncement(trial, new Set([`${slot.side}:${slot.i}:item`]), kept)) return true;
      for (const { trial } of kept.filter(x => Number.isFinite(x.trial.score[2])).sort((a, b) => (better(a.trial.score, b.trial.score) ? -1 : 1)).slice(0, 2)) {
        await solveHits(trial);
        if (further()) return true;
      }
      return false;
    };
    // What a move did to one Pokemon only in the trial (a flinch, a drop, a status) can be
    // what its item or its ability spares it. Without the one it had, the hits before it
    // can need other stats. It can then uncover the same on the next one that move hit, or
    // what an item or an ability that was only a guess does there.
    const trySparing = async (base = best, before = [], prior = base) => {
      const d = difference(base), [want, got] = [d.expected, d.actual].map(line => String(line).split('|'));
      const slot = slots.find(x => x.side === identSide(got[2]) && x.name === identName(got[2])), id = slot && `${slot.side}:${slot.i}`;
      const { from = '' } = tagsOf(String(d.actual)), hurt = got[1] === '-damage' && from && !/^(?:item|ability): |^(?:brn|psn|tox)$/.test(from);
      if (!hurt && (from || !(got[1] === 'cant' ? got[3] === 'flinch' : ['-unboost', '-status', '-start'].includes(got[1]))) ||
        !slot || slot.pinned || before.includes(id) || got[1] === want[1] && got[2] === want[2]) return false;
      const set = base.sets[slot.s][slot.i], events = [...SPARING, ...hurt ? ['Damage'] : []];
      const spares = (ability, by) => events.some(event => validator.dex.abilities.get(ability)[`on${by}${event}`]);
      // An ability can spare an ally the same (Flower Veil).
      const allies = slots.filter(x => x.s === slot.s && !x.pinned).flatMap(by => by.abilities.filter(ability => ability !== base.sets[by.s][by.i].ability && spares(ability, 'Ally')).map(ability => ({ by, patch: { ability } })));
      const items = slot.items.length ? [...await askedByName(base, slot), ...hurt && validator.dex.conditions.get(from).effectType !== 'Weather' ? [] : await sparingItems(validator, base, slot, d.turn)] : [];
      const spared = [];
      for (const { by, patch } of [...[...items.map(item => ({ item })), ...slot.abilities.filter(ability => ability !== set.ability && spares(ability, '')).map(ability => ({ ability }))].map(patch => ({ by: slot, patch })), ...allies]) {
        const trial = !done() && await test(replace(base.sets, by, patch), furtherOf(base, prior));
        if (!trial) continue;
        if (better(trial.score, next.score)) next = trial;
        // One that leaves every hit before it as it was comes before new stats for another.
        if (further()) return true;
        spared.push({ by, patch, trial });
      }
      for (const { by, patch, trial } of spared) {
        const solved = chaining && readable(trial) ? await solveHits(trial) : trial;
        if (further() || chaining && !readable(trial) && await solveWithout(trial, by)) return true;
        // Spared it, the turn can still go on in the wrong order.
        if (base === best) noteTurned(by, trial, patch);
        if (!level(solved.score, base.score) || difference(solved).actual === d.actual) continue;
        const moved = [...before, id];
        if (await trySparing(solved, moved) || await tryAnnouncement(solved, new Set([...before.flatMap(id => [`${id}:item`, `${id}:ability`]), ...Object.keys(patch).map(field => `${by.side}:${by.i}:${field}`)]))) return true;
      }
      return false;
    };
    // What a move did to one only in the replay is what the item spares it that it was given for
    // something earlier (Covert Cloak). Another one can spare it that alone (Clear Amulet).
    const tryUnspared = async () => {
      const slot = (want[1] === 'cant' ? want[3] === 'flinch' : ['-unboost', '-status', '-start'].includes(want[1])) && !tagsOf(String(diff.expected)).from &&
        slots.find(x => x.side === identSide(want[2]) && x.name === identName(want[2]));
      const set = slot && best.sets[slot.s][slot.i], { dex } = validator, spares = item => SPARING.some(event => item[`on${event}`]);
      if (!slot || got[1] === want[1] && got[2] === want[2]) return false;
      const others = [];
      if (!slot.pinned && slot.items.length && spares(dex.items.get(set.item))) {
        for (const item of dex.items.all()) {
          if (item.name !== set.item && spares(item) && canHold(validator, set, item)) others.push(replace(best.sets, slot, { item: item.name }));
        }
        // Before, it can have been the ability of an ally that spared it that (Flower Veil).
        for (const by of slots.filter(x => x.s === slot.s && !x.pinned)) for (const ability of by.abilities) {
          if (SPARING.some(event => dex.abilities.get(ability)[`onAlly${event}`])) others.push(replace(replace(best.sets, slot, { item: '' }), by, { ability }));
        }
      }
      // A secondary can be lost when the move is prepared or when the
      // target receives it. Changing either ability alone can leave it out.
      const move = turns[diff.turn].slice(0, diff.index).findLast(line => line.startsWith('|move|'))?.split('|');
      if (move && dex.moves.get(move[3]).secondaries?.length) {
        const by = shownBy(move[2]), user = by && best.sets[by.s][by.i];
        const from = user && by !== slot && !by.pinned && dex.abilities.get(user.ability).onModifyMove ?
          by.abilities.filter(a => a !== user.ability) : [];
        const to = !slot.pinned && spares(dex.abilities.get(set.ability)) ? slot.abilities.filter(a => a !== set.ability) : [];
        for (const ability of [...from, null]) {
          const sets = ability ? replace(best.sets, by, { ability }) : best.sets;
          for (const target of to) others.push(replace(sets, slot, { ability: target }));
          if (ability) others.push(sets);
        }
      }
      for (const sets of others) {
        const trial = !done() && await test(sets, best);
        // Preparing the move differently can change the preceding hit.
        if (!trial || better(best.score, trial.score) && !(readable(trial) && difference(trial).turn === diff.turn)) continue;
        if (better(trial.score, next.score)) next = trial;
        if (!further() && readable(trial)) await solveHits(trial);
        if (further()) return true;
      }
      return false;
    };
    // Where no spreads fit a hit, one it met can have got more from every drain before that than it
    // would by itself (Big Root). Showdown says for whom such an item would have changed one.
    const solveHealed = async () => {
      const before = [...turns.slice(0, diff.turn).map((lines, turn) => [turn, lines]), [diff.turn, turns[diff.turn].slice(0, diff.index)]];
      for (const slot of readable(best) ? relevant.filter(x => !x.pinned && x.items.length) : []) {
        const [turn] = before.findLast(([, lines]) => lines.some(line => line.startsWith('|-heal|') && !/\|\[from\] (?:item|ability): /.test(line) &&
          identSide(line.split('|')[2]) === slot.side && identName(line.split('|')[2]) === slot.name)) || [];
        for (const item of turn === undefined || done() ? [] : await changingItems(validator, best, slot, turn, ['TryHeal'], (given, held) => given > held)) {
          const trial = !done() && await test(replace(best.sets, slot, { item }), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          if (!further() && readable(trial)) await solveHits(trial);
          if (further()) return;
        }
      }
    };
    // Of a heal that gave another amount: the item that makes it so (Big Root), and with it
    // the stats that every line before needs.
    const tryHealers = async () => {
      const slot = want[1] === '-heal' && got[1] === '-heal' && want[2] === got[2] && slots.find(x => x.side === identSide(want[2]) && x.name === identName(want[2]));
      if (!slot || slot.pinned || !slot.items.length || !Number.isFinite(best.score[2])) return false;
      for (const item of await changingItems(validator, best, slot, diff.turn, ['TryHeal'], (given, held) => given !== held && Number.isFinite(given))) {
        const trial = !done() && await test(replace(best.sets, slot, { item }), best);
        // Stats alone move a heal by a point or two, which is less than the item does.
        if (!trial || better(best.score, trial.score)) continue;
        if (better(trial.score, next.score)) next = trial;
        if (!further() && readable(trial)) await solveHits(trial);
        if (further()) return true;
      }
      // The one it was guessed to have for an earlier heal can be what is wrong with this one.
      // Everything since is then solved again without it.
      if (validator.dex.items.get(best.sets[slot.s][slot.i].item).onTryHeal && !done()) {
        const bare = await test(replace(best.sets, slot, { item: '' }), best, 'redraw');
        if (better(bare.score, next.score)) next = bare;
        const fitted = !further() && readable(bare) && await solveHits(bare);
        if (fitted && !further()) await solveSwapped(fitted);
      }
      return further();
    };
    // What a Leech Seed gives goes by the maximum of the one it is taken from, whoever gets it. Where
    // that is too much for one of them, another can have got more than its share (Big Root).
    const tryShared = async () => {
      const lines = turns[diff.turn], giver = want[1] === '-heal' && got[1] === '-heal' && want[2] === got[2] && drained(lines[diff.index - 1], diff.expected);
      if (!giver || !(parseInt(got[3]) > parseInt(want[3]))) return false;
      const others = new Map(), same = (one, other) => identSide(one) === identSide(other) && identName(one) === identName(other);
      for (const [turn, before] of [...turns.slice(0, diff.turn), lines.slice(0, diff.index)].entries()) for (const [k, line] of before.entries()) {
        const who = k && line.startsWith('|-heal|') && drained(before[k - 1], line), [,, gets] = line.split('|');
        if (who && same(who, giver) && !same(gets, want[2])) others.set(slots.find(x => x.side === identSide(gets) && x.name === identName(gets)), turn);
      }
      for (const [slot, turn] of others) {
        if (!slot || slot.pinned || !slot.items.length || done()) continue;
        for (const item of await changingItems(validator, best, slot, turn, ['TryHeal'], (given, held) => given > held)) {
          const trial = !done() && await test(replace(best.sets, slot, { item }), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          if (!further() && readable(trial)) await solveHits(trial);
          if (further()) return true;
        }
      }
      return false;
    };
    // One that flinched only in the log can have been hit by a move that needs an item
    // or an ability for that (King's Rock, Stench). The hits it was given another one
    // for can then need other stats.
    const flinches = async () => {
      const made = [];
      if (want[1] !== 'cant' || want[3] !== 'flinch' || got[1] === 'cant' && got[3] === 'flinch') return made;
      // Whoever hit it this turn, the last one first: others can have moved since.
      const movers = [];
      for (const p of turns[diff.turn].slice(0, diff.index).map(line => line.split('|'))) {
        if (p[1] === 'move') movers.unshift({ who: p[2], hit: false });
        if (p[1] === '-damage' && p[2] === want[2] && !p.some(tag => tag.startsWith('[from]')) && movers.length) movers[0].hit = true;
      }
      const mover = movers.find(({ who, hit }) => hit && identSide(who) !== identSide(want[2]))?.who;
      const slot = mover && slots.find(x => x.side === identSide(mover) && x.name === identName(mover)), { dex } = validator;
      if (!slot || slot.pinned) return made;
      const set = best.sets[slot.s][slot.i];
      const causes = effect => Object.values(effect).some(fn => typeof fn === 'function' && /["']flinch["']/.test(String(fn)));
      const patches = [...slot.items.length ? dex.items.all().filter(item => causes(item) && item.name !== set.item &&
        canHold(validator, set, item)).map(item => ({ item: item.name })) : [],
      ...slot.abilities.filter(ability => ability !== set.ability && causes(dex.abilities.get(ability))).map(ability => ({ ability }))];
      for (const patch of patches) {
        const trial = !done() && await test(replace(best.sets, slot, patch), best);
        if (!trial) continue;
        if (better(trial.score, next.score)) next = trial;
        if (further()) return made;
        // Another one can have gone ahead of it, so that nothing shows here until the Speeds fit as well.
        const own = { trial, moved: [`${slot.side}:${slot.i}:${Object.keys(patch)[0]}`] }, step = readable(trial) ? own : await placed(own);
        if (further()) return made;
        if (step) made.push(step);
      }
      return made;
    };
    // One that missed only in the log can have been given what makes its moves sure to hit.
    const missers = async () => {
      const made = [], reached = line => line.includes('[miss]') ? [] : line.find(tag => tag.startsWith('[spread]'))?.slice(9).split(',').filter(Boolean) || [''];
      if (want[1] !== 'move' || [2, 3].some(i => want[i] !== got[i]) || got[1] !== 'move' ||
        reached(want).length >= reached(got).length) return made;
      for (const { s, i, field } of await sureOf(best, diff.turn, want[2])) {
        const slot = slots.find(x => x.s === s && x.i === i);
        if (!slot || slot.pinned) continue;
        const held = best.sets[s][i][field];
        for (const value of (field === 'ability' ? slot.abilities : slot.items.length ? ['', ...slot.items].slice(0, 6) : []).filter(x => toID(x) !== toID(held))) {
          const trial = !done() && await test(replace(best.sets, slot, { [field]: value }), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          if (further()) return made;
          if (readable(trial)) made.push({ trial, moved: [`${slot.side}:${slot.i}:${field}`] });
        }
      }
      // Or the one it missed has what makes others miss (Bright Powder).
      const { dex } = validator, at = standing(diff, turns, slots), dodges = effect => effect.onModifyAccuracy;
      const spread = reached(got).filter(place => place && !reached(want).includes(place)).map(place => at.get(place));
      for (const slot of new Set(spread.length ? spread : [slots.find(x => x.side === identSide(want[4] || '') && x.name === identName(want[4] || ''))])) {
        const set = slot && !slot.pinned && best.sets[slot.s][slot.i];
        if (!set || dodges(dex.items.get(set.item)) || dodges(dex.abilities.get(set.ability))) continue;
        const item = slot.items.length && dex.items.all().find(item => dodges(item) && canHold(validator, set, item));
        for (const patch of [...slot.abilities.filter(ability => dodges(dex.abilities.get(ability))).map(ability => ({ ability })), ...item ? [{ item: item.name }] : []]) {
          const trial = !done() && await test(replace(best.sets, slot, patch), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          if (further()) return made;
          if (readable(trial)) made.push({ trial, moved: [`${slot.side}:${slot.i}:${Object.keys(patch)[0]}`] });
        }
      }
      return made;
    };
    // One item for each way of changing the Speed of its holder, and one that has it go behind
    // everyone of its priority whatever their Speeds (Lagging Tail). None of them prints a line.
    const pacingItems = (slot, set) => {
      const kinds = new Map();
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
      const seen = new Set([...turns.slice(0, diff.turn).flat(), ...turns[diff.turn].slice(0, diff.index)]
        .filter(line => line.startsWith('|move|')).map(line => line.split('|')[2]).map(who => identSide(who) + identName(who)));
      for (const slot of slots) {
        if (slot.pinned || !seen.has(slot.side + slot.name) || !paces(best.sets[slot.s][slot.i].ability)) continue;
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
          const moved = [`${slot.side}:${slot.i}:ability`], paced = !further() && await inPlace(model, { trial, moved });
          const fitted = paced && !further() && await solveHits(paced.trial);
          if (fitted && !further()) await inPlace(model, { trial: fitted, moved });
          if (further()) return true;
        }
      }
      // Two that switch go by those they take the place of.
      const switching = [want, got].every(p => p[1] === 'switch') && standing(diff, turns, slots);
      const two = switching ? [want, got].map(p => switching.get(p[2].slice(0, 3))) :
        closing(diff) ? [want, got].map(p => pacedBy(p[2], diff, turns, slots)) : actors;
      const pairs = [];
      for (const slot of new Set([...two, ...crossed])) {
        const kinds = new Map(), set = slot && best.sets[slot.s][slot.i];
        // One of its abilities can change its Speed as well (Slush Rush), and says more than an
        // item that makes up for it on the other one (Iron Ball).
        for (const ability of slot && !slot.pinned ? slot.abilities : []) {
          if (!dex.abilities.get(ability).onModifySpe || toID(ability) === toID(set.ability)) continue;
          const trial = !done() && await test(replace(best.sets, slot, { ability }), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          const step = { trial, moved: [`${slot.side}:${slot.i}:ability`] };
          if (!further()) await inPlace(model, step);
          // The faster actor can still be behind an ability that changed
          // the other move's priority. Try the two abilities together.
          if (!further() && actors[0] === slot && actorsOf(difference(trial))[0] === slot) await ranked(model, step, 1);
          if (further()) return true;
        }
        // Or the guess gave it one that it never had (Choice Scarf).
        if (slot && !slot.pinned && slot.items.length && validator.dex.items.get(set.item).onModifySpe) {
          // A replacement from usage can add recoil to an earlier hit.
          // Try removing the guess without introducing another effect.
          kinds.set('', '');
        }
        for (const [handler, item] of slot && !slot.pinned ? pacingItems(slot, set) : []) if (!kinds.has(handler)) kinds.set(handler, item);
        for (const item of kinds.values()) {
          const trial = !done() && await test(replace(best.sets, slot, { item }), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          const moved = [`${slot.side}:${slot.i}:item`];
          const placed = !further() && await inPlace(model, { trial, moved });
          const rival = !further() && !placed && actorsOf(difference(trial)).find(x => x && x !== slot);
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
      for (const { trial, moved, rival } of pairs) for (const other of pacingItems(rival, trial.sets[rival.s][rival.i]).values()) {
        const both = !done() && await test(replace(trial.sets, rival, { item: other }), trial);
        if (!both) continue;
        if (better(both.score, next.score)) next = both;
        const step = { trial: both, moved: [...moved, `${rival.side}:${rival.i}:item`] };
        const paced = further() || readable(both) ? step : await inPlace(model, step);
        const fitted = !further() && paced && readable(paced.trial) && await solveHits(paced.trial);
        if (fitted && !further()) await inPlace(model, { trial: fitted, moved: step.moved });
        if (further()) return true;
      }
      return false;
    };
    // One that went ahead only in the trial, and never acted this turn, was dragged
    // out or knocked out first, or flinched. It had chosen something that comes later than every
    // move it is known by, and than the action shown here.
    const tryLater = async (model, base = best) => {
      const d = difference(base), [want, got] = [d.expected, d.actual].map(line => String(line).split('|')), actors = actorsOf(d);
      const slot = actors[1], { dex } = validator;
      // One that was asleep shows what it chose in the next line, if at all (Sleep Talk).
      const after = turns[d.turn]?.[d.index + 1] || '', shown = want[1] === 'move' ? want[3] : after.startsWith(`|move|${want[2]}|`) && after.split('|')[3];
      const last = shown ? dex.moves.get(shown) : want[1] === 'cant' && { exists: true, priority: 0 };
      const set = slot && base.sets[slot.s][slot.i], optional = set?.boxes?.standIns || [];
      // An Encore before it acts puts another move in the place of the one it had chosen.
      const its = turns[d.turn]?.slice(0, turns[d.turn].findIndex((line, k) => k >= d.index && line.startsWith(`|move|${got[2]}|`)) + 1), encored = its?.includes(`|-start|${got[2]}|Encore`);
      // A check before execution can open the trial action before the move itself.
      if (!last?.exists || !opensMoveAct(d.actual) || !optional.length || slot.pinned ||
        !encored && turns[d.turn].slice(d.index).map(line => line.split('|')).some(p => p[2] === got[2] && (p[1] === 'move' || p[1] === 'cant' && p[4]))) return false;
      const required = set.moves.filter(m => !optional.includes(m)), kinds = new Map();
      const place = (move, x = set) => placeOf(move, x);
      // A nominally slower choice can be disabled. Use the priorities
      // Showdown gave the moves available at this request.
      const actor = `${slot.side}:${identSlot(got[2])}`;
      const lowestOf = trial => trial.built.variantsTried?.hidden.find(p => p.key === actor)?.lowest;
      const lowest = lowestOf(base);
      if (lowest == null) return false;
      const latest = Math.max(last.priority, actors[0] ? place(last, base.sets[actors[0].s][actors[0].i]) : 0);
      for (const id of replayMovePool(dex, formatid, dex.species.get(set.species).id)) {
        const move = dex.moves.get(id), key = `${place(move)} ${move.category === 'Status'}`;
        if (place(move) < lowest && place(move) <= latest && !kinds.has(key) && !set.moves.includes(move.name)) kinds.set(key, move);
      }
      for (const move of [...kinds.values()].sort((a, b) => Math.abs(place(a)) - Math.abs(place(b)))) {
        const moves = [...required, ...optional.slice(0, 3 - required.length), move.name];
        // What it is only guessed to hold can keep it from choosing that (Assault Vest).
        for (const item of slot.items.length && set.item ? [set.item, ''] : [set.item]) {
          const trial = !done() && await test(replace(base.sets, slot, { moves, item }), base);
          if (!trial) break;
          if (better(trial.score, next.score)) next = trial;
          const moved = [`${slot.side}:${slot.i}:swap`, ...(item === set.item ? [] : [`${slot.side}:${slot.i}:item`])];
          if (!further()) await inPlace(model, { trial, moved });
          if (further()) return true;
          if (lowestOf(trial) <= place(move)) break;
        }
      }
      return false;
    };
    // Or it had to go ahead: a Choice item that it was only guessed to hold left it nothing
    // but the move it had used before. Without that item its hits can need another one.
    const tryUnlocked = async () => {
      // Some moves are told before anyone acts (Focus Punch).
      const move = got[1] === 'move' ? got[3] : got[1] === '-singleturn' && got[3]?.replace(/^move: /, '');
      const slot = actors[1] || shownBy(got[2]), set = slot && best.sets[slot.s][slot.i];
      if (!move || !set || slot.pinned || !slot.items.length || !validator.dex.items.get(set.item).isChoice) return false;
      const before = [...turns.slice(0, diff.turn).flat(), ...turns[diff.turn].slice(0, diff.index)]
        .findLast(line => /^\|(?:move|switch|drag)\|/.test(line) && line.split('|')[2] === got[2]);
      if (before?.split('|')[3] !== move) return false;
      const trial = !done() && await test(replace(best.sets, slot, { item: '' }), best);
      if (!trial) return false;
      if (better(trial.score, next.score)) next = trial;
      const moved = [`${slot.side}:${slot.i}:item`];
      if (!further() && arriving(difference(trial))) await placed({ trial, moved });
      const fitted = !further() && readable(trial) && await solveHits(trial), step = fitted && { trial: fitted, moved };
      // With other moves to choose from it can have been the slower one.
      if (step && !further() && !readable(fitted)) await placed(step);
      // What it held can still have made its hits larger.
      if (!further() && fitted) await solveHolding(fitted);
      return further();
    };
    // A boost can go to the best stat of the one it is for, and name it
    // (Protosynthesis, Beast Boost). Where only that name is off, its spread has to
    // make the other stat the best, which can undo the hits it was fitted to.
    const tryBest = async () => {
      const { dex } = validator;
      const [now, stat] = [diff.actual, diff.expected].map(line => NAMED_STAT.exec(String(line))?.[1]);
      if (!sameButStat(diff)) return [];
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
          if (b.turn !== diff.turn || top !== now || !unmodified || this.transformed) return top;
          const set = best.sets[slot.s][slot.i], probe = Object.create(this);
          const natures = options.sets[slot.s][slot.i].nature ? [set.nature] :
            [set.nature, ...dex.natures.all().filter(n => n.plus === stat).map(n => n.name)];
          const ask = () => getBestStat.call(probe, unboosted, unmodified);
          for (const nature of natures) for (const part of [0, 1, 2, 3, 4]) {
            for (const rest of [set.evs, { ...set.evs, [now]: 0 }]) {
              const evs = invest(rest, stat, Math.max(rest[stat], Math.round(training.cap * part / 4)), training.budget, now);
              const patch = { nature, evs }, next = { ...this.set, ...patch, ivs: { ...this.set.ivs } };
              probe.storedStats = b.spreadModify(this.species.baseStats, next);
              const lowered = new Set();
              let rival = ask();
              while (training.evs && rival !== stat && !lowered.has(rival)) {
                lowered.add(rival);
                next.ivs[rival] = training.ivsOf(set, rival)[0];
                evs[rival] = 0;
                probe.storedStats[rival] = b.statModify(this.species.baseStats, next, rival);
                rival = ask();
              }
              if (rival !== stat) continue;
              // Keep as much of each IV as the comparison permits.
              // The next hit can still depend on that defence.
              for (const s of lowered) {
                for (const iv of training.ivsOf(set, s).toReversed()) {
                  if (iv > this.set.ivs[s]) continue;
                  next.ivs[s] = iv;
                  probe.storedStats[s] = b.statModify(this.species.baseStats, next, s);
                  if (ask() === stat) break;
                }
              }
              if (lowered.size) patch.ivs = next.ivs;
              const cost = STAT_IDS.reduce((sum, s) => sum + Math.abs(evs[s] - set.evs[s]), 0) / training.cap +
                Number(nature !== set.nature) + 2 * lowered.size;
              patches.set(JSON.stringify(patch), { patch, cost });
            }
          }
          return top;
        };
      });
      if (!patches.size) {
        // What another ability compared may be the stats of the one it faces.
        const fitted = await solveHits();
        if (fitted && !further()) await solveSwapped(fitted);
        return [];
      }
      const made = [];
      let raced = 0;
      for (const { patch } of [...patches.values()].sort((a, b) => a.cost - b.cost).slice(0, 16)) {
        const trial = !done() && await test(replace(best.sets, slot, patch), best);
        if (!trial) continue;
        if (better(trial.score, next.score)) next = trial;
        if (further()) return [];
        const step = { trial, moved: [`${slot.side}:${slot.i}:${stat}`] };
        if (readable(trial)) made.push(step);
        // A Speed that is its best stat can put it ahead of one it moved after, which then
        // had an item for it (Choice Scarf).
        const d = difference(trial), rival = stat === 'spe' && raced < 2 && paceOf(trial, slot) === 'early' && mover(d.expected, d);
        if (!rival || rival.pinned) continue;
        raced++;
        for (const item of pacingItems(rival, trial.sets[rival.s][rival.i]).values()) {
          const paced = !done() && await test(replace(trial.sets, rival, { item }), trial);
          if (!paced) continue;
          if (better(paced.score, next.score)) next = paced;
          if (further()) return [];
          if (readable(paced)) made.push({ trial: paced, moved: [...step.moved, `${rival.side}:${rival.i}:item`] });
        }
      }
      // The hits and the order it moved in can need others to change along with it.
      if (!further()) await solveHits();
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
        for (const patch of [
          ...slot.abilities.filter(ability => toID(ability) !== toID(set.ability)).map(ability => ({ ability })),
          ...actors ? [] : [...typed(slot), ...unseen(slot)],
        ]) {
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
      if (!from && !['-unboost', '-status', '-start'].includes(got[1]) || /^(item|ability): /.test(from) ||
        !slot?.items.length || got[1] === want[1] && got[2] === want[2]) return made;
      reads ??= await inspectStats(best);
      const asked = [...reads.equipment.get(`${slot.side}:${slot.i}`) || []].sort((a, b) => b[0] - a[0])[0]?.[1];
      const set = best.sets[slot.s][slot.i], held = set.item;
      const items = asked ? slot.items.filter(item => effectMatchesLooked(validator.dex, 'item', item, asked)) : [];
      const named = [...asked || []].filter(event => event.startsWith('#item:')).map(event => validator.dex.items.get(event.slice(6)))
        .filter(item => item.exists && canHold(validator, set, item)).map(item => item.name);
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
      const effect = kind === '-activate' ? name : tags.from;
      const ability = kind === '-ability' ? name : /^ability: (.+)$/.exec(effect)?.[1];
      const item = ['-item', '-enditem'].includes(kind) ? name : /^item: (.+)$/.exec(effect)?.[1];
      // A field effect that ended too early, or lasted too long: the item that
      // makes it last is on whoever set it, who may have left since. It can
      // also wait behind an announcement.
      if (!ability && !item) {
        const ended = [d.expected, d.actual].some(l => /^\|-(?:weather\|none|fieldend|sideend)\b/.test(l));
        // So can a partial trap (Grip Claw).
        const freed = [d.expected, d.actual].some(l => /^\|-end\|.*\|\[partiallytrapped\]/.test(l));
        if (!freed && (!changed.size && !ended || /p[12][a-d]: /.test(d.expected + d.actual))) return false;
        const { questions } = await inspectStats(base);
        const asked = new Map();
        for (const slot of slots) {
          if (!slot.items.length || changed.has(`${slot.side}:${slot.i}:item`)) continue;
          for (const id of questions.get(`${slot.side}:${slot.i}`) || []) asked.set(id, [...asked.get(id) || [], slot]);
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
      // What an item did to another one names its holder last (Rocky Helmet).
      const gave = shownBy(item && tags.of);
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
        if (readable(trial)) undone.push({ trial, moved: [`${slot.side}:${slot.i}:${field}`] });
        const other = difference(trial);
        // The ability can have spared its holder something before (Inner Focus), which an item did.
        if (ability && better(base.score, trial.score) && await trySparing(trial, [], base)) return true;
        // The hit the item was given for: others that make it larger or smaller
        // the same way come before the usual ones.
        const hit = !weighed && missedHit(trial, other, turns, slots);
        if (hit) {
          weighed = true;
          const { readings, equipment } = await statHints(trial, slots, channel, hit.diff || other, false);
          const read = readings(hit.target).find(({ by }) => by === slot);
          if (read) {
            const items = askedItems(slot, equipment.get(`${slot.side}:${slot.i}`)?.get(read.at));
            choices = others([...(await itemsFor(trial, slot, hit, (hit.diff || other).turn, read.at, items)).slice(0, 8), ...choices]);
          }
        }
        // It can also speak of a move only guessed for a foe (Anticipation).
        if (ability && identName(String(other.actual).split('|')[2] || '') === slot.name && await tryForeseen(trial, base)) return true;
        if (other.turn !== diff.turn || other.index !== diff.index || other.actual === actual) continue;
        if (base === best) noteTurned(slot, trial, { [field]: value });
        if (await tryAnnouncement(trial, new Set([...changed, `${slot.side}:${slot.i}:${field}`]), undone)) return true;
        // Or a move that nothing showed, which now comes too soon.
        if (base === best && actorsOf(other).length) {
          const model = new Battle({ formatid });
          try {
            if (await tryLater(model, trial)) return true;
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
    const tryStats = async early => {
      reads ??= await inspectStats(best);
      const hints = early ? reads.hints.slice().sort((a, b) => Number(a.stat === 'hp') - Number(b.stat === 'hp')) : reads.hints;
      for (const { slot, stat } of hints) {
        const current = best.sets[slot.s][slot.i];
        const fixed = options.sets[slot.s][slot.i].nature;
        const ends = usageFirst || stat === 'hp' ? [] : extremes(slot, current, stat, validator.dex, fixed, training);
        const near = neighbours(current, stat, validator.dex, fixed, training);
        for (const patch of early && order !== 'trade' ? [...ends, ...near] : [...near, ...ends]) {
          // Paying for an increase out of the largest investment can
          // undo a previous hit. Let each other stat pay first in turn.
          if (order === 'trade' && patch.evs) {
            for (const first of STAT_IDS.filter(s => s !== stat && current.evs[s])) {
              const evs = invest(current.evs, stat, patch.evs[stat], training.budget, first);
              if (await tryChange(slot, { ...patch, evs })) return true;
            }
          }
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
      const struggled = slots.find(x => rest.some(line => /^\|move\|[^|]*\|Struggle\|/.test(line) && names(line, x)));
      if (!struggled) return false;
      const shown = ({ s, i }) => { const { moves, boxes } = best.sets[s][i]; return moves.filter(move => !boxes?.standIns?.includes(move)); };
      const last = before.findLast(line => line.startsWith('|move|') && names(line, struggled))?.split('|')[3];
      for (const foe of slots.filter(x => x.side !== struggled.side && !x.pinned)) {
        const told = before.findLast(line => /^\|(?:switch|drag)\||^\|-start\|[^|]*\|(?:move: )?Imprison$/.test(line) && names(line, foe));
        if (!told?.startsWith('|-start|')) continue;
        for (const sealed of [[last], shown(struggled)]) {
          const moves = [...new Set([...shown(foe), ...sealed.filter(Boolean)])];
          if (moves.length <= 4 && moves.length > shown(foe).length && await tryChange(foe, { moves })) return true;
        }
      }
      // Or an item bars all it knows (Assault Vest), or a foe did (Taunt), where it was only guessed to know another.
      const own = shown(struggled), { species, item: held } = best.sets[struggled.s][struggled.i];
      const pool = struggled.pinned ? [] : [...replayMovePool(validator.dex, formatid, validator.dex.species.get(species).id)].map(id => validator.dex.moves.get(id).name);
      for (const { item, moves: barred } of pool.length ? await barredMoves(validator, best, struggled, diff.turn, [...new Set([...own, ...pool])]) : []) {
        if (!barred.length || !own.every(move => barred.includes(move))) continue;
        const trial = !done() && await test(replace(best.sets, struggled, { moves: own.length ? own : barred.slice(0, 1), ...item !== held && { item } }), best);
        if (!trial) continue;
        if (better(trial.score, next.score)) next = trial;
        if (!further() && readable(trial)) await solveHits(trial);
        if (further()) return true;
      }
      return false;
    };
    const namesActor = /p[12][a-d]: /.test([diff.expected, diff.actual].join(' '));
    // Either log can announce a field change while the other names
    // the next actor. The earlier holder need not still be active.
    const field = [diff.expected, diff.actual].some(line => /^\|-/.test(line) && !/p[12][a-d]: /.test(line));
    // Changing the item on a slot whose choice Showdown refused can
    // disturb a previous turn. Repair that earlier order or hit while
    // the new item is still in place. None of this is an exclusion.
    const mendRefused = async () => {
      for (const { slot, moves } of refusedFor(best)) if (await tryChange(slot, { moves })) return true;
      // A Pokemon left with nothing but Struggle was refused the move it showed.
      const struggled = got[1] === '-activate' && got[3] === 'move: Struggle' &&
        slots.find(slot => slot.side === identSide(got[2]) && slot.name === identName(got[2]));
      for (const id of struggled ? [`${struggled.side}:${struggled.i}`] : diff.refused || []) {
        const refused = relevant.find(slot => `${slot.side}:${slot.i}` === id);
        if (!refused) continue;
        const current = best.sets[refused.s][refused.i];
        const moves = withoutFillers(current);
        if (moves && await tryChange(refused, { moves })) return true;
        // Something can bar all it is thought to know (a Taunt), where it still had an attack to
        // choose. An Encore put the move of the log in its place.
        const { dex } = validator, attacks = move => dex.moves.get(move).category !== 'Status';
        const own = moves || (current.boxes?.standIns?.length ? [] : current.moves);
        if (struggled && !refused.pinned && own.length < 4 && !current.moves.some(attacks)) {
          const pool = [...replayMovePool(dex, formatid, dex.species.get(current.species).id)].map(id => dex.moves.get(id)).filter(move => attacks(move) && !move.priority && !move.flags.charge);
          for (const { name } of pool.slice(0, 2)) if (await tryChange(refused, { moves: [...own, name] })) return true;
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
          const held = [];
          for (const item of refused.items.length ? validator.dex.items.all() : []) {
            if (!item.isChoice || !canHold(validator, current, item)) continue;
            const trial = !done() && await test(replace(best.sets, refused, { item: item.name }), best);
            if (!trial) continue;
            if (better(trial.score, next.score)) { next = trial; return true; }
            if (readable(trial)) held.push({ trial, moved: [`${id}:item`] });
          }
          if (await chase(held.sort((a, b) => better(a.trial.score, b.trial.score) ? -1 : 1))) return true;
        }
        if (!refused.items.length || !current.item) continue;
        // The empty slot may already have failed before we reached the
        // refusal. We need that trial's earlier mismatch and its reads,
        // even if the same team has been tested with other pins.
        if (done()) return true;
        let free = await test(replace(best.sets, refused, { item: '' }), best, 'refusal');
        if (!free) continue;
        if (free.built.report.complete) { next = free; return true; }
        // A move that needs its target to hold something (Poltergeist) says that it is another item.
        const [asked, failed] = [difference(free).expected, difference(free).actual].map(line => String(line).split('|'));
        if (asked[1] === 'move' && failed.includes('[still]') && !asked.includes('[still]') && asked.slice(1, 4).join() === failed.slice(1, 4).join() &&
          identSide(asked[4]) === refused.side && identName(asked[4]) === refused.name && /\.item\b/.test(String(dex.moves.get(asked[3]).onTry))) {
          const others = refused.items.filter(item => item && item !== current.item && !dex.items.get(item).isChoice);
          // One that does nothing stands for all that were not seen to do anything.
          const idle = dex.items.all().find(item => !item.isChoice && !item.zMove && !item.megaStone && !item.itemUser && !Object.values(item).some(x => typeof x === 'function') &&
            canHold(validator, current, item));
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
        const { hints, equipment } = await inspectStats(free);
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
          const counts = new Map(), count = unshownBy(formatid, best.sets[slot.s][slot.i], shares, slot, turns);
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
      let d = difference(trial), read = await readHits(trial, slots, turns, channel, d, halves);
      const refused = new Set();
      for (let rolls, same = 0; same < 3 && !done() && trial.built.pins && (rolls = fittingRolls(read.lines, trial.built.dice, refused));) {
        const { pins } = trial.built, turnsOf = { ...pins.turns, ...rolls.turns }, subs = { ...pins.subs, ...rolls.subs };
        const start = { built: { ...trial.built, pins: { ...pins, turns: turnsOf, subs } } };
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
        read = await readHits(trial, slots, turns, channel, d, halves);
      }
      return { trial, d, read };
    };
    // The others that an order ties to one of these two, with each item that changes their Speeds and by how much.
    const besideOf = ({ fast, slow }, paces, sets) => {
      const beside = new Map(paces.flatMap(pace => (pace.slow.slot === fast.slot ? [[pace.fast.slot, 1]] : pace.fast.slot === slow.slot ? [[pace.slow.slot, -1]] : [])));
      return [...beside].filter(([slot]) => slot && !slot.pinned && slot !== fast.slot && slot !== slow.slot).flatMap(([slot, way]) => [...pacingItems(slot, sets[slot.s][slot.i]).values()].flatMap((item) => {
        let by = 1;
        try { validator.dex.items.get(item).onModifySpe?.call({ chainModify: x => { by *= [x].flat().reduce((a, b) => a / b); } }, 100, { volatiles: {} }); } catch { /* It asks for more of its holder. */ }
        return Math.sign(by - 1) === way ? [[slot, item, by]] : [];
      }));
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
    // Spreads for all the hits so far at once. A line the answer still gets wrong
    // bounds the hit behind it for the next one.
    const solveHits = async (start = best, passes = [[false, true], [true, true], [true, false], [true, false, true]]) => {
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
          for (let round = 0, idle = 0; idle < (+process.env.IDLE || 1); round++) {
            const rolled = await otherRolls(trial, reach), { d, read } = rolled;
            trial = rolled.trial;
            if (rolled.reached || done()) return top;
            for (const hit of read.hits) known.set(hit.key, hit);
            for (const pace of read.paces) {
              const { fast, slow, asked } = pace, was = paces.get(pace.key);
              if (!was || slow.by / fast.by >= was.slow.by / was.fast.by) paces.set(pace.key, { ...pace, asked: asked || was?.asked });
              // An order that an earlier trial had where nothing showed it.
              for (const [key, other] of asked ? paces : []) {
                if (other.fast.slot === slow.slot && other.slow.slot === fast.slot && other.fast.by / other.slow.by <= slow.by / fast.by + 1e-9) paces.delete(key);
              }
            }
            for (const chain of read.chains) {
              const key = `${chain.slot.side}:${chain.slot.i} ${chain.body} ${read.chains.filter(x => x.slot === chain.slot).indexOf(chain)}`;
              if (!(chains.get(key)?.items.length > chain.items.length)) chains.set(key, chain);
            }
            const hitAt = ({ turn, index }) => read.hits.find(hit => hit.key === `${turn}|${index}`);
            // One that goes by the user's HP has no roll to read a direction from.
            const [want, got] = [d.expected, d.actual].map(line => parseFloat(String(line).split('|')[3]));
            // A heal by a stat or by another one's maximum has none either.
            const at = hitAt(d), missed = at?.weighed !== undefined ? at.weighed !== null && { more: at.weighed } :
              at?.leaves !== undefined || at?.gained ? want !== got && { more: want < got === !at.gained } : missedHit(trial, d, turns, slots);
            const back = !(missed && hitAt(d)) && hitBefore(d, turns, slots);
            const hit = hitAt(back ? back.diff : d);
            let more = (back || missed)?.more ?? (hit?.given && gainOff(d, turns)?.[0] > 1);
            if (hit?.leaves && more != null) more = !more;
            if (true) console.log('   SOLVE', health, near, round, d.turn, d.index, 'hit', JSON.stringify(hit && { ...hit, target: hit.target?.name, given: hit.given && hit.given.slot?.name, raises: hit.raises?.stat + hit.raises?.value, against: hit.against?.stat + hit.against?.value }), 'more', more, 'keys', read.hits.map(h => h.key).join());
            // An effect that compared two stats can have gone the other way (Download).
            const other = more == null && sameButStat(d) && read.turned;
            if (read.overtaken) crossed = true;
            if (other) turned.set(`${d.turn}|${d.index}`, other);
            // The order is asked for along with the paces.
            else if (!read.overtaken || !paced) {
              // One whose maximum never prints a line there asks for another, whatever led to it.
              const measured = hit && more != null;
              if (!measured && !(health && read.chains.some(({ slot, max }) => !slot.max && unshown(slot)(max)))) break;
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
            const answer = seed => fitHits(model, asked, trial.sets, { training, fixed: slot => Boolean(options.sets[slot.s][slot.i].nature), health,
              near: near || round > 0, unshown, ranks: [...read.ranks, ...turned.values()], paces: paced && [...paces.values()], chains: [...chains.values()], splits: read.splits, seed });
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
                fixed: slot => Boolean(options.sets[slot.s][slot.i].nature), health, near, unshown, ranks: read.ranks, chains, splits: read.splits, seed: 1 }).unfit);
            }
            if (!patches.length) break;
            // The rolls that print every line so far at those spreads, as far as they can be told.
            let sets = patches.reduce((sets, { slot, patch }) => replace(sets, slot, patch), trial.sets);
            // Of some Pokemon (from Pokemon GO) Showdown takes odd IVs only, but for the Speed.
            const lowered = patches.filter(({ slot: { s }, patch }) => patch.ivs && !pack(sets[s], s));
            for (const { slot, patch } of lowered) sets = replace(sets, slot, { ivs: Object.fromEntries(Object.entries(patch.ivs).map(([stat, iv]) => [stat, stat === 'spe' ? iv : iv | 1])) });
            const { pins } = trial.built;
            const rolls = pins && rollsFor(model, read, trial.built.dice, sets, trial.sets, training);
            let played = await test(sets, rolls ? { ...trial, pinsKey: undefined, built: { ...trial.built, pins: { ...pins, aimed: true, turns: { ...pins.turns, ...rolls.turns }, subs: { ...pins.subs, ...rolls.subs } } } } : best, crossed && 'speeds');
            if (!played) break;
            if (!played.built.report.complete) { const now = await readHits(played, slots, turns, channel, difference(played)); for (const l of now.lines) { const was = read.lines.find(x => x.turn === l.turn && x.index === l.index && x.who === l.who); if (was?.told !== undefined && was.told !== l.now) { console.log('   TOLD', l.who, l.turn, l.index, 'told', was.told, 'was', was.now, was.max, 'is', l.now, l.max, 'before', was.last?.told, l.last?.now, was.line, was.hit ? 'hit' : was.shared ? 'shared' : was.step ? 'step' : '?', JSON.stringify([was, l].map(x => x.hit && { reads: x.hit.reads.map(r => [r.slot?.name, r.stat, r.value, r.made?.map(m => [m.value, m.made])]), cuts: x.hit.cuts?.slice(-4), raw: x.hit.raw, die: x.hit.die?.i, face: x.hit.die?.value, amount: x.hit.amount, steps: x.hit.steps?.map(s => [s.value, s.made]) }))); break; } } }
            console.log('   AIMED', JSON.stringify(rolls?.subs), 'got', Object.keys(rolls?.subs || {}).map(i => played.built.pins?.subs[i]).join(), 'score', played.score.join(), JSON.stringify(played.built.report.complete ? 'DONE' : difference(played)).slice(0, 300));
            if (true && !played.built.report.complete) { const now = await readHits(played, slots, turns, channel, difference(played)); for (const h of now.hits) { const was = known.get(h.key); if (!was?.exact?.amounts || !h.exact?.amounts) continue; const q = share({ ...h, max: 1 }) / share({ ...was, max: 1 }); const say = was.exact.amounts(q, [h.raises?.value, h.against?.value]), real = h.exact.amounts(1); if (say.join() !== real.join()) console.log('MODEL', h.key, h.raises?.stat, q.toFixed(4), say.join() === real.join() ? 'same' : say.every((x, i) => Math.abs(x - real[i]) <= 2) ? 'near' : 'OFF', say.slice(0, 3).join(), real.slice(0, 3).join()); } }
            // The hit before a heal that is off can have been any roll that printed
            // the same.
            played = await otherDice(played);
            if (reach(played)) return top;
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
      for (const x of readings(hit.target)) if (!x.by.pinned && !by.has(x.by)) by.set(x.by, x.at);
      const sooner = trial => (trial.score[0] - start.score[0] || trial.score[1] - start.score[1]) < 0;
      // An ability can have kept out what an item then has to (Magic Guard).
      const covered = async (slot, trial) => {
        if (!trial || !slot.items.length || moved.includes(`${slot.side}:${slot.i}:item`) || !sooner(trial)) return trial;
        const asked = (await inspectStats(trial)).equipment.get(`${slot.side}:${slot.i}`) || [];
        const events = new Set([...asked].sort((a, b) => b[0] - a[0]).slice(0, 2).flatMap(([, looked]) => [...looked]));
        for (const item of [...askedItems(slot, events)].slice(0, 8)) {
          if (done()) break;
          const other = await test(replace(trial.sets, slot, { item }), trial);
          if (other && !sooner(other)) return other;
        }
        return trial;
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
      for (const [slot, at] of by) {
        if (!slot.items.length || moved.includes(`${slot.side}:${slot.i}:item`)) continue;
        const offered = askedItems(slot, equipment.get(`${slot.side}:${slot.i}`)?.get(at));
        for (const item of (await itemsFor(start, slot, hit, (hit.diff || missed).turn, at, offered)).slice(0, 6)) {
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
      const missed = difference(start), read = await readHits(start, slots, turns, channel, missed, halves), model = new Battle({ formatid }), unshown = unshownIn();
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
      for (const slot of struck) { const set = start.sets[slot.s][slot.i]; if (!lost(slot, set)) continue; console.log('   MAXIMA', slot.name, bodyIn(model, slot, set).name, Array.from({ length: 33 }, (_, n) => { const hp = training.evs ? n * 8 - (n > 31 ? 4 : 0) : n; const m = hpAt(model, bodyIn(model, slot, set), set, hp); return `${m}:${unshown(slot)(m)}`; }).join(' ')); }
      const maxima = new Map(struck.map(slot => [slot, printing(slot, start.sets)?.hp]).filter(([, hp]) => hp !== undefined));
      const fit = (hits, steps, maxima, gear, seed) => {
        const patches = fitHits(model, hits, start.sets, { gear, seed, training, fixed: slot => Boolean(options.sets[slot.s][slot.i].nature),
          health: true, unshown, paces: read.paces, ranks, chains: read.chains, splits: read.splits, steps, maxima });
        const sets = patches.reduce((sets, { slot, patch }) => replace(sets, slot, patch), start.sets);
        return { sets, off: patches.unfit || struck.some(slot => printing(slot, sets)) };
      };
      try {
        if (!read.hits.length) return;
        // The answers before it were asked for with more to suit. One that fits every hit
        // as they are is worth its trial.
        const asIs = fit(read.hits);
        if (!asIs.off) {
          const first = asIs.sets !== start.sets && await test(asIs.sets, start);
          const reach = trial => { if (better(trial.score, next.score)) next = trial; return further(); };
          const drawn = first && await otherDice(first), played = drawn && !reach(drawn) && (await otherRolls(drawn, reach)).trial;
          if (played && !further() && better(played.score, start.score) && readable(played)) await solveHits(played);
          return;
        }
        const found = [], partOf = slot => read.hits.filter(hit => hit.at !== undefined && (hit.raises?.slot === slot || hit.target === slot));
        if (maxima.size) {
          const { sets, off } = fit(read.hits, undefined, maxima);
          if (!off) found.push(sets);
        }
        // What each other item would have made of the hits. Those that do the same to every
        // one are one question.
        const gear = new Map();
        // `by` says how many times larger each hit gets with each of them.
        const offer = (slot, field, names, own, times) => {
          const alike = new Map();
          for (const name of names) {
            // One whose set is known has no slot here.
            const on = target => id => (target ? id === `${target.s}:${target.i}` : !slots.some(x => id === `${x.s}:${x.i}`));
            const by = own.map(({ turn, at, target }) => times.find(x => x.turn === turn && x.at === at && on(target)(x.target))?.weights.get(name) ?? 1);
            const key = by.map(x => x.toFixed(3)).join();
            if (alike.has(key)) alike.get(key).names.push(name);
            else if (by.some(x => x !== 1) && by.every(x => x > 0)) {
              alike.set(key, { names: [name], get patch() { return { [field]: this.names[0] }; }, own, by: new Map(own.map(({ key }, i) => [key, by[i]])) });
            }
          }
          if (alike.size) gear.set(slot, [...gear.get(slot) || [], ...alike.values()]);
        };
        for (const slot of found.length ? [] : slots) {
          const own = slot.pinned || !slot.items.length ? [] : partOf(slot);
          if (!own.length) continue;
          const line = turns[own[0].turn][own[0].index];
          const { equipment } = await statHints(start, slots, channel, { turn: own[0].turn, index: own[0].index, expected: line, actual: line }, false);
          const asked = new Set([...equipment.get(`${slot.side}:${slot.i}`)?.values() || []].flatMap(looked => [...looked]));
          // One that does nothing can be what a hit asks for as well.
          const items = [...new Set([...askedItems(slot, asked), ...slot.items])].filter(item => toID(item) !== toID(start.sets[slot.s][slot.i].item));
          offer(slot, 'item', items, own, await itemTimes(start, slot, items, Math.max(...own.map(hit => hit.turn))));
        }
        // No log shows which move a crystal powered, only what became of it: another one has another power.
        for (const slot of found.length ? [] : slots) {
          const { dex } = validator, set = start.sets[slot.s][slot.i], guessed = set.boxes?.standIns || [], shown = set.moves.filter(m => !guessed.includes(m));
          const nameOf = hit => turns[hit.turn].slice(0, hit.index).findLast(line => line.startsWith('|move|'))?.split('|')[3];
          const own = slot.pinned ? [] : partOf(slot).filter(hit => hit.raises?.slot === slot && dex.moves.get(nameOf(hit)).isZ);
          const used = own.length && start.built.inputLog?.flatMap(line => line.startsWith(`>${slot.side} `) ? line.slice(4).split(', ') : []).find(part => / zmove$/.test(part));
          const base = used && dex.moves.get(used.split(' ')[1]);
          if (!base?.zMove?.basePower) continue;
          const others = [...new Set(zMoveOptions(formatid, set.species, nameOf(own[0])).map(({ move }) => move))].map(name => dex.moves.get(name))
            .filter(move => move.id !== base.id && move.category === base.category && move.zMove?.basePower && (set.moves.includes(move.name) || shown.length < 4))
            .sort((a, b) => set.moves.includes(b.name) - set.moves.includes(a.name));
          const by = new Map(others.map(move => [set.moves.includes(move.name) ? set.moves : [...shown, move.name, ...guessed].slice(0, 4), move.zMove.basePower / base.zMove.basePower]));
          offer(slot, 'moves', by.keys(), own, own.map(({ turn, at, target }) => ({ turn, at, target: target && `${target.s}:${target.i}`, weights: by })));
        }
        // An item can print a line of its own that the replay does not have (Life Orb), get
        // a choice refused (Choice Band) or force one (Choice Specs). The next one that does as much takes its place then,
        // or the hits ask for another.
        const showsItself = ({ sets, ...trial }) => {
          if (!trial.built.report.diffs.length) return false;
          const { actual, refused = [] } = difference(trial), says = String(actual);
          return [...gear].some(([slot, worn]) => {
            const set = sets[slot.s][slot.i], field = ['item', 'ability'].find(field => set[field] !== start.sets[slot.s][slot.i][field]), name = set[field];
            const by = name && (says.includes(name) || refused.includes(`${slot.side}:${slot.i}`) || field === 'item' && validator.dex.items.get(name).isChoice &&
              new RegExp(`^\\|move\\|${slot.side}[a-d]: `).test(says) && identName(says.split('|')[2]) === slot.name) && worn.find(x => x.patch[field] === name);
            if (!by) return false;
            by.names.shift();
            const left = worn.filter(x => x.names.length);
            return left.length ? gear.set(slot, left) : gear.delete(slot);
          });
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
              const first = await sparedByAbility(await test(sets, start), start), shown = first && showsItself(first), played = first && !shown && await otherDice(first);
              again ||= shown;
              if (!played) continue;
              if (better(played.score, next.score)) next = played;
              if (!further() && readable(played)) await solveHits(played);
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
        times.forEach((times, k) => offer(asked[k].slot, 'ability', asked[k].names, dealt, times));
        if ([...gear.values()].flat().length > before) await swapEach();
      } finally { model.destroy(); }
    };
    // Or for another type of a move no log shows the type of (Hidden Power). In Gen 3 that
    // says which two stats its hits go by. Of those that go by the same, one is enough.
    const solveTyped = async (start, paired = false) => {
      if (!readable(start) || !slots.some(slot => slot.variants.length)) return;
      const { dex } = validator, { hits } = await readHits(start, slots, turns, channel, difference(start), halves);
      const moveOf = hit => toID(turns[hit.turn].slice(0, hit.index).findLast(line => line.startsWith('|move|'))?.split('|')[3]);
      const model = new Battle({ formatid }), unshown = unshownIn();
      // How many of its hits no spreads fit. That costs far less than to play the answers.
      const amiss = async (trial) => {
        const read = await readHits(trial, slots, turns, channel, difference(trial), halves);
        return fitHits(model, read.hits, trial.sets, { training, fixed: slot => Boolean(options.sets[slot.s][slot.i].nature), health: !paired, unshown,
          paces: read.paces, ranks: read.ranks, chains: read.chains, splits: read.splits }).unfit;
      };
      let most;
      try {
        for (const slot of slots) {
          const set = start.sets[slot.s][slot.i], { types } = dex.species.get(set.species);
          const held = slot.variants.find(({ j, name }) => name === set.moves[j]) ||
            slot.variants.find(({ j, name }) => j >= 0 && toID(set.moves[j]) === dex.moves.get(name).id);
          if (!held || !hits.some(hit => hit.raises?.slot === slot && moveOf(hit) === dex.moves.get(held.name).id)) continue;
          // Where some spreads fit them all, the type is not what is wrong.
          if (paired && !hits.some(hit => hit.raises?.slot === slot && hit.turn === difference(start).turn && moveOf(hit) === dex.moves.get(held.name).id)) continue;
          if (!(most ??= await amiss(start))) return;
          const goesBy = ({ category, type }) => `${category} ${types.includes(type)}`, tested = new Set(held.name === set.moves[held.j] ? [goesBy(dex.moves.get(held.name))] : []);
          // Another ability of one it hit can go by the type as well (Thick Fat).
          const struck = [...new Set(hits.filter(hit => hit.raises?.slot === slot && moveOf(hit) === dex.moves.get(held.name).id).map(hit => hit.target))].filter(x => x && !x.pinned);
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
            if (!further() && readable(trial) && await amiss(trial) < most) await solveHits(trial, paired ? [[false, true], [false, false]] : undefined);
            if (further()) return;
          }
        }
      } finally { model.destroy(); }
    };
    // What a Leech Seed gives goes by the maximum of the one it is taken from, so only certain
    // pairs of maxima print every line of the one that gets it. The other hits then have to fit again.
    const solvePaired = async (start) => {
      if (!Number.isFinite(start.score[2])) return;
      const lines = turns.flat(), givers = new Map(), model = new Battle({ formatid }), found = [];
      for (const [i, line] of lines.entries()) {
        const from = i && drained(lines[i - 1], line), [to, by] = from ? [line.split('|')[2], from].map(who =>
          slots.find(x => x.side === identSide(who) && x.name === identName(who))) : [];
        if (to && by) givers.set(by, (givers.get(by) ?? new Set()).add(to));
      }
      try {
        // Whoever got some of it has to fit what one maximum gives, each with its own.
        for (const [by, getters] of givers) {
          const who = [diff.expected.split('|')[2], drained(turns[diff.turn][diff.index - 1], diff.expected)].filter(Boolean);
          if (![by, ...getters].some(slot => who.some(x => slot.side === identSide(x) && slot.name === identName(x)))) continue;
          if (![...getters].some(to => !to.pinned && !to.max)) continue;
          const share = [`-damage Leech Seed ${by.side} ${by.name}`, '-damage Leech Seed'].map(key => shares.get(key)).find(range => range?.[0] < range?.[1]);
          if (!share) continue;
          const part = fractionsIn(share)[0];
          const [theirs, ...each] = [by, ...getters].map((slot) => {
            const set = start.sets[slot.s][slot.i], species = bodyIn(model, slot, set), all = [];
            const now = hpAt(model, species, set, set.evs.hp), free = !slot.pinned && !slot.max;
            // An item guessed for what it got before can be what is too much now.
            const bare = slot !== by && !slot.pinned && slot.items.length && model.dex.items.get(set.item).onTryHeal ? [{ item: '' }] : [];
            for (const lost of [{}, ...bare]) {
              const wrong = unshownBy(formatid, { ...set, ...lost }, shares, slot, turns);
              for (const patch of [{}, ...free ? nearbyHp(formatid, set, training, Infinity) : []]) {
                const next = { ...set, ...patch }, max = hpAt(model, species, next, next.evs.hp), changed = { ...patch, ...lost };
                all.push({ slot, wrong, max, patch: Object.keys(changed).length ? changed : undefined, off: Math.abs(max / now - 1) });
              }
            }
            return all;
          });
          // Only what it gives counts of the one it is taken from: the nearest maximum with each amount.
          const gifts = new Map(), key = `${by.side} ${by.name}`;
          for (const one of theirs) {
            const amount = Math.max(1, Math.floor(one.max * part + 1e-9)), was = gifts.get(amount), wrong = one.wrong(one.max);
            if (!was || wrong < was.wrong || wrong === was.wrong && one.off < was.off) gifts.set(amount, { ...one, wrong });
          }
          const all = [...gifts].flatMap(([amount, one]) => {
            const given = new Map([[key, { amount, max: one.max }]]);
            return each.reduce((some, own) => {
              const read = own.map(x => ({ ...x, wrong: x.wrong(x.max, given) })), least = Math.min(...read.map(x => x.wrong));
              // As they are now, or as near to that as prints the most lines.
              const kept = [read[0], ...read.filter(x => x.wrong === least && x !== read[0]).sort((a, b) => a.off - b.off).slice(0, each.length > 1 ? 6 : Infinity)];
              return some.flatMap(x => kept.map(y => ({ parts: [...x.parts, y], off: x.off + y.off, wrong: x.wrong + y.wrong })));
            }, [{ parts: [one], off: one.off, wrong: one.wrong }]);
          });
          const now = all.find(x => x.parts.every(part => !part.patch)) ?? { wrong: Infinity }, least = Math.min(...all.map(x => x.wrong));
          if (least >= now.wrong) continue;
          for (const { parts, off } of all.filter(x => x.wrong === least)) found.push({ off, patches: parts.filter(x => x.patch).map(({ slot, patch }) => [slot, patch]) });
        }
        for (const { patches } of found.sort((a, b) => a.off - b.off).slice(0, 12)) {
          if (done()) return;
          const sets = patches.reduce((sets, [slot, patch]) => replace(sets, slot, { ...alone(model, start, slot, patch), ...('item' in patch ? { item: patch.item } : {}) }), start.sets);
          if (sets.some((team, s) => !pack(team, s))) continue;
          const paired = await test(sets, start, 'redraw');
          if (better(paired.score, next.score)) next = paired;
          if (!further() && readable(paired)) {
            await solveHits(paired, [[false, true], [false, false]]);
            if (!further()) await solveTyped(paired, true);
          }
          if (further()) return;
        }
      } finally { model.destroy(); }
    };
    const solve = async () => {
      if (solved.has(position)) return;
      solved.add(position);
      const fitted = await solveHits();
      if (!further()) await tryTurned();
      if (!further()) await solveHealed();
      if (!further()) await solveSwapped(fitted);
      if (!further()) await solveTyped(fitted);
      if (!further()) await solvePaired(best);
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
    // Two effects of two Pokemon that came in together.
    const arriving = d => {
      if (!String(d.expected).startsWith('|-')) return;
      const before = turns[d.turn].slice(0, d.index), came = new Set();
      for (let k = before.findLastIndex(line => /^\|(?:switch|move)\|/.test(line)); before[k]?.startsWith('|switch|'); k--) came.add(before[k].split('|')[2]);
      if (came.size < 2) return;
      // The second effect can be silent if it ran first, before the
      // other changed the field. Try the order of the two in the log.
      const previous = before.at(-1);
      const lines = String(d.actual).startsWith('|-') && isLater(d) ? [d.expected, d.actual]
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
    experiments: {
      if (await tryFewer() || await tryUntold() || await tryIdle() || await tryBlocked() || await trySame() || !readable(best) && await tryTurned() || await trySealed() || await tryAttacks() || await tryBystanders() || await tryForeseen() || await tryTaste()) break experiments;
      // Only the trial has what an item did to another one (Rocky Helmet): its holder was only
      // guessed to have it. An item can keep that away as well (Protective Pads), but few hold one.
      const { from: cause, of: giver } = tagsOf(String(diff.actual));
      if (/^item: /.test(cause) && giver && giver !== got[2] && await tryAnnouncement(best)) break experiments;
      // The same for what an ability did there: few have more than two others.
      if (/^ability: /.test(cause) && await tryAnnouncement(best)) break experiments;
      if (await trySparing() || await tryUnspared() || await tryHealers() || await tryShared()) break experiments;
      const stopped = [...await flinches(), ...further() ? [] : await missers()];
      if (further() || (chaining || order === 'chain') && stopped.length && await chase(stopped)) break experiments;
      // Showdown reads the item directly to decide groundedness. Ask
      // again with each item only where that spread move reached a
      // different target. The same item can undo an earlier Speed order.
      for (const slot of changedTargets(diff, turns, slots)) {
        if (!slot.items.length) continue;
        let items;
        await playedAgain(best, diff.turn, b => {
          const side = b.sides[slot.s], mon = side.pokemon.find(p => p.set === side.team[slot.i]);
          if (!mon) return;
          const { isGrounded } = mon;
          mon.isGrounded = function (...args) {
            const ask = () => isGrounded.apply(this, args), now = ask();
            if (!items && b.turn === diff.turn && b.activeMove?.name === want[3]) {
              if (mon.item && withEach(b, mon, [''], ask)[0] !== now) items = [''];
              else {
                const names = b.dex.items.all().map(item => item.name);
                const answers = withEach(b, mon, names, ask);
                items = names.filter((_, i) => answers[i] !== now);
              }
            }
            return now;
          };
        });
        for (const item of items || []) {
          if (done()) break experiments;
          const trial = await test(replace(best.sets, slot, { item }), best);
          if (!trial) continue;
          if (better(trial.score, next.score)) next = trial;
          if (!further() && actorsOf(difference(trial)).includes(slot)) await placed({ trial, moved: [] });
          if (further()) break experiments;
        }
      }
      const mistyped = mistypedBy(diff, turns, slots, validator.dex);
      if (mistyped && !mistyped.pinned) {
        const { dex } = validator, made = [], { moves: held, ivs, hpType: own } = best.sets[mistyped.s][mistyped.i];
        const hit = best.sets[Number(want[2]?.[1]) - 1]?.find(set => (set.name || set.species) === identName(want[2]));
        const { types } = dex.species.get(hit?.species), weather = weatherAt(diff, turns, dex);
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
          if (weather) return effect(move) === effect(before) && Math.sign(inWeather(move) - inWeather(before)) === Math.sign(parseFloat(got[3]) - parseFloat(want[3]));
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
        if ((chaining || order === 'chain') && made.length &&
          await chase(made.sort((a, b) => better(a.trial.score, b.trial.score) ? -1 : 1).slice(0, 8))) break experiments;
        for (const { trial } of weather ? made : []) {
          await solveHits(trial);
          if (further()) break experiments;
        }
      }
      if (!Number.isFinite(best.score[2]) && String(diff.actual).startsWith('|-')) {
        const made = await tryBest();
        if (further() || chaining && await chase(made)) break experiments;
      }
      // HP shown as one comes back is what it left with and what its ability gave it
      // on the way out (Regenerator).
      const returned = [];
      if (chaining && ['switch', 'drag'].includes(want[1]) && want[1] === got[1] && want[2] === got[2] && Number.isFinite(best.score[2])) {
        const slot = slots.find(x => x.side === identSide(want[2]) && x.name === identName(want[2])), model = new Battle({ formatid });
        try { if (slot && !slot.pinned) returned.push(...await swaps(model, [slot])); } finally { model.destroy(); }
        if (further()) break experiments;
      }
      // Two effects of two Pokemon at the end of a turn or as they come in: nothing but who was faster.
      if (closing(diff) || arriving(diff)) {
        const model = new Battle({ formatid });
        try {
          const step = await allInOrder(model, { trial: best, moved: [] });
          if (step && better(step.trial.score, next.score)) next = step.trial;
          // The Speeds that put them in order can have taken points that a hit before was fitted with.
          if (step && !further() && readable(step.trial)) await solveHits(step.trial);
          if (!further() && !chaining && order !== 'chain') await tryPacers(model);
        } finally { model.destroy(); }
        if (further()) break experiments;
      }
      if (order === 'chain') {
        // Late in a long battle any change to one set moves a hit somewhere before it, so the
        // spreads for all of them together come first.
        // A transfer can need both maxima and the hits preceding it.
        const transfer = want[1] === '-heal' && drained(turns[diff.turn]?.[diff.index - 1], diff.expected);
        if (options.solveFirst || (transfer || best.score[0] >= LATE) && readable(best)) await solve();
        if (further() || await chase()) break experiments;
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
        if (await tryStopped(best, [want, got], actors)) break experiments;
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
      if (chaining && diff.refused?.length) {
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
      // A field effect can outlast the source's stay. Revisit the item
      // Showdown asked about then. If the change disturbs an earlier
      // hit, also vary the source's investment read at that hit.
      if (field && training.evs && (guided || order === 'stats')) {
        reads ??= await inspectStats(best);
        const tested = new Map();
        for (const [id, ids] of reads.questions) {
          const slot = slots.find(s => `${s.side}:${s.i}` === id);
          if (!slot?.items.length) continue;
          for (const item of ids) {
            if (!tested.has(item)) tested.set(item, []);
            tested.get(item).push(slot);
          }
        }
        // Try the item Showdown checked on the fewest holders first.
        for (const [id, holders] of [...tested].sort((a, b) => a[1].length - b[1].length)) {
          for (const slot of holders) {
            const set = best.sets[slot.s][slot.i];
            const item = id === toID(set.item) ? '' : validator.dex.items.get(id).name;
            if (await tryChange(slot, { item })) break experiments;
          }
        }
      }
      if (order === 'repair' && field) {
        reads ??= await inspectStats(best);
        const limit = trials() + 80;
        const stop = () => done() || trials() >= limit;
        for (const slot of slots) {
          if (!slot.items.length || stop()) continue;
          const original = best.sets[slot.s][slot.i];
          for (const id of reads.questions.get(`${slot.side}:${slot.i}`) || []) {
            if (stop()) break;
            const item = id === toID(original.item) ? '' : validator.dex.items.get(id).name;
            const changed = await test(replace(best.sets, slot, { item }), best);
            if (!changed) continue;
            if (better(changed.score, next.score)) { next = changed; break experiments; }
            if (slot.pinned || !Number.isFinite(changed.score[2])) continue;
            const { hints } = await inspectStats(changed);
            const hit = hints.find(h => h.slot === slot && h.stat !== 'hp');
            if (!hit) continue;
            const fixed = options.sets[slot.s][slot.i].nature;
            for (const patch of neighbours(original, hit.stat, validator.dex, fixed, training)) {
              if (stop()) break;
              if (await tryChange(slot, { item, ...patch })) break experiments;
            }
            if (training.evs) continue;
            for (let value = 0; value <= training.cap && !stop(); value++) {
              const evs = invest(original.evs, hit.stat, value, training.budget);
              if (await tryChange(slot, { item, evs })) break experiments;
            }
          }
        }
      }
      // At a repeat hit an investment can need both a new nature
      // and an earlier roll giving the same display. Try the extremes
      // of the stat Showdown read, paying from another stat before HP.
      if (order === 'fit' && !options.priorFit && want[1] === '-damage' && !fitted.has(position) &&
        turns.slice(1, diff.turn).filter(turn => turn.some(line => line.startsWith(`|-damage|${want[2]}|`))).length >= 2) {
        reads ??= await inspectStats(best);
        for (const { slot, stat } of reads.hints) {
          if (stat === 'hp' || slot.pinned || slot.side !== want[2].slice(0, 2) || slot.name !== want[2].slice(5)) continue;
          const set = best.sets[slot.s][slot.i];
          const pay = STAT_IDS.filter(k => k !== stat && k !== 'hp').sort((a, b) => set.evs[b] - set.evs[a])[0];
          const fixed = options.sets[slot.s][slot.i].nature;
          for (const patch of extremes(slot, set, stat, validator.dex, fixed, training)) {
            if (done()) break;
            const evs = invest(set.evs, stat, patch.evs[stat], training.budget, pay);
            if (patch.nature === set.nature && evs[stat] === set.evs[stat]) continue;
            const trial = await test(replace(best.sets, slot, { ...patch, evs }), best, 'redraw');
            if (trial && better(trial.score, next.score)) { next = trial; break experiments; }
          }
        }
      }
      if (order === 'fit' && Number.isFinite(best.score[2]) && !fitted.has(position)) {
        fitted.add(position);
        const first = [relevant[0], ...relatedHealth(diff, turns, slots)].filter(Boolean);
        const targets = [...earlierPartners(diff, turns, slots, first), ...relevant];
        // A later discrepancy gets its own chance after a repair of
        // earlier lines. Keep the combined work bounded on long logs.
        const limit = 96 + 48 * Math.min(fitted.size - 1, 4);
        const stop = () => done() || work.passes >= limit * budgetScale;
        const changeTeam = (slot, patch) => {
          const sets = replace(best.sets, slot, patch);
          const team = pack(sets[slot.s], slot.s);
          if (!team) return;
          const prefix = `>player ${slot.side} `;
          const inputLog = best.built.inputLog.map(line => !line.startsWith(prefix) ? line :
            prefix + JSON.stringify({ ...JSON.parse(line.slice(prefix.length)), team }));
          return { sets, built: { inputLog } };
        };
        for await (const [edit, ...others] of fitTogether(best, targets, slots, options, work, stop)) {
          if (await tryChange(edit.slot, edit.patch, best, others)) break experiments;
        }
        // Changing the recipient's item may make the earlier hit it
        // dealt impossible at the old spreads. Use the queries closest
        // to the current hit first. Only the ordinary replay verifies it.
        if (!options.priorFit && !stop() && want[1] === '-damage') {
          reads ??= await inspectStats(best);
          const holder = reads.hints.find(h => h.stat === 'hp')?.slot;
          const gear = holder && reads.equipment.get(`${holder.side}:${holder.i}`);
          if (gear && holder.items.length) {
            const set = best.sets[holder.s][holder.i];
            const touched = [...gear.values()].reverse();
            const items = [...holder.items, ...holder.extraItems(gear)]
              .filter(x => x && x !== set.item)
              .map(item => ({ item, rank: touched.findIndex(seen => effectMatchesLooked(validator.dex, 'item', item, seen)) }))
              .filter(x => x.rank !== -1).sort((a, b) => a.rank - b.rank);
            const first = trials();
            const enough = () => stop() || trials() - first >= 56;
            for (const { item } of items.slice(0, 5)) {
              if (enough()) break;
              const trial = changeTeam(holder, { item });
              if (!trial) continue;
              for await (const edits of fitTogether(trial, [holder, ...targets], slots, options, work, enough, true)) {
                if (await tryChange(holder, { item }, best, edits)) break experiments;
              }
            }
          }
        }
        // An earlier hit can need both a different item and a different
        // spread. Ask which items the simulator consulted there, then
        // refit all connected spreads over the same commands. A lookahead
        // may read past HP differences and only proposes fresh trials.
        const variable = new Set(targets.filter(x => !x.pinned));
        if (!options.priorFit && !stop() && variable.size > 1) {
          reads ??= await inspectStats(best);
          const until = work.passes + 12;
          const budget = trials() + 96;
          const enough = () => stop() || work.passes >= until || trials() >= budget;
          for (const slot of variable) {
            const asked = reads.damageReads.get(`${slot.side}:${slot.i}`);
            const stats = reads.statReads.get(slot);
            if (!asked || !stats || !slot.items.length || enough()) continue;
            const set = best.sets[slot.s][slot.i];
            const matches = slot.items.filter(item => effectMatchesLooked(validator.dex, 'item', item, asked));
            const items = [...matches, ...slot.extraItems(new Map([[0, asked]]))];
            for (const item of items.filter(x => x !== set.item).slice(0, 3)) {
              for (const stat of stats) {
                if (enough()) break;
                const patch = { item, evs: invest(set.evs, stat, 0, training.budget) };
                const trial = changeTeam(slot, patch);
                if (!trial) continue;
                for await (const edits of fitTogether(trial, targets, slots, options, work, enough, true)) {
                  if (await tryChange(slot, patch, best, edits)) break experiments;
                }
              }
            }
          }
        }
        for await (const [edit, other] of fitSpreads(best, targets, options, work, stop)) {
          if (await tryChange(edit.slot, edit.patch, best, other)) break experiments;
        }
      }
      // An item that disables a choice can appear to fix the order
      // by moving its replacement later. Try the holder's abilities
      // before accepting such an apparent gain.
      if ((order === 'guided' || resume) && want[1] === 'move') {
        for (const slot of relevant) {
          for (const ability of slot.abilities) {
            if (await tryChange(slot, { ability })) { redirected = true; break experiments; }
            if (slot.items.length && best.sets[slot.s][slot.i].item &&
                await tryChange(slot, { ability, item: '' })) { redirected = true; break experiments; }
          }
        }
      }
      if (training.evs && Number.isFinite(best.score[2]) && (order === 'repair' || order === 'usage' && best.score[2] >= -2)) {
        const prior = priorHolder(diff, turns, slots);
        const partners = order === 'repair' ? namedPartners(diff, slots) : [];
        if (prior && !partners.includes(prior)) partners.unshift(prior);
        for (const partner of partners) {
          if (partner === prior) reads = await inspectStats(best, true);
          else reads ??= await inspectStats(best);
          const stats = partner === prior && reads.statReads.get(partner);
          for (const teams of partnerEdits(best.sets, partner, want[2], reads.hints, training, replace, stats)) {
            if (done()) break;
            let trial = await test(teams, best);
            if (!trial) continue;
            if (!done() && !better(trial.score, best.score)) {
              const pins = keepLaterPins(best.built, trial.built, diff.turn);
              if (pins) {
                const again = await test(teams, { built: { ...best.built, pins } }, 'align');
                if (again && better(again.score, trial.score)) trial = again;
              }
            }
            if (better(trial.score, next.score)) next = trial;
            if (further()) break experiments;
          }
        }
      }
      // When the previous hit on another target matches, or the
      // recipient just switched in, first keep the attacker and the
      // recipient's item fixed. The item can matter on the next turn.
      const turn = turns[diff.turn];
      const prior = turn?.[diff.index - 1];
      if (resume && training.evs && want[1] === '-damage' && Number.isFinite(best.score[2]) &&
          !tagsOf(diff.expected).from && (prior?.startsWith('|-damage|') &&
            prior.split('|')[2] !== want[2] && !tagsOf(prior).from ||
            turn?.slice(0, diff.index).some(l => l.startsWith(`|switch|${want[2]}|`)))) {
        reads ??= await inspectStats(best);
        for (const { slot, stat } of reads.hints) {
          if (stat === 'hp' || slot.side !== identSide(want[2]) || slot.name !== identName(want[2])) continue;
          const current = best.sets[slot.s][slot.i];
          const given = options.sets[slot.s][slot.i];
          for (const patch of extremes(slot, current, stat, validator.dex, given.nature, training)) {
            if (await tryChange(slot, patch)) break experiments;
          }
        }
      }
      // A repeated recovery can need several earlier rolls changed
      // together under a new investment. Also try this if both
      // participants are hidden and a recovery names the other one.
      let partner;
      if (training.evs && want[1] === '-heal' && !known.some(Boolean)) {
        for (const line of best.built.rawLog || []) {
          if (!line.startsWith('|-heal|') || tagsOf(line).of !== want[2]) continue;
          const name = line.split('|')[2];
          partner = slots.find(x => x.side !== identSide(want[2]) && !x.max && !x.pinned &&
            x.side === identSide(name) && x.name === identName(name));
          if (partner) break;
        }
      }
      const followHits = order === 'guided' && training.evs && want[1] === '-heal' &&
        diff.turn >= 3 && best.score[2] >= -2 && (known.some(Boolean) || partner ||
          !tagsOf(diff.expected).from && turn.slice(0, diff.index).some(l => l.startsWith(`|-damage|${want[2]}|`)));
      // A supplied team's exact loss can instead suggest a change
      // to the opposing attacker, including the rolls on earlier hits.
      const outgoing = training.evs && known[channel - 1] && want[1] === '-damage' &&
        identSide(want[2]) === 'p' + channel && !tagsOf(diff.expected).from &&
        want[3]?.includes('/') && (got[3]?.includes('/') || got[3] === '0 fnt');
      const donor = training.evs && known[channel - 1] && want[1] === '-heal' && identSide(want[2]) === 'p' + channel &&
        drained(turn[diff.index - 1], diff.expected);
      if ((followHits || (outgoing || donor) && order === 'guided' || options.healthBudget != null) &&
          Number.isFinite(best.score[2]) && best.built.rawLog &&
          (want[1] === '-damage' || want[1] === '-heal') && !done()) {
        if (want[1] === '-damage' && (want[3] === '0 fnt') !== (got[3] === '0 fnt')) {
          reads ??= await inspectStats(best);
          const [first, second] = pairedEdges(reads.hints, best, options.sets, validator.dex, training);
          if (first) for (const edit of first) for (const partner of second) {
            if (await tryChange(edit.slot, edit.patch, best, partner) || next !== best) break experiments;
          }
        }
        // The same attack in consecutive turns may need different
        // earlier rolls and a new investment on its user. The other
        // participant's maximum is only a guess in this trial.
        const action = turn?.slice(0, diff.index).findLast(line => line.startsWith('|move|'));
        if (order === 'repair' && action && turns[diff.turn - 1]?.includes(action) &&
            !known.some(Boolean) && want[1] === '-damage' &&
            !tagsOf(diff.expected).from && want[3]?.includes('/') && got[3]?.includes('/') && best.score[2] <= -4) {
          reads ??= await inspectStats(best);
          const attacker = reads.hints.find(h =>
            h.stat !== 'hp' && !h.slot.pinned && h.slot.side !== identSide(want[2]))?.slot;
          if (attacker) {
            const given = options.sets[attacker.s][attacker.i];
            for await (const { patch, pins, repeated } of healthEdits(best, given, attacker, diff, channel, training, { outgoing: true })) {
              if (done()) break;
              if (!repeated || !pins) continue;
              const trial = await test(replace(best.sets, attacker, patch), { built: { ...best.built, pins } }, 'prior');
              if (trial && better(trial.score, next.score)) next = trial;
              if (further()) break experiments;
            }
          }
        }
        const victim = training.evs && precedingHit(diff, turns, slots);
        let slot = relevant.find(x => !x.pinned && !x.max && x.side === identSide(want[2]) && x.name === identName(want[2]));
        if (victim) {
          const given = options.sets[victim.s][victim.i];
          // A second loss can require different rolls on the preceding
          // recipient and a new investment on the one showing this line.
          if (order === 'repair' && slot && !known.some(Boolean) && work.passes + 2 <= 36 * budgetScale &&
              repeatedDamage(turns, diff, prior.split('|')[2])) {
            work.passes += 2;
            const previousLog = best.built.rawLog;
            const changes = [null];
            for await (const { patch } of healthEdits(best, options.sets[slot.s][slot.i], slot, diff, channel, training)) {
              changes.push(patch);
              if (changes.length === 5) break;
            }
            let left = 4;
            const linked = healthEdits(best, given, victim, diff, channel, training, { previousLog });
            for await (const { patch, pins, repeated } of linked) {
              if (done() || !left) break;
              if (!repeated || !pins) continue;
              left--;
              const proposed = replace(best.sets, victim, patch);
              for (const change of changes) {
                if (done()) break;
                const sets = change ? replace(proposed, slot, change) : proposed;
                const trial = await test(sets, { built: { ...best.built, pins } }, 'prior');
                if (trial && better(trial.score, next.score)) next = trial;
                if (further()) break experiments;
              }
            }
          }
          for await (const { patch } of healthEdits(best, given, victim, diff, channel, training)) {
            if (await tryChange(victim, patch)) break experiments;
          }
        }
        // The known recipient's heal can constrain the preceding
        // donor and a roll on an earlier hit against it.
        if (!slot && donor) slot = slots.find(x => !x.pinned && !x.max &&
          x.side === identSide(donor) && x.name === identName(donor));
        if (!slot && outgoing) {
          reads ??= await inspectStats(best);
          slot = reads.hints.find(h => h.stat !== 'hp' && !h.slot.pinned && h.slot.side !== identSide(want[2]))?.slot;
        }
        if (slot) {
          const given = options.sets[slot.s][slot.i];
          if (training.evs && order === 'repair' && !outgoing && !known.some(Boolean) && want[1] === '-damage' &&
              !tagsOf(diff.expected).from && want[3]?.includes('/') && best.score[2] <= -4 &&
              slot.abilities.length > 1 && repeatedDamage(turns, diff, want[2])) {
            if (await refitAbility(slot, await inspectStats(best, true))) break experiments;
          }
          const linked = order === 'repair' && !outgoing && !known.some(Boolean) &&
            (want[1] === '-heal' || repeatedDamage(turns, diff, want[2]));
          const tracks = linked ? [{ previousLog: best.built.rawLog }, { outgoing }] : [{ outgoing }];
          const changed = [];
          for (const mode of tracks) for await (const edit of healthEdits(best, given, slot, diff, channel, training, mode)) {
            const { patch, estimated, pins, repeated } = edit;
            if (done()) break;
            const n = retreats.length;
            if (!outgoing && await tryChange(slot, patch)) break experiments;
            if ((pins || outgoing) && !done()) {
              const base = pins ? { built: { ...best.built, pins } } : best;
              const teams = replace(best.sets, slot, patch);
              const played = await test(teams, base, pins ? 'prior' : undefined);
              if (played && better(played.score, next.score)) next = played;
              if (further()) break experiments;
              if (partner && repeated && pins && !done()) {
                if (await refitTransfer(teams, slot, partner, pins)) break experiments;
                partner = null;
              }
              // The new investment can disturb an earlier announcement.
              // If it now names another stat, try lowering that one too.
              const hint = outgoing && played && namedStat(difference(played), slot);
              if (hint && patch.evs[hint.other] && !done()) {
                const evs = { ...patch.evs, [hint.other]: 0 };
                const again = await test(replace(best.sets, slot, { ...patch, evs }), base, 'prior');
                if (again && better(again.score, next.score)) next = again;
                if (further()) break experiments;
              }
              if (outgoing && pins && await tryChange(slot, patch)) break experiments;
            }
            if (retreats.length === n) continue;
            const earlier = retreats.at(-1).trial;
            if (estimated) changed.push(earlier);
            // A maximum that fits the heal can miss an earlier hit
            // by a point. Redraw it under the new investment.
            if (want[1] !== '-heal' || diff.turn - earlier.score[0] > 2 || earlier.score[2] < -2) continue;
            const prev = difference(earlier);
            for (const pins of earlierHitPins(earlier.built, prev.turn, prev.expected.split('|')[2])) {
              if (done()) break;
              const trial = await test(earlier.sets, { built: { ...earlier.built, pins } }, 'prior');
              if (trial && better(trial.score, next.score)) next = trial;
              if (further()) break experiments;
            }
          }
          if (linked && want[1] === '-damage' && best.score[2] >= -4 && !done()) {
            const { earlierTargets } = await inspectStats(best, true);
            if (await refitPair(slot, earlierTargets)) break experiments;
          }
          if (changed.length && want[1] === '-damage' && await refitAttack(slot, changed)) break experiments;
        }
      }
      // A changed item may allow a hit only after moving points into
      // or out of a stat Showdown read. Ask about both investments
      // under each candidate consulted by the simulator on this turn.
      if (order === 'repair' && Number.isFinite(best.score[2])) {
        reads ??= await inspectStats(best);
        for (const { slot, stat } of reads.hints) {
          if (stat === 'hp' || slot.pinned || !slot.items.length) continue;
          const gear = reads.equipment.get(`${slot.side}:${slot.i}`);
          if (!gear) continue;
          const asked = new Set([...gear.values()].flatMap(events => [...events]));
          const matches = slot.items.filter(item => effectMatchesLooked(validator.dex, 'item', item, asked));
          const set = best.sets[slot.s][slot.i];
          const nature = options.sets[slot.s][slot.i].nature;
          const ends = extremes(slot, set, stat, validator.dex, nature, training);
          for (const item of [...matches, ...slot.extraItems(gear).slice(0, 12)]) {
            if (item === set.item) continue;
            for (const patch of ends) {
              for (const n of new Set([set.nature, nature || 'Serious', patch.nature])) {
                if (await tryChange(slot, { item, ...patch, nature: n })) break experiments;
              }
            }
          }
        }
      }

      if (resume && Number.isFinite(best.score[2])) {
        const holder = relevant.find(x => !x.pinned && !x.max && x.side === want[2].slice(0, 2) && x.name === want[2].slice(5));
        const nearby = x => nearbyHp(formatid, best.sets[x.s][x.i], training);
        const own = holder ? nearby(holder) : [];
        for (const partner of relatedHealth(diff, turns, slots)) {
          const other = nearby(partner);
          for (const patch of other) if (await tryChange(partner, patch)) break experiments;
          for (const patch of other.slice(0, 4)) {
            for (const payment of own.slice(0, 8)) {
              if (await tryChange(partner, patch, best, { slot: holder, patch: payment })) break experiments;
            }
          }
        }
      }
      const statsFirst = (order === 'stats' || order === 'trade') && Number.isFinite(best.score[2]);
      if (statsFirst && await tryStats(true)) break experiments;
      if (!usageFirst && await tryOrder(best)) break experiments;
      const undone = [];
      if (await tryAnnouncement(best, new Set(), undone)) break experiments;
      // An item that told of itself (Life Orb) was guessed for the hits before it. Those are
      // solved again without it, and can then ask for another one. The same goes for an
      // ability (Solar Power), in whose place its holder has another. Without the one, the
      // other can tell of itself there.
      const bared = async (from, before = '') => {
        const { actual } = difference(from), told = String(actual).split('|'), { from: cause, of: giver } = tagsOf(String(actual));
        // What it did to another one names its holder last (Rough Skin).
        const does = x => x && ['ability', 'item'].some(field => cause === `${field}: ${from.sets[x.s][x.i][field]}`);
        const teller = [shownBy(giver)].find(does) || shownBy(told[2]);
        const said = [cause, ['-item', '-enditem'].includes(told[1]) && `item: ${told[3]}`, told[1] === '-ability' && `ability: ${told[3]}`];
        for (const field of teller && !teller.pinned ? ['item', 'ability'] : []) {
          const { [field]: now, ability } = from.sets[teller.s][teller.i], abilities = teller.abilities.filter(other => toID(other) !== toID(ability)).map(ability => ({ ability }));
          // One that it is known to hold can say nothing beside another ability (Sheer Force).
          const others = field === 'item' && teller.items.length ? [{ item: '' }] : abilities;
          const key = `${position}|${before}${now}`;
          if (!now || !others.length || solved.has(key) || !said.includes(`${field}: ${now}`)) continue;
          solved.add(key);
          for (const other of others) {
            const bare = await test(replace(from.sets, teller, other), from, 'redraw');
            if (bare && readable(bare)) {
              const fitted = await solveHits(bare);
              if (!further()) await solveSwapped(fitted);
            } else if (bare && !before && !further()) await bared(bare, `${now}|`);
            if (further()) return true;
          }
        }
        return false;
      };
      if (chaining && await bared(best)) break experiments;
      // What was announced may have been guessed for an earlier amount, which
      // then needs other stats.
      if (chaining && await chase(undone.sort((a, b) => better(a.trial.score, b.trial.score) ? -1 : 1).slice(0, 8))) break experiments;
      // A small residual discrepancy can be the first visible sign
      // that two otherwise indistinguishable HP maxima differ. Nearby
      // maxima come from the simulator, including at a zero HP spend:
      // first of all those that print the most of what was shown.
      if ((guided || !usageFirst) && best.score[2] >= -2 && best.score[2] < 0) {
        const [, kind, who] = diff.expected.split('|');
        const slot = relevant.find(x => x.side === who.slice(0, 2) && x.name === who.slice(5));
        if (HP_FIELD[kind] && slot && !slot.pinned && !slot.max) {
          const model = new Battle({ formatid }), likely = likelyHp(model, best, slot);
          model.destroy();
          for (const patch of [...likely, ...nearbyHp(formatid, best.sets[slot.s][slot.i], training)].slice(0, 16)) {
            if (await tryChange(slot, patch)) {
              if (guided) redirected = true;
              break experiments;
            }
          }
          if (guided && next !== best) redirected = true;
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
            if (await tryChange(holder, edit.patch)) { redirected = true; break experiments; }
          }
          if (next !== best) redirected = true;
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
        const first = retreats.length;
        for (const spread of slot.guesses) if (await tryChange(slot, spread)) break experiments;
        // A common spread that fits a new hit can upset a previous
        // hit by another attacker. Try that attacker's spreads with it.
        if (order !== 'repair' || !training.evs || next !== best || want[1] !== '-damage' ||
            tagsOf(diff.expected).from || slot.name !== identName(want[2]) || slot.side !== identSide(want[2])) continue;
        for (const { trial } of retreats.slice(first)) {
          const earlier = difference(trial);
          if (!earlier.expected?.startsWith(`|-damage|${want[2]}|`) || tagsOf(earlier.expected).from) continue;
          const partner = focus(earlier, turns, slots).find(x => x !== slot && !x.pinned && !relevant.includes(x));
          if (!partner) continue;
          for (const spread of partner.guesses.slice(0, 3)) {
            if (await tryChange(partner, spread, trial)) break experiments;
          }
        }
      }
      if (usageFirst && await tryOrder(best)) break experiments;
      reads ??= await inspectStats(best);
      const { equipment, questions } = reads;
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
      if (!namesActor || field) {
        for (const slot of slots) {
          if (!slot.items.length) continue;
          for (const id of questions.get(`${slot.side}:${slot.i}`) || []) {
            if (await tryChange(slot, { item: validator.dex.items.get(id).name })) break experiments;
          }
        }
      }
      const extras = new Map(relevant.map(slot => [slot, slot.extraItems(equipment.get(`${slot.side}:${slot.i}`))]));
      const missedBy = missedHit(best, diff, turns, slots);
      for (const { by, at } of missedBy ? reads.readings(missedBy.target) : []) {
        const list = extras.get(by);
        if (list?.length > 1) extras.set(by, [...new Set([...await itemsFor(best, by, missedBy, diff.turn, at, list), ...list])]);
      }
      for (let i = 0; i < 16; i++) {
        for (const [slot, list] of extras) {
          if (list[i] && await tryChange(slot, { item: list[i] })) break experiments;
        }
      }
      if (!statsFirst && await tryStats(false)) break experiments;
      for (const slot of relevant) {
        for (const item of slot.items) {
          for (const spread of slot.guesses.slice(0, 3)) if (await tryChange(slot, { item, ...spread })) break experiments;
        }
      }
      if (next !== best) break experiments;
      for (const [slot, list] of extras) {
        for (const item of list.slice(16)) if (await tryChange(slot, { item })) break experiments;
      }
      // A promising change can break an earlier hit. Give that earlier
      // pair a chance to move together before abandoning the change.
      if (next === best) {
        const seen = new Set();
        let retries = 0;
        const priority = r => resume && r.changedAbility ? 2 : Number(r.changedItem);
        for (const { trial, slot: changed } of retreats.sort((a, b) => priority(b) - priority(a))) {
          if (done() || retries >= 6) break;
          const variant = trial.sets[changed.s][changed.i];
          const key = [changed.side, changed.i, variant.item, resume && variant.ability, ...trial.score].join('|');
          if (seen.has(key)) continue;
          seen.add(key);
          retries++;
          const { hints: prev } = await inspectStats(trial);
          for (const { slot, stat } of prev.sort((a, b) => Number(a.slot === changed) - Number(b.slot === changed))) {
            const current = trial.sets[slot.s][slot.i];
            if (resume && stat !== 'hp') {
              const fixed = options.sets[slot.s][slot.i].nature;
              for (const patch of extremes(slot, current, stat, validator.dex, fixed, training)) {
                if (await tryChange(slot, patch, trial)) break experiments;
              }
            }
            for (const patch of [...slot.guesses.slice(0, 3), ...neighbours(current, stat, validator.dex, options.sets[slot.s][slot.i].nature, training)]) {
              if (await tryChange(slot, patch, trial)) break experiments;
            }
          }
        }
      }
      for (const slot of relevant) {
        if (slot.pinned) continue;
        const { evs } = best.sets[slot.s][slot.i];
        const span = training.cap + 1;
        for (const value of [0, training.cap, span >> 1, span >> 2]) {
          for (const stat of STAT_IDS) {
            if (stat === 'hp' && slot.max) continue;
            if (await tryChange(slot, { evs: invest(evs, stat, value, training.budget) })) break experiments;
          }
        }
      }
    }
    if (next === best && !done()) {
      const full = await test(best.sets, best, 'full');
      if (better(full.score, best.score)) next = full;
    }
    if (next === best) break;
    best = next;
  }
  const unknownSpreads = sets => sets.map((team, s) => team.map((set, i) => withBoxes(set, {
    nature: options.sets[s][i].nature, evs: options.sets[s][i].evs,
  })));
  let beforeProposal;
  if (propose && (order !== 'recover' || best !== resume) && !best.built.report.complete &&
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
      if (fresh && better(fresh.score, best.score)) {
        if (fresh.score[0] > best.score[0] || fresh.score[1] > best.score[1]) beforeProposal = best;
        best = fresh;
        redirected = true;
      }
    }
  }
  const sets = unknownSpreads(best.sets);
  const picks = best.sets.map((team, s) => team.map((set, i) => ({
    ...fullEvs(set.evs), ...(!sets[s][i].nature ? { nature: set.nature } : {}),
  })));
  onProgress(`${trials()} trial teams: ${best.built.report.complete ? 'rebuilt' : 'stopped at turn ' + best.score[0]}`);
  return { sets, picks, built: best.built, work, capped: done(), redirected, resume: best, beforeProposal };
}
