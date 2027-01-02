/**
 * What a turn would have printed with one hidden thing changed.
 *
 * A trial stops where the simulator prints another line than the replay. Play just
 * that turn again from the trial's own state, with its choices and dice, once for each
 * change worth asking about, and see how far the replay's lines go then. Showdown
 * answers, so no effect needs a rule here for how it works.
 *
 * Which changes are worth asking about, Showdown says as well: those of what it read
 * before that line. The earlier turns are not played again and the change may disturb
 * them, so an answer only orders the trials to come. It never rules anything out.
 */
import { createRequire } from 'module';
import { battleLines } from '../protocol.mjs';
import { SOFT_PRETURN, sameButHp } from '../reconstruct.mjs';
import { printAsBefore } from '../historical-printing.mjs';
import { beforeStart, holdAgain, holdTo } from '../hold.mjs';
import { install } from '../rng-control.mjs';
import { installClosedLookups, rosterIndexOf } from './equipment.mjs';

const { Battle, BattleStream, Dex } = createRequire(import.meta.url)('pokemon-showdown');
const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');

// With how much HP it comes back is no matter of its spread, but for what `holdTo` already allows.
const agrees = (want, got) => want === got || !/^\|(?:switch|drag)\|/.test(want) && sameButHp(want, got);

/** How far these lines follow the replay's: up to a line that differs in more than HP. */
export function follows(lines, wanted) {
  let at = 0;
  while (at < wanted.length && at < lines.length && agrees(wanted[at], lines[at])) at++;
  return { at, line: lines[at] };
}

// These lines as the replay has them: without those it does not show, and with those they leave out.
function alongside(lines, wanted) {
  const bare = line => line.split('|', 4).join('|'), same = (one, other) => one === other || sameButHp(one, other) || one.startsWith('|move|') && bare(one) === bare(other);
  const out = Object.assign([], { strays: 0 });
  for (const line of lines) {
    const ahead = wanted.slice(out.length, out.length + 8), at = ahead.findIndex(x => same(x, line));
    out.strays += Math.abs(at);
    if (at >= 0) out.push(...ahead.slice(0, at), line);
  }
  return out;
}

// What a die stood for: a chance that is another one now still comes out the same way.
const chance = /\|chance\|([\d.]+)\|(\d+)/, bare = key => key.replace(chance, '|chance|');

// Every die goes by the turn and by what throws it. A change can add or drop one, so a play with
// a change finds its dice by that and not by their number. `die` gets the outcomes to choose from
// where none was thrown before: the likely one, and what else it could have been. One that takes an
// entry of a list goes by its place there, and `die` gets the list.
function overDice(battle, die) {
  const { random, randomChance, sample } = battle, { prng } = battle, { shuffle } = prng;
  const by = (...what) => [battle.turn, ...what, battle.activeMove?.id, battle.activePokemon?.fullname, battle.effect?.id].join('|');
  battle.random = (m, n) => {
    const [low, end] = n === undefined ? [0, m] : [m, n];
    return die(by('random', m, n), () => random.call(battle, m, n), m === undefined ? [0.5, 0] : [(low + end) >> 1, low]);
  };
  battle.randomChance = (n, d) => die(by('chance', n, d), () => randomChance.call(battle, n, d), n >= d ? [true] : n <= 0 ? [false] : n * 2 >= d ? [true, false] : [false, true]);
  battle.sample = items => items[die(by('sample', items.length), () => items.indexOf(sample.call(battle, items)), [...new Set([0, items.length - 1, items.length >> 1, items.length * 3 >> 2])], items)];
  prng.shuffle = (list, start = 0, end = list.length) => {
    const was = list.slice(start, end), same = was.map((_, i) => i);
    const order = die(by('shuffle', was.length), () => { shuffle.call(prng, list, start, end); return list.slice(start, end).map(x => was.indexOf(x)); }, [same, same.toReversed()]);
    order.forEach((from, i) => { list[start + i] = was[from]; });
  };
}

// Plays these commands and hands `die` each throw: by what threw it, the number of its first draw, and what its draws
// gave. What `die` answers takes the place of that. `sorted` gets each list put in order, with the ties drawn for it.
// Gives the log.
async function throughout(commands, teams, hold, die, sorted) {
  const stream = new BattleStream({ keepAlive: true }), drain = (async () => { for await (const chunk of stream) void chunk; })();
  let by = 0, held = !hold, ties, among;
  try {
    for (const command of commands) {
      by = stream.battle?.turn || 0;
      const [, side] = /^>player (p[12]) /.exec(command) || [], team = side && teams?.[side[1] - 1];
      await stream.write(team ? `>player ${side} ${JSON.stringify({ ...JSON.parse(command.slice(11)), team })}` : command);
      const { battle } = stream;
      if (!battle || battle.ended) { if (battle) break; continue; }
      if (!battle.__rng) {
        const engine = install(battle);
        engine.trace ??= [];
        overDice(battle, (key, throwIt) => {
          const i = engine.draws, thrown = engine.trace.length, value = throwIt(), rows = engine.trace.slice(thrown), draws = rows.map(row => row.value);
          if (draws.some(x => !Number.isInteger(x))) return value;
          const row = { key, i, by, value, draws, rows, ...key.includes('|shuffle|') && among };
          if (row.was) ties?.push(row);
          return die(row) ?? value;
        });
        const { prng } = battle, { shuffle } = prng;
        prng.shuffle = (list, start = 0, end = list.length) => { among = { from: start, was: list.slice(start, end) }; shuffle(list, start, end); };
      }
      if (held) continue;
      held = true;
      beforeStart(battle, () => {
        hold(battle);
        const { speedSort } = battle;
        battle.speedSort = function (list, ...rest) {
          ties = [];
          try { speedSort.call(this, list, ...rest); for (const tie of ties) sorted(tie, list); } finally { ties = null; }
        };
      });
    }
    return stream.battle.log.slice();
  } finally { stream.destroy(); await drain; }
}

// The draws with which Showdown puts these in that order.
const drawsFor = (was, order) => {
  const list = was.slice();
  return order.slice(0, -1).map((x, k) => { const at = list.indexOf(x, k); [list[k], list[at]] = [list[at], list[k]]; return at; });
};

const thrownIn = new WeakMap();
/** The pins with which other teams throw the dice of this trial. */
export const sameDice = async (...trial) => (await playedAgain(...trial)).pins;
/**
 * This trial with other teams: the `pins` of its dice, and the `log`. A die goes by the turn and by
 * what throws it: another Speed or another item can add one or leave one out, and all after it then have
 * other numbers. Of two as fast as one another the first is the one the replay shows first. What was
 * `said` in place of a command, by its number, can change that as well.
 */
export async function playedAgain({ built }, teams, turns, channel, held) {
  const { inputLog, pins } = built, hold = battle => holdAgain(battle, turns, channel), holding = held ? hold : battle => holdAgain(battle, turns, channel, true);
  if (!thrownIn.has(inputLog)) {
    const rows = [];
    await throughout(inputLog, null, built.held && hold, ({ key, i, draws, from, rows: [{ from: a, to: b } = {}] }) => { rows.push({ key, i, draws, from, low: b < 0 ? 0 : a, end: b < 0 ? a : b }); }, () => {});
    thrownIn.set(inputLog, rows);
  }
  const known = new Map(), loose = new Map();
  for (const row of thrownIn.get(inputLog)) {
    // Nobody chose how hard a hit is where the battle was held to the HP it left. It still has its place among the others.
    const told = pins.subs[row.i], own = told >= row.low && told < row.end, open = built.held && !own && row.end - row.low === 16;
    const draws = row.from === undefined && own ? [told] : row.draws.map(x => x - (row.from || 0)), [, n] = chance.exec(row.key) || [], entry = { value: n ? draws[0] < n : draws, open, used: false };
    for (const [map, key] of [[known, row.key], [loose, bare(row.key)]]) map.set(key, [...map.get(key) || [], entry]);
  }
  const next = key => [known.get(key), loose.get(bare(key))].map(list => list?.find(x => !x.used)).find(Boolean);
  const subs = {}, marks = {}, tell = (i, by, draws, wanted) => wanted.forEach((x, k) => { delete subs[i + k]; if (x !== draws[k]) { subs[i + k] = x; marks[i + k] = by; } });
  const commands = inputLog.slice();
  for (const [i, command] of built.said || []) commands[i] = command;
  const log = await throughout(commands.filter(line => !line.startsWith('>rng ')), teams, holding, ({ key, i, by, value, draws, was, from = 0 }) => {
    const entry = next(key);
    if (!entry) return;
    entry.used = true;
    if (entry.open) return;
    const [, , of] = chance.exec(key) || [];
    if (of) { if (entry.value !== value) tell(i, by, draws, [entry.value ? 0 : of - 1]); return entry.value; }
    tell(i, by, draws, entry.value.map(x => x + from));
    if (!was) return entry.value[0];
    const places = was.map((_, k) => k);
    entry.value.forEach((at, k) => { [places[k], places[at]] = [places[at], places[k]]; });
    return places;
  }, ({ i, by, was, from, draws }, list) => tell(i, by, draws, drawsFor(was, was.toSorted((a, b) => list.indexOf(a) - list.indexOf(b))).map(x => x + from)));
  return { pins: { ...pins, subs, turns: marks }, log };
}

