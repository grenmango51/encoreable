/**
 * One set of spreads for every hit of a replayed prefix at once. Playing a trial
 * once more says which two stats each hit was worked out from and what it did at
 * those. How much a hit does goes by the first over the second, so other spreads
 * can be weighed without playing them. The answer is only a proposal: the replay
 * decides, and what it still gets wrong bounds the next one.
 */
import { createRequire } from 'module';
import { battleLines, heldBefore } from '../protocol.mjs';
import { HP_FIELD, ROLLS, heldHit, identName, identSide, tagsOf } from '../reconstruct.mjs';
import { bodyOf, hpAt } from '../replay-teams.mjs';
import { beforeStart, holdAgain } from '../hold.mjs';
import { withDice } from '../rng-control.mjs';
import { STAT_IDS } from './knowledge.mjs';
import { count } from './census.mjs';

const require = createRequire(import.meta.url);
const { Battle, BattleStream } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');

/** A copy of a move to ask one more question with: it can use up a list of its own when it is asked (Beat Up's allies). */
const spareMove = move => (typeof move !== 'object' ? move : Object.fromEntries(Object.entries(move).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v])));

// A field effect can make calculateStat read another stored stat
// instead. Follow the last read before the boost events, including
// when the two stored values happen to be equal.
function readCalculation(mon, calculate, read, args) {
  const { battle, storedStats } = mon;
  if (!Object.keys(battle.field.pseudoWeather).length) return calculate.call(mon, read.stat, ...args);
  const event = battle.event;
  const watched = mon.storedStats = new Proxy(storedStats, {
    get(values, key) {
      if (battle.event === event && Object.hasOwn(values, key)) read.stat = key;
      return values[key];
    },
  });
  try { return calculate.call(mon, read.stat, ...args); } finally {
    if (mon.storedStats === watched) mon.storedStats = storedStats;
  }
}

/** Who made the Wish that healed here, where it goes by that one's maximum (not through Gen 4). */
function wished(line, dex) {
  const { from, wisher } = tagsOf(line), who = line.split('|')[2];
  if (!wisher || wisher === identName(who)) return;
  const { condition } = dex.moves.get(from.replace(/^move: /, ''));
  return /source\.maxhp/.test(String(condition?.onStart)) ? `${who.slice(0, 3)}: ${wisher}` : undefined;
}

// The HP that a move leaves two Pokemon with where it sets that of both (Pain Split), by what they
// had: Showdown's own code says it, that of the one printed first and then that of its user.
function sharing(line, dex) {
  const { onHit } = dex.moves.get(String(tagsOf(line).from).replace(/^move: /, '')), known = new Map();
  return onHit && ((...had) => {
    const key = had[0] * 65536 + had[1];
    if (!known.has(key)) {
      const left = [];
      try { onHit.call({ add() {} }, ...had.map((hp, i) => ({ hp, maxhp: Infinity, getUndynamaxedHP: () => hp, sethp(to) { left[i] = to; } }))); } catch { /* It asks for more than their HP. */ }
      known.set(key, left[0] > 0 && left[1] > 0 ? left : null);
    }
    return known.get(key);
  });
}

// Showdown wants three perfect IVs of most legendary Pokemon, and more of some sets (`training.lowerable`).
const MOST_LOWERED = 3;
// Whether rolls that miss by `off` are worth going on from instead of those that miss by `than` (`reach` in `fittingRolls`):
// they print a line more, or close a good part of the gap. Many tiny steps lead off to where it never closes.
const nearer = (off, than) => Math.floor(off) < Math.floor(than) || Math.floor(off) === Math.floor(than) && off - Math.floor(off) < (than - Math.floor(than)) * 0.9;
// How many spreads near one that fits every hit are asked whether rolls lead through them all, and how far off they are at most.
const MOST_ASKED = 400, MOST_OFF = 16;
// Of how many things that are wrong it is asked what else would be at the investment that they need.
const MOST_INSTEAD = 6;
// How many ways to have come through the lines so far `fittingRolls` goes on from.
const MOST_PATHS = 3000;
const SUBSTITUTE = /^\|-(activate|end)\|([^|]+)\|(?:move: )?Substitute(?:\|\[damage\])?$/;

const tookBy = hit => hit.took ?? hit.amount;
const tokenOf = line => String(line.split('|')[HP_FIELD[line.split('|')[1]]] || '').split(' ')[0];
const FULL = /^(\d+)\/\1$/;

// The share of the maximum behind each HP this battle can print, from and to. Some
// formats round it down and some up, and some mark which side of a half or a fifth
// it is on.
function printedShares(mon) {
  const saved = { hp: mon.hp, maxhp: mon.maxhp }, shares = new Map(), whole = 1e6, coarse = whole / 1000;
  const at = hp => { mon.hp = hp; return mon.getHealth().shared.split(' ')[0]; };
  try {
    mon.maxhp = whole;
    for (let from = 1, token = at(1); from <= whole;) {
      let last = from, other = from;
      while (other <= whole && at(other) === token) { last = other; other += coarse; }
      other = Math.min(other, whole + 1);
      while (other - last > 1) {
        const middle = (last + other) >> 1;
        if (at(middle) === token) last = middle; else other = middle;
      }
      shares.set(token, [from / whole, last / whole]);
      from = last + 1;
      if (from <= whole) token = at(from);
    }
    return shares;
  } finally { Object.assign(mon, saved); }
}

function shareOf(token, printed) {
  if (/^0\b/.test(token)) return [0, 0];
  const [hp, max] = token.split('/').map(parseFloat);
  return max ? printed.get(token) || [hp / max, hp / max] : undefined;
}

/**
 * Every hit up to a line of a trial held to the replay, with the two stats behind it, the damage of its best
 * roll at those, and the share of the target's HP the log shows it took. With them
 * the stats of one Pokemon that an effect compared (Download, Protosynthesis), the
 * one it took first.
 * `paces` holds each two that Showdown put in order by nothing but their Speeds. `halves`
 * keeps how a drain and a recoil are cut to whole numbers, for the next trial. In `turns` a
 * Pokemon in disguise goes by its own name, in `shown` by the one the battle prints.
 */
