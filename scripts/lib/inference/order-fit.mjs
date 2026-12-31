/**
 * Every order by Speed that a replay shows, read in one play of a trial.
 *
 * Showdown puts what goes by Speed in order in one place: the actions of a turn, what comes
 * with an entrance, the effects at the end of a turn, the damage of the weather. Where two
 * that only Speed could tell apart both print something, the replay says which was at least
 * as fast. On the turn where the trial prints another line, the lines still to come say who
 * should have been next.
 *
 * How fast each would have been then with other points comes from Showdown as well, so boosts,
 * items, Tailwind and Trick Room need no rule here. This only proposes Speeds to try.
 */
import { createRequire } from 'module';
import { battleLines } from '../protocol.mjs';
import { SOFT_PRETURN } from '../reconstruct.mjs';
import { rosterIndexOf } from './equipment.mjs';

const { BattleStream } = createRequire(import.meta.url)('pokemon-showdown');
const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');

const SHOWS = /^\|(?!debug\||split\||t:\||upkeep|turn\|)-?[a-z]+\|/;
const ACTIONS = new Set(['move', 'switch', 'instaswitch', 'revivalblessing', 'megaEvo', 'megaEvoX', 'megaEvoY', 'terastallize', 'runDynamax', 'runSwitch']);

/**
 * `speeds(pid)` gives the sets a Pokemon could have for its Speed, slowest first, or nothing where
 * it is known. Returns `{ pairs, wrong }`: `pairs` of `{ first, second, tables, strict, turn }`,
 * the first at least as fast as the second (faster, where `strict`), each table with a Speed for
 * each of those sets. `wrong` holds the two in the wrong order where the trial left the replay, if
 * it was that. Hand the same `tables` to each reading of trials that differ only in Speed.
 */