const swapped = (battle, mon, field, value) => {
  const id = battle.toID(value);
  // Some rules read what a team started with.
  if (/^(?:item|ability|moves)$/.test(field)) mon.set = { ...mon.set, [field]: value };
  if (field === 'item') Object.assign(mon, { item: id, itemState: battle.initEffectState({ id, target: mon }) });
  else if (field === 'ability' || field === 'copied') Object.assign(mon, { ability: id, abilityState: battle.initEffectState({ id, target: mon }) }, field === 'ability' && { baseAbility: id });
  else if (field === 'moves') {
    // Showdown builds the slots itself. Those it had keep what they have used.
    const { baseMoveSlots } = new mon.constructor({ ...mon.set, moves: value }, mon.side);
    const slots = baseMoveSlots.map(slot => mon.baseMoveSlots.find(old => old.id === slot.id) || slot);
    if (!mon.transformed) mon.moveSlots = slots.slice();
    mon.baseMoveSlots = slots;
  } else if (field === 'type') {
    // One that transformed can have kept its own.
    if (!mon.transformed || mon.hpType === mon.baseHpType) mon.hpType = value;
    mon.baseHpType = value;
  } else if (field === 'spe') {
    mon.baseStoredStats.spe = value;
    if (!mon.transformed) mon.storedStats.spe = value;
    mon.speed = mon.getActionSpeed();
  } else if (field === 'stats') {
    mon.set = { ...mon.set, ...value, ivs: { ...mon.set.ivs, ...value.ivs } };
    const { hp, ...stats } = battle.spreadModify(mon.baseSpecies.baseStats, mon.set);
    for (const stored of mon.transformed ? [mon.baseStoredStats] : [mon.baseStoredStats, mon.storedStats]) Object.assign(stored, stats);
  } else {
    mon.set = { ...mon.set, [field]: value };
    if (field === 'happiness') mon.happiness = value;
    if (field === 'name') Object.assign(mon, { name: value, fullname: `${mon.side.id}: ${value}` });
  }
};

// What Showdown reads of each Pokemon's hidden set goes to `ask`: the events it looks for among its
// ability and its item, those it asks for by name, and its moves, nature, happiness, the type its IVs give and the stats that decide what a move is.
function overReads(battle, places, ask) {
  const lookups = installClosedLookups(battle, ask);
  for (const mon of places.keys()) {
    const pid = places.get(mon), { getNature, getStat } = mon;
    lookups.hookMon(mon, pid);
    for (const field of ['moveSlots', 'happiness', 'hpType']) {
      let value = mon[field];
      Object.defineProperty(mon, field, { configurable: true, enumerable: true, set(v) { value = v; },
        get() { if (field !== 'moveSlots' || battle.event?.id) ask(pid, `#${field}`); return value; } });
    }
    mon.getNature = function () { ask(pid, '#nature'); return getNature.call(this); };
    mon.getStat = function (stat, ...args) { if (battle.event?.id === 'ModifyMove') ask(pid, `#stat:${stat}`); return getStat.call(this, stat, ...args); };
  }
}

const DIVERGED = Symbol('diverged');

// What a choice of a move can come with, by the line that shows it.
const WITH_MOVE = [[/^\|-terastallize\|/, ' terastallize'], [/^\|-mega\|/, ' mega'], [/^\|-burst\|/, ' ultra'], [/^\|-zpower\|/, ' zmove'], [/^\|-start\|[^|]*\|(?:Dyna|Giganta)max/, ' dynamax']];

/**
 * The turns `first` to `last` of a trial, ready to be played again, or null where they cannot be.
 * `asked` holds what Showdown read of each Pokemon's hidden set up to the line `at` where they part
 * from the replay's: `{ pid, event, step }`, the step being the action during which it did.
 * The lines `after` them show moves that have to be open to their users then.
 */
