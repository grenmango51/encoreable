/**
 * One set of spreads for every hit of a replayed prefix at once. Playing a trial
 * once more says which two stats each hit was worked out from and what it did at
 * those. How much a hit does goes by the first over the second, so other spreads
 * can be weighed without playing them. The answer is only a proposal: the replay
 * decides, and what it still gets wrong bounds the next one.
 */
import { createRequire } from 'module';
import { battleLines } from '../protocol.mjs';
import { HP_FIELD, ROLLS, heldHit, identName, identSide } from '../reconstruct.mjs';
import { hpAt } from '../replay-teams.mjs';
import { STAT_IDS } from './knowledge.mjs';

const require = createRequire(import.meta.url);
const { BattleStream } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');

const SUBSTITUTE = /^\|-(activate|end)\|([^|]+)\|(?:move: )?Substitute(?:\|\[damage\])?$/;

const tokenOf = line => String(line.split('|')[HP_FIELD[line.split('|')[1]]] || '').split(' ')[0];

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
 * one it took first.
 */
export async function readHits(trial, slots, turns, channel, { turn: lastTurn, index: lastIndex }) {
  const hits = [], owners = new Map(), copied = new Map(), compared = new Map();
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) void chunk; })();
  let hooked = false, current = null, low = 1, printed;
  try {
    for (const command of trial.built.inputLog) {
      await stream.write(command);
      const b = stream.battle;
      if (!b?.p2?.team) continue;
      if (b.turn > lastTurn) break;
      if (hooked) continue;
      hooked = true;
      printed = printedShares(b.p1.pokemon[0]);
      const { randomizer } = b, { getDamage } = b.actions;
      low = randomizer.call(Object.create(b, { random: { value: n => n - 1 } }), 1e6) / 1e6;
      b.randomizer = function (amount) {
        const at = this.log.length, rolled = randomizer.call(this, amount);
        if (current && amount > 0) Object.assign(current, { roll: rolled / amount, rolled, base: amount, rolledAt: at });
        return rolled;
      };
      b.actions.getDamage = function (source, target, ...rest) {
        const outer = current, mine = current = { target, turn: b.turn, at: b.log.length, hp: target?.hp, max: target?.maxhp,
          behind: target?.volatiles?.substitute?.hp, reads: [] };
        try {
          const amount = getDamage.call(this, source, target, ...rest);
          if (typeof amount === 'number' && amount > 0) hits.push(Object.assign(mine, { amount, waits: Boolean(rest[0]?.flags?.futuremove) && mine.reads.length > 0 }));
          return amount;
        } finally { current = outer; }
      };
      for (const mon of b.getAllPokemon()) {
        const slot = slots.find(x => mon.set === b.sides[x.s].team[x.i]);
        if (slot) owners.set(mon, slot);
        const { transformInto, calculateStat, getStat } = mon;
        mon.transformInto = function (other, ...args) {
          const from = copied.get(other) || owners.get(other);
          const done = transformInto.call(this, other, ...args);
          if (done) copied.set(mon, from);
          return done;
        };
        mon.getStat = function (stat, ...args) {
          const value = getStat.call(this, stat, ...args);
          if (!current && b.event && b.effect?.id) {
            const key = `${b.log.length} ${b.event.id} ${b.effect.id}`;
            if (!compared.has(key)) compared.set(key, { turn: b.turn, read: [] });
            compared.get(key).read.push({ slot: mon.transformed && copied.has(mon) ? copied.get(mon) : slot, stat, value,
              by: value / this.storedStats[stat], species: this.species.name });
          }
          return value;
        };
        mon.calculateStat = function (stat, ...args) {
          current?.reads.push({ slot: mon.transformed && copied.has(mon) ? copied.get(mon) : slot, stat,
            value: this.storedStats[stat], species: this.species.name });
          return calculateStat.call(this, stat, ...args);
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
      if (turn === lastTurn && index > lastIndex) break;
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
    }
    // Between two hits a Pokemon gains and loses known shares of its maximum, so
    // every HP printed there narrows the one behind all of them.
    const latest = new Map();
    for (const line of lines) {
      const last = latest.get(line.who), max = line.max || last?.max;
      const shown = line.line && shareOf(tokenOf(line.line), printed);
      const apart = !last || line.hit || max !== last.max || !line.now || line.now === max || line.kind === '-sethp' ||
        /\[from\] (?:drain|Recoil)/i.test(log[line.at]);
      line.max = max;
      line.stay = apart ? { from: -Infinity, to: Infinity } : last.stay;
      line.shift = apart ? 0 : last.shift + (line.now - last.now) / max;
      line.last = last;
      // A drain or a recoil is a share of the hit before it, shown out of the
      // other maximum. Off a knockout it goes by the HP that was left.
      const dealt = /\[from\] (?:drain|Recoil)/i.test(log[line.at]) && lines.slice(0, lines.indexOf(line)).findLast(x => x.hit);
      if (dealt?.turn === line.turn && !dealt.now && last && line.now && line.now !== max) {
        dealt.spent = line;
        line.left = dealt;
      } else if (dealt?.turn === line.turn && last && line.now && line.now !== max) {
        line.shared = { dealt, hit: dealt.hit, part: Math.abs(line.now - last.now) / dealt.hit.amount, sign: Math.sign(line.now - last.now) };
      }
      if (shown) {
        const from = Math.max(line.stay.from, shown[0] - line.shift), to = Math.min(line.stay.to, shown[1] - line.shift);
        // No HP prints all of them under this maximum.
        if (from <= to) Object.assign(line.stay, { from, to });
        line.shown = shown;
      }
      latest.set(line.who, line);
    }
    const behind = ({ stay, shift, shown }) => {
      const share = [stay.from + shift, stay.to + shift];
      return share.every(Number.isFinite) && (!shown || share[0] <= shown[1] && share[1] >= shown[0]) ? share : shown;
    };
    const holders = new Map([...owners].map(([mon, slot]) => [`${mon.side.id} ${mon.name}`, slot]));
    for (const line of lines) {
      const { last, turn, index, shared } = line, hit = line.hit || shared?.hit, was = hit && last && behind(last), is = hit && line.held === 'both' ? [0, 0] : hit && behind(line);
      if (!was || !is) continue;
      const [raises, against] = hit.reads;
      if (shared && !line.hit) {
        const [from, to] = shared.sign > 0 ? [is[0] - was[1], is[1] - was[0]] : [was[0] - is[1], was[1] - is[0]];
        found.push({ key: `${turn}|${index}`, turn, index, target: holders.get(line.who), max: line.max, raises, against,
          top: hit.amount * shared.part / (hit.roll || 1), low: hit.roll ? low : 1, takes: [from - 1 / line.max, to + 1 / line.max] });
        // It is a share of the same roll the hit had, so whatever that one was, the
        // two lines say how many times the one maximum is the other.
        const [had, left] = [shared.dealt.last, shared.dealt].map(x => x && behind(x));
        if (had && left && had[1] > left[0]) {
          found.push({ key: `${turn}|${index}|share`, turn, index, target: holders.get(line.who), max: line.max,
            given: { slot: owners.get(hit.target), value: hit.max }, top: (had[1] - left[0]) * hit.max * shared.part,
            low: Math.max(0, had[0] - left[1]) / (had[1] - left[0]), takes: [from - 1 / line.max, to + 1 / line.max] });
        }
        continue;
      }
      found.push({ key: `${turn}|${index}`, turn, index, target: owners.get(hit.target), max: hit.max,
        raises, against, top: hit.amount / (hit.roll || 1), low: hit.roll ? low : 1,
        // A knockout only says that the hit took no less than was left. Showdown
        // cuts to whole numbers after the roll as well.
        takes: [was[0] - is[1] - 1 / hit.max, is[1] === 0 ? Infinity : was[1] - is[0] + 1 / hit.max] });
    }
    // Off a knockout, a drain is a share of the HP that was left, which any roll
    // of the hits before can have changed. It says how many times the one maximum is
    // the other.
    for (const line of lines) {
      const { last, left, turn, index } = line, fallen = left?.last;
      const [was, is, had] = [last, line, fallen].map(x => x && behind(x));
      if (!was || !is || !had || !(left.hit.hp > 0) || !left.hit.max) continue;
      const gained = line.now > last.now, [from, to] = gained ? [is[0] - was[1], is[1] - was[0]] : [was[0] - is[1], was[1] - is[0]];
      found.push({ key: `${turn}|${index}`, turn, index, target: holders.get(line.who), max: line.max,
        given: { slot: holders.get(left.who), value: left.hit.max },
        top: had[1] * left.hit.max * Math.abs(line.now - last.now) / left.hit.hp, low: had[0] / had[1],
        takes: [from - 1 / line.max, to + 1 / line.max] });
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
    for (const line of lines) line.room = behind(line);
    // Over several Pokemon an effect adds them up, which says nothing of one alone.
    const ranks = [...compared.values()].filter(({ turn, read }) => turn < lastTurn && read.every(x => x.slot === read[0].slot)).map(({ read }) => {
      const stats = [...new Map([...read].reverse().map(x => [x.stat, x])).values()].reverse();
      const best = Math.max(...stats.map(x => x.value)), first = stats.findIndex(x => x.value === best);
      // The first of two equal ones is taken.
      return { slot: read[0].slot, first: stats[first], others: stats.filter((_, i) => i !== first).map(x => ({ ...x, before: stats.indexOf(x) < first })) };
    }).filter(rank => rank.slot && rank.others.length);
    return { hits: found, lines, ranks };
  } finally { stream.destroy(); await drain; }
}

// The simplest fraction from one number up to another: what a rolled amount was
// multiplied by, going by the whole number that came out.
function simplest(from, to) {
  const whole = Math.floor(from);
  if (whole === from || whole + 1 < to) return whole === from ? whole : whole + 1;
  return whole + 1 / simplest(1 / (to - whole), 1 / (from - whole));
}

/**
 * Other rolls for the hits of a trial, by the number of their die: the fewest
 * changes that leave every Pokemon with an HP that prints all its lines. The first
 * roll that prints a hit right can leave a point too many for a heal long after it.
 * Nothing where the trial has them all, or where no rolls do.
 */
export function fittingRolls(lines, dice) {
  const used = new Set(), faces = new Map();
  for (const { hit } of lines) {
    if (hit?.rolledAt == null) continue;
    hit.die = dice?.find(d => !used.has(d) && d.at === hit.rolledAt && !d.chance && d.from === ROLLS && d.to === -1 &&
      Math.abs((100 - d.value) / 100 - hit.roll) < 0.02);
    if (!hit.die) continue;
    used.add(hit.die);
    faces.set(hit.die, hit.die.value);
    const times = simplest(hit.amount / hit.rolled, (hit.amount + 1) / hit.rolled);
    hit.at = face => face === hit.die.value ? hit.amount : Math.floor(Math.floor(hit.base * (100 - face) / 100) * times + 1e-6);
  }
  // What each roll of the hit behind a line changes the HP there by.
  const changeOf = ({ hit, shared, now, last }) => {
    if (hit) return hit.die && [hit.die, face => -hit.at(face)];
    if (!shared?.hit.die) return;
    const { hit: dealt, sign } = shared, some = Math.abs(now - last.now);
    const part = simplest((some - 0.5) / dealt.amount, (some + 0.5) / dealt.amount);
    return [dealt.die, face => face === dealt.die.value ? now - last.now : sign * Math.max(1, Math.round(dealt.at(face) * part))];
  };
  // The fewest changes for one Pokemon to the rolls chosen so far.
  const follow = who => {
    // Each HP it can have after a line, with the fewest changes that lead there.
    let states = null;
    for (const line of lines) {
      if (line.who !== who) continue;
      const { last, now, max, room } = line, next = new Map();
      const add = (hp, changes, from, die, face) => {
        if (room && (hp / max < room[0] - 1e-9 || hp / max > room[1] + 1e-9)) return;
        if (!(next.get(hp)?.changes <= changes)) next.set(hp, { changes, from, die, face });
      };
      const change = last && now && now !== max && !line.held && changeOf(line);
      if (line.spent && states && last) {
        // What was left of it here is what the drain or the recoil went by. What
        // came of it tells the share only to a rounding, except for the HP played.
        const { last: before, now: after, max: whole, room: fits } = line.spent, some = Math.abs(after - before.now);
        const least = hp => (hp === last.now ? some : Math.round(hp * (some - 0.5) / last.now)) / whole;
        const most = hp => (hp === last.now ? some : Math.round(hp * (some + 0.5) / last.now)) / whole;
        const was = before.now / whole;
        for (const [hp, state] of states) {
          const [from, to] = after > before.now ? [was + least(hp), was + most(hp)] : [was - most(hp), was - least(hp)];
          if (!fits || to >= fits[0] - 1e-9 && from <= fits[1] + 1e-9) add(0, state.changes, state);
        }
      } else if (!states || !last || max !== last.max || now === max || !now || line.kind === '-sethp') add(now, 0, null);
      else for (const [hp, state] of states) {
        if (!change) add(line.held ? now : hp + now - last.now, state.changes, state);
        else for (let face = 0; face < ROLLS; face++) {
          const to = hp + change[1](face);
          if (to > 0) add(to, state.changes + (face !== faces.get(change[0])), state, change[0], face);
        }
      }
      // No roll does it under these spreads: say nothing about this one.
      if (!next.size) return false;
      states = next;
    }
    let at = states && [...states.values()].reduce((a, b) => b.changes < a.changes ? b : a);
    if (!at?.changes) return false;
    for (; at; at = at.from) if (at.die) faces.set(at.die, at.face);
    return true;
  };
  // A drain or a recoil ties the roll of one Pokemon to the HP of another.
  for (let round = 0, changed = true; changed && round < 4; round++) {
    changed = false;
    for (const who of new Set(lines.map(line => line.who))) changed = follow(who) || changed;
  }
  const other = [...faces].filter(([die, face]) => face !== die.value);
  return other.length ? { subs: Object.fromEntries(other.map(([die, face]) => [die.i, face])),
    turns: Object.fromEntries(other.map(([die]) => [die.i, die.mark])) } : null;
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
 * the stats that have to stay the largest. Returns the changed sets by slot.
 */
export function fitHits(model, hits, sets, { training, fixed, seed = 1, health = false, near = false, unshown, ranks = [], steps = 24000 }) {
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
  const states = new Map();
  const stateOf = slot => {
    if (!slot || slot.pinned) return null;
    if (!states.has(slot)) {
      const set = sets[slot.s][slot.i], own = kindOf(set.nature);
      states.set(slot, { slot, set, own, evs: { ...set.evs }, nature: own, tables: new Map(), hits: [],
        natures: fixed(slot) ? [own] : [...kinds.values()].filter(kind => kind.signs.spe === own.signs.spe) });
    }
    return states.get(slot);
  };
  // The logarithm of a stat by investment, for each effect a nature has on it.
  const tableOf = (state, stat, species) => {
    const key = `${stat} ${species || ''}`;
    if (!state.tables.has(key)) state.tables.set(key, [-1, 0, 1].map(() => new Float64Array(training.cap + 1)));
    const table = state.tables.get(key), { set } = state, forme = model.dex.species.get(species || set.species);
    return (evs, nature) => {
      const row = table[nature.signs[stat] + 1], v = evs[stat];
      if (!row[v]) {
        const ivs = Object.fromEntries(STAT_IDS.map(s => [s, set.ivs?.[s] ?? training.ivCap]));
        row[v] = Math.log(stat === 'hp' ? hpAt(model, forme, set, v) : model.statModify(forme.baseStats, { ...set, nature: nature.name, evs, ivs }, stat));
      }
      return row[v];
    };
  };
  const parts = [];
  for (const hit of hits) {
    const part = { hit, wrong: 0, ends: [], base: Math.log(hit.top / hit.max) };
    for (const [slot, stat, species, value, sign] of [
      hit.raises && [hit.raises.slot, hit.raises.stat, hit.raises.species, hit.raises.value, 1],
      hit.against && [hit.against.slot, hit.against.stat, hit.against.species, hit.against.value, -1],
      health && hit.given && !hit.given.slot?.max && [hit.given.slot, 'hp', null, hit.given.value, 1],
      health && !hit.target?.max && [hit.target, 'hp', null, hit.max, -1]].filter(Boolean)) {
      const state = stateOf(slot);
      if (state) part.ends.push({ state, stat, sign, value: Math.log(value), table: tableOf(state, stat, species) });
    }
    if (!part.ends.length) continue;
    parts.push(part);
    for (const state of new Set(part.ends.map(end => end.state))) state.hits.push(part);
  }
  if (!parts.length) return [];
  const all = [...states.values()];
  for (const state of all) {
    const missed = health && unshown?.(state.slot), counts = new Map();
    state.missed = missed ? () => {
      const { hp } = state.evs;
      if (!counts.has(hp)) counts.set(hp, missed(Math.round(Math.exp(tableOf(state, 'hp', null)(state.evs, state.nature)))));
      return counts.get(hp);
    } : () => 0;
    state.ranks = ranks.filter(rank => rank.slot === state.slot).map(({ first, others }) => [first, ...others]
      .map(({ stat, species, by, before }) => ({ table: tableOf(state, stat, species), by: Math.log(by), before })));
    state.stats = STAT_IDS.map(stat => tableOf(state, stat, null));
    state.from = state.stats.map(table => table(state.set.evs, state.own));
  }
  // How far a hit is, as a share, from what it took whatever its roll. Where some
  // rolls do it, a little for each that does not.
  const off = part => {
    let force = 0;
    for (const { state, table, value, sign } of part.ends) force += sign * (table(state.evs, state.nature) - value);
    const { takes: [from, to], low, floor, ceiling } = part.hit, most = Math.exp(part.base + force), least = most * low;
    part.wrong = 0;
    if (from > most) part.wrong = Math.log(from / most);
    else if (to < least) part.wrong = Math.log(least / Math.max(to, 1e-3));
    if (floor > 0 && force < Math.log(floor)) part.wrong = Math.max(part.wrong, Math.log(floor) - force);
    if (ceiling < Infinity && force > Math.log(ceiling)) part.wrong = Math.max(part.wrong, force - Math.log(ceiling));
    if (part.wrong) return part.wrong + 0.03;
    const rolls = most > least ? (Math.min(most, to) - Math.max(least, from)) / (most - least) : 1;
    return -0.002 * Math.log(Math.max(rolls, 0.02));
  };
  const cost = state => {
    let sum = 0.02 * state.missed();
    for (const part of state.hits) sum += off(part);
    for (const [first, ...others] of state.ranks) {
      const top = first.table(state.evs, state.nature) + first.by;
      for (const { table, by, before } of others) {
        const over = table(state.evs, state.nature) + by - top;
        if (over > (before ? -1e-9 : 1e-9)) sum += 0.1 + over;
      }
    }
    for (let i = 0; i < state.stats.length; i++) sum += 0.004 * Math.abs(state.stats[i](state.evs, state.nature) - state.from[i]);
    return sum;
  };
  const donors = health ? STAT_IDS.filter(s => s !== 'spe') : STAT_IDS.filter(s => s !== 'spe' && s !== 'hp');
  let now = 0, best = 0, wrong = [];
  let kept = all.map(({ evs, nature }) => ({ evs, nature }));
  for (let n = 0; n < steps; n++) {
    if (n % 64 === 0) { parts.forEach(off); wrong = parts.filter(part => part.wrong); }
    const heat = Math.max(1e-5, (near ? 0.005 : 0.05) * (1 - n / steps) ** 3);
    const { state, stat } = pick((wrong.length && random() < 0.7 ? pick(wrong) : pick(parts)).ends);
    const { evs, nature } = state;
    let next = evs, other = nature;
    if (random() < 0.15) other = pick(state.natures);
    else {
      const to = random() < 0.3 ? Math.floor(random() * (cap / step + 1)) * step :
        evs[stat] + (random() < 0.5 ? -step : step) * (1 + Math.floor(random() ** 2 * cap / step / 3));
      next = { ...evs, [stat]: Math.max(0, Math.min(cap, to)) };
      let excess = -training.budget;
      for (const s of STAT_IDS) excess += next[s];
      for (let k = Math.floor(random() * donors.length), left = donors.length; excess > 0 && left > 0; k++, left--) {
        const from = donors[k % donors.length];
        if (from === stat) continue;
        const take = Math.min(next[from], Math.ceil(excess / step) * step);
        next[from] -= take;
        excess -= take;
      }
      if (excess > 0) continue;
    }
    const was = cost(state);
    state.evs = next;
    state.nature = other;
    const change = cost(state) - was;
    if (change > 0 && random() >= Math.exp(-change / heat)) { state.evs = evs; state.nature = nature; continue; }
    now += change;
    if (now < best - 1e-9) { best = now; kept = all.map(({ evs, nature }) => ({ evs, nature })); }
  }
  all.forEach((state, i) => Object.assign(state, kept[i]));
  return all.filter(({ set, own, evs, nature }) => nature !== own || STAT_IDS.some(s => evs[s] !== set.evs[s]))
    .map(({ slot, set, own, evs, nature }) => ({ slot, patch: { evs, nature: nature === own ? set.nature : nature.name } }));
}
