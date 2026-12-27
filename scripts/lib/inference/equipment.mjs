/** Observe the simulator's equipment questions in both the trial search and
 * the guarded closed-sheet evidence runs. The latter must see every read. */
import { createRequire } from 'module';
import { rememberEmptyHandlers } from '../reconstruct.mjs';
const { Battle, Pokemon, toID } = createRequire(import.meta.url)('pokemon-showdown');

// Exact items and abilities that Showdown's own `Pokemon#isGrounded`,
// `Pokemon#ignoringItem` and `Battle#suppressingAbility` can read. Verified
// against the pinned simulator's function sources so an upstream change falls
// back to the wildcard `#grounded`.
const GROUNDED_META = (() => {
  const gSrc = String(Pokemon.prototype.isGrounded);
  const iSrc = String(Pokemon.prototype.ignoringItem);
  const sSrc = String(Battle.prototype.suppressingAbility);
  const ok = /item\s*===\s*["']ironball["']/.test(gSrc)
    && /item\s*!==\s*["']airballoon["']/.test(gSrc)
    && !/\b(?:getItem|runEvent|singleEvent)\b/.test(gSrc)
    && (gSrc.match(/\bitem\b/g) || []).length <= 4
    && /hasAbility\s*\(\s*["']klutz["']\s*\)/.test(iSrc)
    && !/\b(?:runEvent|singleEvent)\b/.test(iSrc)
    && /hasItem\s*\(\s*["']Ability Shield["']\s*\)/.test(sSrc)
    && !/\b(?:runEvent|singleEvent)\b/.test(sSrc);
  if (!ok) return null;
  const items = new Set(['ironball', 'airballoon', 'abilityshield', 'heavydutyboots']);
  const abilities = new Set(['klutz']);
  for (const m of gSrc.matchAll(/hasAbility\s*\(\s*(\[[^\]]+\]|["'][^"']+["'])/g)) {
    for (const q of m[1].matchAll(/["']([^"']+)["']/g)) abilities.add(toID(q[1]));
  }
  return { items: [...items], abilities: [...abilities] };
})();

export function rosterIndexOf(pokemon) {
  if (!pokemon?.side) return -1;
  const idx = pokemon.side.team?.indexOf(pokemon.set);
  return idx >= 0 ? idx : pokemon.side.pokemon.indexOf(pokemon);
}

export function effectMatchesLooked(dex, field, val, looked) {
  if (!looked || !looked.size) return false;
  if (!val) return true;
  const eff = field === 'item' ? dex.items.get(val) : dex.abilities.get(val);
  if (!eff?.exists) return false;
  const id = eff.id;
  if (looked.has(`#${field}:${id}`) || looked.has(`#${field}:*`)) return true;
  // Groundedness reads items and abilities in ways no handler name shows:
  // every one is then run, never set aside unasked.
  if (looked.has('#grounded')) return true;
  const checkObj = (obj) => {
    if (!obj) return false;
    for (const k of Object.keys(obj)) {
      if (!k.startsWith('on') || k.length <= 2) continue;
      const ev = k.slice(2);
      if (looked.has(ev)) return true;
    }
    return false;
  };
  return checkObj(eff) || checkObj(eff.condition);
}

// The event a handler's name stands for, cut from each name once.
const eventByName = new Map();
function eventOf(name) {
  let event = eventByName.get(name);
  if (event === undefined) {
    const text = String(name || '');
    eventByName.set(name, event = text.startsWith('on') ? text.slice(2) : text);
  }
  return event;
}

/**
 * What Showdown asks each Pokemon's equipment for, recorded through `sink(pid,
 * name)`: every handler looked up for it (by event), every singleEvent on it,
 * `hasItem`/`hasAbility` asks (`#item:<id>`, `#item:*`), groundedness, and a
 * direct read of its item while a move runs outside handler dispatch. One
 * instrumentation for every closed run that reads it: install it on the battle
 * at its start, then hook each Pokemon once the teams are in.
 */
export function installClosedLookups(battle, sink, { exactGrounded = false } = {}) {
  const misses = rememberEmptyHandlers(battle, !!globalThis.process?.env?.ENCOREABLE_VERIFY_PROBES);
  let inMove = 0;
  let dispatching = 0;
  const wrapDispatch = fn => function (...args) {
    dispatching++;
    try { return fn.apply(this, args); } finally { dispatching--; }
  };
  const origUseMove = battle.actions.useMove;
  battle.actions.useMove = function (...args) {
    inMove++;
    try { return origUseMove.apply(this, args); } finally { inMove--; }
  };
  const looked = (pokemon, callbackName) => {
    if (!pokemon?.side) return;
    const idx = rosterIndexOf(pokemon);
    if (idx < 0) return;
    const pid = `${pokemon.side.id}:${idx}`;
    sink(pid, eventOf(callbackName));
    if (callbackName === 'onSwitchIn') sink(pid, 'Start');
  };
  misses.skipped = looked;
  const origFind = battle.findPokemonEventHandlers;
  battle.findPokemonEventHandlers = function (pokemon, callbackName, getKey) {
    looked(pokemon, callbackName);
    dispatching++;
    try { return origFind.call(this, pokemon, callbackName, getKey); } finally { dispatching--; }
  };
  battle.findEventHandlers = wrapDispatch(battle.findEventHandlers);
  battle.getCallback = wrapDispatch(battle.getCallback);
  const origSingle = battle.singleEvent;
  battle.singleEvent = function (eventid, effect, ...rest) {
    const holder = rest[1]?.side ? rest[1] : rest[0]?.target;
    if (holder?.side) {
      const idx = rosterIndexOf(holder);
      if (idx >= 0) sink(`${holder.side.id}:${idx}`, eventid);
    }
    return origSingle.call(this, eventid, effect, ...rest);
  };
  const hookMon = (mon, pid) => {
    mon.ignoringItem = wrapDispatch(mon.ignoringItem);
    const origHasItem = mon.hasItem;
    mon.hasItem = function (item) {
      if (Array.isArray(item)) for (const x of item) sink(pid, `#item:${toID(x)}`);
      else if (item) sink(pid, `#item:${toID(item)}`);
      else sink(pid, '#item:*');
      dispatching++;
      try { return origHasItem.call(this, item); } finally { dispatching--; }
    };
    const origHasAbil = mon.hasAbility;
    mon.hasAbility = function (ability) {
      if (Array.isArray(ability)) for (const x of ability) sink(pid, `#ability:${toID(x)}`);
      else if (ability) sink(pid, `#ability:${toID(ability)}`);
      else sink(pid, '#ability:*');
      dispatching++;
      try { return origHasAbil.call(this, ability); } finally { dispatching--; }
    };
    const origGrounded = mon.isGrounded;
    mon.isGrounded = function (neg = false) {
      dispatching++;
      let res;
      try { res = origGrounded.call(this, neg); } finally { dispatching--; }
      const ungroundedByVarEquip = !res && (this.item === 'airballoon'
        || ((this.ability === 'levitate' || this.ability === 'eelevate')
          && Object.keys(this.species?.abilities || {}).length > 1));
      if (exactGrounded && GROUNDED_META && !ungroundedByVarEquip) {
        for (let i = 0; i < GROUNDED_META.items.length; i++) sink(pid, `#item:${GROUNDED_META.items[i]}`);
        for (let i = 0; i < GROUNDED_META.abilities.length; i++) sink(pid, `#ability:${GROUNDED_META.abilities[i]}`);
      } else {
        sink(pid, '#grounded');
      }
      return res;
    };
    const itemDesc = Object.getOwnPropertyDescriptor(mon, 'item');
    if (itemDesc && 'value' in itemDesc) {
      let curItem = itemDesc.value;
      Object.defineProperty(mon, 'item', {
        configurable: true, enumerable: itemDesc.enumerable,
        get() {
          if (inMove > 0 && dispatching === 0) sink(pid, '#item:*');
          return curItem;
        },
        set(v) { curItem = v; },
      });
    }
  };
  // A read of the closed run's own, which Showdown did not ask for.
  const quietly = fn => {
    dispatching++;
    try { return fn(); } finally { dispatching--; }
  };
  return { hookMon, quietly };
}