export async function readHits(trial, slots, turns, channel, { turn: lastTurn, index, through: lastIndex = index }, halves = {}, shown = turns) {
  const hits = [], owners = new Map(), copied = new Map(), compared = new Map(), healed = new Map(), reversedDrains = new Set(), speeds = new Map(), sorted = [], portions = new Map(), weighed = [], tasted = new Map();
  // Whose set the stats of one are made from: its own, or that of the one it turned into.
  const modelOf = mon => mon.transformed && copied.get(mon) || { slot: owners.get(mon), set: mon.set };
  // A stat that a move made of those of two (Guard Split): whose they were, and what its own callback makes of others.
  const mixed = new Map(), mixOf = ({ onHit }, both, had, k, stat) => {
    const reads = both.map((mon, i) => {
      const { slot, set } = modelOf(mon), value = had[i][stat], own = set && mon.battle.spreadModify(mon.species.baseStats, set)[stat] === value;
      return { slot: own ? slot : null, stat, value, species: mon.species.name };
    });
    const gives = values => {
      const two = reads.map(({ value }, i) => ({ storedStats: { ...had[i], [stat]: values[i] ?? value } }));
      onHit.call({ add() {} }, ...two);
      return two[k].storedStats[stat];
    };
    try { return { reads, gives, value: gives([]) }; } catch { return null; }
  };
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  const choices = new Map(), entered = [], rested = new Map();
  // What each hit and heal would have done, where the replay's HP took its place.
  let hooked = false, naturals = new Map(), portion = null, raised = null, current = null, asked = null, read = null, cut = NaN, within = false, low = 1, printed = new Map();
  try {
    const hook = b => {
      naturals = holdAgain(b, shown, channel);
      const { switchIn } = b.actions;
      b.actions.switchIn = function (mon, ...rest) {
        mixed.delete(mon);
        const at = b.log.length, gives = switchIn.call(this, mon, ...rest), line = b.log.findIndex((line, i) => i >= at && line.startsWith('|split|'));
        entered.push({ at, side: mon.side.id, place: mon.getSlot()[2], as: (mon.illusion || mon).name, name: mon.name });
        // What it healed on its way out shows here, or that it was enough.
        if (rested.has(mon)) rested.set(line, rested.get(mon));
        return gives;
      };
      printed = printedShares(b.p1.pokemon[0]);
      const { randomizer } = b, { getDamage, getConfusionDamage } = b.actions;
      low = randomizer.call(Object.create(b, { random: { value: n => n - 1 } }), 1e6) / 1e6;
      // Showdown can roll for every target of a spread move before it prints any damage, and a fit can look at one of them alone.
      let previous, ordinal;
      b.randomizer = function (amount) {
        const at = this.log.length, raw = cut;
        ordinal = at === previous ? ordinal + 1 : 0;
        previous = at;
        within = true;
        const rolled = randomizer.call(this, amount);
        within = false;
        // Of nothing left every roll makes nothing, and Showdown 1 in the end.
        if (current) Object.assign(current, { roll: amount > 0 ? rolled / amount : 1, rolled, base: amount, rolledAt: at, ordinal });
        if (current?.own && Math.floor(raw) + 2 === amount) Object.assign(current, { raw, steps: [] });
        return rolled;
      };
      // What the stats made of a hit, before it was cut to a whole number, and each
      // time it was changed and cut again after that.
      const { trunc, modify, chainModify } = b, { modifyDamage } = b.actions;
      b.trunc = (amount, ...bits) => {
        if (!bits.length) cut = amount;
        if (!bits.length && current && !current.steps) current.cuts.push(amount);
        const made = trunc(amount, ...bits), { steps, rolled } = current || {};
        // A share of the last whole number, cut again (a type that resists it). After the roll that is what it left.
        const last = steps?.at(-1), had = steps && !bits.length && !within ? (rolled === undefined || last?.rolled ? last?.made : rolled) : 0;
        if (had && amount !== had) steps.push({ value: had, made, apply: x => trunc(x * amount / had), rolled: rolled !== undefined });
        return made;
      };
      let offered;
      b.chainModify = function (...by) {
        within = true;
        try { return chainModify.apply(this, by); } finally { within = false; }
      };
      b.modify = function (value, ...by) {
        within = true;
        const made = modify.call(this, value, ...by);
        within = false;
        const apply = x => modify.call({ trunc }, x, ...by);
        // A callback can modify its target's maximum just before it
        // asks for a heal. Keep Showdown's rounding for other maxima.
        offered = !current && this.event?.target?.maxhp === value ?
          { event: this.event, at: this.log.length, made, apply } : null;
        // How effective a move is passes through here as well, by a factor of one.
        if (current?.steps && apply(4096) !== 4096) current.steps.push({ value, made, apply, rolled: current.roll !== undefined });
        // The same for the two stats themselves, the attacking one first.
        if (current && !current.steps && /^Modify(?:Atk|Def|SpA|SpD)$/.test(this.event?.id)) {
          if (current.event !== this.event) [current.event, current.side] = [this.event, (current.side ?? -1) + 1];
          current.reads[current.side]?.made.push({ value, made, apply });
        }
        // An item can make more of a heal that was cut already (Big Root).
        if (this.event?.id === 'TryHeal' && made !== value) raised = { value, made, apply };
        return made;
      };
      const { runEvent } = b;
      // Some moves put another number in the place of a stat, the same whatever that one is (Beat Up).
      b.runEvent = function (event, target, source, effect, value, ...rest) {
        const mine = current && /^Modify(?:Atk|Def|SpA|SpD)$/.test(event) && current, spare = mine && spareMove(effect);
        const got = runEvent.call(this, event, target, source, effect, value, ...rest), own = mine && got !== value && mine.reads[mine.side];
        // A damage handler can scale an already rounded share.
        // Keep its measured factor for the next maximum instead
        // of guessing the fraction from the final whole loss.
        // The hold can have asked it about another amount, which says nothing of the share.
        if (event === 'Damage' && portion && value > 0 && got > 0) portion.share *= got / (naturals.asked ?? value);
        if (!own) return got;
        const { log: { length }, prng } = this;
        current = { reads: [], cuts: [] };
        try {
          const twice = withDice(this, prng.clone(), () => runEvent.call(this, event, target, source, spare, 2 * value, ...rest));
          if (twice === got) Object.assign(own, { slot: undefined, value: got, made: [{ value: got, made: got, apply: x => x }] });
        } finally {
          this.log.length = length;
          current = mine;
        }
        return got;
      };
      // What an item does to a hit it does where Showdown lets its holder use it up (Unnerve), which here leaves it there.
      const unspent = (mons, ask) => {
        const had = mons.map(mon => [mon, ...['eatItem', 'useItem'].map(k => Object.getOwnPropertyDescriptor(mon, k))]);
        const can = (mon, ...events) => Boolean(mon.item) && events.every(event => b.runEvent(event, mon, null, null, mon.getItem()));
        for (const mon of mons) Object.assign(mon, { eatItem: force => can(mon, 'UseItem', ...force ? [] : ['TryEatItem']), useItem: () => can(mon, 'UseItem') });
        try { return ask(); } finally { for (const [mon, ...was] of had) ['eatItem', 'useItem'].forEach((k, i) => { delete mon[k]; if (was[i]) Object.defineProperty(mon, k, was[i]); }); }
      };
      b.actions.modifyDamage = function (base, ...args) {
        if (current && Math.floor(cut) === base) Object.assign(current, { raw: cut, steps: [] });
        const own = current?.steps && base < 12 && current;
        if (own) {
          // Cut down to next to nothing, it does not show what else goes into it. Ask what becomes of much more, and
          // of nothing at all, which Showdown can count as one (Gen 3).
          const { log: { length }, prng } = this.battle;
          const askFor = raw => {
            const other = current = { ...own, steps: [], cuts: [], raw };
            withDice(this.battle, prng.clone(), () => { other.amount = modifyDamage.call(this, raw, ...args); });
            return other;
          };
          try { [own.wide, { base: own.least }] = unspent([args[0], args[1]], () => [1000, 0].map(askFor)); } finally {
            this.battle.log.length = length;
            current = own;
          }
        }
        return modifyDamage.call(this, base, ...args);
      };
      // What else than the move itself goes by the HP of one of the two does so at some share of its maximum (Overgrow,
      // Multiscale): which one, found by halves, and how many times this hit one beyond it makes. Any such share is a
      // whole number of this maximum. A move that has its own say in its power can count up as it is asked (Rollout).
      const WHOLE = 720720;
      const turnOf = (mon, hit, prng, ask) => {
        const { hp, maxhp } = mon, { log: { length } } = b, covered = naturals.covered?.get(length), count = [previous, ordinal];
        // What an effect keeps in mind of the HP it was asked at is not for the next hit (Tera Shell).
        const minds = [hit.source, hit.target].flatMap(x => [x.abilityState, x.itemState, x.statusState, ...Object.values(x.volatiles)]).filter(Boolean).map(state => [state, { ...state }]);
        const forceAt = now => {
          const { source, target, turn, at, used } = hit, other = current = { source, target, turn, at, used, reads: [], cuts: [] };
          [mon.hp, mon.maxhp] = [now, WHOLE];
          withDice(b, prng.clone(), () => { other.amount = ask(); });
          return wasRolled(other) && other.steps && amountsOf(other)?.(1e3)?.[0];
        };
        pacing = true;
        try {
          // No line leaves more of its HP open than a 48th.
          let [low, high] = [-1, 1].map(way => Math.min(WHOLE, Math.max(1, Math.round((hp / maxhp + way / 40) * WHOLE))));
          const askAt = now => unspent([hit.source, hit.target], () => forceAt(now)), [least, most] = [low, high].map(askAt);
          if (!least || !most || least === most) return null;
          while (high - low > 1) { const half = (low + high) >> 1, force = askAt(half); if (force === least) low = half; else if (force === most) high = half; else return null; }
          const at = (low + high) / 2 / WHOLE, under = hp / maxhp < at;
          return { at, under, by: under ? most / least : least / most };
        } finally {
          [mon.hp, mon.maxhp] = [hp, maxhp];
          for (const [state, had] of minds) { for (const key in state) if (!(key in had)) delete state[key]; Object.assign(state, had); }
          if (covered !== undefined) naturals.covered.set(length, covered);
          b.log.length = length;
          [previous, ordinal] = count;
          pacing = false;
          current = hit;
        }
      };
      b.actions.getDamage = function (source, target, ...rest) {
        // Some go past a Substitute (Infiltrator).
        const cover = b.event?.id === 'TryPrimaryHit' ? target?.volatiles?.substitute : null;
        const outer = current, mine = current = { source, target, turn: b.turn, at: b.log.length, hp: target?.hp, max: target?.maxhp,
          behind: cover?.hp, maker: cover?.madeBy, used: rest[0], reads: [], cuts: [], left: [source, target].map(mon => mon && { mon, hp: mon.hp, max: mon.maxhp }) };
        // Some amounts go by the HP the two have and not by a stat (Endeavor).
        const [move] = rest, { damageCallback } = move || {};
        // One that never takes the last HP says nothing of that (False Swipe).
        mine.spares = target && move?.onDamage?.call(b, target.hp, target, source, move) === target.hp - 1;
        mine.hps = undefined; // That read its HP for us.
        // An amount the move has only now was stored up from what its user took (Bide): the last hits that make the sum it kept.
        if (move?.damage > 0 && move.damage !== b.dex.moves.get(move.id).damage) {
          const kept = Object.values(source.volatiles).flatMap(state => Object.values(state)).filter(x => x > 0 && move.damage % x === 0);
          const taken = hits.filter(hit => hit.target === source), n = taken.findLastIndex((_, i) => kept.includes(taken.slice(i).reduce((sum, hit) => sum + hit.amount, 0)));
          if (n >= 0) Object.assign(mine, { returns: taken.at(-1), before: taken.slice(n, -1) });
        }
        if (damageCallback) {
          mine.from = { mon: source, hp: source.hp, max: source.maxhp };
          // Some give back what their user has just taken, however often over, also to the one that came in for its attacker (Counter).
          if (/\.damage\b/.test(String(damageCallback))) mine.returns = hits.findLast(x => x.turn === b.turn && x.target === source && (x.source === target || x.source.side === target?.side && !x.source.isActive));
          move.damageCallback = function (...args) {
            asked = new Set();
            const { random } = b, drawn = [];
            b.random = function (...range) {
              drawn.push([range[0], range[1], b.log.length]);
              return random.apply(this, range);
            };
            try {
              const amount = damageCallback.apply(this, args), [[from, to, at] = []] = drawn;
              // One that draws its own amount can have taken any of them (Psywave).
              if (drawn.length === 1 && to !== undefined) {
                mine.draw = { at, from, to };
                mine.faces = Array.from({ length: to - from }, (_, k) => {
                  b.random = () => from + k;
                  return b.clampIntRange(damageCallback.apply(this, args), 1);
                });
              }
              return amount;
            } finally { b.random = random; mine.asked = asked; asked = null; }
          };
        }
        try {
          const prng = b.prng.clone(), taken = getDamage.call(this, source, target, ...rest);
          if (!damageCallback && !move?.basePowerCallback && wasRolled(mine)) mine.turns = mine.left.map(x => (x && mine.hps?.has(x.mon) && x.mon.hp ? turnOf(x.mon, mine, prng, () => getDamage.call(this, source, target, ...rest)) : null));
          const amount = mine.behind && naturals.covered?.get(b.log.length) || taken;
          // A damage callback can return a fraction. Match the integer
          // Showdown passes to the Damage event, even without a draw.
          if (typeof amount === 'number' && (amount > 0 || damageCallback)) hits.push(Object.assign(mine, { amount: b.clampIntRange(amount, 1), ...(amount !== taken && { took: taken }), waits: Boolean(move?.flags?.futuremove) && mine.reads.length > 0, drain: move?.drain, recoil: move?.recoil }));
          return taken;
        } finally {
          current = outer;
          if (damageCallback) move.damageCallback = damageCallback;
        }
      };
      // Whether a move reaches its target at all can go by the HP the two have (Endeavor). To ask
      // for a type reads the HP of everyone as well, to see who is still up (Leech Seed): only
      // where more for the one or for the other makes a difference are the two compared.
      const { singleEvent } = b;
      b.singleEvent = function (event, effect, state, target, source, ...rest) {
        const ask = () => singleEvent.call(this, event, effect, state, target, source, ...rest);
        if (event === 'Hit' && effect?.onHit && target?.storedStats && source?.storedStats && target !== source) {
          const both = [target, source], had = both.map(mon => ({ ...mon.storedStats })), gives = ask();
          both.forEach((mon, k) => { for (const stat in had[k]) if (mon.storedStats[stat] !== had[k][stat]) mixed.set(mon, { ...mixed.get(mon), [stat]: mixOf(effect, both, had, k, stat) }); });
          return gives;
        }
        // An earlier Try can refuse the move before TryImmunity
        // gets to compare those same HPs. It names the user first.
        const early = event === 'Try' && effect?.onTry && effect.onTryImmunity;
        if (!early && event !== 'TryImmunity' || !target?.maxhp || !source?.maxhp) return ask();
        const outer = asked, at = this.log.length, mine = asked = new Set();
        try { return ask(); } finally {
          asked = null;
          // Only repeat the immunity test. Try itself can print a failure.
          const compare = () => (early ? naturals.singleEvent.call(this, 'TryImmunity', effect, {}, source, target, effect) : naturals.singleEvent.call(this, event, effect, state, target, source, ...rest));
          const { prng } = this, hps = [target.hp, source.hp], [more, less] = mine.has(target) && mine.has(source) &&
            (!early || this.log[at]?.startsWith('|-fail|')) ? [[2, 1], [1, 2]].map(([one, other]) => {
            [target.hp, source.hp] = [one, other];
            try { return withDice(this, prng.clone(), compare); } finally { [target.hp, source.hp] = hps; }
          }) : [];
          asked = outer;
          if (more !== less) {
            if (early) [target, source] = [source, target];
            weighed.push({ turn: this.turn, at, target, source, hp: target.hp, max: target.maxhp, left: source.hp, of: source.maxhp });
          }
        }
      };
      // Actions, and effects on the whole field, that only the Speeds of two Pokemon put in
      // order. Under Trick Room the slower one goes first.
      const { speedSort, runAction } = b, acted = new WeakSet();
      b.runAction = function (action) {
        acted.add(action);
        return runAction.call(this, action);
      };
      let pacing = false, top;
      // The largest Speed that still counts as slower than one more would be, asked of Showdown: past it, the slower
      // going first, a Speed comes round to the top and goes before all others.
      const topFor = mon => {
        const at = spe => mon.getActionSpeed.call(Object.create(mon, { getStat: { value: () => spe } }));
        if (top === undefined) for (top = 0; top < 1e4 && at(top + 1) < at(top);) top++;
        return top;
      };
      b.speedSort = function (list, ...by) {
        speedSort.call(this, list, ...by);
        // What a Speed goes by can be sorted itself.
        if (pacing) return;
        const paceOf = entry => {
          const { pokemon, effectHolder, speed } = entry, mon = pokemon || effectHolder || entry, ask = speeds.get(mon);
          if (!ask) return;
          // Two effects on one Speed are asked in an order Showdown can draw: neither question may take a die of the play.
          pacing = true;
          let own, now;
          try { [own, now] = withDice(this, this.prng.clone(), () => [ask(), mon === entry ? mon.getActionSpeed() : speed]); } finally { pacing = false; }
          // Where they are sorted themselves it can be by a Speed they had before.
          if (speed !== now) return;
          // Those that come in together are told apart by fractions of a Speed.
          return { mon, own, speed, who: mon.fullname, turned: Math.abs(own - speed) >= 1, stat: mon.storedStats.spe, from: whose(mon) };
        };
        // A Speed can be that of somebody else by now (Transform, Speed Swap). One that is nobody's here says nothing.
        const given = mon => this.spreadModify(mon.species.baseStats, modelOf(mon).set).spe;
        const whose = mon => {
          const { spe } = mon.storedStats, mix = mixed.get(mon)?.spe;
          // Of a swap it is known whose it was, wherever that one is by now.
          const own = mix?.value === spe && mix.reads[mix.gives([1, 2]) - 1];
          if (own?.slot) return { slot: own.slot, species: own.species };
          const from = given(mon) === spe ? mon : this.getAllActive().find(x => x !== mon && !x.transformed && given(x) === spe);
          return from && { slot: modelOf(from).slot, species: from.species.name };
        };
        const pairOf = (first, second) => {
          if ((first.order || 0) !== (second.order || 0) || (first.priority || 0) !== (second.priority || 0)) return;
          const [one, other] = [first, second].map(paceOf);
          if (!one?.from || !other?.from || one.mon === other.mon || one.turned !== other.turned) return;
          // Of two as fast as one another Showdown can still say who comes first, but a draw does where they came in together,
          // and nothing where the one showed only what else its holder has.
          const firm = [first, second].every(x => Number.isInteger(x.speed) && !naturals.beside.has(x)) && this.comparePriority({ ...first, speed: 1 }, { ...second, speed: 1 }) > 0;
          return { turn: this.turn, at: this.log.length, firm, top: one.turned ? topFor(one.mon) : Infinity, pair: (one.turned ? [other, one] : [one, other]).map(({ own, stat, who, from }) =>
            ({ who, by: own / stat, value: stat, ...from })) };
        };
        // Two that both have yet to act are put in order again, a tie by another draw: only the last of those shows, which
        // more than their Speed can decide by then (Prankster on a Mega Evolution, an Encore that changes the move).
        if (list[0]?.choice) for (const entry of sorted) if (entry.turn === this.turn && entry.acts[0].choice && !entry.acts.some(action => acted.has(action))) entry.redone = true;
        // Only what the replay shows of an order says anything. The next can be sorted once
        // more after the first has acted, which that one still came before as it was.
        for (const second of list) for (const first of naturals.after.get(second) || []) {
          const found = pairOf(first, second);
          if (found) sorted.push(Object.assign(found, { acts: [first, second] }));
        }
        // Two in the battle that nothing tells apart come in an order drawn for them, whether or not the replay shows it.
        const active = entry => (entry.pokemon || entry.effectHolder || entry).isActive;
        for (let i = 1; i < list.length; i++) {
          const found = active(list[i - 1]) && active(list[i]) && !(by[0] || this.comparePriority)(list[i - 1], list[i]) && pairOf(list[i - 1], list[i]);
          if (found) sorted.push(Object.assign(found, { acts: [list[i - 1], list[i]], drawn: true }));
        }
      };
      // What an effect deals or heals, before it is cut to a whole number. Some take a share
      // that was cut already a number of times (Toxic).
      const { clampIntRange } = b, { applyRecoilDamage } = b.actions;
      let clamped = null, pays = null;
      // A move's cost that goes by its user's maximum is cut before it is asked for (Struggle): ask for it again.
      b.actions.applyRecoilDamage = function (dealt, move, mon) {
        const idle = () => {}, quiet = Object.create(this, { battle: { value: Object.assign(Object.create(b), { damage: idle, directDamage: idle, runEvent: idle }) } });
        pays = move.recoil ? null : max => -applyRecoilDamage.call(quiet, dealt, move, Object.create(mon, { maxhp: { value: max }, baseMaxhp: { value: max } }));
        try { return applyRecoilDamage.call(this, dealt, move, mon); } finally { pays = null; }
      };
      b.clampIntRange = function (amount, ...range) {
        const got = clampIntRange.call(this, amount, ...range);
        clamped = { amount, got, at: this.log.length, event: this.event };
        return got;
      };
      for (const by of ['damage', 'heal', 'directDamage']) {
        const inner = b[by];
        b[by] = function (amount, target = this.event?.target, ...args) {
          const outer = portion, same = clamped?.event === this.event && clamped.at === this.log.length && clamped.got > 0, times = same ? amount / clamped.got : 0;
          // A direct cost may still carry the fractional part that
          // distinguishes its share from a simpler one at another maximum.
          portion = !target?.maxhp ? null : by === 'directDamage' ?
            { share: amount / target.maxhp, fractional: !Number.isInteger(amount) } :
            times && Number.isInteger(times) ? { share: clamped.amount / target.maxhp, times } : { share: amount / target.maxhp, times: 1 };
          // An effect that names its amount, or asks for no maximum now or when it began (Wish), does the same under any (Oran Berry).
          const own = this.effect?.[`on${this.event?.id}`], text = typeof own === 'function' ? String(own) : '', flat = text && (!/maxhp|effectState/i.test(text) || /\.(?:heal|damage)\(\d+\)/i.test(text));
          if (portion) Object.assign(portion, { whole: Number.isInteger(same ? clamped.amount : amount), cut: Math[/Math\.(round|ceil)\(/.exec(text)?.[1]], costs: Boolean(pays), pays: flat ? () => (by === 'heal' ? amount : -amount) : pays });
          clamped = null;
          if (by === 'heal' && portion && offered && offered.event === this.event && target === this.event.target &&
              offered.at === this.log.length && offered.made === amount) portion.offer = offered.apply;
          offered = null;
          // Some give back a share of all that a move dealt, including hits on multiple targets.
          const { totalDamage } = this.activeMove || {}, dealt = totalDamage > 0 && amount > 0 ? hits.filter(x => x.used === this.activeMove && !x.behind) : [];
          if (portion && by === 'heal' && dealt.length && dealt[0].source === target && Object.values(this.effect || {}).some(fn => typeof fn === 'function' && /\.totalDamage\b/.test(String(fn)))) {
            if (dealt.length === 1) portion.dealt = [1, totalDamage / amount];
            else portion.sum = { dealt, totalDamage, share: amount / totalDamage };
          }
          // Others cost the attacker as much as their holder had left (Innards Out).
          if (flat && by === 'damage' && this.event.id === 'DamagingHit' && !this.event.target.hp && hits.at(-1)?.target === this.event.target && hits.at(-1).hp === amount) portion.dealt = [1, 1];
          try { return inner.call(this, amount, target, ...args); } finally { portion = outer; }
        };
      }
      // A confused one hits itself, by its own Attack over its own Defense.
      b.actions.getConfusionDamage = function (mon, ...args) {
        const outer = current, mine = current = { target: mon, turn: b.turn, at: b.log.length, hp: mon.hp, max: mon.maxhp, reads: [], cuts: [], own: true };
        try {
          const amount = getConfusionDamage.call(this, mon, ...args);
          hits.push(Object.assign(mine, { amount }));
          return amount;
        } finally { current = outer; }
      };
      // Who is still up is asked for every event, which says nothing of what a hit goes by.
      for (const side of b.sides) {
        const { allies } = side;
        side.allies = function (...args) { const mine = current; current = null; try { return allies.apply(this, args); } finally { current = mine; } };
      }
      for (const mon of b.getAllPokemon()) {
        const slot = slots.find(x => mon.set === b.sides[x.s].team[x.i]);
        if (slot) owners.set(mon, slot);
        const { transformInto, calculateStat, getStat, addVolatile } = mon;
        // Another can have made the Substitute it stands behind (Shed Tail).
        mon.addVolatile = function (...args) {
          const added = addVolatile.apply(this, args), made = this.volatiles.substitute;
          if (made) made.madeBy ??= { who: `${this.side.id} ${this.name}`, max: this.maxhp, initial: made.hp };
          return added;
        };
        speeds.set(mon, () => getStat.call(mon, 'spe', false, false));
        // Something can ask for the nature itself (which taste it dislikes).
        const { getNature } = mon;
        mon.getNature = function () { if (slot) tasted.set(`${slot.side}${slot.i}|${b.turn}`, { slot, turn: b.turn }); return getNature.call(this); };
        let { hp } = mon;
        // What a move's power takes from the IVs alone (Hidden Power through Gen 5), or from the happiness.
        let { hpPower, happiness } = mon;
        Object.defineProperty(mon, 'happiness', { configurable: true, enumerable: true, set(value) { happiness = value; }, get() { if (current) current.fond = mon; return happiness; } });
        Object.defineProperty(mon, 'hpPower', { configurable: true, enumerable: true, set(value) { hpPower = value; }, get() { if (current) current.tuned = mon; return hpPower; } });
        Object.defineProperty(mon, 'hp', { configurable: true, enumerable: true, set(value) { hp = value; }, get() { asked?.add(mon); if (current) (current.hps ??= new Set()).add(mon); return hp; } });
        // The whole of a heal, before it is cut at the maximum.
        const { heal, damage } = mon;
        // A move can read a stat to heal (Strength Sap). Keep that
        // read even when the TryHeal callback deals the amount instead.
        const rememberHeal = (amount, reversed = false, source) => {
          const boost = raised?.made === amount ? raised : null;
          const by = !current && read?.move === b.activeMove && read?.value === (boost?.value ?? amount) ? read : null;
          // A TryHeal callback can turn a transfer into damage. Its
          // source still supplies the amount, even on a knockout.
          if (!reversed || by || source?.side) healed.set(b.log.length, { amount, by, raised: boost, dealt: portion?.dealt, sum: portion?.sum,
            reversed, source: source?.side && `${source.side.id} ${source.name}` });
          raised = null;
        };
        mon.damage = function (...args) {
          if (b.event?.id === 'TryHeal' && b.event.target === this) {
            if (b.event.effect?.id === 'drain') reversedDrains.add(b.log.length);
            else if (!b.activeMove || b.event.effect?.id === b.activeMove.id) rememberHeal(args[0], true, b.event.source);
          }
          portions.set(b.log.length, portion);
          return damage.apply(this, args);
        };
        mon.heal = function (amount, ...args) {
          portions.set(b.log.length, portion || { share: amount / this.maxhp, times: 1 });
          rested.set(this, { amount, portion: portions.get(b.log.length) });
          const [source, effect] = args;
          rememberHeal(amount, false, source);
          if (effect?.heal && effect === b.activeMove) healed.get(b.log.length).fraction = effect.heal;
          return heal.call(this, amount, ...args);
        };
        mon.transformInto = function (other, ...args) {
          const from = modelOf(other);
          const done = transformInto.call(this, other, ...args);
          if (done) copied.set(mon, from);
          return done;
        };
        mon.getStat = function (stat, ...args) {
          const value = getStat.call(this, stat, ...args);
          if (stat === 'spe' && current?.used?.basePowerCallback) {
            (current.pace ??= new Map()).set(this, { slot: modelOf(mon).slot, stat, value: this.storedStats[stat], speed: value, species: this.species.name });
          }
          // A later effect can rewrite the stat or end a transformation
          // before we read the log. Capture the input with its owner now.
          if (!current && b.activeMove) {
            const owner = modelOf(mon).slot;
            const raises = owner && { slot: owner, stat, value: this.storedStats[stat], species: this.species.name };
            read = { move: b.activeMove, value, raises };
          }
          if (!current && b.event && b.effect?.id) {
            const key = `${b.log.length} ${b.event.id} ${b.effect.id}`;
            if (!compared.has(key)) compared.set(key, { turn: b.turn, at: b.log.length, event: b.event.id, read: [] });
            const stats = compared.get(key).read;
            if (b.event.id === 'ModifyMove' && b.effect === b.activeMove && stats.some(x => x.slot !== slot)) {
              choices.set(b.activeMove, { move: b.activeMove, level: b.event.target.level, user: modelOf(b.event.target).slot, reads: stats, turn: b.turn, at: b.log.length });
            }
            stats.push({ slot: modelOf(mon).slot, stat, value,
              by: value / this.storedStats[stat], species: this.species.name });
          }
          return value;
        };
        mon.calculateStat = function (stat, ...args) {
          const asker = current, input = { stat };
          const value = readCalculation(this, calculateStat, input, args);
          if (asker) {
            stat = input.stat;
            // A stored stat written by an earlier effect need not be
            // the holder's investment. Keep the observed input for a
            // trial rather than replacing it on an unrelated HP edit.
            const stored = this.storedStats[stat], { slot, set } = modelOf(mon), its = b.spreadModify(this.species.baseStats, set);
            // It can be another stat of its own (Power Trick).
            if (its[stat] !== stored) stat = STAT_IDS.find(s => s !== 'hp' && its[s] === stored) || stat;
            const owner = stored === its[stat] ? slot : null, mix = owner === null && mixed.get(this)?.[stat];
            asker.reads.push({ slot: owner, written: owner === null ? slot : undefined, ...mix?.value === stored && { mix }, stat, value: stored, species: this.species.name,
              made: [{ value, made: value, apply: x => x }] });
          }
          return value;
        };
      }
    };
    for (const command of trial.built.inputLog) {
      await stream.write(command);
      const { battle } = stream;
      if (battle?.turn > lastTurn) break;
      if (!battle || hooked) continue;
      hooked = true;
      beforeStart(battle, () => hook(battle));
    }
    const raw = stream.battle.log, found = [], lines = [], starts = new Map([[0, 0]]);
    // One in disguise by its own name, as in the observed turns, whether or not it was found out.
    const log = !entered.some(({ as, name }) => as !== name) ? raw : raw.map((line, i) => line.replace(/\b(p[12])([a-d]): ([^|]+)/g, (ident, side, place, as) => {
      // The one it is disguised as can stand beside it.
      const all = entered.filter(x => x.at <= i && x.side === side && x.as === as), is = all.findLast(x => x.place === place) || all.at(-1);
      return is ? `${side}${place}: ${is.name}` : ident;
    }));
    const shownBy = (turn, i) => battleLines(extractChannelMessages(raw.slice(starts.get(turn), i).join('\n'), [channel])[channel]).length;
    // A server says more about a battle before it starts (|rated|) than the simulator.
    const opened = log.indexOf('|start'), told = (turns[0] || []).indexOf('|start');
    const ahead = opened < 0 || told < 0 ? 0 : told - shownBy(0, opened);
    const indexOf = (turn, i) => shownBy(turn, i) + (turn ? 0 : ahead);
    // Where each printed HP is in the log shown, beside the exact one.
    for (let i = 0, turn = 0; i < log.length; i++) {
      const next = /^\|turn\|(\d+)/.exec(log[i]);
      if (next) starts.set(turn = Number(next[1]), i + 1);
      if (turn > lastTurn) break;
      if (!log[i].startsWith('|split|')) continue;
      const p = log[i + 1].split('|');
      if (!HP_FIELD[p[1]] || !/^p[12]/.test(p[2])) continue;
      let index = indexOf(turn, i);
      // If only the trial held at 1 HP, the ordinary hit in the
      // recording starts where the survival announcements began.
      const count = heldBefore(log, i);
      const held = count && (turns[turn]?.[index - count] === log[i - count] || heldHit(turns[turn] || [], index - count) ? 'both' : 'here');
      if (held === 'here') index -= count;
      // The two lines of a move that sets the HP of both go together.
      if (turn === lastTurn && index > lastIndex && !(index === lastIndex + 1 && p[1] === '-sethp' && lines.at(-1)?.kind === '-sethp' && lines.at(-1).index === lastIndex)) break;
      const line = heldHit(turns[turn] || [], index) || turns[turn]?.[index] || '', shown = line.split('|');
      const [now, max] = tokenOf(log[i + 1]).split('/').map(Number);
      lines.push({ at: i + 1, turn, index, held, kind: p[1], who: `${identSide(p[2])} ${identName(p[2])}`, now, max: max || 0,
        line: shown[1] === p[1] && identSide(shown[2]) === identSide(p[2]) && identName(shown[2]) === identName(p[2]) ? line : '' });
    }
    // Through Gen 4 a delayed hit (Doom Desire) is worked out when the move is used.
    for (const hit of hits) {
      const used = !hit.reads.length && hit.used?.flags?.futuremove && hits.findLast(x =>
        x.turn < hit.turn && x.waits && x.source === hit.source && x.amount === hit.amount);
      if (used) Object.assign(hit, { computed: { turn: used.turn, at: used.at, target: owners.get(used.target) },
        reads: used.reads, raw: used.raw, wide: used.wide, steps: used.steps, cuts: used.cuts, roll: used.roll, rolled: used.rolled, base: used.base, rolledAt: used.rolledAt, ordinal: used.ordinal });
    }
    // Match inside the hit's turn. A later turn's damage can never
    // be the line we want, even when it names the same target.
    const damage = Map.groupBy(lines.filter(l => l.kind === '-damage'), l => l.turn);
    for (const hit of hits) {
      // What a Substitute took is on no line of its holder.
      if (hit.behind) continue;
      const who = `${hit.target.side.id} ${hit.target.name}`;
      const line = damage.get(hit.turn)?.find(x => x.at >= hit.at && x.who === who);
      if (line && hit.spares && hit.amount >= hit.hp) line.held ??= /\|1\/\d/.test(line.line) ? 'both' : 'here';
      // Something else can have changed what the hit took: a Focus Sash, a cap.
      if (line && (naturals.has(line.at - 1) ? -naturals.get(line.at - 1) === hit.amount : line.now === Math.max(0, hit.hp - hit.amount))) line.hit ??= hit;
      else if (line?.held && hit.amount >= hit.hp) line.hit ??= hit;
      // What came of the hit went by the HP that a held trial took.
      if (line?.hit === hit && naturals.has(line.at - 1)) hit.took = hit.hp - line.now;
      // A share of the HP it had is the same share of any other (Super Fang).
      if (line?.hit === hit && !line.held && hit.asked?.size === 1 && hit.asked.has(hit.target)) line.portion = shareStep(hit.hp, -hit.amount);
    }
    for (const line of lines) {
      const { returns, before = [], amount } = line.hit || {}, dealt = returns && !line.held && lines.find(x => x.hit === returns);
      // Some go by what it took and some by what it would have (Counter in Gen 3): a whole number of halves of that.
      const [took, whole] = dealt ? [tookBy, hit => hit.amount].map(of => [returns, ...before].reduce((sum, hit) => sum + of(hit), 0)) : [];
      const of = dealt && ([took, whole].find(x => Math.abs(amount - x * Math.round(2 * amount / x) / 2) < 1) ?? took);
      if (dealt) line.back = { dealt, hit: returns, before, part: amount / of, sign: -1, step: shareStep(of, -amount) };
    }
    // Between two hits a Pokemon gains and loses known shares of its maximum, so
    // every HP printed there narrows the one behind all of them.
    // Asked for later too, when this battle has been cleared away.
    const { format, dex, p1: { team: [{ species }] } } = stream.battle;
    const cutting = kind => halves[kind] ??= cutsIn({ format, dex, species })[kind];
    const latest = new Map(), byTurn = Map.groupBy(hits, hit => hit.turn);
    let previousHit;
    for (const [i, line] of lines.entries()) {
      const last = latest.get(line.who), max = line.max || last?.max, left = naturals.sets?.get(line.at - 1) ?? line.now;
      // What it regained on the way out prints no line. Where the replay shows it full, the trial's heal counts also if it fell short there.
      const { amount: rest = 0, portion: resting } = (left === max || line.now === max) && last?.now < max && rested.get(line.at - 1) || {};
      const enough = rest > 0 && (last.now + Math.trunc(rest) >= max || FULL.test(tokenOf(line.line)));
      const moved = line.moved = naturals.get(line.at - 1) ?? (enough ? Math.trunc(rest) : left - last?.now);
      const shown = line.line && shareOf(tokenOf(line.line), printed);
      line.reversed = reversedDrains.has(line.at - 1);
      const heal = healed.get(line.at - 1);
      if (heal && line.kind === (heal.reversed ? '-damage' : '-heal')) line.healed = heal;
      // A silent heal can instead belong to the holder leaving
      // the field after another Pokemon took contact damage.
      const from = lines[i - 1];
      const gift = from?.kind === '-damage' && heal?.source === from.who &&
        (heal.reversed ? line.kind === '-damage' : line.kind === '-heal' && /\|\[silent\]/.test(log[line.at])) &&
        String(/\[of\] (p[12])[a-d]: ([^|]+)/.exec(log[from.at])?.slice(1).join(' ')) === line.who;
      // When the preceding loss used the last HP, the following
      // gain can be that amount instead of a share of either maximum.
      // Let the earlier rolls on the donor determine it, but only
      // where the simulator handed the heal exactly that loss.
      const lastGift = gift && last && from.turn === line.turn && !from.now && !from.hit && from.last?.now &&
        (line.healed?.raised?.value ?? line.healed?.amount) === from.last.now;
      if (lastGift) line.left = from;
      line.dealt = line.healed ? line.healed.dealt : line.kind === '-damage' && portions.get(line.at - 1)?.dealt;
      // A recoil can cost its user a share of its own maximum instead (Chloroblast).
      const shares = line.reversed || line.dealt || /\[from\] (?:drain|Recoil)/.test(log[line.at]) && !portions.get(line.at - 1)?.costs;
      // A heal cut short in the trial can still be a regular step
      // in the log. Fit the amount offered before Showdown capped it.
      const clipped = line.now === max && heal && line.kind === '-heal' && shown?.[1] < 1;
      // One that the replay filled up gives as much by itself as it would have.
      const filled = enough || heal && line.now === max && line.kind === '-heal' && naturals.has(line.at - 1);
      const apart = !last || lastGift || line.hit || max !== last.max || !line.now || line.now === max && !clipped && !filled ||
        line.kind === '-sethp' || line.healed?.by || line.healed?.sum || shares;
      // A recorded full heal starts a new interval. If the trial fell
      // short, keep its uncapped step for fitting a new maximum without
      // requiring the earlier displays to leave room for all of it.
      const reset = apart || (enough || line.kind === '-heal') && line.line && FULL.test(tokenOf(line.line));
      line.max = max;
      line.stay = reset ? { from: -Infinity, to: Infinity, rows: [], steps: [] } : last.stay;
      const stepOf = (max, by, ...rest) => raisedStep(line.healed?.raised, max, by, ...rest);
      if (!apart) {
        // A move can heal its partner as well as itself. Use the share
        // and rounding of the simulator's move effect on each recipient.
        const fraction = heal?.fraction;
        const direct = line.kind === '-heal' && !/\[from\]/.test(log[line.at]);
        const portion = enough ? resting : portions.get(line.at - 1);
        const exact = fraction ? { share: fraction[0] / fraction[1] } : direct ? portion?.offer : costOf(portion);
        line.stay.steps.push(stepOf(max, clipped ? heal.amount : moved, exact, fraction ? cutting('heal') : direct));
      }
      line.step = line.stay.steps.length;
      line.shift = reset ? 0 : last.shift + moved / max;
      line.last = last;
      // A heal that reached the maximum was cut there.
      line.by = line.healed && line.now === max ? line.healed.amount : moved;
      const cutAt = line.now === max && !line.healed;
      // A drain or a recoil is a share of the hit before it, shown out of the other
      // maximum. Off a knockout it goes by the HP that was left, and off a hit that was
      // held at 1 HP by all but that one. Struggle's, printed in lower case, is a share of
      // its own maximum.
      const own = shares && byTurn.get(line.turn)?.findLast(x => x.at < line.at && `${x.source?.side.id} ${x.source?.name}` === line.who && x.amount > 0);
      const broken = own?.behind && previousHit?.hit !== own && own;
      if (broken && last && line.now) {
        line.cover = broken;
        // A hit on an intact Substitute still has a visible share.
        if (tookBy(broken) < broken.behind) {
          line.shared = { hit: broken, part: Math.abs(line.by) / tookBy(broken), sign: Math.sign(line.by) };
        }
      }
      // No line shows a hit on a Substitute, so the one before it is another's.
      const dealt = shares && !broken && previousHit;
      if (dealt?.turn === line.turn && last && !cutAt) {
        // What finished its user was asked for before it was cut to the HP left.
        const lost = !line.now && portions.get(line.at - 1);
        if (lost) line.by = -Math.round(lost.share * (lost.times || 1) * max);
        // A recoil goes by all that a move dealt, also where it hit more than once (Parental Bond).
        const before = moved < 0 && !line.reversed ? hits.filter(x => x !== dealt.hit && x.used === dealt.hit?.used && x.at < dealt.hit.at) : [];
        if (dealt.now && !dealt.held) line.shared = { dealt, hit: dealt.hit, before, part: Math.abs(line.by) / tookBy(dealt.hit), sign: Math.sign(line.by) };
        else {
          // Several hits of one move took all that there was before the first of them.
          let first = dealt;
          for (const _ of before) first = before.includes(first?.last?.hit) ? first.last : null;
          if (first) [line.left, line.from] = [dealt, first];
        }
      }
      // What Leech Seed takes from one Pokemon is a share of that one's maximum, and
      // the other gains as much. Such a line says how many times the one is the other,
      // read from the HP between two of them.
      if (gift && last && from.now && !cutAt) line.gift = from;
      const giver = wished(log[line.at], stream.battle.dex)?.replace(/^(p\d).: /, '$1 '), lender = giver && latest.get(giver);
      if (lender?.max && last && !cutAt) {
        line.gift = lender;
        line.delayed = true;
      }
      // A drain or recoil on a broken Substitute reads what was left.
      // A previous hit from this attacker can have given it the same
      // displayed recovery under another maximum. Try scaling the hit
      // with that maximum. Replay checks both changes together.
      if (broken && last && tookBy(broken) >= broken.behind && broken.maker?.initial >= broken.behind) {
        const { initial, max: given } = broken.maker;
        const size = shareStep(given, initial), spent = initial - broken.behind;
        const by = moved, [part, of] = (line.reversed || by > 0 ? broken.drain : broken.recoil) || [], { raised, amount } = line.healed || {};
        const earlier = hits.filter(h => h.maker === broken.maker && h.at < broken.at);
        const previous = spent && earlier.some(h => h.source === broken.source && tookBy(h) === spent);
        // A fresh Substitute leaves its whole size for the first hit.
        // Fit that share just as we do what remains after earlier hits.
        if (part && shown && line.cover) {
          const step = stepOf(broken.behind, Math.abs(line.by), { share: part / of }, true);
          line.remainder = { earlier, size, sharesOf: hp => [step(hp)].flat().map(Math.abs) };
        }
        const left = (max, whole = line.max) => size(max) - (previous ? Math.round(spent * whole / line.max) : spent);
        const share = cut => (max, whole) => Math.max(1, cut(left(max, whole) * part / of));
        const cuts = part ? [Math.ceil, Math.floor, Math.round].map(share).filter(cut => cut(broken.maker.max) === (raised?.value ?? amount ?? -by)) : [];
        if (cuts.length) line.gift = { ...broken.maker, previous,
          amounts: (max, whole) => cuts.map(cut => (raised ? raised.apply(cut(max, whole)) : cut(max, whole))) };
        // Every hit is asked about at once, and what the earlier ones left goes by
        // their rolls: by those of a single one, or else it can be anything.
        if (part && spent && line.remainder && (raised?.value ?? amount ?? -by)) {
          const { sharesOf } = line.remainder, [one, more] = earlier, rolls = !more && wasRolled(one) && rollsOf(one);
          const left = max => [...new Set(Array.from({ length: Math.max(1, size(max) - earlier.length) }, (_, i) => sharesOf(i + 1)).flat())];
          line.gift = { ...broken.maker, most: Math.max(...left(given)), amounts: left };
          // What that one gave its user went by the same roll.
          if (rolls) Object.assign(line.gift, { beside: lines.find(x => x.cover === one), reads: one.reads, amounts: (max, whole, times, stats, rest) => rolls(times, stats, rest)
            .map(x => (x < size(max) ? sharesOf(size(max) - x) : [-Infinity])) });
        }
      }
      // A drain or recoil off what was left of the Substitute can instead
      // tell us how much an earlier hit took, even when that hit printed no HP.
      if (broken?.maker && tookBy(broken) >= broken.behind && shown && last?.shown && line.now && line.now !== max) {
        const earlier = hits.findLast(x => x.at < broken.at && x.maker === broken.maker && x.behind - tookBy(x) === broken.behind);
        const gained = line.by > 0, [part, of] = (gained ? broken.drain : broken.recoil) || [];
        if (earlier && part && !(gained && FULL.test(tokenOf(line.line)))) {
          const step = raisedStep(line.healed?.raised, broken.behind, Math.abs(line.by), { share: part / of }, true);
          const [a, b] = gained ? [last.shown, shown] : [shown, last.shown];
          const from = Math.ceil(b[0] * max - 1e-6) - Math.floor(a[1] * max + 1e-6);
          const to = Math.floor(b[1] * max + 1e-6) - Math.ceil(a[0] * max - 1e-6);
          const fits = [];
          for (let left = 1; left < earlier.behind; left++) {
            const amount = [step(left)].flat();
            if (amount.some(x => x >= from && x <= to)) fits.push(earlier.behind - left);
          }
          // Keep the paired maxima when the same attacker can scale
          // the earlier hit too. Otherwise prefer the earlier hit unless
          // the Substitute changed hands.
          if (fits.length && !line.gift?.previous && !line.gift?.most && broken.maker.who === `${broken.target.side.id} ${broken.target.name}`) delete line.gift;
          // Where those rolls are asked about themselves, it is for them to say under which maxima that holds.
          if (fits.length && !line.gift?.most) earlier.spent = { turn: line.turn, index: line.index, gained, leaves: true,
            takes: [Math.min(...fits) / earlier.max, Math.max(...fits) / earlier.max] };
        }
      }
      // That is no share of its own maximum, but one of whatever maximum the giver can have.
      if (line.gift && !apart) {
        const [mon, slot] = [...owners].find(([mon]) => `${mon.side.id} ${mon.name}` === line.gift.who) || [];
        const by = stepOf(line.gift.max, moved);
        const room = !mon || slot.pinned || slot.max ? 0 : Math.ceil(0.63 * mon.level);
        line.stay.steps[line.step - 1] = () => {
          if (!room) return moved;
          const low = by(Math.max(1, line.gift.max - room)), high = by(line.gift.max + room);
          return line.healed?.reversed ? [-Math.abs(high), -Math.abs(low)] : [low, high];
        };
      }
      // What an effect finished off had no more left than it takes. That binds the line before.
      const gone = !line.now && last?.shown && !line.hit && !line.back && !gift && shown?.[1] === 0 && max === last.max && !shares && naturals.get(line.at - 1);
      if (gone) {
        const takes = stepOf(max, gone, costOf(portions.get(line.at - 1))), row = last.stay.rows.at(-1);
        last.most = max => -Math.min(...[takes(max)].flat());
        row.most = last.most;
        for (const { stay, shift } of [last, last.own]) stay.to = Math.max(stay.from, Math.min(stay.to, (last.most(max) + 1) / max - shift));
      }
      const cut = reset || line.gift;
      line.own = cut ? { stay: { from: -Infinity, to: Infinity }, shift: 0 } : { stay: last.own.stay, shift: last.own.shift + moved / max };
      if (shown) {
        // A hit that takes a part of what is there (Super Fang) leaves what that says of each HP before it.
        const after = line.portion && last?.max === max && (max => wholes(last, max)?.map(hp => hp + line.portion(hp)));
        line.stay.rows.push({ shown, step: line.step, held: line.held === 'both' && line.now === 1, after });
        for (const { stay, shift } of [line, line.own]) {
          const from = Math.max(stay.from, shown[0] - shift), to = Math.min(stay.to, shown[1] - shift);
          // No HP prints all of them under this maximum.
          if (from <= to) Object.assign(stay, { from, to });
        }
        line.shown = line.own.shown = shown;
      }
      if (line.hit) previousHit = line;
      latest.set(line.who, line);
    }
    const behind = ({ stay, shift, shown }) => {
      const share = [stay.from + shift, stay.to + shift];
      return share.every(Number.isFinite) && (!shown || share[0] <= shown[1] && share[1] >= shown[0]) ? share : shown;
    };
    // The least and the most HP it can have had there under a maximum, in whole numbers.
    // Nothing where none prints every line up to the next hit.
    const wholes = ({ stay: { rows, steps }, step, shown, now }, max) => {
      if (shown ? !shown[1] : !now) return [0, 0];
      const sums = [[0, 0]];
      for (const step of steps) {
        const by = step(max), [low, high] = Array.isArray(by) ? by : [by, by], last = sums.at(-1);
        sums.push([last[0] + low, last[1] + high]);
      }
      let [least, most] = [1, max];
      for (const { shown: [from, to], step: at, held, most: left, after } of rows) {
        const [low, high] = [0, 1].map(k => sums[step][k] - sums[at][k]).sort((a, b) => a - b), only = !to ? [0, 0] : after ? after(max) : [1, max];
        if (!only) return null;
        least = Math.max(least, (held ? 1 : Math.max(only[0], Math.ceil(from * max - 1e-6))) + low);
        most = Math.min(most, (held ? 1 : Math.min(only[1], Math.floor(to * max + 1e-6), left?.(max) ?? Infinity)) + high);
      }
      return least <= most ? [least, most] : null;
    };
    const holders = new Map([...owners].map(([mon, slot]) => [`${mon.side.id} ${mon.name}`, slot]));
    // Half of an even hit is the same however a half is cut. Another drain or recoil says how
    // it is, also one of another trial.
    const partOf = (line, hit, gained) => line.dealt || (line.reversed || gained ? hit.drain : hit.recoil);
    const cutsOf = (line, sign) => (line.dealt ? CUTS.slice(0, 1) : cutting(line.reversed ? 1 : sign));
    for (const { by, healed, dealt, shared, left, from = left, reversed, now } of lines) {
      if (!now) continue;
      const hit = (shared || from)?.hit, sign = reversed ? 1 : Math.sign(by), [part, of] = hit && (sign > 0 ? hit.drain : hit.recoil) || [], whole = shared ? tookBy(hit) : hit?.hp - left?.now;
      if (!part || dealt || !(whole > 0)) continue;
      const size = healed?.raised?.value ?? Math.abs(by), fit = cutting(sign).filter(cut => Math.max(1, cut(whole * part / of)) === size);
      if (fit.length) halves[sign] = fit;
    }
    // Whose HP a hit went by where that is the HP of both (Endeavor).
    const asksOf = ({ asked, source, target }) => (asked?.has(target) && asked.has(source) ? [source, target].map(mon => owners.get(mon)).filter(Boolean) : []);
    // The replay leaves more than one HP for a power that goes by it (Eruption). The move's own
    // callback says how many times this power another HP out of another maximum gives.
    const flexOf = hit => {
      const { used, hps, left, turns } = hit, own = [0, 1].find(k => used?.basePowerCallback && hps?.has(left[k].mon));
      return own === undefined ? [0, 1].map(k => turns?.[k] && flexBy(hit, k, turns[k])).find(Boolean) || null : flexBy(hit, own);
    };
    const flexBy = ({ used, left, at }, k, turn) => {
      const { mon, hp, max } = left[k], who = `${mon.side.id} ${mon.name}`, shown = lines.findLast(x => x.at <= at && x.who === who)?.shown;
      const powerAt = (hp, maxhp) => { const read = { hp, maxhp }; return Math.max(1, Math.floor(used.basePowerCallback.call({ debug() {} }, k ? {} : read, k ? read : {}, used))); };
      try {
        const own = turn || powerAt(hp, max), times = (hp, max) => (turn ? hp / max < turn.at === turn.under ? 1 : turn.by : powerAt(hp, max) / own), [from, to] = shown || [];
        const every = shown && new Set([hp, Math.max(1, from * max), to * max, ...Array.from({ length: max }, (_, i) => i + 1).filter(x => x >= from * max && x <= to * max)].map(hp => times(hp, max)));
        return every?.size > 1 && [...every].every(Number.isFinite) ? { who, slot: holders.get(who), max, body: mon.species.name, times, every: [...every] } : null;
      } catch { return null; }
    };
    // What a move's own callback makes of the HP its user has, where that is all it goes by.
    const givesOf = ({ used, amount }, { hp, max }) => {
      const gives = hp => used.damageCallback.call({ debug() {} }, { hp, maxhp: max, faint() {} }, {});
      try { return gives(hp) === amount && gives(1) !== amount ? gives : null; } catch { return null; }
    };
    const intact = new Map();
    for (const line of lines) {
      const { last, turn, index, back } = line, shared = back || !line.hit && line.shared;
      const hit = shared?.hit || line.hit, was = hit && last && behind(last), is = hit && line.held === 'both' ? [0, 0] : hit && behind(line);
      if (!was || !is) continue;
      const [raises, against] = hit.reads;
      if (shared) {
        const [from, to] = shared.sign > 0 ? [is[0] - was[1], is[1] - was[0]] : [was[0] - is[1], was[1] - is[0]];
        const { dealt } = shared, share = partOf(line, hit, shared.sign > 0), full = shared.sign > 0 ? FULL.test(tokenOf(line.line)) : is[1] === 0;
        const first = (shared.before || []).filter(x => x.target === hit.target && !x.behind), total = first.reduce((sum, x) => sum + tookBy(x), tookBy(hit));
        const change = back?.step || raisedStep(line.healed?.raised, total, line.by, share && { share: share[0] / share[1], times: 1 }, cutsOf(line, shared.sign));
        const step = line.part = !dealt && line.cover ? amount => amount < hit.behind ? change(amount) : [] : change;
        const amounts = wasRolled(hit) && (first.length ? withEach(hit, first, x => [step(x)].flat().map(Math.abs)) : amountsOf(hit, x => [step(x)].flat().map(Math.abs)));
        // Hits before this one that are in the sum gave their part of it, each with a roll of its own.
        const rest = [1, low].map(by => first.reduce((sum, x) => sum + (x.roll ? x.amount / x.roll * by : x.amount), 0) * shared.part / line.max);
        found.push({ key: `${turn}|${index}`, turn, index, target: holders.get(line.who), max: line.max, raises, against, paced: pacedBy(hit),
          top: hit.amount * shared.part / (hit.roll || 1), low: hit.roll ? low : 1, takes: [Math.max(0, from - 1 / line.max - rest[0]), full ? Infinity : to + 1 / line.max - rest[1]],
          ...(amounts && { exact: { of: dealt && `${dealt.turn}|${dealt.index}`, room: max => {
            const was = wholes(last, max), is = wholes(line, max);
            return was && is && (shared.sign > 0 ? [is[0] - was[1], full ? Infinity : is[1] - was[0]] : [was[0] - is[1], full ? Infinity : was[1] - is[0]]);
          }, amounts } }) });
        if (!dealt) {
          const { exact } = found.at(-1);
          if (exact && hit.maker?.initial === hit.behind) intact.set(hit, { line, exact, change });
          continue;
        }
        // One that left its target with the user's HP dealt what those two were apart, whatever it did to others.
        if (dealt.equal?.who === line.who) line.ofRest = { key: `${dealt.turn}|${dealt.index}`, who: dealt.who, left: last === dealt.equal ? 'own' : 'its', sharesOf: x => x > 0 ? [change(x)].flat().map(Math.abs) : [] };
        // It is a share of the same roll the hit had, so whatever that one was, the
        // two lines say how many times the one maximum is the other. Under another
        // maximum each can have had a whole number more or less.
        const [had, left] = [dealt.last, dealt].map(x => x && behind(x)), one = 1 / hit.max;
        if (!first.length && had && left && had[1] > left[0]) {
          const most = had[1] - left[0] + one;
          found.push({ key: `${turn}|${index}|share`, turn, index, target: holders.get(line.who), max: line.max,
            given: { slot: owners.get(hit.target), value: hit.max }, top: most * hit.max * shared.part,
            low: Math.max(0, had[0] - left[1] - one) / most, takes: [from - 1 / line.max, full ? Infinity : to + 1 / line.max] });
        }
        continue;
      }
      const own = hit.asked?.has(hit.target), other = hit.asked?.has(hit.from.mon) && hit.from;
      // A share of the HP it has is the same share of any maximum (Super Fang), and so is all of it.
      if (own && !other || hit.used?.ohko) continue;
      if (other) {
        const user = `${other.mon.side.id} ${other.mon.name}`, seen = lines.slice(0, lines.indexOf(line)).findLast(x => x.who === user);
        // When the hit read both HPs and left exactly the user's, fit
        // that whole number on both histories. An earlier roll on the
        // user can change it without changing any of the user's displays.
        let exact;
        if (own && seen?.shown && line.shown && !line.held && seen.who !== line.who &&
            seen.max === other.max && seen.now === other.hp && (last ? last.now + line.moved : line.now) === other.hp) {
          line.equal = seen;
          // A full bar needs no roll in the ratio fit. Keep the
          // projection for other recipients of that same HP total.
          if (!seen.held) line.copy = { leftBy: `${seen.turn}|${seen.index}`, full: seen.last?.shown?.[0] === 1,
            room: max => wholes(line, max), amounts: times => {
            const range = wholes(seen, Math.round(other.max * times));
            return range ? [Array.from({ length: range[1] - range[0] + 1 }, (_, i) => range[0] + i)] : [];
          } };
          if (seen.shown[0] < 1) exact = line.copy;
        }
        // What it takes is all its user had left (Final Gambit): every whole number that the line before shows for that one.
        const gives = !own && givesOf(hit, other);
        if (gives && seen?.shown && last && !line.held && seen.max === other.max && seen.now === other.hp) {
          line.goes = { who: seen.who, gives };
          line.ofRest = { key: `${seen.turn}|${seen.index}`, who: seen.who, left: 'whole', sharesOf: hp => [gives(hp)] };
          exact = { room: max => {
            const before = wholes(last, max), after = wholes(line, max);
            return before && after && [before[0] - after[1], is[1] ? before[1] - after[0] : Infinity];
          }, amounts: times => {
            const range = wholes(seen, Math.round(other.max * times));
            return range ? [Array.from({ length: range[1] - range[0] + 1 }, (_, i) => gives(range[0] + i))] : [];
          } };
        }
        const had = own && exact ? seen.shown : seen && behind(seen) || [other.hp / other.max, other.hp / other.max];
        // What it takes, or what it leaves where both are asked for, is the user's HP.
        found.push({ key: `${turn}|${index}`, turn, index, target: owners.get(hit.target), max: hit.max, leaves: Boolean(own), exact,
          given: { slot: owners.get(other.mon), value: other.max }, top: had[1] * other.max, low: had[0] / had[1],
          // The user's HP is a whole number already, so nothing is cut here.
          takes: own && exact ? line.shown : own ? [is[0] - 1e-6, is[1] + 1e-6] : [was[0] - is[1] - 1e-6, is[1] === 0 ? Infinity : was[1] - is[0] + 1e-6] });
        continue;
      }
      const flex = hit.flex = flexOf(hit);
      // Nothing can be scaled up from a number that was cut down to none.
      if (flex && !rollsOf(hit)) continue;
      const spans = flex && rollsOf(hit)(1).flat();
      found.push({ key: `${turn}|${index}`, turn, index, at: hit.at, computed: hit.computed,
        source: owners.get(hit.source), target: owners.get(hit.target), max: hit.max,
        // The trial needed a survival effect. In the replay the
        // target lived through that same hit without one.
        held: line.held === 'here' && is[1] > 0,
        asks: asksOf(hit), minds: [...hit.hps || []].map(mon => owners.get(mon)).filter(Boolean), tuned: hit.tuned === hit.source, fond: hit.fond === hit.source && hit.used, powered: hit.used?.isZ && hit.used, raises, against, paced: pacedBy(hit), top: spans ? Math.max(...spans) : hit.faces ? Math.max(...hit.faces) : hit.amount / (hit.roll || 1),
        low: spans ? Math.min(...spans) / Math.max(...spans) : hit.faces ? Math.min(...hit.faces) / Math.max(...hit.faces) : hit.roll ? low : 1, flex,
        // A knockout only says that the hit took no less than was left. Showdown
        // cuts to whole numbers after the roll as well.
        takes: [was[0] - is[1] - 1 / hit.max, is[1] === 0 ? Infinity : was[1] - is[0] + 1 / hit.max],
        // One that reads no stat and rolls no die takes the same from anyone (Seismic Toss).
        ...(line.hit && (flex || wasRolled(hit) || !raises && !against && !hit.roll) && { exact: { room: max => {
          const before = wholes(last, max);
          // Where only the replay shows a knockout, a whole roll
          // still has to take at least the last whole HP shown.
          if (!is[1]) return before && [before[0], Infinity];
          const after = wholes(line, max);
          return before && after && [before[0] - after[1], before[1] - after[0]];
        }, amounts: flex || hit.roll ? rollsOf(hit) : () => hit.faces || [hit.amount], ...flex && { alone: hit.exactly = amountsOf(hit) } } }) });
    }
    const changeRange = gained => (was, is) => gained ?
      [is[0] - was[1], is[1] - was[0]] : [was[0] - is[1], was[1] - is[0]];
    // Off a knockout, a drain is a share of the HP that was left, which any roll
    // of the hits before can have changed. It says how many times the one maximum is
    // the other.
    for (const line of lines) {
      const { last, left, from: first = left, turn, index } = line, fallen = first?.last;
      const [was, is, had] = [last, line, fallen].map(x => x && behind(x));
      if (!was || !is || !had) continue;
      const before = first.hit?.hp ?? fallen.now, given = first.hit?.max ?? fallen.max;
      if (!(before > left.now) || !given) continue;
      const gained = line.by > 0, between = changeRange(gained);
      const [from, to] = between(was, is), full = gained ? FULL.test(tokenOf(line.line)) : is[1] === 0, { raised } = line.healed || {};
      const [part, of] = left.hit ? partOf(line, left.hit, gained) || [] : [1, 1];
      // Few whole numbers of HP left give a share that prints every line, and under many maxima none does.
      const sharesOf = part && (hp => cutsOf(line, gained ? 1 : -1).map((cut) => {
        const share = Math.max(1, cut((hp - left.now) * part / of));
        return raised ? raised.apply(share) : share;
      }));
      if (part) line.ofRest = { key: `${first.turn}|${first.index}`, who: left.who, sharesOf };
      // A shared starting value and a share of the knockout must
      // both use the same integer in the two HP histories.
      const amounts = (times, stats, rest, whole = line.max) => {
        const [least, most] = wholes(fallen, Math.round(given * times)) || [1, 0], all = new Set();
        const same = last.equal === fallen, was = same && wholes(last, whole), is = same && wholes(line, whole);
        for (let hp = least; hp <= most; hp++) for (const share of sharesOf(hp)) {
          if (same) {
            const now = gained ? Math.min(whole, hp + share) : hp - share;
            if (!was || !is || hp < was[0] || hp > was[1] || now < is[0] || now > is[1]) continue;
          }
          all.add(share);
        }
        return all.size ? [[...all].sort((a, b) => a - b)] : [];
      };
      found.push({ key: `${turn}|${index}`, turn, index, target: holders.get(line.who), max: line.max,
        given: { slot: holders.get(left.who), value: given },
        top: had[1] * given * Math.abs(line.by) / (before - left.now), low: had[0] / had[1],
        takes: [from - 1 / line.max, full ? Infinity : to + 1 / line.max],
        ...(part && { exact: { amounts, room: whole => {
          const before = wholes(last, whole), after = wholes(line, whole), room = before && after && between(before, after);
          return room && [room[0], full ? Infinity : room[1]];
        } } }) });
    }
    for (const entry of lines) {
      const { turn, index, last, own, gift, who, moved, max, line, healed, kind } = entry;
      const was = gift && behind(last.own), is = gift && behind(own);
      // Shown at full HP, or at none, it can have been any more.
      if (was && is) {
        const gained = kind === '-heal', dealt = healed?.amount || Math.abs(moved), given = gift.max, full = gained ? FULL.test(tokenOf(line)) : !is[1];
        const between = changeRange(gained), takes = between(was, is);
        // Both shares can lie within what the lines show where no whole number of HP does.
        // A delayed gift uses the giver's maximum, even though
        // the change on its own previous line was unrelated.
        const portion = !entry.delayed && gift.at && portions.get(gift.at - 1);
        // What it gave is what the replay made it lose, not the share it would have been.
        const loss = gift.at && Math.abs(gift.moved), same = loss && gift.last?.now - gift.now === (healed?.raised?.value ?? dealt);
        const step = gift.amounts || raisedStep(healed?.raised, given, dealt, same ? shareStep(given, loss, portion) : portion);
        if (gift.at) entry.transfer = gained ? step : max => -step(max);
        entry.passed = same;
        const [raises, against] = gift.reads || [];
        found.push({ key: `${turn}|${index}`, turn, index, target: holders.get(who), max, gained, raises, against,
          given: { slot: holders.get(gift.who), value: given }, top: gift.most ?? dealt, low: gift.most ? 1 / gift.most : 1,
          takes: gift.reads ? [0, Infinity] : [takes[0] - 1 / max, full ? Infinity : takes[1] + 1 / max],
          exact: { rest: Boolean(gift.most), ...gift.beside && { of: `${gift.beside.turn}|${gift.beside.index}` }, room: whole => {
            const [before, after] = [wholes(last, whole), wholes(entry, whole)], room = before && after && between(before, after);
            return room && [room[0], full ? Infinity : room[1]];
          }, amounts: (times, stats, rest = 1, whole, lent = given) => {
            const by = Math.round(rest * given / lent * 1e9) / 1e9;
            return gift.reads ? step(lent, whole, times * given / lent, stats, by).map(x => x.map(Math.abs)) : [[step(Math.round(given * times), whole)].flat().map(Math.abs)];
          } } });
      }
    }
    // A heal by a stat says how that one compares with the maximum, and gives just as much whatever
    // HP it meets. Of one whose set is known it is a number that nothing changes.
    for (const line of lines) {
      const { turn, index, last, own, who, max, healed: { by, amount, raised } = {} } = line;
      const was = by && last && behind(last.own), is = by && behind(own);
      if (!was || !is) continue;
      const { raises } = by;
      const gained = line.kind === '-heal', gives = raises && becomes(raises.value, by.value);
      const capped = gained ? FULL.test(tokenOf(line.line)) : !is[1];
      const between = changeRange(gained);
      const [from, to] = between(was, is);
      const amountAt = value => { const whole = gives ? gives(value) : by.value; return raised ? raised.apply(whole) : whole; };
      if (!raises || gives) line.gains = { read: raises, amountAt: gained ? amountAt : value => -amountAt(value) };
      found.push({ key: `${turn}|${index}`, turn, index, target: holders.get(who), max, gained, raises, top: amount, low: 1,
        takes: [from - 1 / max, capped ? Infinity : to + 1 / max],
        ...(line.gains && { exact: { room: whole => {
          const [before, after] = [wholes(last, whole), wholes(line, whole)];
          const room = before && after && between(before, after);
          return room && [room[0], capped ? Infinity : room[1]];
        }, amounts: (times, stats, rest = 1) => [[Math.floor(amountAt(stats?.[0] ?? raises?.value) * rest + 1e-6)]] } }) });
    }
    // A Substitute shows no amount, only whether the hit was at least what it had left.
    const sustained = new Map(), under = [];
    for (const hit of hits) {
      if (!hit.behind || !starts.has(hit.turn)) continue;
      const who = `${hit.target.side.id} ${hit.target.name}`;
      const at = log.findIndex((line, i) => i >= hit.at && /^\|(?:move|turn|-(?:activate|end|damage))\|/.test(line));
      const played = SUBSTITUTE.exec(log[at]);
      if (!played || `${identSide(played[2])} ${identName(played[2])}` !== who) continue;
      const index = indexOf(hit.turn, at), shown = SUBSTITUTE.exec(turns[hit.turn]?.[index]);
      if (!shown || shown[2] !== played[2] || hit.turn === lastTurn && index > lastIndex) continue;
      const [raises, against] = hit.reads;
      // It has a share of the HP of the one that made it, which can have passed it on.
      const passed = !hit.spent && hit.maker && hit.maker.who !== who && holders.has(hit.maker.who), max = passed ? hit.maker.max : hit.max;
      const id = hit.spent || { turn: hit.turn, index,
        // Anything less than what it had is cut to a whole number that leaves it up.
        takes: shown[1] === 'end' ? [hit.behind / max, Infinity] : [0, (hit.behind - 1e-3) / max] };
      found.push({ key: `${id.turn}|${id.index}`, ...id, target: passed ? holders.get(hit.maker.who) : owners.get(hit.target), max,
        raises, against, paced: pacedBy(hit), top: hit.amount / (hit.roll || 1), low: hit.roll ? low : 1,
        asks: asksOf(hit), coverHP: hit.asked?.has(hit.target) && hit.asked.has(hit.source) && owners.get(hit.source) });
      under.push({ hit, row: found.at(-1), broke: shown[1] === 'end' });
      if (hit.maker && shown[1] === 'activate') {
        // The roll must leave the Substitute up at the maker's new
        // maximum and give the visible share. Only on the first hit
        // is the amount left just the size at that maximum.
        if (intact.has(hit) && hit.maker.who === who && hit.maker.max === hit.max) {
          const { line, exact, change } = intact.get(hit), size = shareStep(hit.max, hit.behind);
          const row = found.at(-1);
          row.exact = { room: max => [1, size(max) - 1], amounts: rollsOf(hit) };
          // Another row can go by the line where this Substitute broke.
          exact.of = row.key;
          exact.row = row;
          exact.amounts = amountsOf(hit, x => [change(x)].flat().map(Math.abs));
          line.intact = { who, slot: row.target, max: hit.max, body: hit.target.species.name, size, change };
        }
        // If this hit broke it too soon, make room by shrinking the
        // earlier hits on the same Substitute in proportion as well.
        const group = sustained.get(hit.maker) || [];
        group.push({ row: found.at(-1), amount: hit.amount });
        sustained.set(hit.maker, group);
        if (group.length > 1 && played[1] === 'end') {
          const total = group.reduce((sum, h) => sum + h.amount, 0);
          const scale = (total - hit.amount + hit.behind - 1) / total;
          for (const { row, amount } of group) row.takes[1] = amount * scale / row.max;
        }
      }
    }
    // The next hit comes whatever the last one did. What the Substitute held
    // and what broke it add up, so all of them share what is over or missing.
    for (const [{ initial }, all] of Map.groupBy(under, ({ hit }) => hit.maker || {})) {
      const held = all.filter(x => !x.broke), sum = held.reduce((n, { hit }) => n + hit.amount, 0), fits = Math.min(1, (initial - 1) / sum);
      for (const { hit, row, broke } of initial ? all : []) {
        if (broke) row.takes = [sum + hit.amount < initial ? hit.amount * initial / (sum + hit.amount) / row.max : Math.max(0, initial - sum * fits) / row.max, Infinity];
        else if (!hit.spent) row.takes[1] = fits < 1 ? hit.amount * fits / row.max : (hit.amount + initial - 1e-3 - sum) / row.max;
      }
    }
    // A move that only reaches a target with more HP than its user's (Endeavor) says which of
    // the two had more, and with it how many times the one maximum is the other.
    const richer = [];
    for (const { turn, at, target, source, hp, max, left, of } of weighed) {
      const index = indexOf(turn, at), line = turns[turn]?.[index] || '';
      if (turn === lastTurn && index > lastIndex || !starts.has(turn)) continue;
      // Gen 3 announces a refusal on the user instead of the target.
      const [, kind, whom, rest] = line.split('|'), refused = (kind === '-immune' || kind === '-fail') && !rest;
      const named = kind === '-fail' ? source : target, who = `${named.side.id} ${named.name}`;
      if (!refused && !/^-(?:damage|activate|end)$/.test(kind) || `${identSide(whom)} ${identName(whom)}` !== who) continue;
      const [had, was] = [[source, left / of], [target, hp / max]].map(([mon, share]) => {
        const last = lines.findLast(x => x.at < at && x.who === `${mon.side.id} ${mon.name}`);
        return last && behind(last) || [share, share];
      });
      richer.push({ at, source: `${source.side.id} ${source.name}`, target: `${target.side.id} ${target.name}`, refused });
      // What a hit took says more than that it did.
      if (!refused && left < hp) continue;
      found.push({ key: `${turn}|${index}`, turn, index, target: owners.get(target), max, given: { slot: owners.get(source), value: of },
        top: had[1] * of, low: had[0] / had[1], takes: refused ? [was[0], Infinity] : [0, was[1] - 1 / max], weighed: refused === left >= hp ? null : refused });
    }
    // The forme behind each maximum: another investment gives that one another maximum.
    const bodies = new Map(), sets = new Map([...owners].map(([mon, slot]) => [slot, mon.set]));
    const bodyAt = (slot, max) => {
      const key = `${slot?.side}:${slot?.i} ${max}`;
      if (!bodies.has(key)) bodies.set(key, sets.has(slot) ? bodyOf(stream.battle, sets.get(slot), max).name : null);
      return bodies.get(key);
    };
    for (const hit of found) {
      hit.body = bodyAt(hit.target, hit.max);
      if (hit.given) hit.given.body = bodyAt(hit.given.slot, hit.given.value);
      if (hit.flex) hit.flex.body = bodyAt(hit.flex.slot, hit.flex.max);
    }
    // Two lines that set HP together leave both with the same HP, each shown out of its
    // own maximum: one shown as full can have been given more than it takes.
    const splits = [];
    for (const [i, line] of lines.entries()) {
      const pair = [lines[i - 1], line];
      if (!pair.every(x => x?.kind === '-sethp' && x.line) || pair[0].who === line.who || pair[0].turn !== line.turn) continue;
      const key = `${line.turn}|${line.index}`, both = sharing(log[line.at], stream.battle.dex), left = both && pair.every(x => x.last?.now) && both(...pair.map(x => x.last.now));
      splits.push(Object.assign(pair.map(x => {
        const [low, high] = shareOf(tokenOf(x.line), printed);
        return { slot: holders.get(x.who), shown: [low, high >= 1 ? Infinity : high], max: x.max, body: bodyAt(holders.get(x.who), x.max) };
      }), { key }));
      // What each had before says how much that was.
      if (left && pair.every((x, i) => Math.min(x.max, left[i]) === Math.min(x.max, naturals.sets?.get(x.at - 1) ?? x.now))) pair.forEach((x, i) => { x.meets = { key, first: !i, both, other: pair[1 - i] }; });
    }
    for (const line of lines) {
      const slot = holders.get(line.who);
      Object.assign(line, { slot, body: bodyAt(slot, line.max) });
      if (line.remainder) {
        const { who, max } = line.cover.maker, slot = holders.get(who);
        line.remainder.maker = { who, max, slot, body: bodyAt(slot, max) };
      }
    }
    // Nor does any line show what a Substitute has left: the hits on it have a history of their own, in which
    // the one that broke it took all that the others had left. One whose rest gave a share has it with that line.
    const covers = [...Map.groupBy(under, ({ hit }) => hit.maker)].filter(([maker, all]) => maker && !lines.some(line => line.remainder && line.cover.maker === maker) &&
      all.every(({ hit }, i) => hit.behind === (i ? all[i - 1].hit.behind - tookBy(all[i - 1].hit) : maker.initial))).map(([maker, all]) => {
      const slot = holders.get(maker.who), { max, initial } = maker;
      const base = { who: maker, max: initial, substitute: { size: shareStep(max, initial), maker: { who: maker.who, max, slot, body: bodyAt(slot, max) } } };
      let last = { ...base, at: all[0].hit.at, now: initial };
      return [last, ...all.map(({ hit, broke }) => last = { ...base, at: hit.at, last, hit, now: broke ? 0 : Math.max(1, hit.behind - tookBy(hit)) })];
    });
    // A single recovery paid for by several hits, and a recoil off them, depends on every
    // target's maximum. A knockout contributes only the HP it had left.
    for (const line of lines) {
      const { back, shared = back, part, left, from, ofRest } = line, whole = ofRest && from && from !== left;
      const all = whole ? lines.filter(x => x.who === left.who && x.at >= from.at && x.at <= left.at).map(x => x.hit) : shared?.before?.length && part && [...shared.before, shared.hit];
      const sum = line.healed?.sum || all && { dealt: all, totalDamage: whole ? from.last.now - left.now : all.reduce((n, hit) => n + tookBy(hit), 0) };
      if (!sum || !line.shown || line.shown[1] === 1) continue;
      const losses = lines.filter(x => x.hit && sum.dealt.includes(x.hit));
      if (losses.length !== sum.dealt.length || losses.reduce((n, x) => n + (x.last?.now ?? 0) - x.now, 0) !== sum.totalDamage) continue;
      if (![line, ...losses].every(x => x.last?.shown && x.shown && x.last.max === x.max)) continue;
      // Hits on one target in a row took what lies between the HP before the first and after the last.
      const group = [line, ...losses.filter(x => !losses.some(next => next.last === x))];
      const changes = group.map((x, i) => {
        const cache = new Map(), between = changeRange(!i && !all);
        let from = x.last;
        while (i && losses.includes(from)) from = from.last;
        return max => {
          if (!cache.has(max)) {
            const before = wholes(from, max), after = x.shown[1] ? wholes(x, max) : [0, 0];
            cache.set(max, before && after && between(before, after));
          }
          return cache.get(max);
        };
      });
      const step = whole ? took => ofRest.sharesOf(took + left.now).map(x => Math.sign(line.by) * x) : all ? part : raisedStep(line.healed.raised, sum.totalDamage, line.healed.amount, sum);
      const shortfall = maxima => {
        const ranges = changes.map((read, i) => read(maxima[i]));
        if (!ranges.every(Boolean)) return 1;
        const [[low, high], ...lost] = ranges;
        const gain = k => [step(lost.reduce((n, loss) => n + loss[k], 0))].flat().map(Math.abs);
        // What knocked it out can have been more than it had left.
        return Math.max(0, line.shown[1] ? Math.min(...gain(0)) - high : 0, low - Math.max(...gain(1))) / maxima[0];
      };
      // One of them can have a set that is known, and then only this maximum. With every set known the rolls still have to suit.
      if (group.some(x => x.slot)) splits.push(Object.assign(group, { shortfall, key: `${line.turn}|${line.index}` }));
      line.pays = { losses, step };
    }
    // Over several Pokemon an effect adds them up (Download), which says nothing of one alone.
    const alone = [...compared.values()].filter(({ read }) => read[0].slot && read.every(x => x.slot === read[0].slot));
    const added = [...compared.values()].filter(({ read }) => read.some(x => x.slot !== read[0].slot)).flatMap(({ read, ...entry }) => {
      const sums = [...Map.groupBy(read, x => x.stat).values()];
      return sums.length === 2 && sums[0].length === sums[1].length && sums[0].every((x, i) => x.slot === sums[1][i].slot) ? [{ ...entry, sums }] : [];
    });
    const sumOf = ({ sums }, other = false) => {
      const [one, two] = sums.map(sum => sum.reduce((all, x) => all + x.value, 0)), first = one >= two !== other ? 0 : 1;
      return { sums: [sums[first], sums[1 - first]], before: first > 0 };
    };
    const rankOf = ({ read }, took) => {
      const stats = [...new Map([...read].reverse().map(x => [x.stat, x])).values()].reverse();
      const best = Math.max(...stats.map(x => x.value)), top = stats.findIndex(x => x.value === best), first = took ? took(stats, top) : top;
      // The first of two equal ones is taken.
      return stats[first] && { slot: read[0].slot, first: stats[first], others: stats.filter((_, i) => i !== first).map(x => ({ ...x, before: stats.indexOf(x) < first })) };
    };
    // What kind of hit a move makes (Tera Blast) is settled before the line it misses.
    const settled = ({ turn, at }) => turn < lastTurn || turn === lastTurn && indexOf(turn, at) < lastIndex;
    // What it was made to take is what the replay names, whatever its stats say.
    const named = /(atk|def|spa|spd|spe)(?=\||$)/, toldAt = ({ turn, at, event }) => event !== 'ModifyMove' && [0, 1].map(k => named.exec(turns[turn]?.[indexOf(turn, at) + k] || '')?.[1]).find(Boolean);
    const namedOf = entry => { const stat = toldAt(entry); return stat && ((stats, top) => (stats.some(x => x.stat === stat) ? stats.findIndex(x => x.stat === stat) : stats.length === 2 && naturals.other?.has(entry.at) ? 1 - top : top)); };
    // One that came to nothing (the battle was over) names none.
    const says = entry => entry.event === 'ModifyMove' || toldAt(entry) || naturals.other?.has(entry.at);
    const ranks = [...alone.filter(entry => settled(entry) && says(entry)).map(entry => ({ ...rankOf(entry, namedOf(entry)), decides: entry.event === 'ModifyMove' })).filter(rank => rank.others.length),
      ...added.filter(settled).map(entry => sumOf(entry, Boolean(naturals.other?.has(entry.at)))),
      // A move that goes by the stats of both shows its kind in its own line, before it hits anyone.
      ...[...choices.values()].filter(entry => settled(entry) || entry.turn === lastTurn && log[entry.at] === turns[lastTurn]?.[lastIndex] && indexOf(lastTurn, entry.at) === lastIndex).map(choice => ({ choice }))];
    // The one time that asks the most of each two.
    const paces = new Map();
    const keep = entry => {
      const { turn, at, top, pair: [fast, slow] } = entry;
      if (turn === lastTurn && indexOf(turn, at) > lastIndex) return;
      const ends = [fast, slow].map(({ slot, species, value }) => `${slot?.side}:${slot?.i}:${species}:${slot ? '' : value}`).join();
      // Where a Speed can come round to the top, the time it is highest asks the most as well. No spread doubles a stat.
      for (const [kind, asks] of [[entry.drawn ? '|drawn' : '', ({ fast, slow }) => slow.by / fast.by], ...!entry.drawn && fast.by * fast.value * 2 > top ? [['|top', ({ fast }) => fast.by]] : []]) {
        const key = ends + kind, was = paces.get(key), tighter = was ? asks({ fast, slow }) - asks(was) : 1;
        if (tighter > 0) paces.set(key, { fast, slow, key, turn, top, firm: entry.firm, drawn: entry.drawn });
        else if (!tighter) was.firm ||= entry.firm;
      }
    };
    for (const entry of sorted) if (!entry.redone && entry.acts.every(x => naturals.sure.get(x) !== false)) keep(entry);
    // Every line of a Pokemon under one maximum in turn: the hit, the share or the rest that led there,
    // the last only by the HP it shows. One that this trial does not bear out says nothing.
    const exact = new Map(found.filter(hit => hit.exact && !hit.leaves).map(hit => [`${hit.key} ${hit.target?.side}:${hit.target?.i}`, hit])), chains = [], open = new Map();
    for (const { who, at, turn, index, now, moved, max, last, held, stay, step, shown, portion, meets, ofRest, equal, healed, most, back, shared = back, part, passed } of lines) {
      if (!max) continue;
      let chain = open.get(who);
      if (chain?.max !== max) {
        // One whose set is known has this maximum and no other, and its lines bind the rolls as much.
        const slot = holders.get(who) || { max }, body = bodyAt(holders.get(who), max), set = sets.get(slot);
        chain = { who, slot, max, body, items: [] };
        open.set(who, chain);
        if (!set) chains.push(chain);
        else if (body && hpAt(stream.battle, stream.battle.dex.species.get(body), set, set.evs.hp) === max) chains.push(chain);
      }
      const { slot } = chain;
      // Compare a recovery with the amount offered before Showdown
      // capped it. A different maximum can leave room for all of it.
      const by = last ? moved : 0, some = by > 0 && now === max && healed ? healed.amount : Math.abs(by);
      // A share of what a hit was made to take is none of any roll: go by the hit it would have been.
      // The same for a gift out of what the replay made its giver lose.
      const own = shared && part ? [part(shared.hit.amount)].flat().map(Math.abs) : [some];
      const hit = !held && exact.get(`${turn}|${index} ${slot.side}:${slot.i}`), share = step ? stay.steps[step - 1] : null;
      // Where no whole number leads there under these maxima, other ones can.
      const ones = hit && some && hit.exact.amounts?.(1).flat().filter(x => x > -Infinity);
      chain.items.push({ at, place: `${turn}|${index}`, shown, gain: by > 0, last: held === 'both' && now === 1, most,
        ...(equal && { copied: `${equal.turn}|${equal.index}` }), ...(meets && { meets }), ...(ofRest && { ofRest }), ...(ones && (hit.exact.rest || passed || !ones.length || own.some(x => ones.includes(x))) ? { key: hit.key } : portion ? { portion } :
        !hit && share && [share(max)].flat().sort((a, b) => a - b).every((x, i, all) => (i ? x >= by : x <= by) || all.length === 1 && x === by) && { share }) });
    }
    return { log: raw, hits: found, lines, covers, richer, ranks, paces: [...paces.values()], chains, splits, tasted: [...tasted.values()] };
  } finally { stream.destroy(); await drain; }
}

// The ways a share is cut to a whole number: down, or to the nearest with a half either way.
const CUTS = [Math.floor, x => Math.floor(x + 0.5), x => Math.ceil(x - 0.5)];

// The ways left to cut a drain (1), a recoil (-1) and a move's heal. Showdown
// is asked once what hits of a few amounts give, on Pokemon with nothing to change them.
const CUTS_OF = new Map();
function cutsIn({ format, dex, species }) {
  if (!CUTS_OF.has(dex.currentMod)) {
    const team = [{ species, ability: 'No Ability', item: '', moves: ['tackle'], evs: {}, ivs: {}, level: 100 }];
    const model = new Battle({ format, formatid: format.id, p1: { name: 'A', team }, p2: { name: 'B', team } });
    try {
      const [target, source] = [model.p1, model.p2].map(side => Object.assign(side.pokemon[0], { isActive: true }));
      const move = share => Object.assign(dex.getActiveMove('tackle'), share);
      let given;
      const drained = (amount, drain) => {
        model.heal = amount => { given = amount; };
        target.hp = target.maxhp = 100;
        model.spreadDamage([amount], [target], source, move({ drain }));
        return given;
      };
      const healed = (amount, heal) => {
        target.hp = 1;
        target.baseMaxhp = target.maxhp = amount;
        model.heal = n => { given = n; return n; };
        model.actions.runMoveEffects([undefined], [target], source, move({ heal }), { heal });
        return given;
      };
      const recoiled = (amount, recoil) => {
        const { damage } = model;
        model.damage = amount => { given = amount; };
        try { model.actions.applyRecoilDamage(amount, move({ recoil }), source); } finally { model.damage = damage; }
        return given;
      };
      const left = ask => {
        const fit = CUTS.filter(cut => [[1, 2], [3, 4]].every(([part, of]) =>
          [3, 5, 6, 7, 9].every(amount => ask(amount, [part, of]) === cut(amount * part / of))));
        return fit.length ? fit : CUTS;
      };
      CUTS_OF.set(dex.currentMod, { [-1]: left(recoiled), 1: left(drained), heal: left(healed) });
    } finally { model.destroy(); }
  }
  return CUTS_OF.get(dex.currentMod);
}

// What a loss or a gain that is a share of the maximum comes to under another one. `exact` is
// what Showdown asked for before it was cut: a share, and how many times. A share is cut down,
// but one that a move heals (`near`, or the ways left for it) can be cut to the nearest whole
// number, a half either way: then the least and the most that each way that gave this one gives.
// So can what was whole when Showdown asked for it, and no plain share.
function shareStep(max, by, exact, near = false) {
  const size = Math.abs(by);
  let cuts = exact?.cut ? [exact.cut] : near === true ? CUTS : near || CUTS.slice(0, 1);
  const cutAs = (share, times = 1) => {
    const whole = cuts.map(cut => x => times * Math.max(1, cut(x * share + (cut === Math.floor ? 1e-9 : 0)))), same = whole.filter(cut => cut(max) === size);
    if (same.length) return other => {
      const all = same.map(cut => Math.sign(by) * cut(other));
      return near ? [Math.min(...all), Math.max(...all)] : all[0];
    };
  };
  const { share, times } = exact || {}, simple = share > 0 && (near || exact.fractional || Array.from({ length: 48 }, (_, i) => i + 1).some(q => Math.abs(share * q - Math.round(share * q)) < 1e-9));
  const asked = simple && cutAs(share, times);
  if (asked) return asked;
  if (exact?.whole && !exact.cut && !near) cuts = near = CUTS.slice(0, 2);
  for (let q = 1; size && q <= max; q++) {
    for (const p of new Set([Math.ceil(size * q / max - 1e-9), ...(near || exact?.cut ? [Math.round(size * q / max)] : [])])) {
      const found = p && cutAs(p / q);
      if (found) return found;
    }
  }
  return () => by;
}

// The same where something made more of that share once it was cut.
function raisedStep(raised, max, by, exact, near) {
  const step = typeof exact === 'function' ? exact : shareStep(max, raised?.value ?? by, exact, near);
  if (!raised) return step;
  return other => {
    const cut = step(other);
    return Array.isArray(cut) ? cut.map(raised.apply) : raised.apply(cut);
  };
}

// A power that goes by the Speeds of the two (Gyro Ball): which they are, and how many times this power the
// move's own callback gives at others.
// Or a stat made of those of two: `gives` says which of the hit's, and what it is at others.
function pacedBy({ pace, used, source, target, reads: asked }) {
  const mixes = [0, 1].filter(k => asked?.[k]?.mix);
  if (!pace && mixes.length) {
    const gives = values => mixes.map((k, n) => [k, asked[k].mix.gives(values.slice(2 * n, 2 * n + 2))]);
    return { reads: mixes.flatMap(k => asked[k].mix.reads), gives, times: values => gives(values).reduce((all, [k, value]) => all * (value / asked[k].value) ** (k ? -1 : 1), 1) };
  }
  if (!pace) return null;
  const reads = [source, target].map(mon => pace.get(mon)), speeds = reads.map(read => read && becomes(read.value, read.speed));
  const at = values => used.basePowerCallback.call({ debug() {} }, ...speeds.map((by, k) => ({ getStat: () => by(values[k] ?? reads[k].value) })));
  try {
    const own = at([]);
    return own > 0 ? { reads, times: values => { const by = at(values) / own; return by > 0 && Number.isFinite(by) ? by : 1; } } : null;
  } catch { return null; }
}

const costOf = portion => portion?.pays || portion;

// What makes one whole number of another: the least fraction that does, cut down, of
// the number itself or of 2 more.
function becomes(from, to) {
  // Of nothing left Showdown still makes 1 at the end, whatever it was.
  if (from === to || !from && to < 2) return x => x;
  if (from + 2 === to) return x => x + 2;
  for (let q = 1; q <= 4096; q++) {
    for (const more of [0, 2]) {
      const p = Math.ceil(to * q / (from + more) - 1e-9);
      if (p > 0 && p / q * (from + more) < to + 1 - 1e-9) return x => Math.floor((x + more) * p / q + 1e-9);
    }
  }
}

// Whether its damage was worked out and rolled for. What two stats far apart make of it can be nothing before Showdown adds 2.
const wasRolled = hit => hit.raw !== undefined && hit.roll;

// What fits worked out before comes back over and over, so it is kept, for the hits beyond the fit that asked. A long
// battle asks for ever more of it: once it comes to this many numbers all of it goes, to be worked out again where needed.
const MOST_KEPT = 5e6, memos = new Set();
let kept = 0;
const keep = (memo, key, value, size) => {
  if ((kept += size) > MOST_KEPT) {
    for (const memo of memos) memo.clear();
    memos.clear();
    kept = size;
  }
  memos.add(memo).add(memo.within ?? memo);
  memo.set(key, value);
  return value;
};

// Keep the damage table with the recorded hit across spread trials.
// A projected share has its own rounding and gets its own table.
const rollsOf = hit => hit.rolls ??= hit.flex ? eachOf(amountsOf(hit), hit.flex.every) : amountsOf(hit);

// The same for a hit that can have had any of these times its power.
const eachOf = (rolls, times) => rolls && ((by, stats, rest = 1) => {
  const all = times.map(x => rolls(by * x, stats, rest * x));
  return all[0].map((_, face) => [...new Set(all.map(row => row[face]))].sort((a, b) => a - b));
});

// What goes by all that a move took, by the roll of its last hit: each of the others had any of its own.
const withEach = (hit, others, project) => {
  const [last, ...rolls] = [hit, ...others].map(x => wasRolled(x) && rollsOf(x)), same = x => x.reads.every((stat, i) => stat?.value === hit.reads[i]?.value);
  return last && rolls.every(Boolean) && others.every(same) && ((...at) => {
    const sums = rolls.reduce((sums, roll) => [...new Set(sums.flatMap(sum => roll(...at).flat().map(x => sum + x)))], [0]);
    return last(...at).map(x => [...new Set([x].flat().flatMap(x => sums.flatMap(sum => project(sum + x))))].sort((a, b) => a - b));
  });
};

// What each roll of a hit takes at some other times the stats it had, by the same
// changes that Showdown made to this one.
function amountsOf(hit, project) {
  const { raw, reads, cuts = [], wide, least = 0 } = hit, { base, rolled, steps, amount } = wide || hit;
  const run = (from, to, some) => {
    const all = [];
    let at = from;
    for (const { value, made, apply } of some) { all.push(becomes(at, value), apply); at = made; }
    all.push(becomes(at, to));
    return all.every(Boolean) ? x => all.reduce((x, change) => change(x), x) : null;
  };
  const first = run(Math.floor(wide?.raw ?? raw), base, steps.filter(step => !step.rolled)), then = run(rolled, amount, steps.filter(step => step.rolled));
  // What the two stats gave before it was cut the first time. Each was cut as well.
  const [, power, share] = cuts.slice(-4), over = share && Math.round(Math.floor(power) / share), [up, down] = reads;
  const force = up?.made && run(up.value, up.made.at(-1).made, up.made), guard = down?.made && over && run(down.value, over, down.made);
  const rate = force && power / force(up.value), dealt = guard && ((a, d, by = 1) => Math.floor(Math.floor(rate * by * force(a) + 1e-6) / Math.max(1, guard(d))) / 50);
  const known = dealt && dealt(up.value, down.value) === raw && dealt;
  // Many different pairs of proposed stats reach the same input to
  // the rolls. The remaining transformations, including a linked
  // heal or recoil, are fixed for the lifetime of this hit reading.
  const rows = new Map();
  const verify = globalThis.process?.env?.ENCOREABLE_VERIFY_FITS;
  const read = whole => {
    const row = Array.from({ length: ROLLS }, (_, face) => Math.max(1, then(Math.floor(whole * (100 - face) / 100))));
    return project ? row.map(project) : row;
  };
  // `stats` are the two it is asked for, with how many times its power, `rest` what else makes more or less of it.
  return !first || !then ? null : (times, stats, rest = 1) => {
    const whole = Math.max(least, first(Math.floor(known && stats ? (rest === 1 ? known(...stats) : (known(...stats) * 50 + 0.5) * rest / 50) : (raw * 50 + 0.5) * times / 50)));
    const saved = rows.get(whole);
    if (saved) {
      if (verify && JSON.stringify(saved) !== JSON.stringify(read(whole))) throw new Error('VERIFY_FITS changed a roll table');
      return saved;
    }
    const row = read(whole);
    if (rows.size < 256) rows.set(whole, row);
    return row;
  };
}

// A hit that leaves the Substitute up still has a roll. Its only
// visible consequence can be the HP lost or gained by the attacker.
// The simulator logs no HP for a Substitute. Give its hits a separate
// history just for fitting rolls. A heal on the way uses the same die,
// and the last heal uses what was left, as on a knockout.
function withCover(lines, end) {
  const { earlier, sharesOf } = end.remainder;
  const who = end.cover.maker, max = who.initial;
  const base = { who, max, substitute: end.remainder };
  let last = { ...base, now: max };
  const out = [last];
  let at = 0;
  for (const line of lines) {
    while (at < earlier.length && earlier[at].at < line.at) {
      const hit = earlier[at++];
      last = { ...base, last, hit, now: Math.max(1, hit.behind - tookBy(hit)) };
      out.push(last);
    }
    if (line === end) {
      const left = { ...base, last, now: 0 };
      out.push(left, { ...line, left, ofRest: { sharesOf } });
    } else if (line.cover?.maker === who) {
      // A share of what a Substitute took goes by the roll of that hit.
      const { cover, by } = line, [part, of] = (line.reversed || by > 0 ? cover.drain : cover.recoil) || [];
      out.push({ ...line, shared: { hit: cover, sign: Math.sign(by) }, part: raisedStep(line.healed?.raised, cover.amount, by, { share: part / of }, true) });
    } else out.push(line);
  }
  return out;
}

/**
 * The rolls for the hits of a held trial, by the number of their die: the fewest changes that
 * leave every Pokemon with an HP that prints all its lines. The first roll that prints a hit
 * right can leave a point too many for a heal long after it. `change` says what a line can
 * change the HP by for each roll at the spreads in question, `max` the maximum there and
 * `flex` what a hit does that goes by the HP of its user. All are followed at once, since a
 * drain, a recoil or a shared HP ties the roll of one to the HP of another. `richer` tells which of
 * two had more HP where a move went by that. Undefined where no rolls do it.
 */
function fittingRolls(lines, dice, { max: maxOf, change: changeOf, flex, richer, stopped }) {
  for (const end of lines) if (end.remainder) lines = withCover(lines, end);
  // Long replays try many spreads against the same history. Look up
  // only the rolls at this hit, keeping the draw order for repeated hits.
  const draws = Map.groupBy((dice || []).filter(d => !d.chance && d.from === ROLLS && d.to === -1), d => d.at);
  const used = new Set(), matched = new Set([undefined]);
  for (const line of lines) {
    const hit = line.intact ? line.cover : line.hit;
    // The history of a Substitute can have the same hit as the heal it gave.
    if (matched.has(hit)) continue;
    matched.add(hit);
    // A callback can have rolled the amount itself, including on an
    // unprinted hit to a Substitute. Index its simulator answers from
    // zero here and restore the original range when pinning the draw.
    if (hit?.draw) {
      const { at, from, to } = hit.draw;
      const drawn = dice?.find(d => !d.chance && d.at === at && d.from === from && d.to === to &&
        !used.has(d) && hit.faces[d.value - from] === hit.amount);
      hit.die = drawn && { ...drawn, value: drawn.value - from, offset: from, count: hit.faces.length };
      if (!drawn) continue;
      used.add(drawn);
      continue;
    }
    if (hit?.rolledAt == null) continue;
    const at = draws.get(hit.rolledAt), fits = d => d && !used.has(d) &&
      (Math.floor(hit.base * (100 - d.value) / 100) === hit.rolled || Math.abs((100 - d.value) / 100 - hit.roll) < 0.02);
    hit.die = fits(at?.[hit.ordinal]) ? at[hit.ordinal] : at?.find(fits);
    if (hit.die) used.add(hit.die);
  }
  // A shared HP change ties the rolls that led to it on both sides.
  const shows = (hp, max, room) => !room || hp / max >= room[0] - 1e-9 && hp / max <= room[1] + 1e-9;
  // What finished one off says how little it had left.
  const prints = (line, hp) => { const max = maxOf(line); return shows(hp, max, line.shown) && !(line.most && hp > line.most(max)); };
  const paid = (line, who) => line.who === who && line.step && line.kind === '-damage' && !line.hit && !line.shared;
  const paired = new Map();
  for (const [i, line] of lines.entries()) {
    const { who, meets, left, ofRest } = line;
    // The last hit used what was left. Its share and the HP it
    // changes can both vary while the earlier displays stay put.
    const previous = line.equal || lines[i - 1];
    if (line.equal) {
      // A recovery can read the amount lost when the two HP values
      // met. Use the same two integers for the hit and its share.
      // The target may use an item before the user recovers.
      const gain = lines.find(x => x.shared?.dealt === line && (x.last === previous ||
        x.last?.last === previous && x.last.turn === line.turn && paid(x.last, x.who)));
      if (gain?.part) {
        // Contact can cost HP before recovery. The target still
        // copied the user's earlier HP. Check both displays.
        const cost = gain.last !== previous && gain.last;
        const whole = cost && maxOf(cost);
        const losses = cost ? [cost.stay.steps[cost.step - 1](whole)].flat() : [0];
        paired.set(line, { other: gain, cost, amounts: (a, b) => {
          if (a <= b) return [];
          const gains = [gain.part(a - b)].flat();
          return losses.filter(by => !cost || shows(b + by, whole, cost.shown))
            .flatMap(by => gains.map(x => [b, b + by + x]));
        } });
      } else paired.set(line, { other: previous, amounts: (a, b) => [[b, b]] });
    } else if (ofRest && left && !line.pays && left.who !== who && (left === previous || left === lines[i - 2] && paid(previous, who))) {
      // Contact can cost HP here too, before the share of what was left.
      const cost = left !== previous && previous, whole = cost && maxOf(cost);
      const losses = cost ? [cost.stay.steps[cost.step - 1](whole)].flat() : [0];
      paired.set(left, { other: line, cost, amounts: (a, b) => losses.filter(by => !cost || shows(b + by, whole, cost.shown)).flatMap(by =>
        ofRest.sharesOf(a).map(x => Math.sign(line.by) * x).map(x => [left.now, b + by + x])) });
    } else if (meets && !meets.first && meets.other === previous) {
      paired.set(previous, { other: line, amounts: (a, b) => [meets.both(a, b) || []] });
    }
  }
  // What several hits together pay for goes by what they came to until then.
  const all = [...new Set(lines.map(line => line.who))], adds = new Set(lines.flatMap(line => line.pays?.losses || []));
  const known = new Map(), changeAt = line => { if (!known.has(line)) known.set(line, changeOf(line)); return known.get(line); };
  // Each HP they can have after a line, with the fewest changes that lead there, and what the
  // rolls came to that another of them still has to go by (a recoil).
  let states = null;
  const until = new Map(), met = new Set();
  lines.forEach((line, n) => { const die = line.last && !line.held && changeAt(line)?.[0]; if (die) until.set(die, n); });
  // The HP of one that nothing more goes by would only multiply what there is to follow.
  const ends = new Map(lines.flatMap((line, n) => [line, paired.get(line)?.other, line.goes || line.hit?.flex].flatMap(x => (x ? [[x.who, n]] : []))));
  const asked = Map.groupBy(richer, ({ at }) => { const n = lines.findIndex(line => line.at > at); return n < 0 ? lines.length : n; });
  for (const [n, those] of asked) for (const who of those.flatMap(({ source, target }) => [source, target])) ends.set(who, Math.max(n, ends.get(who) ?? n));
  // Those paths on which a move that goes by which of the two has more HP does here what it did.
  const told = n => {
    for (const { source, target, refused } of asked.get(n) || []) {
      const [user, other] = [source, target].map(who => all.indexOf(who)), agrees = ({ hps }) => !hps[user] || !hps[other] || hps[user] >= hps[other] === refused;
      if (states) states = new Map([...states].filter(([, state]) => agrees(state)));
    }
    return !states || states.size > 0;
  };
  const over = all.map(who => ends.get(who) ?? -1);
  // The least and the most that a roll changes the HP by. Without one it can go by the HP there is.
  const spans = new Map(), span = (line, face, hp) => {
    const [die, by] = changeAt(line), known = spans.get(line) || spans.set(line, []).get(line), of = () => { const values = [by(face, hp)].flat(); return [Math.min(...values), Math.max(...values)]; };
    return die ? known[face] ??= of() : of();
  };
  // Whose HP a line goes by, and that of those whom an earlier line ties to them.
  const tiedBy = ({ who, left, meets, shared, back, equal, goes, hit, pays }) => [who, ...[left, meets?.other, shared?.dealt, back?.dealt, equal, goes, hit?.flex, ...pays?.losses || []].flatMap(x => x?.who ?? [])];
  const behind = n => { const own = tiedBy(lines[n]); return new Set([...own, ...lines.slice(0, n).map(tiedBy).filter(those => those.some(who => own.includes(who))).flat()]); };
  // By how much an HP misses what the line shows, as a share of the maximum.
  const misses = (line, hp) => { const share = hp / maxOf(line), [least, most] = line.shown || [0, 1]; return Math.min(Math.max(least - share, share - most, 1e-6), 0.999); };
  // How far one with this HP after a line gets with what is to come of it, with any rolls of its own: one less for each line
  // that prints, and by how much the first that does not is missed. Without end where all of them print.
  const later = new Map(lines.map((line, n) => [line, lines.slice(n + 1).find(x => x.who === line.who)])), leading = new Map();
  const tied = new Set([...paired].flatMap(([line, { other, cost }]) => [line, other, cost]));
  const reach = (line, hp) => {
    const to = later.get(line), change = to?.last && !to.held && !tied.has(to) && !to.goes && !to.hit?.flex && !to.pays && changeAt(to);
    if (!change || to.max !== to.last.max || to.now === to.max && !(to.shared || to.step)) return -Infinity;
    if (!leading.has(to)) leading.set(to, new Map());
    const known = leading.get(to);
    if (!known.has(hp)) {
      const [die] = change, max = maxOf(to), faces = die ? die.count ?? ROLLS : 1;
      let best = 1;
      for (let face = 0; face < faces && best > -Infinity; face++) {
        const [least, most] = span(to, face, hp);
        if ((!to.now || to.shown?.[1] === 0) && hp + least <= 0) best = -Infinity;
        for (let by = least; by <= most && best > -Infinity; by++) if (hp + by > 0) best = Math.min(best, gets(to, Math.min(max, hp + by)));
      }
      known.set(hp, best);
    }
    return known.get(hp);
  };
  const gets = (line, hp) => (prints(line, hp) ? reach(line, hp) - 1 : misses(line, hp));
  for (const [n, line] of lines.entries()) {
    if (!told(n)) return stopped?.({ at: n, line, whose: behind(n) });
    if (met.has(line)) continue;
    const k = all.indexOf(line.who), { last, now } = line, next = new Map(), max = maxOf(line), room = line.shown;
    let off = 1;
    const add = (hp, changes, from, die, face, others) => {
      const got = gets(line, hp);
      off = Math.min(off, got);
      if (got > -Infinity) return;
      const hps = from ? from.hps.slice() : all.map(() => null);
      hps[k] = hp;
      for (const [i, hp] of others || []) hps[i] = hp;
      for (const [i, end] of over.entries()) if (end <= n) hps[i] = null;
      const open = [...from?.open || [], ...(die ? [[die, face]] : [])].filter(([die], i, all) => until.get(die) > n && all.findIndex(x => x[0] === die) === i);
      const sum = line.pays ? 0 : (from?.sum || 0) + (adds.has(line) ? (from?.hps[k] ?? NaN) - hp : 0), key = `${hps} ${sum} ${open.map(([die, face]) => `${die.i}:${face}`)}`;
      if (!(next.get(key)?.changes <= changes)) next.set(key, { hps, changes, from, die, face, open, sum });
    };
    // The fewest for all that the others can have, where it goes on from any HP.
    const any = () => {
      if (!states) return [undefined];
      const best = new Map();
      for (const state of states.values()) { const key = `${state.hps.toSpliced(k, 1)} ${state.sum} ${state.open.map(([die, face]) => `${die.i}:${face}`)}`; if (!(best.get(key)?.changes <= state.changes)) best.set(key, state); }
      return best.values();
    };
    const pair = paired.get(line), other = pair ? all.indexOf(pair.other.who) : -1;
    const survives = !now && room?.[0] > 0 && (line.hit || line.shared);
    // A drain that filled the bar in the trial can leave room on
    // another roll of the same hit, even at the original maximum.
    const change = last && !line.held && changeAt(line);
    const full = now === line.max && !(change && (line.shared || line.step));
    const together = other >= 0 && states && [...states.values()].every(({ hps }) => hps[k] && hps[other]);
    const share = together && ((state, changes, die, face) => {
      met.add(pair.other);
      if (pair.cost) met.add(pair.cost);
      const whole = maxOf(pair.other);
      for (const [one, two] of pair.amounts(state.hps[k], state.hps[other])) {
        const left = Math.max(0, Math.min(two, whole));
        if (one != null && prints(pair.other, left)) add(Math.min(one, max), changes, state, die, face, [[other, left]]);
      }
    });
    // Under a proposed spread, the final hit may need another roll
    // to finish the target. Carry its share with each such roll.
    if (together && !(change && !now)) {
      for (const state of states.values()) share(state, state.changes);
    } else {
      const from = Math.max(1, Math.ceil((room?.[0] ?? now / line.max) * max - 1e-6));
      if (now && full || line.held || !now && !change) for (const before of any()) add(line.held || !now ? now : max, before?.changes || 0, before);
      else if (!states || !change || line.max !== last.max) {
        // From any HP before it, to any that prints the line.
        for (const before of any()) for (let hp = from; hp <= Math.max(from, Math.floor((room?.[1] ?? 0) * max + 1e-6)); hp++) add(hp, before?.changes || 0, before);
      }
      const die = change?.[0], lent = line.goes || line.hit?.flex, lender = lent ? all.indexOf(lent.who) : -1;
      // The rolls that knock it out are those that take all that is left.
      for (const state of change ? states?.values() || [] : []) {
        const hp = state.hps[k];
        if (hp === null) continue;
        const fixed = die && state.open.find(x => x[0] === die)?.[1];
        const end = !die ? 1 : fixed == null ? die.count ?? ROLLS : fixed + 1;
        for (let face = fixed ?? 0; face < end; face++) {
          const changes = state.changes + Number(!!die && fixed == null && face !== die.value);
          const power = lender >= 0 && state.hps[lender], paid = line.pays && state.sum > 0 && [line.pays.step(state.sum)].flat();
          const only = paid || power && [line.goes ? -line.goes.gives(power) : flex(line.hit, face, power)], [least, most] = only?.[0] ? [Math.min(...only), Math.max(...only)] : span(line, face, hp);
          // A proposed spread can reproduce a recorded knockout
          // even when the trial left the target alive.
          if ((!now || room?.[1] === 0) && hp + least <= 0) {
            if (together) share(state, changes, die, face);
            else add(0, changes, state, die, face);
          }
          for (let by = least; by <= most; by++) {
            if ((now || survives) && !full && !line.held && hp + by > 0) add(Math.min(max, hp + by), changes, state, die, face);
          }
        }
      }
    }
    if (!next.size) return stopped?.({ at: n, line, off, whose: behind(n) });
    // Too many to follow: go on from some with few changes and some with many.
    states = next;
    if (next.size > MOST_PATHS) {
      const ranked = [...next].sort(([, a], [, b]) => a.changes - b.changes);
      states = new Map(Array.from({ length: MOST_PATHS }, (_, i) => ranked[Math.floor(i * ranked.length / MOST_PATHS)]));
    }
  }
  if (!told(lines.length)) return stopped?.({ at: lines.length, line: lines.at(-1), whose: behind(lines.length - 1) });
  const rolls = new Map();
  let at = states && [...states.values()].reduce((a, b) => b.changes < a.changes ? b : a);
  // With no change at all the dice stay as they are.
  if (at?.changes) for (; at; at = at.from) if (at.die) rolls.set(at.die, at.face);
  return { subs: Object.fromEntries([...rolls].map(([die, face]) => [die.i, face + (die.offset ?? 0)])),
    turns: Object.fromEntries([...rolls].map(([die]) => [die.i, die.mark])) };
}

/**
 * The rolls to start other sets from, `sets`, so that they print the same lines as a
 * trial did with `before`: its hits at the stats and the maxima of those sets, each
 * Pokemon followed from line to line. Undefined where no rolls do, and `stopped` is told the line that none lead past and
 * how far `off` they are there.
 */
export function rollsFor(model, { lines, covers = [], richer = [] }, dice, sets, before, training, stopped) {
  // Each in its place, since a die can count for a line of another as well (a drain).
  if (covers.length) lines = [...lines, ...covers.flat()].sort((a, b) => a.at - b.at);
  const { species } = model.dex, changed = slot => slot && sets[slot.s][slot.i] !== before[slot.s][slot.i], stats = new Map();
  const ivs = set => Object.fromEntries(STAT_IDS.map(s => [s, (training.settled?.(set) ?? set).ivs?.[s] ?? training.ivCap]));
  const now = read => {
    if (!read || !changed(read.slot)) return read?.value ?? 1;
    const { slot, stat } = read, key = `${slot.side}:${slot.i} ${stat} ${read.species}`, set = sets[slot.s][slot.i];
    if (!stats.has(key)) stats.set(key, model.statModify(species.get(read.species || set.species).baseStats, { ...set, ivs: ivs(set) }, stat));
    return stats.get(key);
  };
  const statsOf = hit => {
    const at = [0, 1].map(k => now(hit.reads[k])), paced = pacedBy(hit), values = paced?.reads.map(read => read && now(read));
    for (const [k, value] of paced?.gives?.(values) || []) at[k] = value;
    return { at, scale: paced && !paced.gives ? paced.times(values) : 1 };
  };
  const dealt = new Map(), amounts = hit => {
    if (!dealt.has(hit)) {
      // A hit so weak that its roll leaves nothing deals the least there is, whatever the die.
      const [raises, against] = hit.reads, of = hit.flex || wasRolled(hit) ? rollsOf(hit) : (hit.rolled === 0 || !raises && !against && !hit.roll) && (() => hit.faces || [hit.amount]);
      const { at, scale } = statsOf(hit);
      dealt.set(hit, of && of(at[0] / at[1] * (against?.value ?? 1) / (raises?.value ?? 1) * scale, [...at, scale]));
    }
    return dealt.get(hit);
  };
  const maxima = new Map(), max = ({ slot, body, max: original, substitute }) => {
    if (substitute) return substitute.size(max(substitute.maker));
    if (!changed(slot) || !body) return original;
    const key = `${slot.side}:${slot.i} ${body}`, set = sets[slot.s][slot.i];
    if (!maxima.has(key)) maxima.set(key, hpAt(model, species.get(body), set, set.evs.hp));
    return maxima.get(key);
  };
  const change = line => {
    const { back, stay, step } = line, hit = !back && line.hit, shared = back || line.shared, part = back?.step || line.part;
    if (line.goes) return [null, () => -line.hit.amount];
    if (line.pays) return [null, () => []];
    if (hit?.asked?.size) return line.portion && [null, (face, hp) => line.portion(hp)];
    if (line.gains) return [null, () => line.gains.amountAt(now(line.gains.read))];
    const all = (hit || shared && part) && amounts(hit || shared.hit), at = face => all[all.length > 1 ? face : 0];
    if (hit) return all && (hit.die || all.length === 1) ? [hit.die, face => (Array.isArray(at(face)) ? at(face).map(x => -x) : -at(face))] : undefined;
    if (line.intact && all && shared.hit.die) {
      const limit = line.intact.size(max(line.intact));
      return [shared.hit.die, face => at(face) < limit ? line.intact.change(at(face)) : []];
    }
    if (shared) return all && part && (shared.hit.die || all.length === 1) ? [shared.hit.die, face => (Array.isArray(at(face)) ? at(face).flatMap(part) : part(at(face)))] : undefined;
    // With both sets chosen the donor has a single maximum. The broad range
    // in the stay allowed every donor and can give the wrong earlier rolls.
    if (line.transfer) return [null, () => line.transfer(max(line.gift))];
    return step ? [null, () => stay.steps[step - 1](max(line))] : undefined;
  };
  const flex = (hit, face, hp) => {
    const { reads: [raises, against], flex, exactly } = hit, { at } = statsOf(hit), by = flex.times(hp, max(flex)), times = at[0] / at[1] * (against?.value ?? 1) / (raises?.value ?? 1);
    return -exactly(times * by, at, by)[face];
  };
  return fittingRolls(lines, dice, { max, change, flex, richer, stopped });
}

// The same numbers every time.
function dice(seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    return x / 2 ** 32;
  };
}

