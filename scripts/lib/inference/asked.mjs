/**
 * One play of a battle in which every candidate for a hidden item or ability answers for itself. Whenever
 * Showdown asks a Pokemon's equipment something, the handler each candidate has for it is called as well,
 * through proxies that let it read everything and change nothing. What it gives back, or the first thing it
 * tries to do, is its answer. Candidates that gave the same answers all battle long played alike in it.
 */
import { createRequire } from 'module';
import { rosterIndexOf } from './equipment.mjs';
const { BattleStream, toID } = createRequire(import.meta.url)('pokemon-showdown');

class Acts extends Error { constructor(what) { super(what); this.what = what; } }
const RAW = Symbol('raw');
const raw = x => (x !== null && (typeof x === 'object' || typeof x === 'function') && x[RAW]) || x;
const CHANGES = new Set(['set', 'delete', 'clear', 'add']);
const PRINTS = new Set(['add', 'addMove', 'addSplit', 'attrLastMove', 'retargetLastMove', 'hint']);
const THROWS = new Set(['random', 'randomChance', 'sample']);
const NUMBERS = new Set(['hp', 'maxhp', 'baseMaxhp', 'storedStats', 'baseStoredStats']);
// What Showdown sets for the length of an event and puts back.
const PASSING = new Set(['event', 'effect', 'effectState', 'eventDepth']);

/**
 * The battle as a handler sees it in a dry call. Reads go to the battle. The first write to an object makes a
 * copy of it that lasts for the call, so the handler goes on as if it had happened and the battle never knows.
 */
