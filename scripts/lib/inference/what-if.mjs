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
import { installClosedLookups, rosterIndexOf } from './equipment.mjs';

const { Battle, BattleStream, Dex } = createRequire(import.meta.url)('pokemon-showdown');
const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');

/** How far these lines follow the replay's: up to a line that differs in more than HP. */
export function follows(lines, wanted) {
  let hp = -1, at = 0;
  for (; at < wanted.length && at < lines.length; at++) {
    if (lines[at] === wanted[at]) continue;
    if (!sameButHp(wanted[at], lines[at])) break;
    if (hp < 0) hp = at;
  }
  return { at, hp: hp < 0 ? at : hp, line: lines[at] };
}

// Every die goes by the turn and by what throws it. A change can add or drop one, so a play with
// a change finds its dice by that and not by their number. `die` gets the outcomes to choose from
// where none was thrown before: the likely one, and what else it could have been.
function overDice(battle, die) {
  const { random, randomChance, sample } = battle, { prng } = battle, { shuffle } = prng;
  const by = (...what) => [battle.turn, ...what, battle.activeMove?.id, battle.activePokemon?.fullname, battle.effect?.id].join('|');
  battle.random = (m, n) => {
    const [low, end] = n === undefined ? [0, m] : [m, n];
    return die(by('random', m, n), () => random.call(battle, m, n), m === undefined ? [0.5, 0] : [(low + end) >> 1, low]);
  };
  battle.randomChance = (n, d) => die(by('chance', n, d), () => randomChance.call(battle, n, d), n * 2 >= d ? [true, false] : [false, true]);
  battle.sample = items => items[die(by('sample', items.length), () => items.indexOf(sample.call(battle, items)), [0, items.length - 1])];
  prng.shuffle = (list, start = 0, end = list.length) => {
    const was = list.slice(start, end), same = was.map((_, i) => i);
    const order = die(by('shuffle', was.length), () => { shuffle.call(prng, list, start, end); return list.slice(start, end).map(x => was.indexOf(x)); }, [same, same.toReversed()]);
    order.forEach((from, i) => { list[start + i] = was[from]; });
  };
}

const swapped = (battle, mon, field, value) => {
  const id = battle.toID(value);
  if (field === 'item') Object.assign(mon, { item: id, itemState: battle.initEffectState({ id, target: mon }) });
  else if (field === 'ability') Object.assign(mon, { ability: id, baseAbility: id, abilityState: battle.initEffectState({ id, target: mon }) });
  else if (field === 'moves') {
    // Showdown builds the slots itself. Those it had keep what they have used.
    const { baseMoveSlots } = new mon.constructor({ ...mon.set, moves: value }, mon.side);
    const slots = baseMoveSlots.map(slot => mon.baseMoveSlots.find(old => old.id === slot.id) || slot);
    if (!mon.transformed) mon.moveSlots = slots.slice();
    mon.baseMoveSlots = slots;
  } else if (field === 'pace') {
    // Ahead of everyone or behind them, among those of its priority, or this many times as fast.
    const { getActionSpeed } = mon;
    mon.getActionSpeed = () => (value === 'first' ? 1e5 : value === 'last' ? -1 : Math.round(getActionSpeed.call(mon) * value));
    mon.updateSpeed();
  } else {
    mon.set = { ...mon.set, [field]: value };
    if (field === 'happiness') mon.happiness = value;
  }
};

// What Showdown reads of each Pokemon's hidden set goes to `ask`: the events it looks for among its
// ability and its item, those it asks for by name, and its moves, nature and happiness.
function overReads(battle, places, ask) {
  const lookups = installClosedLookups(battle, ask);
  for (const mon of places.keys()) {
    const pid = places.get(mon), { getNature } = mon;
    lookups.hookMon(mon, pid);
    for (const field of ['moveSlots', 'happiness']) {
      let value = mon[field];
      Object.defineProperty(mon, field, { configurable: true, enumerable: true, set(v) { value = v; },
        get() { if (field === 'happiness' || battle.event?.id) ask(pid, `#${field}`); return value; } });
    }
    mon.getNature = function () { ask(pid, '#nature'); return getNature.call(this); };
  }
}

const DIVERGED = Symbol('diverged');

/**
 * The turns `first` to `last` of a trial, ready to be played again, or null where they cannot be.
 * `asked` holds what Showdown read of each Pokemon's hidden set up to the line `at` where they part
 * from the lines `wanted`: `{ pid, event, step }`, the step being the action during which it did.
 */
