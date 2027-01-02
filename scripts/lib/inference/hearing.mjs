/**
 * Which unseen items and abilities a replay rules out.
 *
 * The rebuilt battle is played with every candidate present at once. Whenever Showdown asks a Pokemon's equipment
 * something, each candidate for it is asked too, in a dry call at that very point (`dry-call.mjs`). One that does
 * nothing, or only changes a number, plays on with the rest. One that shows a line the replay does not have, under
 * every HP the replay allows there, is ruled out in this world. One that changes something else gets a play of its
 * own, in which the others are asked again.
 *
 * A world is one play: whom it gives what, and what its dice show. The dice no log tells make other worlds, and a
 * value is ruled out only if it is in every one of them. A die is tried at its other faces from the start of its
 * turn: the replay rules the face out, or the turn ends as it did, or it is a world to hear everyone in again.
 */
import { createRequire } from 'module';
import { expandedFormat } from '../formats.mjs';
import { battleLines } from '../protocol.mjs';
import { identName, identSide, sameButHp, verifiedReplay } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';
import { install } from '../rng-control.mjs';
import { rosterIndexOf } from './equipment.mjs';
import { count, eventsNow } from './census.mjs';
import { brief, dryCalls, raw, sameEnd } from './dry-call.mjs';
import { SPAN, fullEvs } from './knowledge.mjs';
const require = createRequire(import.meta.url);
const { Battle, BattleStream, TeamValidator, Teams, toID } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');