/**
 * Spreads under which every one of these hits can take what the log shows, with as
 * many of its rolls as the others leave it, and each near the given sets. The Speeds
 * stay; `near` mends spreads that are almost right. `ranks` holds the stats that have to
 * stay the largest. With `paces` the Speeds are free as far as those stay in order. `maxima` holds the HP investment of some slots at another value.
 * `tastes` has the natures that a slot can have for what asked for it.
 * `leads` tells of some patches which line no rolls lead past, if any.
 * `gear` holds other items for a slot, or other abilities as a `patch`, each with the times it would have made each hit of.
 * Returns the changed sets by slot, how many hits and compared stats stay `unfit` and how many Speeds `unpaced`.
 */
export function fitHits(model, hits, sets, { training, fixed, seed = 1, near = false, ranks = [], paces, chains = [], splits: shared = [], maxima, gear, tastes, leads, steps = 24000 }) {
  const { natures } = model.dex, random = dice(seed), pick = list => list[Math.floor(random() * list.length)];
  const step = training.evs ? 4 : 1, cap = training.evs ? 252 : training.cap;
  // Each nature that differs in more than its name, as a sign for each stat.
  const kinds = new Map();
  for (const { name, plus, minus } of natures.all()) {
    const signs = Object.fromEntries(STAT_IDS.map(s => [s, plus === minus ? 0 : (plus === s) - (minus === s)]));
    const key = Object.values(signs).join();
    if (!kinds.has(key)) kinds.set(key, { name, signs });
  }
  const kindOf = name => {
    const { plus, minus } = natures.get(name);
    return [...kinds.values()].find(({ signs }) => STAT_IDS.every(s => signs[s] === (plus === minus ? 0 : (plus === s) - (minus === s))));
  };
  // Four EVs do as much for a stat as one IV, so a lower IV counts as less than nothing invested.
  // The type of a Hidden Power goes by whether each of them is odd (through Gen 6), which then stays.
  const under = training.evs ? step * training.ivCap : 0, spent = (evs, state) => STAT_IDS.reduce((sum, s) => sum + (evs[s] < 0 ? partsAt(state, s, evs[s])[1] : evs[s]), -training.budget);
  const lowered = evs => STAT_IDS.filter(s => evs[s] < 0).length;
  // Each as high as the type allows, for as many EVs less, leaves the most to invest.
  const typeOf = ivs => model.dex.getHiddenPower({ ...Object.fromEntries(STAT_IDS.map(s => [s, training.ivCap])), ...ivs }).type;
  // The damage rows were read with this move power. A stat refit
  // that restores full power would no longer describe the same hit.
  const attackers = new Set(hits.map(hit => hit.raises?.slot));
  const fittingIVs = (slot, set, stat) => {
    const own = set.ivs?.[stat] ?? training.ivCap;
    if (model.gen < 6 && attackers.has(slot) && set.moves?.some(m => model.dex.moves.get(m).id === 'hiddenpower')) {
      const same = training.ivsOf?.(set, stat, true).filter(iv => !((iv ^ own) & 2));
      if (same?.length) return same;
    }
    // Of one that hit nothing no power is known.
    return training.ivsOf?.(set, stat, !attackers.has(slot));
  };
  const raised = (slot, set) => STAT_IDS.reduce((set, s) => {
    const iv = set.ivs?.[s] ?? training.ivCap, top = under && fittingIVs(slot, set, s)?.at(-1) || iv, ev = (set.evs[s] || 0) - (top - iv) * step, ivs = { ...set.ivs, [s]: top };
    return top > iv && ev >= 0 && typeOf(ivs) === typeOf(set.ivs) ? { ...set, evs: { ...set.evs, [s]: ev }, ivs } : set;
  }, set);
  // The IV and the EVs of an investment. An event, the type of a Hidden Power or its power leaves only some IVs
  // to choose from: then it is the next one below, and the EVs that make up for it.
  const partsAt = ({ slot, set, legal }, s, v) => {
    const wanted = training.ivCap + Math.min(0, v) / step;
    if (!training.ivsOf) return [wanted, Math.max(0, v)];
    if (!legal.has(s)) {
      const typed = model.gen < 7 && set.moves?.some(move => model.dex.moves.get(move).id.startsWith('hiddenpower')), own = set.ivs?.[s] ?? training.ivCap;
      legal.set(s, fittingIVs(slot, set, s).filter(iv => !typed || (iv ^ own) % 2 === 0));
    }
    const all = legal.get(s), most = Math.min(wanted, all.at(-1)), iv = all.findLast(x => x <= most) ?? all[0];
    return [iv, v > 0 ? v : Math.max(0, most - iv) * step];
  };
  const states = new Map(), linked = [];
  const stateOf = slot => {
    // Of a pinned one what it has invested stays as it is. Its nature can still be any, unless that is pinned too.
    const locked = Boolean(slot?.pinned);
    if (!slot || locked && fixed(slot)) return null;
    if (!states.has(slot)) {
      const guess = sets[slot.s][slot.i], given = !locked && training.settled?.(guess) || guess, own = kindOf(given.nature), held = locked || maxima?.has(slot);
      const least = locked ? 0 : -under, set = locked ? given : raised(slot, given), legal = new Map();
      // The highest that the type allows takes nothing off, and a lower one as much as it is below that, as far as the investment makes up for it.
      const invested = (s, ev) => {
        const iv = set.ivs?.[s] ?? training.ivCap, top = least && partsAt({ slot, set, legal }, s, 0)[0], less = top > iv ? ev - ev % step - (top - iv) * step : ev;
        return less < 0 ? ev - ev % step - (training.ivCap - iv) * step : less;
      };
      const evs = Object.fromEntries(STAT_IDS.map(s => [s, invested(s, set.evs[s] || 0)])), first = { ...evs };
      if (held && !locked) {
        evs.hp = invested('hp', maxima.get(slot));
        let excess = spent(evs, { slot, set, legal });
        for (const s of STAT_IDS.filter(s => s !== 'hp').sort((a, b) => evs[b] - evs[a])) {
          const take = Math.min(Math.max(0, evs[s]), Math.ceil(Math.max(0, excess) / step) * step);
          evs[s] -= take;
          excess -= take;
        }
      }
      const most = Math.max(least && training.lowerable?.(set, MOST_LOWERED) || MOST_LOWERED, lowered(first));
      states.set(slot, { slot, set, given, own, held, locked, least, most, first, evs, nature: own, legal, tables: new Map(), hits: [], chains: [],
        worn: 0, gear: [null, ...!locked && gear?.get(slot) || []],
        natures: fixed(slot) ? [own] : [...kinds.values()].filter(kind => (paces || kind.signs.spe === own.signs.spe) && (tastes?.get(slot)?.has(kind.name) ?? true)) });
    }
    return states.get(slot);
  };
  // The logarithm of a stat by investment, for each effect a nature has on it.
  let tableId = 0;
  const tableOf = (state, stat, species) => {
    const key = `${stat} ${species || ''}`;
    if (state.tables.has(key)) return state.tables.get(key);
    const table = [-1, 0, 1].map(() => new Float64Array(under + training.cap + 1));
    const { set, least } = state, forme = model.dex.species.get(species || set.species);
    const by = (v, nature) => {
      const row = table[nature.signs[stat] + 1], at = under + v;
      if (!row[at]) {
        const [iv, ev] = least ? partsAt(state, stat, v) : [set.ivs?.[stat] ?? training.ivCap, Math.max(0, v)];
        row[at] = Math.log(stat === 'hp' ? hpAt(model, forme, set, ev, iv) :
          model.statModify(forme.baseStats, { ...set, nature: nature.name, evs: { [stat]: ev }, ivs: { [stat]: iv } }, stat));
      }
      return row[at];
    };
    const read = Object.assign((evs, nature) => by(evs[stat], nature), { by, id: tableId++ });
    state.tables.set(key, read);
    return read;
  };
  const parts = [], between = [];
  for (const hit of hits) {
    const part = { hit, wrong: 0, ends: [], base: Math.log(hit.top / hit.max) };
    for (const [slot, stat, species, value, sign] of [
      hit.raises && [hit.raises.slot, hit.raises.stat, hit.raises.species, hit.raises.value, 1],
      hit.against && [hit.against.slot, hit.against.stat, hit.against.species, hit.against.value, -1],
      hit.given && !hit.given.slot?.max && [hit.given.slot, 'hp', hit.given.body, hit.given.value, 1],
      !hit.target?.max && [hit.target, 'hp', hit.body, hit.max, -1]].filter(Boolean)) {
      const state = stateOf(slot);
      if (state) part.ends.push({ state, stat, sign, value: Math.log(value), table: tableOf(state, stat, species) });
    }
    // The Speeds its power goes by make no more or less of it in proportion.
    const speeds = (hit.paced?.reads || []).map(read => { const state = read && stateOf(read.slot), stat = read?.stat; return state && { state, stat, sign: 0, value: Math.log(read.value), table: tableOf(state, stat, read.species) }; });
    if (speeds.some(Boolean)) {
      part.ends.push(...speeds.filter(Boolean));
      const valuesAt = (at = ({ state, table }) => table(state.evs, state.nature)) => speeds.map((end, k) => (end ? Math.round(Math.exp(at(end))) : hit.paced.reads[k]?.value));
      part.times = at => hit.paced.times(valuesAt(at));
      if (hit.paced.gives) part.gives = () => hit.paced.gives(valuesAt());
    }
    // Two whose sets are known leave nothing to fit there, but the HP goes on from what is left.
    if (!part.ends.length) { if (hit.exact?.amounts) between.push(Object.assign(part, { worn: [] })); continue; }
    parts.push(part);
    for (const state of new Set(part.ends.map(end => end.state))) state.hits.push(part);
  }
  // Whether some HP is shown as both lines of a Pain Split out of these maxima.
  const together = pair => {
    const rooms = pair.map(([max, { shown: [low, high] }]) => [Math.max(1, Math.ceil(low * max - 1e-6)), Math.floor(high * max + 1e-6)]);
    return Math.max(...rooms.map(room => room[0])) <= Math.min(...rooms.map(room => room[1]));
  };
  const maxOf = (state, side, { evs, nature } = state) => Math.round(Math.exp(tableOf(state, 'hp', side.body)(evs, nature)));
  const meeting = new Map();
  for (const split of shared) {
    const ends = split.map(side => ({ state: side.slot?.max ? null : stateOf(side.slot), stat: 'hp', sign: 1, value: Math.log(side.max) }));
    const part = { wrong: 0, ends: ends.filter(end => end.state) };
    if (split.shortfall) part.shortfall = () => split.shortfall(split.map((side, k) => ends[k].state ? maxOf(ends[k].state, side) : side.max));
    else part.split = split.map((side, k) => [side, ends[k].state]);
    for (const end of part.ends) end.table = tableOf(end.state, 'hp', split[ends.indexOf(end)].body);
    if (!part.ends.length) continue;
    parts.push(part);
    if (part.split) meeting.set(split.key, part);
    for (const state of new Set(part.ends.map(end => end.state))) state.hits.push(part);
  }
  // Nothing says which of two that acted in an order is the wrong one, and one can have to wait for another.
  for (const { fast, slow } of paces || []) [fast, slow].forEach(({ slot }) => stateOf(slot));
  // Lines in a row say something of a maximum even where no hit goes by a stat, and so does
  // a single one that takes a share of what is left: half of 273 is never printed as 50%.
  // So does a share of that maximum alone: a sixteenth of 364 is never printed as 95%.
  // Nor does it take a hit to see that a maximum never prints a line (1 HP left by Sturdy).
  const spanOf = ([from, to], max) => [Math.ceil(from * max - 1e-6), Math.floor(to * max + 1e-6)], prints = ({ shown, last }, max) => {
    const [from, to] = shown ? spanOf(shown, max) : [1, 1];
    return last ? from <= 1 && to >= 1 : from <= to;
  };
  const says = (items, max) => items.some(item => item.portion || item.meets || item.copied || item.share || !prints(item, max)) || items.filter(item => item.key).length > 1;
  const followed = chains.filter(({ items, max }) => says(items, max));
  // If either side of a shared roll has a history, follow both. Even a
  // single reply can require a roll that no earlier HP path permits.
  const paired = new Set();
  for (const { key, exact } of hits) {
    if (exact?.of && followed.some(({ items }) => items.some(item => item.key === key || item.key === exact.of))) {
      paired.add(key).add(exact.of);
    }
  }
  followed.push(...chains.filter(chain => !followed.includes(chain) && chain.items.some(({ key }) => paired.has(key))));
  // One that a move left with the HP of another goes on from what that one had.
  const from = new Set(followed.flatMap(({ items }) => items.flatMap(({ copied, ofRest }) => [copied, ofRest?.key].filter(Boolean))));
  followed.push(...chains.filter(chain => !followed.includes(chain) && chain.items.some(({ place }) => from.has(place))));
  // A power that goes by HP ties what was hit to what its user had left.
  const lentBy = ({ hit: { flex } }) => chain => chain.who === flex.who && chain.max === flex.max;
  const lent = new Set(hits.filter(hit => hit.flex && hit.exact).flatMap(hit => chains.filter(chain => lentBy({ hit })(chain) || chain.items.some(item => item.key === hit.key && chain.slot === hit.target))));
  followed.push(...chains.filter(chain => !followed.includes(chain) && lent.has(chain)));
  for (const chain of followed) if (!chain.slot.max) stateOf(chain.slot);
  // An ability can change the hits of others alone (Friend Guard).
  for (const slot of gear?.keys() || []) stateOf(slot);
  const totals = ranks.filter(rank => rank.sums);
  for (const { slot } of totals.flatMap(({ sums }) => sums.flat())) stateOf(slot);
  // Most fitting work dispatches no simulator event. Accumulate in the
  // tight loops and write to the census only once per fit.
  let scores = 0, reused = 0, rollQueries = 0, rollMisses = 0, paths = 0, scans = 0, chaseTrials = 0;
  const verify = globalThis.process?.env?.ENCOREABLE_VERIFY_FITS;
  // What another item would have made of a hit. A drain or a recoil goes by the hit before it.
  for (const part of parts) {
    const key = part.hit?.exact?.of || part.hit?.key;
    part.worn = [...states.values()].map(state => [state, state.gear.map(worn => Math.log(worn?.by.get(key) ?? 1))]).filter(([, by]) => by.some(Boolean));
    for (const [state] of part.worn) if (!state.hits.includes(part)) state.hits.push(part);
  }
  const wornOf = part => { let force = 0; for (const [state, by] of part.worn) force += by[state.worn]; return force; };
  // Two that go by the same Speed (Transform), or whose sets are known, are in one order whatever is solved.
  const stuck = [];
  // How far two Speeds are from the order the replay shows, as a share.
  const strayOf = (fast, slow, top) => {
    const [over, past] = [fast, slow].map(speed => speed > top), least = slow > fast ? Math.log(slow / fast) : 0, round = Math.log((top + 1) / slow);
    return over === past ? past ? least : Math.min(least, round) : past ? 0 : Math.min(Math.log(fast / top), round);
  };
  for (const { fast, slow, turn, top, firm, drawn } of paces || []) {
    if (fast.slot && fast.slot === slow.slot && fast.species === slow.species) {
      if (!drawn && strayOf(fast.by * fast.value, slow.by * fast.value, top) > 1e-9) stuck.push({ order: [fast.who, slow.who], turn });
      continue;
    }
    const part = { wrong: 0, turn, top, firm, drawn, between: [fast.who, slow.who], pace: [fast, slow].map(({ slot, by, value, species }) => {
      const state = states.get(slot);
      return state ? { state, stat: 'spe', by, table: tableOf(state, 'spe', species) } : { speed: by * value };
    }) };
    part.ends = part.pace.filter(end => end.state);
    if (part.ends.length) parts.push(part);
    else if (!drawn && strayOf(part.pace[0].speed, part.pace[1].speed, top) > 1e-9) stuck.push({ order: part.between, turn });
    for (const { state } of part.ends) state.hits.push(part);
  }
  // A move can read both participants before choosing its category.
  // Keep the category of the fitted hit. Where the two stats tie Showdown draws it, which
  // can shift the draws that follow, so prefer a fit without a new draw.
  for (const { choice } of ranks) {
    if (!choice) continue;
    const { level, move, user, reads } = choice, original = model.dex.moves.get(move.id);
    const ends = [];
    const mon = slot => {
      const stats = new Map();
      for (const { slot: owner, stat, value, by, species } of reads) {
        if (owner !== slot) continue;
        const state = states.get(slot);
        if (!state) { stats.set(stat, () => value); continue; }
        const table = tableOf(state, stat, species), adjusted = becomes(Math.round(value / by), value);
        ends.push({ state, stat, table });
        stats.set(stat, () => adjusted(Math.round(Math.exp(table(state.evs, state.nature)))));
      }
      return { level, getStat: stat => stats.get(stat)() };
    };
    // It compares the target it was used on, and another can have drawn the move in since.
    const source = mon(user), target = mon(reads.find(({ slot }) => slot !== user).slot);
    const matches = () => {
      let tied = false;
      const used = { category: original.category, flags: {} };
      try {
        original.onModifyMove.call({ randomChance() { tied = true; return false; } }, used, source, target);
      } catch { return false; }
      return tied ? 'tied' : used.category === move.category;
    };
    if (!ends.length) continue;
    const part = { ends, matches, wrong: 0 };
    parts.push(part);
    for (const state of new Set(ends.map(end => end.state))) state.hits.push(part);
  }
  // Nor do the stats of several that an effect added up, of which the one sum has to stay the larger.
  for (const { sums, before } of totals) {
    const part = { wrong: 0, before, sums: sums.map(sum => sum.map(({ slot, by, value, stat, species }) => {
      const state = states.get(slot);
      return state ? { state, stat, by, table: tableOf(state, stat, species) } : { value };
    })) };
    part.ends = part.sums.flat().filter(end => end.state);
    if (part.ends.length) parts.push(part);
    for (const state of new Set(part.ends.map(end => end.state))) state.hits.push(part);
  }
  // An effect can have compared stats that no hit used.
  const told = ranks.filter(rank => rank.first).flatMap(({ slot, first, others }) => { const state = stateOf(slot); return state ? [first, ...others].map(({ stat }) => ({ state, stat })) : []; });
  if (!states.size) return Object.assign([], { unfit: 0, unpaced: stuck.length, wrong: stuck, short: 0, fewest: 0, still: true });
  const all = [...states.values()];
  for (const state of all) {
    state.ranks = ranks.filter(rank => rank.slot === state.slot).map(({ first, others }) => [first, ...others]
      .map(({ stat, species, by, before }) => ({ table: tableOf(state, stat, species), by: Math.log(by), before })));
    state.stats = STAT_IDS.map(stat => tableOf(state, stat, null));
    state.from = state.stats.map(table => table(state.first, state.own));
    // A hit that went by the HP of both was read at these maxima, so they only move where nothing else will do.
    state.firm = STAT_IDS.map(stat => (stat === 'hp' && hits.some(hit => hit.asks?.includes(state.slot)) ? 1 : 0.004));
  }
  // A drain or a recoil comes from the same roll as the hit before it.
  for (const part of [...parts, ...between]) {
    part.of = part.hit?.exact?.of && [...parts, ...between].find(({ hit }) => hit?.exact?.amounts && (part.hit.exact.row ? hit === part.hit.exact.row : hit.key === part.hit.exact.of));
    if (!part.of) continue;
    part.inputs = part.ends.concat(part.of.ends);
    for (const { state } of part.of.ends) if (!state.hits.includes(part)) state.hits.push(part);
  }
  // How many of its rolls leave an HP that prints what the log shows. A hit takes whole
  // numbers, so between two rolls next to each other some amounts are never dealt.
  const within = (x, [from, to]) => (Array.isArray(x) ? x[0] <= to && x.at(-1) >= from : x >= from && x <= to);
  const windowOf = part => {
    const { hit: { exact, max, raises, against }, ends } = part, asked = part.asked ??= new Float64Array(ends.length);
    // An edit to any other stat can replace the spread without
    // changing a single number the hit reads.
    const worn = wornOf(part);
    let same = part.window?.worn === worn;
    for (let i = 0; i < ends.length; i++) {
      const { state, table } = ends[i], now = table(state.evs, state.nature);
      if (asked[i] !== now) same = false;
      asked[i] = now;
    }
    if (same) return part.window;
    const stats = [raises?.value, against?.value];
    let rest = worn, force = rest, whole = max, lent;
    for (let i = 0; i < ends.length; i++) {
      const { stat, value, sign } = ends[i], now = asked[i];
      // The maximum it is a share of gives what is dealt, as a stat does.
      if (stat === 'hp' && sign < 0) whole = Math.round(Math.exp(now));
      else if (sign) {
        force += sign * (now - value);
        if (stat === 'hp') { rest += now - value; lent = Math.round(Math.exp(now)); }
        else stats[sign > 0 ? 0 : 1] = Math.round(Math.exp(now));
      }
    }
    const times = part.times?.() ?? 1;
    if (times !== 1) { force += Math.log(times); if (part.gives) for (const [k, value] of part.gives()) stats[k] = value; else stats[2] = times; }
    exact.rooms ??= new Map();
    if (!exact.rooms.has(whole)) exact.rooms.set(whole, exact.room(whole));
    return part.window = { exact, whole, worn, room: exact.rooms.get(whole), at: [Math.exp(force), stats, Math.abs(rest) < 1e-9 ? 1 : Math.exp(rest), whole, lent],
      key: (stats[0] || 0) * 2048 + (stats[1] || 0), rest: Math.round(rest * 1e5) + (times === 1 ? '' : ` ${times}`), loose: exact.loose || Math.abs(worn) > 1e-9 };
  };
  // What each roll takes. With another item Showdown cuts other numbers down, so there anything
  // down to what the next roll takes can be what one does.
  const widened = new WeakMap();
  const dealtAt = ({ exact, at, loose }) => {
    const each = exact.amounts(...at);
    if (!loose || exact.rest) return each;
    if (!widened.has(each)) widened.set(each, each.map((x, i) => {
      const top = [x].flat().at(-1), low = [each[i + 1] ?? x].flat()[0];
      return Array.from({ length: Math.max(1, top - low + 1) }, (_, k) => Math.min(low, top) + k);
    }));
    return widened.get(each);
  };
  // The fit, the forward HP path and the backward walk of a shared
  // roll all ask the same window for its amounts.
  const amounts = own => own.amounts ??= dealtAt(own);
  const byRoll = own => own.byRoll ??= amounts(own).map(x => Array.isArray(x) ? x : [x]);
  // What is known for those numbers already, by what else makes more or less of it.
  const memoOf = (exact, name, { rest }) => {
    const maps = exact[name] ??= new Map();
    if (!maps.has(rest)) maps.set(rest, Object.assign(new Map(), { within: maps }));
    return maps.get(rest);
  };
  const rollsOf = part => {
    if (!part.hit.exact?.amounts) return;
    const own = windowOf(part), first = part.of && windowOf(part.of);
    const { exact, whole, room } = own, along = (own.key * 2048 + whole) * 2048 + (first?.room ? first.whole : 0);
    if (!room) return 0;
    // The hit it shares its rolls with goes by the same stats, but not by a maximum that this one goes by.
    const key = first?.room && (first.key !== own.key || first.rest !== own.rest) ? `${along} ${first.key} ${first.rest}` : along;
    const known = memoOf(exact, 'known', own);
    rollQueries++;
    if (!known.has(key)) {
      rollMisses++;
      const dealt = first?.room && amounts(first);
      return keep(known, key, amounts(own).filter((x, i) => within(x, room) && (!dealt || within(dealt[i], first.room))).length, 4);
    }
    return known.get(key);
  };
  // Repeated hits can have different damage rolls and HP displays but
  // always ask the same tables for their cache key. Keep every line in
  // the HP walk and read each such key once per lookup.
  let repeated = 0;
  const keyInputs = lines => {
    const groups = Map.groupBy(lines, ({ part }) => {
      const { raises, against } = part.hit;
      return part.worn.length || part.times ? part : JSON.stringify([raises?.value, against?.value,
        part.ends.map(({ table, sign, value }) => [table.id, sign, value])]);
    });
    repeated += lines.length - groups.size;
    return [...groups.values()];
  };
  const pathKey = inputs => {
    let key = '';
    for (const group of inputs) {
      const own = windowOf(group[0].part);
      if (verify) for (let i = 1; i < group.length; i++) {
        const other = windowOf(group[i].part);
        if (other.key !== own.key || other.rest !== own.rest) throw new Error('VERIFY_FITS changed a repeated input');
      }
      key += ` ${own.key},${own.rest}`;
    }
    return key;
  };
  // One hit leaves the HP that the next one starts from. Each can fit by itself where no HP goes
  // through them all: follow every whole number there from line to line.
  // What numbers followed before came to, which only this fit asks for again.
  const before = [], followedBefore = () => before[before.push(new Map()) - 1];
  const rows = [...between, ...parts.filter(part => part.hit?.exact?.amounts)], known = new Map(rows.map(part => [part.hit.key, part]));
  // One line can bind two: what broke a Substitute, and whom that left with a recoil.
  const ownKey = (key, slot) => `${key} ${slot?.side}:${slot?.i}`, mine = new Map(rows.map(part => [ownKey(part.hit.key, part.hit.target), part]));
  for (const { who, slot, max, body, items } of followed) {
    const tells = followed.some(chain => chain.items === items && lent.has(chain));
    const lines = items.map(({ key, ...item }) => ({ ...item, key, part: key && (mine.get(ownKey(key, slot)) || known.get(key)) })), told = lines.filter(line => line.part);
    if (!says(lines.map(line => ({ ...line, key: line.part })), max) && !tells && !lines.some(line => paired.has(line.key) || from.has(line.place))) continue;
    const state = !slot.max && states.get(slot) || null, chain = { who, slot, max, state, lines, told, inputs: keyInputs(told), wholes: new Map(), split: [],
      whole: state ? () => Math.round(Math.exp(tableOf(state, 'hp', body)(state.evs, state.nature))) : () => max };
    linked.push(chain);
    chain.ties = [];
    chain.group = { chains: [chain], known: followedBefore() };
  }
  // Two that a move left with the HP of both go on from what each had: they are followed together.
  // So are one that was knocked out and one that a share of all it had left went to or was taken from.
  for (const chain of linked) for (const line of chain.lines) {
    const { meets, ofRest, copied } = line;
    if (!meets && !copied && !(ofRest && (line.part || ofRest.left))) continue;
    const other = linked.find(x => x !== chain && (line.with = (meets || copied || x.who === ofRest.who) &&
      x.lines.find(meets ? x => x.meets?.key === meets.key : ({ place }) => place === (copied || ofRest.key))));
    if (!other) continue;
    line.of = other;
    if (!meets && !copied) line.with.spent = true;
    if (other.group === chain.group) continue;
    chain.group.chains.push(...other.group.chains);
    for (const x of other.group.chains) x.group = chain.group;
  }
  for (const chain of linked) {
    for (const x of new Set(chain.group.chains.flatMap(({ state, told }) => [state, ...told.flatMap(({ part }) => part.ends.map(end => end.state))]))) if (x) x.chains.push(chain);
  }
  // A drain or a recoil is on the lines of another Pokemon than the hit it comes from: each
  // can fit by a roll of its own where no single one fits both.
  const ties = [];
  for (const chain of linked) for (const { part } of chain.lines) {
    const from = part?.of && linked.find(({ lines }) => lines.some(line => line.part === part.of));
    if (!from) continue;
    const tie = { parts: [part.of, part], chains: [from, chain], wrong: 0 };
    // Between two whose sets are known, only what came before can have left them other HP.
    tie.asks = tie.parts.some(({ ends }) => ends.length) ? tie.parts : tie.chains.flatMap(({ told, state }) => [...told.map(line => line.part), ...state ? [{ ends: [{ state, stat: 'hp' }] }] : []]);
    tie.asks = tie.asks.filter(({ ends }) => ends.length);
    ties.push(tie);
    for (const x of tie.chains) x.ties.push(tie);
  }
  const apartBy = ({ parts, chains, count }) => {
    if (count) return count();
    const one = chains[0].rolls?.get(parts[0]), other = chains[1].rolls?.get(parts[1]);
    return one && other && !(one & other) ? 1 : 0;
  };
  // The backward pass only needs to reach the earliest shared roll.
  for (const chain of linked) if (chain.ties.length) {
    chain.tied = new Set(chain.ties.flatMap(tie => tie.parts));
    chain.firstTie = chain.lines.findIndex(line => chain.tied.has(line.part));
  }
  // Keep the faces behind each distinct amount. On the way back,
  // a pair of surviving HP values then gives every roll at once.
  const masks = new WeakMap();
  const facesAt = part => {
    const own = windowOf(part), row = amounts(own);
    if (!masks.has(row)) {
      const faces = new Map();
      byRoll(own).forEach((values, i) => {
        const bit = 1n << BigInt(i);
        for (const n of values) faces.set(n, (faces.get(n) || 0n) | bit);
      });
      masks.set(row, faces);
    }
    return masks.get(row);
  };
  // The rolls of each tied hit that some HP goes through all lines by, where `reached` holds
  // what each line can leave.
  const rollsAlong = (chain, reached, whole) => {
    const rolls = new Map();
    let live = null;
    for (let i = chain.lines.length - 1; i > 0 && i >= chain.firstTie; i--) {
      const { part, gain, portion } = chain.lines[i], [hps, after] = [reached[i - 1], live || reached[i]];
      live = null;
      if (!after?.goes || !hps) continue;
      const span = chain.wholes.get(whole)[i].by, { rest } = reached[i];
      // What came of the HP another had left goes by no roll of its own.
      if (rest) live = hps.filter(was => rest(was).some(amount => after.includes(gain ? Math.min(whole, was + amount) : was - amount)));
      else if (part) {
        const faces = facesAt(part);
        let mask = 0n;
        live = hps.filter(was => {
          let fits = 0n;
          for (const hp of after) {
            if (gain && hp === whole) {
              for (const [amount, bits] of faces) if (was + amount >= whole) fits |= bits;
            } else fits |= faces.get(gain ? hp - was : was - hp) || 0n;
          }
          mask |= fits;
          return portion ? after.includes(was + portion(was)) : fits;
        });
        if (verify) byRoll(windowOf(part)).forEach((row, i) => {
          const fits = hps.some(was => row.some(n => after.includes(gain ? Math.min(whole, was + n) : was - n)));
          if (fits !== Boolean(mask & (1n << BigInt(i)))) throw new Error('VERIFY_FITS changed a backward roll');
        });
        if (chain.tied.has(part)) rolls.set(part, mask);
      } else live = hps.filter(was => (portion ? after.includes(was + portion(was)) :
        !span || after.some(hp => hp - was >= span[0] && hp - was <= span.at(-1) || span.at(-1) > 0 && hp === whole && was + span.at(-1) >= whole)));
      live.goes = hps.goes;
    }
    return rolls;
  };
  const amountsAt = part => {
    const own = windowOf(part), sets = memoOf(own.exact, 'sets', own);
    if (sets.has(own.key)) return sets.get(own.key);
    const all = new Set(amounts(own).flat());
    return keep(sets, own.key, all, 8 + all.size);
  };
  // How many times no HP gets from one line to the next, or gets there whatever the hits
  // that go by a stat take, where those are `free`, and whatever others give where `alone`.
  const splits = (chain, free = false, alone = false) => {
    // With hits free, 'together' still follows the other HP
    // history and applies each sharing callback to both.
    paths++;
    const { group } = chain, all = free === true ? [chain] : group.chains;
    // Most changes come back to numbers that were followed before.
    let key = '';
    if (!free) for (const x of all) key += `|${x.whole()}` + pathKey(x.inputs);
    const same = !free && group.known.get(key);
    if (same) {
      const own = same[all.indexOf(chain)];
      [chain.split, chain.rolls] = [own.split, own.rolls];
      return own.count;
    }
    scans += all.length;
    const runs = new Map(all.map(x => [x, { at: 0, whole: x.whole(), hps: null, before: null, count: 0, split: [], reached: !free && x.ties.length ? [] : null }]));
    for (const [x, run] of runs) {
      if (!x.wholes.has(run.whole)) {
        x.wholes.set(run.whole, x.lines.map(({ shown, share, last, most }) => ({ span: last ? [1, 1] : shown && (([from, to]) => [Math.max(1, from), Math.min(to, most?.(run.whole) ?? Infinity)])(spanOf(shown, run.whole)),
          astray: last && !prints({ shown, last }, run.whole), by: share && [share(run.whole)].flat().sort((a, b) => a - b) })));
      }
      run.rows = x.wholes.get(run.whole);
    }
    // The next line of one, or of both where they share their HP.
    const step = (chain, run) => {
      const i = run.at++, { part, gain, portion, spent, ofRest, of } = chain.lines[i], { hps } = run, { span, by, astray } = run.rows[i];
      if (spent) run.had = hps;
      // What held on at 1 HP shows as that alone.
      if (astray) run.count++;
      const next = run.given || [], source = ofRest && of && runs.get(of), rest = source?.had;
      const given = ofRest?.left === 'whole' && source?.left;
      const apart = given ? () => new Set(given.flatMap(ofRest.sharesOf)) : rest && ofRest.left && source.left && (left => new Set(rest.flatMap(hp => left.flatMap(x => ofRest.sharesOf(hp - x)))));
      const amounts = hps && (apart ? apart(ofRest.left === 'own' ? hps : source.left) : part && !(free && part.ends.some(end => end.stat !== 'hp' || alone && end.state !== chain.state)) && (rest && !ofRest.left ? new Set(rest.flatMap(ofRest.sharesOf)) : amountsAt(part)));
      const each = amounts && apart && ofRest.left === 'own' && new Map(hps.map(was => [was, apart([was])])), amountsBy = was => each ? each.get(was) : amounts, tied = hps && (amounts || by && !part);
      // Nothing goes on from a line with another reading, or from a knockout.
      if (!span || span[1] < 1) {
        if (span && amounts && !gain && Math.max(...amounts) < hps[0]) { run.count++; run.split.push(...[run.before, part].filter(part => part?.ends.length)); }
        run.hps = null;
        return;
      }
      const left = hps && portion && new Set(hps.map(was => was + portion(was)));
      if (!run.given) for (let hp = span[0]; hp <= span[1]; hp++) {
        if (left ? left.has(hp) : !tied || hps.some(was => (amounts ? amountsBy(was).has(gain ? hp - was : was - hp) : hp - was >= by[0] && hp - was <= by.at(-1)) ||
          (gain || by?.at(-1) > 0) && hp === run.whole && was + (amounts ? Math.max(0, ...amountsBy(was)) : by.at(-1)) >= run.whole)) next.push(hp);
      }
      // A share of the last HP can require one of two numbers the same
      // percentage showed. Carry that back to the rolls that left it.
      const kept = given || !ofRest?.left && rest;
      if (kept?.length > 1 && amounts && next.length && source.reached) {
        const fits = kept.filter(hp => ofRest.sharesOf(hp).some(amount =>
          hps.some(was => next.includes(gain ? Math.min(was + amount, run.whole) : was - amount))));
        if (fits.length) kept.splice(0, kept.length, ...fits);
      }
      run.given = null;
      // Whether what the line before left leads here.
      next.goes = Boolean(hps && next.length);
      if (!next.length) {
        run.count++;
        run.split.push(...[run.before, part].filter(part => part?.ends.length));
        for (let hp = span[0]; hp <= span[1]; hp++) next.push(hp);
      }
      if (rest && amounts) next.rest = was => [...amountsBy(was)];
      if (spent) run.left = next;
      if (part?.ends.length) run.before = part;
      run.hps = next;
      if (run.reached) run.reached[i] = next;
    };
    // What both can have had there, as far as it leaves them with HP that both lines show.
    const share = (pair, { key, both }) => {
      if (pair.some(({ hps, rows, at }) => !hps || !rows[at].span || rows[at].span[1] < 1)) return;
      const left = pair.map(() => new Set());
      for (const one of pair[0].hps) for (const other of pair[1].hps) {
        const hps = both(one, other)?.map((hp, i) => Math.min(hp, pair[i].whole));
        if (hps?.every((hp, i) => hp >= pair[i].rows[pair[i].at].span[0] && hp <= pair[i].rows[pair[i].at].span[1])) hps.forEach((hp, i) => left[i].add(hp));
      }
      pair.forEach((run, i) => { run.given = left[i].size || !i ? [...left[i]].sort((a, b) => a - b) : null; });
      if (!left[0].size) pair[0].split.push(...[pair[1].before, meeting.get(key)].filter(Boolean));
    };
    if (all.length < 2) for (const [x, run] of runs) while (run.at < x.lines.length) step(x, run);
    else for (;;) {
      let next = null;
      for (const [x, run] of runs) if (run.at < x.lines.length && !(next && x.lines[run.at].at >= next[0].lines[next[1].at].at)) next = [x, run];
      if (!next) break;
      const [x, run] = next, { meets, of, with: line } = x.lines[run.at], other = meets?.first && runs.get(of);
      if (other && of.lines[other.at] === line) share([run, other], meets);
      // A hit can leave its target at the user's exact HP. A later
      // recovery can distinguish values the display alone cannot.
      const source = x.lines[run.at].copied && runs.get(of), span = run.rows[run.at].span;
      if (source?.hps && span && of.lines[source.at - 1] === line) {
        run.given = source.hps.filter(hp => within(hp, span));
      }
      step(x, run);
    }
    const found = all.map(x => { const { count, split, reached, whole } = runs.get(x); return { count, split, rolls: reached ? rollsAlong(x, reached, whole) : undefined }; });
    if (free === 'together') return found.reduce((sum, item) => sum + item.count, 0);
    if (!free) keep(group.known, key, found, found.reduce((sum, { split, rolls }) => sum + 8 + split.length + (rolls?.size || 0), 0));
    const own = found[all.indexOf(chain)];
    [chain.split, chain.rolls] = [own.split, own.rolls];
    return own.count;
  };
  // The rolls that fit each pair can still put a shared recipient on
  // different HP between hits. Follow its connected histories together.
  // Four HP values and the next roll fit in one exact integer.
  const histories = new Set(), join = (chains, parts, link) => {
    const joined = [...histories].filter(group => chains.some(chain => group.chains.includes(chain)));
    const all = [...new Set([...joined.flatMap(group => group.chains), ...chains])];
    if (all.length > 4) {
      // Keep following repeated pairs beyond the packing limit.
      const pair = joined.find(group => chains.every(chain => group.chains.includes(chain)));
      if (pair) { pair.pairs.push(...parts); pair.links.push(...link); }
      else histories.add({ chains, pairs: parts, links: link });
      return;
    }
    for (const group of joined) histories.delete(group);
    histories.add({ chains: all, pairs: [...joined.flatMap(group => group.pairs), ...parts], links: [...joined.flatMap(group => group.links), ...link] });
  };
  // Two lines of one Pokemon can go by one roll too: what a drain gave, and what it gave off the rest.
  for (const { parts, chains } of ties) join([...new Set(chains)], [parts], []);
  // One left with the HP of another more than once (Endeavor) has to get there by one history of both.
  for (const chain of linked) for (const [other, lines] of Map.groupBy(chain.lines.filter(line => line.copied && line.of), line => line.of)) if (lines.length > 1) join([other, chain], [], []);
  const lends = new Map();
  for (const chain of linked) for (const { part } of chain.lines) {
    const other = part?.hit.flex && part.hit.exact.alone && linked.find(lentBy(part));
    if (!other || other === chain) continue;
    join([other, chain], [], [part]);
    let lend = lends.get(other)?.at(-1);
    if (!lend || lend.chains.length > 3 && !lend.chains.includes(chain)) lends.set(other, [...lends.get(other) || [], lend = { chains: [other], pairs: [], links: [] }]);
    if (!lend.chains.includes(chain)) lend.chains.push(chain);
    lend.links.push(part);
  }
  // Each target of one power that goes by HP can ask for another HP of its user, so follow
  // the user with all of them, also where a drain ties them to more than can be followed.
  for (const lend of [...lends.values()].flat()) if (![...histories].some(({ chains }) => lend.chains.every(chain => chains.includes(chain)))) histories.add(lend);
  const eachAt = part => {
    const own = windowOf(part), sets = memoOf(own.exact, 'each', own);
    return sets.get(own.key) ?? keep(sets, own.key, byRoll(own), 32);
  };
  // The same with the power that this much HP out of that maximum gives.
  const aloneAt = (part, hp, whole) => {
    const { exact, at: [times, stats, rest], key } = windowOf(part), by = part.hit.flex.times(hp, whole), known = exact.powers ??= new Map(), id = `${key} ${rest} ${by}`;
    return known.get(id) ?? keep(known, id, exact.alone(times * by, stats, rest * by).map(x => [x]), 32);
  };
  for (const { chains, pairs, links } of histories) {
    // What a drain or a recoil off a knockout goes by is the HP that the other had left.
    const rested = line => line.ofRest && !line.ofRest.left && line.with && chains.includes(line.of), copies = line => line.copied && chains.includes(line.of);
    if (pairs.length < 2 && !links.length && !(chains.length < 2 && pairs.length) && !chains.some(chain => chain.lines.some(line => line.meets?.first || copies(line) || rested(line)))) continue;
    const either = chains.flatMap(({ told, state }) => [...told.map(line => line.part), ...state ? [{ ends: [{ state, stat: 'hp' }] }] : []]).filter(({ ends }) => ends.length);
    const some = pairs[0] || (links[0] || either[0] ? [links[0] || either[0], links[0] || either.at(-1)] : null), lenders = new Map(links.map(part => [part, chains.findIndex(lentBy(part))]));
    if (!some) continue;
    const firsts = new Set(pairs.map(([part]) => part)), then = new Set(pairs.map(([, part]) => part)), known = followedBefore(), inputs = chains.flatMap(chain => chain.inputs);
    const asked = new Set(chains.flatMap(chain => chain.lines.filter(rested).map(line => line.with)));
    const lines = chains.flatMap((chain, k) => chain.lines.map((line, i) => ({ ...line, k, i, lasts: asked.has(line), rest: rested(line) && 4096 ** chains.indexOf(line.of), from: copies(line) && 4096 ** chains.indexOf(line.of) }))).sort((a, b) => a.at - b.at || a.k - b.k);
    const simple = ties.filter(tie => !tie.count && tie.chains.every(chain => chains.includes(chain)));
    const tie = { parts: some, chains, wrong: 0, count: () => {
      if (chains.some(chain => chain.split.length) || simple.some(apartBy)) return 0;
      const wholes = chains.map(chain => chain.whole());
      const key = wholes.join() + pathKey(inputs);
      if (!known.has(key)) known.set(key, goThrough(wholes));
      const { count, parts } = known.get(key);
      tie.parts = parts;
      return count;
    } };
    const rollsAt = 4096 ** chains.length;
    const goThrough = wholes => {
      const rows = chains.map((chain, k) => chain.wholes.get(wholes[k]));
      let states = new Set([0]), before = some[0];
      for (let at = 0; at < lines.length; at++) {
        const { k, i, part, gain, portion, meets, lasts, last, rest, ofRest, from, with: whose } = lines[at];
        const { span, by } = rows[k][i], next = new Set(), whole = wholes[k];
        // The two visible HP changes use one pair of exact values,
        // including the rolls of earlier drains in this same history.
        const other = lines[at + 1], pair = meets?.first && other?.meets?.key === meets.key &&
          span && rows[other.k][other.i].span;
        if (pair) at++;
        const place = 4096 ** k;
        const all = part && eachAt(part), lender = part && lenders.has(part) ? lenders.get(part) : -1, first = firsts.has(part), second = then.has(part);
        for (const state of states) {
          const was = Math.floor(state / place) % 4096, given = Math.floor(state / rollsAt), left = second ? 0 : given;
          const add = (hp, roll) => next.add(state % rollsAt + (hp - was) * place + roll * rollsAt);
          // With the HP of its user followed too, the power is known, and it has to do for a knockout.
          const power = lender >= 0 && Math.floor(state / 4096 ** lender) % 4096, each = power ? aloneAt(part, power, wholes[lender]) : all;
          const had = rest && Math.floor(state / rest) % 4096, same = from && Math.floor(state / from) % 4096;
          if (!span || span[1] < 1 || lasts && last) {
            if (span?.[1] < 1 && power && was && !each.some(some => Math.max(...some) >= was)) continue;
            // It went by what the other had before that hit, which is left with what the hit left it from here on.
            if (had && span && was && Math.max(...ofRest.sharesOf(had)) < was) continue;
            next.add(state % rollsAt + ((lasts ? was : 0) - was) * place - (had ? (had - whose.last) * rest : 0) + left * rollsAt);
            continue;
          }
          const shows = hp => hp >= span[0] && hp <= span[1];
          if (pair) {
            const there = 4096 ** other.k, prior = Math.floor(state / there) % 4096;
            if (!was || !prior) return { count: 0, parts: some };
            const shared = meets.both(was, prior);
            if (!shared) return { count: 0, parts: some };
            const a = Math.min(whole, shared[0]), b = Math.min(wholes[other.k], shared[1]);
            if (shows(a) && within(b, pair)) next.add(state + (a - was) * place + (b - prior) * there);
            continue;
          }
          if (same) { if (shows(same)) add(same, left); } else if (was && had) {
            for (const some of ofRest.sharesOf(had)) { const hp = gain ? Math.min(whole, was + some) : was - some; if (shows(hp)) next.add(state + (hp - was) * place - (had - whose.last) * rest + (left - given) * rollsAt); }
          } else if (was && portion) { const hp = was + portion(was); if (shows(hp)) add(hp, left); }
          else if (was && part) {
            const pinned = second && given && given <= each.length;
            for (let roll = pinned ? given - 1 : 0, end = pinned ? given : each.length; roll < end; roll++) {
              for (const some of each[roll]) { const hp = gain ? Math.min(whole, was + some) : was - some; if (shows(hp)) add(hp, first ? roll + 1 : left); }
            }
          } else if (was && by) { for (let hp = span[0]; hp <= span[1]; hp++) if (hp - was >= by[0] && hp - was <= by.at(-1) || by.at(-1) > 0 && hp === whole && was + by.at(-1) >= whole) add(hp, left); }
          else for (let hp = span[0]; hp <= span[1]; hp++) add(hp, left);
        }
        if (!next.size) return { count: 1, parts: [before, part || before] };
        if (next.size > 3000) break;
        states = next;
        if (part) before = part;
      }
      return { count: 0, parts: some };
    };
    ties.push(tie);
    for (const chain of chains) chain.ties.push(tie);
  }
  // Several targets can finish on the same remaining HP of the user.
  // Their displays must allow one whole number, and where a hit from
  // full HP left it, one of that hit's rolls must leave that number.
  const copies = new Map();
  for (const part of known.values()) {
    const key = part.hit.exact.leftBy;
    if (!key) continue;
    if (!copies.has(key)) copies.set(key, []);
    copies.get(key).push(part);
  }
  for (const [key, targets] of copies) {
    if (targets.length < 2) continue;
    const source = targets[0].hit.exact.full && known.get(key);
    const ends = [...targets, ...(source ? [source] : [])].flatMap(part => part.ends);
    const common = { ends, matches: () => {
      const windows = targets.map(windowOf);
      const hit = source && windowOf(source);
      return amounts(windows[0]).flat().some(hp => windows.every(w => w.room && within(hp, w.room)) &&
        (!hit || amountsAt(source).has(hit.whole - hp)));
    } };
    parts.push(common);
    for (const state of new Set(ends.map(end => end.state))) state.hits.push(common);
  }
  const speedOf = ({ speed, by, table, state }) => speed ?? by * Math.round(Math.exp(table(state.evs, state.nature)));
  // How far a hit is, as a share, from what it took whatever its roll. Where some
  // rolls do it, a little for each that does not.
  const off = part => {
    scores++;
    if (part.matches) {
      const fits = part.matches();
      part.wrong = fits ? 0 : 0.03;
      return fits === 'tied' ? 0.002 : part.wrong;
    }
    if (part.pace) {
      const [fast, slow] = part.pace.map(speedOf);
      const even = Math.abs(slow - fast) <= 1e-6;
      part.wrong = part.drawn ? 0 : even ? part.firm ? 1e-3 : 0 : strayOf(fast, slow, part.top);
      // A tie can give this order too, but only by a draw. What reads the play afterwards would have to
      // allow for the other outcome, so two that can be a point apart are, also where no line shows it.
      return part.wrong ? part.wrong + 0.03 : even ? 0.002 : 0;
    }
    if (part.sums) {
      const [first, other] = part.sums.map(sum => sum.reduce((all, { state, table, by, value }) => all + (value ?? by * Math.round(Math.exp(table(state.evs, state.nature)))), 0));
      part.wrong = other > first || part.before && other === first ? Math.max(Math.log(other / first), 1e-3) : 0;
      return part.wrong && part.wrong + 0.03;
    }
    if (part.split || part.shortfall) {
      part.wrong = part.shortfall ? part.shortfall() : together(part.split.map(([side, state]) => [state ? maxOf(state, side) : side.max, side])) ? 0 : 1;
      return part.wrong && part.wrong + 0.03;
    }
    let force = wornOf(part);
    for (const { state, table, value, sign } of part.ends) force += sign * (table(state.evs, state.nature) - value);
    if (part.times) force += Math.log(part.times());
    const { takes: [from, to], low, floor, ceiling } = part.hit, most = Math.exp(part.base + force), least = most * low;
    part.wrong = 0;
    part.more = from * (1 - 1e-9) > most;
    if (part.more) part.wrong = Math.log(from / most);
    else if (to < least * (1 - 1e-9)) part.wrong = Math.log(least / Math.max(to, 1e-3));
    // Showdown cuts to whole numbers on the way, so just outside its own rolls say whether one fits.
    // A small hit is cut to far fewer of them than its share says.
    if (part.wrong && rollsOf(part)) part.wrong = 0;
    if (floor > 0 && force < Math.log(floor)) part.wrong = Math.max(part.wrong, Math.log(floor) - force);
    if (ceiling < Infinity && force > Math.log(ceiling)) part.wrong = Math.max(part.wrong, force - Math.log(ceiling));
    if (!part.wrong && part.hit.apart?.some(by => Math.abs(force - by) < 0.001)) part.wrong = 0.001;
    const fits = part.wrong ? 0 : rollsOf(part);
    if (fits === 0) part.wrong ||= 0.001;
    if (part.wrong) return part.wrong + 0.03;
    if (fits) return -0.002 * Math.log(fits / ROLLS);
    const rolls = most > least ? (Math.min(most, to) - Math.max(least, from)) / (most - least) : 1;
    return -0.002 * Math.log(Math.max(rolls, 0.02));
  };
  // How far the stats an effect compared are from the order it found them in.
  const torn = state => {
    let sum = 0;
    for (const [first, ...others] of state.ranks) {
      const top = first.table(state.evs, state.nature) + first.by;
      for (const { table, by, before } of others) {
        const over = table(state.evs, state.nature) + by - top;
        if (over > (before ? -1e-9 : 1e-9)) sum += 0.1 + over;
      }
    }
    return sum;
  };
  const cost = state => {
    let sum = torn(state) + 0.01 * Math.max(0, lowered(state.evs) - lowered(state.first)) + (state.worn ? 0.02 : 0);
    for (let i = 0; i < state.stats.length; i++) sum += state.firm[i] * Math.abs(state.stats[i](state.evs, state.nature) - state.from[i]);
    return sum;
  };
  // Only some maxima print every line, with many between them that do not: the investments
  // whose maximum prints the most, to go straight from one to another.
  // A lower IV only where no investment prints them all.
  const missing = (state, hp) => {
    const { evs } = state, counts = state.missing ??= new Map(), at = hp - ((hp % step) + step) % step;
    if (!counts.has(at)) {
      state.evs = { ...evs, hp: at };
      const hits = state.hits.filter(part => part.hit?.exact?.amounts && part.ends.some(end => end.state === state && end.stat === 'hp' && end.sign < 0));
      counts.set(at, hits.filter(part => !windowOf(part).room).length +
        linked.reduce((sum, chain) => sum + (chain.state === state ? splits(chain, true, true) : 0), 0));
      state.evs = evs;
    }
    return counts.get(at);
  };
  const printing = (state, low = false) => (state.printing ??= {})[low] ??= (() => {
    let every = [];
    for (let hp = 0; hp <= cap; hp += step) every.push(hp);
    if (low || every.every(hp => missing(state, hp))) for (let hp = state.least; hp < 0; hp += step) every.push(hp);
    const fewest = Math.min(...every.map(hp => missing(state, hp)));
    return every.filter(hp => missing(state, hp) === fewest);
  })();
  // One held at a maximum can still have any other that prints as many lines.
  const alike = state => state.alike ??= (() => {
    // Without a display test the caller has already chosen the pair.
    if (state.locked || !state.chains.length) return [state.evs.hp];
    const every = [], own = missing(state, state.evs.hp);
    for (let hp = Math.min(0, state.evs.hp); hp <= cap; hp += step) every.push(hp);
    return every.filter(hp => missing(state, hp) <= own);
  })();
  const maximaOf = (state, low) => (state.held ? alike(state) : printing(state, low));
  const donors = STAT_IDS.filter(s => paces || s !== 'spe');
  // The fewest that cannot fit however the others go: a hit out of reach at both ends of every stat
  // behind it, and what no single maximum of one Pokemon prints. No other seed does better than that.
  const fewest = () => {
    if (parts.some(part => part.worn?.length)) return 0;
    const reaches = new Map(), reachOf = ({ state, stat, table }) => {
      const key = `${all.indexOf(state)} ${stat}`;
      if (!reaches.has(table)) reaches.set(table, new Map());
      if (!reaches.get(table).has(key)) {
        const ends = [];
        for (const nature of state.natures) for (const v of state.locked ? [state.evs[stat]] : state.held && stat === 'hp' ? alike(state) : [state.least, cap]) ends.push(table({ ...state.evs, [stat]: v }, nature));
        reaches.get(table).set(key, [Math.min(...ends), Math.max(...ends)]);
      }
      return reaches.get(table).get(key);
    };
    const own = new Map();
    let count = 0;
    for (const part of parts) {
      if (!part.hit) continue;
      if (part.ends.every(end => end.stat === 'hp' && end.state === part.ends[0].state)) {
        own.set(part.ends[0].state, [...own.get(part.ends[0].state) || [], part]);
        continue;
      }
      const { takes: [from, to], low, floor = 0, ceiling = Infinity } = part.hit, force = [0, 0];
      for (const end of part.ends) {
        const reach = reachOf(end).map(x => end.sign * (x - end.value)).sort((a, b) => a - b);
        force[0] += reach[0];
        force[1] += reach[1];
      }
      if (part.times) {
        const corners = Array.from({ length: 2 ** part.hit.paced.reads.length }, (_, ways) => { let n = 0; return Math.log(part.times(end => reachOf(end)[ways >> n++ & 1])); });
        force[0] += Math.min(...corners);
        force[1] += Math.max(...corners);
      }
      // A small one is cut to few whole numbers, which can lie that far outside its shares.
      const cut = 1 + 4 / (part.hit.top || Infinity), [least, most] = [Math.exp(part.base + force[0]) / cut, Math.exp(part.base + force[1]) * cut];
      if (from > most || to < least * low || floor > 0 && force[1] < Math.log(floor) || force[0] > Math.log(ceiling)) count++;
    }
    for (const state of all) {
      const mine = own.get(state) || [], its = linked.filter(chain => chain.state === state), { evs } = state;
      if (!mine.length && !its.length) continue;
      let least = Infinity;
      for (const hp of state.held ? alike(state) : Array.from({ length: (cap - state.least) / step + 1 }, (_, i) => state.least + i * step)) {
        state.evs = { ...evs, hp };
        least = Math.min(least, mine.reduce((sum, part) => { off(part); return sum + (part.wrong ? 1 : 0); }, 0) + its.reduce((sum, chain) => sum + splits(chain, true, true), 0));
        if (!least) break;
      }
      state.evs = evs;
      count += least;
    }
    return count + linked.filter(chain => !chain.state).reduce((sum, chain) => sum + splits(chain, true, true), 0);
  };
  // Whose maximum prints fewer lines than another would, whether or not a hit says so.
  const unprinted = () => all.filter(state => !state.held && missing(state, state.evs.hp) > missing(state, printing(state)[0]));
  for (const part of parts) part.cost = off(part);
  for (const chain of linked) chain.cost = 0.03 * splits(chain);
  for (const tie of ties) tie.wrong = apartBy(tie);
  let now = 0, best = 0, wrong = [], apart = [], lost = [], tries = 0, at = 0;
  let kept = all.map(({ evs, nature, worn }) => ({ evs, nature, worn }));
  // Below none at all it is the IV that goes down, by whole ones.
  const bounded = (to, least) => { const ev = Math.max(least, Math.min(cap, to)); return ev < 0 ? ev - ev % step : ev; };
  // The investment with this one in `stat`, paid for by others where the budget needs it.
  const paid = (state, stat, to) => {
    const { evs, held, least, first } = state, next = { ...evs, [stat]: bounded(to, least) };
    let excess = spent(next, state);
    for (let k = Math.floor(random() * donors.length), left = donors.length; excess > 0 && left > 0; k++, left--) {
      const from = donors[k % donors.length];
      if (from === stat || held && from === 'hp') continue;
      const take = Math.min(Math.max(0, next[from]), Math.ceil(excess / step) * step);
      next[from] -= take;
      excess -= take;
    }
    return excess > 0 || lowered(next) > state.most ? null : next;
  };
  const anywhere = (least = 0) => (least && random() < 0.1 ? -Math.ceil(random() * -least / step) : Math.floor(random() * (cap / step + 1))) * step;
  // The investment that brings a stat nearest to this many times what it is, as a logarithm.
  const nearest = ({ evs, nature, least }, { stat, table }, by) => {
    const want = table(evs, nature) + by;
    let best = evs[stat], closest = Math.abs(table.by(best, nature) - want);
    for (let v = least; v <= cap; v += step) {
      const far = Math.abs(table.by(v, nature) - want);
      if (far < closest) [best, closest] = [v, far];
    }
    return best;
  };
  // Another maximum moves every hit on a Pokemon. Its defences go as far the other way, so
  // that those hits stay about as they are.
  for (const state of all) {
    state.ends = new Map();
    for (const part of state.hits) for (const end of part.ends) if (end.state === state) state.ends.set(end.stat, end);
    state.donors = [...donors].sort((a, b) => state.ends.has(a) - state.ends.has(b));
    state.tied = ties.length ? [...new Set(state.chains.flatMap(chain => chain.ties))] : [];
  }
  const levelled = (state, to, { ends, donors: order } = state) => {
    const { evs, nature, least } = state, next = { ...evs, hp: bounded(to, least) };
    const { table } = ends.get('hp') || {}, by = table && table(next, nature) - table(evs, nature);
    if (by) for (const stat of ['def', 'spd']) if (ends.has(stat)) next[stat] = nearest(state, ends.get(stat), -by);
    return afforded(state, next, order, ['hp']);
  };
  // This investment with as much less of the others as the budget needs, the first of `order` before the rest.
  const afforded = (state, next, order, kept) => {
    let excess = spent(next, state);
    for (const s of order) {
      if (excess <= 0 || kept.includes(s)) continue;
      const take = Math.min(Math.max(0, next[s]), Math.ceil(excess / step) * step);
      next[s] -= take;
      excess -= take;
    }
    return excess > 0 || lowered(next) > state.most ? null : next;
  };
  // The accepted score still holds if a single edit leaves every
  // table input unchanged. A dependent roll includes the earlier
  // hit's inputs too. A change of gear can read more.
  // The wrong flags are refreshed in full before anyone reads them.
  const edited = (part, state, prevEvs, prevNature) => {
    if (part.matches || part.worn?.length || part.of?.worn.length) return off(part);
    const ends = part.inputs || part.ends;
    for (let i = 0; i < ends.length; i++) {
      const { state: owner, stat } = ends[i];
      if (owner === state && (prevEvs[stat] !== state.evs[stat] || prevNature.signs[stat] !== state.nature.signs[stat])) return off(part);
    }
    if (verify && !Object.is(part.cost, off(part))) throw new Error('VERIFY_FITS changed a constraint score');
    reused++;
    return part.cost;
  };
  // Changes these together, unless it costs more than this heat allows.
  const change = (changes, heat) => {
    if (changes.some(([state, evs]) => state.locked && evs !== state.evs)) return;
    if (changes.length === 1) {
      const [state, evs, nature, worn = state.worn] = changes[0];
      const prevEvs = state.evs, prevNature = state.nature, prevWorn = state.worn;
      let more = -cost(state), least = 0;
      state.evs = evs; state.nature = nature; state.worn = worn;
      more += cost(state);
      const most = -heat * Math.log(1 - random());
      const hits = state.hits, chains = state.chains, tied = state.tied;
      const rolls = tied.length ? chains.map(chain => [chain, chain.rolls]) : null;
      for (let i = 0; i < hits.length; i++) least -= hits[i].cost;
      for (let i = 0; i < chains.length; i++) least -= chains[i].cost;
      for (let i = 0; i < tied.length; i++) least -= 0.03 * tied[i].wrong;
      for (let i = 0; i < hits.length; i++) {
        if (more + least > most) break;
        const part = hits[i];
        more += part.next = edited(part, state, prevEvs, prevNature);
      }
      for (let i = 0; i < chains.length; i++) {
        if (more + least > most) break;
        const chain = chains[i];
        more += chain.next = 0.03 * splits(chain);
      }
      if (more + least <= most) {
        for (let i = 0; i < tied.length; i++) {
          const tie = tied[i];
          more += 0.03 * (tie.next = apartBy(tie));
        }
      }
      more += least;
      if (more > most) {
        state.evs = prevEvs; state.nature = prevNature; state.worn = prevWorn;
        if (rolls) for (let i = 0; i < rolls.length; i++) rolls[i][0].rolls = rolls[i][1];
        return;
      }
      for (let i = 0; i < hits.length; i++) hits[i].cost = hits[i].next;
      for (let i = 0; i < chains.length; i++) chains[i].cost = chains[i].next;
      for (let i = 0; i < tied.length; i++) tied[i].wrong = tied[i].next;
      now += more;
      if (now < best - 1e-9) { best = now; at = tries; kept = all.map(({ evs: e, nature: n, worn: w }) => ({ evs: e, nature: n, worn: w })); }
      return;
    }
    const was = changes.map(([{ evs, nature, worn }]) => ({ evs, nature, worn }));
    const hits = new Set(changes.flatMap(([state]) => state.hits));
    const chains = new Set(changes.flatMap(([state]) => state.chains));
    let more = 0, least = 0;
    for (const [state, evs, nature, worn = state.worn] of changes) {
      more -= cost(state);
      state.evs = evs; state.nature = nature; state.worn = worn;
      more += cost(state);
    }
    // What costs the most comes last, and only where this one can still be worth it: none of
    // those left takes off more than it costs now.
    const most = -heat * Math.log(1 - random());
    const tied = ties.length ? new Set([...chains].flatMap(chain => chain.ties)) : [], rolls = tied.size ? [...chains].map(chain => [chain, chain.rolls]) : [];
    for (const part of hits) least -= part.cost;
    for (const chain of chains) least -= chain.cost;
    for (const tie of tied) least -= 0.03 * tie.wrong;
    for (const part of hits) {
      if (more + least > most) break;
      more += part.next = off(part);
    }
    for (const chain of chains) {
      if (more + least > most) break;
      more += chain.next = 0.03 * splits(chain);
    }
    if (more + least <= most) for (const tie of tied) more += 0.03 * (tie.next = apartBy(tie));
    more += least;
    if (more > most) {
      changes.forEach(([state], i) => Object.assign(state, was[i]));
      for (const [chain, had] of rolls) chain.rolls = had;
      return;
    }
    for (const part of hits) part.cost = part.next;
    for (const chain of chains) chain.cost = chain.next;
    for (const tie of tied) tie.wrong = tie.next;
    now += more;
    if (now < best - 1e-9) { best = now; at = tries; kept = all.map(({ evs, nature, worn }) => ({ evs, nature, worn })); }
  };
  const spots = parts.length ? parts : all.map(state => ({ ends: [{ state, stat: 'hp' }] }));
  const geared = parts.filter(part => part.worn?.length);
  const pairs = parts.filter(({ split }) => split?.every(([, state]) => state && !state.held));
  // Two Pain Splits of one Pokemon tie three maxima, and so on.
  const bound = new Map();
  for (const { split } of pairs) for (const [[side, state], [side2, state2]] of [split, split.toReversed()]) {
    if (!bound.has(state)) bound.set(state, []);
    bound.get(state).push({ side, other: state2, theirs: side2 });
  }
  // Repeated shares can force a low IV even when both sets
  // separately have full-IV paths. Try maxima that carry one
  // exact HP history through all the shares, leaving hits free.
  const through = new Map();
  const historiesOf = (a, b) => {
    const ties = bound.get(a);
    if (ties.length < 2 || ties.some(t => t.other !== b) || bound.get(b).length !== ties.length) return;
    if (through.has(a)) return through.get(a);
    const chain = linked.find(x => x.state === a && x.group.chains.length === 2 && x.group.chains.some(y => y.state === b));
    if (!chain) return;
    const first = a.evs, second = b.evs, fits = [];
    a.evs = { ...first };
    b.evs = { ...second };
    for (let x = a.least; x <= cap; x += step) for (let y = b.least; y <= cap; y += step) {
      a.evs.hp = x;
      b.evs.hp = y;
      if (ties.every(({ side, theirs }) => together([[maxOf(a, side), side], [maxOf(b, theirs), theirs]])) &&
          !splits(chain, 'together')) fits.push([x, y]);
    }
    a.evs = first;
    b.evs = second;
    through.set(a, fits);
    through.set(b, fits.map(([x, y]) => [y, x]));
    return fits;
  };
  const drawn = (moved) => {
    for (const [from] of moved) for (const { other } of bound.get(from)) {
      if (moved.has(other)) continue;
      const ties = bound.get(other).filter(tie => moved.has(tie.other));
      const fit = hp => ties.every(({ side, other: by, theirs }) =>
        together([[maxOf(other, side, { evs: { ...other.evs, hp }, nature: other.nature }), side], [maxOf(by, theirs, { evs: moved.get(by), nature: by.nature }), theirs]]));
      if (fit(other.evs.hp)) continue;
      const fits = [];
      for (let hp = other.least; hp <= cap; hp += step) if (fit(hp)) fits.push(hp);
      const evs = fits.length && paid(other, 'hp', pick(fits));
      if (!evs) return;
      moved.set(other, evs);
    }
    return [...moved].map(([state, evs]) => [state, evs, state.nature]);
  };
  // What one Pokemon gives others is a share of its maximum (Leech Seed, Wish), so theirs go with it.
  const gifts = new Map();
  for (const part of parts) {
    const [from, to] = [1, -1].map(sign => part.hit?.exact?.amounts && part.ends.find(end => end.stat === 'hp' && end.sign === sign)?.state);
    if (!from || !to || from === to) continue;
    if (!gifts.has(from)) gifts.set(from, new Map());
    gifts.get(from).set(to, [...gifts.get(from).get(to) || [], part]);
  }
  // The maxima of those it gave some that go best with one of its own, and how many lines those still miss.
  const taking = (from, hp) => {
    from.taking ??= new Map();
    if (!from.taking.has(hp)) {
      const { evs } = from, found = { count: 0, fits: [] };
      from.evs = { ...evs, hp };
      for (const [to, given] of gifts.get(from)) {
        const was = to.evs, own = linked.filter(chain => chain.state === to), every = maximaOf(to, from.low), counts = every.map(hp => {
          to.evs = { ...was, hp };
          return given.filter(part => !rollsOf(part)).length + own.reduce((sum, chain) => sum + splits(chain, true), 0);
        }), least = Math.min(...counts);
        to.evs = was;
        found.count += least;
        found.fits.push([to, every.filter((hp, i) => counts[i] === least)]);
      }
      from.evs = evs;
      from.taking.set(hp, found);
    }
    return from.taking.get(hp);
  };
  // Each can print its own lines with every IV at its most, and yet no two of those maxima go together.
  const giving = from => from.giving ??= (() => {
    let best, fewest = Infinity;
    for (const low of from.least ? [false, true] : [false]) {
      Object.assign(from, { low, taking: undefined });
      const every = maximaOf(from, low), least = Math.min(...every.map(hp => taking(from, hp).count));
      if (least < fewest) [best, fewest] = [{ low, taking: from.taking, every: every.filter(hp => taking(from, hp).count === least) }, least];
      if (!least) break;
    }
    Object.assign(from, { low: best.low, taking: best.taking });
    return best.every;
  })();
  let settled = false;
  for (let n = 0; n < steps; n++) {
    tries = n;
    if (n % 64 === 0) { parts.forEach(off); wrong = parts.filter(part => part.wrong).concat(linked.flatMap(chain => (splits(chain) ? chain.split.slice() : [])), ties.flatMap(tie => (apartBy(tie) ? tie.asks || tie.parts : []))); apart = told.filter(({ state }) => torn(state)); lost = unprinted().map(state => ({ state, stat: 'hp' }));
      // Once all of it fits, only what little cooling is left goes into likelier spreads.
      if (!settled && !wrong.length && !apart.length && !lost.length && !stuck.length) {
        settled = true;
        kept = all.map(({ evs, nature, worn }) => ({ evs, nature, worn }));
        best = now;
        n = Math.max(n, Math.floor(steps * 0.85));
      }
    }
    const heat = Math.max(1e-5, (near ? 0.005 : 0.05) * (1 - n / steps) ** 3);
    // What a Pain Split shows ties the two maxima: neither moves far without the other.
    if (pairs.length && random() < 0.25) {
      const { split } = pick(pairs), [[side, state], [side2, state2]] = random() < 0.5 ? split : split.toReversed();
      const both = historiesOf(state, state2);
      if (both?.length) {
        const [x, y] = pick(both), one = paid(state, 'hp', x), two = paid(state2, 'hp', y);
        if (one && two) change([[state, one, state.nature], [state2, two, state2.nature]], heat);
        continue;
      }
      const evs = paid(state, 'hp', random() < 0.5 ? pick(printing(state)) : anywhere());
      if (!evs) continue;
      const max = maxOf(state, side, { evs, nature: state.nature }), fits = [];
      // With another share to match, the second participant can
      // need a lower IV even when this pair fits at full IV.
      const third = bound.get(state).some(t => t.other !== state2) || bound.get(state2).some(t => t.other !== state);
      for (let hp = third ? state2.least : 0; hp <= cap; hp += step) {
        if (together([[max, side], [maxOf(state2, side2, { evs: { ...state2.evs, hp }, nature: state2.nature }), side2]])) fits.push(hp);
      }
      const evs2 = fits.length && paid(state2, 'hp', pick(fits));
      const moves = evs2 && drawn(new Map([[state, evs], [state2, evs2]]));
      if (moves) change(moves, heat);
      continue;
    }
    if (gifts.size && random() < 0.05) {
      const from = pick([...gifts.keys()]), hp = pick(giving(from));
      const changes = [[from, hp], ...taking(from, hp).fits.map(([to, fits]) => [to, pick(fits)])].map(([state, hp]) => [state, levelled(state, hp), state.nature]);
      if (changes.every(([, evs]) => evs)) change(changes, heat);
      continue;
    }
    // Another item, with the stat behind one of its hits as far the other way or as it is.
    if (geared.length && random() < 0.1) {
      const asked = wrong.filter(part => part.worn?.length), part = pick(asked.length && random() < 0.7 ? asked : geared), [state, by] = pick(part.worn);
      const worn = Math.floor(random() * state.gear.length), more = by[worn] - by[state.worn], end = part.ends.find(end => end.state === state && end.stat !== 'hp');
      const evs = !more || !end || random() < 0.5 ? state.evs : paid(state, end.stat, nearest(state, end, -more * end.sign));
      if (evs && worn !== state.worn) change([[state, evs, state.nature, worn]], heat);
      continue;
    }
    const { state, stat } = apart.length && random() < 0.5 ? pick(apart) : lost.length && random() < 0.2 ? pick(lost) : pick((wrong.length && random() < 0.7 ? pick(wrong) : pick(spots)).ends);
    const { evs, nature } = state;
    if (state.held && stat === 'hp') {
      const next = alike(state).length > 1 && levelled(state, pick(alike(state)));
      if (next) change([[state, next, nature]], heat);
      continue;
    }
    if (state.locked || random() < 0.15) change([[state, evs, pick(state.natures)]], heat);
    else {
      const to = stat === 'hp' && random() < 0.5 ? pick(printing(state)) : random() < 0.3 ? anywhere(state.least) :
        evs[stat] + (random() < 0.5 ? -step : step) * (1 + Math.floor(random() ** 2 * cap / step / 3));
      const next = stat === 'hp' && random() < 0.5 ? levelled(state, to) : paid(state, stat, to);
      if (next) change([[state, next, nature]], heat);
    }
  }
  all.forEach((state, i) => Object.assign(state, kept[i]));
  parts.forEach(off);
  if (true) {
    const about = part => { const { hit, ends } = part, x = hit.exact?.amounts && windowOf(part); return `${hit.key} ${hit.target?.name} <- ${ends.map(e => `${e.state.slot.name}.${e.stat}=${Math.round(Math.exp(e.table(e.state.evs, e.state.nature)))}${e.sign < 0 ? '-' : '+'}`).join()} ${x ? `needs ${x.room} has ${[...amountsAt(part)].join()}` : `takes ${hit.takes.map(x => x.toFixed(3))} has ${(hit.top * hit.low / hit.max).toFixed(3)},${(hit.top / hit.max).toFixed(3)}`} ${hit.floor > 0 ? 'floor ' + hit.floor.toFixed(3) : ''}${hit.ceiling < Infinity ? 'ceil ' + hit.ceiling.toFixed(3) : ''}`; };
    console.log('   FIT health', health, 'near', near, 'paced', Boolean(paces), 'steps', steps, 'parts', parts.length, 'cost', best.toFixed(3), 'wrong', parts.filter(p => p.wrong && p.hit).map(about).join(' ; '), '| splits', linked.map(c => { const k = splits(c); return k ? `${c.state?.slot.name} ${k}/${c.lines.length} [${[...new Set(c.split)].filter(x => x.hit).map(about).join(' ; ')}]` : ''; }).filter(Boolean).join(' ; '), '| unprinted', unprinted().map(s => s.slot.name + ' ' + s.evs.hp).join(), '| paces', parts.filter(p => p.wrong && p.pace).length);
  }
  const amiss = () => parts.filter(part => part.wrong && !part.pace).length + linked.reduce((sum, chain) => sum + splits(chain), 0) + ties.filter(apartBy).length +
    unprinted().length + all.filter(state => torn(state)).length;
  // What puts one right can put another wrong: a larger maximum asks for a harder hit before it, and
  // that for another target of the same attacker. So whatever is wrong is put right by the change that
  // costs the others the least, and what has changed then stays for a while.
  // The investments behind each thing that is wrong, and whether it is less so now.
  const askedFor = () => [...parts.filter(part => off(part) && part.wrong).map(part => [part.ends, () => !(off(part) && part.wrong)]),
    ...linked.flatMap(chain => { const count = splits(chain); return count ? chain.split.map(part => [part.ends, () => splits(chain) < count]) : []; }),
    ...ties.filter(apartBy).flatMap(tie => (tie.asks || tie.parts).map(part => [part.ends, () => !apartBy(tie)]))];
  // The HP alone, paid for in the ordinary order.
  const alone = { ends: new Map(), donors }, every = Array.from({ length: cap / step + 1 }, (_, n) => n * step);
  const chase = () => {
    const around = state => {
      const tied = ties.length ? new Set([...state.chains].flatMap(chain => chain.ties)) : [];
      let sum = cost(state);
      for (const part of state.hits) sum += off(part);
      for (const chain of state.chains) sum += 0.03 * splits(chain);
      for (const tie of tied) sum += 0.03 * apartBy(tie);
      return sum;
    };
    const stays = new Map();
    let far = 0, least = 0, found = null;
    for (let k = 0; k < 150; k++) {
      const asked = askedFor();
      if (!asked.length) break;
      const [ends, mended] = pick(asked), free = ends.filter(({ state, stat }) => !(stays.get(state)?.[stat] > k));
      if (!free.length) continue;
      const { state, stat } = pick(free), { evs, nature, worn } = state, was = around(state);
      const values = state.locked ? [evs[stat]] : stat === 'hp' ? maximaOf(state) : state.least && random() < 0.2 ? [...every, ...every.slice(1, training.ivCap + 1).map(v => -v)] : every;
      let next = null, low = Infinity;
      for (const kind of new Set(state.locked ? state.natures : [nature, pick(state.natures), pick(state.natures)])) for (const gear of new Set([worn, Math.floor(random() * state.gear.length)])) {
        for (const v of values) {
          if (v === evs[stat] && (stat === 'hp' || kind === nature && gear === worn)) continue;
          const other = state.locked ? evs : stat === 'hp' && random() < 0.5 ? levelled(state, v, alone) : paid(state, stat, v);
          if (!other) continue;
          chaseTrials++;
          Object.assign(state, { evs: other, nature: kind, worn: gear });
          const sum = around(state) + (mended() ? 0 : 1);
          if (sum < low) [low, next] = [sum, { evs: other, nature: kind, worn: gear }];
          Object.assign(state, { evs, nature, worn });
        }
      }
      if (!next) continue;
      Object.assign(state, next);
      low = around(state);
      stays.set(state, { ...stays.get(state), [stat]: k + 4 + Math.floor(random() * 6) });
      far += low - was;
      if (far < least - 1e-9) [least, found] = [far, all.map(({ evs, nature, worn }) => ({ evs, nature, worn }))];
    }
    return found;
  };
  let unfit = amiss();
  const bottom = unfit && steps ? fewest() : 0;
  if (steps && unfit > bottom) {
    const put = found => { all.forEach((state, i) => Object.assign(state, found[i])); parts.forEach(off); return amiss(); };
    const found = chase(), left = put(found || kept);
    count('hit fit chases');
    count('hit fit chase trials', chaseTrials);
    if (left < unfit) count('hit fit chases reducing unfit');
    else count('hit fit chase trials without improvement', chaseTrials);
    if (left < unfit) [unfit, at] = [left, steps];
    else if (found) put(kept);
  }
  const points = ({ evs, ivs }, s) => (ivs?.[s] ?? training.ivCap) + Math.floor((evs[s] || 0) / step);
  const patchOf = state => {
    const { set, own, least, evs, nature, worn, gear } = state, parts = STAT_IDS.map(s => [s, ...least ? partsAt(state, s, evs[s]) : [set.ivs?.[s], Math.max(0, evs[s])]]);
    return { nature: nature === own ? set.nature : nature.name, ...(worn && (gear[worn].patch || { item: gear[worn].item })),
      evs: Object.fromEntries(parts.map(([s, , ev]) => [s, ev])), ...(least ? { ivs: Object.fromEntries(parts.map(([s, iv]) => [s, iv])) } : set.ivs && { ivs: set.ivs }) };
  };
  const patches = () => all.map(state => {
    const { slot, own, least, evs, nature, worn, gear, given, first } = state, patch = patchOf(state);
    // It can begin a point off where no IV it may have makes up for the EVs.
    const changed = worn || nature !== own || STAT_IDS.some(s => evs[s] !== first[s] || least && points(patch, s) !== points(given, s));
    return changed && { slot, worn: gear[worn], patch };
  }).filter(Boolean);
  // Every line can fit by itself where no rolls lead through them all. Then some of the investments behind the line
  // where they stop move, mostly by little, while every hit still fits, until rolls lead on from there or miss it by less.
  const led = (stop, asked) => {
    const near = linked.filter(chain => stop.whose.has(chain.who)), ends = [];
    const add = (state, stat) => { if (state && !state.locked && !(state.held && stat === 'hp') && !ends.some(x => x.state === state && x.stat === stat)) ends.push({ state, stat }); };
    for (const { state } of near) add(state, 'hp');
    for (const { told } of near) for (const { part } of told.toReversed()) for (const { state, stat } of part.ends) add(state, stat);
    const moved = moves => {
      const each = Map.groupBy(moves, ({ state }) => state), was = [...each.keys()].map(state => [state, state.evs]), next = new Map();
      for (const [state, own] of each) {
        const evs = { ...state.evs };
        for (const { stat, by } of own) evs[stat] += by * step;
        if (own.some(({ stat }) => evs[stat] > cap || evs[stat] < state.least)) return;
        next.set(state, afforded(state, evs, state.donors, [...own.map(({ stat }) => stat), ...(state.held ? ['hp'] : [])]));
        if (!next.get(state)) return;
      }
      const put = every => { for (const [state, evs] of every) state.evs = evs; for (const [state] of every) state.hits.forEach(off); };
      put(next);
      if (!amiss() && !parts.some(part => part.wrong)) {
        const further = leads(patches());
        if (!further || further.at > stop.at || further.at === stop.at && nearer(further.off, stop.off)) return { stop: further };
        asked.count++;
      }
      put(was);
    };
    for (let tries = 0; tries < 20 * MOST_ASKED && asked.count < MOST_ASKED; tries++) {
      const far = MOST_OFF * random() ** 2, moves = ends.filter(() => random() * ends.length < 2).map(end => ({ ...end, by: Math.round((2 * random() - 1) * far) })).filter(({ by }) => by);
      const found = moves.length && moved(moves);
      if (found) return found;
    }
  };
  if (leads && !unfit && !stuck.length) for (let now = { stop: leads(patches()) }, asked = { count: 0 }; now?.stop;) now = led(now.stop, asked);
  const unpaced = parts.filter(part => part.wrong && part.pace).length + stuck.length;
  // By how much all of those are off together.
  const short = parts.reduce((sum, part) => sum + Math.min(part.wrong || 0, 1), 0);
  // A category that comes out wrong at stats that fit the hits: any of those that go by them can be behind it.
  const besides = part => hits.filter(hit => [hit.raises, hit.against].some(x => x && part.ends.some(({ state, stat }) => state.slot === x.slot && stat === x.stat)))
    .flatMap(({ turn, index }) => [true, false].map(more => ({ turn, index, more })));
  // Two that act in the wrong order can do so for want of another two: one is no faster than
  // what is faster than it, and no slower than what is slower.
  const around = ({ pace: [fast, slow], wrong }) => parts.filter(({ pace, wrong: also }) => pace && !also && (pace[1].state && pace[1].state === fast.state || pace[0].state && pace[0].state === slow.state) &&
    speedOf(pace[0]) <= speedOf(pace[1]) * Math.exp(wrong) + 1e-6);
  const unfits = () => [...parts.filter(part => part.wrong), ...linked.flatMap(chain => (splits(chain) ? chain.split : [])), ...ties.flatMap(tie => (apartBy(tie) ? tie.parts : []))];
  // What is wrong can stay so because others would be at the investments that it needs: the fewest that any of those puts
  // wrong. What goes by the HP of two can need another of both.
  const instead = () => {
    const had = new Set(unfits()), found = new Map(), free = ({ state, stat }) => state && !state.locked && !(state.held && stat === 'hp');
    const to = (state, stat, v, nature = state.nature) => { const evs = stat === 'hp' ? levelled(state, v, alone) : paid(state, stat, v); return evs ? [[[state, evs, nature]]] : []; };
    for (const [ends, mended] of new Map(askedFor().map(x => [x[0], x])).values().take(MOST_INSTEAD)) {
      const open = ends.filter(free), [one, two] = [...new Set(open.filter(end => end.stat === 'hp').map(({ state }) => state))];
      const ways = [...open.flatMap(({ state, stat }) => (stat === 'hp' ? maximaOf(state).flatMap(v => to(state, stat, v)) : state.natures.flatMap(nature => every.flatMap(v => to(state, stat, v, nature))))),
        ...(two ? maximaOf(one).flatMap(v => to(one, 'hp', v)).flatMap(([a]) => maximaOf(two).flatMap(v => to(two, 'hp', v)).map(([b]) => [a, b])) : [])];
      let least;
      for (const way of ways) {
        const was = way.map(([state]) => [state, state.evs, state.nature]), put = every => { for (const [state, evs, nature] of every) Object.assign(state, { evs, nature }); for (const [state] of every) state.hits.forEach(off); };
        put(way);
        const now = mended() && unfits().filter(part => part.hit && !had.has(part));
        if (now && !(least?.length <= now.length)) least = now.map(({ hit: { turn, index }, more }) => ({ turn, index, more }));
        put(was);
      }
      for (const x of least || []) found.set(JSON.stringify(x), x);
    }
    return [...found.values()];
  };
  // Two Speeds out of order that other natures and investments would put right.
  const loose = () => parts.some(({ pace, wrong, top }) => pace && wrong && !strayOf(...pace.map((end, k) => (!end.state || end.state.locked ? speedOf(end) :
    Math[k ? 'min' : 'max'](...end.state.natures.map(nature => speedOf({ ...end, state: { evs: { spe: k ? end.state.least : cap }, nature } }))))), top));
  // What stays wrong: two that act in this order, a hit and whether it has to do more, or one
  // whose HP no numbers lead through.
  const astray = [...new Set([...unfits(), ...parts.filter(part => part.wrong && part.pace).flatMap(around),
    // Where the best stat of one is not the one named, what else asks for its stats.
    ...all.filter(state => torn(state)).flatMap(state => state.hits)])]
    .flatMap(part => (part.pace ? [{ order: part.between, turn: part.turn }] : part.matches ? besides(part) : part.hit ? [{ turn: part.hit.turn, index: part.hit.index, more: part.more }] : []))
    .concat(unfit || loose() ? instead() : [], stuck, [...new Set([...linked.filter(chain => splits(chain)).map(chain => chain.state), ...unprinted()])].filter(state => state?.slot).map(({ slot }) => ({ whole: slot })));
  count('hit fits');
  count('hit fit annealing steps', steps);
  count('hit fit constraint scores', scores);
  count('hit fit constraint scores reused', reused);
  count('hit fit roll queries', rollQueries);
  count('hit fit roll cache misses', rollMisses);
  count('hit fit repeated HP inputs', repeated);
  count('hit fit HP path queries', paths);
  count('hit fit HP chains scanned', scans);
  // The spreads with each maximum of a slot that the lines leave, if hits could take anything, from the smallest.
  const wholes = slot => {
    const state = states.get(slot), by = new Map();
    if (!state) return [];
    const { evs } = state, every = maximaOf(state), fewest = Math.min(...every.map(hp => missing(state, hp)));
    for (let hp = Math.min(...every) - step; hp >= state.least && missing(state, hp) === fewest; hp -= step) every.push(hp);
    for (const hp of every) {
      const next = levelled(state, hp);
      if (!next) continue;
      state.evs = next;
      const whole = maxOf(state, {});
      if (!by.has(whole)) by.set(whole, { count: [...state.chains].reduce((sum, chain) => sum + splits(chain, true), 0), patch: patchOf(state) });
    }
    state.evs = evs;
    const least = Math.min(...[...by.values()].map(x => x.count));
    return [...by].filter(([, x]) => x.count === least).sort(([a], [b]) => a - b).map(([, x]) => x.patch);
  };
  for (const numbers of before) numbers.clear();
  return Object.assign(patches(),
  // The fewest that any seed leaves, and whether this one was done almost as it began.
  { wrong: astray, unpaced, unfit, short, wholes, fewest: unfit && steps ? bottom : 0, still: at < 128 });
}
