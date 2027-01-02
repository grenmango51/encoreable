/**
 * What one of Showdown's functions would do, without it happening. It runs on proxies of the battle: a read goes
 * to the battle, and the first write to an object makes a copy of it that lasts for the call, so the function goes
 * on as if its writes had happened. A call ends at the first die it throws whose face it is not given.
 */
class Stop extends Error {}

const RAW = Symbol('raw');
export const raw = x => (x !== null && (typeof x === 'object' || typeof x === 'function') && x[RAW]) || x;
const WRITES = new Set(['set', 'delete', 'clear', 'add']);
const DICE = new Set(['random', 'randomChance', 'sample', 'shuffle']);
// Numbers of a Pokemon no log states: its HP can be tried at every figure the log allows, its stats cannot.
const HEALTH = new Set(['hp', 'maxhp', 'baseMaxhp']);
const STATS = new Set(['storedStats', 'baseStoredStats', 'speed']);
const MOVES = new Set(['moveSlots', 'baseMoveSlots']);
// What Showdown sets for the length of an event and puts back, and its count of effects started.
const PASSING = new Set(['event', 'effect', 'effectState', 'eventDepth', 'effectOrder', 'log', 'lastMoveLine']);

export const brief = (v) => {
  v = raw(v);
  if (typeof v === 'function') return 'function';
  if (v === null || typeof v !== 'object') return String(v);
  if (Array.isArray(v)) return `[${v.map(brief)}]`;
  return v.fullname || v.id || JSON.stringify(Object.keys(v));
};

/** Whether only their Speeds put the handlers of two Pokemon in order. */
const bySpeed = (list, hidden) => list.some((a, i) => a?.effectHolder?.side && list.some((b, j) => j > i && b?.effectHolder?.side && raw(a.effectHolder) !== raw(b.effectHolder)
  && (hidden(raw(a.effectHolder)) || hidden(raw(b.effectHolder))) && (a.order || 0) === (b.order || 0) && (a.priority || 0) === (b.priority || 0)));

/**
 * Dry calls on `battle`. `hidden(mon)` says whose numbers are unknown, `shows(lines)` which of the lines printed
 * a viewer sees. `call` takes
 *   fn, on, args, effect, state, event  the function, its `this`, and what Showdown sets around it
 *   self, field  the Pokemon and the slot of its that the call is a question to
 *   gear   [[mon, 'item' | 'ability', id, state]], what Pokemon hold in the call in place of what they do
 *   health Map(mon -> [maxhp, hp]), faces [value, ...] of the dice thrown
 * and gives `{ shows, lines, cut, edits, ret, times, changes, asks: { die, health, gear, unsure } }`: the first line
 * a viewer sees (`first`: what had been asked by then) and all of them, `cut` where it stopped after one.
 */