const FIELDS = ['item', 'ability'];
const NOTHING = { shows: null, lines: [], cut: false, edits: false, ret: undefined, times: 1, changes: [], asks: { die: null, health: new Set(), gear: new Map(), unsure: null }, failed: null };
// Showdown's own methods that read equipment to answer one question: what counts is the answer.
const ANSWERS = { pokemon: ['isGrounded', 'ignoringAbility', 'ignoringItem', 'effectiveWeather'], field: ['suppressingWeather'], battle: ['suppressingAbility'] };
// What Showdown reads equipment for to keep its own books or to offer choices. A choice made is heard by itself.
const PASSED = new Set(['getItem', 'getAbility', 'get', 'map', 'some', 'filter', 'find', 'every', 'forEach']);
const BOOKS = new Set(['getChoice', 'endTurn', 'getSwitchRequestData', 'canZMove', 'canMegaEvo', 'runMegaEvo', 'switchIn', 'faintMessages', 'resolveFaints', 'eatItem', 'useItem', 'takeItem', 'setItem', 'setAbility']);
/** What a call came to, numbers and all. */
const sense = x => `${x.times}|${brief(x.ret)}|${x.changes}|${x.lines}|${x.edits}`;
const SILENCE = sense(NOTHING);
const memo = (make) => { const kept = new WeakMap(); return (fn) => { if (!kept.has(fn)) kept.set(fn, make(String(fn))); return kept.get(fn); }; };
/** Which equipment can change what a function says: the names its source mentions, and the traits it reads. */
const mentions = memo((src) => {
  const names = new Set([...src.matchAll(/["'`]([^"'`]+)["'`]/g)].map(m => toID(m[1])));
  const traits = { item: [...src.matchAll(/getItem\(\)\.(\w+)/g)].map(m => m[1]), ability: [...src.matchAll(/getAbility\(\)\.(\w+)/g)].map(m => m[1]) };
  return (field, effect) => names.has(effect.id) || traits[field].some(k => (k === 'flags' ? Object.keys(effect.flags).some(f => names.has(f)) : effect[k]));
});
const readsGear = memo(src => /getItem\(|\.item\b|hasItem\(|getAbility\(|\.ability\b|hasAbility\(/.test(src));

/**
 * A die's other faces, or null where they cannot be listed. A chance has one on each side of its threshold, and a
 * roll out of a hundred is held against one too, which the die does not tell: its two ends stand for both sides.
 */
const otherFaces = (d) => {
  if (!d.size || d.size > 100) return null;
  if (d.n !== null) return d.n <= 0 || d.n >= d.size ? [] : [d.value < d.n ? d.size - 1 : 0];
  return (d.size === 100 && !d.sample ? [0, 99] : Array.from({ length: d.size }, (_, v) => d.off + v)).filter(v => v !== d.value);
};

// ---- what the replay says
const HP_LINES = new Set(['-damage', '-heal', '-sethp']);
/** Two lines that differ in an amount of HP only, a faint it came to included. */
const sameLine = (a = '', b = '') => {
  if (a === b || sameButHp(a, b)) return true;
  const x = a.split('|'), y = b.split('|'), status = hp => hp?.split(' ')[1];
  return HP_LINES.has(x[1]) && x.length === y.length && x.every((part, k) => k === 3 || part === y[k])
    && (status(x[3]) === status(y[3]) || [x, y].some(l => status(l[3]) === 'fnt'));
};
/** Two lines that stand where the order of two Pokemon put them. */
const swapped = (want = '', got = '', turn = []) => {
  const x = want.split('|'), y = got.split('|'), acts = k => k === 'move' || k === 'cant';
  return Boolean(x[2] && y[2] && x[2] !== y[2] && (acts(x[1]) && acts(y[1]) || x[1] === y[1] && turn.some(l => sameLine(l, got))));
};
/** The moves the log shows each hidden Pokemon choose: Map(pid -> Map(turn -> Set(move id))). */
function choicesIn(observed, sets, known) {
  const out = new Map(), copies = new Set(), pidOf = new Map(sets.flatMap((team, s) => (known?.[s] ? [] : team.map((set, i) => [`p${s + 1}:${set.name || set.species}`, `p${s + 1}:${i}`]))));
  let turn = 0;
  for (const line of observed) {
    const [, kind, who, what] = line.split('|'), pid = pidOf.get(`${identSide(who)}:${identName(who)}`);
    if (kind === 'turn') turn = Number(who) || turn + 1;
    if (!pid) continue;
    if (kind === 'switch' || kind === 'drag' || kind === 'replace') copies.delete(pid);
    if (kind === '-transform') copies.add(pid);
    if (kind !== 'move' || copies.has(pid) || line.includes('|[from]') || toID(what) === 'struggle') continue;
    if (!out.has(pid)) out.set(pid, new Map());
    if (!out.get(pid).has(turn)) out.get(pid).set(turn, new Set());
    out.get(pid).get(turn).add(toID(what));
  }
  return out;
}
const validators = new Map();
/** The server's validator settles each set's starting forme from its ability, item and moves before the battle. */
export function startingForme(formatid, set) {
  if (!validators.has(formatid)) validators.set(formatid, TeamValidator.get(formatid));
  const out = { ...set, moves: [...(set.moves || [])] };
  validators.get(formatid).validateForme(out);
  return out;
}
/** The input log with other equipment in its teams: `patches` is [[side, index, { item, ability }]]. */
const withGear = (input, formatid, patches) => input.map((line) => {
  const [, side, json] = /^>player p(\d) (.*)$/.exec(line) ?? [], ours = patches.filter(([s]) => s === side - 1);
  if (!ours.length) return line;
  const meta = JSON.parse(json), team = Teams.unpack(meta.team);
  for (const [, i, patch] of ours) if (team[i]) team[i] = startingForme(formatid, { ...team[i], ...patch });
  return `>player p${side} ${JSON.stringify({ ...meta, team: Teams.pack(team) })}`;
});
/** Every [maximum, HP] at the ends of what `shown` can stand for on `mon`, or null where its maximum is not its own. */
function healthBehind(battle, mon, shown, hurt) {
  const { set, species } = mon, training = trainingFor(battle.format.id), evs = fullEvs(set.evs), ivs = set.ivs || {};
  if (species.baseStats.hp !== battle.dex.species.get(set.species).baseStats.hp || mon.maxhp !== mon.baseMaxhp) return null;
  const of = (ev, iv) => battle.statModify(species.baseStats, { ...set, evs: { ...evs, hp: ev }, ivs: iv === undefined ? ivs : { ...ivs, hp: iv } }, 'hp');
  const inputs = training.evs ? Array.from({ length: training.ivCap + Math.floor(training.cap / 4) + 1 }, (_, v) => [4 * Math.max(0, v - training.ivCap), Math.min(v, training.ivCap)])
    : Array.from({ length: SPAN }, (_, v) => [v, ivs.hp]);
  const most = species.maxHP ? [species.maxHP] : [...new Set(inputs.map(([ev, iv]) => of(ev, iv)))].sort((a, b) => a - b);
  if (!hurt) return [...new Set([most[0], most.at(-1)])].map(M => [M, M]);
  const [, left, out] = /^(\d+)\/(\d+)$/.exec(shown) ?? [];
  if (!(left > 0)) return null;
  if (out !== '100') return [[Number(out), Number(left)]];
  const was = [mon.hp, mon.maxhp, mon.baseMaxhp], fits = [];
  try {
    for (const M of most) {
      const about = Math.round(M * left / 100), pad = Math.ceil(M / 100) + 2;
      for (let hp = Math.max(1, about - pad); hp <= Math.min(M, about + pad); hp++) {
        Object.assign(mon, { hp, maxhp: M, baseMaxhp: M });
        if (String(mon.getHealth().shared || '').split(' ')[0] === shown) fits.push([M, hp]);
      }
    }
  } finally { [mon.hp, mon.maxhp, mon.baseMaxhp] = was; }
  if (!fits.length) return null;
  // The least and the largest share of a maximum are on both sides of any fraction an effect asks for.
  const share = ([M, hp]) => hp / M, least = fits.reduce((a, b) => (share(b) < share(a) ? b : a)), largest = fits.reduce((a, b) => (share(b) > share(a) ? b : a));
  return [...new Set([least, largest, fits.find(([, hp]) => hp === 1), fits[0], fits.at(-1)])].filter(Boolean);
}

/**
 * `ctx`, the same for every play:
 *   input, lines, trusted, turns, turnOf   the rebuild's input log and visible lines (and by turn), and how many it shares with the replay
 *   visible(log)       what a viewer sees of a log
 *   base(pid, field)   what the rebuild holds
 *   formatid, choices, known, quickClaw
 */
function play(ctx, { patches = [], from = null, fork = null, parent = null, live, toTurn = Infinity, keep = false, glance = false }) {
  const stream = new BattleStream({ keepAlive: true }), refusals = [];
  stream.pushMessage = (type, data) => { if (/\|error\|\[(?:Unavailable|Invalid) choice\]/.test(String(data))) refusals.push(String(data)); };
  const input = patches.length && !from ? withGear(ctx.input, ctx.formatid, patches) : ctx.input;
  const replaced = new Set(patches.flatMap(([s, i, patch]) => Object.keys(patch).map(f => `p${s + 1}:${i}|${f}`)));
  let battle = null, dry = null, clock = from?.clock ?? 0, seen = from?.log.length ?? 0, quiet = 0, covered = null, inDamage = null, rolling = 0;
  const dice = from ? parent.dice.slice(0, from.dice) : [], lineAt = from?.lineAt.slice() ?? [];
  let asked = 0;
  const reads = [], hpSets = [], settled = new Map(), snaps = [], slots = new Map(), loose = new Set(from?.loose), pidOf = new WeakMap(), hurt = new Set(from?.hurt);
  const silently = (fn) => { quiet++; try { return fn(); } finally { quiet--; } };
  const tick = () => {
    clock++;
    for (; seen < battle.log.length; seen++) lineAt[seen] = clock;
    if (battle.log.length < seen) { seen = battle.log.length; lineAt.length = seen; }
    return clock;
  };
  const hidden = mon => !ctx.known?.[mon.side.n];
  const effectOf = (field, id) => (field === 'item' ? battle.dex.items.get(id) : battle.dex.abilities.get(id));

  // ---- questions
  const settle = (slot, field, id, kind, why) => {
    const key = `${slot.pid}|${field}|${id}`;
    if (!settled.has(key)) settled.set(key, { kind, why, at: tick(), turn: battle.turn });
    if (kind === 'apart') slot.apart[field].add(id);
    slot[field].delete(id);
  };
  const inReplay = line => (ctx.turns[battle.turn] || []).some(l => sameLine(l, line));
  const health = new Map();
  /** Every HP and maximum at the ends of what the replay allows `mon` here. */
  const healthOf = (mon) => {
    const pid = pidOf.get(mon), shown = String(mon.getHealth().shared || '').split(' ')[0], key = `${pid}|${hurt.has(pid) ? shown : 'full'}`;
    if (!health.has(key)) health.set(key, silently(() => healthBehind(battle, mon, shown, hurt.has(pid))));
    return health.get(key);
  };
  /** Which of `ids` say something where `names` were asked for. */
  const answering = (mon, field, names, ids) => ids.filter(id => [...names].some(n => n === '#*'
    || (n[0] === '~' ? mentions(methods.get(n))(field, effectOf(field, id)) : n[0] === '#' ? n.slice(1).split(',').includes(id) : battle.getCallback(mon, effectOf(field, id), n) !== undefined)));
  /** What `mon` may hold for a dry call that asked for `names`: all with an answer, and one without. */
  const gearOf = (mon, field, names, among = null) => {
    const slot = slots.get(mon), all = among ?? [mon[field], ...slot ? [...slot[field].keys(), ...slot.apart[field]] : []], says = new Set(answering(mon, field, names, all));
    const none = says.has(all[0]) ? all.find(id => !says.has(id)) : undefined;
    return [...new Set([all[0], ...says, ...none === undefined ? [] : [none]])].map(id => [id, says.has(id)]);
  };
  const told = (asks, but) => `${[...asks.health].map(m => pidOf.get(m))}|${asks.unsure}|${asks.die && brief(asks.die.args)}|${[...asks.gear].map(([m, by]) => (m === but ? '' : `${pidOf.get(m)}${[...by.item]}/${[...by.ability]}`))}`;
  const same = (x, y, but) => x.cut === y.cut && !x.failed === !y.failed && (x.shows && x.shows === y.shows && !inReplay(x.shows) ? told(x.first, but) === told(y.first, but) : sense(x) === sense(y) && told(x.asks, but) === told(y.asks, but));
  /** `t` with each holder's equipment that changes what `a` (that did `x`) or `b` (`y`) does there in its place. */
  const branches = (t, asks, a, b, x, y) => {
    const out = [], given = new Map(t.given);
    for (const m of new Set(asks.flatMap(k => [...k.gear.keys()]))) {
      const at = f => t.gear.findLast(g => g[0] === m && g[1] === f)?.[2] ?? m[f];
      const [ours, theirs] = FIELDS.map((f) => {
        // One that answered to what was asked before had its turn then: here only those silent till now are left.
        const key = `${pidOf.get(m)}|${f}`, asked = given.get(key) ?? [], fresh = asked === 'all' ? [] : [...new Set(asks.flatMap(k => [...k.gear.get(m)?.[f] ?? []]))].filter(n => !asked.includes(n));
        if (!fresh.length) return [{ key, id: at(f), asked }];
        const slot = slots.get(m), others = (slot ? [...slot[f].keys(), ...slot.apart[f], m[f]] : []).filter(id => id !== at(f) && (!asked.length || !answering(m, f, asked, [id]).length));
        return gearOf(m, f, fresh, [at(f), ...others]).map(([id, says]) => ({ key, id, asked: says ? 'all' : [...asked, ...fresh], patch: id === at(f) ? null : [m, f, id] }));
      });
      for (const w of [ours[0], theirs[0]]) given.set(w.key, w.asked);
      for (const both of ours.flatMap(w => theirs.map(z => [w, z])).slice(1)) {
        const next = { ...t, given: new Map([...given, ...both.map(w => [w.key, w.asked])]), gear: [...t.gear, ...both.flatMap(w => (w.patch ? [w.patch] : []))] };
        if (!same(a(next), x, m) || y !== NOTHING && !same(b(next), y, m)) out.push(next);
      }
    }
    t.given = given;
    return out;
  };
  /**
   * What becomes of a candidate that does `a` where the world does `b`, tried at every hidden figure the two ask for (HP,
   * equipment, dice, the damage of a hit): null where it goes on as the world does, 'apart' where it plays otherwise,
   * 'open' where that hangs on the figure, or the line that tells it from the replay.
   */
  const weigh = (a, b, relay, now) => {
    const todo = [{ health: new Map(), gear: [], given: new Map(), faces: [], relay }];
    const ways = new Set();
    let shown = null;
    for (let n = 0; todo.length; n++) {
      // A line the replay does not have settles it, whatever comes after: only what was asked before it counts.
      const t = todo.pop(), x = a(t), wrong = x.shows && !inReplay(x.shows), y = wrong ? NOTHING : b(t), asks = wrong ? [x.first] : [x.asks, y.asks];
      if (x.failed || y.failed) count(`hearing calls that failed: ${(x.failed || y.failed).message.slice(0, 60)}`);
      if (n > 200 || x.failed || y.failed || asks.some(k => k.unsure)) return 'open';
      const mon = asks.flatMap(k => [...k.health]).find(m => !t.health.has(m));
      if (mon) {
        const all = healthOf(mon);
        if (!all?.length) return null;
        for (const w of all) {
          // A hit that left nothing in this world did in the replay, and one that left something did not.
          const amounts = battle.event?.target !== mon || typeof t.relay !== 'number' ? [t.relay]
            : t.relay >= mon.hp ? [w[1], 2 * w[0]] : [1, Math.max(1, w[1] - 1)];
          for (const amount of amounts) todo.push({ ...t, health: new Map([...t.health, [mon, w]]), relay: amount });
        }
        continue;
      }
      todo.push(...branches(t, asks, a, b, x, y));
      const die = !wrong && (x.asks.die || y.asks.die);
      if (die) {
        const [p, q] = die.args;
        const faces = die.kind === 'randomChance' ? [true, false] : die.kind === 'sample' ? p.map((_, i) => i)
          : die.kind === 'random' && p ? Array.from({ length: q ? q - p : p }, (_, i) => (q ? p : 0) + i) : null;
        if (!faces || faces.length > 32) return null;
        for (const f of faces) todo.push({ ...t, faces: [...t.faces, f] });
        continue;
      }
      if (wrong || !x.shows && y.shows) shown ??= x.shows || `not ${y.shows}`;
      else ways.add(sameEnd(x, y) ? 'same' : sense(x).replace(/\d+/g, '#'));
    }
    if (!ways.size) return shown;
    if (ways.size > 1) return 'open';
    // What it does in this very world has to be the one thing it can do for a play of its own to speak for it.
    return ways.has('same') ? null : now.shows && !inReplay(now.shows) ? 'open' : 'apart';
  };
  /** A dry call of `q.fn` with `slot` holding `id`, for the hidden figures it is then given. */
  const callOf = (slot, field, id, fn, q) => t => dry.call({
    fn, on: q.on, effect: q.effect === undefined ? effectOf(field, id) : q.effect, event: q.event && { ...q.event }, self: slot.mon, field, faces: t.faces, health: t.health,
    state: q.state ? { ...q.state } : t.state, args: typeof q.args[0] === 'number' && t.relay !== undefined ? [t.relay, ...q.args.slice(1)] : q.args,
    gear: [[slot.mon, field, id, t.state], ...t.gear],
  });
  /** Whether a call that did nothing at this world's HP would change something unseen at another the replay allows. */
  const elsewhere = (a, now, x) => {
    if (x.asks.unsure || x.asks.die || x.cut) return true;
    const other = y => !y.shows && sense(y) !== sense(x);
    for (const [mon, by] of x.asks.gear) {
      for (const f of FIELDS) if (by[f].size && gearOf(mon, f, by[f]).some(([id]) => id !== mon[f] && other(a({ ...now, gear: [[mon, f, id]] })))) return true;
    }
    return [...x.asks.health].some(mon => hurt.has(pidOf.get(mon)) && (healthOf(mon) ?? [[1, 1]])
      .some(w => other(a({ ...now, health: new Map([...x.asks.health].map(m => [m, m === mon ? w : [m.maxhp, m.hp]])) }))));
  };
  /**
   * What a value did in this play, question by question: two that did the same are one to whoever reads the battle.
   * One that could do something else at a figure nobody knows is like no other.
   */
  const mark = (slot, field, id, text) => slot.trail[field].set(id, `${slot.trail[field].get(id) ?? ''};${text}`);
  /** A value that could do one thing or another is like no other, and nothing it shows later can rule it out. */
  const free = (slot, field, id, name) => {
    mark(slot, field, id, `?${id}`);
    const key = `${slot.pid}|${field}|${id}`;
    if (!loose.has(key)) { loose.add(key); count(`hearing free from ${name}`); }
  };
  /**
   * One question to `ids`: `fnOf(id)` is what a value has to say to it, undefined for nothing. `q.no` numbers the
   * question, `q.rest` is what those nobody asks would do, and `q.real` marks the call the world's own value is in.
   */
  const hear = (slot, field, name, ids, fnOf, q) => silently(() => {
    const own = slot.mon[field], relay = typeof q.args[0] === 'number' ? q.args[0] : undefined;
    const stateOf = id => ({ ...id === own ? slot.mon[`${field}State`] : slot[field].get(id) });
    const call = id => { const fn = fnOf(id); return fn === undefined ? () => NOTHING : t => callOf(slot, field, id, fn, q)({ state: stateOf(id), ...t }); };
    const world = call(own), now = { health: null, gear: [], faces: [], relay };
    let here = glance ? null : world(now), silent;
    const rest = q.rest === undefined ? SILENCE : q.rest === 'here' ? here && sense(here) : null;
    const tell = (id, a, x) => { if (sense(x) !== rest) mark(slot, field, id, `${q.no}${name}${sense(x)}`); if (elsewhere(a, now, x)) free(slot, field, id, name); };
    if (here && q.real) tell(own, world, here);
    for (const id of glance && dice.length <= fork.ord ? [] : ids) {
      if (id === own || !slot[field].has(id)) continue;
      const state = stateOf(id), a = call(id), x = a({ ...now, state });
      here ??= world(now);
      if (sameEnd(x, here)) {
        slot[field].set(id, state);
        if (!glance) tell(id, a, x);
        continue;
      }
      // At a glance, all that matters is whether it could do something else unseen.
      if (glance && x.shows && !inReplay(x.shows)) { slot[field].delete(id); continue; }
      // Everyone with nothing to say to this fares alike.
      const verdict = glance ? 'apart' : fnOf(id) !== undefined ? weigh(a, world, relay, x) : silent === undefined ? (silent = weigh(a, world, relay, x)) : silent;
      if (verdict === 'open') free(slot, field, id, name);
      else if (verdict) settle(slot, field, id, verdict === 'apart' ? 'apart' : 'out', `${name} ${verdict === 'apart' ? x.changes.slice(0, 3).join(' ') || x.shows || x.ret : verdict}`);
    }
  });
  /** What a handler does to this world is numbers only, or nothing. */
  const onlyNumbers = (slot, field, id, fn, q) => silently(() => sameEnd(callOf(slot, field, id, fn, q)({ gear: [], faces: [], state: {} }), NOTHING));

  // ---- hooks
  const attachTo = (mon, pid, lists) => {
    for (const method of ['calculateStat', 'getStat']) {
      const was = mon[method];
      mon[method] = function (...args) { if (!dry.inside && args[0] !== 'spe' && (!inDamage || inDamage.volatiles.substitute)) reads.push(tick()); return was.apply(this, args); };
    }
    let hp = mon.hp;
    Object.defineProperty(mon, 'hp', { configurable: true, enumerable: true, get: () => hp, set(v) { if (!quiet) { if (v < hp) hurt.add(pid); hpSets.push(tick()); } hp = v; } });
    if (!lists) return;
    const sets = () => ({ item: new Set(), ability: new Set() });
    const slot = { pid, mon, item: new Map(), ability: new Map(), apart: sets(), trail: { item: new Map(), ability: new Map() }, says: { item: new Map(), ability: new Map() } };
    slots.set(mon, slot);
    for (const field of FIELDS) {
      for (const id of lists[field]) slot[field].set(id, { ...from?.states.get(`${pid}|${field}|${id}`), id, target: mon });
      let cur = mon[field];
      Object.defineProperty(mon, field, {
        configurable: true, enumerable: true,
        get() {
          if (!quiet && !dry.inside && !covered?.(mon, field, '#*')) {
            const by = new Error().stack.split('\n').slice(2, 8).map(l => /at (?:\w+\.)?([\w<>]+)/.exec(l)?.[1]).find(x => x && !PASSED.has(x));
            if (!BOOKS.has(by)) { count(`hearing ${field} read by ${by}`); for (const id of [cur, ...slot[field].keys()]) mark(slot, field, id, `?${id}`); }
          }
          return cur;
        },
        // Equipment that changes hands is no longer the question.
        set(v) { if (v !== cur && !quiet) slot[field].clear(); cur = v; },
      });
    }
    for (const [method, field, ignoring] of [['hasItem', 'item', 'ignoringItem'], ['hasAbility', 'ability', 'ignoringAbility']]) {
      const was = mon[method];
      mon[method] = function (x) {
        const ids = x === undefined ? [] : (Array.isArray(x) ? x : [x]).map(toID);
        if (dry.inside) {
          if (!dry.its(this, field)) dry.asked(this, field, `#${ids}`);
          dry.noting++;
          try { return was.call(this, x); } finally { dry.noting--; }
        }
        const yes = silently(() => was.call(this, x));
        if (quiet || !ids.length || covered?.(mon, field, `#${ids}`) || !yes && !ids.some(id => slot[field].has(id)) || silently(() => mon[ignoring]())) return yes;
        for (const id of [...slot[field].keys()]) {
          if (ids.includes(id) === yes) continue;
          settle(slot, field, id, 'apart', `named by ${ids.slice(0, 2)}`);
        }
        return yes;
      };
    }
  };
  const attach = () => {
    for (const [s, side] of battle.sides.entries()) {
      for (const [k, mon] of side.pokemon.entries()) {
        const pid = from ? from.pids[s][k] : `p${s + 1}:${rosterIndexOf(mon)}`;
        pidOf.set(mon, pid);
        if (hidden(mon)) attachTo(mon, pid, live.get(pid));
        for (const method of ANSWERS.pokemon) answers(mon, method);
      }
    }
    for (const on of ['field', 'battle']) for (const method of ANSWERS[on]) answers(on === 'field' ? battle.field : battle, method);
  };
  /** Runs `fn` dry for each value it could find in the slots it looks at. What it asked for. */
  const askAll = (name, fn, q) => {
    const look = silently(() => dry.call({ ...q, fn, state: { ...q.state }, event: { ...q.event } }));
    for (const [mon, by] of look.asks.gear) {
      const slot = slots.get(mon);
      for (const field of FIELDS) {
        if (!slot || !by[field].size) continue;
        const ids = [...slot[field].keys()], own = silently(() => answering(mon, field, by[field], [mon[field]]).length > 0);
        hear(slot, field, name, own ? ids : silently(() => answering(mon, field, by[field], ids)), () => fn, { ...q, rest: own ? null : 'here', real: own });
      }
    }
    return look.asks.gear;
  };
  const methods = new Map();
  const answers = (on, method) => {
    const was = on[method], word = `~${method}`;
    if (typeof was !== 'function') return;
    methods.set(word, was);
    on[method] = function (...args) {
      if (dry.inside) {
        const before = dry.reader;
        dry.reader = word;
        try { return was.apply(this, args); } finally { dry.reader = before; }
      }
      if (!quiet) askAll(method, on[method], { on, args, effect: null, no: ++asked });
      return silently(() => was.apply(this, args));
    };
  };
  /** Somebody else's handler that looks at a candidate's slot is run dry for each value it could find there. */
  const reheard = (name, fn, of) => function (...args) {
    // What it looks for after a die was not seen in the dry call.
    const asks = askAll(`${name} of ${of.id}`, fn, { args, effect: this.effect, state: this.effectState, event: this.event, no: ++asked }), was = covered;
    covered = (mon, field, word) => asks.get(mon)?.[field].has(word) || was?.(mon, field, word);
    try { return fn.apply(this, args); } finally { covered = was; }
  };
  /** Runs `go` with the move's function `name` heard, and the move as it was afterwards. */
  const lent = (move, name, go) => {
    const fn = move?.[name];
    if (dry.inside || typeof fn !== 'function' || !readsGear(fn) || Object.isFrozen(move)) return go();
    const own = Object.hasOwn(move, name);
    move[name] = reheard(name, fn, move);
    try { return go(); } finally { if (own) move[name] = fn; else delete move[name]; }
  };
  const hook = () => {
    battle = stream.battle;
    dry = dryCalls(battle, { hidden, shows: ctx.visible });
    // A play other than the rebuild's own shows the dice the play it came from showed for the same purpose.
    const st = install(battle), pins = new Map(st.pins), plan = new Map();
    if (from) Object.assign(st, { draws: from.rng[0], reseeds: from.rng[1], sinceReseed: from.rng[2] });
    for (const d of parent?.dice.slice(fork ? fork.ord + 1 : 0) ?? []) { if (!plan.has(d.key)) plan.set(d.key, []); plan.get(d.key).push(d); }
    let next = null;
    st.pins = {
      size: 1, set: (k, v) => pins.set(k, v),
      get(ord) {
        next = { ord: dice.length, size: st.d, off: st.off, n: st.n ?? null, shuffle: Boolean(st.shuffle), sample: Boolean(st.items), roll: rolling > 0 && !inDamage?.volatiles.substitute, at: tick() };
        next.key = `${battle.turn}|${battle.activePokemon?.fullname}|${battle.activeMove?.id}|${next.size}|${next.n}|${next.shuffle ? 's' : next.off}`;
        if (!parent) return pins.get(ord);
        if (next.ord === fork?.ord) { fork.at = next.at; return fork.face; }
        const same = next.ord < fork?.ord ? parent.dice[next.ord] : plan.get(next.key)?.shift();
        return same && same.value - same.off + next.off;
      },
    };
    st.trace = { push(row) { dice.push({ ...next ?? { ord: dice.length, size: 0, off: 0, n: null, at: tick(), key: '' }, value: row.value }); next = null; } };
    const { getDamage } = battle.actions, { randomizer, singleEvent, runEvent, findPokemonEventHandlers, speedSort } = battle;
    battle.actions.getDamage = function (source, target, move, ...rest) {
      const was = inDamage;
      inDamage = target;
      try { return lent(move, 'basePowerCallback', () => getDamage.call(this, source, target, move, ...rest)); } finally { inDamage = was; }
    };
    // A move's own handlers are in no list: they come straight off the move.
    battle.runEvent = function (...args) { return args[5] ? lent(args[3], `on${args[0]}`, () => runEvent.apply(this, args)) : runEvent.apply(this, args); };
    battle.randomizer = function (...args) { rolling++; try { return randomizer.apply(this, args); } finally { rolling--; } };
    for (const name of ['attrLastMove', 'retargetLastMove']) {
      const was = battle[name];
      battle[name] = function (...args) {
        if (dry.inside) return was.apply(this, args);
        const line = this.lastMoveLine, r = was.apply(this, args);
        tick();
        if (line >= 0 && line < this.log.length) lineAt[line] = clock;
        return r;
      };
    }
    // The candidates' handlers stand beside the real ones, where Showdown's own order puts them, and are only asked.
    battle.findPokemonEventHandlers = function (pokemon, name, getKey) {
      const mon = raw(pokemon), slot = slots.get(mon);
      if (dry.inside) {
        if (slot) for (const f of FIELDS) if (!dry.its(mon, f)) dry.asked(mon, f, name);
        dry.noting++;
        try { return findPokemonEventHandlers.call(this, pokemon, name, getKey); } finally { dry.noting--; }
      }
      return silently(() => {
        const list = findPokemonEventHandlers.call(this, pokemon, name, getKey), own = new Map();
        for (const h of list) {
          const field = h.effect.effectType === 'Item' ? 'item' : h.effect.effectType === 'Ability' ? 'ability' : null;
          if (slot && field && h.state === mon[`${field}State`]) own.set(field, h);
          else if (typeof h.callback === 'function' && readsGear(h.callback)) h.callback = reheard(name, h.callback, h.effect);
        }
        if (!slot) return list;
        const no = ++asked;
        for (const field of FIELDS) {
          const known = slot.says[field], says = known.get(name) ?? known.set(name, new Map([...new Set([...slot[field].keys(), mon[field], ctx.base(slot.pid, field)])]
            .map(id => [id, this.getCallback(mon, effectOf(field, id), name)]).filter(([, fn]) => fn !== undefined))).get(name);
          if (!says.size) continue;
          const callback = id => says.get(id), ids = [...slot[field].keys()].filter(id => id !== mon[field]);
          const standIn = (id, fn) => list.push(Object.assign(this.resolvePriority({ effect: effectOf(field, id), callback: fn, state: { effectOrder: mon[`${field}State`].effectOrder }, end: null, effectHolder: mon }, name), { asked: true }));
          for (const id of ids) if (callback(id) !== undefined) standIn(id, function (...args) { hear(slot, field, name, [id], callback, { args, event: this.event, no }); });
          const real = own.get(field), fn = real?.callback, mute = replaced.has(`${slot.pid}|${field}`), base = mute ? ctx.base(slot.pid, field) : null;
          // In a play of its own a value's numbers are left out and the rebuild's kept: the HP stays the replay's.
          if (mute && callback(base) !== undefined) {
            standIn(base, function (...args) { return onlyNumbers(slot, field, base, callback(base), { args, event: this.event }) ? (typeof callback(base) === 'function' ? callback(base).apply(this, args) : callback(base)) : undefined; });
          }
          if (fn === undefined) continue;
          real.callback = function (...args) {
            const q = { args, event: this.event, no, real: true };
            hear(slot, field, name, ids.filter(id => callback(id) === undefined), callback, q);
            return mute && onlyNumbers(slot, field, real.effect.id, fn, q) ? undefined : typeof fn === 'function' ? fn.apply(this, args) : fn;
          };
        }
        return list;
      });
    };
    battle.speedSort = function (list, comparator = this.comparePriority) {
      const asked = list.filter(h => h?.asked);
      if (!asked.length) return speedSort.call(this, list, comparator);
      const real = list.filter(h => !h.asked);
      speedSort.call(this, real, comparator);
      for (const h of asked) { const i = real.findIndex(x => comparator.call(this, h, x) <= 0); real.splice(i < 0 ? real.length : i, 0, h); }
      list.splice(0, list.length, ...real);
    };
    battle.singleEvent = function (eventid, effect, state, target, source, sourceEffect, relayVar, custom) {
      const slot = slots.get(target), callback = effect[`on${eventid}`], field = effect.effectType === 'Item' ? 'item' : effect.effectType === 'Ability' ? 'ability' : null;
      if (dry.inside || custom) return singleEvent.call(this, eventid, effect, state, target, source, sourceEffect, relayVar, custom);
      if (slot && field && state === slot.mon[`${field}State`]) {
        const answer = id => effectOf(field, id)[`on${eventid}`], no = ++asked;
        for (const id of eventid === 'TakeItem' ? [] : [...slot[field].keys()]) {
          if (id === effect.id || answer(id) === undefined && callback === undefined) continue;
          singleEvent.call(this, eventid, effectOf(field, id), { effectOrder: state.effectOrder }, target, source, sourceEffect, relayVar, function (...args) { hear(slot, field, `on${eventid}`, [id], answer, { args, event: this.event, no }); });
        }
        if (callback !== undefined && eventid !== 'TakeItem') mark(slot, field, effect.id, `${no}on${eventid} its own`);
      } else if (typeof callback === 'function' && readsGear(callback)) custom = reheard(`on${eventid}`, callback, effect);
      return singleEvent.call(this, eventid, effect, state, target, source, sourceEffect, relayVar, custom);
    };
  };

  // ---- the play
  const state = () => { const st = battle.__rng; delete battle.__rng; try { return silently(() => battle.toJSON()); } finally { battle.__rng = st; } };
  const snapshot = () => ({
    ci, turn: battle.turn, state: JSON.stringify(state()), log: battle.log.slice(), lineAt: lineAt.slice(), clock: tick(), dice: dice.length,
    rng: [battle.__rng.draws, battle.__rng.reseeds, battle.__rng.sinceReseed], pids: battle.sides.map(side => side.pokemon.map(p => pidOf.get(p))), hurt: [...hurt], loose: [...loose],
    states: new Map([...slots.values()].flatMap(slot => FIELDS.flatMap(f => [...slot[f]].map(([id, x]) => [`${slot.pid}|${f}|${id}`, { ...x }])))),
  });
  /** A refused choice nobody saw was only the rebuild's guess: whether another the Pokemon may make in its place is taken. */
  const choseOtherwise = (line) => {
    const [, id, choice] = /^>(p\d) (.*)$/.exec(line) ?? [], side = battle?.sides.find(x => x.id === id), request = side?.activeRequest?.active;
    if (!request) return false;
    const parts = choice.split(', ');
    for (const [k, part] of parts.entries()) {
      const moves = request[k]?.moves, mon = side.active[k], name = toID(part.split(' ')[1]);
      if (!part.startsWith('move ') || !moves?.some(m => m.disabled && (m.id === name || moves.indexOf(m) === Number(name) - 1)) || ctx.choices.get(pidOf.get(mon))?.get(battle.turn)?.size) continue;
      const taken = moves.flatMap(m => (m.disabled ? [] : ['', ' 1', ' 2', ' -1', ' -2'].map(at => `move ${m.id}${at}`)))
        .some((other) => { const all = parts.slice(); all[k] = other; return battle.choose(id, all.join(', ')) && (parts[k] = other); });
      if (taken) { guessed ??= tick(); return true; }
    }
    return false;
  };
  let guessed = null, refused = null, failed = null, ci = from?.ci ?? 0, turn = from?.turn ?? -1;
  try {
    if (from) {
      const saved = JSON.parse(from.state);
      for (const [s, i, patch] of patches) {
        const mon = saved.sides[s].pokemon[from.pids[s].indexOf(`p${s + 1}:${i}`)];
        for (const [f, v] of Object.entries(patch)) Object.assign(mon, { [f]: toID(v), [`${f}State`]: { ...mon[`${f}State`], id: toID(v) }, set: { ...mon.set, [f]: v } }, f === 'ability' && { baseAbility: toID(v) });
      }
      stream.battle = Battle.fromJSON(saved);
      stream.battle.restart((type, data) => stream.pushMessage(type, [data].flat().join('\n')));
      hook();
      attach();
    }
    for (; ci < input.length && !battle?.ended; ci++) {
      if (battle?.sides.every(side => side?.pokemon.length) && battle.turn > turn && !/^>(?:rng|reseed)/.test(input[ci])) {
        turn = battle.turn;
        if (turn > toTurn) break;
        if (keep) snaps.push(snapshot());
      }
      const before = refusals.length;
      stream._write(input[ci]);
      if (!from && input[ci].startsWith('>start')) {
        hook();
        const { start } = battle;
        battle.start = function (...args) { attach(); return start.apply(this, args); };
      }
      if (refusals.length > before && !choseOtherwise(input[ci])) { refused = battle.turn; break; }
    }
  } catch (e) { failed = e; }
  if (failed || !battle) { count(`hearing plays that failed: ${failed?.message.slice(0, 80)}`); return { failed: failed || true, settled, loose, dice, snaps, patches }; }
  tick();
  const log = battle.log.slice(), lines = ctx.visible(log);
  let at = 0;
  while (at < lines.length && lines[at] === ctx.lines[at]) at++;
  if (at > ctx.trusted) {
    const end = shownAt(ctx, { log, lines, lineAt }, ctx.trusted).at;
    for (const [key, x] of settled) if (x.at >= end) settled.delete(key);
  }
  return { settled, loose, dice, snaps, patches, log, lines, lineAt, at, clock, refused, guessed, slots, reads, hpSets, battle, over: battle.ended || ci >= input.length, state: state(), pids: battle.sides.map(side => side.pokemon.map(p => pidOf.get(p))), pidOf: mon => pidOf.get(mon), monOf: pid => battle.sides[Number(pid[1]) - 1].pokemon.find(p => pidOf.get(p) === pid) };
}

// What tells nothing of how a battle goes on: its log, its generator, and the roll Quick Claw alone asks for.
const ASIDE = new Set(['log', 'inputLog', 'messageLog', 'sentLogPos', 'prng', 'prngSeed', 'hints', 'effectOrder']);
/** Whether two saved battles stand alike, but for the equipment `patches` put in the first. */
function standAlike(ctx, a, b, pids, patches) {
  const alike = (x, y) => {
    if (x === y) return true;
    if (x === null || y === null || typeof x !== 'object' || typeof y !== 'object') return x === undefined && y === null || x === null && y === undefined;
    const skip = spared.get(x);
    for (const k in x) if (!ASIDE.has(k) && !skip?.has(k) && !alike(x[k], y[k])) return false;
    for (const k in y) if (!(k in x) && !ASIDE.has(k) && y[k] !== undefined) return false;
    return true;
  };
  const spared = new Map([[a, new Set(ctx.quickClaw ? [] : ['quickClawRoll'])]]);
  for (const [s, i, patch] of patches) {
    const mon = a.sides[s].pokemon[pids[s].indexOf(`p${s + 1}:${i}`)], fields = Object.keys(patch);
    spared.set(mon, new Set(['baseAbility', ...fields, ...fields.map(f => `${f}State`)])).set(mon.set, new Set(fields));
  }
  return alike(a, b);
}

/** When line `k` of what a viewer sees took its last form. */
function shownAt(ctx, w, k) {
  let lo = 1, hi = w.log.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1, v = ctx.visible(w.log.slice(0, mid));
    if (v.length > k && v[k] === w.lines[k]) hi = mid; else lo = mid + 1;
  }
  return { line: lo - 1, at: w.lineAt[lo - 1] };
}

