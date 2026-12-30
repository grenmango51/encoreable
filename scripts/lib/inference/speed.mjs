/**
 * Speed order, read off every sort the simulator makes by speed.
 *
 * Two items of one sort at the same order and priority ran fastest first, so
 * the one whose lines came first had at least the other's speed - and the
 * speed compared is the simulator's own at that moment, so Tailwind, Trick
 * Room, paralysis and Choice Scarf are all its. `attachSpeed` hooks the sorts
 * inside one evidence pass (`evidence.mjs`) and hands back the bounds.
 */

import { battleLines } from '../protocol.mjs';
import { ACTION_START, SOFT_PRETURN, identName, identSide, override, sameButHp as sameDisplay, tagsOf } from '../reconstruct.mjs';
import { KEYS, SPAN, canonicalNatureName, cloneKnowledge, intersectKnowledge, orderSpeeds } from './knowledge.mjs';

const OPENS_MOVE = /^\|(move|cant)\||^\|-(?:activate|end)\|[^|]+\|confusion$|^\|-activate\|[^|]+\|move: Attract(?:\||$)|^\|-curestatus\|[^|]+\|(slp|frz)\|\[msg\]$/;
const MEGA = new Set(['megaEvo', 'megaEvoX', 'megaEvoY']);

/**
 * The queued action a replay line shows starting, as `{ kind, ident }`, or
 * null: a move line, what stopped the move, or what only `onBeforeMove` prints
 * first - the confusion check or its end, an infatuation, waking up, thawing out - open that Pokemon's
 * move; a forme change the next line names as Mega Evolution opens its Mega
 * Evolution; a forme change the next line names as the same Pokemon's own move
 * - Stance Change's, which `onModifyMove` prints before the move line - opens
 * that move; a switch no effect caused opens the switch out of that slot,
 * whoever it names coming in. `next` is the line after it.
 */
function opens(line, next) {
  const text = String(line || '');
  const parts = text.split('|');
  if (parts[1] === 'cant' && (tagsOf(text).of || tagsOf(text).from)) return null;
  if (parts[1] === 'move') {
    const from = tagsOf(text).from;
    return !from || from === 'lockedmove' ? { kind: 'move', ident: parts[2] } : null;
  }
  if (OPENS_MOVE.test(text)) return { kind: 'move', ident: parts[2] };
  if (parts[1] === 'detailschange') {
    const after = String(next || '').split('|');
    return after[1] === '-mega' && after[2] === parts[2] ? { kind: 'mega', ident: parts[2] } : null;
  }
  if (parts[1] === '-formechange') {
    const after = String(next || '').split('|');
    const from = tagsOf(String(next || '')).from;
    return after[1] === 'move' && after[2] === parts[2] && (!from || from === 'lockedmove') ? { kind: 'move', ident: parts[2] } : null;
  }
  if (parts[1] === 'switch' && !parts.slice(5).some(p => p.startsWith('[from]'))) return { kind: 'switch', ident: parts[2] };
  return null;
}

/**
 * Whether a queued action is of the kind `opens` names. A switch is a chosen
 * one or a replacement for a Pokemon that fainted, which the simulator queues
 * as `instaswitch` and sorts by the fainted Pokemon's speed.
 */
const SWITCHES = new Set(['switch', 'instaswitch']);
const ofKind = (action, kind) => (kind === 'mega' ? MEGA.has(action?.choice) : kind === 'switch' ? SWITCHES.has(action?.choice) : action?.choice === kind);

/** What a queued action did, as an order line says it: a switch is its Pokemon going out. */
const verbOf = action => (SWITCHES.has(action?.choice) ? 'switched out' : MEGA.has(action?.choice) ? 'Mega Evolved' : 'acted');

/**
 * Every kind of action the simulator queues, as the order reader takes it:
 * `read` are the kinds it names - a move, a Mega Evolution, a switch - and
 * `ignored` the rest, each with why skipping it loses no order. A kind on
 * neither list would be skipped without a word, as faint replacements were
 * until `instaswitch` joined `SWITCHES`; `npm run check` fails on one, and on
 * a listed kind the simulator no longer queues.
 */
export const ACTION_KINDS = Object.freeze({
  read: Object.freeze(['move', ...MEGA, ...SWITCHES]),
  ignored: Object.freeze({
    team: 'team preview\'s picks, which print nothing',
    start: 'the battle starting, no Pokemon\'s action; the leads come in by side, not by speed',
    beforeTurn: 'the turn starting, no Pokemon\'s action; its handlers\' order is read from their own sort (`eachEvent`)',
    beforeTurnMove: 'Counter and Mirror Coat getting ready before the turn, which prints nothing',
    revivalblessing: 'Revival Blessing\'s pick of whom to revive, made alone at its user\'s own switch request: it races nothing',
    runSwitch: 'a switch-in\'s effects, placed by `insertChoice` rather than a sort; their order is read from their `SwitchIn` sort (`readHandlerSort`)',
    runDynamax: 'Dynamax, which only Gen 8 has',
    terastallize: 'Terastallization itself is not used as a Speed comparison',
    priorityChargeMove: 'the charge Focus Punch, Beak Blast and Shell Trap print before the turn: two race only with two such users in one turn, and no read is shown lost to it',
    shift: 'Triples\' shift to the centre, which a doubles battle cannot choose',
    residual: 'the end of the turn, no Pokemon\'s action; its handlers\' order is read from their own sort (`fieldEvent`)',
    event: 'an effect\'s own queued event, which only Gen 4\'s Custap Berry and Quick Claw make',
  }),
});

// A handler that can change another action's order can do so conditionally
// on a choice the replay never shows. Read this from the simulator's moves.
export function moveReseatsQueue(move) {
  return [move, move.condition].some(obj => obj && Object.values(obj).some(fn =>
    typeof fn === 'function' && /prioritizeAction|\.order\s*=[^=]/.test(String(fn))));
}

const HP_AT = { '-damage': 3, '-heal': 3, '-sethp': 3 };

/**
 * Two lines that differ at most in the HP a hidden Pokemon is shown on: the
 * same handler writing for the same Pokemon, its status included.
 */
function sameButHp(a, b) {
  if (a === b) return true;
  const x = String(a || '').split('|');
  const y = String(b || '').split('|');
  const at = HP_AT[x[1]];
  if (at === undefined || x.length !== y.length || x[1] !== y[1]) return false;
  const status = token => String(token || '').split(' ').slice(1).join(' ');
  return x.every((part, i) => (i === at ? status(part) === status(y[i]) : part === y[i]));
}

// The Speed bit of `NATURE_STATS` in `evidence.mjs`, which imports this file.
const SPEED_READ = 16;