function membrane(battle, hidden) {
  const seen = new WeakMap(), now = { copies: new Map(), old: new WeakSet(), reads: new Set(), own: null };
  const wrap = (x) => {
    if (x === null || typeof x !== 'object' || x[RAW] || Object.isFrozen(x)) return x;
    let p = seen.get(x);
    if (!p) seen.set(x, p = new Proxy(x, x instanceof Map || x instanceof Set ? collection : object));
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
  const stop = what => { throw new Acts(what); };
  // Only what the battle itself holds can be changed for good: an object made in the call is not in `old`.
  const inner = (t, v) => { if (v !== null && typeof v === 'object' && now.old.has(t)) now.old.add(raw(v)); return wrap(v); };
  const object = {
    get(t, k) {
      if (k === RAW) return t;
      if (t === battle) {
        if (k === 'debug') return () => {};
        if (PRINTS.has(k)) return (...args) => stop(`prints ${args.slice(0, 1).concat(args.slice(2, 4)).map(a => (typeof a === 'function' ? 'hp' : a?.name || a?.id || String(a))).join(' ')}`);
        if (THROWS.has(k)) return (...args) => stop(`throws a die ${args}`);
      }
      if (NUMBERS.has(k) && hidden(t)) now.reads.add(k);
      const c = at(t), v = Reflect.get(c, k, seen.get(t));
      if (typeof v === 'function') return v;
      return c === t || c[k] === t[k] ? inner(t, v) : wrap(v);
    },
    set(t, k, v) {
      if (t === now.own) { t[k] = raw(v); now.stateful = true; return true; }
      copy(t)[k] = raw(v);
      return true;
    },
    has(t, k) { return k in at(t); },
    ownKeys(t) { return Reflect.ownKeys(at(t)); },
    getOwnPropertyDescriptor(t, k) { const d = Reflect.getOwnPropertyDescriptor(at(t), k); if (d && 'value' in d) d.value = wrap(d.value); return d; },
    deleteProperty(t, k) { if (t === now.own) { delete t[k]; now.stateful = true; } else delete copy(t)[k]; return true; },
    defineProperty(t, k, d) { if (!('value' in d)) return stop(`defines ${String(k)}`); copy(t)[k] = raw(d.value); return true; },
  };
  const collection = {
    get(t, k) {
      if (k === RAW) return t;
      const c = CHANGES.has(k) ? copy(t) : at(t), v = Reflect.get(c, k, c);
      return typeof v === 'function' ? (...args) => inner(t, v.apply(c, args.map(raw))) : v;
    },
  };
  /** Start a dry call with `mon` holding the candidate. */
  const open = (mon, field, id, state, effect, event) => {
    now.copies = new Map(); now.old = new WeakSet([battle, mon]); now.reads = new Set(); now.own = state; now.stateful = false;
    const m = copy(mon), b = copy(battle);
    m[field] = id; m[`${field}State`] = state; b.effect = effect; b.effectState = state;
    if (event) b.event = event;
    now.skip = (t, k) => (t === battle ? PASSING.has(k) : t === mon && (k === field || k === `${field}State`));
  };
  /** What the call would have left changed in the battle. */
  const changes = () => {
    const out = [];
    for (const [t, c] of now.copies) {
      if (!now.old.has(t)) continue;
      const of = t === battle ? 'battle' : t.side && t.set ? 'pokemon' : t.pokemon && t.team ? 'side' : t.effectType || t.constructor?.name || 'object';
      if (t instanceof Map || t instanceof Set) { if (t.size !== c.size) out.push(`${of}`); continue; }
      for (const k of new Set([...Reflect.ownKeys(t), ...Reflect.ownKeys(c)])) if (t[k] !== c[k] && !now.skip(t, k)) out.push(`${of}.${String(k)}`);
    }
    return out.sort();
  };
  return { wrap, now, open, changes, modifier: event => at(event).modifier };
}

const shown = (v) => {
  v = raw(v);
  if (v === undefined || v === null || typeof v !== 'object') return typeof v === 'number' ? +v.toFixed(6) : v;
  try { return JSON.stringify(v, (k, x) => (x && typeof x === 'object' && x.side && x.set ? x.fullname : x)); } catch { return '[object]'; }
};

/** `candidates`: `{ [pid]: { items, abilities } }`. Gives `{ [pid]: { item: Map(id -> { answers, acts, reads }), ability } }`. */
export function askEveryone({ inputLog, known, candidates }) {
  const stream = new BattleStream({ keepAlive: true });
  stream.pushMessage = () => {};
  const slots = new Map();
  let battle = null, asked = 0, calls = 0, inside = 0, quiet = 0, m = null;
  const record = (who, what, seq) => { who.answers.push(`${seq}:${what}`); };
  const ask = (slot, field, effectOf, call) => {
    for (const who of slot[field].values()) {
      if (who.acts || slot.gone[field]) continue;
      call(who, effectOf(who));
    }
  };
  const answer = (who, slot, effect, callback, args, seq, name, event) => {
    const { now, wrap } = m, field = effect.effectType === 'Ability' ? 'ability' : 'item';
    who.state.target = slot.mon;
    calls++; inside++; quiet++;
    const act = (what) => { who.acts = { seq, line: battle.log.length, turn: battle.turn, what: `${name} ${what}`, reads: [...now.reads] }; record(who, `${name}!${what}`, seq); };
    try {
      m.open(slot.mon, field, who.id, who.state, effect, event);
      for (const x of args) if (x && typeof x === 'object') now.old.add(raw(x));
      const ret = typeof callback === 'function' ? callback.apply(wrap(battle), args.map(wrap)) : callback;
      const same = ret === undefined || args.length && raw(ret) === raw(args[0]) && typeof raw(ret) !== 'object';
      const left = m.changes(), times = event ? m.modifier(event) : 1;
      if (times !== 1 || !same) record(who, `${name}=${times}${same ? '' : `>${shown(ret)}`}`, seq);
      if (left.length) { record(who, `${name}~${[...new Set(left)].slice(0, 6).join(' ')}`, seq); who.changes ??= { seq, line: battle.log.length, turn: battle.turn, what: `${name} changes ${[...new Set(left)].slice(0, 6).join(' ')}` }; }
      if ((typeof ret === 'boolean' || ret === null) && !same) act(`answers ${ret}`);
    } catch (e) {
      act(e instanceof Acts ? e.what : `fails: ${e.message} ${e.stack.split('\n')[1]}`.slice(0, 140));
    } finally { inside--; quiet--; }
    for (const r of now.reads) who.reads.add(`${name}.${r}`);
  };
  const attach = () => {
    const names = { item: 'items', ability: 'abilities' };
    for (const [pid, lists] of Object.entries(candidates)) {
      const side = battle.sides[Number(pid[1]) - 1], mon = side.pokemon.find(p => rosterIndexOf(p) === Number(pid.split(':')[1]));
      if (!mon) continue;
      const slot = { mon, gone: {}, direct: { item: new Map(), ability: new Map() }, base: { item: mon.item, ability: mon.ability }, item: new Map(), ability: new Map() };
      for (const field of ['item', 'ability']) {
        for (const v of lists[names[field]] || []) {
          const id = toID(v), effect = field === 'item' ? battle.dex.items.get(id) : battle.dex.abilities.get(id);
          slot[field].set(id, { id, effect, answers: [], acts: null, changes: null, reads: new Set(), state: { id, target: mon } });
        }
      }
      slots.set(mon, slot);
      for (const method of ['ignoringItem', 'ignoringAbility', 'isGrounded', 'hasItem', 'hasAbility']) {
        const was = mon[method];
        mon[method] = function (...args) { quiet++; try { return was.apply(this, args); } finally { quiet--; } };
      }
      for (const [method, field] of [['hasItem', 'item'], ['hasAbility', 'ability']]) {
        const was = mon[method];
        mon[method] = function (x) {
          const res = was.call(this, x);
          if (!inside && x !== undefined) {
            const seq = ++asked, ids = (Array.isArray(x) ? x : [x]).map(toID);
            ask(slot, field, w => w.effect, (who) => { if (ids.includes(who.id)) record(who, `has ${ids}`, seq); });
          }
          return res;
        };
      }
      for (const field of ['item', 'ability']) {
        let cur = mon[field];
        Object.defineProperty(mon, field, { configurable: true, enumerable: true, get() {
          if (!quiet && !inside) { const at = new Error().stack.split('\n').slice(2, 6).map(l => /at (?:\w+\.)?([\w<>]+)/.exec(l)?.[1]).filter(x => x !== 'getItem' && x !== 'getAbility')[0]; slot.direct[field].set(at, (slot.direct[field].get(at) || 0) + 1); }
          return cur;
        },
          set(v) { if (v !== cur) slot.gone[field] = true; cur = v; } });
      }
    }
  };
  const t0 = Date.now();
  for (const line of inputLog) {
    stream._write(line);
    if (line.startsWith('>start') && stream.battle) {
      battle = stream.battle;
      m = membrane(battle, mon => mon.side && mon.set && !known?.[mon.side.n]);
      const find = battle.findPokemonEventHandlers;
      let collecting = null;
      battle.findPokemonEventHandlers = function (pokemon, name, getKey) {
        quiet++;
        let list;
        try { list = find.call(this, pokemon, name, getKey); } finally { quiet--; }
        const slot = slots.get(pokemon);
        if (slot && !inside) {
          const todo = [];
          for (const field of ['item', 'ability']) {
            if (slot.gone[field] || (field === 'item' ? pokemon.ignoringItem() : pokemon.ignoringAbility())) continue;
            for (const who of slot[field].values()) {
              if (who.acts) continue;
              const callback = this.getCallback(pokemon, who.effect, name);
              if (callback !== undefined) todo.push({ slot, who, callback, name });
            }
          }
          if (todo.length) { if (collecting) collecting.push(...todo); else for (const x of todo) answer(x.who, slot, x.who.effect, x.callback, [pokemon, null, null], ++asked, name, { id: name.slice(2), target: pokemon, modifier: 1 }); }
        }
        return list;
      };
      const run = battle.runEvent;
      battle.runEvent = function (eventid, target, source, ...rest) {
        if (inside) return run.call(this, eventid, target, source, ...rest);
        const outer = collecting;
        const [sourceEffect, relayVar] = rest;
        collecting = [];
        this.findEventHandlers(target || this, eventid, source?.side && source.set ? source : null);
        const seq = collecting.length ? ++asked : 0;
        for (const { slot, who, callback, name } of collecting) {
          const of = !Array.isArray(target) ? target || this : target.includes(slot.mon) ? slot.mon : target[0];
          const relay = Array.isArray(target) && Array.isArray(relayVar) ? relayVar[Math.max(0, target.indexOf(of))] : relayVar;
          const args = relay === undefined || relay === null ? [of, source, sourceEffect] : [relay, of, source, sourceEffect];
          if (!who.acts) answer(who, slot, who.effect, callback, args, seq, name, { id: eventid, target: of, source, effect: sourceEffect, modifier: 1 });
        }
        collecting = [];
        try { return run.call(this, eventid, target, source, ...rest); } finally { collecting = outer; }
      };
      const { start } = battle;
      battle.start = function (...args) { attach(); return start.apply(this, args); };
    }
  }
  const out = {};
  for (const [pid] of Object.entries(candidates)) {
    const slot = [...slots.values()].find(s => `p${s.mon.side.n + 1}:${rosterIndexOf(s.mon)}` === pid);
    if (slot) out[pid] = { item: slot.item, ability: slot.ability, base: slot.base, gone: slot.gone, direct: slot.direct };
  }
  const log = battle.log.slice();
  stream.destroy?.();
  return { slots: out, asked, calls, ms: Date.now() - t0, log };
}