export function dryCalls(battle, { hidden, shows }) {
  const proxies = new WeakMap();
  let now = null;
  const wrap = (x) => {
    if (x === null || typeof x !== 'object' || x === battle.dex || x[RAW] || Object.isFrozen(x)) return x;
    let p = proxies.get(x);
    if (!p) proxies.set(x, p = new Proxy(x, x instanceof Map || x instanceof Set ? collection : object));
    return p;
  };
  const at = t => now.copies.get(t) || t;
  const copy = (t) => {
    let c = now.copies.get(t);
    if (c) return c;
    if (t instanceof Map || t instanceof Set) c = new t.constructor(t);
    else if (Array.isArray(t)) c = t.slice();
    else { c = Object.create(Object.getPrototypeOf(t)); for (const k of Reflect.ownKeys(t)) c[k] = t[k]; }
    now.copies.set(t, c);
    return c;
  };
  // An object the call made itself is no part of the battle: what it writes there changes nothing.
  const inner = (t, v) => { if (v !== null && typeof v === 'object' && now.old.has(t)) now.old.add(raw(v)); return wrap(v); };
  const printed = (from) => {
    const lines = at(battle.log).slice(from), { out } = now, { asks } = out;
    if (lines.length) out.lines.push(...shows(lines));
    if (out.shows || !out.lines.length) return;
    out.shows = out.lines[0];
    out.first = { ...asks, health: new Set(asks.health), gear: new Map([...asks.gear].map(([mon, by]) => [mon, { item: new Set(by.item), ability: new Set(by.ability) }])) };
  };
  const die = k => (...args) => {
    const face = now.faces[now.thrown++];
    if (face === undefined || k === 'shuffle') { if (now.out.shows) now.out.cut = true; else now.out.asks.die = { kind: k, args: args.map(raw) }; throw new Stop(); }
    return k === 'sample' ? args[0][face] : face;
  };
  const object = {
    get(t, k) {
      if (k === RAW) return t;
      if (t === battle) {
        if (k === 'debug') return () => {};
        if (DICE.has(k)) return die(k);
        // Every handler is given its holder's Speed, which says something only where two holders are sorted by it.
        if (k === 'resolvePriority') return (...args) => { now.sorting++; try { return battle[k].apply(wrap(battle), args); } finally { now.sorting--; } };
        if (k === 'speedSort') return (list, ...rest) => { if (bySpeed(list, hidden)) now.out.asks.unsure = 'speed'; return battle[k].apply(wrap(battle), [list, ...rest]); };
        if (k === 'add' || k === 'addMove' || k === 'addSplit') {
          return (...args) => { const from = at(battle.log).length, r = battle[k].apply(wrap(battle), args); printed(from); return r; };
        }
      }
      if (t.side && t.set && hidden(t)) {
        if (HEALTH.has(k) && !now.health?.has(t)) now.out.asks.health.add(t);
        else if (STATS.has(k) && !(now.sorting && k === 'speed') || MOVES.has(k) && t !== now.self) now.out.asks.unsure = k;
        if ((k === 'item' || k === 'ability') && !calls.noting && !calls.its(t, k)) calls.asked(t, k, calls.reader ?? '#*');
      }
      const c = at(t), v = Reflect.get(c, k, proxies.get(t));
      if (typeof v === 'function') return v;
      return c === t || c[k] === t[k] ? inner(t, v) : wrap(v);
    },
    set(t, k, v) { if (t === now.own) t[k] = raw(v); else copy(t)[k] = raw(v); return true; },
    has(t, k) { return k in at(t); },
    ownKeys(t) { return Reflect.ownKeys(at(t)); },
    getOwnPropertyDescriptor(t, k) {
      const d = Reflect.getOwnPropertyDescriptor(at(t), k);
      if (!d) return d;
      return 'value' in d ? { ...d, value: wrap(d.value) } : { configurable: true, enumerable: d.enumerable, writable: true, value: wrap(at(t)[k]) };
    },
    deleteProperty(t, k) { if (t === now.own) delete t[k]; else delete copy(t)[k]; return true; },
    defineProperty(t, k, d) { copy(t)[k] = raw(d.value); return true; },
  };
  const collection = {
    get(t, k) {
      if (k === RAW) return t;
      const c = WRITES.has(k) ? copy(t) : at(t), v = Reflect.get(c, k, c);
      return typeof v === 'function' ? (...args) => inner(t, v.apply(c, args.map(raw))) : v;
    },
  };
  const owner = new WeakMap();
  /** What the call left changed in the battle, as text two calls can be compared by. */
  const changes = () => {
    const out = [];
    for (const [t, c] of now.copies) {
      if (!now.old.has(t) || t === battle.log || t === now.event) continue;
      const of = t === battle ? 'battle' : t.side && t.set ? t.fullname : owner.get(t) || t.id || t.constructor?.name;
      if (t instanceof Map || t instanceof Set) { if (t.size !== c.size) out.push(`${of}:${[...c.keys()].map(brief)}`); continue; }
      for (const k of new Set([...Reflect.ownKeys(t), ...Reflect.ownKeys(c)])) {
        if (t[k] !== c[k] && !(t === battle && PASSING.has(k)) && !now.held.get(t)?.has(k)) out.push(`${of}.${String(k)}=${brief(c[k])}`);
      }
    }
    return out.sort();
  };
  const call = ({ fn, on = battle, args, effect, state = {}, event, gear = [], health = null, faces = [], self = null, field: slot = null }) => {
    const before = now, asks = { die: null, health: new Set(), gear: new Map(), unsure: null };
    const out = { shows: null, first: null, lines: [], cut: false, edits: false, ret: undefined, times: 1, changes: [], asks, failed: null };
    now = { copies: new Map(), old: new WeakSet([battle, ...args.map(raw).filter(x => x && typeof x === 'object')]), own: state, out, health, faces, thrown: 0, sorting: 0, self, slot, held: new Map(), event };
    if (raw(on) !== battle) now.old.add(raw(on));
    calls.inside++;
    try {
      for (const [mon, field, id, st] of gear) {
        const c = copy(mon), keys = now.held.get(mon) || new Set();
        c[field] = id; c[`${field}State`] = st || { id, target: mon };
        now.held.set(mon, keys.add(field).add(`${field}State`));
        now.old.add(mon);
      }
      for (const [mon, [maxhp, hp]] of health || []) {
        const c = copy(mon), keys = now.held.get(mon) || new Set();
        Object.assign(c, { hp, maxhp, baseMaxhp: maxhp });
        now.held.set(mon, keys.add('hp').add('maxhp').add('baseMaxhp'));
      }
      if (effect) { const b = copy(battle); b.effect = effect; b.effectState = state; if (event) b.event = event; }
      out.ret = typeof fn === 'function' ? fn.apply(wrap(on), args.map(wrap)) : fn;
      // Handing back what it was given changes nothing.
      if (args.length && (raw(out.ret) === raw(args[0]) || Array.isArray(raw(out.ret)) && brief(out.ret) === brief(args[0]))) out.ret = undefined;
      out.changes = changes();
      const log = now.copies.get(battle.log);
      out.edits = Boolean(log) && battle.log.some((line, i) => log[i] !== line);
      if (event) out.times = at(event).modifier ?? 1;
    } catch (e) {
      if (!(e instanceof Stop)) { if (out.shows) out.cut = true; else out.failed = e; }
    } finally { calls.inside--; now = before; }
    return out;
  };
  const calls = {
    // `reader` names what was asked for where equipment is read as it is, for a function known to look for a few only.
    inside: 0, noting: 0, reader: null, call,
    /** Whether the call is a question to this very item or ability. */
    its: (mon, field) => raw(mon) === now?.self && field === now.slot,
    /** Notes, in a dry call, that `mon`'s item or ability was asked for under `name`. */
    asked(mon, field, name) {
      const t = raw(mon), held = now.out.asks.gear;
      if (!held.has(t)) held.set(t, { item: new Set(), ability: new Set() });
      held.get(t)[field].add(name);
    },
    /** Names the objects hanging off a Pokemon, for `changes`. */
    name(mon) { for (const k of ['volatiles', 'boosts', 'statusState']) if (mon[k]) owner.set(mon[k], `${mon.fullname}.${k}`); },
  };
  return calls;
}

/** Whether two dry calls came to the same, but for numbers: another stat or roll can make up for one. */
export function sameEnd(a, b) {
  const num = x => x === undefined || x === true || typeof raw(x) === 'number' && raw(x) !== 0;
  return !a.failed && !b.failed && `${a.lines}` === `${b.lines}` && a.cut === b.cut && a.edits === b.edits && !a.asks.die && !b.asks.die && `${a.changes}` === `${b.changes}`
    && (num(a.ret) && num(b.ret) || brief(a.ret) === brief(b.ret));
}