/**
 * How a play ends that parted at `since` from one that shows the replay: 'same', 'never' (the replay rules it out, at
 * `at`) or 'open', where a stat nobody knows could bring the replay's line back.
 * `tie`: it parted by the order of a speed tie, so a wrong order is no stat's doing.
 */
function ending(ctx, w, since, tie = false) {
  if (w.failed) return { kind: 'open', why: 'failed' };
  if (w.at === w.lines.length) {
    if (w.refused === null) return { kind: 'same' };
    // A move the log shows its user choose was not theirs to choose here.
    const forbidden = w.battle.sides.some(side => side.active.some((mon) => {
      const chose = mon && ctx.choices.get(w.pidOf(mon))?.get(w.refused);
      return chose && mon.moveSlots.some(m => m.disabled && chose.has(m.id));
    }));
    return forbidden ? { kind: 'never', at: w.clock } : { kind: 'open', why: 'a refused choice' };
  }
  const want = ctx.lines[w.at], got = w.lines[w.at];
  if (want === undefined || w.at >= ctx.trusted) return { kind: 'open', why: 'past the replay' };
  if (sameLine(want, got)) return { kind: 'open', why: 'amount' };
  if (!tie && swapped(want, got, ctx.turns[ctx.turnOf[w.at]] || [])) return { kind: 'open', why: 'order' };
  const { line, at } = shownAt(ctx, w, w.at);
  if (w.reads.some(r => r > since && r <= at)) return { kind: 'open', why: 'stat' };
  if (w.guessed !== null && w.guessed <= at) return { kind: 'open', why: 'another choice' };
  // HP that moved on the way, and was shown, can decide what comes after.
  if (w.hpSets.some(r => r > since && r < at && w.lineAt.findIndex(l => l > r) < line)) return { kind: 'open', why: 'hp' };
  return { kind: 'never', at };
}