export async function turnsAgain(trial, turns, first, last, channel) {
  const wanted = turns.slice(first, last + 1).flat(), after = turns[last + 1] || [];
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  const told = (log, from) => battleLines(extractChannelMessages(log.slice(from).join('\n'), [channel])[channel])
    .filter(line => first || !SOFT_PRETURN.has(line.split('|')[1]));
  const thrown = new Map(), dice = [], asked = [], commands = [], given = [], steps = [];
  const rosterOf = battle => new Map(battle.sides.flatMap(side => side.pokemon.map(mon => [mon, `${side.id}:${rosterIndexOf(mon)}`])));
  // Whom a name in the lines stands for.
  const names = new Map(), whose = ident => names.get(ident?.replace(/^(p[12])[a-d]?: /, '$1: '));
  // One that transformed has the ability and the moves of the one it copied, and can have its type of a move, so what was read of it says something of that one too.
  const copied = mon => (mon?.transformed ? whose(mon.battle.log.findLast(line => line.startsWith(`|-transform|${mon}|`))?.split('|')[3]) : undefined);
  // So has one that was given another's (Skill Swap, Trace), which can be the same as its own: from whom, by who has it or just had it then.
  const givers = new Map(), overGifts = party => {
    const had = new Map([...party].map(([mon, pid]) => [pid, [mon.ability]]));
    for (const [mon, pid] of party) {
      Object.defineProperty(mon, 'ability', { configurable: true, enumerable: true, get: () => had.get(pid)[0], set(id) {
        const from = mon.battle.activeMove && [...had].find(([other, abilities]) => other !== pid && abilities.includes(id))?.[0];
        if (from) givers.set(pid, from);
        had.set(pid, [id, had.get(pid)[0]]);
      } });
    }
  };
  const forBoth = (party, ask) => {
    const mons = new Map([...party].map(([mon, pid]) => [pid, mon]));
    return (pid, event) => { ask(pid, event); const other = /^(?!#)|^#(?:ability|hpType|moveSlots)/.test(event) && (copied(mons.get(pid)) || !/^#(?:hpType|moveSlots)/.test(event) && givers.get(pid)); if (other) ask(other, event); };
  };
  // The turn whose choices are being carried out: a new one can throw a die of its own as it begins.
  let from = 0, by = 0, quiet = false, parted = false, held = !trial.built.held;
  const start = { at: 0, line: undefined };
  // The state before each action, so that a change can start where it first matters.
  const step = battle => {
    const engine = battle.__rng;
    quiet = true;
    delete battle.__rng;
    try {
      const { id, customRules } = battle.format;
      steps.push({ places: [...rosterOf(battle).values()], used: new Map([...thrown].map(([key, values]) => [key, values.length])), commands: commands.length,
        // Showdown writes the move behind a waiting switch down by a name that it does not read back.
        state: JSON.parse(JSON.stringify({ ...battle.toJSON(), ...(customRules && { formatid: `${id}@@@${customRules.join()}` }) }).replaceAll('"[DataMove:', '"[Move:')) });
    } finally { battle.__rng = engine; quiet = false; }
  };
  // Past the line where they part nothing says what to change.
  const watch = battle => {
    if (!parted) Object.assign(start, follows(told(battle.log, from), wanted));
    parted ||= start.line !== undefined;
  };
  try {
    for (const [i, command] of trial.built.inputLog.entries()) {
      const b = stream.battle;
      if (steps.length && !b.ended && b.turn <= last && /^>p[12] /.test(command)) { commands.push(command); given.push(i); }
      by = b?.turn || 0;
      await stream.write(command);
      const { battle } = stream;
      // Each die has its number only where the generator is watched from the first one on.
      if (battle && !battle.__rng) install(battle);
      if (battle && !held) { held = true; beforeStart(battle, () => holdAgain(battle, turns, channel)); }
      if (!battle?.p2?.team) continue;
      if (steps.length) watch(battle);
      if (steps.length && (parted || battle.turn > last || battle.ended)) break;
      if (steps.length || battle.turn !== first || first === 0 && battle.requestState !== 'teampreview') continue;
      from = first ? battle.log.lastIndexOf(`|turn|${first}`) + 1 : 0;
      for (const [mon, pid] of rosterOf(battle)) names.set(mon.fullname, pid);
      step(battle);
      overDice(battle, (key, throwIt, outcomes, items) => {
        const draws = battle.__rng?.draws, value = throwIt(), i = battle.__rng?.draws === draws + 1 ? draws : undefined;
        // Those after the lines parted say nothing about how the right ones went on.
        if (parted) return value;
        if (!thrown.has(key)) thrown.set(key, []);
        dice.push({ turn: battle.turn, by, i, key, nth: thrown.get(key).length, value, outcomes, items, step: steps.length - 1 });
        thrown.get(key).push(value);
        return value;
      });
      const party = rosterOf(battle);
      overGifts(party);
      overReads(battle, party, forBoth(party, (pid, event) => { if (!quiet && !parted) asked.push({ pid, event, step: steps.length - 1 }); }));
      const { runAction } = battle;
      battle.runAction = function (action) {
        watch(this);
        if (!parted) {
          this.queue.list.unshift(action);
          step(this);
          this.queue.list.shift();
        }
        return runAction.call(this, action);
      };
    }
    if (!steps.length) return null;
  } finally { stream.destroy(); await drain; }
  /**
   * How far the lines go with these changes, each `{ side, i, field, value }`, from this step on. One
   * of its moves can come with the `choice` its user then made. Of the dice that only a change
   * throws, `other` says by number which come out another way than they likely would, and which way.
   * The one named by the field `next` acts next where the lines parted, whatever its move.
   * With `past` it goes on from there, to see what becomes of the hits behind it.
   */
  const lately = turns[last] || [];
  const open = [...Map.groupBy(after.slice(0, after.findIndex(line => /^\|(?:switch|drag|cant)\|/.test(line)) >>> 0).filter(line => line.startsWith('|move|') && !line.includes('[from]')), line => line.split('|')[2])]
    .map(([ident, [line]]) => [whose(ident), Dex.toID(line.split('|')[3])]);
  const reopen = ({ state }) => {
    const battle = Battle.fromJSON({ ...state, log: state.log.slice(), sides: state.sides.map(side => ({ ...side,
      pokemon: side.pokemon.map(mon => ({ ...mon, set: { ...mon.set, moves: mon.set.moves.slice() } })) })) });
    printAsBefore(battle);
    battle.restart(() => {});
    return battle;
  };
  // What they could choose can change as well: ask again as Showdown does when a turn ends.
  const askChoices = battle => {
    for (const mon of battle.getAllActive()) {
      for (const slot of mon.moveSlots) Object.assign(slot, { disabled: false, disabledSource: '' });
      battle.runEvent('DisableMove', mon);
      for (const { id } of mon.moveSlots) battle.singleEvent('DisableMove', battle.dex.getActiveMove(id), null, mon);
    }
  };
  const play = (changes, at = 0, other = {}, ask, past = false, then, begins = false) => {
    const { used, places, commands: done } = steps[at], battle = reopen(steps[at]);
    const left = new Map([...thrown].map(([key, values]) => [key, values.slice(used.get(key) || 0)]));
    const odd = [], { log } = battle, thrownAt = [];
    // What stops a move throws the same die whichever move it is.
    const sameStop = key => {
      const parts = key.split('|'), [move, , effect] = parts.slice(-3), rest = parts => String(parts.with(-3, ''));
      return effect && effect !== move ? [...left].find(([other, values]) => values.length && rest(other.split('|')) === rest(parts))?.[1] : undefined;
    };
    overDice(battle, (key, throwIt, outcomes) => {
      const values = left.get(key)?.length ? left.get(key) : sameStop(key);
      if (values?.length) return values.shift();
      thrownAt.push(log.length);
      // Where only the chance is another one, it comes out as it did, unless that is what the change is for.
      const before = chance.test(key) && [...left].find(([other, values]) => values.length && bare(other) === bare(key))?.[1].shift();
      const ways = typeof before === 'boolean' && outcomes.includes(before) ? [before, ...outcomes.filter(x => x !== before)] : outcomes;
      return ways[ways.length > 1 && other[odd.push(key) - 1] || 0] ?? ways[0];
    });
    // Its place in the party changes with every switch.
    const party = new Map(battle.sides.flatMap(side => side.pokemon).map((mon, k) => [mon, places[k]]));
    let begun = false;
    // Neither HP nor the order of two that only Speed tells apart says anything against a change:
    // the spreads that go with it are still to come. How far the hits are off says which of two
    // items fits them better.
    let off = 0;
    const { at: amounts, gaps } = holdTo(battle, () => { const got = told(battle.log, from); return { want: wanted, got: past ? alongside(got, wanted) : got }; }, channel, by => { off += by; });
    if (ask) overReads(battle, party, forBoth(party, (pid, event) => { if (begun) ask(pid, event); }));
    const { runAction } = battle, said = [], picks = {}, so = () => ({ ...follows(told(battle.log, from), wanted), off, odd, amounts, gaps, said, picks, strays: past && alongside(told(battle.log, from), wanted).strays, barred: battle.turn > last && barred(party) });
    const barred = party => open.some(([pid, move]) => [...party].find(([, id]) => id === pid)?.[0].moveSlots.some(slot => slot.id === move && slot.disabled));
    const ahead = changes.find(x => x.field === 'next');
    battle.runAction = function (action) {
      const { at, line } = so(), { list } = this.queue;
      if (line !== undefined && !past) throw DIVERGED;
      // What one that came in does is no matter of who acts next.
      const acts = x => x.choice === 'move' || x.choice === 'switch', isNext = x => party.get(x.pokemon) === `${ahead.side}:${ahead.i}`;
      const mine = ahead && at === start.at && acts(action) && !isNext(action) ? list.findIndex(x => acts(x) && isNext(x)) : -1;
      if (mine < 0) return runAction.call(this, action);
      const [now] = list.splice(mine, 1);
      list.unshift(action);
      return runAction.call(this, now);
    };
    try {
      const chosen = new Map(), aimed = new Map();
      for (const { side, i, field, value, choice, patch, powered, nth, to, turn, move } of changes) {
        if (field === 'die') left.get(value)[nth - (used.get(value) || 0)] = to;
        if (side === undefined || field === 'next') continue;
        const [mon] = [...party].find(([, pid]) => pid === `${side}:${i}`);
        const copies = /^(?:ability|type|moves)$/.test(field) ? [...party.keys()].filter(other => copied(other) === `${side}:${i}` && (field !== 'type' || other.hpType !== other.baseHpType)) : [];
        if (value !== undefined && field !== 'aim') swapped(battle, mon, field, field === 'stats' ? patch : value);
        for (const other of value === undefined ? [] : copies) {
          if (field === 'ability') swapped(battle, other, 'copied', value);
          else if (field === 'type') other.hpType = value;
          else other.moveSlots = mon.baseMoveSlots.map(slot => other.moveSlots.find(old => old.id === slot.id) || { ...slot, pp: 5, maxpp: 5, used: false, disabled: false, virtual: true });
        }
        if (choice) {
          chosen.set(`${side}:${mon.position}`, battle.toID(choice) + (powered ? ' zmove' : ''));
          (picks[last] ??= {})[`1|${side}:${mon.position}`] = battle.toID(choice);
        }
        if (field === 'aim') {
          aimed.set(`${turn ?? last}|${side}:${mon.position}`, { value, move });
          (picks[turn ?? last] ??= {})[`1|${side}:${mon.position}`] = `${move ?? ''} ${value > 0 ? '+' : ''}${value}`;
        }
      }
      // What bars a choice is asked for before the first action.
      begun = true;
      if (at) battle.turnLoop();
      else if (chosen.size || changes.some(x => x.field === 'item' || x.field === 'ability')) askChoices(battle);
      if (!at) for (const [k, request] of battle.getRequests(battle.requestState).entries()) battle.sides[k].activeRequest = request;
      for (const [n, command] of commands.entries()) {
        if (n < done) continue;
        const [, side, text] = /^>(p[12]) (.*)$/.exec(command), parts = text.split(', ');
        if (battle.ended || battle.turn > last) break;
        const deciding = battle.turn === last && battle.requestState === 'move';
        // What could be chosen is asked before the trial's own choices, which stand in the place of the refused ones.
        if (begins && deciding) break;
        const aim = k => (battle.requestState === 'move' ? aimed.get(`${battle.turn}|${side}:${k}`) : undefined);
        for (const [k, part] of parts.entries()) if (aim(k)) parts[k] = `${aim(k).move ? `move ${aim(k).move}` : part.replace(/ [+-]?[12]$/, '')} ${aim(k).value}`;
        const others = deciding ? [...parts.keys()].filter(k => chosen.has(`${side}:${k}`)) : [];
        // One with nothing left is offered a single move, whatever the trial had it choose.
        for (const [k, { moves = [] } = {}] of (battle[side].activeRequest?.active || []).entries()) if (moves.length === 1 && moves[0].id === 'struggle' && parts[k]?.startsWith('move ') && !others.includes(k)) parts[k] = 'move 1';
        // Showdown says which target such a move takes, or one that is no longer locked into its own.
        const added = k => WITH_MOVE.find(([shows]) => lately.some(line => shows.test(line) && line.split('|')[2].startsWith(`${side}${'abcd'[k]}: `)))?.[1] || '';
        // One that is not told that all its moves are barred chooses any of them, and struggles.
        const wanting = k => (chosen.get(`${side}:${k}`) === 'struggle' && !battle[side].active[k].getMoves().length && battle[side].activeRequest?.active?.[k]?.moves[0]?.id || chosen.get(`${side}:${k}`));
        const aiming = places => places.reduce((all, k) => all.flatMap(parts => ['', ' 1', ' 2', ' -1', ' -2'].map(aim => parts.with(k, parts[k].replace(/^(move \S+)(?: [+-]?[12](?= |$))?/, `$1${aim}`)))),
          [parts.map((part, k) => (others.includes(k) ? `move ${wanting(k)}${wanting(k).includes(' ') ? '' : added(k)}` : part))]);
        const take = all => all.map(parts => parts.join(', ')).find(choice => battle.choose(side, choice));
        const taken = take(aiming(others)) ?? (battle.requestState === 'move' ? take(aiming([...parts.keys()].filter(k => parts[k].startsWith('move ')))) : undefined);
        if (taken === undefined && past && so().line !== undefined) break;
        if (taken === undefined) return { at: -1, odd, refused: others.length > 0 };
        if (others.length) said.push([given[n], `>${side} ${taken}`]);
      }
      // The trial never came to say who comes in for one that leaves behind the line, or whom one brings back. The replay shows it.
      while (!battle.ended && battle.turn <= last && battle.requestState === 'switch') {
        const { at, line } = so(), coming = wanted.slice(at, at + 4).filter(line => /^\|switch\||^\|-heal\|p[12]: /.test(line));
        // What the one that leaves says on its way out (Regenerator) comes first.
        if (line !== undefined && !past || !coming.length) break;
        const made = battle.sides.filter(side => side.activeRequest?.forceSwitch).every(side => battle.choose(side.id, side.activeRequest.forceSwitch.map((must, k) => {
          const shown = must && coming.find(line => line.startsWith(`|switch|${side.id}${'abcd'[k]}: `) || line.startsWith(`|-heal|${side.id}: `)), next = shown && whose(shown.split('|')[2]);
          return next ? `switch ${side.pokemon.findIndex(mon => party.get(mon) === next) + 1}` : 'pass';
        }).join(', ')));
        if (!made || so().at === at) break;
      }
    } catch (e) { if (e !== DIVERGED) return null; }
    // Which of the new dice were thrown before the line where they part (1). Showdown adds to a move's own line for as long as that move goes on (0).
    const reaches = at => thrownAt.map(length => {
      const lines = told(log.slice(0, length), from);
      return lines.length <= at ? 1 : lines.findLastIndex(line => /^\|(?:move|-anim)\|/.test(line)) === at ? 0 : -1;
    });
    try { return { ...so(), reaches, then: then?.(battle, party) }; } finally { battle.destroy(); }
  };
  const canChoose = (battle, party, wants) => [...wants].every(([pid, id]) => {
    const [mon] = [...party].find(([, other]) => other === pid);
    if (!id) {
      mon.trapped = false;
      battle.runEvent('TrapPokemon', mon);
      // Showdown keeps one that is locked into a move only as it puts the request together.
      mon.getMoveRequestData();
      return !mon.trapped;
    }
    return mon.getMoveRequestData().moves.some(move => move.id === id && !move.disabled) && !mon.moveSlots.some(slot => slot.id === id && slot.disabled);
  });
  /** Whether each of `wants` could choose so with these changes as the last of these turns begins: a move by its id, or to leave with none. */
  const offers = (changes, wants, ask) => {
    if (first < last) return Boolean(play(changes, 0, {}, ask, false, (battle, party) => battle.turn === last && canChoose(battle, party, wants), true)?.then);
    const battle = reopen(steps[0]), party = new Map(battle.sides.flatMap(side => side.pokemon).map((mon, k) => [mon, steps[0].places[k]]));
    const find = pid => [...party].find(([, other]) => other === pid)[0];
    try {
      for (const { side, i, field, value, patch } of changes) if (value !== undefined) swapped(battle, find(`${side}:${i}`), field, field === 'stats' ? patch : value);
      if (ask) overReads(battle, party, ask);
      askChoices(battle);
      return canChoose(battle, party, wants);
    } catch { return false; } finally { battle.destroy(); }
  };
  /** What this Pokemon was as the first of these turns began, which can be other than its set says. */
  const now = (side, i) => steps[0].state.sides.flatMap(side => side.pokemon)[steps[0].places.indexOf(`${side}:${i}`)];
  /** Of these abilities one under which its item does something, where under its own Showdown passes it over (Klutz), or the other way round. */
  const turning = (side, i, abilities) => {
    const step = abilities.length > 1 && steps.findLast(({ state, places }) => state.sides.flatMap(side => side.pokemon)[places.indexOf(`${side}:${i}`)]?.isActive);
    if (!step) return;
    const battle = reopen(step), mon = battle.sides.flatMap(side => side.pokemon)[step.places.indexOf(`${side}:${i}`)];
    const passes = ability => { if (ability) swapped(battle, mon, 'ability', ability); return mon.ignoringItem(); };
    const own = passes();
    try { return abilities.find(ability => passes(ability) !== own); } finally { battle.destroy(); }
  };
  /** Whether something that began on these turns puts another move in the place of the one it chose, be it only once the one the replay has acting here has. */
  let under;
  const overridden = (side, i) => {
    const pid = `${side}:${i}`, effects = ({ state, places }) => state.sides.flatMap(side => side.pokemon)[places.indexOf(pid)]?.volatiles || {}, first = effects(steps[0]);
    const began = volatiles => Object.keys(volatiles).some(id => !first[id] && Dex.conditions.get(id).onOverrideAction);
    if (!under) {
      const [, ident] = /^\|(?:move|switch|cant)\|([^|]+)/.exec(wanted[start.at]) || [], [by, k] = whose(ident)?.split(':') || [];
      under = new Map(by && play([{ side: by, i: Number(k), field: 'next' }], steps.length - 1, {}, undefined, false, (battle, party) => [...party].map(([mon, pid]) => [pid, { ...mon.volatiles }]))?.then);
    }
    return began(effects(steps.at(-1))) || began(under.get(pid) || {});
  };
  return { start, first, last, steps: steps.length, wanted, asked, dice, whose, play, offers, now, giver: pid => givers.get(pid), turning, overridden };
}

/** Where the lines of a battle part from the replay's, which come by turn, in more than HP. */
export function partsAt(log, turns, channel, last) {
  const lines = battleLines(extractChannelMessages(log.join('\n'), [channel])[channel]), hard = line => !SOFT_PRETURN.has(line.split('|')[1]);
  let from = 0;
  for (let turn = 0; turn <= last; turn++) {
    const to = lines.findIndex((line, i) => i >= from && line === `|turn|${turn + 1}`), got = lines.slice(from, to < 0 ? undefined : to + 1);
    const [one, other] = [got, turns[turn] || []].map(x => (turn ? x : x.filter(hard)));
    const { at } = follows(one, other);
    if (at < one.length || at < other.length) return { turn, index: at };
    from += got.length;
  }
}

// What an item or an ability is asked for: as much more of a move's power as of its damage is cut to other numbers,
// and of two abilities that change the same here only one may tell of itself as its holder comes in.
const asksOf = ({ field, value }) => Object.entries(field === 'item' ? Dex.items.get(value) : field === 'ability' ? Dex.abilities.get(value) : {}).filter(([, value]) => typeof value === 'function').map(([name]) => name).join();

/**
 * What each single change of `inputs` would make of the hits, the heals and the Speeds of these turns. One
 * that `parts` prints something else as well. `wrong` has what no spread explains: `{ index, more }` a hit or
 * a heal by its line, `{ pair }` two whose order `from` some line on is not that of their Speeds, `{ lines }` which of them
 * change an HP that does not add up. Those that help one of them come first, before all those that print the least
 * besides. Of all that do the same (`does`) only one for each way to do it is given.
 */
export function weighing(again, inputs, wrong) {
  const found = new Map(), refused = new Map(), bases = new Map(), idle = [];
  // A play that begins later sorts less.
  const baseOf = step => bases.get(step) || bases.set(step, again.play([], step, {}, undefined, true)).get(step);
  const weigh = ({ changes, step }, other) => {
    if (changes.some(x => !x.choice && !['item', 'ability', 'die'].includes(x.field)) && changes[0].field !== 'type') return;
    let to = again.play(changes, step, other, undefined, true);
    if (to?.refused && changes.length === 1) refused.set(who(changes[0]), [...refused.get(who(changes[0])) || [], changes[0]]);
    const base = baseOf(step);
    if (!base || base.at < 0 || !to || to.at < 0) return;
    // A die that nobody threw before (whether it hits at all) falls as the replay has it, if it can.
    for (const n of other || to.at >= base.at ? [] : [...to.odd.keys()].filter(n => /\|chance\|/.test(to.odd[n])).slice(0, 3)) {
      const fell = again.play(changes, step, { [n]: 1 }, undefined, true);
      if (fell?.at > to.at) { to = fell; break; }
    }
    const parts = to.at < base.at || to.line !== undefined && base.line === undefined;
    const times = [...base.amounts].map(([at, amount]) => [at, (to.amounts.get(at) ?? amount) / amount]);
    // Two that more than Speed tells apart now are in order at any.
    const gaps = [...base.gaps].map(([key, gap]) => [key, !to.gaps.has(key) && (!parts || parseInt(key, 10) <= to.at) ? Infinity : (to.gaps.get(key) ?? gap) - gap]);
    // What it brings can depend on a die that nobody threw before.
    const lucky = () => !other && [...to.odd.keys()].filter(n => /\|chance\|/.test(to.odd[n])).slice(0, 3).some(n => weigh({ changes, step }, { [n]: 1 }));
    if (times.every(([, by]) => Math.abs(by - 1) < 0.004) && gaps.every(([, by]) => Math.abs(by) < 0.004)) {
      if (!parts && changes.length === 1 && changes[0].field === 'die') idle.push({ changes, step });
      else if (!parts) return lucky();
      return;
    }
    const helps = wrong.some(({ index, more, pair, from = 0, lines }) => (lines ? times.some(([at, by]) => Math.abs(by - 1) > 0.004 && lines[at]) :
      pair ? gaps.some(([key, by]) => by > 0.004 && parseInt(key, 10) >= from && pair.every(name => `${key}|`.includes(`|${name}|`))) : times.some(([at, by]) => at === index && (more ? by > 1.004 : by < 0.996))));
    // Dice that show are for the lines to find.
    if (parts && (other || changes.some(x => x.field === 'die'))) return;
    if (!helps && (other || lucky())) return;
    const at = changes.map(x => `${x.side}${x.i}${x.field} ${asksOf(x)}`);
    const does = `${parts} ${times.map(([, by]) => by.toFixed(4))} ${gaps.map(([, by]) => by.toFixed(2))}`, key = `${at} ${does}`;
    if (!found.has(key)) found.set(key, { changes, helps, parts, chance: Boolean(other), said: to.said, picks: to.picks, strays: to.strays, does: changes.map(x => `${who(x)}${x.field}`) + does });
    return true;
  };
  const singles = inputs(again.asked), abilities = singles.filter(({ changes: [x, y] }) => !y && x.field === 'ability');
  for (const x of singles) if (x.changes[0].field !== 'type') weigh(x);
  // A choice that never showed can put its user ahead of another whose choice did not show either, and only both together be right.
  const choices = singles.filter(({ changes: [x, y] }) => !y && x.choice), settles = ({ helps, parts }) => helps && !parts;
  if (![...found.values()].some(settles)) for (const { changes: [one, more] } of [...found.values()].filter(x => x.helps && x.changes[0].choice).slice(0, 4)) {
    for (const { step, changes: [other] } of choices) if (!more && who(one) !== who(other)) weigh({ changes: [one, other], step: Math.min(step, choices.find(x => x.changes[0] === one)?.step ?? 0) });
  }
  // What the IVs make of a move can be one of the few types that an ability goes by (Thick Fat).
  for (const type of singles) if (type.changes[0].field === 'type') for (const { changes, step } of abilities) {
    const alone = again.play(type.changes, type.step, {}, undefined, true), both = [...type.changes, ...changes], to = alone && again.play(both, Math.min(step, type.step), {}, undefined, true);
    if (to && [...to.amounts].some(([at, amount]) => Math.abs(amount / (alone.amounts.get(at) ?? amount) - 1) > 0.004)) weigh({ changes: both, step: Math.min(step, type.step) });
  }
  for (const { by: turn, i, key, nth, value, step } of again.dice) {
    const [, of] = /\|chance\|[\d.]+\|(\d+)/.exec(key) || [], [, low, end] = /\|random\|(\d+)\|(\d*)/.exec(key) || [], [from, to] = end ? [Number(low), Number(end)] : [0, Number(low)];
    const faces = of ? [!value] : to - from <= 10 ? Array.from({ length: to - from }, (_, k) => from + k).filter(face => face !== value) : [];
    if (i !== undefined) for (const to of faces) weigh({ step, changes: [{ field: 'die', value: key, nth, to, i, turn, face: of ? (to ? 0 : of - 1) : to }] });
  }
  // A die that does nothing was thrown for what somebody could have held. Showdown can ask for that
  // only once it comes up (a Quick Claw through Gen 3).
  if (![...found.values()].some(x => x.helps && !x.parts)) for (const die of idle.slice(0, 6)) {
    const reads = again.asked.slice();
    again.play(die.changes, die.step, {}, (pid, event) => reads.push({ pid, event, step: die.step }), true);
    for (const { changes, step } of inputs(reads)) {
      if (changes.length === 1 && changes[0].field === 'item' && changes[0].value) weigh({ changes: [...changes, ...die.changes], step: Math.min(step, die.step) });
    }
  }
  // Two that stand together can each do nothing without the other (Plus and Minus).
  if (![...found.values()].some(x => x.helps)) for (const [k, one] of abilities.entries()) for (const other of abilities.slice(k + 1)) {
    if (who(one.changes[0]) !== who(other.changes[0])) weigh({ changes: [...one.changes, ...other.changes], step: Math.min(one.step, other.step) });
  }
  // What its user holds can be why a choice was refused.
  for (const [pid, choices] of refused) {
    const bare = inputs([{ pid, event: '#item:*', step: 0 }]).find(({ changes: [x] }) => x.field === 'item' && !x.value);
    if (bare) for (const choice of choices) weigh({ changes: [...bare.changes, choice], step: 0 });
  }
  return [...found.values()].sort((a, b) => b.helps - a.helps || a.strays - b.strays);
}

// Many can say the same, as every nature that dislikes a taste does. Of the items a Pokemon could
// have held none will do as well, and before it the two that leave the hits closest to the replay's.
function distinct(found) {
  // Spreads answer to every hit, so other causes go before another order of the stats.
  const alike = new Map(), spread = ({ changes }) => changes.some(x => x.field === 'stats');
  return found.sort((a, b) => Number(a.barred || false) - Number(b.barred || false) || (b.ordered || 0) - (a.ordered || 0) || spread(a) - spread(b) || b.at - a.at ||
    a.off - b.off || a.changes.length - b.changes.length || a.odd.length - b.odd.length).filter(({ changes }) => {
    const key = changes.map(c => `${c.side}${c.i}${c.field}`).join(), item = changes.find(c => c.field === 'item'), times = alike.get(key) || 0;
    alike.set(key, item && !item.value ? 9 : times + 1);
    return times < (item ? 2 : 3) || item && !item.value;
  });
}

const who = x => (x.side === undefined ? `${x.value}|${x.nth}` : `${x.side}:${x.i}`), same = (a, b) => a.length === b.length && a.every((x, k) => who(x) === who(b[k]) && x.field === b[k].field && String(x.value) === String(b[k].value) && x.choice === b[k].choice), clash = (a, b) => a.some(x => b.some(y => who(x) === who(y) && x.field === y.field));

// How long something lasts or whom it targets can be drawn when it begins.
const lasting = again => again.dice.filter(die => die.turn < again.last && die.i !== undefined && typeof die.value === 'number').flatMap(({ by: turn, i, key, nth, value, items, step }) => {
  // Champions takes it from a list of lengths, and not one between two.
  if (items) {
    // Champions samples a list of lengths. A called move can instead
    // sample a target that first appears on the release turn.
    const targets = /\[from\] ?lockedmove/.test(again.wanted[again.start.at]) && items.every(p => /^p[12]: /.test(p?.fullname));
    if (items.length > 8 || !targets && !items.every(Number.isInteger)) return [];
    return [...new Map(items.map((item, to) => [item, to]))].filter(([item]) => item !== items[value])
      .map(([, to]) => ({ step, changes: [{ field: 'die', value: key, nth, to, i, turn, face: to }] }));
  }
  const [, low, end] = /\|random\|(\d+)\|(\d*)/.exec(key) || [], [from, to] = end ? [Number(low), Number(end)] : [0, Number(low)];
  return to - from > 1 && to - from <= 8 ? Array.from({ length: to - from }, (_, k) => from + k).filter(face => face !== value).map(face => ({ step, changes: [{ field: 'die', value: key, nth, to: face, i, turn, face }] })) : [];
}).slice(-24);

/** The changes with which Showdown offers the choices it refused: one alone, one for each of them or two together. */
export function offering(again, inputs, wants) {
  const reads = [], asks = changes => again.offers(changes, wants);
  if (again.offers([], wants, (pid, event) => reads.push({ pid, event, step: 0 }))) return { found: [], plays: 1 };
  const singles = [...lasting(again), ...inputs(reads.concat([...wants.keys()].map(pid => ({ pid, event: '#item:*', step: 0 }))))], soon = singles.filter(x => !x.late);
  let plays = 1 + singles.length;
  // A guessed item that has to go is a likelier cause than another ability.
  const bare = ({ changes: [{ field, value }] }) => field === 'item' && !value, serving = wants => singles.filter(x => again.offers(x.changes, wants)).sort((a, b) => bare(b) - bare(a));
  let found = serving(wants);
  // Each of several refused ones has its own cause.
  if (!found.length && wants.size > 1) {
    let sets = [[]];
    for (const want of wants) {
      const own = serving(new Map([want])).slice(0, 3);
      plays += singles.length;
      sets = sets.flatMap(changes => own.filter(x => !clash(changes, x.changes)).map(x => [...changes, ...x.changes])).slice(0, 9);
    }
    plays += sets.length;
    found = sets.filter(asks).map(changes => ({ step: 0, changes }));
  }
  if (!found.length) for (const [k, a] of soon.slice(0, 40).entries()) for (const b of soon.slice(0, k)) {
    if (clash(a.changes, b.changes) || found.length > 9) continue;
    plays++;
    if (asks([...a.changes, ...b.changes])) found.push({ step: 0, changes: [...a.changes, ...b.changes] });
  }
  return { plays, found: found.map(({ changes }) => ({ changes: changes.map(({ choice, ...x }) => x) })) };
}

/**
 * The changes that take the turns past the line they stopped on, the best first. `inputs` says
 * what may change by what was read: lists of `{ side, i, field, value }` to change together, each
 * with the step it matters from. The one the replay has acting there, if any, is put next, so that a wrong order hides no other cause, and only then the order is asked about.
 * Where no change does it alone, more than one thing is wrong:
 *  - one that puts something else on that line may have uncovered another, so go on from there;
 *  - a choice can be refused for what its user holds or is, or for what a foe is;
 *  - one that shows nothing may have been stopped by another, which is then among what Showdown
 *    read because of it;
 *  - two that each do the same hide one another, and what a die did can have been prevented
 *    whichever way it came out: take away both.
 */
export function explaining(again, inputs, { most = 400, share = 200, deep = 3, wide = 6, cause } = {}) {
  const { start, wanted } = again, line = wanted[start.at] ?? '', isAct = line => /^\|(?:move|switch|cant)\|/.test(line), acts = isAct(line) && again.whose(line.split('|')[2]);
  const [side, i] = acts ? acts.split(':') : [], actor = acts && { side, i: Number(i) };
  const aboutOf = line => (line?.match(/p[12][a-d]?: [^|]+/g) || []).map(again.whose);
  const found = [], near = [], sooner = [], lost = [], met = new Set([start.line]), refused = new Map(), silent = new Map(), idle = [], likewise = new Map();
  let first = cause ? cause.changes : actor ? [{ ...actor, field: 'next' }] : [], plays = 0, limit = most;
  const kindOf = line => line?.split('|')[1], stopped = /^\|cant\|[^|]*\|[^|]*\|([^|]+)/.exec(line)?.[1];
  // How much of the wanted line this is, where the same one does the same, and of whom it reaches how many.
  const reached = line => /\[spread\] ?([^|]*)/.exec(line)?.[1].split(',').filter(Boolean) ?? [];
  const likeness = other => {
    const [a, b] = [line, other || ''].map(x => x.split('|')), [all, those] = [line, other || ''].map(reached);
    return a.slice(0, 4).join() === b.slice(0, 4).join() ? a.filter((x, k) => x === b[k]).length - (all.length + those.length - 2 * all.filter(x => those.includes(x)).length) / 8 : 0;
  };
  // The furthest that a play with these changes gets. A die nobody threw before can also fall another
  // way. Those its user throws for a choice that was never shown would come after it, but for the
  // one that stops it, or where another move took its place.
  const attempt = (changes, step, reads = [], known) => {
    const choosers = changes.filter(x => x.choice && !again.overridden(x.side, x.i)).map(({ side, i }) => `${side}: ${again.now(side, i).set.name}`);
    const worth = key => { const [effect, by] = key.split('|').reverse(); return effect && line === `|cant|${line.split('|')[2]}|${effect}` ? 2 : choosers.includes(by) ? -1 : Number(by !== ''); };
    const play = other => { plays++; reads.length = 0; return again.play([...first, ...changes], step, other, (pid, event) => reads.push({ pid, event, step })); };
    let best = null;
    // Two dice can both show in the line that is wanted (whom a move is aimed at, and whom it misses): one that brings it nearer stays.
    const ways = [known || cause?.other || {}], like = [0];
    for (let k = 0; k < ways.length && plays < limit; k++) {
      const to = play(ways[k]);
      if (!to) break;
      if (!best || to.at > best.at) best = { ...to, changes, other: ways[k] };
      if (best.at > start.at) break;
      const alike = to.at === start.at ? likeness(to.line) : 0;
      if (known || !to.odd.length || k && !(alike > like[k])) continue;
      const reaches = to.reaches?.(to.at) ?? to.odd.map(() => 1);
      for (const n of [...to.odd.keys()].filter(n => !(n in ways[k]) && reaches[n] >= 0 && worth(to.odd[n]) >= 0).sort((a, b) => reaches[b] - reaches[a] || worth(to.odd[b]) - worth(to.odd[a])).slice(0, 4)) {
        for (const way of to.odd[n].includes('|sample|') ? [1, 2, 3] : [1]) { ways.push({ ...ways[k], [n]: way }); like.push(alike); }
      }
    }
    return best;
  };
  // What it reads that the turn as it was did not, or not as often.
  const usual = new Map(), fresh = (reads, step) => {
    if (!usual.has(step)) { const list = []; again.play(first, step, {}, (pid, event) => list.push(pid + event)); usual.set(step, list); }
    const left = Map.groupBy(usual.get(step), x => x);
    return reads.filter(({ pid, event }) => !left.get(pid + event)?.pop());
  };
  const ask = (changes, step, seen = met, known) => {
    if (plays >= limit) return;
    const reads = [], to = attempt(changes, step, reads, known);
    if (to?.at > start.at) { found.push(to); return; }
    // Another ability of the one this line is about can be right and still part from the replay sooner, for a second wrong guess.
    // So can an item that Showdown asked for by name, where that is what it loses before.
    if (to?.at >= 0 && to.at < start.at && changes.length === 1) {
      const [{ field, value }] = changes, by = who(changes[0]);
      if (field === 'ability' && aboutOf(start.line).includes(by)) sooner.push(to);
      if (field === 'item' && value && to.line?.includes(`|${value}`) && again.asked.some(({ pid, event }) => pid === by && event === `#item:${Dex.toID(value)}`)) lost.push(to);
    }
    if (to?.refused) {
      const by = changes.find(x => x.choice), base = changes.filter(x => x !== by), key = JSON.stringify([base, who(by)]);
      if (!refused.has(key)) refused.set(key, { bys: [], base, reads: [] });
      const { bys, reads: asks } = refused.get(key);
      bys.push(by);
      asks.push(...reads.filter(x => x.pid === who(by) || x.event === '#moveSlots'));
    }
    // How long something lasts, or whom a choice made on an earlier turn was aimed at, can show at any line on the way.
    // So can the move that this line names as its user's choice: it can come too early for a second wrong guess.
    const early = changes[0].turn !== undefined || changes.some(x => x.choice && x.choice === stopped);
    if (to?.at !== start.at && !(early && to?.at >= 0)) return;
    if (to.line === start.line) {
      const alone = changes.length === 1, more = alone || changes.some(x => x.choice) ? fresh(reads, step) : [];
      const did = [...new Set(more.map(({ pid, event }) => pid + event)), ...to.odd].sort().join(), key = `${who(changes[0])} ${did}`;
      if (did && (alone || changes.some(x => x.choice)) && !silent.has(key)) silent.set(key, { changes, step, more, odd: to.odd });
      if (!did && alone && changes[0].field === 'die') idle.push({ changes, step });
      return;
    }
    // The same line on the way there is another one.
    const shows = to.at === start.at ? to.line : `${to.at} ${to.line}`;
    if (seen === met && changes.length === 1) likewise.set(shows, [...likewise.get(shows) || [], { changes, step }]);
    if (seen.has(shows)) return;
    seen.add(shows);
    // One that gives itself away there explains nothing, unless somebody else was first with the like.
    if (!changes.some(({ field, value, choice }) => field !== 'die' && [value, choice].some(name => name && typeof name === 'string' && name !== stopped && to.line?.includes(name)))) return { changes, step, reads, about: aboutOf(to.line) };
    if (kindOf(to.line) === kindOf(line) && changes.every(x => x.field === 'item')) near.push(to);
  };
  const together = (a, b, seen, known) => (clash(a.changes, b.changes) ? undefined : ask([...a.changes, ...b.changes], Math.min(a.step, b.step), seen, known));
  const ordering = () => inputs(again.asked.filter(({ event }) => /Priority|ModifySpe/.test(event)));
  // Where only the order is wrong, no line needs a reason: somebody chose another move than the
  // trial has it choose, or acts sooner or later with it.
  const ahead = actor && !cause && isAct(start.line) && attempt([], again.steps - 1);
  const onlyOrder = cause || ahead?.at > start.at;
  if (onlyOrder && !cause) first = [];
  // A move that failed can have been aimed at anyone, and so can one that was chosen on an earlier turn.
  const [, foe, place] = /^\|move\|[^|]*\|[^|]*\|(p[12])([ab]): /.exec(line) || [], shown = foe && (foe === side ? -1 : 1) * (1 + (place === 'b'));
  const failed = /^\|move\|[^|]*\|[^|]*\|\|/.test(line), goesOn = /\[from\] ?lockedmove/.test(line);
  const released = again.first < again.last && start.line?.startsWith(line.split('|', 4).join('|')) && (goesOn || shown && start.line.split('|')[4] !== line.split('|')[4]);
  // That can have been another move, of which nothing shows but where it was aimed (Encore).
  const instead = actor && released && !goesOn ? again.now(side, actor.i).moveSlots.map(x => x.id).filter(id => id !== Dex.toID(line.split('|')[3])) : [];
  const aims = actor && (failed || released) ? [undefined, ...instead].flatMap(move => [1, 2, -1, -2].sort((a, b) => (b === shown) - (a === shown))
    .map(value => ({ step: 0, changes: [{ ...actor, field: 'aim', value, ...released && { turn: again.first, move } }] }))) : [];
  // A percentage that a move rolls shows one thing below its chance and nothing above it. Another effect can tell several apart (Effect Spore).
  const percents = key => { const [move, , effect] = key.split('|').slice(-3); return effect && effect !== move ? Array.from({ length: 20 }, (_, k) => 5 * k) : [0, 99]; };
  const dice = again.dice.filter(die => die.turn === again.last && (/\|(?:chance|sample)\|/.test(die.key) || die.key.includes('|random|100||'))).slice(-10)
    .flatMap(({ key, nth, value, outcomes, step }) => (typeof value === 'number' && !key.includes('|sample|') ? percents(key) : outcomes).filter(x => x !== value)
      .map(to => ({ step, changes: [{ field: 'die', value: key, nth, to }] })));
  const singles = onlyOrder ? ordering().filter(x => !clash(x.changes, first)).map(x => ({ ...x, step: 0 })) : [...aims, ...dice, ...lasting(again), ...inputs(again.asked)], soon = singles.filter(x => !x.late);
  const isLess = ({ changes: [{ field, value }] }) => field === 'ability' || field === 'item' && !value, less = singles.filter(isLess);
  // The trial already had each die fall every way that shows, so one alone comes last.
  const isDie = ({ changes: [x, y] }) => !y && x.field === 'die';
  let front = soon.map(({ step, changes }) => ask(changes, step)).filter(Boolean).sort((a, b) => isDie(a) - isDie(b));
  // A choice can be refused for what its user holds, and with one choice free another can show that it was not.
  const freed = new Set(), unlocked = [], unlock = () => {
    for (const [key, { bys: [by, ...bys], base, reads }] of [...refused].filter(([key]) => !freed.has(key)).slice(0, wide)) {
      freed.add(key);
      const own = inputs([{ pid: who(by), event: '#item:*', step: 0 }]).filter(isLess);
      // Or for what it does not hold, or for a move that another one has too: one with nothing left to choose struggles.
      const lacks = inputs(reads).filter(({ changes: [x, y], late }) => !late && !y && (who(x) === who(by) ? x.field === 'item' && x.value : x.field === 'moves' && !x.choice)).slice(0, 2 * wide);
      const frees = (next, by) => { const to = attempt([...base, by, ...next.changes], 0, [], {}); return to && !to.refused; };
      const free = [...[...own, ...less.filter(x => !own.some(y => same(x.changes, y.changes)))].filter(next => frees(next, by)),
        ...lacks.filter(next => [by, ...bys].slice(0, wide).some(by => frees(next, by)))];
      // That another cause put the same line there says nothing against these.
      const seen = new Set([start.line]);
      for (const next of free.slice(0, 2)) for (const choice of soon) {
        if (!choice.changes[0].choice || who(choice.changes[0]) !== who(by)) continue;
        if (!base.length) unlocked.push({ changes: [...next.changes, ...choice.changes], step: 0 });
        front.unshift(together({ changes: [...base, ...next.changes], step: 0 }, choice, seen));
      }
      front = front.filter(Boolean);
    }
  };
  // One change that shows something else can have uncovered another: of those that this line is about, asked
  // before or not, or else of what was read since.
  const deeper = () => {
    for (let depth = 1; depth < deep && !found.length; depth++) {
      const last = front.slice(0, wide);
      front = [];
      const isOpen = ({ changes: [x] }) => !x.choice || !unlocked.some(({ changes }) => who(changes[0]) === who(x));
      for (const nexts of [x => [...unlocked, ...soon.filter(isOpen)].filter(({ changes: [y] }) => y.side === undefined || x.about.includes(who(y))), x => [...inputs(x.reads).filter(next => !next.late), ...less]]) {
        if (found.length) return;
        front.push(...last.flatMap(x => nexts(x).map(next => together(x, next)).filter(Boolean)));
        if (!found.length) unlock();
      }
    }
  };
  // One that gives itself away can hide the next that does, as abilities do that announce themselves together. Each in
  // turn has another, or holds nothing, for as long as the line names what it has.
  const stripped = () => {
    for (let changes = [], shown = start.line, step = Infinity; shown && changes.length < 6;) {
      const named = ({ changes: [x] }) => aboutOf(shown).includes(who(x)) && !clash(changes, [x]) &&
        `${shown}|`.includes(`|${Dex[x.field === 'item' ? 'items' : 'abilities'].get(again.now(x.side, x.i)?.[x.field]).name}|`);
      let next;
      for (const x of less.filter(named).slice(0, 3)) {
        const to = attempt([...changes, ...x.changes], Math.min(step, x.step), []);
        if (to?.at > start.at) { found.push(to); return; }
        if (to?.at === start.at && to.line !== shown) { next = { ...x, line: to.line }; break; }
      }
      if (!next) return;
      changes = [...changes, ...next.changes];
      step = Math.min(step, next.step);
      shown = next.line;
    }
  };
  // Each way that more than one can be wrong gets its share of plays.
  const rest = () => { for (const { changes, step, late } of singles) if (late) ask(changes, step); };
  for (const pair of onlyOrder ? [unlock, deeper, rest] : [
    stripped,
    // What it holds can keep Showdown from asking for what it should hold.
    () => {
      for (const { changes, step } of less) {
        const reads = [];
        plays++;
        again.play([...first, ...changes], step, {}, (pid, event) => reads.push({ pid, event, step }));
        for (const next of inputs(reads)) if (!next.late && clash(next.changes, changes) && !singles.some(x => same(x.changes, next.changes))) ask(next.changes, next.step);
      }
    },
    () => { for (const a of dice) for (const b of less) together(a, b); },
    // A die that does nothing was thrown for what somebody could have held.
    () => { for (const a of idle) for (const b of soon) if (b.changes[0].field === 'item' && b.changes[0].value) together(a, b); },
    () => { for (const x of silent.values()) for (const next of inputs(x.more)) if (isLess(next)) together(x, next); },
    unlock,
    deeper,
    // A choice that had been barred can take one more of those the line names before it shows.
    () => { for (const x of silent.values()) if (x.changes.length > 1) for (const next of soon) if (aboutOf(line).includes(who(next.changes[0]))) together(x, next, undefined, {}); },
    // First where it had Showdown ask for something of another, whom the line is about.
    () => {
      const named = aboutOf(line), reaches = ({ changes, more }) => more.some(({ pid }) => named.includes(pid) && !changes.some(x => who(x) === pid)), first = x => 2 * reaches(x) + Math.sign(x.odd.length);
      for (const x of [...silent.values()].sort((a, b) => first(b) - first(a)).slice(0, 2 * wide)) for (const next of inputs(x.more)) if (!next.late) together(x, next);
    },
    () => { for (const [k, a] of less.entries()) for (const b of less.slice(0, k)) together(a, b); },
    // Each of two can leave an effect the other's moves to choose from. Those that leave the fewest go first.
    () => {
      const left = ({ odd }) => Math.min(...odd.map(key => Number(/\|sample\|(\d+)\|./.exec(key)?.[1] ?? Infinity)));
      const pools = [...silent.values()].filter(({ changes: [x, y], ...one }) => !y && x.field === 'moves' && !x.choice && left(one) < Infinity).sort((a, b) => left(a) - left(b));
      for (const [k, a] of pools.entries()) for (const b of pools.slice(0, k)) if (who(a.changes[0]) !== who(b.changes[0])) together(a, b);
    },
    rest,
  ]) {
    if (found.length) break;
    limit = plays + share;
    pair();
  }
  limit = Infinity;
  // What one change uncovered can have been uncovered by another, of somebody or something else.
  for (const { changes } of found.slice(0, 6)) for (const same of changes.length === 2 ? likewise.values() : []) {
    const by = same.find(x => changes.includes(x.changes[0])), kinds = new Set([by && who(by.changes[0]) + by.changes[0].field]);
    for (const other of by ? same : []) {
      const [x] = other.changes, kind = who(x) + x.field, rest = changes.filter(x => x !== by.changes[0]);
      if (kinds.has(kind) || kinds.size > 4 || clash(other.changes, rest)) continue;
      kinds.add(kind);
      ask([...other.changes, ...rest], other.step);
    }
  }
  // One that uncovered another need have no part in it.
  for (const [k, to] of found.slice(0, 40).entries()) for (const x of to.changes) {
    const less = found[k].changes.length > 1 && attempt(found[k].changes.filter(y => y !== x), 0, [], to.other);
    if (less?.at >= to.at) found[k] = less;
  }
  // The order has to come out with it as well: as it is, or else with another choice of somebody.
  const all = [...found.length ? found : [...near.slice(0, 2), ...lost.slice(0, 2)], ...sooner];
  // Those that nobody asked about, as they would most likely do the same here as another did.
  const unasked = found.length ? singles.filter(x => x.late) : [];
  if (!actor || onlyOrder) return { plays, found: distinct(found.length || !onlyOrder ? all : []), all, unasked };
  const ordered = (changes, other) => { plays++; return again.play(changes, 0, other)?.at > start.at; };
  for (const cause of found.slice(0, 40)) cause.ordered = Number(ordered(cause.changes, cause.other));
  const causes = distinct(all), [top] = causes;
  if (top && !top.ordered && found.length) {
    // The first that brings the order can give itself away on an earlier turn, as an ability that announces itself does.
    const { found: orders, plays: more } = explaining(again, inputs, { most, share, deep, wide, cause: top });
    plays += more;
    if (orders.length) causes.splice(0, 1, ...orders.slice(0, 3).map(({ changes }) => ({ ...top, ordered: 1, changes: [...top.changes, ...changes] })));
  }
  return { plays, found: causes, all, unasked };
}