export function attachSpeed(battle, {
  state, sync, memo, natureMemo = memo, readNature = () => {}, guarded, recs, byPokemon, byIdent, view, prefix, record, events, label, measure, cutOf, note, depOf, ownValue,
  unmaskedAfter, frames, passKey = '', couldBeDisguised,
  // Items and abilities a closed sheet never showed (`evidence.mjs`): each
  // speed and priority is read under every one that bears on it.
  hidden = null, speedInputs = null, originalAbilities = false, sideSlots = false, speedCache = null, checkRow = fn => fn(),
}) {
  const byId = new Map(recs.map(rec => [rec.id, rec]));
  const sorts = [];
  const executed = [];
  const tainted = new Set();
  // Each action `queue.prioritizeAction` moved to the front, with the number
  // of sorts made before it did: from then on its place is not speed's, and
  // a sort made after it has it at the order prioritizing set.
  const prioritized = new Map();
  let lastSort = null;
  let sortOrdinal = 0;

  // During one dry sweep only the stored stat changes. If Showdown
  // found no handlers, the next reading asks the same question about
  // the same active Pokemon. Stop sharing the moment any handler can
  // run. Hidden equipment must always be observed by its own watcher.
  const verifyRows = !!globalThis.process?.env?.ENCOREABLE_VERIFY_ROWS;
  const readTable = (p, fn) => {
    if (hidden) return fn();
    const original = battle.findEventHandlers;
    const empty = new Set();
    let active = true;
    const restore = override(battle, 'findEventHandlers', function (target, event, source) {
      const local = active && target === p && source === null;
      const reuse = local && empty.has(event);
      if (reuse && !verifyRows) return [];
      const handlers = original.call(this, target, event, source);
      if (reuse && handlers.length) throw new Error(`VERIFY_ROWS Speed handlers changed for ${event}`);
      if (!local || handlers.length) active = false;
      else empty.add(event);
      return handlers;
    });
    try { return fn(); } finally { restore(); }
  };

  /**
   * The speeds a Pokemon could be on, as `{ owner, table }`: `table` is indexed
   * by `owner`'s Speed Stat Points - the Pokemon's own, or after Speed Swap
   * the other one's - and is one speed throughout for a Speed no candidate
   * moves, a known Pokemon's or one copied from it. `read` is the speed the
   * battle uses, asked with the stored Speed patched. Null where no table
   * stands in for it: at the replay's own Stat Points it has to give the speed
   * the battle really uses. Run dry, and keyed by id so a cached one outlives
   * the pass that made it.
   */
  const speedsOf = (rec, read) => guarded(() => readTable(rec.pokemon, () => {
    const p = rec.pokemon;
    const real = read();
    if (speedInputs) return speedInputs(rec, read, real);
    if (rec.kn.natures && !rec.kn.nature && !rec.unmapped.has('spe') && !rec.deps.spe) {
      const saved = p.storedStats.spe;
      const forme = p.species;
      let ownSpe;
      try {
        p.storedStats.spe = rec.ownStat('spe', forme);
        ownSpe = read();
        if (ownSpe === real) {
          const byStat = new Map();
          const byMod = new Map();
          const tables = {};
          for (const n of rec.kn.natures.keys()) {
            const nat = battle.dex.natures.get(n);
            const mod = nat.plus === 'spe' ? 1 : nat.minus === 'spe' ? -1 : 0;
            let t = byMod.get(mod);
            if (!t) {
              t = new Float64Array(SPAN);
              for (let s = 0; s < SPAN; s++) {
                const st = rec.statFor(n, 'spe', s, forme);
                let v = byStat.get(st);
                if (v === undefined) { p.storedStats.spe = st; v = read(); byStat.set(st, v); }
                t[s] = v;
              }
              byMod.set(mod, t);
            }
            tables[n] = t;
          }
          return { owner: rec.id, table: tables.Serious || Object.values(tables)[0], tables, ownSpeed: ownSpe };
        }
      } finally {
        p.storedStats.spe = saved;
      }
      note(`${label(rec)}'s Speed`, 'no one candidate value says what it is, so its turn order was not used');
      return null;
    }
    if (rec.kn.natures && !rec.kn.nature && (rec.unmapped.has('spe') || rec.deps.spe)) {
      rec.needsNaturePass = true;
    }
    const dep = depOf(rec, 'spe');
    if (dep && !dep.owner && !dep.deps) return { owner: rec.id, table: new Float64Array(SPAN).fill(real), ownSpeed: real };
    if (dep && dep.owner && dep.stat === 'spe') {
      const saved = p.storedStats.spe;
      const table = new Float64Array(SPAN);
      let ownSpe;
      try {
        for (let s = 0; s < SPAN; s++) { p.storedStats.spe = dep.at(s); table[s] = read(); }
        const ownIdx = ownValue(dep);
        if (dep.own !== undefined && dep.own !== dep.at(ownIdx)) {
          p.storedStats.spe = dep.own;
          ownSpe = read();
        } else {
          ownSpe = table[ownIdx];
        }
      } finally {
        p.storedStats.spe = saved;
      }
      if (ownSpe === real) return { owner: dep.owner.id, table, ownSpeed: ownSpe };
    }
    note(`${label(rec)}'s Speed`, 'no one candidate value says what it is, so its turn order was not used');
    return null;
  }));
  const alike = (a, b) => a.owner === b.owner && !a.tables && !b.tables && a.table.every((v, s) => v === b.table[s]);
  // The Gen 3 roll is silent. Ask both ways even when a transfer
  // identified the holder. When equipment is hidden, discover the
  // alternatives across both reads and keep both rows per item.
  const speedsUnder = (rec, read) => {
    const compute = fn => speedsOf(rec, fn);
    if (!speedInputs || battle.gen > 3 || battle.ruleTable.isBanned('item:quickclaw')) {
      return hidden ? hidden.speeds(read, compute) : compute(read);
    }
    const opposite = !battle.quickClawRoll;
    const alternate = () => {
      const undo = override(battle, 'quickClawRoll', opposite);
      try { return read(); } finally { undo(); }
    };
    if (hidden) return hidden.speeds(read, compute, alternate);
    const base = compute(read);
    if (!base) return null;
    const other = compute(alternate);
    if (!other || other.owner !== base.owner) return null;
    if (alike(base, other)) return base;
    const bound = pick => ({
      owner: base.owner, table: Float64Array.from(base.table, (v, i) => pick(v, other.table[i])),
    });
    return { ...base, hi: bound(Math.max), lo: bound(Math.min) };
  };
  const sameArray = (a, b) => a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]));
  const sameTableObj = (a, b) => {
    if (a === b) return true;
    if (!a || !b) return false;
    if (a.owner !== b.owner || a.ownSpeed !== b.ownSpeed || !sameArray(a.table, b.table)) return false;
    if (Boolean(a.tables) !== Boolean(b.tables)) return false;
    if (a.tables) {
      const ka = Object.keys(a.tables);
      const kb = Object.keys(b.tables);
      if (ka.length !== kb.length) return false;
      for (const k of ka) if (!sameArray(a.tables[k], b.tables[k])) return false;
    }
    return true;
  };
  const sameSpeedResult = (a, b) => sameTableObj(a, b) && sameTableObj(a?.hi, b?.hi) && sameTableObj(a?.lo, b?.lo);
  const sliceMultiNature = (multi, rec, nat) => {
    if (!multi?.tables?.[nat]) return undefined;
    // Under every hidden item and ability, the nature's highest and
    // lowest go with it (`hi`, `lo`), or the table is not used.
    const one = { owner: rec.id, table: multi.tables[nat], ownSpeed: multi.ownSpeed };
    if (!multi.hi && !multi.lo) return one;
    if (!multi.hi?.tables?.[nat] || !multi.lo?.tables?.[nat]) return null;
    return {
      ...one,
      hi: { owner: multi.hi.owner, table: multi.hi.tables[nat] },
      lo: { owner: multi.lo.owner, table: multi.lo.tables[nat] },
    };
  };
  const speedUnderCached = (rec, read, readKind) => {
    if (!speedInputs && speedCache && readKind && !rec.deps.spe && !rec.unmapped.has('spe') && speedCache.active()) {
      const base = speedCache.baseKey(rec, readKind);
      if (base) {
        const natKey = rec.kn.known
          ? 'K'
          : rec.kn.nature
            ? canonicalNatureName(rec.kn.nature)
            : rec.kn.natures
              ? (rec.kn.natures.size === 25 ? '*' : [...rec.kn.natures.keys()].sort().join(','))
              : `F:${canonicalNatureName(rec.pokemon.set.nature || 'Serious')}`;
        if (!rec.kn.known && rec.kn.nature) {
          const multi = speedCache.get(`*#${base}`);
          const sliced = sliceMultiNature(multi, rec, natKey);
          if (sliced !== undefined) {
            if (verifyRows) {
              const live = checkRow(() => speedsUnder(rec, read));
              if (!sameSpeedResult(sliced, live)) throw new Error(`VERIFY_ROWS speedCache slice mismatch for ${rec.id} (${natKey})`);
            }
            return sliced;
          }
        }
        const skey = `${natKey}#${base}`;
        const hit = speedCache.get(skey);
        if (hit !== undefined) {
          if (verifyRows) {
            const live = checkRow(() => speedsUnder(rec, read));
            if (!sameSpeedResult(hit, live)) throw new Error(`VERIFY_ROWS speedCache mismatch for ${rec.id} (${readKind}/${natKey})`);
          }
          return hit;
        }
        const val = speedsUnder(rec, read);
        speedCache.set(skey, val);
        return val;
      }
    }
    return speedsUnder(rec, read);
  };
  const speedMemo = (prefixKey, rec, read, readKind = null) => {
    if (!rec.deps.spe && !rec.unmapped.has('spe') && !rec.kn.known) {
      readNature(rec, SPEED_READ);
      if (rec.kn.nature) {
        const multi = memo(`${prefixKey}|${rec.id}|*`, () => undefined);
        const nat = canonicalNatureName(rec.kn.nature);
        const sliced = sliceMultiNature(multi, rec, nat);
        if (sliced !== undefined) return sliced;
      }
      const key = `${prefixKey}|${rec.id}|${rec.kn.nature ? canonicalNatureName(rec.kn.nature) : (rec.kn.natures ? '*' : '')}`;
      return memo(key, () => speedUnderCached(rec, read, readKind));
    }
    const key = `${prefixKey}|${rec.id}${rec.deps.spe ? passKey : (rec.kn.known ? '|K' : '')}`;
    // Only a copied Speed's key names the natures it was read under.
    return (rec.deps.spe ? natureMemo : memo)(key, () => speedUnderCached(rec, read, readKind));
  };
  const speedTable = rec => speedMemo(`spe|${sortOrdinal}`, rec, () => rec.pokemon.getActionSpeed(), 'act');

  // Which moves the simulator's move request lets each active Pokemon choose
  // at the start of the turn (`side.chooseMove`), with each move's
  // deterministic fractional priority at `resolveAction` when no proc printed
  // `|-activate|`: a disabled move - Fake Out after the Pokemon has already
  // tried a move, Taunt, Disable, an empty PP slot - cannot be queued, and a
  // lock leaves only the locked move.
  const detFractionalPriority = (p, move) => {
    const dry = battle.__rng?.dry;
    const prevAhead = dry?.ahead;
    const randomChance = battle.randomChance;
    const eatItem = p.eatItem;
    if (dry) dry.ahead = (_f, _t, d, off) => off + d - 1;
    battle.randomChance = () => false;
    p.eatItem = () => false;
    try {
      return battle.runEvent('FractionalPriority', p, null, move, 0) || 0;
    } finally {
      p.eatItem = eatItem;
      battle.randomChance = randomChance;
      if (dry) dry.ahead = prevAhead;
    }
  };
  const unseenCount = new Map();
  const shownLock = new Map();
  if (battle.actions && typeof battle.actions.switchIn === 'function') {
    const origSwitchIn = battle.actions.switchIn;
    override(battle.actions, 'switchIn', function (pokemon, ...rest) {
      if (!state.dry && !state.ended) {
        // Activating a new Pokemon changes the live field (e.g. Neutralizing
        // Gas, Cloud Nine, or an `onAnyModifyBoost` hidden ability), so flush
        // any already-active Pokemon's deferred `updateSpeed` before switching in.
        flushActivePending();
        const rec = pokemon && byPokemon.get(pokemon);
        if (rec) shownLock.delete(rec);
      }
      return origSwitchIn.call(this, pokemon, ...rest);
    });
  }
  let choosableTurn = -1;
  let choosableByRec = null;
  const captureChoosable = () => {
    if (state.dry || state.ended || battle.requestState !== 'move') return;
    choosableTurn = battle.turn;
    const safe = hidden ? hidden.safe : fn => fn();
    choosableByRec = memo(`choosable|${battle.turn}`, () => safe(() => withFracs(guarded(() => {
      const out = new Map();
      for (const side of battle.sides) {
        for (const p of side.active) {
          const rec = p && !p.fainted && byPokemon.get(p);
          if (!rec) continue;
          const locked = p.getLockedMove() || p.getSemiLockedMove();
          const choiceMove = !p.ignoringItem() && p.getItem().isChoice ? p.volatiles?.choicelock?.move : null;
          const activeLock = locked ? battle.dex.moves.get(locked).id : choiceMove || null;
          if (!activeLock) shownLock.delete(rec);
          const unseen = unseenCount.get(rec) || 0;
          let ids;
          // An unshown item or ability can lock, disable or free a move (a
          // Choice item, an Assault Vest): every move it has is offered, beside
          // Struggle, unless a move of its own locked it.
          if (hidden?.live(p) && !locked) {
            ids = [...new Set([...p.moveSlots.map(m => m.id), 'struggle'])];
          } else if (!unseen) {
            if (locked) {
              ids = [battle.dex.moves.get(locked).id];
            } else {
              const moves = p.getMoves();
              ids = moves.length ? moves.filter(m => !m.disabled).map(m => m.id) : ['struggle'];
            }
          } else if (activeLock && shownLock.get(rec) === activeLock && !p.volatiles?.encore) {
            // A move used out of sight spent PP the rebuild cannot count -
            // Pressure, one foe or two, takes more - so any move may have run
            // out, and Struggle is offered beside every move.
            ids = [...new Set([activeLock, 'struggle'])];
          } else {
            ids = [...new Set([...p.moveSlots.map(m => m.id), 'struggle'])];
          }
          const fracs = new Map(ids.map(id => [id, detFractionalPriority(p, battle.dex.getActiveMove(id))]));
          out.set(rec.id, { ids, fracs });
        }
      }
      return out;
    }))));
  };
  // With items and abilities unshown, each move's fractional priority under
  // every one that bears on it, asked here, when the queue asks it (Stall,
  // Quick Claw): a sort later reuses the one it was queued with, whatever the
  // Pokemon holds by then. Null where one cannot be asked dry.
  const withFracs = (out) => {
    if (!hidden || !(out instanceof Map)) return out;
    for (const [id, entry] of out) {
      const p = byId.get(id)?.pokemon;
      const read = () => entry.ids.map(m => detFractionalPriority(p, battle.dex.getActiveMove(m)));
      const mode = { unannounced: p };
      const each = p ? hidden.each(() => guarded(read), mode) : null;
      entry.held = mode.held;
      entry.fracsUnder = each && each.every(Array.isArray)
        ? new Map(entry.ids.map((m, k) => [m, [...new Set(each.map(r => r[k]))]]))
        : null;
    }
    return out;
  };
  const origMakeRequest = battle.makeRequest;
  override(battle, 'makeRequest', function (...args) {
    const out = origMakeRequest.apply(this, args);
    captureChoosable();
    return out;
  });
  captureChoosable();

  // The priority a queued move's Pokemon would be sorted at with each move the
  // turn's request let it choose, asked of the simulator the way the queue
  // asks it of the move it chose, its deterministic fractional priority
  // included when no proc printed `|-activate|` at the start of the turn. Run
  // dry, and keyed by sort so it outlives the pass.
  // With items and abilities unshown, a move's priority under each that bears
  // on it, every one listed: the move could have been sorted at any of them.
  // Ask Showdown for a move action's priority without evaluating the trailing
  // `action.pokemon.getActionSpeed()` (Gen 5+): `movePriorities` only uses
  // `asked.priority`, and running `getActionSpeed()` inside `hidden.each` would
  // both recompute Speed for every move and record `onModifySpe`/`onModifyBoost`
  // lookups that force hidden speed items/abilities into priority alternatives.
  // Installed once per Pokemon at `attachSpeed` init via `skipActionSpeed` so
  // `Pokemon` objects never get per-call property adds/deletes (which would
  // transition them into V8 dictionary mode and slow down `snapshot`).
  let skipActionSpeed = false;
  const askMovePriority = (asked) => {
    if (battle.gen <= 4 || !asked.pokemon) {
      battle.getActionSpeed(asked);
      return asked.priority || 0;
    }
    skipActionSpeed = true;
    try {
      battle.getActionSpeed(asked);
    } finally {
      skipActionSpeed = false;
    }
    return asked.priority || 0;
  };
  const movePriorities = (a) => memo(`pri|${sortOrdinal}|${a.pokemon.side.id}${a.pokemon.position}`, () => {
    const rec = byPokemon.get(a.pokemon);
    const offered = rec && choosableTurn === battle.turn ? choosableByRec?.get(rec.id) : null;
    const base = offered ? offered.ids : [...a.pokemon.moveSlots.map(slot => slot.id), 'struggle'];
    const ids = [...new Set([...base, ...(a.move?.id ? [a.move.id] : [])])];
    const ask = (useFast = true) => ids.map((id) => {
      const move = battle.dex.getActiveMove(id);
      const fractionalPriority = a.fractionalPriority > 0 ? a.fractionalPriority
        : offered?.fracs.has(id) ? offered.fracs.get(id)
          : detFractionalPriority(a.pokemon, move);
      const asked = { ...a, move, fractionalPriority };
      const priority = useFast ? askMovePriority(asked) : (battle.getActionSpeed(asked), asked.priority || 0);
      return { id, priority };
    });
    if (!hidden) {
      const res = guarded(() => ask(true));
      if (verifyRows) {
        const ref = checkRow(() => guarded(() => ask(false)));
        if (JSON.stringify(res) !== JSON.stringify(ref)) throw new Error(`VERIFY_ROWS movePriorities mismatch on ${a.pokemon.fullname}`);
      }
      return res;
    }
    // Under each that bears on it now, beside every fractional priority it
    // could have been queued with (`withFracs`); none known, none read.
    const fracs = offered?.fracsUnder;
    if (!(a.fractionalPriority > 0) && (!fracs || ids.some(id => !fracs.has(id)))) return null;
    const askEach = (useFast = true) => ids.flatMap((id) => {
      const move = battle.dex.getActiveMove(id);
      const baseFracs = a.fractionalPriority > 0 ? [a.fractionalPriority] : fracs.get(id);
      if (useFast && battle.gen > 4) {
        const basePriority = askMovePriority({ ...a, move, fractionalPriority: 0 });
        return baseFracs.map(fractionalPriority => ({
          id, priority: basePriority + fractionalPriority, fractionalPriority,
        }));
      }
      return baseFracs.map((fractionalPriority) => {
        const asked = { ...a, move, fractionalPriority };
        battle.getActionSpeed(asked);
        return { id, priority: asked.priority || 0, fractionalPriority };
      });
    });
    const runHiddenPriorities = (useFast) => {
      let independentHP = true;
      const action = speedInputs && rec && !rec.kn.known && !(a.fractionalPriority > 0) && { owner: rec.id };
      const askPriority = offered?.held || action ?
        () => hidden.watchHP(a.pokemon, () => askEach(useFast), () => { independentHP = false; }) : () => askEach(useFast);
      const each = hidden.each(() => guarded(askPriority), null, action);
      if (!each || !each.every(Array.isArray)) return null;
      const seen = new Set();
      const all = each.flat();
      const moves = all.filter(m => !seen.has(`${m.id}|${m.priority}`) && seen.add(`${m.id}|${m.priority}`));
      const id = a.move?.id;
      // Every queued fraction stays possible. The simulator read
      // this ability while sorting the action, after queueing.
      if (independentHP && action?.ability) {
        const groups = new Map();
        for (const [ability, rows] of action.ability.groups) {
          groups.set(ability, rows.flat().filter(m => m.id === id).map(m => m.priority));
        }
        if (new Set([...groups.values()].flat()).size > 1) moves.ability = { ...action.ability, id, groups };
      }
      // Keep only the queued fraction tied to an item. Every answer
      // from getActionSpeed for that fraction stays possible, including
      // answers that needed a different ability or other hidden gear.
      const k = offered?.held ? offered.ids.indexOf(id) : -1;
      if (independentHP && k >= 0 && !(a.fractionalPriority > 0)) {
        const groups = new Map();
        for (const [item, rows] of offered.held.groups) {
          const possible = all.filter(m => m.id === id && rows.some(r => r[k] === m.fractionalPriority));
          groups.set(item, possible.map(m => m.priority));
        }
        moves.held = { id, state: offered.held.state, groups };
      }
      return moves;
    };
    const moves = runHiddenPriorities(true);
    if (verifyRows) {
      const ref = checkRow(() => runHiddenPriorities(false));
      // Unstubbed `getActionSpeed()` can return `null` when a stateful
      // Speed-only ability (e.g. Unburden, Slow Start) triggers `onModifySpe`
      // without bearing on priority; whenever unstubbed succeeds, both must match.
      if (ref !== null) {
        const normAbility = (ab) => {
          if (!ab) return null;
          // A Speed lookup can split one more ability out of the default
          // group even when a different ability changes priority. Compare
          // the priorities applySpeed sees for every candidate in either
          // representation, including the default itself.
          const ids = [...new Set([...ab.ids, ...ab.groups.keys()])].sort();
          const out = Object.fromEntries(ids.map(id => {
            const rows = ab.groups.get(id) || ab.groups.get('');
            return [id, [...new Set(rows)].sort((x, y) => x - y)];
          }));
          // Unstubbed `getActionSpeed()` can pull Speed-only abilities (e.g. Unaware's
          // `onAnyModifyBoost`) into `action.ability` with identical priorities across
          // every ability, which is equivalent to no ability-dependent priority split.
          return new Set(Object.values(out).map(v => v.join(','))).size > 1 ? out : null;
        };
        const norm = list => (!list ? null : {
          list: [...list].sort((x, y) => `${x.id}|${x.priority}`.localeCompare(`${y.id}|${y.priority}`)),
          ability: normAbility(list.ability),
          held: list.held ? Object.fromEntries([...list.held.groups].map(([k, v]) => [k, [...new Set(v)].sort((x, y) => x - y)])) : null,
        });
        if (JSON.stringify(norm(moves)) !== JSON.stringify(norm(ref))) {
          throw new Error(`VERIFY_ROWS hidden movePriorities mismatch on ${a.pokemon.fullname}`);
        }
      }
    }
    return moves;
  });

  // Transform copies the moves, not the dynamaxLevel 0 a reading with moves
  // unseen packs: whether the copy's pool is open is the source's, taken at
  // the copy (a forme change after it leaves the copy as it was).
  const copiedOpen = new WeakMap();
  for (const side of battle.sides) {
    for (const p of side.pokemon) {
      const transformInto = p.transformInto;
      override(p, 'transformInto', function (pokemon, ...rest) {
        const out = transformInto.call(this, pokemon, ...rest);
        if (out) copiedOpen.set(this, pokemon.dynamaxLevel === 0 || (!!pokemon.transformed && copiedOpen.get(pokemon) !== false));
        return out;
      });
    }
  }

  const queue = battle.queue;
  const origSort = queue.sort;
  let queueSorting = 0;
  queue.sort = function () {
    let out;
    queueSorting++;
    try {
      out = origSort.call(this);
    } finally {
      queueSorting--;
    }
    if (!state.dry && !state.ended) {
      sync();
      // Where each acting Pokemon stands as the queue is sorted: a switch line
      // names the Pokemon coming in, never the one in that slot.
      // Only a cutoff read (`prefix.cutoffAt < Infinity`) can ask about a lone
      // action's Speed table (`cutoffSpeeds`); every other reader compares
      // distinct Pokemon of the same order. Keep lone actions in the trace
      // without simulating their tables or priorities on complete rebuilds.
      const compared = a => (!speedInputs && prefix.cutoffAt < Infinity) || this.list.some(b =>
        b.order === a.order && b.pokemon && b.pokemon !== a.pokemon);
      const entry = {
        turn: battle.turn,
        ordinal: sortOrdinal,
        list: this.list.map((a) => {
          const moves = a.choice === 'move' && a.pokemon && compared(a) ? movePriorities(a) : null;
          const p = a.pokemon || null;
          // Read here, at the sort: switching out clears `transformed`.
          const poolOpen = !!p && (p.dynamaxLevel === 0 || (!!p.transformed && copiedOpen.get(p) !== false));
          return {
            action: a, order: a.order, priority: a.priority || 0, pokemon: p,
            side: p?.side?.id ?? null, slot: p ? p.position : -1,
            moves, poolOpen,
          };
        }),
        speeds: new Map(),
      };
      for (const item of entry.list) {
        const rec = item.pokemon && byPokemon.get(item.pokemon);
        if (rec && !entry.speeds.has(rec) && compared(item)) {
          entry.speeds.set(rec, rec.pendingSpeed?.kind === 'act' ? resolveCachedSpeed(rec) : speedTable(rec));
        }
      }
      sortOrdinal++;
      sorts.push(entry);
      lastSort = entry;
    }
    return out;
  };
  // Where an effect sets an action's place, the simulator says so in the
  // action's order: Quash writes 201, and After You, Instruct, Round, the
  // Pledges and Shell Trap prioritize the action, which writes 3. Gen 9
  // sorts the queue again before every move, so a sort made after that has
  // the action in a bracket of its own, and the rules below compare only
  // items one sort had at the same order and priority. `changeAction`
  // inserts an action where no sort put it, so its turn is set aside.
  const prioritize = queue.prioritizeAction;
  queue.prioritizeAction = function (action, ...rest) {
    if (!state.dry && !state.ended) prioritized.set(action, sortOrdinal);
    return prioritize.call(this, action, ...rest);
  };
  const changeAction = queue.changeAction;
  queue.changeAction = function (...args) {
    tainted.add(battle.turn);
    return changeAction.apply(this, args);
  };
  // Whether an action was moved to the front after sort `S` was made, so its
  // place in `S` is not where it ran.
  const movedAfter = (action, S) => (prioritized.get(action) ?? -1) > S.ordinal;

  // If a move can rewrite the queue, even a *different* Pokemon's hidden
  // choice can decide who was promoted. Two moves already shown in their
  // original order through the start of the first such action still raced.
  // setActiveMove sees called moves as well as the one that called them.
  const firstReorder = new Map();
  const reorderable = new Map();
  const watchMove = move => {
    if (!move || state.dry || state.ended) return;
    if (!reorderable.has(move.id)) reorderable.set(move.id, moveReseatsQueue(battle.dex.moves.get(move.id)));
    if (reorderable.get(move.id) && !firstReorder.has(battle.turn)) firstReorder.set(battle.turn, executed.length);
  };
  const setActiveMove = battle.setActiveMove;
  override(battle, 'setActiveMove', function (move, ...rest) {
    watchMove(move);
    return setActiveMove.call(this, move, ...rest);
  });

  // Who stands in each active slot, keyed `p2a`, and the name the log shows
  // it by: its disguise's while Illusion holds.
  const standingNow = () => new Map(battle.sides.flatMap(side => side.active.filter(Boolean)
    .map(p => [`${side.id}${'abcd'[p.position]}`, { pokemon: p, name: p.illusion ? p.illusion.name : p.name, fainted: p.fainted }])));

  const origRun = battle.runAction;
  battle.runAction = function (action) {
    if (state.dry || state.ended) return origRun.call(this, action);
    sync();
    // Flush deferred `updateSpeed` tables before a mutating action runs so any
    // later sort that reads pre-action `pokemon.speed` sees the exact speed it
    // cached. `residual` immediately overwrites every active Pokemon's speed.
    if (action.choice !== 'residual') flushActivePending();
    const start = battle.log.length;
    const sort = lastSort;
    const standing = standingNow();
    const p = action.pokemon || null;
    const wasFainted = Boolean(p?.fainted);
    // A queued preparation can install a reorder handler before any move runs.
    if (action.choice === 'priorityChargeMove' || action.choice === 'beforeTurnMove') watchMove(action.move);
    try {
      return origRun.call(this, action);
    } finally {
      const end = battle.log.length;
      executed.push({ action, pokemon: p, start, end, sort, standing });
      const rec = action.choice === 'move' && p && !wasFainted ? byPokemon.get(p) : null;
      if (rec) {
        const slotPrefix = `${p.side.id}${'abcd'[p.position]}: `;
        const upto = Math.min(end, prefix.cutoffAt);
        let sawOwnMove = false;
        for (let i = start; i < upto; i++) {
          const line = String(battle.log[i] || '');
          const parts = line.split('|');
          if (parts[1] === 'move' && String(parts[2] || '').startsWith(slotPrefix)) {
            const from = tagsOf(line).from;
            if (!from || from === 'lockedmove') { sawOwnMove = true; break; }
          }
        }
        const curLock = p.getLockedMove() || p.getSemiLockedMove();
        const curChoice = !p.ignoringItem() && p.getItem().isChoice ? p.volatiles?.choicelock?.move : null;
        const activeLock = curLock ? battle.dex.moves.get(curLock).id : curChoice || null;
        if (sawOwnMove) {
          if (activeLock) shownLock.set(rec, activeLock);
          else shownLock.delete(rec);
        } else {
          unseenCount.set(rec, (unseenCount.get(rec) || 0) + 1);
          if (!activeLock || shownLock.get(rec) !== activeLock) shownLock.delete(rec);
        }
      }
    }
  };
  // The disguise an action's Pokemon was shown by as the action began, as
  // `{ key, ident }`, or null when it was shown by its own name.
  const disguiseOf = (ex) => {
    for (const [key, s] of ex.standing) {
      if (s.pokemon === ex.pokemon && s.name !== s.pokemon.name) return { key, ident: `${key}: ${s.name}` };
    }
    return null;
  };
  // Every name a Pokemon was shown by while it acted: its own and its
  // disguises'.
  const shownNames = (rec) => {
    const names = new Set([rec.name]);
    for (const ex of executed) {
      for (const s of ex.standing.values()) if (s.pokemon === rec.pokemon) names.add(s.name);
    }
    return names;
  };
  const fieldOf = ident => new RegExp(`(^|\\|| )${ident.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\||$)`);

  // The speed an event handler sorts by is the one `updateSpeed` cached, so
  // every candidate's is taken at that moment rather than when the sort runs.
  // A forme change (`setSpecies`, which Mega Evolution runs) caches the bare
  // Speed stat of the new forme until the next update.
  // Defer materializing `init` and `updateSpeed` tables until a sort needs
  // them or a mutating action is about to run: this skips bench `init` probes,
  // drops duplicate `commitChoices` / `insertChoice` updates, and merges
  // pre-sort `updateSpeed` with `queue.sort`.
  let speedUpdates = 0;
  let speciesUpdates = 0;
  const resolveCachedSpeed = (rec) => {
    if (rec?.pendingSpeed) {
      const { key, read, kind, eager } = rec.pendingSpeed;
      rec.pendingSpeed = null;
      if (verifyRows && eager !== undefined) {
        const now = checkRow(() => speedsUnder(rec, read));
        if (!sameSpeedResult(now, eager)) {
          throw new Error(`VERIFY_ROWS lazy cachedSpeed mismatch for ${rec.id} (${key})`);
        }
      }
      rec.cachedSpeed = speedMemo(key, rec, read, kind);
    }
    return rec?.cachedSpeed || null;
  };
  const flushActivePending = () => {
    for (const side of battle.sides) {
      for (const p of side.active) {
        const rec = p && byPokemon.get(p);
        if (rec?.pendingSpeed) resolveCachedSpeed(rec);
      }
    }
  };
  for (const rec of recs) {
    const p = rec.pokemon;
    const initRaw = !p.isActive;
    rec.cachedSpeed = null;
    rec.pendingSpeed = {
      key: 'init',
      kind: initRaw ? 'raw' : 'act',
      read: initRaw ? () => p.storedStats.spe : () => p.getActionSpeed(),
    };
    const origGetActionSpeed = p.getActionSpeed;
    override(p, 'getActionSpeed', function () {
      return skipActionSpeed ? 0 : origGetActionSpeed.call(this);
    });
    const setSpecies = p.setSpecies;
    override(p, 'setSpecies', function (...args) {
      const out = setSpecies.apply(this, args);
      if (!state.dry && !state.ended) {
        // A Transform's `setSpecies` is followed by the copied stats.
        const at = speciesUpdates++;
        rec.pendingSpeed = null;
        rec.cachedSpeed = args[2] ? null : speedMemo(`spc|${at}`, rec, () => this.storedStats.spe, 'raw');
      }
      return out;
    });
    const update = p.updateSpeed;
    override(p, 'updateSpeed', function () {
      const out = update.call(this);
      if (!state.dry && !state.ended) {
        const at = speedUpdates++;
        const read = () => p.getActionSpeed();
        rec.cachedSpeed = null;
        rec.pendingSpeed = {
          key: `upd|${at}`,
          kind: 'act',
          read,
          ...(verifyRows ? { eager: checkRow(() => speedsUnder(rec, read)) } : {}),
        };
      }
      return out;
    });
  }

  // Sorts by speed outside the action queue: switch-in abilities and the end
  // of the turn (`fieldEvent`), weather's pass over every Pokemon
  // (`eachEvent`). Each keeps the order its items were sorted into and the log
  // span each item's handler wrote - a handler is dispatched through
  // `singleEvent` by `fieldEvent`, through `runEvent` by `eachEvent`.
  const eventSorts = [];
  const open = [];
  const origSpeedSort = battle.speedSort;
  battle.speedSort = function (list, comparator) {
    // A handler run again dry by `readHandlerSort` gets the order it asks for.
    if (forcing && state.dry && sameItems(list, forcing.keys)) {
      putInOrder(list, forcing.order);
      forcing = null;
      return undefined;
    }
    const out = origSpeedSort.call(this, list, comparator);
    const top = open[open.length - 1];
    if (top && !top.entry.items && !state.dry) {
      const atTie = item => Object.create(item, { speed: { value: 0 }, effectOrder: { value: 0 } });
      const cmp = comparator || battle.comparePriority;
      const needSpeed = list.length > 1 || prefix.cutoffAt < Infinity;
      top.entry.items = list.map((item) => {
        const holder = item.effectHolder !== undefined ? item.effectHolder : item;
        // Before Showdown 7bb2fd186 slot conditions sorted with the
        // side as their holder. Their relative order cannot identify
        // the faster recipient. Keep the span for matching later effects.
        const rec = sideSlots && item.state?.isSlotCondition ? null : byPokemon.get(holder) || null;
        const cached = needSpeed && rec ? resolveCachedSpeed(rec) : null;
        return {
          raw: item,
          holder,
          effect: item.effect || null,
          order: item.order || 4294967296,
          priority: item.priority || 0,
          rec,
          plain: !!(cached && sortedBy(cached, item)),
        };
      });
      top.entry.strict = top.entry.eventid === 'SwitchIn' ? () => false
        : (x, y) => x.plain && y.plain && cmp.call(battle, atTie(x.raw), atTie(y.raw)) > 0;
      if (needSpeed) {
        for (const it of top.entry.items) {
          const cached = it.rec && resolveCachedSpeed(it.rec);
          if (cached) top.entry.speeds.set(it.rec, cached);
        }
      }
      if (list.length > 0) {
        // Any event handler dispatched after this sort (e.g. weather, Trick Room,
        // or Tailwind expiring during Residual) can change Speed for active
        // Pokemon that were not themselves in `list`, before a subsequent
        // `Update` sort reads their previously cached `pokemon.speed`.
        flushActivePending();
      }
      if (frames && !queueSorting && !state.ended && top.entry.eventid === 'SwitchIn') readHandlerSort(list, comparator, true);
    } else if (frames && !queueSorting && !state.dry && !state.ended) {
      readHandlerSort(list, comparator);
    }
    return out;
  };

  for (const [name, dispatch] of [['fieldEvent', 'singleEvent'], ['eachEvent', 'runEvent']]) {
    const orig = battle[name];
    battle[name] = function (eventid, ...rest) {
      if (state.dry || state.ended) return orig.call(this, eventid, ...rest);
      const entry = { kind: name, eventid, turn: battle.turn, items: null, spans: [], speeds: new Map() };
      open.push({ entry, dispatch, depth: 0 });
      try {
        return orig.call(this, eventid, ...rest);
      } finally {
        open.pop();
        eventSorts.push(entry);
      }
    };
  }
  {
    const origSingle = battle.singleEvent;
    battle.singleEvent = function (a0, a1, a2, a3, a4, a5, a6, a7) {
      const n = open.length;
      if (!n) return origSingle.call(this, a0, a1, a2, a3, a4, a5, a6, a7);
      const top = open[n - 1];
      if (top.dispatch !== 'singleEvent' || top.depth > 0 || state.dry) {
        top.depth++;
        try { return origSingle.call(this, a0, a1, a2, a3, a4, a5, a6, a7); } finally { top.depth--; }
      }
      const span = { holder: a3, effect: a1, start: battle.log.length };
      top.depth++;
      try {
        return origSingle.call(this, a0, a1, a2, a3, a4, a5, a6, a7);
      } finally {
        top.depth--;
        span.end = battle.log.length;
        top.entry.spans.push(span);
      }
    };
    const origRun = battle.runEvent;
    battle.runEvent = function (a0, a1, a2, a3, a4, a5, a6) {
      const n = open.length;
      if (!n) return origRun.call(this, a0, a1, a2, a3, a4, a5, a6);
      const top = open[n - 1];
      if (top.dispatch !== 'runEvent' || top.depth > 0 || state.dry) {
        top.depth++;
        try { return origRun.call(this, a0, a1, a2, a3, a4, a5, a6); } finally { top.depth--; }
      }
      const span = { holder: a1, effect: null, start: battle.log.length };
      top.depth++;
      try {
        return origRun.call(this, a0, a1, a2, a3, a4, a5, a6);
      } finally {
        top.depth--;
        span.end = battle.log.length;
        top.entry.spans.push(span);
      }
    };
  }

  // Every other sort a handler makes by speed - Magician's of the Pokemon its
  // move hit, a nested event's of its handlers - read by asking what the
  // other order would have printed. `frames` (evidence.mjs) is the code
  // running, innermost last; each frame is told the log length it was entered
  // and left at, so what it printed can be compared afterwards.
  const handlerSorts = [];
  let forcing = null;
  let handlerSortCount = 0;
  if (frames) {
    const push = frames.push;
    frames.push = function (...added) {
      for (const frame of added) frame.logAt = battle.log.length;
      return push.apply(this, added);
    };
    const splice = frames.splice;
    frames.splice = function (...args) {
      const removed = splice.apply(this, args);
      for (const frame of removed) frame.logEnd = battle.log.length;
      return removed;
    };
  }
  // The Pokemon whose speed a sorted item carries: a Pokemon itself, or the
  // one holding a handler's effect.
  const pokemonOf = item => (byPokemon.has(item) ? item : byPokemon.has(item?.effectHolder) ? item.effectHolder : null);
  // An item as running the same code again builds it anew: its Pokemon or
  // holder, and its effect.
  const keyOf = (item) => {
    const p = pokemonOf(item);
    return `${p ? byPokemon.get(p).id : item?.effectHolder?.id ?? ''}|${item?.effect?.id ?? ''}`;
  };
  const sameItems = (list, keys) => list.length === keys.length && list.map(keyOf).sort().join('\n') === [...keys].sort().join('\n');
  const putInOrder = (list, keys) => {
    const pool = list.slice();
    list.splice(0, list.length, ...keys.map(key => pool.splice(pool.findIndex(item => keyOf(item) === key), 1)[0]));
  };
  const varies = (speeds) => {
    if (speeds.tables) {
      let firstVal = undefined;
      for (const t of Object.values(speeds.tables)) {
        for (let v = 0; v < SPAN; v++) {
          if (firstVal === undefined) firstVal = t[v];
          else if (t[v] !== firstVal) return true;
        }
      }
      return false;
    }
    return speeds.table.some(v => v !== speeds.table[0]);
  };
  // Whether a table gives, at the replay's own Stat Points, the speed an item
  // was sorted by.
  const sortedBy = (speeds, item, speed = item.speed) => speeds.ownSpeed === speed;

  const permutations = (items) => {
    if (items.length <= 1) return [items.slice()];
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const rest = [...items.slice(0, i), ...items.slice(i + 1)];
      for (const tail of permutations(rest)) out.push([items[i], ...tail]);
    }
    return out;
  };

  /**
   * A sort a handler made: every speed-realizable order of the Pokemon tied by
   * the comparator at equal speed, where at least one of two Pokemon is hidden.
   * Each Pokemon's handlers within one bracket keep their relative place and
   * move together. The handler runs again dry from where it was entered in
   * every distinct order those speeds allow, and `speedRules` keeps only the
   * orders consistent with what the replay printed from there on.
   *
   * Switch-in effects are sorted the same way, by the action that switched
   * their Pokemon in, which runs again from the queue it started from. Each
   * handler there carries its Pokemon's speed less a fraction that only
   * breaks a tie, so one Pokemon's handlers stay together and two at one order
   * and priority are in speed order.
   */
  function readHandlerSort(list, comparator, switchIn = false) {
    const frame = frames[frames.length - 1];
    if (!frame || list.length < 2) return;
    if (switchIn ? frame.kind !== 'action' || frame.args?.[0]?.choice !== 'runSwitch' : frame.kind !== 'handler' && frame.kind !== 'event') return;
    const name = frame.effect?.name || (switchIn ? 'SwitchIn' : 'a handler');
    const atSpeed = item => Object.create(item, { speed: { value: 0 } });
    const bracket = item => [item.order || 4294967296, item.priority || 0].join('|');
    const tied = switchIn
      ? (a, b) => bracket(a) === bracket(b)
      : (a, b) => (comparator || battle.comparePriority)(atSpeed(a), atSpeed(b)) === 0;
    const speedOf = item => (switchIn ? pokemonOf(item)?.speed : item.speed);
    const sections = [[list[0]]];
    for (let i = 1; i < list.length; i++) {
      if (tied(list[i - 1], list[i])) sections[sections.length - 1].push(list[i]);
      else sections.push([list[i]]);
    }
    const grouped = [];
    const involved = [];
    const multiItems = new Map();
    for (const section of sections) {
      if (section.length < 2) {
        grouped.push({ fixed: section.map(keyOf) });
        continue;
      }
      const blocks = [];
      const seen = new Set();
      for (const item of section) {
        const rec = byPokemon.get(pokemonOf(item));
        if (!rec) {
          if (section.some(it => byPokemon.has(pokemonOf(it)))) {
            note(`${name}'s order`, 'an item with no Pokemon shared a speed bracket, so the order it sorted was not used');
          }
          return;
        }
        const prev = blocks[blocks.length - 1];
        if (prev && prev.rec === rec) {
          prev.keys.push(keyOf(item));
        } else {
          if (seen.has(rec)) {
            note(`${name}'s order`, `${label(rec)} appeared in two places of one speed bracket, so the order it sorted was not used`);
            return;
          }
          seen.add(rec);
          blocks.push({ rec, keys: [keyOf(item)] });
        }
      }
      if (blocks.length < 2) {
        grouped.push({ fixed: section.map(keyOf) });
        continue;
      }
      grouped.push({ blocks });
      for (const { rec } of blocks) {
        if (!involved.includes(rec)) involved.push(rec);
        if (!multiItems.has(rec)) multiItems.set(rec, []);
      }
      for (const item of section) multiItems.get(byPokemon.get(pokemonOf(item))).push(item);
    }
    if (involved.length < 2) return;
    if (involved.length > 4) {
      note(`${name}'s order`, `more than four Pokemon (${involved.length}) raced in one sort, so it was not used`);
      return;
    }
    const speeds = new Map();
    for (const rec of involved) {
      const f = resolveCachedSpeed(rec);
      if (f && multiItems.get(rec).every(it => sortedBy(f, it, speedOf(it)))) speeds.set(rec, f);
    }
    // Which orders the speeds allow is read off one table each: a speed an
    // unshown item or ability could have moved is not one table.
    if ([...speeds.values()].some(f => f.hi)) {
      note(`${name}'s order`, 'an item or ability the log never showed could have moved a speed in it, so it was not used');
      return;
    }
    const pairs = [];
    const pairSeen = new Set();
    for (const g of grouped) {
      if (!g.blocks) continue;
      for (let a = 0; a < g.blocks.length; a++) {
        for (let b = a + 1; b < g.blocks.length; b++) {
          const X = g.blocks[a].rec;
          const Y = g.blocks[b].rec;
          const id = X.id < Y.id ? `${X.id}|${Y.id}` : `${Y.id}|${X.id}`;
          if (pairSeen.has(id)) continue;
          pairSeen.add(id);
          const fx = speeds.get(X);
          const fy = speeds.get(Y);
          if (!fx || !fy || !(varies(fx) || varies(fy)) || alike(fx, fy)) continue;
          pairs.push([X, Y]);
        }
      }
    }
    if (!pairs.length) return;
    const ownerCounts = new Map();
    for (const f of speeds.values()) ownerCounts.set(f.owner, (ownerCounts.get(f.owner) || 0) + 1);
    const shared = [...ownerCounts].filter(([, c]) => c > 1).map(([o]) => o);
    const fitsSpeeds = (perm, fixed) => {
      let cap = Infinity;
      for (const rec of perm) {
        const f = speeds.get(rec);
        if (!f) continue;
        if (fixed && fixed.has(f.owner)) {
          const [nat, v] = fixed.get(f.owner);
          const t = (nat && f.tables?.[canonicalNatureName(nat)]) || f.table;
          const s = t[v];
          if (s > cap) return false;
          cap = s;
          continue;
        }
        let best = -Infinity;
        const tList = f.tables ? Object.values(f.tables) : [f.table];
        for (const t of tList) {
          for (let v = 0; v < SPAN; v++) {
            if (t[v] <= cap && t[v] > best) best = t[v];
          }
        }
        if (best === -Infinity) return false;
        cap = best;
      }
      return true;
    };
    const realizable = (perm) => {
      if (!shared.length) return fitsSpeeds(perm, null);
      const fixed = new Map();
      const walk = (idx) => {
        if (idx === shared.length) return fitsSpeeds(perm, fixed);
        const ownerRec = byId.get(shared[idx]);
        const nats = ownerRec?.kn.natures && !ownerRec.kn.nature ? [...ownerRec.kn.natures.keys()] : [null];
        for (const nat of nats) {
          for (let v = 0; v < SPAN; v++) {
            fixed.set(shared[idx], [nat, v]);
            if (walk(idx + 1)) return true;
          }
        }
        return false;
      };
      return walk(0);
    };
    const keys = list.map(keyOf);
    const keysSig = keys.join('\n');
    const buildOrder = (perm) => {
      const rank = new Map(perm.map((rec, idx) => [rec, idx]));
      const out = [];
      for (const g of grouped) {
        if (g.fixed) out.push(...g.fixed);
        else {
          const sorted = g.blocks.slice().sort((a, b) => rank.get(a.rec) - rank.get(b.rec));
          for (const b of sorted) out.push(...b.keys);
        }
      }
      return out;
    };
    const byOrder = new Map();
    for (const perm of permutations(involved)) {
      if (!realizable(perm)) continue;
      const order = buildOrder(perm);
      const sig = order.join('\n');
      let entry = byOrder.get(sig);
      if (!entry) {
        entry = { order, perms: [] };
        byOrder.set(sig, entry);
      }
      entry.perms.push(perm);
    }
    if (!byOrder.has(keysSig)) {
      note(`${name}'s order`, 'its own sorted order was not among the orders its speeds allow, so it was not used');
      return;
    }
    if (byOrder.size < 2) return;
    const entries = [...byOrder.values()];
    const sortedAt = entries.findIndex(e => e.order.join('\n') === keysSig);
    const sortPrefix = `hsort|${battle.turn}|${battle.log.length}|${name}|${keysSig}|`;
    const kept = list.slice();
    const runDry = order => guarded(() => {
      const at = battle.log.length;
      forcing = { keys, order };
      try {
        frame.rerun();
        return battle.log.slice(at);
      } catch {
        return null;
      } finally {
        forcing = null;
      }
    });
    // A rerun an unshown item or ability bears on says nothing of the order.
    const run = order => hidden ? hidden.independent(() => runDry(order), 'hidden') : runDry(order);
    let runs;
    try {
      runs = entries.map(({ order }) => memo(`${sortPrefix}${order.join('\n')}`, () => run(order)));
    } finally {
      list.splice(0, list.length, ...kept);
    }
    if (runs.includes('hidden')) {
      note(`${name}'s order`, 'an item or ability the log never showed bears on it, so it was not used');
      return;
    }
    const baseRun = runs[sortedAt];
    if (baseRun && runs.every(r => r && r.length === baseRun.length && r.every((l, k) => l === baseRun[k]))) return;
    for (const r of involved) if (r.unpinned) r.needsNaturePass = true;
    handlerSorts.push({ frame, pairs, entries, sortedAt, runs, speeds, turn: battle.turn, name });
  }

  // Whether the channel the replay was seen from reads `side`'s secret half of
  // a `|split|` line, as the replay's view of the log shows.
  const secrets = new Map();
  const readsSecret = (side) => {
    if (!secrets.has(side)) {
      let seen = false;
      for (const e of view) {
        if (battle.log[e.at - 1] === `|split|${side}`) { seen = true; break; }
        if (battle.log[e.at - 2] === `|split|${side}`) break;
      }
      secrets.set(side, seen);
    }
    return secrets.get(side);
  };
  // Raw lines that start at raw index `base`, as that channel shows them,
  // each with its raw index.
  const shownOf = (raw, base) => {
    const out = [];
    for (let i = 0; i < raw.length; i++) {
      const split = /^\|split\|(p[1-4])$/.exec(raw[i]);
      if (split) {
        const at = readsSecret(split[1]) ? i + 1 : i + 2;
        if (raw[at]) out.push({ line: raw[at], at: base + at });
        i += 2;
        continue;
      }
      if (raw[i]) out.push({ line: raw[i], at: base + i });
    }
    return out;
  };
  const sortOf = new WeakMap();
  /**
   * "X went first, Y after" as a bound between the Pokemon whose Stat Points
   * each one's speed stands on - the two themselves, unless a Speed Swap
   * handed one the other's.
   */
  const ruleOf = (X, Y, speeds, turn, what, strict = false) => {
    const fx = speeds.get(X)?.hi || speeds.get(X);
    const fy = speeds.get(Y)?.lo || speeds.get(Y);
    if (!fx || !fy) return null;
    const rule = {
      fast: byId.get(fx.owner),
      slow: byId.get(fy.owner),
      actors: [X.id, Y.id],
      tf: fx.table,
      ts: fy.table,
      ...(fx.tables ? { tfByNature: fx.tables } : {}),
      ...(fy.tables ? { tsByNature: fy.tables } : {}),
      ...(strict ? { strict: true } : {}),
      turn,
      what,
    };
    sortOf.set(rule, speeds);
    return rule;
  };

  let scaffoldOrders = [];
  let cutoffSpeeds = [];
  const heldOrders = new Map(), pairedOrders = new Map();
  function speedRules() {
    heldOrders.clear();
    pairedOrders.clear();
    const upTo = Math.min(prefix.cutoffAt, battle.log.length);
    const firstAt = (at) => {
      let lo = 0;
      let hi = view.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (view[mid].at < at) lo = mid + 1; else hi = mid; }
      return lo;
    };
    // Whether the line at raw index `at`, naming slot `key` by a disguise, was
    // `p`'s: a `|replace|` naming `p` in that slot comes after it, before
    // anything switches in there (`unmaskedAfter`).
    const settled = (p, key, at) => unmaskedAfter(p, { side: key.slice(0, 2), slot: 'abcd'.indexOf(key[2]) }, at);
    // An action the replay shows: one of its lines names the Pokemon acting,
    // by its own name or by the disguise it began the action in once a
    // `|replace|` settles that disguise as its, or for a switch, which names
    // the Pokemon coming in, shows a switch into the slot the one going out
    // stood in.
    const visible = (ex) => {
      const rec = ex.pokemon && byPokemon.get(ex.pokemon);
      if (!rec || ex.start >= upTo) return false;
      const out = SWITCHES.has(ex.action?.choice) ? ex.sort?.list.find(item => item.action === ex.action) : null;
      if (SWITCHES.has(ex.action?.choice) && !(out?.slot >= 0)) return false;
      const me = out ? new RegExp(`^\\|switch\\|${out.side}${'abcd'[out.slot]}: `)
        : new RegExp(`(^|\\|| )${rec.side}[a-d]: ${rec.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\||$)`);
      const disguise = out ? null : disguiseOf(ex);
      const as = disguise && fieldOf(disguise.ident);
      for (let i = firstAt(ex.start); i < view.length && view[i].at < Math.min(ex.end, upTo); i++) {
        if (me.test(view[i].line)) return true;
        if (as && as.test(view[i].line) && settled(ex.pokemon, disguise.key, view[i].at)) return true;
      }
      return false;
    };
    // A move a Pokemon used of its own choice: its move line, with no `[from]`
    // but a lock, naming that move - not one another effect called, nor one a
    // flinch or full paralysis kept it from showing. The line names the
    // Pokemon by its own name, or by `ident` when given.
    const ownMove = (line, rec, id, ident = null) => {
      const parts = String(line).split('|');
      const who = parts[2] || '';
      if (parts[1] !== 'move') return false;
      if (ident ? who !== ident : !new RegExp(`^${rec.side}[a-d]: `).test(who) || identName(who) !== rec.name) return false;
      const from = tagsOf(String(line)).from;
      return (!from || from === 'lockedmove') && String(parts[3]).toLowerCase().replace(/[^a-z0-9]/g, '') === id;
    };
    // An Encore begun on the Pokemon earlier in the turn, in the lines shown
    // before raw index `at`, naming it by any name it was shown by: its move
    // line then shows the encored move, not the one it chose.
    const encoredBefore = (rec, at) => {
      const names = shownNames(rec);
      for (let i = firstAt(at) - 1; i >= 0; i--) {
        const parts = view[i].line.split('|');
        if (parts[1] === 'turn') return false;
        if (parts[1] === '-start' && /Encore$/.test(parts[3] || '') && identSide(parts[2]) === rec.side && names.has(identName(parts[2]))) return true;
      }
      return false;
    };
    // The rebuild sorted the action at the priority the real one had: it is
    // no move, or the replay shows its Pokemon using the very move the rebuild
    // queued, of its own choice. A move the rebuild chose in place of one the
    // replay never shows sorts at a priority of its own.
    const sorted = (ex) => {
      if (ex.action?.choice !== 'move') return true;
      const rec = byPokemon.get(ex.pokemon);
      const id = ex.action.move?.id;
      if (!rec || !id || encoredBefore(rec, ex.start)) return false;
      const disguise = disguiseOf(ex);
      for (let i = firstAt(ex.start); i < view.length && view[i].at < Math.min(ex.end, upTo); i++) {
        if (ownMove(view[i].line, rec, id)) return true;
        if (disguise && ownMove(view[i].line, rec, id, disguise.ident) && settled(ex.pokemon, disguise.key, view[i].at)) return true;
      }
      return false;
    };
    // An Encore begun on `rec` by `line`.
    const encore = (line, rec) => {
      const parts = String(line || '').split('|');
      return parts[1] === '-start' && /Encore$/.test(parts[3] || '') && identSide(parts[2]) === rec.side && shownNames(rec).has(identName(parts[2]));
    };
    // Q's queued move is the one Q really chose when the replay, later in the
    // turn, shows Q using that very move of its own choice, with no Encore
    // begun on it before.
    const realLater = (rec, id) => {
      if (!rec || !id || encoredBefore(rec, prefix.cutoffAt)) return false;
      for (const line of [prefix.observedLine, ...(prefix.observedAfter || [])]) {
        const parts = String(line || '').split('|');
        if (parts[1] === 'turn' || encore(line, rec)) return false;
        if (ownMove(line, rec, id)) return true;
      }
      return false;
    };
    // A queued move whose user fainted in that slot before the cutoff, without
    // leaving it or acting, went after X when no move it has sorts below X's.
    // So did one the rebuild never ran whose user stood there unfainted as X
    // began and, before the cutoff and without acting, was forced out of it -
    // the switch cancels its action (`queue.cancelAction`) - or saw the
    // battle end, which leaves the queue unrun. An unrun action is never
    // compared on a turn whose move could have reordered the queue.
    // A side with Illusion can stand one Pokemon in a slot for
    // another, so there that says nobody for certain. `ex` is X's run.
    const faintedLater = (item, ex, unrun = false) => {
      if (item.action?.choice !== 'move' || !(item.slot >= 0)) return false;
      const rec = item.pokemon && byPokemon.get(item.pokemon);
      if (!rec) return false;
      const slot = `${item.side}${'abcd'[item.slot]}`;
      const stood = ex.standing.get(slot);
      // An Encore begun on it this turn can have queued its move again, at a
      // priority the rebuild's guess never had.
      let waiting = unrun && stood?.pokemon === item.pokemon && !stood.fainted && !disguisable(item.side) && !encoredBefore(rec, ex.start);
      for (let j = firstAt(ex.start); j < view.length && view[j].at < upTo; j++) {
        const parts = view[j].line.split('|');
        if (parts[1] === 'turn') return false;
        // Ally Switch moves it out of the slot it is followed in.
        if (parts[1] === 'swap' || encore(view[j].line, rec)) waiting = false;
        if ((parts[1] === 'switch' || parts[1] === 'drag') && String(parts[2] || '').startsWith(`${slot}: `)) return waiting;
        if (parts[1] === 'faint' && String(parts[2] || '').startsWith(`${slot}: `)) {
          return identName(parts[2]) === rec.name || settled(item.pokemon, slot, view[j].at);
        }
        if (parts[1] === 'win' || parts[1] === 'tie') return waiting;
      }
      return false;
    };
    const shown = new Map(executed.map((ex) => {
      const seen = visible(ex);
      return [ex.action, { ex, seen, on: seen && sorted(ex) }];
    }));
    const order = new Map(executed.map((ex, i) => [ex.action, i]));
    // The log diverged on who moved: the observed order is the true one. A
    // side with Illusion can print one Pokemon's name for another, so a name
    // the replay's line gives on that side says nobody for certain.
    const cut = view.find(e => e.at === prefix.cutoffAt);
    const disguisable = sideId => !!battle.sides.find(side => side.id === sideId)?.pokemon.some(p => p.baseAbility === 'illusion');
    // Who stood where as the last action begun by the cutoff began: the
    // battle itself has run on past the cutoff.
    const standing = [...executed].reverse().find(e => e.start <= prefix.cutoffAt)?.standing || new Map();
    // Who a line at the cutoff names: the Pokemon then in that slot when it
    // shows that name, its own or the one it is disguised as; otherwise, on a
    // side with no Illusion user, the Pokemon of that name.
    const named = (ident) => {
      const s = standing.get(String(ident).slice(0, 3));
      if (s && (s.name === identName(ident) || s.pokemon.name === identName(ident))) return byPokemon.get(s.pokemon) || null;
      return disguisable(identSide(ident)) ? null : byIdent.get(`${identSide(ident)}:${identName(ident)}`) || null;
    };
    const was = opens(prefix.observedLine, prefix.observedAfter?.[0]);
    const cutAt = cut ? view.indexOf(cut) : -1;
    const got = cut ? opens(cut.line, view[cutAt + 1]?.line) : null;
    // The move P really chose this turn: its first own move line from here
    // to the turn's end, unless an Encore begun on it this turn before then
    // put another in its place. A rebuild that chose another for it sorted
    // another priority, and then the order says nothing about speed.
    const chosen = () => {
      const P = named(was.ident);
      if (!P || encoredBefore(P, prefix.cutoffAt)) return null;
      for (const line of [prefix.observedLine, ...(prefix.observedAfter || [])]) {
        const parts = String(line || '').split('|');
        if (parts[1] === 'turn' || encore(line, P)) return null;
        const from = tagsOf(String(line)).from;
        if (parts[1] === 'move' && parts[2] === was.ident && (!from || from === 'lockedmove')) return String(parts[3]).toLowerCase().replace(/[^a-z0-9]/g, '');
      }
      return null;
    };
    // The queued action the replay's line at the cutoff opens: P's move, P's
    // Mega Evolution, or the switch out of the slot the line names. A move P
    // never showed - it flinched, or was fully paralysed - is still its one
    // queued move action in that sort when no Encore rewrote the queue.
    const diverged = !!(was && got && (was.ident !== got.ident || was.kind !== got.kind));
    const cutEx = diverged ? executed.find(e => e.start <= prefix.cutoffAt && prefix.cutoffAt < e.end && !shown.get(e.action)?.seen) : null;
    const cutIndex = cutEx ? executed.indexOf(cutEx) : -1;
    const cutSort = cutEx?.sort;
    const cutItem = cutSort?.list.find(item => item.action === cutEx.action) || null;
    const chosenMove = diverged && was.kind === 'move' ? chosen() : null;
    // The lines strictly before the cutoff match the replay. Read the
    // outgoing slot there, before its switch. Its entry can be a disguise
    // unless the replay revealed the occupant or no teammate could copy it.
    const switcherShown = (item, at) => {
      const rec = byPokemon.get(item.pokemon);
      if (!rec || item.slot < 0) return false;
      const slot = `${item.side}${'abcd'[item.slot]}: `;
      for (let i = firstAt(Math.min(at, prefix.cutoffAt)) - 1; i >= 0; i--) {
        const [, kind, who] = view[i].line.split('|');
        if (kind === 'swap' && identSide(who) === item.side) return false;
        if (!who?.startsWith(slot)) continue;
        if (kind === 'replace') return identName(who) === rec.name;
        if (kind === 'switch' || kind === 'drag') return identName(who) === rec.name && !couldBeDisguised(item.pokemon);
      }
      return false;
    };
    const yo = (() => {
      if (!diverged || !cutSort || tainted.has(cutSort.turn) || firstReorder.has(cutSort.turn)) return null;
      if (was.kind === 'switch') {
        return cutSort.list.find(it => it !== cutItem && ofKind(it.action, 'switch') && !movedAfter(it.action, cutSort)
          && it.side === identSide(was.ident) && it.slot === 'abcd'.indexOf(String(was.ident)[2])) || null;
      }
      const P = named(was.ident);
      if (!P) return null;
      if (was.kind === 'mega') {
        return cutSort.list.find(it => it !== cutItem && ofKind(it.action, 'mega') && !movedAfter(it.action, cutSort)
          && it.pokemon === P.pokemon) || null;
      }
      if (chosenMove) {
        return cutSort.list.find(it => it !== cutItem && it.action?.choice === 'move' && !movedAfter(it.action, cutSort)
          && it.pokemon === P.pokemon && it.action.move?.id === chosenMove) || null;
      }
      if (encoredBefore(P, prefix.cutoffAt)) return null;
      const cands = cutSort.list.filter(it => it !== cutItem && it.action?.choice === 'move' && !movedAfter(it.action, cutSort)
        && it.pokemon === P.pokemon);
      return cands.length === 1 ? cands[0] : null;
    })();
    // Which moves each queued move action could have chosen: the one the replay
    // shows it using of its own choice, or every move the request offered it
    // unless an Encore begun on it earlier in the turn rewrote the queue. An
    // action that ran before another at the same order had no lower priority,
    // so any move of the second above the first's highest, or of the first
    // below the second's lowest, could not have been chosen; when the first's
    // highest equals the second's lowest, both ran at that priority and speed
    // ordered them.
    const feasible = new Map();
    // The replay shows the very move the action queued.
    const pinned = (item, S) => {
      const sh = shown.get(item.action);
      return !!(sh?.on || (yo && item.action === yo.action && chosenMove)
        || (!sh?.seen && (!yo || item.action !== yo.action) && S.turn === prefix.turn
          && realLater(item.pokemon && byPokemon.get(item.pokemon), item.action.move?.id)));
    };
    // A closed reading with moves still unseen packs dynamaxLevel 0, and
    // Transform copies the moves, not the marker: the sort read both
    // (`poolOpen`). A move action the replay does not pin to its move then has
    // an unknown priority: its line can be a flinch or a full paralysis, and
    // the moves seen so far, or the stand-in, are not every move it could
    // have chosen.
    const priorityUnknown = (item, S) => item?.action?.choice === 'move' && !!item.poolOpen && !pinned(item, S);
    const movesFor = (item, S) => {
      if (item.action?.choice !== 'move') return null;
      let set = feasible.get(item.action);
      if (set) return set;
      const rec = item.pokemon && byPokemon.get(item.pokemon);
      const sh = shown.get(item.action);
      const at = sh?.seen ? sh.ex.start : prefix.cutoffAt;
      if (!rec || !item.moves || encoredBefore(rec, at)) {
        set = new Set();
      } else if (pinned(item, S)) {
        set = new Set([item.action.move.id]);
      } else {
        set = new Set(item.moves.map(m => m.id));
      }
      feasible.set(item.action, set);
      return set;
    };
    const prioritiesIn = (item, S) => {
      if (item.action?.choice !== 'move') return [item.priority];
      const set = movesFor(item, S);
      return item.moves ? item.moves.filter(m => set.has(m.id)).map(m => m.priority) : [];
    };
    const pairs = [];
    const cutoffPair = (u, v, S, firstActionAt = prefix.cutoffAt) => {
      if (SWITCHES.has(u.action?.choice) && !switcherShown(u, firstActionAt)) return;
      if (SWITCHES.has(v.action?.choice) && !switcherShown(v, prefix.cutoffAt)) return;
      pairs.push({ u, v, S, atCutoff: true });
    };
    // Each action against those its last sort had after it at the same order,
    // as that sort had them - never the order an effect wrote on the action
    // since, as Quash does - unless it was moved to the front after that sort.
    for (const [i, ex] of executed.entries()) {
      const S = ex.sort;
      if (!S || tainted.has(S.turn) || movedAfter(ex.action, S) || !shown.get(ex.action)?.seen) continue;
      const at = S.list.findIndex(item => item.action === ex.action);
      if (at < 0) continue;
      const x = S.list[at];
      const reorder = firstReorder.get(S.turn);
      for (const y of S.list.slice(at + 1)) {
        if (!y.pokemon || y.pokemon === x.pokemon || y.order !== x.order) continue;
        const later = order.get(y.action);
        const second = shown.get(y.action);
        if (reorder !== undefined && !(shown.get(ex.action).on && second?.on && i < later && later <= reorder)) continue;
        // Or it went past the cutoff, and the replay shows it using, later in
        // the turn, the very move the rebuild queued for it.
        const shownLater = () => y.action?.choice === 'move' && S.turn === prefix.turn && realLater(byPokemon.get(y.pokemon), y.action.move?.id);
        const knockedOut = () => !movedAfter(y.action, S) && faintedLater(y, ex, later === undefined);
        const atCut = S.turn === prefix.turn && cutIndex >= 0 && i < cutIndex && yo && y.action === yo.action && !movedAfter(yo.action, S);
        // A rebuild stops at the cutoff, so one the replay shows only past it
        // may never have run.
        if (later === undefined ? (shownLater() || knockedOut()) : later > i && (second?.seen || knockedOut() || shownLater())) {
          pairs.push({ u: x, v: y, S, atCutoff: false });
        } else if (atCut) {
          cutoffPair(x, y, S, ex.start);
        }
      }
    }
    if (yo && cutSort && !tainted.has(cutSort.turn) && !movedAfter(yo.action, cutSort)) {
      // The reconstruction may have queued a switch for the other slot only
      // as a guess. Compare its order only if the replay shows that switch
      // in the same sequence of switches.
      const cutSwitchSeen = () => {
        const slot = got.ident.slice(0, 3);
        for (const line of prefix.observedAfter) {
          const [, kind, who] = line.split('|');
          if (kind === 'switch' && opens(line)?.kind === 'switch') {
            if (who?.slice(0, 3) === slot) return sameDisplay(cut.line, line);
          } else if (ACTION_START.has(kind) || kind === 'faint' || kind === 'swap') {
            return false;
          }
        }
        return false;
      };
      if (cutItem && cutItem !== yo && ofKind(cutItem.action, got.kind) && cutItem.pokemon && cutItem.pokemon !== yo.pokemon
        && cutItem.order === yo.order && !movedAfter(cutItem.action, cutSort)
        && (got.kind !== 'switch' || cutSwitchSeen())) {
        cutoffPair(yo, cutItem, cutSort);
      }
      for (const z of cutSort.list) {
        if (z === yo || z === cutItem || !z.pokemon || z.pokemon === yo.pokemon || z.order !== yo.order) continue;
        if (z.action?.choice !== 'move' || movedAfter(z.action, cutSort) || shown.get(z.action)?.seen) continue;
        const Z = byPokemon.get(z.pokemon);
        if (Z && cutSort.turn === prefix.turn && realLater(Z, z.action.move?.id)) {
          cutoffPair(yo, z, cutSort);
        }
      }
    }
    let narrowed = true;
    while (narrowed) {
      narrowed = false;
      for (const { u, v, S } of pairs) {
        if (priorityUnknown(u, S) || priorityUnknown(v, S)) continue;
        const pu = prioritiesIn(u, S);
        const pv = prioritiesIn(v, S);
        if (!pu.length || !pv.length) continue;
        const maxU = Math.max(...pu);
        const minV = Math.min(...pv);
        if (v.action?.choice === 'move' && v.moves) {
          const sv = movesFor(v, S);
          for (const m of v.moves) {
            if (sv.has(m.id) && v.moves.every(x => x.id !== m.id || x.priority > maxU)) { sv.delete(m.id); narrowed = true; }
          }
        }
        if (u.action?.choice === 'move' && u.moves) {
          const su = movesFor(u, S);
          for (const m of u.moves) {
            if (su.has(m.id) && u.moves.every(x => x.id !== m.id || x.priority < minV)) { su.delete(m.id); narrowed = true; }
          }
        }
      }
    }
    // A cached Speed used to order handlers and a Speed read at
    // queue sort can come from the same item. Handler and switch
    // orders already have a fixed priority. Keep the comparator's
    // tie decision with every equipment class that uses the order.
    const heldOrder = (X, Y, speeds, strict = false, u, v, pu, pv) => {
      if (!speedInputs || !X || !Y || X === Y) return;
      // Either participant can be hidden. For a given holder, let
      // the other have any Speed and priority the simulator allowed
      // at this sort, independently at every comparison.
      const keep = (rec, opponent, fast, actor, priorities) => {
        if (rec.kn.known) return;
        const other = speeds.get(opponent);
        const bound = fast ? other?.lo || other : other?.hi || other;
        if (!bound?.table.length || bound.owner !== opponent.id) return;
        const extreme = fast ? Math.min : Math.max;
        const fixed = extreme(...bound.table), priority = priorities && extreme(...priorities);
        if (!Number.isFinite(fixed)) return;
        const remember = (speed, queue) => {
          if (!heldOrders.has(speed.state)) heldOrders.set(speed.state, []);
          const order = { rec, fast, speed, queue, fixed, priority, bound, strict };
          heldOrders.get(speed.state).push(order);
          return order;
        };
        // Keep each ability's priority with its Speed. If another
        // effect can change priority, allow every observed choice.
        const read = speeds.get(rec);
        const { ability, held } = read || {};
        let innate;
        const priorityRows = actor?.moves?.ability;
        const best = fast ? read?.hi || read : read?.lo || read;
        if (priorityRows && priorityRows.id === actor.action.move.id && best?.owner === rec.id &&
            (!ability || ability.state === priorityRows.state)) {
          // A priority effect need not change Speed. Give an
          // unobserved ability the most favourable Speed at this sort.
          innate = remember(ability || { ...priorityRows, groups: new Map([['', [best]]]) }, priorityRows);
        } else if (ability) {
          const open = actor && Math.max(...pu) !== Math.min(...pv);
          innate = remember(ability, open ? { groups: new Map([['', fast ? pu : pv]]) } : undefined);
        }
        const queue = actor?.moves?.held;
        const item = held && (!actor || queue && queue.id === actor.action.move.id && queue.state === held.state)
          ? remember(held, queue) : null;
        return { item, ability: innate, priority, bound };
      };
      const left = keep(X, Y, true, u, pv), right = keep(Y, X, false, v, pu);
      if (X.kn.known || Y.kn.known) return;
      // A holder's item and its opponent's ability can both be
      // needed for a tie. Keep the same axis per actor across sorts.
      const add = (kind, other = kind) => {
        const a = left?.[kind], b = right?.[other];
        const key = [X.id + ':' + kind, Y.id + ':' + other].sort().join();
        if (!pairedOrders.has(key)) pairedOrders.set(key, []);
        const pair = [a || { rec: X, fast: true, other: right, strict }, b || { rec: Y, fast: false, other: left, strict }];
        pairedOrders.get(key).push(X.id < Y.id ? pair : pair.reverse());
      };
      if (left?.item || right?.item) add('item');
      if (originalAbilities && (left?.ability || right?.ability)) {
        add('ability');
        if (left?.ability && right?.item) add('ability', 'item');
        if (left?.item && right?.ability) add('item', 'ability');
      }
      // Even fixed equipment can leave gaps between attainable
      // Speeds. Comparing only the two extremes misses those gaps.
      if (left && right && !left.item && !right.item && !left.ability && !right.ability) add('plain');
    };
    const pushPairRule = ({ u, v, S }) => {
      if (priorityUnknown(u, S) || priorityUnknown(v, S)) return;
      const pu = prioritiesIn(u, S);
      const pv = prioritiesIn(v, S);
      if (!pu.length || !pv.length) return;
      const X = byPokemon.get(u.pokemon);
      const Y = byPokemon.get(v.pokemon);
      if (speedInputs && u.action.choice === 'move' && v.action.choice === 'move' &&
          shown.get(u.action)?.on && shown.get(v.action)?.on) {
        heldOrder(X, Y, S.speeds, false, u, v, pu, pv);
      }
      if (Math.max(...pu) !== Math.min(...pv)) return;
      const rule = X && Y && X !== Y ? ruleOf(X, Y, S.speeds, S.turn, `${label(X)} ${verbOf(u.action)} before ${label(Y)}`) : null;
      if (rule && SWITCHES.has(u.action.choice) && SWITCHES.has(v.action.choice)) heldOrder(X, Y, S.speeds);
      if (rule) rules.push(rule);
    };
    const rules = [];
    for (const pair of pairs) if (!pair.atCutoff) pushPairRule(pair);

    // Handlers of one event sorted at the same order and priority ran in speed
    // order, so a Pokemon whose handler wrote a line first had at least the
    // speed of one whose handler wrote a line after it.
    const shownIn = (span) => {
      for (let i = firstAt(span.start); i < view.length && view[i].at < span.end; i++) {
        if (view[i].at < upTo) return true;
      }
      return false;
    };
    // Each span belongs to the next item it can: handlers run in sorted order.
    const matched = (entry) => {
      const out = [];
      let next = 0;
      for (const span of entry.spans) {
        let j = next;
        while (j < entry.items.length && !(entry.items[j].holder === span.holder
          && (!span.effect || !entry.items[j].effect || entry.items[j].effect === span.effect))) j++;
        if (j === entry.items.length) continue;
        next = j + 1;
        out.push({ span, item: entry.items[j] });
      }
      return out;
    };
    const eventRule = (entry, x, y) => {
      if (!x.rec || !y.rec || x.rec === y.rec || x.order !== y.order || x.priority !== y.priority) return;
      const name = it => (entry.kind === 'eachEvent' ? entry.eventid : it.effect?.name || entry.eventid);
      const strict = !!entry.strict?.(x, y);
      const rule = ruleOf(x.rec, y.rec, entry.speeds, entry.turn, `${label(x.rec)}'s ${name(x)} came before ${label(y.rec)}'s ${name(y)}`, strict);
      if (rule && x.plain && y.plain) heldOrder(x.rec, y.rec, entry.speeds, strict);
      if (rule) rules.push(rule);
    };
    for (const entry of eventSorts) {
      if (!entry.items) continue;
      const shown = matched(entry).filter(m => m.item.rec && shownIn(m.span)).map(m => m.item);
      for (let a = 0; a < shown.length; a++) {
        for (let b = a + 1; b < shown.length; b++) eventRule(entry, shown[a], shown[b]);
      }
    }

    // A sort a handler made, read off what every speed-realizable order would
    // have printed. The run in the sort's own order must print what the handler
    // printed. Each order whose lines agree with the verified replay - and with
    // the replay's continuation where one ends or diverges at the cutoff, when
    // at least one order does - stays possible; one Pokemon came before another
    // when it precedes it in every surviving order.
    const hardLine = (rawLine, turnZero = false) => {
      const h = battleLines([rawLine])[0];
      if (h === undefined) return undefined;
      const kind = h.split('|')[1];
      return turnZero && SOFT_PRETURN.has(kind) ? undefined : h;
    };
    const nextAfter = (at, turnZero = false) => {
      for (let i = firstAt(at); i < view.length; i++) {
        const line = hardLine(view[i].line, turnZero);
        if (line !== undefined) return { line, at: view[i].at };
      }
      return null;
    };
    let cutoffHandlerSpeeds = null;
    for (const read of handlerSorts) {
      const { frame, entries, sortedAt, runs } = read;
      if (frame.logAt === undefined || frame.logEnd === undefined || frame.logAt > upTo) continue;
      const real = battle.log.slice(frame.logAt, frame.logEnd);
      const sortedRaw = runs[sortedAt];
      if (!sortedRaw || sortedRaw.length !== real.length || sortedRaw.some((line, i) => line !== real[i]) || runs.some(r => !r)) {
        note(`${read.name}'s order`, 'running the handler again did not print what it printed, so the order it sorted was not used');
        continue;
      }
      const hardEntries = raw => shownOf(raw, frame.logAt)
        .map(e => ({ line: hardLine(e.line, read.turn === 0), at: e.at }))
        .filter(e => e.line !== undefined);
      const mine = hardEntries(sortedRaw);
      const outputs = runs.map((raw, m) => (m === sortedAt ? mine.map(e => e.line) : hardEntries(raw).map(e => e.line)));
      const maxLen = Math.max(0, ...outputs.map(o => o.length));
      if (!maxLen) continue;
      const mineVerified = mine.filter(e => e.at < upTo).length;
      const after = nextAfter(frame.logEnd, read.turn === 0 && !mine.some(e => /^\|turn\|\d+/.test(e.line)));
      const wantVerified = [];
      let turnZero = read.turn === 0;
      for (let i = firstAt(frame.logAt); i < view.length && view[i].at < upTo && wantVerified.length < maxLen; i++) {
        const h = hardLine(view[i].line, turnZero);
        if (h !== undefined) {
          wantVerified.push(h);
          if (/^\|turn\|\d+/.test(h)) turnZero = false;
        }
      }
      const atCutoff = prefix.observedLine !== null && (mine.length > mineVerified
        ? mine[mineVerified].at === prefix.cutoffAt
        : frame.logEnd <= prefix.cutoffAt && (!after || after.at === prefix.cutoffAt));
      if (atCutoff && !cutoffHandlerSpeeds) cutoffHandlerSpeeds = read.speeds;
      const wantFull = wantVerified.slice();
      if (atCutoff && wantFull.length < maxLen) {
        for (const l of [prefix.observedLine, ...(prefix.observedAfter || [])]) {
          if (wantFull.length >= maxLen) break;
          wantFull.push(l);
        }
      }
      const matchesVerified = lines => lines.length >= mineVerified
        && lines.every((line, j) => j >= wantVerified.length || sameButHp(line, wantVerified[j]));
      const matchesFull = (lines) => {
        if (lines.length === mineVerified) return Boolean(after && sameButHp(after.line, wantFull[mineVerified]));
        return lines.every((line, j) => j >= wantFull.length || sameButHp(line, wantFull[j]));
      };
      const verifiedSurvivors = entries.filter((_, m) => matchesVerified(outputs[m]));
      const fullSurvivors = wantFull.length > wantVerified.length
        ? verifiedSurvivors.filter(e => matchesFull(outputs[entries.indexOf(e)]))
        : verifiedSurvivors;
      const surviving = fullSurvivors.length ? fullSurvivors : verifiedSurvivors;
      if (!surviving.length || surviving.length === entries.length) continue;
      const before = (P, Q, entry) => entry.perms.every(perm => perm.indexOf(P) < perm.indexOf(Q));
      const what = (P, Q) => `${label(P)} came before ${label(Q)} in ${read.name}'s order`;
      for (const [X, Y] of read.pairs) {
        if (surviving.every(e => before(X, Y, e))) {
          const rule = ruleOf(X, Y, read.speeds, read.turn, what(X, Y));
          if (rule) rules.push(rule);
        } else if (surviving.every(e => before(Y, X, e))) {
          const rule = ruleOf(Y, X, read.speeds, read.turn, what(Y, X));
          if (rule) rules.push(rule);
        }
      }
    }

    for (const pair of pairs) if (pair.atCutoff) pushPairRule(pair);

    // The log diverged inside an event sort: the rebuild's handler for Q wrote
    // its line where the replay shows P's. That proves P went first only if
    // the replay shows Q's line too, after P's and before the next action - a
    // handler can stay silent in the real battle (a Leftovers heal at full HP),
    // and then the replay's order says nothing about it. Q's line there is
    // the same handler's for the same Pokemon, on whatever HP it really had.
    const whose = (line) => {
      const first = String(line).split('|')[2] || '';
      const ident = /^p[1-4][a-d]?: /.test(first) ? first : tagsOf(String(line)).of;
      return ident ? named(ident) : null;
    };
    const rebuilt = cut && battleLines([cut.line])[0];
    // The log diverged inside an event sort on the HP alone: the handler that
    // wrote the line at the cutoff is the one the replay shows there, so it
    // went before every later handler of that sort whose line the replay
    // shows after it, before the next action.
    if (rebuilt && prefix.observedLine && sameButHp(rebuilt, prefix.observedLine)) {
      for (const entry of eventSorts) {
        if (!entry.items) continue;
        const ms = matched(entry);
        const at = ms.findIndex(m => m.span.start <= prefix.cutoffAt && prefix.cutoffAt < m.span.end);
        if (at < 0) continue;
        for (const m of ms.slice(at + 1)) {
          const i = firstAt(m.span.start);
          const line = i < view.length && view[i].at < m.span.end ? battleLines([view[i].line])[0] : null;
          if (!line) continue;
          for (const seen of prefix.observedAfter) {
            if (ACTION_START.has(seen.split('|')[1])) break;
            if (sameButHp(seen, line)) { eventRule(entry, ms[at].item, m.item); break; }
          }
        }
        break;
      }
    }
    if (rebuilt && prefix.observedLine && !was) {
      for (const entry of eventSorts) {
        if (!entry.items) continue;
        const ms = matched(entry);
        const hit = ms.find(m => m.span.start <= prefix.cutoffAt && prefix.cutoffAt < m.span.end);
        if (!hit) continue;
        // P's handler is the one for the same effect as Q's - both Pokemon's
        // Perish Song counts, both Leftovers - or the one whose effect the
        // replay's line names; an each-Pokemon pass has one item per Pokemon
        // and no effect to name.
        const P = whose(prefix.observedLine);
        // And the replay's line is that handler's: the one it wrote first in
        // the rebuild too, after the cutoff, on whatever HP. A Pokemon with
        // both Grassy Terrain and Leftovers has two handlers in `Residual`, so
        // match the span after the cutoff whose own first line agrees with
        // `observedLine` rather than taking its first item in `entry.items`.
        const wroteOf = (m) => {
          const first = firstAt(m.span.start);
          return first < view.length && view[first].at < m.span.end ? battleLines([view[first].line])[0] : null;
        };
        const mine = P && ms.find((m) => {
          const it = m.item;
          if (it.rec !== P || m.span.start <= prefix.cutoffAt) return false;
          if (!(entry.kind === 'eachEvent'
            || (it.effect && (it.effect === hit.item.effect || prefix.observedLine.includes(it.effect.name))))) return false;
          const wrote = wroteOf(m);
          return !!wrote && sameButHp(wrote, prefix.observedLine);
        });
        const x = mine?.item;
        // Q's line later in the replay: the rebuild's own but for the HP, or
        // one of the same kind that names Q first and Q's effect as its
        // source - what a handler prints can hang on a die, as which foe's
        // ability Trace takes does.
        const source = l => tagsOf(String(l)).from;
        const fromQ = (line) => {
          if (sameButHp(line, rebuilt)) return true;
          const a = String(line).split('|');
          const b = String(rebuilt).split('|');
          const effect = hit.item.effect?.name;
          return !!effect && a[1] === b[1] && a[2] === b[2] && /^p[1-4][a-d]?: /.test(a[2] || '')
            && source(line) !== undefined && source(line) === source(rebuilt) && source(line).replace(/^\w+: /, '') === effect;
        };
        let later = false;
        for (const line of prefix.observedAfter) {
          if (ACTION_START.has(line.split('|')[1])) break;
          if (fromQ(line)) { later = true; break; }
        }
        if (x) {
          if (later) eventRule(entry, x, hit.item);
          for (const m of ms.slice(0, ms.indexOf(hit))) {
            if (m.item.rec && shownIn(m.span)) eventRule(entry, m.item, x);
          }
        }
        break;
      }
    }
    // The order the rebuild itself ran in, through the cutoff: every action and
    // every handler that ran there against each one its sort had after it at
    // the same order and priority, proved or not. Never evidence - an action
    // nobody saw may have been another - but a guess that keeps these sorts
    // the rebuild's dice and choices play the same way again (`scaffold`).
    scaffoldOrders = [];
    // Two sorts on the same turn can legitimately run in opposite
    // orders, for example on either side of a forme change. An order
    // read from the log can replace a guess at a repeated sort if the
    // simulator gave us identical Speed tables for both participants.
    const sameTable = (a, b) => a === b || (a.length === b.length && a.every((v, i) => v === b[i]));
    const contradicted = rule => rules.some(r => r.fast === rule.slow && r.slow === rule.fast &&
      r.turn === rule.turn && (sortOf.get(r) === sortOf.get(rule) ||
        (r.tfByNature === rule.tsByNature && r.tsByNature === rule.tfByNature &&
          sameTable(r.tf, rule.ts) && sameTable(r.ts, rule.tf))));
    for (const ex of executed) {
      const S = ex.sort;
      if (!S || ex.start >= upTo || !ex.pokemon) continue;
      if (ex.end > upTo && !(firstAt(ex.start) < view.length && view[firstAt(ex.start)].at < Math.min(ex.end, upTo))) continue;
      const at = S.list.findIndex(item => item.action === ex.action);
      if (at < 0) continue;
      const x = S.list[at];
      for (const y of S.list.slice(at + 1)) {
        if (!y.pokemon || y.pokemon === x.pokemon || y.order !== x.order || y.priority !== x.priority) continue;
        const X = byPokemon.get(x.pokemon);
        const Y = byPokemon.get(y.pokemon);
        const rule = X && Y ? ruleOf(X, Y, S.speeds, S.turn, 'the rebuild ran them so') : null;
        if (rule && rule.fast !== rule.slow && !contradicted(rule)) scaffoldOrders.push(rule);
      }
    }
    for (const entry of eventSorts) {
      if (!entry.items) continue;
      for (const { span, item: x } of matched(entry)) {
        if (span.start >= upTo || (span.end > upTo && !shownIn(span)) || !x.rec) continue;
        for (const y of entry.items.slice(entry.items.indexOf(x) + 1)) {
          if (!y.rec || y.rec === x.rec || y.order !== x.order || y.priority !== x.priority) continue;
          const strict = !!entry.strict?.(x, y);
          const rule = ruleOf(x.rec, y.rec, entry.speeds, entry.turn, 'the rebuild ran them so', strict);
          if (rule && rule.fast !== rule.slow && !contradicted(rule)) scaffoldOrders.push(rule);
        }
      }
    }
    cutoffSpeeds = [];
    if (prefix.cutoffAt < Infinity) {
      const ev = eventSorts.find(entry => entry.items && matched(entry).some(m => m.span.start <= prefix.cutoffAt && prefix.cutoffAt < m.span.end));
      const hs = handlerSorts.find(h => h.frame.logAt !== undefined && h.frame.logEnd !== undefined && h.frame.logAt <= prefix.cutoffAt && prefix.cutoffAt < h.frame.logEnd);
      const ex = executed.find(e => e.start <= prefix.cutoffAt && prefix.cutoffAt < e.end);
      const map = ev?.speeds || hs?.speeds || cutoffHandlerSpeeds || ex?.sort?.speeds || null;
      if (map) {
        const packTables = by => Object.fromEntries(Object.entries(by).map(([n, t]) => [n, Array.from(t)]));
        for (const [rec, fx] of map) {
          if (fx) {
            cutoffSpeeds.push({
              id: rec.id, owner: fx.owner, table: Array.from(fx.table),
              ...(fx.tables ? { byNature: packTables(fx.tables) } : {}),
            });
          }
        }
      }
    }
    return rules;
  }

  const outOfOrder = (first, last, strict) => strict ? first <= last : first < last;

  /**
   * One order as bounds on the two Speeds it compares, each narrowing the
   * other: no Speed of the faster one below the slower one's lowest
   * surviving speed, and no Speed of the slower one above the faster one's
   * highest. A tie can go either way unless `strict` says the simulator's
   * tie-break puts the slower one first at equal speed. The tables are the
   * simulator's speeds at that sort, so Trick Room's reversal, Tailwind,
   * paralysis and boosts are already in them. Returns whether anything went.
   */
  function bound({ fast, slow, tf, ts, tfByNature, tsByNature, strict }, beforeChange, natureCache = null) {
    let moved = false;
    const drop = (rec, v) => {
      if (!moved) beforeChange?.();
      rec.flat.spe[v] = 0;
      moved = true;
    };
    // A rule's table can be a nature's own.
    readNature(fast, SPEED_READ);
    readNature(slow, SPEED_READ);
    if (fast === slow) {
      if (fast.kn.natures && !fast.kn.nature && (tfByNature || tsByNature)) return false;
      const fastNat = fast.kn.nature && canonicalNatureName(fast.kn.nature);
      const tFast = (fastNat && tfByNature?.[fastNat]) || tf;
      const tSlow = (fastNat && tsByNature?.[fastNat]) || ts;
      for (let v = 0; v < fast.flat.spe.length; v++) {
        if (fast.flat.spe[v] && outOfOrder(tFast[v], tSlow[v], strict)) drop(fast, v);
      }
      return moved;
    }
    const multiFast = fast.kn.natures && !fast.kn.nature && tfByNature;
    const multiSlow = slow.kn.natures && !slow.kn.nature && tsByNature;
    // Both sides multi-nature: neither flat domain can be narrowed here
    // (orderSpeeds narrows each nature slice afterward).
    if (multiFast && multiSlow) return false;
    const fastNat = fast.kn.nature && canonicalNatureName(fast.kn.nature);
    const slowNat = slow.kn.nature && canonicalNatureName(slow.kn.nature);
    const tFast = (fastNat && tfByNature?.[fastNat]) || tf;
    const tSlow = (slowNat && tsByNature?.[slowNat]) || ts;
    const liveNaturesOf = (rec) => {
      if (natureCache) {
        let list = natureCache.live.get(rec);
        if (list) return list;
        list = [];
        for (const [n, sub] of rec.kn.natures) {
          if (sub.dom.spe.includes(1) && sub.keys.includes(1)) list.push([n, sub.dom.spe]);
        }
        natureCache.live.set(rec, list);
        return list;
      }
      const list = [];
      for (const [n, sub] of rec.kn.natures) {
        if (sub.dom.spe.includes(1) && sub.keys.includes(1)) list.push([n, sub.dom.spe]);
      }
      return list;
    };
    if (!multiFast) {
      let minSlow = Infinity;
      if (multiSlow) {
        let byTable = natureCache?.min.get(slow);
        if (byTable?.has(tsByNature)) {
          minSlow = byTable.get(tsByNature);
        } else {
          const live = liveNaturesOf(slow);
          for (let i = 0; i < live.length; i++) {
            const t = tsByNature[live[i][0]];
            if (!t) continue;
            const dom = live[i][1];
            for (let v = 0; v < SPAN; v++) if (dom[v] && t[v] < minSlow) minSlow = t[v];
          }
          if (natureCache) {
            if (!byTable) { byTable = new Map(); natureCache.min.set(slow, byTable); }
            byTable.set(tsByNature, minSlow);
          }
        }
      } else {
        for (let v = 0; v < slow.flat.spe.length; v++) if (slow.flat.spe[v] && tSlow[v] < minSlow) minSlow = tSlow[v];
      }
      for (let v = 0; v < fast.flat.spe.length; v++) {
        if (fast.flat.spe[v] && outOfOrder(tFast[v], minSlow, strict)) drop(fast, v);
      }
    }
    if (!multiSlow) {
      let maxFast = -Infinity;
      if (multiFast) {
        let byTable = natureCache?.max.get(fast);
        if (byTable?.has(tfByNature)) {
          maxFast = byTable.get(tfByNature);
        } else {
          const live = liveNaturesOf(fast);
          for (let i = 0; i < live.length; i++) {
            const t = tfByNature[live[i][0]];
            if (!t) continue;
            const dom = live[i][1];
            for (let v = 0; v < SPAN; v++) if (dom[v] && t[v] > maxFast) maxFast = t[v];
          }
          if (natureCache) {
            if (!byTable) { byTable = new Map(); natureCache.max.set(fast, byTable); }
            byTable.set(tfByNature, maxFast);
          }
        }
      } else {
        for (let v = 0; v < fast.flat.spe.length; v++) if (fast.flat.spe[v] && tFast[v] > maxFast) maxFast = tFast[v];
      }
      for (let v = 0; v < slow.flat.spe.length; v++) {
        if (slow.flat.spe[v] && outOfOrder(maxFast, tSlow[v], strict)) drop(slow, v);
      }
    }
    return moved;
  }

  // The other actor's extreme may require a Speed or item ruled
  // out by a different opponent. Carry those restrictions across
  // each pair, with one stored Speed and one item on each side.
  // All other choices, including abilities, can vary at each sort.
  const pairedSpeeds = (pairs, domains, refused, revisit, budget) => {
    // Even a single comparison can lose its fastest or slowest
    // witness when damage ruled out a whole equipment class.
    if (pairs.length === 1 && pairs[0].every(({ speed }) => {
      if (!speed) return true;
      const domain = domains.get(speed.state);
      return heldOrders.get(speed.state).length === 1 &&
        (!domain || speed.ids.every(id => domain.byItem.has(domain.classOf(id))));
    })) return;
    // Count the whole product before using any of it. A large pair
    // stays at the independent bounds already read.
    const cells = pairs.length * pairs[0][0].rec.flat.spe.length * pairs[0][1].rec.flat.spe.length;
    if (cells > budget) return;
    // Repeated turns often ask exactly the same question. Number the
    // simulator rows once so we can compare both whole item profiles
    // and individual orders without comparing tables again.
    const rowsByValue = new Map();
    const rowId = ({ p, table }) => {
      const key = p + ':' + table.join();
      if (!rowsByValue.has(key)) rowsByValue.set(key, rowsByValue.size);
      return rowsByValue.get(key);
    };
    const profiles = side => {
      const orders = pairs.map(pair => pair[side]), { rec } = orders[0];
      const read = orders.filter(o => o.speed);
      if (read.some(o => o.speed.state !== read[0].speed.state)) return;
      const held = read[0]?.speed;
      const domain = held && domains.get(held.state);
      if (held && !domain) return;
      const classes = new Map(), byItem = new Map();
      for (const [id, allowed] of domain?.byItem || [['', rec.flat.spe]]) {
        if (!allowed.some(Boolean)) continue;
        const profile = orders.map(({ speed, queue, fast, other }) => {
          if (other) return { p: other.priority ?? 0, table: other.bound.table };
          const rows = speed.groups.get(id) || speed.groups.get('');
          const ps = queue ? queue.groups.get(id) || queue.groups.get('') : [0];
          if (!rows?.length || !ps?.length) return;
          const best = fast ? Math.max : Math.min;
          return { p: best(...ps), table: Float64Array.from(rows[0].table, (_, i) => best(...rows.map(r => r.table[i]))) };
        });
        if (profile.some(row => !row || row.table.length !== rec.flat.spe.length)) return;
        const rows = profile.map(rowId);
        const key = allowed.join('') + '|' + rows.join();
        if (!classes.has(key)) classes.set(key, { profile, rows, allowed, supported: new Uint8Array(allowed.length) });
        byItem.set(id, classes.get(key));
      }
      return { rec, held, domain, byItem, classes: [...classes.values()], live: new Uint8Array(rec.flat.spe.length) };
    };
    const a = profiles(0), b = profiles(1);
    if (!a || !b) return;
    // An order must agree in direction, priority and every Speed
    // for every class on both sides before it can stand for another.
    const classes = [...a.classes, ...b.classes], orders = new Map();
    for (const [k, [first]] of pairs.entries()) {
      const key = first.fast + ':' + first.strict + ':' + classes.map(c => c.rows[k]).join();
      if (!orders.has(key)) orders.set(key, k);
    }
    const cost = orders.size * a.live.length * b.live.length * a.classes.length * b.classes.length;
    if (cost > budget) return;
    for (const left of a.classes) for (const right of b.classes) {
      const checks = [];
      let possible = true;
      for (const k of orders.values()) {
        const [first] = pairs[k];
        const [x, y] = [left.profile[k], right.profile[k]];
        const [fast, slow] = first.fast ? [x, y] : [y, x];
        if (fast.p < slow.p) { possible = false; break; }
        if (fast.p === slow.p) checks.push({ fast: first.fast, strict: first.strict, x: x.table, y: y.table });
      }
      if (!possible) continue;
      for (let i = 0; i < a.live.length; i++) if (left.allowed[i] && a.rec.flat.spe[i]) {
        for (let j = 0; j < b.live.length; j++) if (right.allowed[j] && b.rec.flat.spe[j]) {
          if (left.supported[i] && right.supported[j]) continue;
          if (checks.every(({ fast, strict, x, y }) => !(fast ? outOfOrder(x[i], y[j], strict) : outOfOrder(y[j], x[i], strict)))) {
            left.supported[i] = right.supported[j] = 1;
            a.live[i] = b.live[j] = 1;
          }
        }
      }
    }
    if (!a.live.some(Boolean)) return cost;
    for (const { held, byItem, domain } of [a, b]) {
      if (held && !byItem.get(domain.classOf(held.actual))?.supported.some(Boolean)) return cost;
    }
    for (const { rec, live, domain, byItem, held } of [a, b]) {
      // A Speed supported only by a different item must not be used
      // when checking the same holder against another opponent.
      let changed = false;
      for (const [id, { allowed, supported }] of byItem) {
        if (!domain || !allowed.some((yes, i) => yes && !supported[i])) continue;
        domain.byItem.set(id, supported);
        changed = true;
      }
      if (changed && held.kind !== 'ability') for (const item of held.ids) {
        const profile = byItem.get(domain.classOf(item));
        if (!profile || profile.supported.some(Boolean)) continue;
        if (!refused.has(rec.id)) refused.set(rec.id, new Set());
        refused.get(rec.id).add(item);
      }
      const cutSpeed = live.some((v, i) => v !== rec.flat.spe[i]);
      if (changed || cutSpeed) revisit(rec);
      if (!cutSpeed) continue;
      const before = measure(rec);
      rec.flat.spe.set(live);
      const cut = cutOf(rec, before);
      if (cut) events.push({ turn: battle.turn, what: `${label(rec)}'s orders against one opponent`, cuts: [cut] });
    }
    return cost;
  };

  /**
   * Every order read, each first on its own, then all of them again until
   * none moves a bound: two hidden Pokemon ordered against each other and
   * each against others pass what one learns on to the other, through as
   * many orders as link them.
   */
  function applySpeed(rules, refused = new Map(), keepHeld, refusedAbilities) {
    // One starting item or ability must support the observed orders together.
    // The other kind of equipment can still vary freely.
    const domains = new Map();
    for (const orders of heldOrders.values()) {
      const { rec, speed } = orders[0];
      const impossible = new Set(), byItem = new Map();
      const ids = new Set(orders.flatMap(o => [...o.speed.groups.keys(), ...(o.queue?.groups.keys() || [])]));
      const supported = new Uint8Array(rec.flat.spe.length);
      const classOf = id => ids.has(id) ? id : '';
      const excluded = (speed.kind === 'ability' ? refusedAbilities : refused)?.get(rec.id);
      const remaining = new Set(speed.ids.filter(id => !excluded?.has(id)).map(classOf));
      for (const id of remaining) {
        const alive = rec.flat.spe.slice();
        for (const { fast, speed, queue, fixed, priority, strict } of orders) {
          const rows = speed.groups.get(id) || speed.groups.get('');
          if (!rows) continue;
          if (queue) {
            const ps = queue.groups.get(id) || queue.groups.get('');
            if (!ps?.length) continue;
            const best = fast ? Math.max(...ps) : Math.min(...ps);
            if (fast ? best > priority : best < priority) continue;
            if (best !== priority) { alive.fill(0); break; }
          }
          for (let i = 0; i < alive.length; i++) {
            if (alive[i] && rows.every(r => fast ? outOfOrder(r.table[i], fixed, strict) : outOfOrder(fixed, r.table[i], strict))) alive[i] = 0;
          }
        }
        byItem.set(id, alive);
        if (!alive.some(Boolean)) impossible.add(id);
        else for (let i = 0; i < alive.length; i++) supported[i] |= alive[i];
      }
      // A holder in the default class was inert on every order.
      // Refuse the class only if no stored Speed supports it. A
      // disagreement with the actual rebuild abandons this proof.
      const lost = new Set(speed.ids.filter(id => impossible.has(classOf(id))));
      if (!supported.some(Boolean) || lost.has(speed.actual)) continue;
      if (speed.kind === 'ability') {
        if (originalAbilities) domains.set(speed.state, { byItem, classOf, rec, speed });
        continue;
      }
      if (lost.size) {
        if (!refused.has(rec.id)) refused.set(rec.id, new Set());
        for (const id of lost) refused.get(rec.id).add(id);
      }
      domains.set(speed.state, { byItem, classOf, rec, speed });
      const before = measure(rec);
      rec.flat.spe.set(supported);
      const cut = cutOf(rec, before);
      if (cut) events.push({ turn: battle.turn, what: `${label(rec)}'s orders with one held item`, cuts: [cut] });
    }
    // A later order can invalidate the last witness for an earlier
    // one. Recheck just the other pairs touching a changed holder.
    // Each pair gets its original pass. All retries share one
    // additional pair budget. A skipped comparison adds no cuts.
    const pending = new Set(pairedOrders.values()), seen = new Set();
    const limit = 8_000_000;
    let remaining = limit;
    for (const pair of pending) {
      pending.delete(pair);
      const retry = seen.has(pair);
      if (retry && !remaining) continue;
      seen.add(pair);
      const cost = pairedSpeeds(pair, domains, refused, rec => {
        for (const other of pairedOrders.values()) {
          if (other !== pair && other[0].some(o => o.rec === rec)) pending.add(other);
        }
      }, retry ? remaining : limit);
      if (retry) remaining -= cost || 0;
    }
    for (const { rec, speed, byItem, classOf } of domains.values()) {
      keepHeld?.(rec, speed.ids, id => byItem.get(classOf(id)), speed.kind);
    }
    // `rec.kn.natures` is immutable during applySpeed; cache each Pokemon's
    // live nature list and per-table speed extrema across all rules.
    const natureCache = { live: new Map(), max: new Map(), min: new Map() };
    for (const rule of rules) {
      // Counting all spreads and collecting the two grids costs far
      // more than applying an order. Only measure when the rule drops a
      // Speed, immediately before its first change to either participant.
      let before;
      bound(rule, record ? () => { before = [measure(rule.fast), measure(rule.slow)]; } : null, natureCache);
      state.watchReal?.(`the order ${rule.what || ''} (turn ${rule.turn})`);
      if (before) {
        const cuts = [cutOf(rule.fast, before[0]), cutOf(rule.slow, before[1])].filter(Boolean);
        if (cuts.length) events.push({ turn: rule.turn, what: rule.what || `${label(rule.fast)} acted before ${label(rule.slow)}`, cuts });
      }
    }
    const linked = [...new Set(rules.flatMap(rule => [rule.fast, rule.slow]))];
    const before = record ? new Map(linked.map(rec => [rec, measure(rec)])) : null;
    if (speedInputs) {
      // These indices are distinct stored Speed values. No Champion-style
      // nature or budget table is involved in propagating their bounds.
      while (rules.some(rule => bound(rule, null, natureCache))) { /* each pass drops at least one value */ }
      if (before) {
        const cuts = linked.map(rec => cutOf(rec, before.get(rec))).filter(Boolean);
        if (cuts.length) events.push({ turn: battle.turn, what: 'the speed orders together', cuts });
      }
      return;
    }
    const speedMap = new Map();
    for (const rec of linked) {
      readNature(rec, SPEED_READ);
      if (rec.kn.natures && !rec.kn.nature) {
        const cloned = cloneKnowledge(new Map([[rec.id, rec.kn]])).get(rec.id);
        intersectKnowledge(cloned, rec.chain ? (rec.chain.size === KEYS ? { size: KEYS } : [...rec.chain.keys()]) : rec.knKeys, rec.flat, rec.ties);
        speedMap.set(rec.id, cloned);
      } else {
        speedMap.set(rec.id, { ...(rec.kn.nature ? { nature: rec.kn.nature } : {}), dom: rec.flat });
      }
    }
    orderSpeeds(
      speedMap,
      rules.map(r => ({
        fast: r.fast.id, slow: r.slow.id, tf: r.tf, ts: r.ts,
        ...(r.tfByNature ? { tfByNature: r.tfByNature } : {}),
        ...(r.tsByNature ? { tsByNature: r.tsByNature } : {}),
        ...(r.strict ? { strict: true } : {}),
      })),
    );
    for (const rec of linked) {
      if (rec.kn.natures && !rec.kn.nature) {
        rec.flat.spe.set(speedMap.get(rec.id).dom.spe);
      }
    }
    state.watchReal?.('every order at once');
    if (before) {
      const cuts = linked.map(rec => cutOf(rec, before.get(rec))).filter(Boolean);
      if (cuts.length) events.push({ turn: battle.turn, what: 'every speed order at once, each bound passed on to the Pokemon ordered against it', cuts });
    }
  }

  return { rules: speedRules, apply: applySpeed, scaffold: () => scaffoldOrders, cutoff: () => cutoffSpeeds };
}