/**
 * What `observed`, as seen on `channel`, rules out of `lists`, Map(pid -> { item: [id], ability: [id] }), heard in the
 * rebuild `built` of the teams `sets`:
 *   out     Map(`pid|field|id` -> why)
 *   pairs   Map(pid -> Set(`item|ability`)), an item that goes beside one ability and stays beside another
 *   root    the play of the rebuild
 *   alike   (pid, field, id) -> the same text for values that did the same wherever they were heard
 */
export function hearEquipment({ formatid, built, sets, observed, channel, known, lists, within = () => true }) {
  const visible = log => battleLines((extractChannelMessages(log.join('\n'), [channel])[channel] || []).map(l => (l.startsWith('|t:|') ? '|t:|' : l)));
  const input = built.inputLog.map(l => l.trimEnd()).filter(l => l.startsWith('>')), lines = visible(built.rawLog), turns = [[]];
  const turnOf = lines.map((line) => { if (line.startsWith('|turn|')) turns.push([]); turns.at(-1).push(line); return turns.length - 1; });
  const seen = observed.filter(l => typeof l === 'string'), want = battleLines(seen.map(l => (l.startsWith('|t:|') ? '|t:|' : l)));
  // The lines the rebuild shares with the replay: past them its choices and dice are not the replay's, and nothing there
  // rules anything out. What a public log has before the first turn can differ from what the simulator prints.
  let trusted = lines.findIndex((line, k) => line !== want[k]);
  if (trusted < 0 || expandedFormat(formatid) && verifiedReplay(want, lines).match) trusted = lines.length;
  const ctx = {
    formatid, known, input, lines, trusted, turns, turnOf, visible, choices: choicesIn(seen, sets, known), quickClaw: [...lists.values()].some(l => l.item.includes('quickclaw')),
    base: (pid, field) => toID(sets[pid[1] - 1][pid.split(':')[1]][field]),
  };
  const out = new Map(), pairs = new Map(), why = new Map(), started = eventsNow(), live = lists;
  const note = (k, n = 1) => count(`hearing ${k}`, n);
  const root = play(ctx, { live, keep: true }), stages = new Map();
  const trail = (w, pid, field, id) => [...w.slots.values()].find(x => x.pid === pid)?.trail[field].get(id) ?? '';
  const alike = (pid, field, id) => {
    if (!stages.size) return id;
    const heard = field === 'ability' ? [root.sorted] : [...new Set(stages.get(pid).values())];
    return heard.map((x) => {
      const key = `${pid}|${field}|${id}`, home = x?.homes.get(key);
      if (!x || !home && x.w.settled.has(key) || home?.failed) return id;
      return `${trail(x.w, pid, field, id)}${home ? `>${home.no}${trail(home, pid, field, id)}` : ''}`;
    }).join(' / ');
  };
  const give = () => { note('events', eventsNow() - started); return { out, pairs, root, why, alike }; };
  if (root.failed || root.at < ctx.trusted) { note('the rebuild played otherwise'); return give(); }

  // ---- the other faces of a world's dice
  /** What `w` comes to with die `d` showing `face`: a turn that ends as it did, a new world, or how it ended. */
  const reroll = (w, d, face, extra = null) => {
    // With no team preview the leads come in as the battle starts, and their dice are thrown from there.
    const from = w.snaps.filter(s => s.dice <= d.ord).at(-1), first = from?.turn ?? 0;
    note('turns played for a die');
    const patches = extra ? [...w.patches, extra] : w.patches, fork = { ord: d.ord, face, at: 0 };
    const a = play(ctx, { patches, from, fork, parent: w, live, toTurn: first, glance: true }), e = ending(ctx, a, fork.at, d.shuffle), r = { ...e, a, fork, from };
    if (e.kind === 'same') {
      const next = w.next ?? w.snaps.find(s => s.turn === first + 1);
      return { ...r, kind: (next ? standAlike(ctx, a.state, JSON.parse(next.state), a.pids, patches) : a.over) ? 'merged' : 'world' };
    }
    if (e.kind !== 'never' || extra) return r;
    // Equipment nobody has seen can keep what the face did from showing.
    const firsts = new Map();
    for (const [key, x] of a.settled) if (x.at > fork.at && x.at <= e.at && !(w.settled.get(key)?.at < d.at)) firsts.set(`${key.split('|').slice(0, 2)}|${x.why}`, key);
    for (const key of [...firsts.values()].slice(0, 12)) {
      const [pid, field, id] = key.split('|'), b = reroll(w, d, face, [Number(pid[1]) - 1, Number(pid.split(':')[1]), { [field]: id }]);
      note(`die with other equipment ${b.kind}`);
      if (b.kind !== 'never' && b.kind !== 'merged') return { ...r, kind: 'open', why: 'other equipment' };
    }
    return firsts.size > 12 ? { ...r, kind: 'open', why: 'much other equipment' } : r;
  };
  const settledDice = new Set();
  /** Every way the dice of `w` thrown in (since, to) could have fallen otherwise and still show the replay. */
  const others = (w, since, to, wrong = null) => {
    const found = [];
    for (const d of w.dice) {
      if (d.at <= since || d.at >= to || d.roll) continue;
      const faces = otherFaces(d);
      for (const face of faces ?? []) {
        if (!within()) { found.push({ at: d.at, kind: 'open', why: 'budget' }); return found; }
        // Up to where a value's own play parts from the rebuild's, the same dice fall the same way.
        const die = `${d.ord}|${d.key}|${d.value}|${face}`;
        if (d.at < w.parted && settledDice.has(die)) { note('dice known from the rebuild'); continue; }
        const r = reroll(w, d, face);
        note(`die ${r.kind}${r.why ? ` ${r.why}` : ''}`);
        if (r.kind === 'merged') { if (w === root) settledDice.add(die); continue; }
        // Ruled out as its later dice fell: those are tried too. One that leaves the wrong line as it is has no part in it.
        if (r.kind === 'never') {
          const line = `${r.a.at} ${r.a.lines[r.a.at]}`, before = found.length;
          if (line === wrong) continue;
          const from = r.from ? [r.from] : [], next = w.next ?? w.snaps.find(x => x.turn === (r.from?.turn ?? 0) + 1);
          found.push(...others({ ...r.a, snaps: from, next }, r.fork.at, r.at, line).map(o => ({ ...o, at: d.at })));
          if (w === root && found.length === before) settledDice.add(die);
        } else found.push({ ...r, at: d.at });
      }
      if (!faces) found.push({ at: d.at, kind: 'open', why: 'fraction' });
    }
    return found;
  };
  /** Equipment that would have kept `w` from ending as it did at `until`: what parts there, and did not in `from`, the play it left. */
  const savers = (w, until, from) => [...w.settled].filter(([k, x]) => x.kind === 'apart' && x.at <= until && !(x.why === from.settled.get(k)?.why && x.turn === from.settled.get(k).turn)).map(([k]) => k);
  /** Which of `gone`, Map(key -> when it went), go however the dice of `w` thrown in (since, until) fell, each with its `savers` there. */
  const hold = (w, gone, since = 0, until = Infinity) => {
    const left = new Map(gone), last = Math.min(until, Math.max(0, ...left.values())), saved = new Map([...left.keys()].map(k => [k, []]));
    if (!left.size) return saved;
    if (!(w.tried?.to >= last)) w.tried = { to: last, found: others(w, since, last) };
    for (const o of w.tried.found) {
      const after = [...left].filter(([, at]) => at > o.at);
      if (!after.length) continue;
      let held = new Map();
      if (o.kind === 'world' && within()) {
        if (!o.full) {
          note('worlds of other dice');
          o.full = play(ctx, { patches: w.patches, from: o.from, fork: o.fork, parent: w, live, keep: true });
          if (o.from) o.full.snaps.unshift(o.from);
          // Once it stands as the world it left did, the two go on alike.
          for (const x of o.full.snaps) {
            if (x === o.from) continue;
            const was = w.snaps.find(y => y.turn === x.turn);
            if (was && standAlike(ctx, JSON.parse(x.state), JSON.parse(was.state), x.pids, [])) { o.joins = [x.clock, was.clock]; break; }
          }
          note(o.joins ? 'worlds that join again' : 'worlds that do not');
        }
        const e = ending(ctx, o.full, o.fork.at), [here, there] = o.joins ?? [Infinity, Infinity];
        const went = key => o.full.settled.get(key)?.kind === 'out' && o.full.settled.get(key).at;
        const then = after.map(([key, at]) => [key, at > there ? here : went(key) || (e.kind === 'never' ? e.at : 0)]).filter(([, at]) => at);
        held = hold(o.full, new Map(then), o.fork.at, here);
        for (const [key, at] of then) if (held.has(key) && at !== here && !went(key)) held.get(key).push(...savers(o.full, at, w));
      }
      for (const [key] of after) {
        if (held.has(key)) saved.get(key).push(...held.get(key));
        else { left.delete(key); saved.delete(key); note(`kept by a die: ${o.why || o.kind}`); }
      }
    }
    return saved;
  };

  // ---- verdicts
  let plays = 0;
  const slotOf = key => key.slice(0, key.lastIndexOf('|'));
  /**
   * Sorts what `w` was asked of `pid`: who goes (`gone`, each with what its holder's other slot would have to hold for
   * it to stay), and the play in which each other that parts goes on (`homes`).
   */
  const sort = (w, pids, fields, patches = []) => {
    const gone = new Map(), homes = new Map(), went = new Map(), told = new Map(), first = w === root;
    const goes = (key, savers, at) => {
      if (at.loose.has(key)) { note('kept: it could have done otherwise'); told.set(key, `${told.get(key)}, but it could have done otherwise`); return; }
      // Saved by what another Pokemon may hold, it stays: the two were never heard together.
      const other = savers.find(x => x.split('|')[0] !== key.split('|')[0]);
      if (other) { note('kept by another holder'); told.set(key, `${told.get(key)}, but for ${other}`); } else gone.set(key, new Set(savers.filter(x => slotOf(x) !== slotOf(key)).map(x => x.split('|')[2])));
    };
    const ours = ([k]) => pids.includes(k.split('|')[0]) && fields.includes(k.split('|')[1]);
    for (const [k, x] of [...w.settled].filter(ours)) { told.set(k, `${x.why} (turn ${x.turn})`); if (x.kind === 'out') went.set(k, x.at); }
    const stays = hold(w, went);
    for (const k of went.keys()) if (stays.has(k)) goes(k, stays.get(k), w); else told.set(k, `${told.get(k)}, but for a die`);
    for (const pid of pids) {
      for (const field of fields) {
        const key = id => `${pid}|${field}|${id}`, idOf = k => k.split('|')[2], base = ctx.base(pid, field);
        const apart = new Set(lists.get(pid)[field].map(key).filter(k => w.settled.get(k)?.kind === 'apart'));
        for (const k of apart) {
          if (!within()) break;
          note('worlds of one value');
          // Asked there: who may go the same way, where the rebuild's own values part, and whoever it may hang on.
          const some = new Map(lists).set(pid, { ...lists.get(pid), [field]: [...[...apart].map(idOf), base] });
          const patch = [Number(pid[1]) - 1, Number(pid.split(':')[1]), { [field]: idOf(k) }], all = [...patches, patch];
          const own = play(ctx, { patches: all, parent: w, live: some, keep: true });
          own.no = ++plays;
          own.patches = all;
          // It parts from the rebuild where one of the rebuild's own values would do something else.
          own.parted = own.settled.get(key(base))?.at ?? 1;
          if (!first) {
            // Where it ended first, the ability had not parted yet.
            const ability = `${pid}|ability|${ctx.base(pid, 'ability')}`, other = own.settled.get(ability)?.at ?? (own.battle?.turn < w.settled.get(ability)?.turn ? Infinity : 1);
            own.parted = Math.min(own.parted, other);
          }
          homes.set(k, own);
          if (own.failed) { apart.delete(k); continue; }
          const e = ending(ctx, own, own.parted - 1), end = e.kind === 'never' ? e.at : 0;
          const mates = [k, ...[...apart].filter(x => !homes.has(x) && !own.settled.has(x))], stay = end ? hold(own, new Map(mates.map(m => [m, end]))) : null;
          for (const x of mates) {
            homes.set(x, own);
            apart.delete(x);
            told.set(x, `${told.get(x)} -> ${e.kind}${e.why ? ` ${e.why}` : ''}${end && !stay.has(x) ? ', but for a die' : ''}`);
            if (stay?.has(x)) goes(x, [...savers(own, end, w), ...stay.get(x)], own);
          }
        }
      }
    }
    if (first) for (const [k, x] of told) why.set(k, x);
    return { w, gone, homes };
  };
  root.sorted = sort(root, [...lists.keys()], ['ability', 'item']);
  for (const [pid, { item, ability }] of lists) {
    const name = (field, id) => `${pid}|${field}|${id}`, never = new Set(), { gone, homes } = root.sorted;
    // An ability that goes in the rebuild goes beside an item that had parted by then only where it goes in that item's play too.
    const parted = item.filter(i => homes.has(name('item', i)) && !gone.has(name('item', i)));
    for (const a of ability) {
      const k = name('ability', a), x = root.settled.get(k), saved = gone.get(k);
      if (!saved) continue;
      for (const i of item) {
        const home = parted.includes(i) && root.settled.get(name('item', i)).at < x.at && homes.get(name('item', i)), there = home && home.settled?.get(k);
        if (!saved.has(i) && (!home || there?.kind === 'out' && hold(home, new Map([[k, there.at]])).has(k))) never.add(`${i}|${a}`);
      }
    }
    // An item is heard beside every ability its holder may have: in the rebuild, or in the play of an ability that parts.
    const beside = new Map(), heard = new Map([[root, root.sorted]]);
    for (const a of ability) {
      const k = name('ability', a), w = homes.get(k) ?? (root.settled.has(k) ? null : root);
      if (item.every(i => never.has(`${i}|${a}`))) { out.set(k, why.get(k)); continue; }
      if (w && !w.failed && !heard.has(w)) heard.set(w, within() ? sort(w, [pid], ['item'], w.patches) : null);
      const x = heard.get(w);
      beside.set(a, x ?? null);
      for (const i of item) { const saved = x?.gone.get(name('item', i)); if (saved && !saved.has(a)) never.add(`${i}|${a}`); }
    }
    stages.set(pid, beside);
    for (const i of item) if ([...beside.keys()].every(a => never.has(`${i}|${a}`))) out.set(name('item', i), why.get(name('item', i)) ?? 'beside every ability');
    pairs.set(pid, new Set([...never].filter(x => { const [i, a] = x.split('|'); return beside.has(a) && !out.has(name('item', i)); })));
  }
  return give();
}