export async function ordersShown(trial, turns, channel, { turn: last, index }, speeds, tables = new Map()) {
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  const pairs = [], copied = new Map(), roster = new Map(), tableOf = new WeakMap();
  let from = 0, units = [], wrong = null, over = false;
  const pidOf = mon => copied.get(mon) || `${mon.side.id}:${rosterIndexOf(mon)}`;
  // Its Speed there with each set it could have. The table is the same one wherever it has the
  // same boosts, item and field, which tells that two orders are of one pair.
  const paces = (battle, mon) => {
    const pid = pidOf(mon), sets = speeds(pid) || [null], { spe } = mon.storedStats;
    const at = set => {
      if (set) mon.storedStats.spe = battle.statModify(mon.species.baseStats, { ...mon.set, ...set }, 'spe');
      return mon.getActionSpeed();
    };
    try {
      const key = [pid, mon.species.id, ...[0, sets.length >> 1, sets.length - 1].map(k => at(sets[k]))].join();
      if (!tables.has(key)) tables.set(key, sets.map(at));
      return tables.get(key);
    } finally { mon.storedStats.spe = spe; }
  };
  const holderOf = x => [x, x.pokemon, x.effectHolder].find(mon => mon?.getActionSpeed);
  const behind = (list, x) => list.filter(y => y !== x && (x.order || 0) === (y.order || 0) && (x.priority || 0) === (y.priority || 0) && holderOf(y) && holderOf(y) !== holderOf(x));
  // One of what was sorted runs: `rest` are those that only Speed put behind it.
  const unit = (battle, x, rest, sort, work) => {
    const { log } = battle, seen = { mon: holderOf(x), sub: x.subOrder || 0, sort, from: log.length, active: battle.sides.flatMap(side => side.active).filter(Boolean) };
    units.push(seen);
    try { return work(); } finally {
      seen.to = log.length;
      if (log.slice(seen.from, seen.to).some(line => SHOWS.test(line))) {
        seen.table = tableOf.get(x) || paces(battle, seen.mon);
        seen.rest = rest.map(y => ({ mon: holderOf(y), sub: y.subOrder || 0, table: tableOf.get(y) || paces(battle, holderOf(y)) }));
      } else units.splice(units.indexOf(seen), 1);
    }
  };
  const add = (a, b, turn) => {
    const [first, second] = [a, b].map(x => pidOf(x.mon)), [one, two] = [a.table, b.table];
    if (first === second || one.length === 1 && two.length === 1 || pairs.some(x => x.tables[0] === one && x.tables[1] === two)) return;
    pairs.push({ first, second, tables: [one, two], strict: a.sub > b.sub, turn });
  };
  // The orders of a turn that is over. On the last one only those before it went wrong count,
  // and then what the replay has next.
  const read = battle => {
    const { turn } = battle, wanted = turns[turn] || [];
    const told = to => battleLines(extractChannelMessages(battle.log.slice(from, to).join('\n'), [channel])[channel])
      .filter(line => turn || !SOFT_PRETURN.has(line.split('|')[1])).length;
    const said = turn < last ? units : units.filter(x => told(x.to) <= index);
    for (const [k, a] of said.entries()) for (const b of a.rest) if (said.some((x, n) => n > k && x.sort === a.sort && x.mon === b.mon)) add(a, b, turn);
    if (turn < last) return;
    for (const x of units.filter(x => told(x.from) === index && told(x.to) > index).reverse()) {
      // A switch is that of the one going out.
      const about = line => {
        const [, kind, who = ''] = line.split('|'), of = /\[of\] (p[12][a-d]: [^|]*)/.exec(line)?.[1];
        return [who, of].map(name => name && (/^(?:switch|drag)$/.test(kind) && x.active.find(mon => mon.getSlot() === name.slice(0, 3)) || roster.get(name.replace(/^(p[12])[a-d]?: /, '$1: '))));
      };
      const next = x.sort === 'queue' ? wanted.slice(index).filter(line => /^\|(?:move|cant|switch|drag|-terastallize|detailschange)\|/.test(line) && !line.includes('[from]')) : wanted.slice(index);
      const order = [];
      for (const line of next) { const y = about(line).map(mon => [x, ...x.rest].find(y => y.mon === mon)).find(Boolean); if (y && !order.includes(y)) order.push(y); else if (!y && !order.length) break; }
      if (!order.length || order[0] === x) continue;
      wrong = [order[0], x].map(y => pidOf(y.mon));
      for (const y of [x, ...x.rest]) if (y !== order[0]) add(order[0], y, turn);
      for (const [k, y] of order.entries()) if (k > 1) add(order[k - 1], y, turn);
      break;
    }
  };
  const hook = battle => {
    const { speedSort, eachEvent, runAction, endTurn, getActionSpeed } = battle;
    for (const mon of battle.sides.flatMap(side => side.pokemon)) {
      roster.set(mon.fullname, mon);
      const { transformInto, clearVolatile } = mon;
      mon.transformInto = function (target, ...rest) { const did = transformInto.call(this, target, ...rest); if (did) copied.set(this, pidOf(target)); return did; };
      mon.clearVolatile = function (...rest) { copied.delete(this); return clearVolatile.apply(this, rest); };
    }
    // Up to Gen 7 an action keeps the Speed its user had as the turn began.
    battle.getActionSpeed = function (action) {
      getActionSpeed.call(this, action);
      if (action.pokemon && ACTIONS.has(action.choice)) tableOf.set(action, paces(this, action.pokemon));
    };
    battle.speedSort = function (list, comparator) {
      speedSort.call(this, list, ...comparator ? [comparator] : []);
      if (comparator || !list.some(x => x.effectHolder)) return;
      const sort = {}, all = list.slice();
      for (const [k, handler] of all.entries()) {
        if (!holderOf(handler) || !behind(all, handler).length) continue;
        const rest = behind(all.slice(k + 1), handler);
        for (const call of ['callback', 'end']) {
          const work = handler[call];
          if (typeof work === 'function') handler[call] = function (...args) { return unit(battle, handler, rest, sort, () => work.apply(this, args)); };
        }
      }
    };
    battle.eachEvent = function (id, ...args) {
      const sort = {}, left = this.getAllActive(), outer = this.runEvent;
      this.runEvent = function (event, mon, ...rest) {
        if (event !== id || !left.includes(mon)) return outer.call(this, event, mon, ...rest);
        left.splice(left.indexOf(mon), 1);
        return unit(this, mon, left.slice(), sort, () => outer.call(this, event, mon, ...rest));
      };
      try { return eachEvent.call(this, id, ...args); } finally { this.runEvent = outer; }
    };
    battle.runAction = function (action) {
      const work = () => runAction.call(this, action);
      return action.pokemon && ACTIONS.has(action.choice) ? unit(this, action, behind(this.queue.list, action), 'queue', work) : work();
    };
    battle.endTurn = function () {
      if (!over) read(this);
      over ||= this.turn >= last;
      endTurn.call(this);
      [from, units] = [this.log.length, []];
    };
  };
  try {
    for (const command of trial.built.inputLog) {
      await stream.write(command);
      const { battle } = stream;
      if (!roster.size && battle?.p2?.team) hook(battle);
      if (over) break;
    }
    if (!over && stream.battle?.p2?.team) read(stream.battle);
    return { pairs, wrong };
  } finally { stream.destroy(); await drain; }
}