export async function turnsAgain(trial, first, last, channel, wanted, whose) {
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  const told = (log, from) => battleLines(extractChannelMessages(log.slice(from).join('\n'), [channel])[channel])
    .filter(line => first || !SOFT_PRETURN.has(line.split('|')[1]));
  const thrown = new Map(), asked = [], commands = [], steps = [];
  const rosterOf = battle => new Map(battle.sides.flatMap(side => side.pokemon.map(mon => [mon, `${side.id}:${rosterIndexOf(mon)}`])));
  let from = 0, quiet = false, parted = false;
  // The state before each action, so that a change can start where it first matters.
  const step = battle => {
    const engine = battle.__rng;
    quiet = true;
    delete battle.__rng;
    try {
      const { id, customRules } = battle.format;
      steps.push({ places: [...rosterOf(battle).values()], used: new Map([...thrown].map(([key, values]) => [key, values.length])), commands: commands.length,
        state: JSON.parse(JSON.stringify({ ...battle.toJSON(), ...(customRules && { formatid: `${id}@@@${customRules.join()}` }) })) });
    } finally { battle.__rng = engine; quiet = false; }
  };
  const start = { at: 0, line: undefined };
  // Past the line where they part nothing says what to change.
  const watch = battle => {
    if (!parted) Object.assign(start, follows(told(battle.log, from), wanted));
    parted ||= start.line !== undefined;
  };
  try {
    for (const command of trial.built.inputLog) {
      const b = stream.battle;
      if (steps.length && !b.ended && b.turn <= last && /^>p[12] /.test(command)) commands.push(command);
      await stream.write(command);
      const { battle } = stream;
      if (!battle?.p2?.team) continue;
      if (steps.length) watch(battle);
      if (steps.length && (parted || battle.turn > last || battle.ended)) break;
      if (steps.length || battle.turn !== first || first === 0 && battle.requestState !== 'teampreview') continue;
      from = first ? battle.log.lastIndexOf(`|turn|${first}`) + 1 : 0;
      step(battle);
      overDice(battle, (key, throwIt) => {
        const value = throwIt();
        if (!thrown.has(key)) thrown.set(key, []);
        thrown.get(key).push(value);
        return value;
      });
      overReads(battle, rosterOf(battle), (pid, event) => { if (!quiet && !parted) asked.push({ pid, event, step: steps.length - 1 }); });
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
    if (!steps.length || !parted) return null;
  } finally { stream.destroy(); await drain; }
  /**
   * How far the lines go with these changes, each `{ side, i, field, value }`, from this step on. One
   * of its moves can come with the `choice` its user then made. Of the dice that only a change
   * throws, those numbered in `other` come out another way than they likely would. The one named
   * by the field `next` acts next where the lines parted, whatever its Speed or its move. The one
   * named by `due` does where Speeds alone can bring that about.
   */
  const acted = new Set(wanted.slice(wanted.findLastIndex((line, k) => k < start.at && line.startsWith('|turn|')) + 1, start.at)
    .filter(line => /^\|(?:move|cant)\|/.test(line)).map(line => line.split('|')[2]).map(whose));
  const play = (changes, at = 0, other = [], ask, paced = false) => {
    const { state, used, places, commands: done } = steps[at];
    const battle = Battle.fromJSON({ ...state, log: state.log.slice(), sides: state.sides.map(side => ({ ...side,
      pokemon: side.pokemon.map(mon => ({ ...mon, set: { ...mon.set, moves: mon.set.moves.slice() } })) })) });
    printAsBefore(battle);
    battle.restart(() => {});
    const left = new Map([...thrown].map(([key, values]) => [key, values.slice(used.get(key) || 0)]));
    const odd = [];
    overDice(battle, (key, throwIt, outcomes) => {
      const values = left.get(key);
      return values?.length ? values.shift() : outcomes[Number(other.includes(odd.push(key) - 1))];
    });
    // Its place in the party changes with every switch.
    const party = new Map(battle.sides.flatMap(side => side.pokemon).map((mon, k) => [mon, places[k]]));
    let begun = false;
    if (ask) overReads(battle, party, (pid, event) => { if (begun) ask(pid, event); });
    const { runAction } = battle, so = () => ({ ...follows(told(battle.log, from), wanted), odd });
    const ahead = changes.find(x => x.field === 'next'), due = changes.find(x => x.field === 'due');
    // Speeds that give the order shown, as far as Speed decides it.
    if (due) {
      const { queue } = battle, { sort } = queue, pid = `${due.side}:${due.i}`;
      queue.sort = function () {
        const acts = this.list.filter(x => x.choice === 'move'), mine = acts.find(x => party.get(x.pokemon) === pid);
        if (mine && battle.turn === last) {
          const level = acts.filter(x => x !== mine && x.priority === mine.priority && (x.fractionalPriority || 0) === (mine.fractionalPriority || 0));
          const before = level.filter(x => acted.has(party.get(x.pokemon)));
          mine.speed = before.length ? Math.min(...before.map(x => x.speed)) - 0.5 : 1e5;
          for (const x of level) if (!before.includes(x) && x.speed >= mine.speed) x.speed = mine.speed - 1 / (2 + x.speed);
        }
        return sort.call(this);
      };
    }
    battle.runAction = function (action) {
      const { at, line } = so(), { list } = this.queue;
      if (line !== undefined) throw DIVERGED;
      const mine = ahead && at === start.at && party.get(action.pokemon) !== `${ahead.side}:${ahead.i}` ?
        list.findIndex(x => (x.choice === 'move' || x.choice === 'switch') && party.get(x.pokemon) === `${ahead.side}:${ahead.i}`) : -1;
      if (mine < 0) return runAction.call(this, action);
      const [now] = list.splice(mine, 1);
      list.unshift(action);
      return runAction.call(this, now);
    };
    try {
      const chosen = new Map(), aimed = new Map();
      for (const { side, i, field, value, choice } of changes) {
        if (field === 'next' || field === 'due') continue;
        const [mon] = [...party].find(([, pid]) => pid === `${side}:${i}`), speed = mon.getActionSpeed();
        if (value !== undefined && field !== 'aim') swapped(battle, mon, field, value);
        // Its Speed can still be what it was, with other points or another nature.
        if (paced && field !== 'pace' && mon.getActionSpeed() !== speed) swapped(battle, mon, 'pace', speed / mon.getActionSpeed());
        if (choice) chosen.set(`${side}:${mon.position}`, battle.toID(choice));
        if (field === 'aim') aimed.set(`${side}:${mon.position}`, value);
      }
      begun = at > 0;
      if (at) battle.turnLoop();
      // What they could choose can change as well: ask again as Showdown does when a turn ends.
      else if (chosen.size || changes.some(x => x.field === 'item' || x.field === 'ability')) for (const mon of battle.getAllActive()) {
        for (const slot of mon.moveSlots) Object.assign(slot, { disabled: false, disabledSource: '' });
        battle.runEvent('DisableMove', mon);
        for (const { id } of mon.moveSlots) battle.singleEvent('DisableMove', battle.dex.getActiveMove(id), null, mon);
      }
      if (!at) for (const [k, request] of battle.getRequests(battle.requestState).entries()) battle.sides[k].activeRequest = request;
      begun = true;
      for (const command of commands.slice(done)) {
        const [, side, text] = /^>(p[12]) (.*)$/.exec(command), parts = text.split(', ');
        if (battle.ended || battle.turn > last) break;
        const deciding = battle.turn === last && battle.requestState === 'move';
        if (deciding) for (const [k, part] of parts.entries()) if (aimed.has(`${side}:${k}`)) parts[k] = `${part.replace(/ [+-]?[12]$/, '')} ${aimed.get(`${side}:${k}`)}`;
        const k = deciding ? parts.findIndex((_, k) => chosen.has(`${side}:${k}`)) : -1;
        // Showdown says which target such a move takes.
        const tries = k < 0 ? [parts.join(', ')] : ['', ' 1', ' 2', ' -1', ' -2'].map(aim => parts.with(k, `move ${chosen.get(`${side}:${k}`)}${aim}`).join(', '));
        if (!tries.some(choice => battle.choose(side, choice))) return { at: -1, odd, refused: k >= 0 };
      }
    } catch (e) { if (e !== DIVERGED) return null; }
    try { return so(); } finally { battle.destroy(); }
  };
  /** What this Pokemon was as the first of these turns began, which can be other than its set says. */
  const now = (side, i) => steps[0].state.sides.flatMap(side => side.pokemon)[steps[0].places.indexOf(`${side}:${i}`)];
  /** Whether something that began on these turns puts another move in the place of the one it chose. */
  const overridden = (side, i) => {
    const [first, now] = [steps[0], steps.at(-1)].map(({ state, places }) => state.sides.flatMap(side => side.pokemon)[places.indexOf(`${side}:${i}`)]?.volatiles || {});
    return Object.keys(now).some(id => !first[id] && Dex.conditions.get(id).onOverrideAction);
  };
  return { start, steps: steps.length, wanted, asked, play, now, overridden };
}

// Many can say the same, as every nature that dislikes a taste does. Of the items a Pokemon
// could have held the furthest will do, and none where that explains it as well.
function distinct(found) {
  const alike = new Map();
  return found.sort((a, b) => (b.ordered || 0) - (a.ordered || 0) || b.at - a.at || b.hp - a.hp || a.changes.length - b.changes.length || a.odd.length - b.odd.length).filter(({ changes }) => {
    const key = changes.map(c => `${c.side}${c.i}${c.field}`).join(), item = changes.find(c => c.field === 'item'), times = alike.get(key) || 0;
    if (item && !item.value ? times < 4 : times >= (item ? 1 : 3)) alike.set(key, item && !item.value ? 4 : times);
    else alike.set(key, times + 1);
    return item && !item.value ? times < 4 : times < (item ? 1 : 3);
  });
}

/**
 * The changes that take the turns past the line they stopped on, the furthest first. `inputs` says
 * what may change by what was read: lists of `{ side, i, field, value }` to change together, each
 * with the step it matters from. Where none does it alone, more than one thing is wrong:
 *  - one that puts something else on that line may have uncovered another, so go on from there;
 *  - one that only threw dice of its own may have been stopped by another, which is then among
 *    what was read because of it (with `masked`);
 *  - a choice can be refused for what its user holds or is, or for what a foe is;
 *  - two that each do the same hide one another: take away both.
 */
export function explaining(again, inputs, { most = 600, deep = 3, wide = 6, next: actor } = {}) {
  const { start, wanted } = again, stops = id => id !== '' && wanted[start.at] === `|cant|${wanted[start.at].split('|')[2]}|${id}`, found = [], refused = new Map(), met = new Set([start.line]), silent = new Map(), nexts = new Map(), usual = new Map();
  let first = actor ? [{ ...actor, field: 'next' }] : [];
  let plays = 0;
  const names = ({ value, choice }) => [value, choice].filter(name => typeof name === 'string' && name);
  const clash = (a, b) => a.some(x => b.some(y => x.side === y.side && x.i === y.i && x.field === y.field));
  // What a play with these changes reads that the turn as it was did not, or not as often.
  const readsUsually = step => {
    if (!usual.has(step)) {
      const times = new Map();
      again.play(first, step, [], (pid, event) => times.set(pid + event, (times.get(pid + event) || 0) + 1));
      usual.set(step, times);
    }
    return usual.get(step);
  };
  const fresh = (reads, step) => {
    const seen = new Map();
    return reads.filter(({ pid, event }) => {
      seen.set(pid + event, (seen.get(pid + event) || 0) + 1);
      return seen.get(pid + event) > (readsUsually(step).get(pid + event) || 0);
    });
  };
  const ask = (changes, step) => {
    const reads = [], read = (pid, event) => reads.push({ pid, event, step });
    const choosers = changes.filter(x => x.choice).map(({ side, i }) => `${side}: ${again.now(side, i).set.name}`);
    let answer = null, odd = [], flips = [];
    // A die nobody threw before can also fall another way. Those its user throws for a choice that
    // was never shown would come after it, but for the one that stops it.
    for (let flip = -1; flip < flips.length && plays < most; flip++) {
      const other = flip < 0 ? [] : [flips[flip]];
      plays++;
      reads.length = 0;
      let to = again.play([...first, ...changes], step, other, read);
      // What it gave its holder besides was right: how fast it was.
      if (to && to.at < start.at && to.at >= 0 && changes.some(x => x.field === 'item' || x.field === 'ability')) {
        plays++;
        reads.length = 0;
        const kept = again.play([...first, ...changes], step, other, read, true);
        if (kept?.at > to.at) to = kept;
      }
      if (!to) break;
      if (!answer || to.at > answer.at) answer = { changes, other, ...to };
      if (flip < 0) {
        ({ odd } = to);
        const worth = key => { const [effect, who] = key.split('|').reverse(); return stops(effect) ? 2 : choosers.includes(who) ? -1 : Number(who !== ''); };
        flips = [...odd.keys()].filter(k => worth(odd[k]) >= 0).sort((a, b) => worth(odd[b]) - worth(odd[a])).slice(0, 4);
      }
      if (answer.at > start.at) break;
    }
    if (answer?.at > start.at) { found.push(answer); return; }
    if (answer?.refused) {
      const by = changes.find(x => x.choice), base = changes.filter(x => x !== by), key = JSON.stringify([base, by.side, by.i]);
      if (!refused.has(key)) refused.set(key, { by, base, step });
    }
    if (answer?.at !== start.at) return;
    if (answer.line === start.line) {
      // Something else may have stopped it, and Showdown then asked for that on its account.
      const more = changes.length === 1 ? fresh(reads, step) : [], kind = [...new Set(more.map(({ pid, event }) => pid + event))].sort().join();
      if (changes.length === 1 && (more.length || odd.length)) {
        if (!nexts.has(kind)) nexts.set(kind, inputs(more).filter(next => !next.late));
        const next = nexts.get(kind), key = [...next.map(x => x.changes.map(c => c.side + c.i + c.field + c.value)), ...odd].join();
        if ((next.length || odd.length) && !silent.has(key)) silent.set(key, { changes, step, next, odd });
      }
      return;
    }
    // One that gives itself away there explains nothing.
    if (met.has(answer.line) || changes.some(change => names(change).some(name => answer.line?.includes(name)))) return;
    met.add(answer.line);
    return { changes, step, reads };
  };
  // Where only the order is wrong, no other line needs a reason. Then either Speeds alone can give it,
  // or somebody chose another move than the trial has it choose, or has another priority with it.
  if (first.length && again.play(first, again.steps - 1)?.at > start.at) {
    first = [{ ...actor, field: 'due' }];
    plays += 2;
    const speeds = again.play(first)?.at > start.at;
    if (!speeds) for (const { changes, late } of inputs(again.asked.filter(({ event }) => /Priority/.test(event)))) if (!late) ask(changes, 0);
    return { plays, speeds, found: distinct(found) };
  }
  // A move that failed can have been aimed at anyone.
  const aims = actor && /^\|move\|[^|]*\|[^|]*\|\|/.test(wanted[start.at]) ? [1, 2, -1, -2].map(value => ({ step: 0, changes: [{ ...actor, field: 'aim', value }] })) : [];
  const singles = [...aims, ...inputs(again.asked)], soon = singles.filter(x => !x.late);
  let front = soon.map(({ step, changes }) => ask(changes, step)).filter(Boolean);
  for (let depth = 1; depth < deep && !found.length; depth++) {
    front = front.slice(0, wide).flatMap(({ changes, step, reads }) => inputs(reads).filter(next => !next.late && !clash(next.changes, changes))
      .map(next => ask([...changes, ...next.changes], Math.min(step, next.step))).filter(Boolean));
  }
  const less = singles.filter(({ changes: [{ field, value }] }) => field === 'ability' || field === 'item' && !value);
  if (!found.length) for (const { by, base } of [...refused.values()].slice(0, wide)) {
    const choices = soon.filter(({ changes: [x] }) => x.choice && x.side === by.side && x.i === by.i);
    const freed = less.filter(next => { plays++; const to = again.play([...first, ...base, by, ...next.changes]); return to && !to.refused; });
    for (const next of freed.slice(0, 2)) for (const { changes } of choices) ask([...base, ...next.changes, ...changes], 0);
  }
  if (!found.length) for (const { changes, step, next: nexts } of [...silent.values()].sort((a, b) => Math.sign(b.odd.length) - Math.sign(a.odd.length)).slice(0, 2 * wide)) {
    for (const next of nexts) if (!clash(next.changes, changes)) ask([...changes, ...next.changes], Math.min(step, next.step));
  }
  if (!found.length) for (const { changes, step, late } of singles) if (late) ask(changes, step);
  if (!found.length) {
    for (const [k, a] of less.entries()) for (const b of less.slice(0, k)) if (!clash(a.changes, b.changes)) ask([...a.changes, ...b.changes], Math.min(a.step, b.step));
  }
  // The order has to come out with it as well: as it is, or with other Speeds, or else with
  // another choice of somebody.
  const due = actor && { ...actor, field: 'due' }, passes = (changes, step, other) => { plays++; return again.play(changes, step, other)?.at > start.at; };
  const ordered = (changes, other) => (passes(changes, 0, other) ? 2 : Number(passes([due, ...changes], 0, other)));
  if (due) for (const cause of found.slice(0, 40)) cause.ordered = ordered(cause.changes, cause.other);
  const causes = distinct(found);
  if (due && causes.length && !causes[0].ordered) for (const { changes, late } of inputs(again.asked.filter(({ event }) => /Priority/.test(event)))) {
    const all = [...causes[0].changes, ...changes];
    if (late || clash(changes, causes[0].changes) || !ordered(all, causes[0].other)) continue;
    causes.unshift({ ...causes[0], changes: all });
    break;
  }
  return { plays, found: causes };
}
