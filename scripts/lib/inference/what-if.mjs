/**
 * What a turn would have printed with one hidden thing changed.
 *
 * A trial stops where the simulator prints another line than the replay. Play just
 * that turn again from the trial's own state, with its choices and dice, once for each
 * change worth asking about, and see how far the replay's lines go then. Showdown
 * answers, so no effect needs a rule here for how it works.
 *
 * The earlier turns are not played again and the change may disturb them: an answer
 * only orders the trials to come. It never rules anything out.
 */
import { createRequire } from 'module';
import { battleLines } from '../protocol.mjs';
import { SOFT_PRETURN, sameButHp } from '../reconstruct.mjs';
import { printAsBefore } from '../historical-printing.mjs';
import { installClosedLookups, rosterIndexOf } from './equipment.mjs';

const { Battle, BattleStream } = createRequire(import.meta.url)('pokemon-showdown');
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

// Every die goes by what throws it. A change can add or drop one, so a play with a change
// finds its dice by that and not by their number.
function overDice(battle, die) {
  const { random, randomChance, sample } = battle, { prng } = battle, { shuffle } = prng;
  const by = (...what) => [...what, battle.activeMove?.id, battle.activePokemon?.fullname, battle.effect?.id].join('|');
  battle.random = (m, n) => die(by('random', m, n), () => random.call(battle, m, n), high => (high ? (n ?? m) - 1 : n === undefined ? 0 : m));
  battle.randomChance = (n, d) => die(by('chance', n, d), () => randomChance.call(battle, n, d), high => high);
  battle.sample = items => items[die(by('sample', items.length), () => items.indexOf(sample.call(battle, items)), high => (high ? items.length - 1 : 0))];
  prng.shuffle = (list, start = 0, end = list.length) => {
    const was = list.slice(start, end);
    const order = die(by('shuffle', was.length), () => { shuffle.call(prng, list, start, end); return list.slice(start, end).map(x => was.indexOf(x)); },
      high => was.map((_, i) => (high ? was.length - 1 - i : i)));
    order.forEach((from, i) => { list[start + i] = was[from]; });
  };
}

/** The turn a trial stopped on, ready to be played again, or null where it cannot be. */
export async function turnAgain(trial, turn, channel) {
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  const told = (log, from) => battleLines(extractChannelMessages(log.slice(from).join('\n'), [channel])[channel])
    .filter(line => turn || !SOFT_PRETURN.has(line.split('|')[1]));
  const thrown = new Map(), asked = [], commands = [];
  let saved, from = 0, places, lines;
  try {
    for (const command of trial.built.inputLog) {
      const b = stream.battle;
      if (saved && !b.ended && b.turn === turn && /^>p[12] /.test(command)) commands.push(command);
      await stream.write(command);
      const { battle } = stream;
      if (!battle?.p2?.team) continue;
      if (saved && (battle.turn > turn || battle.ended)) break;
      if (saved || battle.turn !== turn || turn === 0 && battle.requestState !== 'teampreview') continue;
      from = turn ? battle.log.lastIndexOf(`|turn|${turn}`) + 1 : 0;
      places = new Map(battle.sides.flatMap(side => side.pokemon.map((mon, i) => [`${side.id}:${rosterIndexOf(mon)}`, i])));
      const engine = battle.__rng;
      delete battle.__rng;
      try {
        const { id, customRules } = battle.format;
        saved = JSON.stringify({ ...battle.toJSON(), ...(customRules && { formatid: `${id}@@@${customRules.join()}` }) });
      } finally { battle.__rng = engine; }
      overDice(battle, (key, throwIt) => {
        const value = throwIt();
        if (!thrown.has(key)) thrown.set(key, []);
        thrown.get(key).push(value);
        return value;
      });
      const lookups = installClosedLookups(battle, (pid, event) => asked.push({ pid, event, at: battle.log.length }));
      for (const side of battle.sides) for (const mon of side.pokemon) lookups.hookMon(mon, `${side.id}:${rosterIndexOf(mon)}`);
    }
    if (!saved) return null;
    lines = told(stream.battle.log, from);
    // Where in the turn's own lines a question was asked.
    const seen = new Map();
    for (const ask of asked) {
      if (!seen.has(ask.at)) seen.set(ask.at, told(stream.battle.log.slice(0, ask.at), from).length);
      ask.line = seen.get(ask.at);
    }
  } finally { stream.destroy(); await drain; }
  const state = JSON.parse(saved);
  /** The lines of the turn with these changes, each `{ side, i, field, value }`. A die that only a change throws comes out low, or high. */
  const play = (changes, high = false) => {
    const battle = Battle.fromJSON(structuredClone(state));
    printAsBefore(battle);
    battle.restart(() => {});
    const left = new Map([...thrown].map(([key, values]) => [key, values.slice()]));
    let odd = 0;
    overDice(battle, (key, throwIt, other) => {
      const values = left.get(key);
      if (values?.length) return values.shift();
      odd++;
      return other(high);
    });
    try {
      for (const { side, i, field, value } of changes) {
        const mon = battle[side].pokemon[places.get(`${side}:${i}`)], id = battle.toID(value);
        if (field === 'item') Object.assign(mon, { item: id, itemState: battle.initEffectState({ id, target: mon }) });
        else if (field === 'ability') Object.assign(mon, { ability: id, baseAbility: id, abilityState: battle.initEffectState({ id, target: mon }) });
      }
      for (const command of commands) {
        const [, side, choice] = /^>(p[12]) (.*)$/.exec(command);
        if (battle.ended || battle.turn > turn || !battle.choose(side, choice)) break;
      }
      return { lines: told(battle.log, from), odd };
    } catch { return null; } finally { battle.destroy(); }
  };
  /** What this Pokemon holds as the turn begins, which can be other than its set says. */
  const now = (side, i) => state.sides.find(x => x.id === side)?.pokemon[places.get(`${side}:${i}`)];
  return { lines, asked, play, now };
}
