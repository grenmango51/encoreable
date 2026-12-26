/**
 * One set of spreads for every hit of a replayed prefix at once. Playing a trial
 * once more says which two stats each hit was worked out from and what it did at
 * those. How much a hit does goes by the first over the second, so other spreads
 * can be weighed without playing them. The answer is only a proposal: the replay
 * decides, and what it still gets wrong bounds the next one.
 */
import { createRequire } from 'module';
import { battleLines } from '../protocol.mjs';
import { HP_FIELD, ROLLS, heldHit, identName, identSide, opensMoveAct, tagsOf } from '../reconstruct.mjs';
import { bodyOf, hpAt } from '../replay-teams.mjs';
import { STAT_IDS } from './knowledge.mjs';
import { count } from './census.mjs';

const require = createRequire(import.meta.url);
const { Battle, BattleStream } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');

/** Who made the Wish that healed here, where it goes by that one's maximum (not through Gen 4). */
export function wished(line, dex) {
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

// Showdown wants three perfect IVs of most legendary Pokemon.
const MOST_LOWERED = 3;
const SUBSTITUTE = /^\|-(activate|end)\|([^|]+)\|(?:move: )?Substitute(?:\|\[damage\])?$/;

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
 * Every hit up to a line, with the two stats behind it, the damage of its best
 * roll at those, and the share of the target's HP the log shows it took. With them
 * the stats of one Pokemon that an effect compared (Download, Protosynthesis), the
 * one it took first. Where the last line shows that it took another, `turned` has that.
 * `paces` holds each two that Showdown put in order by nothing but their Speeds. `halves`
 * keeps how a drain and a recoil are cut to whole numbers, for the next trial.
 */
export async function readHits(trial, slots, turns, channel, { turn: lastTurn, index: lastIndex, expected, actual }, halves = {}) {
  const hits = [], owners = new Map(), copied = new Map(), compared = new Map(), healed = new Map(), speeds = new Map(), sorted = [], portions = new Map(), weighed = [];
  // Whoever the log shows to act next, and who did instead. Two that switch go by those whose
  // places they take.
  const parted = [expected, actual].map(String), switching = parted.every(line => line.startsWith('|switch|')), queued = [];
  const crossed = parted.map(line => (switching ? line.split('|')[2].slice(0, 3) : opensMoveAct(line) && line.split('|')[2]));
  const acts = ({ choice, pokemon: mon }, who) => (switching ? /switch$/.test(choice) && mon?.getSlot() === who :
    choice === 'move' && mon?.side.id === identSide(who) && mon.name === identName(who));
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  let hooked = false, portion = null, raised = null, current = null, asked = null, read = null, cut = NaN, low = 1, printed = new Map();
  try {
    for (const command of trial.built.inputLog) {
      await stream.write(command);
      const b = stream.battle;
      if (!b?.p2?.team) continue;
      if (b.turn > lastTurn) break;
      if (hooked) continue;
      hooked = true;
      printed = printedShares(b.p1.pokemon[0]);
      const { randomizer } = b, { getDamage, getConfusionDamage } = b.actions;
      low = randomizer.call(Object.create(b, { random: { value: n => n - 1 } }), 1e6) / 1e6;
      b.randomizer = function (amount) {
        const at = this.log.length, raw = cut, rolled = randomizer.call(this, amount);
        if (current && amount > 0) Object.assign(current, { roll: rolled / amount, rolled, base: amount, rolledAt: at });
        if (current?.own && Math.floor(raw) + 2 === amount) Object.assign(current, { raw, steps: [] });
        return rolled;
      };
      // What the stats made of a hit, before it was cut to a whole number, and each
      // time it was changed and cut again after that.
      const { trunc, modify } = b, { modifyDamage } = b.actions;
      b.trunc = (amount, ...bits) => {
        if (!bits.length) cut = amount;
        if (!bits.length && current && !current.steps) current.cuts.push(amount);
        return trunc(amount, ...bits);
      };
      b.modify = function (value, ...by) {
        const made = modify.call(this, value, ...by);
        const apply = x => modify.call({ trunc }, x, ...by);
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
      b.actions.modifyDamage = function (base, ...args) {
        if (current && Math.floor(cut) === base) Object.assign(current, { raw: cut, steps: [] });
        return modifyDamage.call(this, base, ...args);
      };
      b.actions.getDamage = function (source, target, ...rest) {
        const outer = current, mine = current = { source, target, turn: b.turn, at: b.log.length, hp: target?.hp, max: target?.maxhp,
          behind: target?.volatiles?.substitute?.hp, maker: target?.volatiles?.substitute?.madeBy, used: rest[0], reads: [], cuts: [] };
        // Some amounts go by the HP the two have and not by a stat (Endeavor).
        const [move] = rest, { damageCallback } = move || {};
        if (damageCallback) {
          mine.from = { mon: source, hp: source.hp, max: source.maxhp };
          // Some give back what their user has just taken, however often over, also to the one that came in for its attacker (Counter).
          if (/\.damage\b/.test(String(damageCallback))) mine.returns = hits.findLast(x => x.turn === b.turn && x.target === source && (x.source === target || x.source.side === target?.side && !x.source.isActive));
          move.damageCallback = function (...args) {
            asked = new Set();
            const { random } = b, drawn = [];
            b.random = function (...range) {
              drawn.push(range);
              return random.apply(this, range);
            };
            try {
              const amount = damageCallback.apply(this, args), [[from, to] = []] = drawn;
              // One that draws its own amount can have taken any of them (Psywave).
              if (drawn.length === 1 && to !== undefined) {
                mine.faces = Array.from({ length: to - from }, (_, k) => {
                  b.random = () => from + k;
                  return Math.max(1, Math.trunc(damageCallback.apply(this, args)));
                });
              }
              return amount;
            } finally { b.random = random; mine.asked = asked; asked = null; }
          };
        }
        try {
          const amount = getDamage.call(this, source, target, ...rest);
          if (typeof amount === 'number' && amount > 0) hits.push(Object.assign(mine, { amount: mine.faces ? Math.max(1, Math.trunc(amount)) : amount, waits: Boolean(move?.flags?.futuremove) && mine.reads.length > 0, drain: move?.drain, recoil: move?.recoil }));
          return amount;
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
        if (event !== 'TryImmunity' || !target?.maxhp || !source?.maxhp) return ask();
        const outer = asked, at = this.log.length, mine = asked = new Set();
        try { return ask(); } finally {
          asked = null;
          const { prng } = this, hps = [target.hp, source.hp], [more, less] = mine.has(target) && mine.has(source) ? [[2, 1], [1, 2]].map(([one, other]) => {
            [target.hp, source.hp] = [one, other];
            this.prng = prng.clone();
            try { return ask(); } finally { [target.hp, source.hp] = hps; this.prng = prng; }
          }) : [];
          asked = outer;
          if (more !== less) weighed.push({ turn: this.turn, at, target, source, hp: target.hp, max: target.maxhp, left: source.hp, of: source.maxhp });
        }
      };
      // Actions, and effects on the whole field, that only the Speeds of two Pokemon put in
      // order. Under Trick Room the slower one goes first.
      const { speedSort, fieldEvent } = b;
      let field = false;
      b.fieldEvent = function (...args) {
        const outer = field;
        field = true;
        try { return fieldEvent.apply(this, args); } finally { field = outer; }
      };
      b.speedSort = function (list, ...by) {
        speedSort.call(this, list, ...by);
        // Nothing shows who picked a team first.
        const ours = !by.length && list[0]?.choice !== 'team' && (list[0]?.choice || field);
        field = false;
        const paceOf = ({ pokemon, effectHolder, speed }) => {
          const mon = pokemon || effectHolder, ask = speeds.get(mon);
          if (!ask) return;
          // Two effects on one Speed are asked in an order Showdown can draw.
          const { prng } = this;
          this.prng = prng.clone();
          try { const own = ask(); return { mon, own, speed, turned: own !== speed, stat: mon.storedStats.spe, species: mon.species.name }; } finally { this.prng = prng; }
        };
        const pairOf = (first, second) => {
          if ((first.order || 0) !== (second.order || 0) || (first.priority || 0) !== (second.priority || 0)) return;
          const [one, other] = [first, second].map(paceOf);
          if (!one || !other || one.mon === other.mon || one.turned !== other.turned) return;
          return { turn: this.turn, at: this.log.length, pair: (one.turned ? [other, one] : [one, other]).map(({ mon, own, stat, species }) =>
            ({ slot: mon.transformed && copied.has(mon) ? copied.get(mon) : owners.get(mon), by: own / stat, value: stat, species })) };
        };
        // Two that both have yet to act are put in order again, a tie by another draw: only the last of those shows.
        if (ours && list[0]?.choice) for (const entry of sorted) if (entry.turn === this.turn && entry.acts.every(action => list.includes(action))) entry.redone = true;
        for (let i = 1; ours && i < list.length; i++) {
          const found = pairOf(list[i - 1], list[i]);
          if (found) sorted.push(Object.assign(found, { acts: [list[i - 1], list[i]] }));
        }
        if (this.turn !== lastTurn || !crossed.every(Boolean) || crossed[0] === crossed[1]) return;
        const [should, did] = crossed.map(who => list.findIndex(action => acts(action, who)));
        if (did >= 0 && should > did) queued.push(pairOf(list[should], list[did]));
      };
      // What an effect deals or heals, before it is cut to a whole number. Some take a share
      // that was cut already a number of times (Toxic).
      const { clampIntRange } = b;
      let clamped = null;
      b.clampIntRange = function (amount, ...range) {
        const got = clampIntRange.call(this, amount, ...range);
        clamped = { amount, got, at: this.log.length, event: this.event };
        return got;
      };
      for (const by of ['damage', 'heal']) {
        const inner = b[by];
        b[by] = function (amount, target = this.event?.target, ...args) {
          const outer = portion, same = clamped?.event === this.event && clamped.at === this.log.length && clamped.got > 0, times = same ? amount / clamped.got : 0;
          portion = !target?.maxhp ? null : times && Number.isInteger(times) ? { share: clamped.amount / target.maxhp, times } : { share: amount / target.maxhp, times: 1 };
          clamped = null;
          // Some give back a share of all that a move dealt, here with a single hit (Shell Bell).
          const { totalDamage } = this.activeMove || {}, dealt = totalDamage > 0 && amount > 0 ? hits.filter(x => x.used === this.activeMove && !x.behind) : [];
          if (portion && by === 'heal' && dealt.length === 1 && dealt[0].source === target && Object.values(this.effect || {}).some(fn => typeof fn === 'function' && /\.totalDamage\b/.test(String(fn)))) {
            portion.dealt = [1, totalDamage / amount];
          }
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
      for (const mon of b.getAllPokemon()) {
        const slot = slots.find(x => mon.set === b.sides[x.s].team[x.i]);
        if (slot) owners.set(mon, slot);
        const { transformInto, calculateStat, getStat, addVolatile } = mon;
        // Another can have made the Substitute it stands behind (Shed Tail).
        mon.addVolatile = function (...args) {
          const added = addVolatile.apply(this, args), made = this.volatiles.substitute;
          if (made) made.madeBy ??= { who: `${this.side.id} ${this.name}`, max: this.maxhp };
          return added;
        };
        speeds.set(mon, () => getStat.call(mon, 'spe', false, false));
        let { hp } = mon;
        Object.defineProperty(mon, 'hp', { configurable: true, enumerable: true, set(value) { hp = value; }, get() { asked?.add(mon); return hp; } });
        // The whole of a heal, before it is cut at the maximum.
        const { heal, damage } = mon;
        mon.damage = function (...args) {
          portions.set(b.log.length, portion);
          return damage.apply(this, args);
        };
        mon.heal = function (amount, ...args) {
          // Some are a stat the move has just read (Strength Sap).
          portions.set(b.log.length, portion || { share: amount / this.maxhp, times: 1 });
          healed.set(b.log.length, { amount, by: !current && read && read.move === b.activeMove && read.value === amount ? read : null, raised: raised?.made === amount ? raised : null, dealt: portion?.dealt });
          raised = null;
          return heal.call(this, amount, ...args);
        };
        mon.transformInto = function (other, ...args) {
          const from = copied.get(other) || owners.get(other);
          const done = transformInto.call(this, other, ...args);
          if (done) copied.set(mon, from);
          return done;
        };
        mon.getStat = function (stat, ...args) {
          const value = getStat.call(this, stat, ...args);
          if (!current && b.activeMove) read = { move: b.activeMove, of: this, stat, value };
          if (!current && b.event && b.effect?.id) {
            const key = `${b.log.length} ${b.event.id} ${b.effect.id}`;
            if (!compared.has(key)) compared.set(key, { turn: b.turn, at: b.log.length, event: b.event.id, read: [] });
            compared.get(key).read.push({ slot: mon.transformed && copied.has(mon) ? copied.get(mon) : slot, stat, value,
              by: value / this.storedStats[stat], species: this.species.name });
          }
          return value;
        };
        mon.calculateStat = function (stat, ...args) {
          const asker = current, value = calculateStat.call(this, stat, ...args);
          asker?.reads.push({ slot: mon.transformed && copied.has(mon) ? copied.get(mon) : slot, stat,
            value: this.storedStats[stat], species: this.species.name, made: [{ value, made: value, apply: x => x }] });
          return value;
        };
      }
    }
    const log = stream.battle.log, found = [], lines = [], starts = new Map([[0, 0]]);
    const shownBy = (turn, i) => battleLines(extractChannelMessages(log.slice(starts.get(turn), i).join('\n'), [channel])[channel]).length;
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
      // Held at 1 HP. Where the log shows an ordinary hit, that one is a line sooner.
      const held = heldHit([log[i - 1], log[i + 1]], 0) && (heldHit(turns[turn] || [], index - 1) ? 'both' : 'here');
      if (held === 'here') index--;
      // The two lines of a move that sets the HP of both go together.
      if (turn === lastTurn && index > lastIndex && !(index === lastIndex + 1 && p[1] === '-sethp' && lines.at(-1)?.kind === '-sethp' && lines.at(-1).index === lastIndex)) break;
      const line = heldHit(turns[turn] || [], index) || turns[turn]?.[index] || '', shown = line.split('|');
      const [now, max] = tokenOf(log[i + 1]).split('/').map(Number);
      lines.push({ at: i + 1, turn, index, held, kind: p[1], who: `${identSide(p[2])} ${identName(p[2])}`, now, max: max || 0,
        line: shown[1] === p[1] && identSide(shown[2]) === identSide(p[2]) && identName(shown[2]) === identName(p[2]) ? line : '' });
    }
    // Through Gen 4 a delayed hit (Doom Desire) is worked out when the move is used.
    for (const hit of hits) {
      const used = !hit.reads.length && hits.findLast(x => x.turn < hit.turn && x.waits && x.amount === hit.amount);
      if (used) Object.assign(hit, { reads: used.reads, roll: used.roll, rolled: used.rolled, base: used.base, rolledAt: used.rolledAt });
    }
    for (const hit of hits) {
      const who = `${hit.target.side.id} ${hit.target.name}`;
      const line = lines.find(x => x.at >= hit.at && x.kind === '-damage' && x.who === who);
      // Something else can have changed what the hit took: a Focus Sash, a cap.
      if (line?.turn === hit.turn && line.now === Math.max(0, hit.hp - hit.amount)) line.hit ??= hit;
      else if (line?.held && line.turn === hit.turn && hit.amount >= hit.hp) line.hit ??= hit;
      // A share of the HP it had is the same share of any other (Super Fang).
      if (line?.hit === hit && !line.held && hit.asked?.size === 1 && hit.asked.has(hit.target)) line.portion = shareStep(hit.hp, -hit.amount);
    }
    for (const line of lines) {
      const { returns, amount } = line.hit || {}, dealt = returns && !line.held && lines.find(x => x.hit === returns);
      if (dealt) line.back = { dealt, hit: returns, part: amount / returns.amount, sign: -1, step: shareStep(returns.amount, -amount) };
    }
    // Between two hits a Pokemon gains and loses known shares of its maximum, so
    // every HP printed there narrows the one behind all of them.
    const latest = new Map();
    for (const line of lines) {
      const last = latest.get(line.who), max = line.max || last?.max;
      const shown = line.line && shareOf(tokenOf(line.line), printed);
      line.healed = line.kind === '-heal' ? healed.get(line.at - 1) : undefined;
      const apart = !last || line.hit || max !== last.max || !line.now || line.now === max || line.kind === '-sethp' || line.healed?.by || line.healed?.dealt ||
        /\[from\] (?:drain|Recoil)/.test(log[line.at]);
      line.max = max;
      line.stay = apart ? { from: -Infinity, to: Infinity, rows: [], steps: [] } : last.stay;
      const stepOf = (max, by, ...rest) => raisedStep(line.healed?.raised, max, by, ...rest);
      if (!apart) line.stay.steps.push(stepOf(max, line.now - last.now, ...(line.kind === '-heal' && !/\[from\]/.test(log[line.at]) ? [undefined, true] : [portions.get(line.at - 1)])));
      line.step = line.stay.steps.length;
      line.shift = apart ? 0 : last.shift + (line.now - last.now) / max;
      line.last = last;
      // A heal that reached the maximum was cut there.
      line.by = line.healed && line.now === max ? line.healed.amount : line.now - last?.now;
      const cutAt = line.now === max && !line.healed;
      // A drain or a recoil is a share of the hit before it, shown out of the other
      // maximum. Off a knockout it goes by the HP that was left, and off a hit that was
      // held at 1 HP by all but that one. Struggle's, printed in lower case, is a share of
      // its own maximum.
      const shares = line.healed?.dealt || /\[from\] (?:drain|Recoil)/.test(log[line.at]), own = shares && hits.findLast(x => x.at < line.at && x.turn === line.turn && `${x.source?.side.id} ${x.source?.name}` === line.who && x.amount > 0);
      const before = shares && lines.slice(0, lines.indexOf(line)).findLast(x => x.hit), broken = own?.behind && before?.hit !== own && own;
      // No line shows a hit on a Substitute, so the one before it is another's.
      const dealt = !broken && before;
      if (dealt?.turn === line.turn && (!dealt.now || dealt.held) && last && line.now && !cutAt) {
        dealt.spent = line;
        line.left = dealt;
      } else if (dealt?.turn === line.turn && last && line.now && !cutAt) {
        line.shared = { dealt, hit: dealt.hit, part: Math.abs(line.by) / dealt.hit.amount, sign: Math.sign(line.by) };
      }
      // What Leech Seed takes from one Pokemon is a share of that one's maximum, and
      // the other gains as much. Such a line says how many times the one is the other,
      // read from the HP between two of them.
      const from = lines[lines.indexOf(line) - 1], gift = from?.kind === '-damage' && line.kind === '-heal' && /\|\[silent\]/.test(log[line.at]) &&
        String(/\[of\] (p[12])[a-d]: ([^|]+)/.exec(log[from.at])?.slice(1).join(' ')) === line.who;
      if (gift && last && from.now && !cutAt) line.gift = from;
      const giver = wished(log[line.at], stream.battle.dex)?.replace(/^(p\d).: /, '$1 '), lender = giver && latest.get(giver);
      if (lender?.max && last && !cutAt) line.gift = { who: giver, max: lender.max };
      // What a drain or a recoil takes off a Substitute that breaks is a share of the quarter of the
      // maximum of the one that made it, if nothing hit it before.
      if (broken && last && broken.amount >= broken.behind && broken.behind === Math.floor(broken.maker?.max / 4)) {
        const by = line.now - last.now, [part, of] = (by > 0 ? broken.drain : broken.recoil) || [], { raised, amount } = line.healed || {};
        const share = cut => max => Math.max(1, cut(Math.floor(max / 4) * part / of));
        const cuts = part ? [Math.ceil, Math.floor, Math.round].map(share).filter(cut => cut(broken.maker.max) === (raised?.value ?? amount ?? -by)) : [];
        if (cuts.length) line.gift = { ...broken.maker,
          amounts: max => cuts.map(cut => (raised ? raised.apply(cut(max)) : cut(max))) };
      }
      // That is no share of its own maximum, but one of whatever maximum the giver can have.
      if (line.gift && !apart) {
        const [mon, slot] = [...owners].find(([mon]) => `${mon.side.id} ${mon.name}` === line.gift.who) || [];
        const by = stepOf(line.gift.max, line.now - last.now);
        const room = !mon || slot.pinned || slot.max ? 0 : Math.ceil(0.63 * mon.level);
        line.stay.steps[line.step - 1] = () => (room ? [by(Math.max(1, line.gift.max - room)), by(line.gift.max + room)] : line.now - last.now);
      }
      const cut = apart || line.gift;
      line.own = cut ? { stay: { from: -Infinity, to: Infinity }, shift: 0 } : { stay: last.own.stay, shift: last.own.shift + (line.now - last.now) / max };
      if (shown) {
        line.stay.rows.push({ shown, step: line.step });
        for (const { stay, shift } of [line, line.own]) {
          const from = Math.max(stay.from, shown[0] - shift), to = Math.min(stay.to, shown[1] - shift);
          // No HP prints all of them under this maximum.
          if (from <= to) Object.assign(stay, { from, to });
        }
        line.shown = line.own.shown = shown;
      }
      latest.set(line.who, line);
    }
    const behind = ({ stay, shift, shown }) => {
      const share = [stay.from + shift, stay.to + shift];
      return share.every(Number.isFinite) && (!shown || share[0] <= shown[1] && share[1] >= shown[0]) ? share : shown;
    };
    // The least and the most HP it can have had there under a maximum, in whole numbers.
    // Nothing where none prints every line up to the next hit.
    const wholes = ({ stay: { rows, steps }, step }, max) => {
      const sums = [[0, 0]];
      for (const step of steps) {
        const by = step(max), [low, high] = Array.isArray(by) ? by : [by, by], last = sums.at(-1);
        sums.push([last[0] + low, last[1] + high]);
      }
      let [least, most] = [1, max];
      for (const { shown: [from, to], step: at } of rows) {
        const [low, high] = [0, 1].map(k => sums[step][k] - sums[at][k]).sort((a, b) => a - b);
        least = Math.max(least, Math.ceil(from * max - 1e-6) + low);
        most = Math.min(most, Math.floor(to * max + 1e-6) + high);
      }
      return least <= most ? [least, most] : null;
    };
    const holders = new Map([...owners].map(([mon, slot]) => [`${mon.side.id} ${mon.name}`, slot]));
    // Half of an even hit is the same however a half is cut. Another drain or recoil says how
    // it is, also one of another trial.
    const cutting = sign => halves[sign] ??= cutsIn(stream.battle)[sign];
    const partOf = (line, hit, gained) => line.healed?.dealt || (gained ? hit.drain : hit.recoil);
    const cutsOf = (line, sign) => (line.healed?.dealt ? CUTS.slice(0, 1) : cutting(sign));
    for (const { by, healed, shared, left } of lines) {
      const hit = (shared || left)?.hit, sign = Math.sign(by), [part, of] = hit && (sign > 0 ? hit.drain : hit.recoil) || [], whole = shared ? hit.amount : hit?.hp - left?.now;
      if (!part || healed?.dealt || !(whole > 0)) continue;
      const size = healed?.raised?.value ?? Math.abs(by), fit = cutting(sign).filter(cut => Math.max(1, cut(whole * part / of)) === size);
      if (fit.length) halves[sign] = fit;
    }
    for (const line of lines) {
      const { last, turn, index, back } = line, shared = back || !line.hit && line.shared, hit = shared?.hit || line.hit, was = hit && last && behind(last), is = hit && line.held === 'both' ? [0, 0] : hit && behind(line);
      if (!was || !is) continue;
      const [raises, against] = hit.reads;
      if (shared) {
        const [from, to] = shared.sign > 0 ? [is[0] - was[1], is[1] - was[0]] : [was[0] - is[1], was[1] - is[0]];
        const { dealt } = shared, share = partOf(line, hit, shared.sign > 0), full = shared.sign > 0 ? FULL.test(tokenOf(line.line)) : is[1] === 0;
        const step = line.part = back?.step || raisedStep(line.healed?.raised, hit.amount, line.by, share && { share: share[0] / share[1], times: 1 }, cutsOf(line, shared.sign)), amounts = hit.raw && hit.roll && amountsOf(hit);
        found.push({ key: `${turn}|${index}`, turn, index, target: holders.get(line.who), max: line.max, raises, against,
          top: hit.amount * shared.part / (hit.roll || 1), low: hit.roll ? low : 1, takes: [from - 1 / line.max, full ? Infinity : to + 1 / line.max],
          ...(amounts && is[1] > 0 && { exact: { of: `${dealt.turn}|${dealt.index}`, room: max => {
            const [was, is] = [wholes(last, max), wholes(line, max)];
            return was && is && (shared.sign > 0 ? [is[0] - was[1], full ? Infinity : is[1] - was[0]] : [was[0] - is[1], was[1] - is[0]]);
          }, amounts: (...at) => amounts(...at).map(x => [step(x)].flat().map(Math.abs)) } }) });
        // It is a share of the same roll the hit had, so whatever that one was, the
        // two lines say how many times the one maximum is the other.
        const [had, left] = [shared.dealt.last, shared.dealt].map(x => x && behind(x));
        if (had && left && had[1] > left[0]) {
          found.push({ key: `${turn}|${index}|share`, turn, index, target: holders.get(line.who), max: line.max,
            given: { slot: owners.get(hit.target), value: hit.max }, top: (had[1] - left[0]) * hit.max * shared.part,
            low: Math.max(0, had[0] - left[1]) / (had[1] - left[0]), takes: [from - 1 / line.max, full ? Infinity : to + 1 / line.max] });
        }
        continue;
      }
      const own = hit.asked?.has(hit.target), other = hit.asked?.has(hit.from.mon) && hit.from;
      // A share of the HP it has is the same share of any maximum (Super Fang).
      if (own && !other) continue;
      if (other) {
        const user = `${other.mon.side.id} ${other.mon.name}`, seen = lines.slice(0, lines.indexOf(line)).findLast(x => x.who === user);
        const had = seen && behind(seen) || [other.hp / other.max, other.hp / other.max];
        // What it takes, or what it leaves where both are asked for, is the user's HP.
        found.push({ key: `${turn}|${index}`, turn, index, target: owners.get(hit.target), max: hit.max, leaves: Boolean(own),
          given: { slot: owners.get(other.mon), value: other.max }, top: had[1] * other.max, low: had[0] / had[1],
          // The user's HP is a whole number already, so nothing is cut here.
          takes: own ? [is[0] - 1e-6, is[1] + 1e-6] : [was[0] - is[1] - 1e-6, is[1] === 0 ? Infinity : was[1] - is[0] + 1e-6] });
        continue;
      }
      found.push({ key: `${turn}|${index}`, turn, index, at: hit.at, target: owners.get(hit.target), max: hit.max,
        raises, against, top: hit.faces ? Math.max(...hit.faces) : hit.amount / (hit.roll || 1),
        low: hit.faces ? Math.min(...hit.faces) / Math.max(...hit.faces) : hit.roll ? low : 1,
        // A knockout only says that the hit took no less than was left. Showdown
        // cuts to whole numbers after the roll as well.
        takes: [was[0] - is[1] - 1 / hit.max, is[1] === 0 ? Infinity : was[1] - is[0] + 1 / hit.max],
        // One that reads no stat and rolls no die takes the same from anyone (Seismic Toss).
        ...(line.hit && is[1] > 0 && (hit.raw && hit.roll || !raises && !against && !hit.roll) && { exact: { room: max => {
          const [was, is] = [wholes(last, max), wholes(line, max)];
          return was && is && [was[0] - is[1], was[1] - is[0]];
        }, amounts: hit.roll ? amountsOf(hit) : () => hit.faces || [hit.amount] } }) });
    }
    // Off a knockout, a drain is a share of the HP that was left, which any roll
    // of the hits before can have changed. It says how many times the one maximum is
    // the other.
    for (const line of lines) {
      const { last, left, turn, index } = line, fallen = left?.last;
      const [was, is, had] = [last, line, fallen].map(x => x && behind(x));
      if (!was || !is || !had || !(left.hit.hp > left.now) || !left.hit.max) continue;
      const gained = line.by > 0, between = (was, is) => (gained ? [is[0] - was[1], is[1] - was[0]] : [was[0] - is[1], was[1] - is[0]]);
      const [from, to] = between(was, is), full = gained && FULL.test(tokenOf(line.line)), { raised } = line.healed || {};
      const [part, of] = partOf(line, left.hit, gained) || [], given = left.hit.max;
      // Few whole numbers of HP left give a share that prints every line, and under many maxima none does.
      const sharesOf = part && (hp => cutsOf(line, gained ? 1 : -1).map((cut) => {
        const share = Math.max(1, cut((hp - left.now) * part / of));
        return raised ? raised.apply(share) : share;
      }));
      if (part) line.ofRest = { key: `${left.turn}|${left.index}`, who: holders.get(left.who), sharesOf };
      const amounts = times => {
        const [least, most] = wholes(fallen, Math.round(given * times)) || [1, 0], all = new Set();
        for (let hp = least; hp <= most; hp++) for (const share of sharesOf(hp)) all.add(share);
        return all.size ? [[...all].sort((a, b) => a - b)] : [];
      };
      found.push({ key: `${turn}|${index}`, turn, index, target: holders.get(line.who), max: line.max,
        given: { slot: holders.get(left.who), value: given },
        top: had[1] * given * Math.abs(line.by) / (left.hit.hp - left.now), low: had[0] / had[1],
        takes: [from - 1 / line.max, full ? Infinity : to + 1 / line.max],
        ...(part && { exact: { amounts, room: whole => {
          const [before, after] = [wholes(last, whole), wholes(line, whole)], room = before && after && between(before, after);
          return room && [room[0], full ? Infinity : room[1]];
        } } }) });
    }
    for (const entry of lines) {
      const { turn, index, last, own, gift, who, now, max, line, healed, kind } = entry;
      const was = gift && behind(last.own), is = gift && behind(own);
      // Shown at full HP it can have been any more.
      if (was && is) {
        const gained = kind === '-heal', dealt = healed?.amount || Math.abs(now - last.now), given = gift.max, full = gained && FULL.test(tokenOf(line));
        const between = (was, is) => (gained ? [is[0] - was[1], is[1] - was[0]] : [was[0] - is[1], was[1] - is[0]]), takes = between(was, is);
        // Both shares can lie within what the lines show where no whole number of HP does.
        const step = gift.amounts || raisedStep(healed?.raised, given, dealt, portions.get((gift.at ?? entry.at) - 1)?.share);
        found.push({ key: `${turn}|${index}`, turn, index, target: holders.get(who), max, gained,
          given: { slot: holders.get(gift.who), value: given }, top: dealt, low: 1,
          takes: [takes[0] - 1 / max, full ? Infinity : takes[1] + 1 / max],
          exact: { room: whole => {
            const [before, after] = [wholes(last, whole), wholes(entry, whole)], room = before && after && between(before, after);
            return room && [room[0], full ? Infinity : room[1]];
          }, amounts: times => [[step(Math.round(given * times))].flat().map(Math.abs)] } });
      }
    }
    // A heal by a stat says how that one compares with the maximum.
    for (const { turn, index, last, own, who, max, line, healed: { by, amount } = {} } of lines) {
      const was = by && last && behind(last.own), is = by && behind(own), slot = by && (by.of.transformed && copied.get(by.of) || owners.get(by.of));
      if (!was || !is || !slot) continue;
      found.push({ key: `${turn}|${index}`, turn, index, target: holders.get(who), max, gained: true,
        raises: { slot, stat: by.stat, value: by.of.storedStats[by.stat], species: by.of.species.name }, top: amount, low: 1,
        takes: [is[0] - was[1] - 1 / max, /^(\d+)\/\1$/.test(tokenOf(line)) ? Infinity : is[1] - was[0] + 1 / max] });
    }
    // A Substitute shows no amount, only whether the hit was at least what it had left.
    for (const hit of hits) {
      if (!hit.behind || !starts.has(hit.turn)) continue;
      const who = `${hit.target.side.id} ${hit.target.name}`;
      const at = log.findIndex((line, i) => i >= hit.at && /^\|(?:move|turn|-(?:activate|end|damage))\|/.test(line));
      const played = SUBSTITUTE.exec(log[at]);
      if (!played || `${identSide(played[2])} ${identName(played[2])}` !== who) continue;
      const index = indexOf(hit.turn, at), shown = SUBSTITUTE.exec(turns[hit.turn]?.[index]);
      if (!shown || shown[2] !== played[2] || hit.turn === lastTurn && index > lastIndex) continue;
      const [raises, against] = hit.reads;
      found.push({ key: `${hit.turn}|${index}`, turn: hit.turn, index, target: owners.get(hit.target), max: hit.max,
        raises, against, top: hit.amount / (hit.roll || 1), low: hit.roll ? low : 1,
        takes: shown[1] === 'end' ? [hit.behind / hit.max, Infinity] : [0, (hit.behind - 1) / hit.max] });
    }
    // A move that only reaches a target with more HP than its user's (Endeavor) says which of
    // the two had more, and with it how many times the one maximum is the other.
    for (const { turn, at, target, source, hp, max, left, of } of weighed) {
      const index = indexOf(turn, at), line = turns[turn]?.[index] || '', who = `${target.side.id} ${target.name}`;
      if (turn === lastTurn && index > lastIndex || !starts.has(turn)) continue;
      const [, kind, whom, rest] = line.split('|'), refused = kind === '-immune' && !rest;
      if (!refused && !/^-(?:damage|activate|end)$/.test(kind) || `${identSide(whom)} ${identName(whom)}` !== who) continue;
      const [had, was] = [[source, left / of], [target, hp / max]].map(([mon, share]) => {
        const last = lines.findLast(x => x.at < at && x.who === `${mon.side.id} ${mon.name}`);
        return last && behind(last) || [share, share];
      });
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
    }
    // Two lines that set HP together leave both with the same HP, each shown out of its
    // own maximum: one shown as full can have been given more than it takes.
    const splits = [];
    for (const [i, line] of lines.entries()) {
      const pair = [lines[i - 1], line];
      if (!pair.every(x => x?.kind === '-sethp' && x.line && holders.get(x.who)) || pair[0].who === line.who || pair[0].turn !== line.turn) continue;
      const key = `${line.turn}|${line.index}`, both = sharing(log[line.at], stream.battle.dex), left = both && pair.every(x => x.last?.now) && both(...pair.map(x => x.last.now));
      splits.push(Object.assign(pair.map(x => {
        const [low, high] = shareOf(tokenOf(x.line), printed);
        return { slot: holders.get(x.who), shown: [low, high >= 1 ? Infinity : high], max: x.max, body: bodyAt(holders.get(x.who), x.max) };
      }), { key }));
      // What each had before says how much that was.
      if (left && pair.every((x, i) => Math.min(x.max, left[i]) === x.now)) pair.forEach((x, i) => { x.meets = { key, first: !i, both, other: pair[1 - i] }; });
    }
    for (const line of lines) {
      const slot = holders.get(line.who);
      Object.assign(line, { room: behind(line), slot, body: bodyAt(slot, line.max) });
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
    const settled = ({ turn, at, event }) => turn < lastTurn || turn === lastTurn && event === 'ModifyMove' && indexOf(turn, at) < lastIndex;
    const ranks = [...alone.filter(settled).map(entry => rankOf(entry)).filter(rank => rank.others.length),
      ...added.filter(({ turn }) => turn < lastTurn).map(entry => sumOf(entry))];
    // The line names the stat itself, or one of the two ways that a choice between two went.
    const named = /(atk|def|spa|spd|spe)(?=\||$)/, line = turns[lastTurn]?.[lastIndex] || '', stat = named.exec(line)?.[1];
    const chosen = ({ turn, at }) => turn === lastTurn && lastIndex - indexOf(turn, at) >= 0 && lastIndex - indexOf(turn, at) <= 1;
    const choice = stat && alone.findLast(chosen), summed = stat && !choice && added.findLast(chosen);
    const turned = summed ? sumOf(summed, true) : choice && rankOf(choice, (stats, top) => (stats.some(x => x.stat === stat) ? stats.findIndex(x => x.stat === stat) : stats.length === 2 ? 1 - top : -1));
    // The one time that asks the most of each two.
    const paces = new Map(), overtaken = queued.findLast(entry => !entry || indexOf(entry.turn, entry.at) <= lastIndex);
    const keep = ({ turn, at, pair: [fast, slow] }) => {
      if (turn === lastTurn && indexOf(turn, at) > lastIndex || fast.slot === slow.slot) return;
      const key = [fast, slow].map(({ slot, species, value }) => `${slot?.side}:${slot?.i}:${species}:${slot ? '' : value}`).join(), was = paces.get(key);
      if (!was || slow.by / fast.by > was.slow.by / was.fast.by) paces.set(key, { fast, slow, key, asked: was?.asked || at === overtaken?.at });
    };
    // The two that acted in the wrong order say it the other way round, also of an order
    // before that which can have shown nothing.
    const [faster, slower] = overtaken?.pair || [];
    const denied = ({ turn, pair: [fast, slow] }) => overtaken && fast.slot === slower.slot && slow.slot === faster.slot &&
      (turn === lastTurn || fast.by / slow.by <= slower.by / faster.by + 1e-9);
    for (const entry of sorted) if (!entry.redone && !denied(entry)) keep(entry);
    if (overtaken) keep(overtaken);
    // Every line of a Pokemon under one maximum in turn: the hit, the share or the rest that led there,
    // the last only by the HP it shows. One that this trial does not bear out says nothing.
    const exact = new Map(found.filter(hit => hit.exact).map(hit => [`${hit.key} ${hit.target?.side}:${hit.target?.i}`, hit])), chains = [], open = new Map();
    for (const { who, at, turn, index, now, max, last, held, stay, step, shown, portion, meets, ofRest } of lines) {
      const slot = holders.get(who);
      if (!slot || !max) continue;
      let chain = open.get(who);
      if (chain?.max !== max) {
        const body = bodyAt(slot, max), set = sets.get(slot);
        chain = { slot, max, body, items: [] };
        open.set(who, chain);
        if (body && hpAt(stream.battle, stream.battle.dex.species.get(body), set, set.evs.hp) === max) chains.push(chain);
      }
      const by = now - (last?.now ?? now), some = Math.abs(by), hit = !held && exact.get(`${turn}|${index} ${slot.side}:${slot.i}`), share = step ? stay.steps[step - 1] : null;
      chain.items.push({ at, place: `${turn}|${index}`, shown, gain: by > 0, ...(meets && { meets }), ...(ofRest && { ofRest }), ...(hit && some && hit.exact.amounts && hit.exact.amounts(1).flat().includes(some) ? { key: hit.key } : portion ? { portion } :
        !hit && share && [share(max)].flat().sort((a, b) => a - b).every((x, i, all) => (i ? x >= by : x <= by) || all.length === 1 && x === by) && { share }) });
    }
    return { hits: found, lines, ranks, turned, paces: [...paces.values()], overtaken: Boolean(overtaken), chains, splits };
  } finally { stream.destroy(); await drain; }
}

// The simplest fraction from one number up to another: what a rolled amount was
// multiplied by, going by the whole number that came out.
function simplest(from, to) {
  const whole = Math.floor(from);
  if (whole === from || whole + 1 < to) return whole === from ? whole : whole + 1;
  return whole + 1 / simplest(1 / (to - whole), 1 / (from - whole));
}

// The ways a share is cut to a whole number: down, or to the nearest with a half either way.
const CUTS = [Math.floor, x => Math.floor(x + 0.5), x => Math.ceil(x - 0.5)];

// The ways left to cut a drain (1) and a recoil (-1) in the generation of a battle: Showdown
// is asked once what hits of a few amounts give, on Pokemon with nothing to change them.
const CUTS_OF = new Map();
function cutsIn({ format, dex, p1 }) {
  if (!CUTS_OF.has(dex.currentMod)) {
    const team = [{ species: p1.team[0].species, ability: 'No Ability', item: '', moves: ['tackle'], evs: {}, ivs: {}, level: 100 }];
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
      CUTS_OF.set(dex.currentMod, { [-1]: left(recoiled), 1: left(drained) });
    } finally { model.destroy(); }
  }
  return CUTS_OF.get(dex.currentMod);
}

// What a loss or a gain that is a share of the maximum comes to under another one. `exact` is
// what Showdown asked for before it was cut: a share, and how many times. A share is cut down,
// but one that a move heals (`near`, or the ways left for it) can be cut to the nearest whole
// number, a half either way: then the least and the most that each way that gave this one gives.
function shareStep(max, by, exact, near = false) {
  const size = Math.abs(by), cuts = near === true ? CUTS : near || CUTS.slice(0, 1);
  const cutAs = (share, times = 1) => {
    const whole = cuts.map(cut => x => times * Math.max(1, cut(x * share + (cut === Math.floor ? 1e-9 : 0)))), same = whole.filter(cut => cut(max) === size);
    if (same.length) return other => {
      const all = same.map(cut => Math.sign(by) * cut(other));
      return near ? [Math.min(...all), Math.max(...all)] : all[0];
    };
  };
  const { share, times } = exact || {}, simple = share > 0 && (near || Array.from({ length: 48 }, (_, i) => i + 1).some(q => Math.abs(share * q - Math.round(share * q)) < 1e-9));
  const asked = simple && cutAs(share, times);
  if (asked) return asked;
  for (let q = 1; size && q <= max; q++) {
    for (const p of new Set([Math.ceil(size * q / max - 1e-9), ...(near ? [Math.round(size * q / max)] : [])])) {
      const found = p && cutAs(p / q);
      if (found) return found;
    }
  }
  return () => by;
}

// The same where something made more of that share once it was cut.
function raisedStep(raised, max, by, ...rest) {
  if (!raised) return shareStep(max, by, ...rest);
  const step = shareStep(max, raised.value, ...rest);
  return other => {
    const cut = step(other);
    return Array.isArray(cut) ? cut.map(raised.apply) : raised.apply(cut);
  };
}

// What makes one whole number of another: the least fraction that does, cut down, of
// the number itself or of 2 more.
function becomes(from, to) {
  if (from === to) return x => x;
  if (from + 2 === to) return x => x + 2;
  for (let q = 1; q <= 4096; q++) {
    for (const more of [0, 2]) {
      const p = Math.ceil(to * q / (from + more) - 1e-9);
      if (p > 0 && p / q * (from + more) < to + 1 - 1e-9) return x => Math.floor((x + more) * p / q + 1e-9);
    }
  }
}

// What each roll of a hit takes at some other times the stats it had, by the same
// changes that Showdown made to this one.
function amountsOf({ raw, base, rolled, steps, amount, reads, cuts = [] }) {
  const run = (from, to, some) => {
    const all = [];
    let at = from;
    for (const { value, made, apply } of some) { all.push(becomes(at, value), apply); at = made; }
    all.push(becomes(at, to));
    return all.every(Boolean) ? x => all.reduce((x, change) => change(x), x) : null;
  };
  const first = run(Math.floor(raw), base, steps.filter(step => !step.rolled)), then = run(rolled, amount, steps.filter(step => step.rolled));
  // What the two stats gave before it was cut the first time. Each was cut as well.
  const [, power, share] = cuts.slice(-4), over = share && Math.round(Math.floor(power) / share), [up, down] = reads;
  const force = up?.made && run(up.value, up.made.at(-1).made, up.made), guard = down?.made && over && run(down.value, over, down.made);
  const rate = force && power / force(up.value), dealt = guard && ((a, d) => Math.floor(Math.floor(rate * force(a) + 1e-6) / Math.max(1, guard(d))) / 50);
  const known = dealt && dealt(up.value, down.value) === raw && dealt;
  // `stats` are the two it is asked for, `rest` what else makes more or less of it.
  return !first || !then ? null : (times, stats, rest = 1) => {
    const whole = first(Math.floor(known && stats ? (rest === 1 ? known(...stats) : (known(...stats) * 50 + 0.5) * rest / 50) : (raw * 50 + 0.5) * times / 50));
    return Array.from({ length: ROLLS }, (_, face) => Math.max(1, then(Math.floor(whole * (100 - face) / 100))));
  };
}

/**
 * Other rolls for the hits of a trial, by the number of their die: the fewest
 * changes that leave every Pokemon with an HP that prints all its lines. The first
 * roll that prints a hit right can leave a point too many for a heal long after it.
 * `refused` holds the ones a play could not keep. Nothing where the trial has them
 * all, or where no rolls do. `under` says what the same hits do at other spreads.
 */
export function fittingRolls(lines, dice, refused = new Set(), under = null) {
  const used = new Set(), faces = new Map();
  for (const { hit } of lines) {
    if (hit?.rolledAt == null) continue;
    hit.die = dice?.find(d => !used.has(d) && d.at === hit.rolledAt && !d.chance && d.from === ROLLS && d.to === -1 &&
      (Math.floor(hit.base * (100 - d.value) / 100) === hit.rolled || Math.abs((100 - d.value) / 100 - hit.roll) < 0.02));
    if (!hit.die) continue;
    used.add(hit.die);
    faces.set(hit.die, hit.die.value);
    const times = simplest(hit.amount / hit.rolled, (hit.amount + 1) / hit.rolled), [amounts] = hit.raw && amountsOf(hit)?.(1) ? [amountsOf(hit)(1)] : [];
    const exact = amounts?.[hit.die.value] === hit.amount && amounts;
    hit.at = face => face === hit.die.value ? hit.amount : exact ? exact[face] : Math.floor(Math.floor(hit.base * (100 - face) / 100) * times + 1e-6);
  }
  // Some generations cut a share of a hit down and some round it. The ones played
  // tell which, as far as they came out differently.
  const partOf = ({ shared: { hit }, now, last }) => {
    const some = Math.abs(now - last.now);
    return [some, simplest((some - 0.5) / hit.amount, (some + 0.5) / hit.amount)];
  };
  const cuts = [Math.floor, Math.round], told = lines.filter(line => line.shared && line.last && line.now !== line.max).flatMap(line => {
    const [some, part] = partOf(line), fit = cuts.filter(cut => cut(line.shared.hit.amount * part + 1e-9) === some);
    return fit.length === 1 ? fit : [];
  });
  const cut = cuts.filter(cut => !told.length || told.includes(cut));
  // What each roll of the hit behind a line can change the HP there by.
  const changeOf = line => {
    const { hit, shared, now, last } = line;
    if (under) return under.change(line);
    if (line.back?.hit.die) return [line.back.hit.die, face => [line.back.step(line.back.hit.at(face))]];
    if (hit) return hit.die && [hit.die, face => [-hit.at(face)]];
    if (!shared?.hit.die) return;
    const { hit: dealt, sign } = shared, [, part] = partOf(line);
    return [dealt.die, face => face === dealt.die.value ? [now - last.now] :
      [...new Set(line.part ? [line.part(dealt.at(face))].flat() : cut.map(cut => sign * Math.max(1, cut(dealt.at(face) * part + 1e-9))))]];
  };
  const fewest = states => [...states.values()].reduce((a, b) => b.changes < a.changes ? b : a);
  // A shared HP change ties the rolls that led to it on both sides.
  const groups = new Map(), paired = new Map();
  for (const [i, line] of lines.entries()) {
    const { who, meets, left, ofRest } = line;
    if (!groups.has(who)) groups.set(who, [who]);
    // The last hit used what was left. Its share and the HP it
    // changes can both vary while the earlier displays stay put.
    const previous = lines[i - 1];
    if (!under && ofRest && left === previous && left.who !== who) {
      paired.set(left, { other: line, amounts: (a, b) => a === left.last.now ? [[left.now, b + line.by]] :
        ofRest.sharesOf(a).map(x => [left.now, b + Math.sign(line.by) * x]) });
    } else if (meets && !meets.first && meets.other === previous) {
      paired.set(previous, { other: line, amounts: (a, b) => [meets.both(a, b) || []] });
    } else continue;
    const own = groups.get(who), other = groups.get(previous.who);
    if (other && other !== own) for (const x of [...other]) { own.push(x); groups.set(x, own); }
  }
  // The fewest changes to the rolls behind the HP of one Pokemon, or of those tied to it, with
  // some of them given. Undefined where no rolls do it.
  const known = new Map(), changeAt = line => { if (!known.has(line)) known.set(line, changeOf(line)); return known.get(line); };
  const follow = (all, given, most = Infinity) => {
    // Each HP they can have after a line, with the fewest changes that lead there, and what the
    // rolls came to that another of them still has to go by (a recoil).
    let states = null;
    const until = new Map();
    if (all.length > 1) lines.forEach((line, n) => { if (all.includes(line.who) && line.last && !line.held) { const die = changeAt(line)?.[0]; if (die) until.set(die, n); } });
    for (const [n, line] of lines.entries()) {
      const k = all.indexOf(line.who);
      if (k < 0 || states?.met === line) continue;
      const { last, now } = line, next = new Map(), maxOf = line => (under ? under.max(line) : line.max), roomOf = line => (under ? line.shown : line.room), max = maxOf(line), room = roomOf(line);
      const shows = (hp, max, room) => !room || hp / max >= room[0] - 1e-9 && hp / max <= room[1] + 1e-9;
      const add = (hp, changes, from, die, face, others) => {
        if (!shows(hp, max, room)) return;
        const hps = from ? from.hps.slice() : all.map(() => null);
        hps[k] = hp;
        for (const [i, hp] of others || []) hps[i] = hp;
        const open = all.length > 1 ? [...from?.open || [], ...(die ? [[die, face]] : [])].filter(([die], i, all) => until.get(die) > n && all.findIndex(x => x[0] === die) === i) : null;
        const key = hps.length > 1 ? `${hps} ${open.map(([die, face]) => `${die.i}:${face}`)}` : hp;
        if (!(next.get(key)?.changes <= changes)) next.set(key, { hps, changes, from, die, face, open });
      };
      // Whether a state leaves a roll free to be that one, and what it adds to the changes.
      const free = (state, die, face) => { const set = state.open?.find(x => x[0] === die); return set ? set[1] === face : !(given.has(die) && given.get(die) !== face || refused.has(`${die.i} ${face}`)); };
      const more = (state, die, face) => Number(face !== die.value && !state.open?.some(x => x[0] === die));
      // The fewest for all that the others can have, where it goes on from any HP.
      const any = () => {
        if (!states || all.length < 2) return [states ? fewest(states) : undefined];
        const best = new Map();
        for (const state of states.values()) { const key = `${state.hps.toSpliced(k, 1)} ${state.open.map(([die, face]) => `${die.i}:${face}`)}`; if (!(best.get(key)?.changes <= state.changes)) best.set(key, state); }
        return best.values();
      };
      const pair = paired.get(line), other = pair ? all.indexOf(pair.other.who) : -1;
      const change = last && (under || now && now !== max) && !line.held && changeAt(line);
      if (other >= 0 && states && [...states.values()].every(({ hps }) => hps[k] && hps[other])) {
        const whole = maxOf(pair.other);
        for (const state of states.values()) {
          for (const [one, two] of pair.amounts(state.hps[k], state.hps[other])) {
            const left = Math.min(two, whole);
            if (one != null && shows(left, whole, roomOf(pair.other))) add(Math.min(one, max), state.changes, state, undefined, undefined, [[other, left]]);
          }
        }
        next.met = pair.other;
      } else if (under) {
        const from = Math.max(1, Math.ceil((room?.[0] ?? now / line.max) * max - 1e-6));
        if (now && line.now === line.max || line.held || !now && !change) for (const before of any()) add(line.held || !now ? now : max, before?.changes || 0, before);
        else if (!states || !change || line.max !== last.max) {
          // From any HP before it, to any that prints the line.
          for (const before of any()) for (let hp = from; hp <= Math.max(from, Math.floor((room?.[1] ?? 0) * max + 1e-6)); hp++) add(hp, before?.changes || 0, before);
        }
        // The rolls that knock it out are those that take all that is left.
        for (const state of change ? states?.values() || [] : []) {
          const hp = state.hps[k];
          if (hp === null) continue;
          for (let face = 0; face < (change[0] ? ROLLS : 1); face++) {
            if (change[0] && !free(state, change[0], face)) continue;
            const changes = state.changes + (change[0] ? more(state, change[0], face) : 0), [least, most] = [change[1](face, hp)].flat().sort((a, b) => a - b).reduce(([low], x) => [low ?? x, x], []);
            if (!now && hp + least <= 0) add(0, changes, state, change[0], face);
            for (let by = least; by <= most; by++) {
              if (now && line.now !== line.max && !line.held && hp + by > 0) add(Math.min(max, hp + by), changes, state, change[0], face);
            }
          }
        }
      } else if (line.spent && states && last) {
        // What was left of it here is what the drain or the recoil went by. What
        // came of it tells the share only to a rounding, except for the HP played.
        const { last: before, now: after, max: whole, room: fits } = line.spent, some = Math.abs(after - before.now);
        const dealt = hp => (hp - now) / (last.now - now), least = hp => (hp === last.now ? some : Math.round(dealt(hp) * (some - 0.5))) / whole;
        const most = hp => (hp === last.now ? some : Math.round(dealt(hp) * (some + 0.5))) / whole;
        const was = before.now / whole;
        for (const state of states.values()) {
          const hp = state.hps[k], [from, to] = after > before.now ? [was + least(hp), was + most(hp)] : [was - most(hp), was - least(hp)];
          if (!fits || to >= fits[0] - 1e-9 && from <= fits[1] + 1e-9) add(now, state.changes, state);
        }
      } else if (!states || !last || max !== last.max || now === max || !now || line.kind === '-sethp') {
        // From any HP before it. The rolls that led there still count.
        for (const before of any()) add(now, before?.changes || 0, before);
      }
      else for (const state of states.values()) {
        const hp = state.hps[k];
        if (!change) add(line.held ? now : hp + now - last.now, state.changes, state);
        else for (let face = 0; face < ROLLS; face++) {
          if (!free(state, change[0], face)) continue;
          for (const by of change[1](face)) {
            if (hp + by > 0) add(hp + by, state.changes + more(state, change[0], face), state, change[0], face);
          }
        }
      }
      if (!next.size) return;
      if (next.size > most) return null;
      states = next;
    }
    const rolls = new Map();
    let at = states && fewest(states);
    if (at?.changes) for (; at; at = at.from) if (at.die) rolls.set(at.die, at.face);
    return rolls;
  };
  // One that no rolls suit under these spreads says nothing about its own.
  const none = new Map(), alone = new Map([...new Set(groups.values())].flatMap(all => {
    const rolls = follow(all, none, all.length > 2 ? 3000 : Infinity);
    if (rolls || all.length < 2) return rolls ? [[all, rolls]] : [];
    // Some rolls can still suit one of them by itself.
    return all.flatMap(who => {
      const own = [who], rolls = follow(own, none);
      groups.set(who, own);
      return rolls ? [[own, rolls]] : [];
    });
  }));
  // A drain, a recoil or a Counter ties the roll of one Pokemon to the HP of another, so that
  // roll has to suit both.
  const tied = new Map(), both = new Map();
  for (const { hit, back, shared: share, who } of lines) {
    const shared = back || !hit && share, die = shared?.hit?.die, struck = die && lines.find(x => x.hit === shared.hit)?.who;
    if (struck && struck !== who && [struck, who].every(x => alone.has(groups.get(x)))) tied.set(die, [struck, who]);
  }
  // Those with the most of them are followed together, as long as few enough HP go together.
  for (const pair of tied.values()) { const key = pair.toSorted().join('|'); both.set(key, { pair, times: (both.get(key)?.times || 0) + 1 }); }
  for (const { pair } of [...both.values()].sort((a, b) => b.times - a.times)) {
    const apart = pair.map(who => groups.get(who)), all = apart.flat();
    if (apart[0] === apart[1]) continue;
    const rolls = follow(all, none, 3000);
    if (rolls === undefined) return null;
    if (!rolls) continue;
    for (const own of apart) alone.delete(own);
    for (const who of all) groups.set(who, all);
    alone.set(all, rolls);
  }
  for (const [die, pair] of tied) { const all = pair.map(who => groups.get(who)); if (all[0] === all[1]) tied.delete(die); else tied.set(die, all); }
  let left = 600;
  const settle = (dice, given, found) => {
    if (!dice.length) return found;
    const [die, ...rest] = dice;
    const wanted = [die.value, ...tied.get(die).map(who => found.get(who).get(die)), ...Array(ROLLS).keys()];
    for (const face of new Set(wanted)) {
      if (face === undefined) continue;
      if (left-- <= 0) return;
      const both = new Map(given).set(die, face), next = new Map(found);
      if (!tied.get(die).every(who => { const rolls = follow(who, both); return rolls && next.set(who, rolls); })) continue;
      const settled = settle(rest, both, next);
      if (settled) return settled;
    }
  };
  const settled = settle([...tied.keys()], none, alone);
  if (!settled) return null;
  for (const rolls of settled.values()) for (const [die, face] of rolls) faces.set(die, face);
  const other = [...faces].filter(([die, face]) => face !== die.value);
  return other.length ? { subs: Object.fromEntries(other.map(([die, face]) => [die.i, face])),
    turns: Object.fromEntries(other.map(([die]) => [die.i, die.mark])) } : null;
}

/**
 * The rolls to start other sets from, `sets`, so that they print the same lines as a
 * trial did with `before`: its hits at the stats and the maxima of those sets, each
 * Pokemon followed from line to line. Undefined where no rolls do.
 */
export function rollsFor(model, { lines }, dice, sets, before, training) {
  const { species } = model.dex, changed = slot => slot && sets[slot.s][slot.i] !== before[slot.s][slot.i], stats = new Map();
  const ivs = set => Object.fromEntries(STAT_IDS.map(s => [s, (training.settled?.(set) ?? set).ivs?.[s] ?? training.ivCap]));
  const now = read => {
    if (!read || !changed(read.slot)) return read?.value ?? 1;
    const { slot, stat } = read, key = `${slot.side}:${slot.i} ${stat} ${read.species}`, set = sets[slot.s][slot.i];
    if (!stats.has(key)) stats.set(key, model.statModify(species.get(read.species || set.species).baseStats, { ...set, ivs: ivs(set) }, stat));
    return stats.get(key);
  };
  const dealt = new Map(), amounts = hit => {
    if (!dealt.has(hit)) {
      const [raises, against] = hit.reads, of = hit.raw && hit.roll ? amountsOf(hit) : !raises && !against && !hit.roll && (() => [hit.amount]);
      const at = [raises, against].map(now);
      dealt.set(hit, of && of(at[0] / at[1] * (against?.value ?? 1) / (raises?.value ?? 1), at).map(x => [x].flat()));
    }
    return dealt.get(hit);
  };
  const maxima = new Map(), max = ({ slot, body, max }) => {
    if (!changed(slot) || !body) return max;
    const key = `${slot.side}:${slot.i} ${body}`, set = sets[slot.s][slot.i];
    if (!maxima.has(key)) maxima.set(key, hpAt(model, species.get(body), set, set.evs.hp));
    return maxima.get(key);
  };
  const change = line => {
    const { back, stay, step } = line, hit = !back && line.hit, shared = back || line.shared, part = back?.step || line.part;
    if (hit?.asked?.size) return line.portion && [null, (face, hp) => line.portion(hp)];
    const all = (hit || shared && part) && amounts(hit || shared.hit), at = face => all[all.length > 1 ? face : 0];
    if (hit) return all && (hit.die || all.length === 1) ? [hit.die, face => at(face).map(x => -x)] : undefined;
    if (shared) return all && part && (shared.hit.die || all.length === 1) ? [shared.hit.die, face => at(face).flatMap(x => part(x))] : undefined;
    return step ? [null, () => stay.steps[step - 1](max(line))] : undefined;
  };
  return fittingRolls(lines, dice, new Set(), { max, change });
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
 * stay, and the maxima do unless `health`; `near` mends spreads that are almost
 * right. `unshown` counts the lines a slot's maximum cannot print, and `ranks` holds
 * the stats that have to stay the largest. With `paces` the Speeds are free as far as
 * those stay in order. `maxima` holds the HP investment of some slots at another value.
 * `gear` holds other items for a slot, or other abilities as a `patch`, each with the times it would have made each hit of.
 * Returns the changed sets by slot, how many hits and compared stats stay `unfit` and how many Speeds `unpaced`.
 */
function control(model, hits, sets, { training, fixed, seed = 1, health = false, near = false, unshown, ranks = [], paces, chains = [], splits: shared = [], maxima, gear, steps = 24000 }) {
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
  // The type of a Hidden Power goes by the IVs, which then stay.
  const under = training.evs ? step * training.ivCap : 0, spent = evs => STAT_IDS.reduce((sum, s) => sum + Math.max(0, evs[s]), -training.budget);
  const lowered = evs => STAT_IDS.filter(s => evs[s] < 0).length;
  // Each as high as the type allows, for as many EVs less, leaves the most to invest.
  const typeOf = ivs => model.dex.getHiddenPower({ ...Object.fromEntries(STAT_IDS.map(s => [s, training.ivCap])), ...ivs }).type;
  const raised = set => STAT_IDS.reduce((set, s) => {
    const iv = set.ivs?.[s] ?? training.ivCap, top = under && training.ivsOf?.(set, s).at(-1) || iv, ev = (set.evs[s] || 0) - (top - iv) * step, ivs = { ...set.ivs, [s]: top };
    return top > iv && ev >= 0 && typeOf(ivs) === typeOf(set.ivs) ? { ...set, evs: { ...set.evs, [s]: ev }, ivs } : set;
  }, set);
  // An event leaves only some of them to choose from, and then the nearest of those counts.
  const ivAt = ({ set, legal }, s, v) => {
    const iv = training.ivCap + Math.min(0, v) / step;
    if (!training.ivsOf) return iv;
    if (!legal.has(s)) legal.set(s, training.ivsOf(set, s));
    return legal.get(s).reduce((best, x) => (Math.abs(x - iv) < Math.abs(best - iv) ? x : best));
  };
  const states = new Map(), linked = [];
  const stateOf = slot => {
    if (!slot || slot.pinned) return null;
    if (!states.has(slot)) {
      const guess = sets[slot.s][slot.i], given = training.settled?.(guess) ?? guess, own = kindOf(given.nature), held = maxima?.has(slot);
      const least = given.moves?.some(move => /^hiddenpower/.test(model.dex.moves.get(move).id)) ? 0 : -under, set = least ? given : raised(given);
      const invested = (s, ev) => { const less = least ? training.ivCap - (set.ivs?.[s] ?? training.ivCap) : 0; return less ? ev - ev % step - less * step : ev; };
      const evs = Object.fromEntries(STAT_IDS.map(s => [s, invested(s, set.evs[s] || 0)])), first = { ...evs };
      if (held) {
        evs.hp = invested('hp', maxima.get(slot));
        let excess = spent(evs);
        for (const s of STAT_IDS.filter(s => s !== 'hp').sort((a, b) => evs[b] - evs[a])) {
          const take = Math.min(Math.max(0, evs[s]), Math.ceil(Math.max(0, excess) / step) * step);
          evs[s] -= take;
          excess -= take;
        }
      }
      states.set(slot, { slot, set, own, held, least, first, evs, nature: own, legal: new Map(), tables: new Map(), hits: [], chains: [],
        worn: 0, gear: [null, ...gear?.get(slot) || []],
        natures: fixed(slot) ? [own] : [...kinds.values()].filter(kind => paces || kind.signs.spe === own.signs.spe) });
    }
    return states.get(slot);
  };
  // The logarithm of a stat by investment, for each effect a nature has on it.
  const tableOf = (state, stat, species) => {
    const key = `${stat} ${species || ''}`;
    if (state.tables.has(key)) return state.tables.get(key);
    const table = [-1, 0, 1].map(() => new Float64Array(under + training.cap + 1));
    const { set, least } = state, forme = model.dex.species.get(species || set.species);
    const by = (v, nature) => {
      const row = table[nature.signs[stat] + 1], at = under + v;
      if (!row[at]) {
        const ev = Math.max(0, v), iv = least ? ivAt(state, stat, v) : set.ivs?.[stat] ?? training.ivCap;
        row[at] = Math.log(stat === 'hp' ? hpAt(model, forme, set, ev, iv) :
          model.statModify(forme.baseStats, { ...set, nature: nature.name, evs: { [stat]: ev }, ivs: { [stat]: iv } }, stat));
      }
      return row[at];
    };
    const read = Object.assign((evs, nature) => by(evs[stat], nature), { by });
    state.tables.set(key, read);
    return read;
  };
  const parts = [];
  for (const hit of hits) {
    const part = { hit, wrong: 0, ends: [], base: Math.log(hit.top / hit.max) };
    for (const [slot, stat, species, value, sign] of [
      hit.raises && [hit.raises.slot, hit.raises.stat, hit.raises.species, hit.raises.value, 1],
      hit.against && [hit.against.slot, hit.against.stat, hit.against.species, hit.against.value, -1],
      health && hit.given && !hit.given.slot?.max && [hit.given.slot, 'hp', hit.given.body, hit.given.value, 1],
      health && !hit.target?.max && [hit.target, 'hp', hit.body, hit.max, -1]].filter(Boolean)) {
      const state = stateOf(slot);
      if (state) part.ends.push({ state, stat, sign, value: Math.log(value), table: tableOf(state, stat, species) });
    }
    if (!part.ends.length) continue;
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
  if (health) for (const split of shared) {
    const ends = split.map(side => ({ state: side.slot.max ? null : stateOf(side.slot), stat: 'hp', sign: 1, value: Math.log(side.max) }));
    const part = { split: split.map((side, k) => [side, ends[k].state]), wrong: 0, ends: ends.filter(end => end.state) };
    for (const end of part.ends) end.table = tableOf(end.state, 'hp', split[ends.indexOf(end)].body);
    if (!part.ends.length) continue;
    parts.push(part);
    meeting.set(split.key, part);
    for (const { state } of part.ends) state.hits.push(part);
  }
  // Only who took part in a hit moves for the others, and the two that acted in the wrong order.
  for (const { asked, fast, slow } of paces || []) if (asked) [fast, slow].forEach(({ slot }) => stateOf(slot));
  // Lines in a row say something of a maximum even where no hit goes by a stat, and so does
  // a single one that takes a share of what is left: half of 273 is never printed as 50%.
  // So do shares of that maximum alone, in a row (Spikes, then Leftovers).
  const says = items => items.some(item => item.portion || item.meets) || items.filter(item => item.key || health && item.share).length > 1;
  const followed = chains.filter(({ items }) => says(items));
  // With one of them goes whoever took the hit that a drain or a recoil there comes from, as
  // only one roll does both.
  const sources = new Set(hits.filter(({ key, exact }) => exact?.of && followed.some(({ items }) => items.some(item => item.key === key))).map(({ exact }) => exact.of));
  followed.push(...chains.filter(chain => !followed.includes(chain) && chain.items.some(({ key }) => sources.has(key))));
  // Nor does it take a hit to see that a maximum never prints a line (1 HP left by Sturdy).
  if (health) for (const chain of chains) if (!chain.slot.max && (followed.includes(chain) || unshown?.(chain.slot)(chain.max))) stateOf(chain.slot);
  // An ability can change the hits of others alone (Friend Guard).
  for (const slot of gear?.keys() || []) stateOf(slot);
  const totals = ranks.filter(rank => rank.sums);
  for (const { slot } of totals.flatMap(({ sums }) => sums.flat())) stateOf(slot);
  if (!states.size) return Object.assign([], { unfit: 0, unpaced: 0, fewest: 0, still: true });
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
  for (const { fast, slow } of paces || []) {
    const part = { wrong: 0, pace: [fast, slow].map(({ slot, by, value, species }) => {
      const state = states.get(slot);
      return state ? { state, stat: 'spe', by, table: tableOf(state, 'spe', species) } : { speed: by * value };
    }) };
    part.ends = part.pace.filter(end => end.state);
    if (part.ends.length) parts.push(part);
    for (const { state } of part.ends) state.hits.push(part);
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
  const told = ranks.filter(rank => !rank.sums).flatMap(({ slot, first, others }) => { const state = stateOf(slot); return state ? [first, ...others].map(({ stat }) => ({ state, stat })) : []; });
  const all = [...states.values()];
  for (const state of all) {
    const missed = health && unshown?.(state.slot), counts = new Map(), body = hits.findLast(hit => hit.target === state.slot)?.body;
    state.missed = missed ? () => {
      const { hp } = state.evs;
      if (!counts.has(hp)) counts.set(hp, missed(Math.round(Math.exp(tableOf(state, 'hp', body)(state.evs, state.nature)))));
      return counts.get(hp);
    } : () => 0;
    state.ranks = ranks.filter(rank => rank.slot === state.slot).map(({ first, others }) => [first, ...others]
      .map(({ stat, species, by, before }) => ({ table: tableOf(state, stat, species), by: Math.log(by), before })));
    state.stats = STAT_IDS.map(stat => tableOf(state, stat, null));
    state.from = state.stats.map(table => table(state.first, state.own));
  }
  // A drain or a recoil comes from the same roll as the hit before it.
  for (const part of parts) {
    part.of = part.hit?.exact?.of && parts.find(({ hit }) => hit?.exact?.amounts && hit.key === part.hit.exact.of);
    for (const { state } of part.of?.ends || []) if (!state.hits.includes(part)) state.hits.push(part);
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
    let rest = worn, force = rest, whole = max;
    for (let i = 0; i < ends.length; i++) {
      const { stat, value, sign } = ends[i], now = asked[i];
      // The maximum it is a share of gives what is dealt, as a stat does.
      if (stat === 'hp' && sign < 0) whole = Math.round(Math.exp(now));
      else {
        force += sign * (now - value);
        if (stat === 'hp') rest += now - value;
        else stats[sign > 0 ? 0 : 1] = Math.round(Math.exp(now));
      }
    }
    exact.rooms ??= new Map();
    if (!exact.rooms.has(whole)) exact.rooms.set(whole, exact.room(whole));
    return part.window = { exact, whole, worn, room: exact.rooms.get(whole), at: [Math.exp(force), stats, Math.abs(rest) < 1e-9 ? 1 : Math.exp(rest)],
      key: (stats[0] || 0) * 2048 + (stats[1] || 0), rest: Math.round(rest * 1e5), loose: exact.loose || Math.abs(worn) > 1e-9 };
  };
  // What each roll takes. With another item Showdown cuts other numbers down, so there anything
  // down to what the next roll takes can be what one does.
  const dealtAt = ({ exact, at, loose }) => {
    const each = exact.amounts(...at);
    return loose ? each.map((x, i) => { const top = [x].flat().at(-1), low = [each[i + 1] ?? x].flat()[0]; return Array.from({ length: Math.max(1, top - low + 1) }, (_, k) => Math.min(low, top) + k); }) : each;
  };
  // The fit, the forward HP path and the backward walk of a shared
  // roll all ask the same window for its amounts.
  const amounts = own => own.amounts ??= dealtAt(own);
  const byRoll = own => own.byRoll ??= amounts(own).map(x => Array.isArray(x) ? x : [x]);
  // What is known for those numbers already, by what else makes more or less of it.
  const memoOf = (exact, name, { rest }) => {
    const maps = exact[name] ??= new Map();
    if (!maps.has(rest)) maps.set(rest, new Map());
    return maps.get(rest);
  };
  const rollsOf = part => {
    if (!part.hit.exact?.amounts) return;
    const own = windowOf(part), first = part.of && windowOf(part.of);
    const { exact, at, whole, room } = own, key = (own.key * 2048 + whole) * 2048 + (first?.room ? first.whole : 0);
    if (!room) return 0;
    const known = memoOf(exact, 'known', own);
    rollQueries++;
    if (!known.has(key)) {
      rollMisses++;
      const dealt = first?.room && dealtAt({ ...first, at });
      known.set(key, amounts(own).filter((x, i) => within(x, room) && (!dealt || within(dealt[i], first.room))).length);
    }
    return known.get(key);
  };
  // One hit leaves the HP that the next one starts from. Each can fit by itself where no HP goes
  // through them all: follow every whole number there from line to line.
  const known = new Map(parts.filter(part => part.hit?.exact?.amounts).map(part => [part.hit.key, part]));
  for (const { slot, max, body, items } of followed) {
    const lines = items.map(({ key, ...item }) => ({ ...item, key, part: key && known.get(key) })), told = lines.filter(line => line.part);
    if (!says(lines.map(line => ({ ...line, key: line.part }))) && !lines.some(line => sources.has(line.key))) continue;
    const state = !slot.max && states.get(slot) || null, chain = { slot, state, lines, told, wholes: new Map(), split: [],
      whole: state ? () => Math.round(Math.exp(tableOf(state, 'hp', body)(state.evs, state.nature))) : () => max };
    linked.push(chain);
    chain.ties = [];
    chain.group = { chains: [chain], known: new Map() };
  }
  // Two that a move left with the HP of both go on from what each had: they are followed together.
  // So are one that was knocked out and one that a share of all it had left went to or was taken from.
  for (const chain of linked) for (const line of chain.lines) {
    const { meets, ofRest } = line;
    if (!meets && !(ofRest && line.part)) continue;
    const other = linked.find(x => x !== chain && (line.with = (meets || x.slot === ofRest.who) && x.lines.find(meets ? x => x.meets?.key === meets.key : ({ place }) => place === ofRest.key)));
    if (!other) continue;
    line.of = other;
    if (!meets) line.with.spent = true;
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
    ties.push(tie);
    for (const x of tie.chains) x.ties.push(tie);
  }
  const apartBy = ({ parts, chains, count }) => {
    if (count) return count();
    const [one, other] = chains.map((chain, i) => chain.rolls?.get(parts[i]) || []);
    return one.length && other.length && !one.some(roll => other.includes(roll)) ? 1 : 0;
  };
  // The backward pass only needs to reach the earliest shared roll.
  for (const chain of linked) if (chain.ties.length) {
    chain.tied = new Set(chain.ties.flatMap(tie => tie.parts));
    chain.firstTie = chain.lines.findIndex(line => chain.tied.has(line.part));
  }
  // The rolls of each tied hit that some HP goes through all lines by, where `reached` holds
  // what each line can leave.
  const rollsAlong = (chain, reached, whole) => {
    const rolls = new Map();
    let live = null;
    for (let i = chain.lines.length - 1; i > 0 && i >= chain.firstTie; i--) {
      const { part, gain, portion } = chain.lines[i], [hps, after] = [reached[i - 1], live || reached[i]];
      live = null;
      if (!after?.goes || !hps) continue;
      const by = part && byRoll(windowOf(part));
      const leads = (was, amount) => { const hp = gain ? was + amount : was - amount; return after.includes(hp) || gain && hp > whole && after.includes(whole); };
      if (part && chain.tied.has(part)) {
        rolls.set(part, by.flatMap((amounts, roll) => (hps.some(was => amounts.some(amount => leads(was, amount))) ? [roll] : [])));
      }
      if (i === chain.firstTie) break;
      const span = chain.wholes.get(whole)[i].by;
      live = hps.filter(was => (portion ? after.includes(was + portion(was)) : part ? by.some(amounts => amounts.some(amount => leads(was, amount))) :
        !span || after.some(hp => hp - was >= span[0] && hp - was <= span.at(-1) || span.at(-1) > 0 && hp === whole && was + span.at(-1) >= whole)));
      live.goes = hps.goes;
    }
    return rolls;
  };
  const amountsAt = part => {
    const own = windowOf(part), sets = memoOf(own.exact, 'sets', own);
    if (!sets.has(own.key)) sets.set(own.key, new Set(amounts(own).flat()));
    return sets.get(own.key);
  };
  // How many times no HP gets from one line to the next, or gets there whatever the hits
  // that go by a stat take, where those are `free`, and whatever others give where `alone`.
  const splits = (chain, free = false, alone = false) => {
    paths++;
    const { group } = chain, all = free ? [chain] : group.chains;
    // Most changes come back to numbers that were followed before.
    let key = '';
    if (!free) for (const x of all) { key += `${x.whole()}`; for (const { part } of x.told) { const own = windowOf(part); key += ` ${own.key},${own.rest}`; } }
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
        x.wholes.set(run.whole, x.lines.map(({ shown, share }) => ({ span: shown && [Math.max(1, Math.ceil(shown[0] * run.whole - 1e-6)), Math.floor(shown[1] * run.whole + 1e-6)],
          by: share && [share(run.whole)].flat().sort((a, b) => a - b) })));
      }
      run.rows = x.wholes.get(run.whole);
    }
    // The next line of one, or of both where they share their HP.
    const step = (chain, run) => {
      const i = run.at++, { part, gain, portion, spent, ofRest, of } = chain.lines[i], { hps } = run, { span, by } = run.rows[i];
      if (spent) run.had = hps;
      // Nothing goes on from a line with another reading, or from a knockout.
      if (!span || span[1] < 1) { run.hps = null; return; }
      const next = run.given || [], rest = ofRest && of && runs.get(of)?.had;
      const amounts = hps && part && !(free && part.ends.some(end => end.stat !== 'hp' || alone && end.state !== chain.state)) && (rest ? new Set(rest.flatMap(ofRest.sharesOf)) : amountsAt(part)), tied = hps && (amounts || by && !part);
      const left = hps && portion && new Set(hps.map(was => was + portion(was)));
      if (!run.given) for (let hp = span[0]; hp <= span[1]; hp++) {
        if (left ? left.has(hp) : !tied || hps.some(was => (amounts ? amounts.has(gain ? hp - was : was - hp) : hp - was >= by[0] && hp - was <= by.at(-1)) ||
          (gain || by?.at(-1) > 0) && hp === run.whole && was + (amounts ? Math.max(...amounts) : by.at(-1)) >= run.whole)) next.push(hp);
      }
      run.given = null;
      // Whether what the line before left leads here.
      next.goes = Boolean(hps && next.length);
      if (!next.length) {
        run.count++;
        run.split.push(...[run.before, part].filter(Boolean));
        for (let hp = span[0]; hp <= span[1]; hp++) next.push(hp);
      }
      if (part) run.before = part;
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
      step(x, run);
    }
    const found = all.map(x => { const { count, split, reached, whole } = runs.get(x); return { count, split, rolls: reached ? rollsAlong(x, reached, whole) : undefined }; });
    if (!free) group.known.set(key, found);
    const own = found[all.indexOf(chain)];
    [chain.split, chain.rolls] = [own.split, own.rolls];
    return own.count;
  };
  // Where two such hits or more tie the same two, the rolls that suit each hit can still leave no HP
  // of both that goes on to the next one. Both are followed together then, where nothing else is wrong.
  const twos = new Map();
  for (const { parts, chains } of ties) {
    const key = chains.map(chain => linked.indexOf(chain)).sort((a, b) => a - b).join();
    if (!twos.has(key)) twos.set(key, { chains: key.split(',').map(i => linked[i]), pairs: [] });
    twos.get(key).pairs.push(parts);
  }
  const eachAt = part => {
    const own = windowOf(part), sets = memoOf(own.exact, 'each', own);
    if (!sets.has(own.key)) sets.set(own.key, byRoll(own));
    return sets.get(own.key);
  };
  for (const { chains, pairs } of twos.values()) {
    if (pairs.length < 2 || chains[0] === chains[1]) continue;
    const firsts = new Set(pairs.map(([part]) => part)), then = new Set(pairs.map(([, part]) => part)), known = new Map(), told = chains.flatMap(chain => chain.told);
    const lines = chains.flatMap((chain, k) => chain.lines.map((line, i) => ({ ...line, k, i }))).sort((a, b) => a.at - b.at || a.k - b.k);
    const simple = ties.filter(tie => !tie.count && tie.chains.every(chain => chains.includes(chain)));
    const tie = { parts: pairs[0], chains, wrong: 0, count: () => {
      if (chains.some(chain => chain.split.length) || simple.some(apartBy)) return 0;
      const wholes = chains.map(chain => chain.whole());
      let key = wholes.join();
      for (const { part } of told) { const own = windowOf(part); key += ` ${own.key},${own.rest}`; }
      if (!known.has(key)) known.set(key, goThrough(wholes));
      const { count, parts } = known.get(key);
      tie.parts = parts;
      return count;
    } };
    // The HP of both and the roll that the next line of the other goes by, as one number.
    const goThrough = wholes => {
      const rows = chains.map((chain, k) => chain.wholes.get(wholes[k]));
      let states = new Set([0]), before = pairs[0][0];
      for (const { k, i, part, gain, portion } of lines) {
        const { span, by } = rows[k][i], next = new Set(), whole = wholes[k];
        const add = (state, hp, roll) => next.add(k ? hp * 4096 + state % 4096 + roll * 16777216 : Math.floor(state / 4096) % 4096 * 4096 + hp + roll * 16777216);
        const each = part && eachAt(part), first = firsts.has(part), second = then.has(part);
        for (const state of states) {
          const was = k ? Math.floor(state / 4096) % 4096 : state % 4096, given = Math.floor(state / 16777216), left = second ? 0 : given;
          if (!span || span[1] < 1) { add(state, 0, left); continue; }
          const shows = hp => hp >= span[0] && hp <= span[1];
          if (was && portion) { const hp = was + portion(was); if (shows(hp)) add(state, hp, left); }
          else if (was && part) {
            const pinned = second && given && given <= each.length;
            for (let roll = pinned ? given - 1 : 0, end = pinned ? given : each.length; roll < end; roll++) {
              for (const some of each[roll]) { const hp = gain ? Math.min(whole, was + some) : was - some; if (shows(hp)) add(state, hp, first ? roll + 1 : left); }
            }
          } else if (was && by) { for (let hp = span[0]; hp <= span[1]; hp++) if (hp - was >= by[0] && hp - was <= by.at(-1) || by.at(-1) > 0 && hp === whole && was + by.at(-1) >= whole) add(state, hp, left); }
          else for (let hp = span[0]; hp <= span[1]; hp++) add(state, hp, left);
        }
        if (!next.size) return { count: 1, parts: [before, part || before] };
        states = next;
        if (part) before = part;
      }
      return { count: 0, parts: pairs[0] };
    };
    ties.push(tie);
    for (const chain of chains) chain.ties.push(tie);
  }
  // How far a hit is, as a share, from what it took whatever its roll. Where some
  // rolls do it, a little for each that does not.
  const off = part => {
    scores++;
    if (part.pace) {
      const [fast, slow] = part.pace.map(({ state, table, by, speed }) => speed ?? by * Math.round(Math.exp(table(state.evs, state.nature))));
      part.wrong = slow > fast + 1e-6 ? Math.log(slow / fast) : 0;
      return part.wrong && part.wrong + 0.03;
    }
    if (part.sums) {
      const [first, other] = part.sums.map(sum => sum.reduce((all, { state, table, by, value }) => all + (value ?? by * Math.round(Math.exp(table(state.evs, state.nature)))), 0));
      part.wrong = other > first || part.before && other === first ? Math.max(Math.log(other / first), 1e-3) : 0;
      return part.wrong && part.wrong + 0.03;
    }
    if (part.split) {
      part.wrong = together(part.split.map(([side, state]) => [state ? maxOf(state, side) : side.max, side])) ? 0 : 1;
      return part.wrong && part.wrong + 0.03;
    }
    let force = wornOf(part);
    for (const { state, table, value, sign } of part.ends) force += sign * (table(state.evs, state.nature) - value);
    const { takes: [from, to], low, floor, ceiling } = part.hit, most = Math.exp(part.base + force), least = most * low;
    part.wrong = 0;
    if (from > most) part.wrong = Math.log(from / most);
    else if (to < least) part.wrong = Math.log(least / Math.max(to, 1e-3));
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
    let sum = 0.02 * state.missed() + torn(state) + 0.01 * Math.max(0, lowered(state.evs) - lowered(state.first)) + (state.worn ? 0.02 : 0);
    for (let i = 0; i < state.stats.length; i++) sum += 0.004 * Math.abs(state.stats[i](state.evs, state.nature) - state.from[i]);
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
      counts.set(at, state.missed() + hits.filter(part => !windowOf(part).room).length +
        linked.reduce((sum, chain) => sum + (chain.state === state ? splits(chain, true, true) : 0), 0));
      state.evs = evs;
    }
    return counts.get(at);
  };
  const printing = state => state.printing ??= (() => {
    let every = [];
    for (let hp = 0; hp <= cap; hp += step) every.push(hp);
    if (every.every(hp => missing(state, hp))) for (let hp = state.least; hp < 0; hp += step) every.push(hp);
    const fewest = Math.min(...every.map(hp => missing(state, hp)));
    return every.filter(hp => missing(state, hp) === fewest);
  })();
  // One held at a maximum can still have any other that prints as many lines.
  const alike = state => state.alike ??= (() => {
    const { evs } = state, every = [];
    for (let hp = Math.min(0, evs.hp); hp <= cap; hp += step) every.push(hp);
    const counts = every.map(hp => { state.evs = { ...evs, hp }; return state.missed(); });
    state.evs = evs;
    return every.filter((hp, i) => counts[i] <= state.missed());
  })();
  const maximaOf = state => (state.held ? alike(state) : printing(state));
  const donors = STAT_IDS.filter(s => (paces || s !== 'spe') && (health || s !== 'hp'));
  // The fewest that cannot fit however the others go: a hit out of reach at both ends of every stat
  // behind it, and what no single maximum of one Pokemon prints. No other seed does better than that.
  const fewest = () => {
    if (parts.some(part => part.worn?.length)) return 0;
    const reaches = new Map(), reachOf = ({ state, stat, table }) => {
      const key = `${all.indexOf(state)} ${stat}`;
      if (!reaches.has(table)) reaches.set(table, new Map());
      if (!reaches.get(table).has(key)) {
        const ends = [];
        for (const nature of state.natures) for (const v of state.held && stat === 'hp' ? alike(state) : [state.least, cap]) ends.push(table({ ...state.evs, [stat]: v }, nature));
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
      const [least, most] = force.map(x => Math.exp(part.base + x));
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
  const unprinted = () => (health ? all.filter(state => !state.held && missing(state, state.evs.hp) > missing(state, printing(state)[0])) : []);
  for (const part of parts) part.cost = off(part);
  for (const chain of linked) chain.cost = 0.03 * splits(chain);
  for (const tie of ties) tie.wrong = apartBy(tie);
  let now = 0, best = 0, wrong = [], apart = [], lost = [], tries = 0, at = 0;
  let kept = all.map(({ evs, nature, worn }) => ({ evs, nature, worn }));
  // Below none at all it is the IV that goes down, by whole ones.
  const bounded = (to, least) => { const ev = Math.max(least, Math.min(cap, to)); return ev < 0 ? ev - ev % step : ev; };
  // The investment with this one in `stat`, paid for by others where the budget needs it.
  const paid = ({ evs, held, least, first }, stat, to) => {
    const next = { ...evs, [stat]: bounded(to, least) };
    let excess = spent(next);
    for (let k = Math.floor(random() * donors.length), left = donors.length; excess > 0 && left > 0; k++, left--) {
      const from = donors[k % donors.length];
      if (from === stat || held && from === 'hp') continue;
      const take = Math.min(Math.max(0, next[from]), Math.ceil(excess / step) * step);
      next[from] -= take;
      excess -= take;
    }
    return excess > 0 || lowered(next) > Math.max(MOST_LOWERED, lowered(first)) ? null : next;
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
  }
  const levelled = (state, to, { ends, donors: order } = state) => {
    const { evs, nature, least, first } = state, next = { ...evs, hp: bounded(to, least) };
    const { table } = ends.get('hp') || {}, by = table && table(next, nature) - table(evs, nature);
    if (by) for (const stat of ['def', 'spd']) if (ends.has(stat)) next[stat] = nearest(state, ends.get(stat), -by);
    let excess = spent(next);
    for (const s of order) {
      if (excess <= 0 || s === 'hp') continue;
      const take = Math.min(Math.max(0, next[s]), Math.ceil(excess / step) * step);
      next[s] -= take;
      excess -= take;
    }
    return excess > 0 || lowered(next) > Math.max(MOST_LOWERED, lowered(first)) ? null : next;
  };
  // The accepted score still holds if a single edit leaves every
  // table input unchanged. Gear and dependent rolls can read more.
  // The wrong flags are refreshed in full before anyone reads them.
  const edited = (part, state, was) => {
    if (part.of || part.worn?.length) return off(part);
    for (const { state: owner, stat } of part.ends) {
      if (owner === state && (was.evs[stat] !== state.evs[stat] || was.nature.signs[stat] !== state.nature.signs[stat])) return off(part);
    }
    if (verify && !Object.is(part.cost, off(part))) throw new Error('VERIFY_FITS changed a constraint score');
    reused++;
    return part.cost;
  };
  // Changes these together, unless it costs more than this heat allows.
  const change = (changes, heat) => {
    const was = changes.map(([{ evs, nature, worn }]) => ({ evs, nature, worn })), one = changes.length < 2;
    const { hits, chains } = one ? changes[0][0] : { hits: new Set(changes.flatMap(([state]) => state.hits)), chains: new Set(changes.flatMap(([state]) => state.chains)) };
    let more = 0, least = 0;
    for (const [state, evs, nature, worn = state.worn] of changes) {
      more -= cost(state);
      Object.assign(state, { evs, nature, worn });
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
      more += part.next = one ? edited(part, changes[0][0], was[0]) : off(part);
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
  const drawn = (moved) => {
    for (const [from] of moved) for (const { other } of bound.get(from)) {
      if (moved.has(other)) continue;
      const ties = bound.get(other).filter(tie => moved.has(tie.other));
      const fit = hp => ties.every(({ side, other: by, theirs }) =>
        together([[maxOf(other, side, { evs: { ...other.evs, hp }, nature: other.nature }), side], [maxOf(by, theirs, { evs: moved.get(by), nature: by.nature }), theirs]]));
      if (fit(other.evs.hp)) continue;
      const fits = [];
      for (let hp = 0; hp <= cap; hp += step) if (fit(hp)) fits.push(hp);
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
        const was = to.evs, own = linked.filter(chain => chain.state === to), every = maximaOf(to), counts = every.map(hp => {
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
  const giving = from => from.giving ??= (() => {
    const every = maximaOf(from), least = Math.min(...every.map(hp => taking(from, hp).count));
    return every.filter(hp => taking(from, hp).count === least);
  })();
  for (let n = 0; n < steps; n++) {
    tries = n;
    if (n % 64 === 0) { parts.forEach(off); wrong = parts.filter(part => part.wrong).concat(linked.flatMap(chain => (splits(chain) ? chain.split.slice() : [])), ties.flatMap(tie => (apartBy(tie) ? tie.parts : []))); apart = told.filter(({ state }) => torn(state)); lost = unprinted().map(state => ({ state, stat: 'hp' })); }
    const heat = Math.max(1e-5, (near ? 0.005 : 0.05) * (1 - n / steps) ** 3);
    // What a Pain Split shows ties the two maxima: neither moves far without the other.
    if (pairs.length && random() < 0.25) {
      const { split } = pick(pairs), [[side, state], [side2, state2]] = random() < 0.5 ? split : split.toReversed();
      const evs = paid(state, 'hp', random() < 0.5 ? pick(printing(state)) : anywhere());
      if (!evs) continue;
      const max = maxOf(state, side, { evs, nature: state.nature }), fits = [];
      for (let hp = 0; hp <= cap; hp += step) {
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
    if (random() < 0.15) change([[state, evs, pick(state.natures)]], heat);
    else {
      const to = stat === 'hp' && random() < 0.5 ? pick(printing(state)) : random() < 0.3 ? anywhere(state.least) :
        evs[stat] + (random() < 0.5 ? -step : step) * (1 + Math.floor(random() ** 2 * cap / step / 3));
      const next = stat === 'hp' && random() < 0.5 ? levelled(state, to) : paid(state, stat, to);
      if (next) change([[state, next, nature]], heat);
    }
  }
  all.forEach((state, i) => Object.assign(state, kept[i]));
  parts.forEach(off);
  const amiss = () => parts.filter(part => part.wrong && !part.pace).length + linked.reduce((sum, chain) => sum + splits(chain), 0) + ties.filter(apartBy).length +
    unprinted().length + all.filter(state => torn(state)).length;
  // What puts one right can put another wrong: a larger maximum asks for a harder hit before it, and
  // that for another target of the same attacker. So whatever is wrong is put right by the change that
  // costs the others the least, and what has changed then stays for a while.
  const chase = () => {
    // The chase varies HP alone, paying from the ordinary donor order.
    const alone = { ends: new Map(), donors };
    const around = state => {
      const tied = ties.length ? new Set([...state.chains].flatMap(chain => chain.ties)) : [];
      let sum = cost(state);
      for (const part of state.hits) sum += off(part);
      for (const chain of state.chains) sum += 0.03 * splits(chain);
      for (const tie of tied) sum += 0.03 * apartBy(tie);
      return sum;
    };
    const stays = new Map(), every = Array.from({ length: cap / step + 1 }, (_, n) => n * step);
    let far = 0, least = 0, found = null;
    for (let k = 0; k < 150; k++) {
      const asked = [...parts.filter(part => off(part) && part.wrong).map(part => [part.ends, () => !(off(part) && part.wrong)]),
        ...linked.flatMap(chain => { const count = splits(chain); return count ? chain.split.map(part => [part.ends, () => splits(chain) < count]) : []; }),
        ...ties.filter(apartBy).flatMap(tie => tie.parts.map(part => [part.ends, () => !apartBy(tie)]))];
      if (!asked.length) break;
      const [ends, mended] = pick(asked), free = ends.filter(({ state, stat }) => !(stays.get(state)?.[stat] > k));
      if (!free.length) continue;
      const { state, stat } = pick(free), { evs, nature, worn } = state, was = around(state);
      const values = stat === 'hp' ? maximaOf(state) : state.least && random() < 0.2 ? [...every, ...every.slice(1, training.ivCap + 1).map(v => -v)] : every;
      let next = null, low = Infinity;
      for (const kind of new Set([nature, pick(state.natures), pick(state.natures)])) for (const gear of new Set([worn, Math.floor(random() * state.gear.length)])) {
        for (const v of values) {
          if (v === evs[stat] && (stat === 'hp' || kind === nature && gear === worn)) continue;
          const other = stat === 'hp' && random() < 0.5 ? levelled(state, v, alone) : paid(state, stat, v);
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
  const unpaced = parts.filter(part => part.wrong && part.pace).length;
  count('hit fits');
  count('hit fit annealing steps', steps);
  count('hit fit constraint scores', scores);
  count('hit fit constraint scores reused', reused);
  count('hit fit roll queries', rollQueries);
  count('hit fit roll cache misses', rollMisses);
  count('hit fit HP path queries', paths);
  count('hit fit HP chains scanned', scans);
  return Object.assign(all.filter(({ own, first, evs, nature, worn }) => worn || nature !== own || STAT_IDS.some(s => evs[s] !== first[s]))
    .map(({ slot, set, legal, own, least, evs, nature, worn, gear }) => ({ slot, patch: { nature: nature === own ? set.nature : nature.name, ...(worn && (gear[worn].patch || { item: gear[worn].item })),
      evs: Object.fromEntries(STAT_IDS.map(s => [s, Math.max(0, evs[s])])),
      ...(least ? { ivs: Object.fromEntries(STAT_IDS.map(s => [s, ivAt({ set, legal }, s, evs[s])])) } : set.ivs && { ivs: set.ivs }) } })),
  // The fewest that any seed leaves, and whether this one was done almost as it began.
  { unpaced, unfit, fewest: unfit && steps ? bottom : 0, still: at < 128 });
}

import assert from 'node:assert/strict';
let trials=0,base=0,faster=0;
export function fitHits(...args) {
  if(trials>=7 || args[1].length<70) return proposed(...args);
  const hits=args[1];
  const clean=()=>{args[1]=hits.map(h=>h.exact ? {...h,exact:{...h.exact, known:null, sets:null, each:null, rooms:null}}:h)};
  clean();
  const t=performance.now();
  const o=(trials%2 ? proposed : control)(...args);
  clean();
  const m=performance.now();
  const v=(trials%2 ? control : proposed)(...args);
  const n=performance.now();
  assert.deepEqual(o,v);
  base+=trials%2?n-m:m-t;
  faster+=trials%2?m-t:n-m;
  console.log('SAME',++trials, hits.length,Math.round(base),Math.round(faster));
  return v;
}
function proposed(model, hits, sets, { training, fixed, seed = 1, health = false, near = false, unshown, ranks = [], paces, chains = [], splits: shared = [], maxima, gear, steps = 24000 }) {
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
  // The type of a Hidden Power goes by the IVs, which then stay.
  const under = training.evs ? step * training.ivCap : 0, spent = evs => STAT_IDS.reduce((sum, s) => sum + Math.max(0, evs[s]), -training.budget);
  const lowered = evs => STAT_IDS.filter(s => evs[s] < 0).length;
  // Each as high as the type allows, for as many EVs less, leaves the most to invest.
  const typeOf = ivs => model.dex.getHiddenPower({ ...Object.fromEntries(STAT_IDS.map(s => [s, training.ivCap])), ...ivs }).type;
  const raised = set => STAT_IDS.reduce((set, s) => {
    const iv = set.ivs?.[s] ?? training.ivCap, top = under && training.ivsOf?.(set, s).at(-1) || iv, ev = (set.evs[s] || 0) - (top - iv) * step, ivs = { ...set.ivs, [s]: top };
    return top > iv && ev >= 0 && typeOf(ivs) === typeOf(set.ivs) ? { ...set, evs: { ...set.evs, [s]: ev }, ivs } : set;
  }, set);
  // An event leaves only some of them to choose from, and then the nearest of those counts.
  const ivAt = ({ set, legal }, s, v) => {
    const iv = training.ivCap + Math.min(0, v) / step;
    if (!training.ivsOf) return iv;
    if (!legal.has(s)) legal.set(s, training.ivsOf(set, s));
    return legal.get(s).reduce((best, x) => (Math.abs(x - iv) < Math.abs(best - iv) ? x : best));
  };
  const states = new Map(), linked = [];
  const stateOf = slot => {
    if (!slot || slot.pinned) return null;
    if (!states.has(slot)) {
      const guess = sets[slot.s][slot.i], given = training.settled?.(guess) ?? guess, own = kindOf(given.nature), held = maxima?.has(slot);
      const least = given.moves?.some(move => /^hiddenpower/.test(model.dex.moves.get(move).id)) ? 0 : -under, set = least ? given : raised(given);
      const invested = (s, ev) => { const less = least ? training.ivCap - (set.ivs?.[s] ?? training.ivCap) : 0; return less ? ev - ev % step - less * step : ev; };
      const evs = Object.fromEntries(STAT_IDS.map(s => [s, invested(s, set.evs[s] || 0)])), first = { ...evs };
      if (held) {
        evs.hp = invested('hp', maxima.get(slot));
        let excess = spent(evs);
        for (const s of STAT_IDS.filter(s => s !== 'hp').sort((a, b) => evs[b] - evs[a])) {
          const take = Math.min(Math.max(0, evs[s]), Math.ceil(Math.max(0, excess) / step) * step);
          evs[s] -= take;
          excess -= take;
        }
      }
      states.set(slot, { slot, set, own, held, least, first, evs, nature: own, legal: new Map(), tables: new Map(), hits: [], chains: [],
        worn: 0, gear: [null, ...gear?.get(slot) || []],
        natures: fixed(slot) ? [own] : [...kinds.values()].filter(kind => paces || kind.signs.spe === own.signs.spe) });
    }
    return states.get(slot);
  };
  // The logarithm of a stat by investment, for each effect a nature has on it.
  const tableOf = (state, stat, species) => {
    const key = `${stat} ${species || ''}`;
    if (state.tables.has(key)) return state.tables.get(key);
    const table = [-1, 0, 1].map(() => new Float64Array(under + training.cap + 1));
    const { set, least } = state, forme = model.dex.species.get(species || set.species);
    const by = (v, nature) => {
      const row = table[nature.signs[stat] + 1], at = under + v;
      if (!row[at]) {
        const ev = Math.max(0, v), iv = least ? ivAt(state, stat, v) : set.ivs?.[stat] ?? training.ivCap;
        row[at] = Math.log(stat === 'hp' ? hpAt(model, forme, set, ev, iv) :
          model.statModify(forme.baseStats, { ...set, nature: nature.name, evs: { [stat]: ev }, ivs: { [stat]: iv } }, stat));
      }
      return row[at];
    };
    const read = Object.assign((evs, nature) => by(evs[stat], nature), { by });
    state.tables.set(key, read);
    return read;
  };
  const parts = [];
  for (const hit of hits) {
    const part = { hit, wrong: 0, ends: [], base: Math.log(hit.top / hit.max) };
    for (const [slot, stat, species, value, sign] of [
      hit.raises && [hit.raises.slot, hit.raises.stat, hit.raises.species, hit.raises.value, 1],
      hit.against && [hit.against.slot, hit.against.stat, hit.against.species, hit.against.value, -1],
      health && hit.given && !hit.given.slot?.max && [hit.given.slot, 'hp', hit.given.body, hit.given.value, 1],
      health && !hit.target?.max && [hit.target, 'hp', hit.body, hit.max, -1]].filter(Boolean)) {
      const state = stateOf(slot);
      if (state) part.ends.push({ state, stat, sign, value: Math.log(value), table: tableOf(state, stat, species) });
    }
    if (!part.ends.length) continue;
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
  if (health) for (const split of shared) {
    const ends = split.map(side => ({ state: side.slot.max ? null : stateOf(side.slot), stat: 'hp', sign: 1, value: Math.log(side.max) }));
    const part = { split: split.map((side, k) => [side, ends[k].state]), wrong: 0, ends: ends.filter(end => end.state) };
    for (const end of part.ends) end.table = tableOf(end.state, 'hp', split[ends.indexOf(end)].body);
    if (!part.ends.length) continue;
    parts.push(part);
    meeting.set(split.key, part);
    for (const { state } of part.ends) state.hits.push(part);
  }
  // Only who took part in a hit moves for the others, and the two that acted in the wrong order.
  for (const { asked, fast, slow } of paces || []) if (asked) [fast, slow].forEach(({ slot }) => stateOf(slot));
  // Lines in a row say something of a maximum even where no hit goes by a stat, and so does
  // a single one that takes a share of what is left: half of 273 is never printed as 50%.
  // So do shares of that maximum alone, in a row (Spikes, then Leftovers).
  const says = items => items.some(item => item.portion || item.meets) || items.filter(item => item.key || health && item.share).length > 1;
  const followed = chains.filter(({ items }) => says(items));
  // With one of them goes whoever took the hit that a drain or a recoil there comes from, as
  // only one roll does both.
  const sources = new Set(hits.filter(({ key, exact }) => exact?.of && followed.some(({ items }) => items.some(item => item.key === key))).map(({ exact }) => exact.of));
  followed.push(...chains.filter(chain => !followed.includes(chain) && chain.items.some(({ key }) => sources.has(key))));
  // Nor does it take a hit to see that a maximum never prints a line (1 HP left by Sturdy).
  if (health) for (const chain of chains) if (!chain.slot.max && (followed.includes(chain) || unshown?.(chain.slot)(chain.max))) stateOf(chain.slot);
  // An ability can change the hits of others alone (Friend Guard).
  for (const slot of gear?.keys() || []) stateOf(slot);
  const totals = ranks.filter(rank => rank.sums);
  for (const { slot } of totals.flatMap(({ sums }) => sums.flat())) stateOf(slot);
  if (!states.size) return Object.assign([], { unfit: 0, unpaced: 0, fewest: 0, still: true });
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
  for (const { fast, slow } of paces || []) {
    const part = { wrong: 0, pace: [fast, slow].map(({ slot, by, value, species }) => {
      const state = states.get(slot);
      return state ? { state, stat: 'spe', by, table: tableOf(state, 'spe', species) } : { speed: by * value };
    }) };
    part.ends = part.pace.filter(end => end.state);
    if (part.ends.length) parts.push(part);
    for (const { state } of part.ends) state.hits.push(part);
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
  const told = ranks.filter(rank => !rank.sums).flatMap(({ slot, first, others }) => { const state = stateOf(slot); return state ? [first, ...others].map(({ stat }) => ({ state, stat })) : []; });
  const all = [...states.values()];
  for (const state of all) {
    const missed = health && unshown?.(state.slot), counts = new Map(), body = hits.findLast(hit => hit.target === state.slot)?.body;
    state.missed = missed ? () => {
      const { hp } = state.evs;
      if (!counts.has(hp)) counts.set(hp, missed(Math.round(Math.exp(tableOf(state, 'hp', body)(state.evs, state.nature)))));
      return counts.get(hp);
    } : () => 0;
    state.ranks = ranks.filter(rank => rank.slot === state.slot).map(({ first, others }) => [first, ...others]
      .map(({ stat, species, by, before }) => ({ table: tableOf(state, stat, species), by: Math.log(by), before })));
    state.stats = STAT_IDS.map(stat => tableOf(state, stat, null));
    state.from = state.stats.map(table => table(state.first, state.own));
  }
  // A drain or a recoil comes from the same roll as the hit before it.
  for (const part of parts) {
    part.of = part.hit?.exact?.of && parts.find(({ hit }) => hit?.exact?.amounts && hit.key === part.hit.exact.of);
    for (const { state } of part.of?.ends || []) if (!state.hits.includes(part)) state.hits.push(part);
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
    let rest = worn, force = rest, whole = max;
    for (let i = 0; i < ends.length; i++) {
      const { stat, value, sign } = ends[i], now = asked[i];
      // The maximum it is a share of gives what is dealt, as a stat does.
      if (stat === 'hp' && sign < 0) whole = Math.round(Math.exp(now));
      else {
        force += sign * (now - value);
        if (stat === 'hp') rest += now - value;
        else stats[sign > 0 ? 0 : 1] = Math.round(Math.exp(now));
      }
    }
    exact.rooms ??= new Map();
    if (!exact.rooms.has(whole)) exact.rooms.set(whole, exact.room(whole));
    return part.window = { exact, whole, worn, room: exact.rooms.get(whole), at: [Math.exp(force), stats, Math.abs(rest) < 1e-9 ? 1 : Math.exp(rest)],
      key: (stats[0] || 0) * 2048 + (stats[1] || 0), rest: Math.round(rest * 1e5), loose: exact.loose || Math.abs(worn) > 1e-9 };
  };
  // What each roll takes. With another item Showdown cuts other numbers down, so there anything
  // down to what the next roll takes can be what one does.
  const dealtAt = ({ exact, at, loose }) => {
    const each = exact.amounts(...at);
    return loose ? each.map((x, i) => { const top = [x].flat().at(-1), low = [each[i + 1] ?? x].flat()[0]; return Array.from({ length: Math.max(1, top - low + 1) }, (_, k) => Math.min(low, top) + k); }) : each;
  };
  // The fit, the forward HP path and the backward walk of a shared
  // roll all ask the same window for its amounts.
  const amounts = own => own.amounts ??= dealtAt(own);
  const byRoll = own => own.byRoll ??= amounts(own).map(x => Array.isArray(x) ? x : [x]);
  // What is known for those numbers already, by what else makes more or less of it.
  const memoOf = (exact, name, { rest }) => {
    const maps = exact[name] ??= new Map();
    if (!maps.has(rest)) maps.set(rest, new Map());
    return maps.get(rest);
  };
  const rollsOf = part => {
    if (!part.hit.exact?.amounts) return;
    const own = windowOf(part), first = part.of && windowOf(part.of);
    const { exact, at, whole, room } = own, key = (own.key * 2048 + whole) * 2048 + (first?.room ? first.whole : 0);
    if (!room) return 0;
    const known = memoOf(exact, 'known', own);
    rollQueries++;
    if (!known.has(key)) {
      rollMisses++;
      const dealt = first?.room && dealtAt({ ...first, at });
      known.set(key, amounts(own).filter((x, i) => within(x, room) && (!dealt || within(dealt[i], first.room))).length);
    }
    return known.get(key);
  };
  // One hit leaves the HP that the next one starts from. Each can fit by itself where no HP goes
  // through them all: follow every whole number there from line to line.
  const known = new Map(parts.filter(part => part.hit?.exact?.amounts).map(part => [part.hit.key, part]));
  for (const { slot, max, body, items } of followed) {
    const lines = items.map(({ key, ...item }) => ({ ...item, key, part: key && known.get(key) })), told = lines.filter(line => line.part);
    if (!says(lines.map(line => ({ ...line, key: line.part }))) && !lines.some(line => sources.has(line.key))) continue;
    const state = !slot.max && states.get(slot) || null, chain = { slot, state, lines, told, wholes: new Map(), split: [],
      whole: state ? () => Math.round(Math.exp(tableOf(state, 'hp', body)(state.evs, state.nature))) : () => max };
    linked.push(chain);
    chain.ties = [];
    chain.group = { chains: [chain], known: new Map() };
  }
  // Two that a move left with the HP of both go on from what each had: they are followed together.
  // So are one that was knocked out and one that a share of all it had left went to or was taken from.
  for (const chain of linked) for (const line of chain.lines) {
    const { meets, ofRest } = line;
    if (!meets && !(ofRest && line.part)) continue;
    const other = linked.find(x => x !== chain && (line.with = (meets || x.slot === ofRest.who) && x.lines.find(meets ? x => x.meets?.key === meets.key : ({ place }) => place === ofRest.key)));
    if (!other) continue;
    line.of = other;
    if (!meets) line.with.spent = true;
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
  // The rolls of each tied hit that some HP goes through all lines by, where `reached` holds
  // what each line can leave.
  const rollsAlong = (chain, reached, whole) => {
    const rolls = new Map();
    let live = null;
    for (let i = chain.lines.length - 1; i > 0 && i >= chain.firstTie; i--) {
      const { part, gain, portion } = chain.lines[i], [hps, after] = [reached[i - 1], live || reached[i]];
      live = null;
      if (!after?.goes || !hps) continue;
      const span = chain.wholes.get(whole)[i].by;
      if (part && !portion) {
        // For each HP going in, the rolls that can leave a live HP.
        // The same scan supplies the mask of the 16 rolls for the
        // other participant and the HP the preceding line can reach.
        const by = byRoll(windowOf(part)), tied = chain.tied.has(part);
        let mask = 0;
        live = hps.filter(was => {
          let any = false;
          for (let roll = 0; roll < by.length; roll++) {
            for (const amount of by[roll]) {
              const hp = gain ? Math.min(whole, was + amount) : was - amount;
              if (!after.includes(hp)) continue;
              if (!tied) return true;
              mask |= 1 << roll;
              any = true;
              break;
            }
          }
          return any;
        });
        if (tied) rolls.set(part, mask);
      } else {
        live = hps.filter(was => portion ? after.includes(was + portion(was)) :
          !span || after.some(hp => hp - was >= span[0] && hp - was <= span.at(-1) || span.at(-1) > 0 && hp === whole && was + span.at(-1) >= whole));
      }
      live.goes = hps.goes;
    }
    return rolls;
  };
  const amountsAt = part => {
    const own = windowOf(part), sets = memoOf(own.exact, 'sets', own);
    if (!sets.has(own.key)) sets.set(own.key, new Set(amounts(own).flat()));
    return sets.get(own.key);
  };
  // How many times no HP gets from one line to the next, or gets there whatever the hits
  // that go by a stat take, where those are `free`, and whatever others give where `alone`.
  const splits = (chain, free = false, alone = false) => {
    paths++;
    const { group } = chain, all = free ? [chain] : group.chains;
    // Most changes come back to numbers that were followed before.
    let key = '';
    if (!free) for (const x of all) { key += `${x.whole()}`; for (const { part } of x.told) { const own = windowOf(part); key += ` ${own.key},${own.rest}`; } }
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
        x.wholes.set(run.whole, x.lines.map(({ shown, share }) => ({ span: shown && [Math.max(1, Math.ceil(shown[0] * run.whole - 1e-6)), Math.floor(shown[1] * run.whole + 1e-6)],
          by: share && [share(run.whole)].flat().sort((a, b) => a - b) })));
      }
      run.rows = x.wholes.get(run.whole);
    }
    // The next line of one, or of both where they share their HP.
    const step = (chain, run) => {
      const i = run.at++, { part, gain, portion, spent, ofRest, of } = chain.lines[i], { hps } = run, { span, by } = run.rows[i];
      if (spent) run.had = hps;
      // Nothing goes on from a line with another reading, or from a knockout.
      if (!span || span[1] < 1) { run.hps = null; return; }
      const next = run.given || [], rest = ofRest && of && runs.get(of)?.had;
      const amounts = hps && part && !(free && part.ends.some(end => end.stat !== 'hp' || alone && end.state !== chain.state)) && (rest ? new Set(rest.flatMap(ofRest.sharesOf)) : amountsAt(part)), tied = hps && (amounts || by && !part);
      const left = hps && portion && new Set(hps.map(was => was + portion(was)));
      if (!run.given) for (let hp = span[0]; hp <= span[1]; hp++) {
        if (left ? left.has(hp) : !tied || hps.some(was => (amounts ? amounts.has(gain ? hp - was : was - hp) : hp - was >= by[0] && hp - was <= by.at(-1)) ||
          (gain || by?.at(-1) > 0) && hp === run.whole && was + (amounts ? Math.max(...amounts) : by.at(-1)) >= run.whole)) next.push(hp);
      }
      run.given = null;
      // Whether what the line before left leads here.
      next.goes = Boolean(hps && next.length);
      if (!next.length) {
        run.count++;
        run.split.push(...[run.before, part].filter(Boolean));
        for (let hp = span[0]; hp <= span[1]; hp++) next.push(hp);
      }
      if (part) run.before = part;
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
      step(x, run);
    }
    const found = all.map(x => { const { count, split, reached, whole } = runs.get(x); return { count, split, rolls: reached ? rollsAlong(x, reached, whole) : undefined }; });
    if (!free) group.known.set(key, found);
    const own = found[all.indexOf(chain)];
    [chain.split, chain.rolls] = [own.split, own.rolls];
    return own.count;
  };
  // Where two such hits or more tie the same two, the rolls that suit each hit can still leave no HP
  // of both that goes on to the next one. Both are followed together then, where nothing else is wrong.
  const twos = new Map();
  for (const { parts, chains } of ties) {
    const key = chains.map(chain => linked.indexOf(chain)).sort((a, b) => a - b).join();
    if (!twos.has(key)) twos.set(key, { chains: key.split(',').map(i => linked[i]), pairs: [] });
    twos.get(key).pairs.push(parts);
  }
  const eachAt = part => {
    const own = windowOf(part), sets = memoOf(own.exact, 'each', own);
    if (!sets.has(own.key)) sets.set(own.key, byRoll(own));
    return sets.get(own.key);
  };
  for (const { chains, pairs } of twos.values()) {
    if (pairs.length < 2 || chains[0] === chains[1]) continue;
    const firsts = new Set(pairs.map(([part]) => part)), then = new Set(pairs.map(([, part]) => part)), known = new Map(), told = chains.flatMap(chain => chain.told);
    const lines = chains.flatMap((chain, k) => chain.lines.map((line, i) => ({ ...line, k, i }))).sort((a, b) => a.at - b.at || a.k - b.k);
    const simple = ties.filter(tie => !tie.count && tie.chains.every(chain => chains.includes(chain)));
    const tie = { parts: pairs[0], chains, wrong: 0, count: () => {
      if (chains.some(chain => chain.split.length) || simple.some(apartBy)) return 0;
      const wholes = chains.map(chain => chain.whole());
      let key = wholes.join();
      for (const { part } of told) { const own = windowOf(part); key += ` ${own.key},${own.rest}`; }
      if (!known.has(key)) known.set(key, goThrough(wholes));
      const { count, parts } = known.get(key);
      tie.parts = parts;
      return count;
    } };
    // The HP of both and the roll that the next line of the other goes by, as one number.
    const goThrough = wholes => {
      const rows = chains.map((chain, k) => chain.wholes.get(wholes[k]));
      let states = new Set([0]), before = pairs[0][0];
      for (const { k, i, part, gain, portion } of lines) {
        const { span, by } = rows[k][i], next = new Set(), whole = wholes[k];
        const add = (state, hp, roll) => next.add(k ? hp * 4096 + state % 4096 + roll * 16777216 : Math.floor(state / 4096) % 4096 * 4096 + hp + roll * 16777216);
        const each = part && eachAt(part), first = firsts.has(part), second = then.has(part);
        for (const state of states) {
          const was = k ? Math.floor(state / 4096) % 4096 : state % 4096, given = Math.floor(state / 16777216), left = second ? 0 : given;
          if (!span || span[1] < 1) { add(state, 0, left); continue; }
          const shows = hp => hp >= span[0] && hp <= span[1];
          if (was && portion) { const hp = was + portion(was); if (shows(hp)) add(state, hp, left); }
          else if (was && part) {
            const pinned = second && given && given <= each.length;
            for (let roll = pinned ? given - 1 : 0, end = pinned ? given : each.length; roll < end; roll++) {
              for (const some of each[roll]) { const hp = gain ? Math.min(whole, was + some) : was - some; if (shows(hp)) add(state, hp, first ? roll + 1 : left); }
            }
          } else if (was && by) { for (let hp = span[0]; hp <= span[1]; hp++) if (hp - was >= by[0] && hp - was <= by.at(-1) || by.at(-1) > 0 && hp === whole && was + by.at(-1) >= whole) add(state, hp, left); }
          else for (let hp = span[0]; hp <= span[1]; hp++) add(state, hp, left);
        }
        if (!next.size) return { count: 1, parts: [before, part || before] };
        states = next;
        if (part) before = part;
      }
      return { count: 0, parts: pairs[0] };
    };
    ties.push(tie);
    for (const chain of chains) chain.ties.push(tie);
  }
  // How far a hit is, as a share, from what it took whatever its roll. Where some
  // rolls do it, a little for each that does not.
  const off = part => {
    scores++;
    if (part.pace) {
      const [fast, slow] = part.pace.map(({ state, table, by, speed }) => speed ?? by * Math.round(Math.exp(table(state.evs, state.nature))));
      part.wrong = slow > fast + 1e-6 ? Math.log(slow / fast) : 0;
      return part.wrong && part.wrong + 0.03;
    }
    if (part.sums) {
      const [first, other] = part.sums.map(sum => sum.reduce((all, { state, table, by, value }) => all + (value ?? by * Math.round(Math.exp(table(state.evs, state.nature)))), 0));
      part.wrong = other > first || part.before && other === first ? Math.max(Math.log(other / first), 1e-3) : 0;
      return part.wrong && part.wrong + 0.03;
    }
    if (part.split) {
      part.wrong = together(part.split.map(([side, state]) => [state ? maxOf(state, side) : side.max, side])) ? 0 : 1;
      return part.wrong && part.wrong + 0.03;
    }
    let force = wornOf(part);
    for (const { state, table, value, sign } of part.ends) force += sign * (table(state.evs, state.nature) - value);
    const { takes: [from, to], low, floor, ceiling } = part.hit, most = Math.exp(part.base + force), least = most * low;
    part.wrong = 0;
    if (from > most) part.wrong = Math.log(from / most);
    else if (to < least) part.wrong = Math.log(least / Math.max(to, 1e-3));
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
    let sum = 0.02 * state.missed() + torn(state) + 0.01 * Math.max(0, lowered(state.evs) - lowered(state.first)) + (state.worn ? 0.02 : 0);
    for (let i = 0; i < state.stats.length; i++) sum += 0.004 * Math.abs(state.stats[i](state.evs, state.nature) - state.from[i]);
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
      counts.set(at, state.missed() + hits.filter(part => !windowOf(part).room).length +
        linked.reduce((sum, chain) => sum + (chain.state === state ? splits(chain, true, true) : 0), 0));
      state.evs = evs;
    }
    return counts.get(at);
  };
  const printing = state => state.printing ??= (() => {
    let every = [];
    for (let hp = 0; hp <= cap; hp += step) every.push(hp);
    if (every.every(hp => missing(state, hp))) for (let hp = state.least; hp < 0; hp += step) every.push(hp);
    const fewest = Math.min(...every.map(hp => missing(state, hp)));
    return every.filter(hp => missing(state, hp) === fewest);
  })();
  // One held at a maximum can still have any other that prints as many lines.
  const alike = state => state.alike ??= (() => {
    const { evs } = state, every = [];
    for (let hp = Math.min(0, evs.hp); hp <= cap; hp += step) every.push(hp);
    const counts = every.map(hp => { state.evs = { ...evs, hp }; return state.missed(); });
    state.evs = evs;
    return every.filter((hp, i) => counts[i] <= state.missed());
  })();
  const maximaOf = state => (state.held ? alike(state) : printing(state));
  const donors = STAT_IDS.filter(s => (paces || s !== 'spe') && (health || s !== 'hp'));
  // The fewest that cannot fit however the others go: a hit out of reach at both ends of every stat
  // behind it, and what no single maximum of one Pokemon prints. No other seed does better than that.
  const fewest = () => {
    if (parts.some(part => part.worn?.length)) return 0;
    const reaches = new Map(), reachOf = ({ state, stat, table }) => {
      const key = `${all.indexOf(state)} ${stat}`;
      if (!reaches.has(table)) reaches.set(table, new Map());
      if (!reaches.get(table).has(key)) {
        const ends = [];
        for (const nature of state.natures) for (const v of state.held && stat === 'hp' ? alike(state) : [state.least, cap]) ends.push(table({ ...state.evs, [stat]: v }, nature));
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
      const [least, most] = force.map(x => Math.exp(part.base + x));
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
  const unprinted = () => (health ? all.filter(state => !state.held && missing(state, state.evs.hp) > missing(state, printing(state)[0])) : []);
  for (const part of parts) part.cost = off(part);
  for (const chain of linked) chain.cost = 0.03 * splits(chain);
  for (const tie of ties) tie.wrong = apartBy(tie);
  let now = 0, best = 0, wrong = [], apart = [], lost = [], tries = 0, at = 0;
  let kept = all.map(({ evs, nature, worn }) => ({ evs, nature, worn }));
  // Below none at all it is the IV that goes down, by whole ones.
  const bounded = (to, least) => { const ev = Math.max(least, Math.min(cap, to)); return ev < 0 ? ev - ev % step : ev; };
  // The investment with this one in `stat`, paid for by others where the budget needs it.
  const paid = ({ evs, held, least, first }, stat, to) => {
    const next = { ...evs, [stat]: bounded(to, least) };
    let excess = spent(next);
    for (let k = Math.floor(random() * donors.length), left = donors.length; excess > 0 && left > 0; k++, left--) {
      const from = donors[k % donors.length];
      if (from === stat || held && from === 'hp') continue;
      const take = Math.min(Math.max(0, next[from]), Math.ceil(excess / step) * step);
      next[from] -= take;
      excess -= take;
    }
    return excess > 0 || lowered(next) > Math.max(MOST_LOWERED, lowered(first)) ? null : next;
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
  }
  const levelled = (state, to, { ends, donors: order } = state) => {
    const { evs, nature, least, first } = state, next = { ...evs, hp: bounded(to, least) };
    const { table } = ends.get('hp') || {}, by = table && table(next, nature) - table(evs, nature);
    if (by) for (const stat of ['def', 'spd']) if (ends.has(stat)) next[stat] = nearest(state, ends.get(stat), -by);
    let excess = spent(next);
    for (const s of order) {
      if (excess <= 0 || s === 'hp') continue;
      const take = Math.min(Math.max(0, next[s]), Math.ceil(excess / step) * step);
      next[s] -= take;
      excess -= take;
    }
    return excess > 0 || lowered(next) > Math.max(MOST_LOWERED, lowered(first)) ? null : next;
  };
  // The accepted score still holds if a single edit leaves every
  // table input unchanged. Gear and dependent rolls can read more.
  // The wrong flags are refreshed in full before anyone reads them.
  const edited = (part, state, was) => {
    if (part.of || part.worn?.length) return off(part);
    for (const { state: owner, stat } of part.ends) {
      if (owner === state && (was.evs[stat] !== state.evs[stat] || was.nature.signs[stat] !== state.nature.signs[stat])) return off(part);
    }
    if (verify && !Object.is(part.cost, off(part))) throw new Error('VERIFY_FITS changed a constraint score');
    reused++;
    return part.cost;
  };
  // Changes these together, unless it costs more than this heat allows.
  const change = (changes, heat) => {
    const was = changes.map(([{ evs, nature, worn }]) => ({ evs, nature, worn })), one = changes.length < 2;
    const { hits, chains } = one ? changes[0][0] : { hits: new Set(changes.flatMap(([state]) => state.hits)), chains: new Set(changes.flatMap(([state]) => state.chains)) };
    let more = 0, least = 0;
    for (const [state, evs, nature, worn = state.worn] of changes) {
      more -= cost(state);
      Object.assign(state, { evs, nature, worn });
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
      more += part.next = one ? edited(part, changes[0][0], was[0]) : off(part);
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
  const drawn = (moved) => {
    for (const [from] of moved) for (const { other } of bound.get(from)) {
      if (moved.has(other)) continue;
      const ties = bound.get(other).filter(tie => moved.has(tie.other));
      const fit = hp => ties.every(({ side, other: by, theirs }) =>
        together([[maxOf(other, side, { evs: { ...other.evs, hp }, nature: other.nature }), side], [maxOf(by, theirs, { evs: moved.get(by), nature: by.nature }), theirs]]));
      if (fit(other.evs.hp)) continue;
      const fits = [];
      for (let hp = 0; hp <= cap; hp += step) if (fit(hp)) fits.push(hp);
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
        const was = to.evs, own = linked.filter(chain => chain.state === to), every = maximaOf(to), counts = every.map(hp => {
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
  const giving = from => from.giving ??= (() => {
    const every = maximaOf(from), least = Math.min(...every.map(hp => taking(from, hp).count));
    return every.filter(hp => taking(from, hp).count === least);
  })();
  for (let n = 0; n < steps; n++) {
    tries = n;
    if (n % 64 === 0) { parts.forEach(off); wrong = parts.filter(part => part.wrong).concat(linked.flatMap(chain => (splits(chain) ? chain.split.slice() : [])), ties.flatMap(tie => (apartBy(tie) ? tie.parts : []))); apart = told.filter(({ state }) => torn(state)); lost = unprinted().map(state => ({ state, stat: 'hp' })); }
    const heat = Math.max(1e-5, (near ? 0.005 : 0.05) * (1 - n / steps) ** 3);
    // What a Pain Split shows ties the two maxima: neither moves far without the other.
    if (pairs.length && random() < 0.25) {
      const { split } = pick(pairs), [[side, state], [side2, state2]] = random() < 0.5 ? split : split.toReversed();
      const evs = paid(state, 'hp', random() < 0.5 ? pick(printing(state)) : anywhere());
      if (!evs) continue;
      const max = maxOf(state, side, { evs, nature: state.nature }), fits = [];
      for (let hp = 0; hp <= cap; hp += step) {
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
    if (random() < 0.15) change([[state, evs, pick(state.natures)]], heat);
    else {
      const to = stat === 'hp' && random() < 0.5 ? pick(printing(state)) : random() < 0.3 ? anywhere(state.least) :
        evs[stat] + (random() < 0.5 ? -step : step) * (1 + Math.floor(random() ** 2 * cap / step / 3));
      const next = stat === 'hp' && random() < 0.5 ? levelled(state, to) : paid(state, stat, to);
      if (next) change([[state, next, nature]], heat);
    }
  }
  all.forEach((state, i) => Object.assign(state, kept[i]));
  parts.forEach(off);
  const amiss = () => parts.filter(part => part.wrong && !part.pace).length + linked.reduce((sum, chain) => sum + splits(chain), 0) + ties.filter(apartBy).length +
    unprinted().length + all.filter(state => torn(state)).length;
  // What puts one right can put another wrong: a larger maximum asks for a harder hit before it, and
  // that for another target of the same attacker. So whatever is wrong is put right by the change that
  // costs the others the least, and what has changed then stays for a while.
  const chase = () => {
    // The chase varies HP alone, paying from the ordinary donor order.
    const alone = { ends: new Map(), donors };
    const around = state => {
      const tied = ties.length ? new Set([...state.chains].flatMap(chain => chain.ties)) : [];
      let sum = cost(state);
      for (const part of state.hits) sum += off(part);
      for (const chain of state.chains) sum += 0.03 * splits(chain);
      for (const tie of tied) sum += 0.03 * apartBy(tie);
      return sum;
    };
    const stays = new Map(), every = Array.from({ length: cap / step + 1 }, (_, n) => n * step);
    let far = 0, least = 0, found = null;
    for (let k = 0; k < 150; k++) {
      const asked = [...parts.filter(part => off(part) && part.wrong).map(part => [part.ends, () => !(off(part) && part.wrong)]),
        ...linked.flatMap(chain => { const count = splits(chain); return count ? chain.split.map(part => [part.ends, () => splits(chain) < count]) : []; }),
        ...ties.filter(apartBy).flatMap(tie => tie.parts.map(part => [part.ends, () => !apartBy(tie)]))];
      if (!asked.length) break;
      const [ends, mended] = pick(asked), free = ends.filter(({ state, stat }) => !(stays.get(state)?.[stat] > k));
      if (!free.length) continue;
      const { state, stat } = pick(free), { evs, nature, worn } = state, was = around(state);
      const values = stat === 'hp' ? maximaOf(state) : state.least && random() < 0.2 ? [...every, ...every.slice(1, training.ivCap + 1).map(v => -v)] : every;
      let next = null, low = Infinity;
      for (const kind of new Set([nature, pick(state.natures), pick(state.natures)])) for (const gear of new Set([worn, Math.floor(random() * state.gear.length)])) {
        for (const v of values) {
          if (v === evs[stat] && (stat === 'hp' || kind === nature && gear === worn)) continue;
          const other = stat === 'hp' && random() < 0.5 ? levelled(state, v, alone) : paid(state, stat, v);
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
  const unpaced = parts.filter(part => part.wrong && part.pace).length;
  count('hit fits');
  count('hit fit annealing steps', steps);
  count('hit fit constraint scores', scores);
  count('hit fit constraint scores reused', reused);
  count('hit fit roll queries', rollQueries);
  count('hit fit roll cache misses', rollMisses);
  count('hit fit HP path queries', paths);
  count('hit fit HP chains scanned', scans);
  return Object.assign(all.filter(({ own, first, evs, nature, worn }) => worn || nature !== own || STAT_IDS.some(s => evs[s] !== first[s]))
    .map(({ slot, set, legal, own, least, evs, nature, worn, gear }) => ({ slot, patch: { nature: nature === own ? set.nature : nature.name, ...(worn && (gear[worn].patch || { item: gear[worn].item })),
      evs: Object.fromEntries(STAT_IDS.map(s => [s, Math.max(0, evs[s])])),
      ...(least ? { ivs: Object.fromEntries(STAT_IDS.map(s => [s, ivAt({ set, legal }, s, evs[s])])) } : set.ivs && { ivs: set.ivs }) } })),
  // The fewest that any seed leaves, and whether this one was done almost as it began.
  { unpaced, unfit, fewest: unfit && steps ? bottom : 0, still: at < 128 });
}
