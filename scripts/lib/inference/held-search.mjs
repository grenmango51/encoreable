/**
 * Finds the teams behind a replay in two steps, each of which has one kind of question.
 *
 * What a battle prints goes by hidden things of two kinds. Items, abilities, moves, choices and
 * dice decide which lines come. The spreads decide the HP in them and who comes first. A battle
 * held to the replay (`hold.mjs`) takes the second kind from there, so whatever still comes out
 * wrong is of the first, and Showdown says which one: it plays that turn again with each
 * (`what-if.mjs`). Once a held battle goes through to the end, every hit, heal and order of it is
 * there to be fitted at once (`hit-fit.mjs`), none of them hidden behind an earlier one that was
 * off. Where no spreads fit them all, one hidden thing more is other than guessed, though it
 * prints nothing: the same plays say which would change those hits.
 *
 * Nothing here knows an effect, and nothing here is evidence: the answer is a battle that is not
 * held and prints the replay.
 */
import { createRequire } from 'module';
import { identName, identSide } from '../reconstruct.mjs';
import { legalSet, replayMovePool, zMoveOptions } from '../replay-teams.mjs';
import { count } from './census.mjs';
import { STAT_IDS } from './knowledge.mjs';
import { effectMatchesLooked } from './equipment.mjs';
import { fitHits, readHits, rollsFor } from './hit-fit.mjs';
import { alternateBases, better, canHold, heldSpread, withEquipment, withRolls, withoutFillers, workings } from './replay-search.mjs';
import { explaining, offering, partsAt, turnsAgain, weighing } from './what-if.mjs';

const { Battle, toID } = createRequire(import.meta.url)('pokemon-showdown');

const traitsOf = ({ type, flags }) => [type, ...Object.keys(flags)];
const beyond = (one, other) => one[0] > other[0] || one[0] === other[0] && one[1] > other[1];

/**
 * `play(sets, from, { hold, again })` plays these sets from the dice and choices of
 * another trial, held or not. The rest is what the search knows of the replay.
 */
