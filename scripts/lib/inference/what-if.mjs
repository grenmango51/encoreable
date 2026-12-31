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

const shareLeft = line => { const [, hp, most] = /(\d+)\/(\d+)/.exec(line) || []; return most ? hp / most : 0; };

/** How far these lines follow the replay's: up to a line that differs in more than HP. */
export function follows(lines, wanted) {
  let at = 0;
  while (at < wanted.length && at < lines.length && (lines[at] === wanted[at] || sameButHp(wanted[at], lines[at]))) at++;
  return { at, line: lines[at] };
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
  battle.randomChance = (n, d) => die(by('chance', n, d), () => randomChance.call(battle, n, d), n >= d ? [true] : n <= 0 ? [false] : n * 2 >= d ? [true, false] : [false, true]);
  battle.sample = items => items[die(by('sample', items.length), () => items.indexOf(sample.call(battle, items)), [...new Set([0, items.length - 1, items.length >> 1, items.length * 3 >> 2])])];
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
 * The lines `after` them show moves that have to be open to their users then.
 */
export async function turnsAgain(trial, first, last, channel, wanted, after = []) {
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  const told = (log, from) => battleLines(extractChannelMessages(log.slice(from).join('\n'), [channel])[channel])
    .filter(line => first || !SOFT_PRETURN.has(line.split('|')[1]));
  const thrown = new Map(), dice = [], asked = [], commands = [], steps = [];
  const rosterOf = battle => new Map(battle.sides.flatMap(side => side.pokemon.map(mon => [mon, `${side.id}:${rosterIndexOf(mon)}`])));
  // Whom a name in the lines stands for.
  const names = new Map(), whose = ident => names.get(ident?.replace(/^(p[12])[a-d]?: /, '$1: '));
  let from = 0, quiet = false, parted = false;
  const start = { at: 0, line: undefined };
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
      for (const [mon, pid] of rosterOf(battle)) names.set(mon.fullname, pid);
      step(battle);
      overDice(battle, (key, throwIt, outcomes) => {
        const value = throwIt();
        // Those after the lines parted say nothing about how the right ones went on.
        if (parted) return value;
        if (!thrown.has(key)) thrown.set(key, []);
        dice.push({ turn: battle.turn, key, nth: thrown.get(key).length, value, outcomes, step: steps.length - 1 });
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
    if (!steps.length) return null;
  } finally { stream.destroy(); await drain; }
  /**
   * How far the lines go with these changes, each `{ side, i, field, value }`, from this step on. One
   * of its moves can come with the `choice` its user then made. Of the dice that only a change
   * throws, `other` says by number which come out another way than they likely would, and which way. The one named
   * by the field `next` acts next where the lines parted, whatever its Speed or its move. The one
   * named by `due` does where Speeds alone can bring that about: `reach` says for each how many
   * times as slow and as fast it can be.
   */
  const open = [...Map.groupBy(after.slice(0, after.findIndex(line => /^\|(?:switch|drag|cant)\|/.test(line)) >>> 0).filter(line => line.startsWith('|move|') && !line.includes('[from]')), line => line.split('|')[2])]
    .map(([ident, [line]]) => [whose(ident), Dex.toID(line.split('|')[3])]);
  const acted = new Set(wanted.slice(wanted.findLastIndex((line, k) => k < start.at && line.startsWith('|turn|')) + 1, start.at)
    .filter(line => /^\|(?:move|cant)\|/.test(line)).map(line => whose(line.split('|')[2])));
  const play = (changes, at = 0, other = {}, ask, paced = false) => {
    const { state, used, places, commands: done } = steps[at];
    const battle = Battle.fromJSON({ ...state, log: state.log.slice(), sides: state.sides.map(side => ({ ...side,
      pokemon: side.pokemon.map(mon => ({ ...mon, set: { ...mon.set, moves: mon.set.moves.slice() } })) })) });
    printAsBefore(battle);
    battle.restart(() => {});
    const left = new Map([...thrown].map(([key, values]) => [key, values.slice(used.get(key) || 0)]));
    const odd = [];
    overDice(battle, (key, throwIt, outcomes) => {
      const values = left.get(key);
      return values?.length ? values.shift() : outcomes[other[odd.push(key) - 1] || 0];
    });
    // Its place in the party changes with every switch.
    const party = new Map(battle.sides.flatMap(side => side.pokemon).map((mon, k) => [mon, places[k]]));
    let begun = false;
    // The HP goes where the replay has it, whatever the spreads give so far. How far off they
    // are says which of two changes fits the hits better.
    const amiss = { hp: Infinity, off: 0 };
    for (const mon of party.keys()) for (const [way, kind] of [['damage', '-damage'], ['heal', '-heal']]) {
      const change = mon[way];
      mon[way] = function (amount, ...rest) {
        const { at: k, line } = so(), [, what, whom, shown] = line === undefined && wanted[k]?.split('|') || [];
        if (what !== kind || whom !== `${this}` || !(amount > 0)) return change.call(this, amount, ...rest);
        const left = shareLeft(shown), sign = way === 'heal' ? 1 : -1, gives = Math.min(Math.max(this.hp + sign * Math.trunc(amount), 0), this.maxhp) / this.maxhp;
        const hp = left && Math.min(Math.max(Math.round(left * this.maxhp), 1), this.maxhp);
        if (Math.abs(gives - left) > 0.01) Object.assign(amiss, { hp: Math.min(amiss.hp, k), off: amiss.off + Math.abs(gives - left) });
        if (sign * (hp - this.hp) <= 0) this.hp = hp - sign;
        return change.call(this, sign * (hp - this.hp), ...rest);
      };
    }
    if (ask) overReads(battle, party, (pid, event) => { if (begun) ask(pid, event); });
    const { runAction } = battle, so = () => ({ ...follows(told(battle.log, from), wanted), ...amiss, odd, barred: battle.turn > last && barred(party) });
    const barred = party => open.some(([pid, move]) => [...party].find(([, id]) => id === pid)?.[0].moveSlots.some(slot => slot.id === move && slot.disabled));
    const ahead = changes.find(x => x.field === 'next'), due = changes.find(x => x.field === 'due');
    // Speeds that give the order shown, as far as Speed decides it and those can have them.
    if (due) {
      const { queue } = battle, { sort } = queue;
      queue.sort = function () {
        const acts = this.list.filter(x => x.choice === 'move'), mine = acts.find(x => party.get(x.pokemon) === `${due.side}:${due.i}`);
        if (mine && battle.turn === last) {
          const level = acts.filter(x => x !== mine && x.priority === mine.priority && (x.fractionalPriority || 0) === (mine.fractionalPriority || 0));
          const [before, after] = [true, false].map(done => level.filter(x => acted.has(party.get(x.pokemon)) === done));
          const span = x => due.reach(party.get(x.pokemon)).map(times => x.speed * times).sort((a, b) => a - b);
          const least = Math.max(span(mine)[0], ...after.map(x => span(x)[0])), most = Math.min(span(mine)[1], ...before.map(x => span(x)[1]));
          if (least <= most) {
            const at = Math.min(Math.max(mine.speed, least), most);
            for (const x of before) x.speed = Math.max(x.speed, at) + 0.5;
            for (const x of after) x.speed = Math.min(x.speed, at) - 0.5;
            mine.speed = at;
          }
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
      for (const { side, i, field, value, choice, nth, to } of changes) {
        if (field === 'die') left.get(value)[nth - (used.get(value) || 0)] = to;
        if (side === undefined || field === 'next' || field === 'due') continue;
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
  return { start, steps: steps.length, wanted, asked, dice, whose, play, now, overridden };
}

// Many can say the same, as every nature that dislikes a taste does. Of the items a Pokemon could
// have held none will do as well, and before it the two that leave the hits closest to the replay's.
function distinct(found) {
  const alike = new Map();
  return found.sort((a, b) => Number(a.barred || false) - Number(b.barred || false) || (b.ordered || 0) - (a.ordered || 0) || b.at - a.at ||
    b.hp - a.hp || a.off - b.off || a.changes.length - b.changes.length || a.odd.length - b.odd.length).filter(({ changes }) => {
    const key = changes.map(c => `${c.side}${c.i}${c.field}`).join(), item = changes.find(c => c.field === 'item'), times = alike.get(key) || 0;
    alike.set(key, item && !item.value ? 9 : times + 1);
    return times < (item ? 2 : 3) || item && !item.value;
  });
}

const who = x => `${x.side}:${x.i}`, same = (a, b) => a.length === b.length && a.every((x, k) => who(x) === who(b[k]) && x.field === b[k].field && String(x.value) === String(b[k].value) && x.choice === b[k].choice), clash = (a, b) => a.some(x => b.some(y => who(x) === who(y) && x.field === y.field));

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
export function explaining(again, inputs, { reach, most = 400, share = 200, deep = 3, wide = 6 } = {}) {
  const { start, wanted } = again, line = wanted[start.at], acts = /^\|(?:move|switch|cant)\|/.test(line) && again.whose(line.split('|')[2]);
  const [side, i] = acts ? acts.split(':') : [], actor = acts && { side, i: Number(i) }, due = { ...actor, field: 'due', reach };
  const found = [], near = [], met = new Set([start.line]), refused = new Map(), silent = new Map();
  let first = actor ? [{ ...actor, field: 'next' }] : [], plays = 0, limit = most;
  const kindOf = line => line?.split('|')[1];
  // The furthest that a play with these changes gets. A die nobody threw before can also fall another
  // way. Those its user throws for a choice that was never shown would come after it, but for the
  // one that stops it.
  const attempt = (changes, step, reads = [], known) => {
    const choosers = changes.filter(x => x.choice).map(({ side, i }) => `${side}: ${again.now(side, i).set.name}`);
    const worth = key => { const [effect, by] = key.split('|').reverse(); return effect && line === `|cant|${line.split('|')[2]}|${effect}` ? 2 : choosers.includes(by) ? -1 : Number(by !== ''); };
    const play = (other, paced) => { plays++; reads.length = 0; return again.play([...first, ...changes], step, other, (pid, event) => reads.push({ pid, event, step }), paced); };
    let best = null;
    const ways = [known || {}];
    for (let k = 0; k < ways.length && plays < limit; k++) {
      let to = play(ways[k]);
      // What it gave its holder besides was right: how fast it was.
      if (to?.at >= 0 && to.at < start.at && changes.some(x => x.field === 'item' || x.field === 'ability')) {
        const kept = play(ways[k], true);
        if (kept?.at > to.at) to = kept;
      }
      if (!to) break;
      if (!best || to.at > best.at) best = { ...to, changes, other: ways[k] };
      if (best.at > start.at) break;
      if (!k && !known) ways.push(...[...to.odd.keys()].filter(n => worth(to.odd[n]) >= 0).sort((a, b) => worth(to.odd[b]) - worth(to.odd[a])).slice(0, 4)
        .flatMap(n => (to.odd[n].includes('|sample|') ? [1, 2, 3] : [1]).map(way => ({ [n]: way }))));
    }
    return best;
  };
  // What it reads that the turn as it was did not, or not as often.
  const usual = new Map(), fresh = (reads, step) => {
    if (!usual.has(step)) { const list = []; again.play(first, step, {}, (pid, event) => list.push(pid + event)); usual.set(step, list); }
    const left = Map.groupBy(usual.get(step), x => x);
    return reads.filter(({ pid, event }) => !left.get(pid + event)?.pop());
  };
  const ask = (changes, step) => {
    if (plays >= limit) return;
    const reads = [], to = attempt(changes, step, reads);
    if (to?.at > start.at) { found.push(to); return; }
    if (to?.refused) {
      const by = changes.find(x => x.choice), base = changes.filter(x => x !== by), key = JSON.stringify([base, who(by)]);
      if (!refused.has(key)) refused.set(key, { by, base });
    }
    if (to?.at !== start.at) return;
    if (to.line === start.line) {
      const more = changes.length === 1 ? fresh(reads, step) : [];
      const key = [...new Set(more.map(({ pid, event }) => pid + event)), ...to.odd].sort().join();
      if (key && changes.length === 1 && !silent.has(key)) silent.set(key, { changes, step, more, odd: to.odd });
      return;
    }
    // The trial already had a die fall every way that shows.
    if (met.has(to.line) || changes[0].field === 'die' && changes.length === 1) return;
    met.add(to.line);
    // One that gives itself away there explains nothing, unless somebody else was first with the like.
    if (!changes.some(({ field, value, choice }) => field !== 'die' && [value, choice].some(name => name && typeof name === 'string' && to.line?.includes(name)))) return { changes, step, reads, about: (to.line?.match(/p[12][a-d]?: [^|]+/g) || []).map(again.whose) };
    if (kindOf(to.line) === kindOf(line) && changes.every(x => x.field === 'item')) near.push(to);
  };
  const together = (a, b) => (clash(a.changes, b.changes) ? undefined : ask([...a.changes, ...b.changes], Math.min(a.step, b.step)));
  const ordering = () => inputs(again.asked.filter(({ event }) => /Priority|ModifySpe/.test(event))).filter(x => !x.late);
  // Where only the order is wrong, no line needs a reason. Then either Speeds alone can give it, or
  // somebody chose another move than the trial has it choose, or acts sooner or later with it.
  const ahead = actor && attempt([], again.steps - 1);
  if (ahead?.at > start.at) {
    first = [due];
    if (attempt([], 0, [], ahead.other)?.at > start.at) return { plays, found, all: found };
    for (const { changes } of ordering()) ask(changes, 0);
    return { plays, found: distinct(found), all: found };
  }
  // A move that failed can have been aimed at anyone.
  const aims = actor && /^\|move\|[^|]*\|[^|]*\|\|/.test(line) ? [1, 2, -1, -2].map(value => ({ step: 0, changes: [{ ...actor, field: 'aim', value }] })) : [];
  const dice = again.dice.filter(die => die.turn === again.dice.at(-1).turn && (/\|(?:chance|sample)\|/.test(die.key) || die.key.includes('|random|100||'))).slice(-10)
    .flatMap(({ key, nth, value, outcomes, step }) => (typeof value === 'number' && !key.includes('|sample|') ? [value < 50 ? 99 : 0] : outcomes.filter(x => x !== value))
      .map(to => ({ step, changes: [{ field: 'die', value: key, nth, to }] })));
  const singles = [...aims, ...dice, ...inputs(again.asked)], soon = singles.filter(x => !x.late);
  const isLess = ({ changes: [{ field, value }] }) => field === 'ability' || field === 'item' && !value, less = singles.filter(isLess);
  let front = soon.map(({ step, changes }) => ask(changes, step)).filter(Boolean);
  // Each way that more than one can be wrong gets its share of plays.
  for (const pair of [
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
    () => { for (const x of silent.values()) for (const next of inputs(x.more)) if (isLess(next)) together(x, next); },
    () => {
      for (const { by, base } of [...refused.values()].slice(0, wide)) {
        const own = inputs([{ pid: who(by), event: '#item:*', step: 0 }]).filter(isLess);
        const freed = [...own, ...less.filter(x => !own.some(y => same(x.changes, y.changes)))].filter(next => { const to = attempt([...base, by, ...next.changes], 0, [], {}); return to && !to.refused; });
        for (const next of freed.slice(0, 2)) for (const choice of soon) if (choice.changes[0].choice && who(choice.changes[0]) === who(by)) front.unshift(together({ changes: [...base, ...next.changes], step: 0 }, choice));
        front = front.filter(Boolean);
      }
    },
    () => {
      for (let depth = 1; depth < deep && !found.length; depth++) front = front.slice(0, wide).flatMap(x => {
        const next = [...inputs(x.reads).filter(next => !next.late), ...less];
        // What was asked before of the ones that line is about counts again as well.
        return [...next, ...soon.filter(({ changes }) => x.about.includes(who(changes[0])) && !next.some(n => same(n.changes, changes)))].map(next => together(x, next)).filter(Boolean);
      });
    },
    () => {
      for (const x of [...silent.values()].sort((a, b) => Math.sign(b.odd.length) - Math.sign(a.odd.length)).slice(0, 2 * wide)) for (const next of inputs(x.more)) if (!next.late) together(x, next);
    },
    () => { for (const [k, a] of less.entries()) for (const b of less.slice(0, k)) together(a, b); },
    () => { for (const { changes, step, late } of singles) if (late) ask(changes, step); },
  ]) {
    if (found.length) break;
    limit = plays + share;
    pair();
  }
  limit = Infinity;
  // The order has to come out with it as well: as it is, or with other Speeds, or else with
  // another choice of somebody.
  const all = found.length ? found : near.slice(0, 2);
  if (!actor) return { plays, found: distinct(all), all };
  const ordered = (changes, other) => [[], [due]].findIndex(way => { first = way; plays++; return again.play([...way, ...changes], 0, other)?.at > start.at; }) + 1;
  for (const cause of found.slice(0, 40)) cause.ordered = [0, 2, 1][ordered(cause.changes, cause.other)];
  const causes = distinct(all), [top] = causes;
  if (top && !top.ordered && found.length) for (const { changes } of ordering()) {
    if (clash(changes, top.changes) || !ordered([...top.changes, ...changes], top.other)) continue;
    causes[0] = { ...top, ordered: 1, changes: [...top.changes, ...changes] };
    break;
  }
  return { plays, found: causes, all };
}