export function heldSearch({ options, slots, training, validator, turns, visible, difference, channel, halves, work, done, replace, unsaid, unread, typed, fullHp, play }) {
  const { formatid } = options;
  // Those whose sets are known: all but the choices that nothing showed.
  const supplied = options.sets.flatMap((team, s) => (options.known[s] ? team.map((set, i) => ({ s, i, side: `p${s + 1}`, name: set.name || set.species, moves: set.moves })) : []));
  const plainItem = set => validator.dex.items.all().find(it => !it.isNonstandard &&
    !Object.values(it).some(value => typeof value === 'function') && canHold(validator, set, it))?.name;
  const crystals = new Map(), crystalsFor = (set, move) => {
    const key = `${set.species}|${move}`;
    if (!crystals.has(key)) crystals.set(key, zMoveOptions(formatid, set.species, null, toID(move)).map(({ item }) => item).filter(item => canHold(validator, set, validator.dex.items.get(item))));
    return crystals.get(key);
  };
  // The moves of one with another base behind what its crystal powered, one for each category and power.
  const basesFor = (set, name) => {
    const { dex } = validator;
    // A move offered under an unresolved disguise can belong to a
    // teammate. Like a filler it need not occupy the fourth slot.
    const guessed = set.moves.filter(m => set.boxes?.standIns?.includes(m) || set.boxes?.assumedMoves?.includes(m));
    const shown = set.moves.filter(move => !guessed.includes(move)), ways = new Map();
    for (const { move } of zMoveOptions(formatid, set.species, name).sort((a, b) => set.moves.includes(b.move) - set.moves.includes(a.move))) {
      const { category, zMove } = dex.moves.get(move), power = zMove?.basePower, kind = `${category} ${power}`;
      if (!power || !set.moves.includes(move) && shown.length > 3 || ways.has(kind)) continue;
      ways.set(kind, { category, power, moves: [move, ...shown.filter(x => x !== move), ...guessed.filter(x => x !== move)].slice(0, 4) });
    }
    return [...ways.values()];
  };
  // What nothing shown settles among the things Showdown read before this line, each from the
  // action that first read it. Over several turns, of those the line is not about only their
  // abilities and the items it asked for by name.
  const freeInputs = (base, d, again, reads, held, far) => {
    const { dex } = validator, free = [], bare = [];
    // One that flinched never showed what it chose, and neither does the log of the player who chose it.
    const quiet = ({ side, i, name }, now) => now?.isActive && (unsaid(d.turn, `${side}${'abcd'[now.position]}: ${name}`) || again.overridden(side, i));
    // One that turned into another chooses among the moves of that one.
    const choosable = (now, moves) => (now.transformed ? now.moveSlots.map(({ move }) => move) : moves);
    for (const { i, side, name, moves } of supplied) if (!held.includes(`${side}:${i}:moves`) && quiet({ side, i, name }, again.now(side, i))) {
      for (const choice of choosable(again.now(side, i), moves)) free.push({ step: 0, changes: [{ side, i, field: 'moves', choice }] });
    }
    for (const slot of slots) {
      const { s, i, side, name, abilities, items } = slot, set = base.sets[s][i], now = again.now(side, i), pid = `${side}:${i}`;
      const named = far && ![d.expected, d.actual].some(line => line.split('|').some(x => again.whose(x) === pid));
      if (!now) continue;
      const asked = new Map();
      for (const { pid: who, event, step } of reads) if (who === pid && !(asked.get(event) <= step)) asked.set(event, step);
      const offer = (field, step, value, choice, late) => {
        if (step < Infinity && !held.includes(`${pid}:${field}`)) free.push({ step, late, changes: [{ side, i, field, value, choice }] });
      };
      const since = (field, value) => Math.min(...!value ? [] : named && field === 'item' && !d.expected.endsWith(`[from] item: ${value}`) ? [asked.get(`#${field}:${toID(value)}`) ?? Infinity] :
        [...asked].filter(([event]) => effectMatchesLooked(dex, field, value, new Set([event]), { direct: true })).map(([, step]) => step));
      // Its few abilities are all worth asking about: a move can read one without its handlers.
      const soonest = named ? Infinity : Math.min(...asked.values());
      if (asked.size && now.ability === toID(set.ability)) for (const ability of abilities) {
        const at = Math.min(since('ability', set.ability), since('ability', ability));
        if (toID(ability) !== toID(set.ability)) offer('ability', at < Infinity ? at : soonest, ability);
      }
      // Without the one it holds, or with one that does nothing in its place, or with one that does.
      if (asked.size && items.length && now.item === toID(set.item)) {
        // Some effects only look at what it holds, and then print that.
        const printed = set.item && d.actual.includes(`|${set.item}`) && d.actual.split('|').some(x => again.whose(x) === pid);
        const other = !held.includes(`${pid}:ability`) && now.ability === toID(set.ability) && again.turning(side, i, abilities);
        const own = Math.min(since('item', set.item), asked.get('#item:*') ?? Infinity, printed ? soonest : Infinity), likes = new Set();
        // Then the replay names the one to have.
        const told = printed ? items.find(item => item && item !== set.item && d.expected.split('|').includes(item)) : undefined;
        for (const item of [told, '', plainItem(set)]) if (item !== undefined && item !== set.item) offer('item', own, item);
        for (const item of [...items, ...dex.items.all().filter(item => item.exists && !items.includes(item.name) && canHold(validator, set, item)).map(item => item.name)]) {
          const at = item && item !== set.item ? since('item', item) : Infinity;
          if (at === Infinity) continue;
          const kind = workings(dex.items.get(item));
          const late = likes.has(kind) && !asked.has(`#item:${toID(item)}`);
          offer('item', Math.min(at, own), item, undefined, late);
          // Its ability can keep every item from doing a thing, all the time or for as long as nothing suppresses it.
          if (other && !held.includes(`${pid}:item`)) free.push({ step: Math.min(at, own), late, changes: [{ side, i, field: 'ability', value: other }, { side, i, field: 'item', value: item }] });
          likes.add(kind);
        }
      }
      if (named) continue;
      // Showdown can go by who is quicker without a line that shows it.
      for (const [value, patch] of slot.pinned ? [] : paced(set, options.sets[s][i].nature)) if (!held.includes(`${pid}:spe`)) free.push({ step: 0, late: true, changes: [{ side, i, field: 'spe', value, patch }] });
      // One that never came in as itself can be told of by a name that nobody else has.
      const other = d.actual.split('|').findIndex(x => again.whose(x) === pid), shown = d.expected.split('|')[other];
      if (/^p[12][a-d]?: /.test(shown) && !again.whose(shown) && !visible.some(lines => lines.some(line => line.startsWith('|switch|') && identName(line.split('|')[2]) === set.name))) offer('name', 0, identName(shown));
      // A verdict on what both teams started with counts one that never came in. It can be what somebody has on the other side.
      if (/^\|-message\|/.test(d.expected) && /^\|-message\|/.test(d.actual) && !held.includes(`${pid}:item`) && set.boxes?.entered === false) {
        for (const { item, moves } of base.sets[1 - s]) for (const move of item ? moves : []) {
          if (legalSet(validator, { ...set, item, moves: [move] })) free.push({ step: 0, changes: [{ side, i, field: 'item', value: item }, { side, i, field: 'moves', value: [move] }] });
        }
      }
      // One that never showed its choice, or was made to use another move, can have made any other.
      const guessed = set.boxes?.standIns || [], own = set.moves.filter(m => !guessed.includes(m)), read = asked.get('#moveSlots');
      // The move that something kept it from is what it chose.
      const [, stopped, barred] = /^\|cant\|([^|]*)\|[^|]*\|([^|]+)/.exec(d.expected) || /^\|-prepare\|([^|]*)\|([^|]+)\|\[premajor\]/.exec(d.expected) || [];
      if (now.isActive && barred && again.whose(stopped) === pid) offer('moves', 0, undefined, barred);
      // So is the one that the replay shows, where the trial had to choose another because Showdown refused it.
      const lines = now.isActive && !far && visible[d.turn] || [], whom = `${side}${'abcd'[now.position]}: ${name}`, mine = lines.findIndex(line => line.startsWith(`|move|${whom}|`));
      const used = lines[mine]?.split('|')[3], [act, move] = mine < 0 ? [] : base.built.inputLog.findLast(line => line.startsWith(`>${side} `) && line.includes(' move '))?.slice(4).split(', ')[now.position]?.split(' ') || [];
      if (act === 'move' && set.moves.includes(used) && !move.startsWith(toID(used))) offer('moves', 0, undefined, used);
      // What a crystal powered can have been a move of the other kind, to which somebody reacts otherwise.
      if (act === 'move' && lines.slice(0, mine).includes(`|-zpower|${whom}`)) for (const { category, moves } of basesFor(set, used)) {
        if (category !== dex.moves.get(move).category) free.push({ step: 0, changes: [{ side, i, field: 'moves', value: moves, choice: moves[0], powered: true }] });
      }
      const pool = () => [...replayMovePool(dex, formatid, dex.species.get(set.species).id)].map(id => dex.moves.get(id)).filter(({ name }) => !set.moves.includes(name));
      // One that struggles has nothing it could choose: what it never showed is barred as well.
      if (now.isActive && [d.expected, ...(visible[d.turn] || []).slice(Math.max(0, d.index))].some(line => /^\|(?:-activate|move)\|[^|]*\|(?:move: )?Struggle(?:\||$)/.test(line) && again.whose(line.split('|')[2]) === pid)) {
        const kinds = new Map();
        for (const { name, category } of [...set.moves.map(m => dex.moves.get(m)), ...pool()]) if (!own.includes(name) && !kinds.has(category === 'Status') && legalSet(validator, { ...set, moves: [...own, name] })) kinds.set(category === 'Status', name);
        const known = [...own.length ? [own] : [], ...own.length < 4 ? [...kinds.values()].map(name => [...own, name]) : []];
        for (const moves of known) offer('moves', 0, moves, 'struggle');
        // What it holds can be what bars them, with no word of it.
        const bars = held.includes(`${pid}:item`) || !items.length ? [] : dex.items.all().filter(item => item.onDisableMove && item.name !== set.item && canHold(validator, set, item));
        for (const { name } of bars) for (const moves of known) free.push({ step: 0, changes: [{ side, i, field: 'item', value: name }, { side, i, field: 'moves', value: moves, choice: 'struggle' }] });
      }
      const hidden = quiet(slot, now);
      if (hidden || read !== undefined) {
        const step = hidden ? 0 : read, chosen = name => (hidden ? name : undefined);
        if (hidden) for (const name of choosable(now, set.moves)) {
          offer('moves', step, undefined, name);
          // A crystal opens even a move that is barred.
          for (const item of !held.includes(`${pid}:item`) && items.length ? crystalsFor(set, name) : []) free.push({ step, late: true, changes: [{ side, i, field: 'item', value: item }, { side, i, field: 'moves', choice: name, powered: true }] });
        }
        if (own.length && guessed.length) {
          // One that left showed what it chose, whoever had its moves read.
          if (hidden && read !== undefined) offer('moves', read, own);
          for (const name of hidden ? own : [own[0]]) offer('moves', step, own, chosen(name));
          if (guessed.length > 1) for (const name of guessed) offer('moves', step, [...own, name], chosen(name));
          bare.push({ step, changes: [{ side, i, field: 'moves', value: own, choice: chosen(own[0]) }] });
        }
        // What it knows itself it can keep another from using (Imprison).
        if (read !== undefined && !hidden && own.length < 4) {
          const theirs = new Set(slots.filter(x => x.side !== side && again.now(x.side, x.i)?.isActive).flatMap(x => base.sets[x.s][x.i].moves));
          for (const { name } of pool()) if (theirs.has(name)) offer('moves', step, [...own, name]);
        }
        // One of each priority, kind and aim comes first. Most others would do the same.
        const kinds = new Set();
        if (own.length < 4) for (const { name, priority, category, target } of pool()) {
          const kind = `${priority} ${category === 'Status'} ${target}`;
          offer('moves', step, [...own, ...hidden ? guessed.slice(0, 3 - own.length) : [], name], chosen(name), kinds.has(kind));
          kinds.add(kind);
        }
        // Of two that would do, something takes the one in the earlier slot (Leppa Berry).
        const [taken, other] = [d.expected, d.actual].map(line => line.split('|').slice(3).find(x => set.moves.includes(x)));
        if (read !== undefined && taken && other && taken !== other) offer('moves', step, set.moves.flatMap(m => (m === taken ? [] : m === other ? [taken, m] : [m])));
        if (read !== undefined) for (const name of set.moves.slice(1)) offer('moves', step, [name, ...set.moves.filter(m => m !== name)]);
        // Something can go by the move in the first slot (Conversion by its type), or by what moves it finds (Assist by a flag).
        const traits = new Set(set.moves.slice(0, 1).flatMap(m => traitsOf(dex.moves.get(m))));
        if (read !== undefined && !hidden && own.length < 4) for (const move of pool()) {
          if (traitsOf(move).every(trait => traits.has(trait))) continue;
          offer('moves', step, [move.name, ...own]);
          for (const trait of traitsOf(move)) traits.add(trait);
        }
      }
      if (!options.sets[s][i].nature) {
        const { plus, minus } = dex.natures.get(set.nature), near = n => (n.plus === plus) * 2 + (n.minus === minus);
        for (const nature of dex.natures.all().filter(n => n.name !== set.nature).sort((a, b) => near(b) - near(a))) offer('nature', asked.get('#nature') ?? Infinity, nature.name);
      }
      // What a move is can go by which of two stats is higher (Tera Blast).
      const ranked = slot.pinned || held.includes(`${pid}:stats`) ? [] : STAT_IDS.filter(stat => asked.has(`#stat:${stat}`));
      if (ranked.length === 2) for (const [first, other] of [ranked, ranked.toReversed()]) for (const patch of tipping(slot, set, first, other)) free.push({ step: asked.get(`#stat:${first}`), changes: [{ side, i, field: 'stats', value: `${other} ${JSON.stringify(patch)}`, patch }] });
      offer('happiness', asked.get('#happiness') ?? Infinity, 255 - (set.happiness ?? 255));
      for (const patch of asked.has('#hpType') ? typed(slot, base, d) : []) {
        if (slot.pinned && patch.evs) continue;
        const value = patch.hpType ?? dex.moves.get(patch.moves.find(name => !set.moves.includes(name))).type;
        free.push({ step: asked.get('#hpType'), changes: [{ side, i, field: 'type', value, patch }] });
      }
    }
    // The guesses of several can stand in the way together.
    if (bare.length > 1 && !held.some(x => x.endsWith(':moves'))) free.push({ step: Math.min(...bare.map(x => x.step)), changes: bare.flatMap(x => x.changes) });
    return free;
  };
  // The investment with this much in one stat, the others paying what the budget lacks.
  const invested = ({ evs }, stat, to) => {
    const next = { ...evs, [stat]: to };
    for (const other of STAT_IDS) if (other !== stat) next[other] -= Math.max(0, Math.min(next[other], STAT_IDS.reduce((sum, stat) => sum + next[stat], -training.budget)));
    return next;
  };
  // The spreads that best put its one stat behind another. A boost can take all there is between the two, and then the IVs have to go as well.
  const tipping = ({ s, i }, set, first, other) => {
    const nature = [...validator.dex.natures.all()].find(({ plus, minus }) => plus === other && minus === first)?.name;
    const patch = { evs: invested({ ...set, evs: { ...set.evs, [first]: 0 } }, other, training.cap), ...(!options.sets[s][i].nature && nature && { nature }) };
    return [patch, ...training.evs ? [{ ...patch, ivs: { ...set.ivs, [first]: training.ivsOf(set, first)[0] } }] : []];
  };
  // The most and the least Speed that it can have.
  const paced = (set, nature) => {
    const model = new Battle({ formatid }), { dex } = model, { baseStats } = dex.species.get(set.species), ways = new Map();
    try {
      for (const top of [true, false]) {
        const patch = { evs: invested(set, 'spe', top ? training.cap : 0), ...training.evs && { ivs: { ...set.ivs, spe: training.ivsOf(set, 'spe').at(top ? -1 : 0) } },
          ...!nature && { nature: dex.natures.all().find(({ plus, minus }) => (top ? plus : minus) === 'spe' && (top ? minus : plus) !== 'spe').name } };
        ways.set(model.statModify(baseStats, { ...set, ...patch, ivs: { spe: training.ivCap, ...set.ivs, ...patch.ivs } }, 'spe'), patch);
      }
    } finally { model.destroy(); }
    return ways;
  };
  // Of its guesses only the one chosen stays, or the next trial could choose another again.
  const justChosen = ({ moves, boxes }, choice) => (boxes?.standIns?.length ? moves.filter(m => m === choice || !boxes.standIns.includes(m)) : undefined);
  // A trial whose next plays first try these choices, by turn, where the replay shows none.
  const choosing = (built, picks = {}) => ({ ...built, picks: Object.entries(picks).reduce((all, [turn, own]) => ({ ...all, [turn]: { ...all[turn], ...own } }), built.picks || {}) });
  // A trial whose next play has these dice, thrown on an earlier turn, come out so.
  const telling = (built, dice) => {
    const { pins } = built, by = value => Object.fromEntries(dice.map(x => [x.i, value(x)]));
    return dice.length && pins ? { ...built, pins: { ...pins, turns: { ...pins.turns, ...by(x => x.turn) }, subs: { ...pins.subs, ...by(x => x.face) } } } : built;
  };
  // The turn before this one on which what this line says of began: what ends or fails to end there.
  const begunAt = (line, before) => {
    const last = starts => visible.slice(0, before).findLastIndex(lines => lines.some(starts));
    // One goes on with a move that it began on the last turn it chose it.
    if (/^\|move\|.*\[from\] ?lockedmove/.test(line)) return last(other => other.startsWith(line.split('|', 4).join('|')) && !/\[from\]/.test(other));
    // One that it tires of ends with a line that does not name it.
    if (/^\|-start\|[^|]*\|confusion\|\[fatigue\]/.test(line)) return last(other => other.startsWith(`|move|${line.split('|')[2]}|`) && !/\[from\]/.test(other));
    if (!/^\|(?:-(?:weather|fieldend|sideend|end|activate|curestatus)|cant)\|/.test(line)) return -1;
    const names = line.split('|').slice(2).map(name => name.replace(/^(?:move|ability|item): /, '')).filter(name => name && !/^(?:none|\[.*|p[12][a-d]?: .*)$/.test(name));
    const starts = other => /^\|-(?:weather|fieldstart|sidestart|start|status)\|/.test(other) && !other.includes('[upkeep]') &&
      (names.length ? names.some(name => other.includes(name)) : line.startsWith('|-weather|') && other.startsWith('|-weather|') && !other.includes('|none'));
    // Both sides can have the same, and what one Pokemon began can end on another (Future Sight).
    const whose = line => line.split('|')[2].replace(/^(p[12])[a-d]/, '$1'), own = starts => last(other => starts(other) && /^p[12]: /.test(whose(line)) && whose(other) === whose(line));
    // Some print one line as they begin and on every turn after it (a trap), and no other.
    const activated = other => /^\|-activate\|/.test(other) && names.some(name => other.includes(name));
    return [starts, activated].flatMap(begins => [own(begins), last(begins)]).find(turn => turn >= 0) ?? -1;
  };
  // The turn on which the one this line is about came in, if that is not long ago.
  const enteredAt = d => {
    const name = `${d.expected}|${d.actual}`.split('|').find(x => /^p[12][a-d]: /.test(x));
    // One that comes back had come in before it left.
    const turn = name && visible.slice(0, leftAt(d) ?? d.turn + 1).findLastIndex(lines => lines.some(line => /^\|(?:switch|drag)\|/.test(line) && line.split('|')[2] === name));
    return turn >= Math.max(0, d.turn - 3) ? turn : undefined;
  };
  // The turn on which the one that comes back here with other HP than it had went out.
  const leftAt = d => {
    const [, kind, who] = d.expected.split('|');
    if (!/^(?:switch|drag)$/.test(kind) || d.expected.split('|', 4).join() !== d.actual.split('|', 4).join()) return;
    const name = who.replace(/^(p[12])[a-d]/, '$1'), slots = {};
    let left;
    for (const [turn, lines] of visible.slice(0, d.turn + 1).entries()) for (const line of turn < d.turn ? lines : lines.slice(0, d.index)) {
      const [, kind, who] = line.split('|');
      if (!/^(?:switch|drag)$/.test(kind)) continue;
      const slot = who.slice(0, 3);
      if (slots[slot] === name) left = turn;
      slots[slot] = who.replace(/^(p[12])[a-d]/, '$1');
    }
    return left;
  };
  // The turn before this one on which the holder of an item that acts here was last there: it can have been given it then.
  const givenAt = d => {
    const [, who] = /^\|[^|]*\|(p[12][a-d]?: [^|]+)\|.*\[from\] item: /.exec(d.expected) || [];
    const turn = who ? visible.slice(0, d.turn).findLastIndex(lines => lines.some(line => line.split('|').includes(who))) : -1;
    return turn < 0 ? undefined : turn;
  };
  // The turn on which one of those named here last got or lost an item in this trial that no line tells of.
  const handedAt = (d, gear) => {
    const names = [...new Set(`${d.expected}|${d.actual}`.split('|').filter(x => /^p[12][a-d]?: /.test(x)).map(x => x.replace(/^(p[12])[a-d]/, '$1')))];
    const turn = gear.slice(0, d.turn).findLastIndex((was, turn) => names.some(name => gear[turn + 1]?.[name] !== was[name] &&
      !visible[turn].some(line => /^\|-(?:end)?item\|/.test(line) && nameIn(line) === name)));
    return turn < 0 ? undefined : turn;
  };
  // The turn on which the one that has no PP left here, or should have none, first used a move.
  const spentAt = d => {
    const line = [d.expected, d.actual].find(line => /^\|cant\|[^|]*\|nopp\||^\|(?:-activate|move)\|[^|]*\|(?:move: )?Struggle(?:\||$)/.test(line)), name = line?.split('|')[2];
    const turn = name ? visible.slice(0, d.turn + 1).findIndex(lines => lines.some(line => line.startsWith(`|move|${name}|`))) : -1;
    return turn < 0 ? undefined : turn;
  };
  // The last turns with a choice that nothing shows, for a move that goes to another target here: one that is made to use its
  // move again aims where it last chose to (Instruct), also where it was made to use another then (Encore).
  const aimedAt = (d, hidden) => {
    const [a, b] = [d.expected, d.actual].map(line => line.split('|'));
    return a[1] === 'move' && a[4] && b[4] && a[4] !== b[4] && a.slice(0, 4).join() === b.slice(0, 4).join() ? hidden.filter(turn => turn < d.turn).slice(-2).reverse() : [];
  };
  // Where there is no preview the first turn can be played again at the earliest.
  const begins = validator.ruleTable.has('teampreview') ? 0 : 1;
  const namesOf = (d, sets) => d.refused.map(pid => { const set = sets[pid[1] - 1][pid.slice(3)]; return `${pid.slice(0, 2)} ${set.name || set.species}`; });
  const nameIn = line => line.split('|')[2].replace(/^(p[12])[a-d]?:/, '$1');
  // The turn on which one whose choice was refused took the moves of another.
  const copiedAt = (d, sets) => {
    const names = namesOf(d, sets), turn = visible.slice(0, d.turn).findLastIndex(lines => lines.some(line => line.startsWith('|-transform|') && names.includes(nameIn(line))));
    return turn < 0 ? undefined : turn;
  };
  // The turn on which one of them began the move it was still going on with on the turn before. It can tire of it without a word.
  const lockedAt = (d, sets) => {
    const names = namesOf(d, sets), line = (visible[d.turn - 1] || []).find(line => /^\|move\|.*\[from\] ?lockedmove/.test(line) && names.includes(nameIn(line))), turn = line ? begunAt(line, d.turn) : -1;
    return turn < 0 ? undefined : turn;
  };
  const cameIn = (name, turn) => Math.max(0, turns.slice(0, turn + 1).findLastIndex(lines => lines.some(line => /^\|(?:switch|drag|replace)\|/.test(line) && line.split('|')[2].replace(/^(p[12])[a-d]/, '$1') === name)));
  // The turn on which one of them came in that had nothing left to choose but to struggle: what it held can have kept it to one move since.
  const drainedAt = (d, sets) => {
    const line = (visible[d.turn] || []).find(line => /^\|move\|[^|]*\|Struggle\|/.test(line) && namesOf(d, sets).includes(nameIn(line)));
    return line && cameIn(nameIn(line), d.turn - 1);
  };
  // The same stats as far as another nature can have them.
  const withNature = (set, slot, nature, d) => {
    const model = new Battle({ formatid });
    try {
      const speed = model.statModify(model.dex.species.get(set.species).baseStats, { ...set, ivs: { spe: set.ivs?.spe ?? training.ivCap } }, 'spe');
      return heldSpread(model, set, 'spe', speed, [nature], training, unread(slot, d)) || { nature };
    } finally { model.destroy(); }
  };
  /** Plays the changes that would do on a line, the best first, until one gets past the goal (`passed`). */
  const attempts = async (base, d, { found, all = [], unasked = [], here }, { kept, goal, depth, aside, passed }) => {
    const made = [], tried = found.slice(0, depth ? 3 : 6), seen = new Set(tried);
    // What a change undoes before this line is mended from there.
    const follow = async ({ trial, moved }) => depth < 2 && passed(await forward(trial, [...kept, ...moved], goal, depth + 1));
    const change = async ({ changes, picks }) => {
      // The next play draws the dice of this turn again. One thrown before then has to be told.
      const earlier = changes.filter(x => x.field === 'die' && x.turn < d.turn);
      if (done() || !earlier.length && changes.every(x => x.side === undefined)) return;
      let sets = base.sets, keep;
      for (const { side, i, field, value: other, choice, patch } of changes) {
        if (side === undefined) continue;
        const slot = slots.find(x => x.side === side && x.i === i), value = other ?? (slot && choice && justChosen(sets[slot.s][i], choice));
        if (value !== undefined && field !== 'aim') sets = replace(sets, slot, field === 'nature' ? withNature(sets[slot.s][i], slot, value, d) : patch || { [field]: value });
        if (field === 'nature') keep = slot;
      }
      const built = telling(choosing(base.built, picks), earlier);
      const trial = await play(sets, { ...base, built }, { hold: true, again: earlier.length > 0 });
      return trial && { trial, sets, keep };
    };
    const whose = ({ changes }) => changes.map(x => `${x.side}${x.i}${x.field}`).join();
    for (const [k, one] of tried.entries()) {
      const { changes, ordered = 0 } = one, { trial, sets, keep } = await change(one) || {};
      if (!trial) continue;
      if (passed(trial)) {
        // The others that would do go aside, for where this one leads nowhere.
        const others = new Map(tried.slice(k + 1).filter(x => whose(x) !== whose(one)).map(x => [whose(x), x]).toReversed());
        aside?.push(...[...others.values()].map(other => async () => (await change(other))?.trial));
        return true;
      }
      // A guess of moves can be what makes a choice impossible with it.
      const stuck = difference(trial).refused?.map(pid => slots.find(x => `${x.side}:${x.i}` === pid)).find(x => x && sets[x.s][x.i].boxes?.standIns?.length);
      const moves = stuck && withoutFillers(sets[stuck.s][stuck.i]);
      if (moves && !done() && passed(await play(replace(sets, stuck, { moves }), base, { hold: true }))) return true;
      made.push({ trial, keep, ordered, moved: changes.filter(x => x.side).map(({ side, i, field }) => `${side}:${i}:${field}`) });
      // One nature that does it is as good as another.
      if (keep && await follow(made.pop())) return true;
      // It can have had a part in an earlier turn. Of the others that would do here, take
      // those that play that turn as well as what they replace.
      const { turn } = trial.score[0] < d.turn ? difference(trial) : d;
      if (turn === d.turn || seen.size >= 9 || !changes.some(x => x.field === 'item' || x.field === 'ability' || x.field === 'moves' && x.value)) continue;
      const then = await turnsAgain(base, visible, turn, turn, channel);
      if (!then) continue;
      // What was chosen here says nothing about that turn.
      const others = [...all, ...unasked].filter(x => !seen.has(x) && whose(x) === whose(one)).slice(0, 150).map(x => ({ ...x, then: then.play(x.changes.map(({ choice, ...x }) => x)) }))
        .filter(x => x.then?.at >= visible[turn].length && (x.at !== undefined || here.play(x.changes)?.at > here.start.at)).sort((a, b) => a.then.off - b.then.off).slice(0, 2);
      work.probes += all.length + unasked.length;
      for (const other of others) { seen.add(other); tried.push(other); }
    }
    for (const step of made.sort((a, b) => b.ordered - a.ordered || (better(a.trial.score, b.trial.score) ? -1 : 1)).slice(0, depth ? 2 : 5)) if (await follow(step)) return true;
    return false;
  };
  /**
   * Another trial that gets past the line this one stops at, or the furthest there is. Asks the
   * simulator which other hidden thing would have printed that line. What the change undoes before
   * it is mended from there in turn. `kept` names the fields that brought it here, which stay, and
   * `aside` gets a play of each other change that would do as well.
   */
  const forward = async (base, kept = [], goal = base.score, depth = 0, aside) => {
    // The replay can stop short of what the trial prints.
    const { expected = '', actual = '', ...at } = difference(base), d = { ...at, expected, actual };
    let far = base;
    const passed = trial => {
      if (trial && better(trial.score, far.score)) far = trial;
      return trial && beyond(trial.score, goal);
    };
    if (base.built.report.complete || done()) return far;
    // Showdown refused a choice, or what was chosen in its place then played: ask which change has it offered.
    const ways = [...d.refused?.length ? new Set([d.turn, copiedAt(d, base.sets), lockedAt(d, base.sets), drainedAt(d, base.sets)]) : []].map(first => async () => {
      const again = first !== undefined && await turnsAgain(base, visible, first, d.turn, channel);
      if (!again) return;
      // The refused slot is the real party member, even if its move
      // was announced under a teammate's name.
      const lines = turns[d.turn] || [], shown = d.refused.map(pid => lines.find(line => /^\|(?:move|cant)\|/.test(line) && again.whose(line.split('|')[2]) === pid) ||
        lines.find(line => line.startsWith(`|switch|${pid.slice(0, 2)}`)) || '');
      const wants = new Map(shown.map((line, k) => { const [, kind, , what, move] = line.split('|'); return [d.refused[k], kind === 'move' ? toID(what) : kind === 'cant' ? toID(move) : '']; }));
      return offering(again, asked => freeInputs(base, { ...d, expected: shown[0], actual: '' }, again, asked, kept), wants);
    });
    const begun = [expected, actual].map(line => begunAt(line, d.turn)).filter(turn => turn >= 0).sort((a, b) => b - a);
    const asks = [leftAt(d) ?? d.turn, spentAt(d), ...begun, enteredAt(d), givenAt(d), handedAt(d, base.built.gear), ...aimedAt(d, base.built.report.hidden)].map(turn => turn && Math.max(turn, begins));
    for (const first of new Set(d.index < 0 ? [] : asks)) ways.push(async () => {
      const again = first !== undefined && await turnsAgain(base, visible, first, d.turn, channel);
      if (!again || again.start.at !== visible.slice(first, d.turn).flat().length + d.index) return;
      const answer = explaining(again, asked => freeInputs(base, d, again, asked, kept, first < d.turn));
      count('turns asked again', answer.plays);
      return { ...answer, here: again };
    });
    // Where what would do on this turn leads nowhere, something can have been different before it.
    for (const ask of ways) {
      const answer = !done() && await ask();
      if (!answer) continue;
      work.probes += answer.plays;
      if (answer.found.length && await attempts(base, d, answer, { kept, goal, depth, aside, passed })) break;
    }
    return far;
  };
  /** Goes on from a held trial as far as items, abilities, moves, choices and dice lead. */
  const settle = async (trial, kept = [], end) => {
    const reached = () => trial.built.report.complete || end && !beyond([end.turn, end.index], trial.score), aside = [];
    let best = trial;
    for (let again = 0; ; again++) {
      while (!reached() && !done()) {
        const next = await forward(trial, kept, undefined, 0, aside);
        if (!next || !beyond(next.score, trial.score)) break;
        trial = next;
      }
      if (better(trial.score, best.score)) best = trial;
      if (reached() || done() || again > 4) return best;
      // An earlier line can have had another cause than the one taken there.
      let other;
      while (!other && aside.length && !done()) other = await aside.pop()();
      if (!other) return best;
      trial = other;
    }
  };
  /**
   * The spreads behind every hit and order up to where a held trial got, and the first trials with
   * them that are not held. Gives the furthest of those.
   */
  const solve = async start => {
    const model = new Battle({ formatid });
    // How many are off, and of as many by how much: one change can be half of what a hit lacks.
    const amiss = ({ unfit, unpaced }) => unfit + unpaced, farOff = patches => amiss(patches) + Math.min(patches.short, 9) / 10;
    const wrongIn = patches => patches.wrong.map(({ whole, ...x }) => JSON.stringify(whole ? `${whole.side}:${whole.i}` : x));
    const toldBy = patches => amiss(patches) && [Math.round(patches.short * 5), ...wrongIn(patches)].join();
    const endOf = trial => (trial.built.report.complete ? { turn: turns.length - 1, index: turns.at(-1).length } : difference(trial));
    const read = (trial, end) => readHits(trial, slots, turns, channel, end, halves, visible);
    // Showdown can ask for a nature itself: those under which that turn still prints what it did.
    const tastes = new Map(), told = new Set();
    const taste = async (trial, tasted) => {
      for (const { slot, turn } of tasted) {
        const { side, i, s } = slot, set = trial.sets[s][i], key = `${side}${i}|${turn}|${set.item}|${set.ability}`;
        if (slot.pinned || options.sets[s][i].nature || told.has(key)) continue;
        told.add(key);
        const again = await turnsAgain(trial, visible, turn, turn, channel);
        if (!again) continue;
        const names = validator.dex.natures.all().map(nature => nature.name).filter(value => (!tastes.has(slot) || tastes.get(slot).has(value)) && again.play([{ side, i, field: 'nature', value }])?.at >= again.start.at);
        work.probes += 25;
        if (names.length) tastes.set(slot, new Set(names));
      }
    };
    // The least change first, then spreads from anywhere.
    const fit = (read, sets, ways = [[true, 1], [false, 1], [false, 98], [false, 195]], gear, leads) => {
      // A maximum the replay prints is known.
      const maxima = new Map(slots.filter(slot => slot.max && fullHp(sets[slot.s][slot.i]) === slot.max).map(slot => [slot, sets[slot.s][slot.i].evs.hp]));
      let patches;
      for (const [near, seed] of ways) {
        const other = fitHits(model, read.hits, sets, { training, near, seed, maxima, gear, tastes, leads, fixed: slot => Boolean(options.sets[slot.s][slot.i].nature),
          ranks: read.ranks, paces: read.paces, chains: read.chains, splits: read.splits });
        if (!patches || farOff(other) < farOff(patches)) patches = other;
        // Where no seed can leave fewer, the others need not be asked.
        if (!amiss(patches) || other.fewest && other.unfit <= other.fewest && !other.unpaced) break;
      }
      return patches;
    };
    // The IVs behind the power of these hits, each as they are or the other way round where the type goes by neither.
    const powers = (hits, set) => {
      const ivs = Object.fromEntries(STAT_IDS.map(stat => [stat, set.ivs?.[stat] ?? training.ivCap])), powerOf = ivs => validator.dex.getHiddenPower(ivs), now = powerOf(ivs), ways = new Map();
      for (let mask = 1; mask < 64; mask++) {
        const other = Object.fromEntries(STAT_IDS.map((stat, k) => [stat, mask >> k & 1 ? ivs[stat] ^ 2 : ivs[stat]])), { type, power } = powerOf(other);
        if (type === now.type && power !== now.power && !ways.has(power)) ways.set(power, other);
      }
      return [...ways].map(([power, ivs]) => ({ patch: { ivs }, by: new Map(hits.map(hit => [hit.key, power / now.power])) }));
    };
    // Where no spreads explain it all, one hidden thing more is other than guessed. Showdown says
    // which would change those hits or Speeds. The one that leaves the least unexplained in the
    // whole battle goes on. One that prints something as well may do so for a second wrong guess.
    const otherwise = async (trial, hits, patches, end) => {
      const wholes = patches.wrong.filter(x => x.whole).map(x => x.whole);
      const itsHP = ({ side, name }, line) => { const [, kind, who] = line.split('|'); return /^-(?:heal|damage)$/.test(kind) && identSide(who) === side && identName(who) === name; };
      const changing = whole => turns.flatMap((lines, turn) => (lines.some(line => itsHP(whole, line)) ? [turn] : []));
      const places = [...new Set([...patches.wrong.filter(x => x.turn >= 0).map(x => x.turn), ...wholes.flatMap(changing)])].filter(turn => turn >= 0 && turn <= end.turn).slice(0, 4);
      const found = [], parting = [], made = [];
      // Weighs what else could be behind these from the turn itself, from a few turns before it, or from when those they are
      // about came in: what an ability once did can last for as long as its holder stays (Unburden).
      const weighed = async back => {
        for (const turn of places) {
          const those = patches.wrong.filter(x => x.turn === turn), names = new Set(those.flatMap(x => x.order || hits.hits.filter(hit => hit.key === `${turn}|${x.index}`)
            .flatMap(hit => [hit.source, hit.target]).filter(Boolean).map(({ side, name }) => `${side}: ${name}`)));
          const entered = back ? Math.max(begins, Math.min(...[...names].map(name => cameIn(name, turn)))) : turn, first = back > 1 ? entered : Math.max(entered, turn - 3);
          if (back && !(first < (back > 1 ? turn - 3 : turn))) continue;
          const again = await turnsAgain(trial, visible, first, turn, channel), from = turns.slice(first, turn).flat().length;
          if (!again) continue;
          const wrong = [...those.map(({ order, ...x }) => (order ? { pair: order, from } : { ...x, index: x.index + from })), ...wholes.map(whole => ({ lines: turns.slice(first, turn + 1).flat().map(line => itsHP(whole, line)) }))];
          const asks = asked => freeInputs(trial, { turn, index: again.wanted.length, expected: '', actual: '' }, again, asked, [], false);
          // One of them can have been given the ability of another since.
          const them = [...names].map(again.whose).filter(Boolean), givers = new Set(back ? them.map(again.giver) : []);
          const involved = ({ changes }) => !back || changes.some(({ side, i, field }) => them.includes(`${side}:${i}`) || field === 'ability' && givers.has(`${side}:${i}`));
          found.push(...weighing(again, asked => asks(asked).filter(involved), wrong).map(x => (x.changes[0].field === 'type' ? { ...x, helps: 2 * x.helps } : x)));
        }
      };
      await weighed(0);
      // What it is guessed to have can tie its IVs: a move by its type, an ability by the event it comes from.
      const about = new Set(patches.wrong.flatMap(({ turn, index, whole }) => (whole ? [whole] : hits.hits.filter(hit => hit.key === `${turn}|${index}`)
        .flatMap(hit => [hit.target, hit.raises?.slot, hit.against?.slot, hit.given?.slot]))).filter(Boolean));
      for (const slot of about) {
        const { dex } = validator, { side, i, s, abilities } = slot, set = trial.sets[s][i], own = training.settled?.(set) ?? set;
        // Of a pinned one only what it has invested is settled.
        const offer = (field, patch, helps, parts = false, said) => { if (!slot.pinned || !patch.evs) found.push({ changes: [{ side, i, field, value: patch[field], patch }], helps, parts, said }); };
        if (training.evs) {
          const moves = withoutFillers(set), free = set => STAT_IDS.reduce((n, stat) => n + training.ivsOf(set, stat, true).length, 0);
          const bare = { ivs: undefined, hpType: undefined }, looser = patch => free({ ...own, ...patch, hpType: undefined }) > free(own);
          if (moves && looser({ moves })) offer('moves', { ...bare, moves }, 3);
          for (const ability of abilities) if (ability !== set.ability && looser({ ability })) offer('ability', { ...bare, ability }, 2);
        }
        // What only shows in how hard some hits were goes to the fit, with how much harder it makes them.
        const mine = hits.hits.filter(hit => hit.source === slot), tuned = mine.filter(hit => hit.tuned), powered = mine.filter(hit => hit.powered), behind = [];
        if (training.evs && tuned.length) behind.push(['ivs', powers(tuned, own)]);
        const fond = mine.filter(hit => hit.fond);
        if (fond.length) {
          const powerOf = ({ fond }, happiness) => fond.basePowerCallback?.({ happiness }) || 1, ways = new Map();
          for (let happiness = 255; happiness >= 0; happiness--) {
            const by = fond.map(hit => powerOf(hit, happiness) / powerOf(hit, own.happiness ?? 255));
            if (by.some(times => times !== 1) && !ways.has(by.join())) ways.set(by.join(), { patch: { happiness }, by: new Map(fond.map((hit, k) => [hit.key, by[k]])) });
          }
          behind.push(['happiness', [...ways.values()]]);
        }
        // The move that a crystal powered. The same crystal then goes to that move.
        const goingTo = move => trial.built.inputLog.flatMap((line, k) => { const other = line.startsWith(`>${side} `) && line.replace(/move \S+ zmove/, `move ${toID(move)} zmove`); return other && other !== line ? [[k, other]] : []; });
        for (const { powered: { name, category, basePower } } of new Map(powered.map(hit => [hit.powered.name, hit])).values()) {
          const ways = Map.groupBy(basesFor(set, name), base => base.category === category);
          behind.push(['moves', (ways.get(true) || []).filter(({ power }) => power !== basePower).map(({ power, moves }) => ({ patch: { moves }, by: new Map(powered.filter(hit => hit.powered.name === name).map(hit => [hit.key, power / basePower])) }))]);
          // One of the other kind goes by other stats, which takes another reading.
          for (const { moves } of ways.get(false) || []) offer('moves', { moves }, 3, false, goingTo(moves[0]));
        }
        for (const [field, gear] of behind) {
          const best = gear.length && fit(hits, trial.sets, [[true, 1], [false, 1]], new Map([[slot, gear]])).find(x => x.slot === slot)?.worn;
          if (best) offer(field, best.patch, 3, false, field === 'moves' ? goingTo(best.patch.moves[0]) : undefined);
        }
        for (const patch of typed(slot, trial, end)) offer(patch.moves ? 'moves' : 'hpType', patch, 1);
        // Another of its moves can print the same (a Z-Move of that type), and one that goes by the
        // higher of two stats (Tera Blast) can have gone by the other one.
        for (const patch of alternateBases(set)) offer('moves', patch, 1, true);
        for (const { first, others: [other, ...rest] } of hits.ranks.filter(rank => rank.decides && rank.slot === slot)) {
          if (!rest.length) for (const patch of tipping(slot, set, first.stat, other.stat)) offer('evs', patch, 1);
        }
      }
      // What some hits take goes by HP: which way is for Showdown to say, at the least and the most it can have, and one between.
      for (const slot of new Set(patches.wrong.flatMap(({ turn, index }) => hits.hits.filter(hit => hit.key === `${turn}|${index}`).flatMap(hit => [...hit.asks || [], ...hit.minds || []])))) {
        if (slot.pinned) continue;
        const wholes = patches.wholes(slot);
        for (const patch of [...new Set([0, wholes.length - 1, wholes.length >> 1])].flatMap(k => wholes[k] || [])) found.push({ changes: [{ side: slot.side, i: slot.i, field: 'evs', value: patch.evs, patch }], helps: 1, parts: false });
      }
      // Another type comes with IVs that give it another power.
      const consider = async (trial, end, typed) => {
        let other = await read(trial, end), patches = fit(other, trial.sets, [[true, 1]]);
        const tuned = typed && amiss(patches) ? other.hits.filter(hit => hit.tuned && hit.source === typed) : [];
        if (tuned.length) {
          const { s, i } = typed, set = trial.sets[s][i], gear = powers(tuned, training.settled?.(set) ?? set);
          const best = fit(other, trial.sets, [[true, 1], [false, 1]], new Map([[typed, gear]])).find(x => x.slot === typed)?.worn;
          if (best) {
            trial = { sets: replace(trial.sets, typed, best.patch), built: { ...trial.built, inputLog: withEquipment(trial, [typed], best.patch).built.inputLog } };
            other = await read(trial, end);
            patches = fit(other, trial.sets, [[true, 1]]);
          }
        }
        made.push({ sets: trial.sets, patches, trial: trial.score && trial, likely: farOff(patches) });
        return !amiss(patches);
      };
      // Of those that do the same here the third is no likelier to go with all else than the second.
      const alike = new Map(), nth = x => { const n = alike.get(x.does) || 0; if (x.does) alike.set(x.does, n + 1); return n; }, tried = new Set();
      for (const back of [0, 1, 2]) {
        if (back) await weighed(back);
        for (const { changes, helps, parts, picks, chance, said = [] } of found.splice(0).sort((a, b) => a.parts - b.parts || b.helps - a.helps).filter(x => nth(x) < 3).slice(0, 32)) {
          const key = JSON.stringify(changes);
          if (done() || tried.has(key)) continue;
          tried.add(key);
          let { sets } = trial, again = trial;
          const dice = changes.filter(x => x.field === 'die');
          for (const { side, i, field, value, choice, patch } of changes) {
            if (side === undefined) continue;
            const slot = slots.find(x => x.side === side && x.i === i), other = patch || { [field]: value ?? (slot && choice && justChosen(sets[slot.s][i], choice)) };
            if (!patch && other[field] === undefined) continue;
            sets = replace(sets, slot, other);
            again = withEquipment(again, [slot], other);
          }
          if (dice.length) {
            const played = helps && await play(sets, { ...trial, built: telling(trial.built, dice) }, { hold: true, again: true });
            if (played && !beyond([end.turn, end.index], played.score) && await consider(played, end)) return made;
            continue;
          }
          // It goes on as it did until the die falls right, which is then the next to be asked about.
          if (chance) {
            parting.push({ sets, kept: [], chance, likely: farOff(patches) + 0.3 });
            continue;
          }
          // The next play makes the same choice again.
          const inputLog = again.built.inputLog.slice();
          for (const [i, command] of said) inputLog[i] = command;
          again = { sets, built: { ...choosing(trial.built, picks), inputLog, held: true }, ...said.length && { score: trial.score } };
          const parted = parts || partsAt((await read(again, end)).log, visible, channel, end.turn);
          if (parted && (parts || parted.turn < end.turn || parted.index < end.index)) {
            // It hides what comes after it, so a second change has to go with it.
            if (helps) parting.push({ sets, at: parts ? -1 : parted.turn, from: { ...trial, built: { ...choosing(trial.built, picks), said } }, kept: changes.map(({ side, i, field }) => `${side}:${i}:${field}`), likely: farOff(patches) + 0.5 });
          } else if (await consider(again, end, training.evs && changes.some(x => x.patch?.moves || x.patch?.hpType) && slots.find(x => x.side === changes[0].side && x.i === changes[0].i))) return made;
        }
      }
      // The later such a line the more of the replay agrees with it.
      return [...made, ...parting.filter(x => x.chance), ...parting.filter(x => !x.chance).sort((a, b) => b.at - a.at).slice(0, 6)];
    };
    // Another hidden choice (party order or Z-Move base) can change
    // either the spread fit itself or the rolls that remain after it.
    async function* alternatives(trial) {
      for (const picks of trial.built.report.alike || []) {
        if (done()) return;
        const again = await play(trial.sets, { ...trial, built: choosing(trial.built, picks) }, { hold: true, again: true });
        if (again && !beyond(trial.score, again.score)) yield again;
      }
    }
    let real, trial = start;
    try {
      for (let round = 0; round < 6 && !done(); round++) {
        const end = endOf(trial);
        const reading = async trial => { const hits = await read(trial, end); await taste(trial, hits.tasted); return { trial, hits, patches: fit(hits, trial.sets) }; };
        let now = await reading(trial), least = now, astray = 0;
        if (now.patches.unfit) for await (const again of alternatives(trial)) {
          const next = await reading(again);
          if (farOff(next.patches) < farOff(least.patches)) least = now = next;
          if (!now.patches.unfit) break;
        }
        const open = [], met = new Set([toldBy(now.patches)]);
        for (let more = 0; more < 6 && amiss(now.patches) && !done(); more++) {
          for (const other of await otherwise(now.trial, now.hits, now.patches, end)) open.push({ from: now.trial, than: now.patches, ...other });
          open.sort((a, b) => a.likely - b.likely);
          now = null;
          while (!now && open.length && !done()) {
            const { sets, trial, from, than, kept, chance, patches } = open.shift(), seen = patches => { const told = toldBy(patches), was = met.has(told); met.add(told); return was; };
            // One that mends this and undoes that can need a second change to go with it. One that leaves every order as wrong
            // as it was cannot, while another amount is a start for a hit.
            const idle = () => { const wrong = new Set(wrongIn(patches)); return than.wrong.every(x => x.order) && farOff(patches) > farOff(than) - 0.02 && wrongIn(than).every(x => wrong.has(x)); };
            if (patches && (seen(patches) || idle() || farOff(patches) > farOff(least.patches) - 0.02 && ++astray > 2)) continue;
            const first = trial || await play(sets, from, { hold: true, again: !kept }), again = kept && first ? await settle(first, kept, end) : first;
            if (!again || kept ? !again || beyond([end.turn, end.index], again.score) : better(from.score, again.score)) continue;
            const read = await reading(again);
            if (!kept || !seen(read.patches) || chance) now = read;
          }
          if (!now) break;
          if (farOff(now.patches) < farOff(least.patches)) least = now;
        }
        const { hits, patches } = least;
        trial = least.trial;
        count('held trials solved');
        const rolled = ({ trial, hits, patches }) => {
          const { pins, dice } = trial.built, sets = patches.reduce((sets, { slot, patch }) => replace(sets, slot, patch), trial.sets);
          let stop = null;
          return { trial, sets, rolls: pins && rollsFor(model, hits, dice, sets, trial.sets, training, at => { stop = at; }), stop };
        };
        let { sets, rolls } = rolled(least);
        const other = reading => { const next = !rolls && !amiss(reading.patches) && rolled(reading); if (next?.rolls) ({ trial, sets, rolls } = next); };
        // Every line can fit by itself where no rolls lead through them all. Other spreads near by that fit as well can have some.
        const torn = trial.built.pins && !amiss(patches);
        const leads = patches => rolled({ trial, hits, patches }).stop;
        for (const way of torn ? [[true, 1], [false, 1]] : []) if (!rolls) other({ trial, hits, patches: fit(hits, trial.sets, [way], undefined, leads) });
        if (torn && !rolls) for await (const again of alternatives(trial)) {
          other(await reading(again));
          if (rolls) break;
        }
        const { pins } = trial.built, from = rolls ? { ...trial, built: { ...trial.built, pins: withRolls(pins, rolls) } } : trial;
        const played = await play(sets, from, { again: true });
        const won = played && (!real || better(played.score, real.score));
        if (won) real = played;
        if (real?.built.report.complete || done()) break;
        // What each hit does at those spreads. They can lead past a line that goes by which of two has more HP,
        // or bring one that only a hit that strong does (a Focus Sash).
        const again = await play(sets, trial, { hold: true, again: true });
        if (!again || !won && round) break;
        trial = beyond(again.score, trial.score) || beyond(trial.score, again.score) ? await settle(again) : again;
      }
      return real || await play(start.sets, start, { again: true });
    } finally { model.destroy(); }
  };
  return { settle, solve };
}
