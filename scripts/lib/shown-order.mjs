/**
 * Whether the Speeds that Pokemon are given allow the orders a log shows.
 *
 * Gen 3's Quick Claw prints nothing: its holder only acts first. Where it was
 * allowed, an order that no EVs and natures allow is all that tells of it.
 */

// Hardly any Pokemon gives up Speed that costs it nothing: what a Hidden Power's type takes, and a nature.
const LEAST = [30, 0, 0.9], MOST = [31, 63, 1.1];

const STAGES = [2 / 8, 2 / 7, 2 / 6, 2 / 5, 2 / 4, 2 / 3, 1, 3 / 2, 2, 5 / 2, 3, 7 / 2, 4];

/**
 * True where no such Speeds allow the orders in `lines`, a singles battle of a generation
 * that settles the order of a turn before it begins. An order counts when it goes by
 * Speed alone: two moves of one priority, two switches, and two lines that one
 * weather or effects of one place at the end of a turn wrote, or a move and the interrupted choice
 * of one that could only have chosen a move of that priority or a higher one. `slowest` is the least
 * priority a species can choose: one that an Encore made use another move had not chosen it.
 */
export function outOfOrder(dex, lines, slowest = () => -Infinity) {
  const mons = new Map(), active = {}, rules = [], interrupted = [], turn = { acts: [], before: null, off: false };
  let weather = '', ended = false, last = null, fallen = {};
  const statOf = (species, level, [iv, ev, nature]) => Math.floor(Math.floor((2 * species.baseStats.spe + iv + ev) * level / 100 + 5) * nature);
  const effectOf = from => (from.startsWith('item: ') ? dex.items.get(from.slice(6)) : from === 'Leech Seed' ? dex.moves.get(from).condition : dex.conditions.get(from));
  const enter = (side, who, details) => {
    const [name, ...rest] = details.split(', '), species = dex.species.get(name), level = Number(rest.find(x => /^L\d+$/.test(x))?.slice(1) || 100);
    const key = `${side}|${who}|${name}`;
    if (!mons.has(key)) mons.set(key, { low: statOf(species, level, LEAST), high: statOf(species, level, MOST), species, status: '', moves: new Set() });
    active[side] = { mon: mons.get(key), stage: 0 };
  };
  // What multiplies its Speed now, at the least and at the most: an ability that goes by the
  // weather may be its own or not.
  const pace = (one, { bare = false } = {}) => {
    if (!one || one.changed) return null;
    const by = bare ? 1 : STAGES[one.stage + 6] * (one.mon.status === 'par' ? 1 / 4 : 1);
    const abilities = Object.values(one.mon.species.abilities);
    const quick = abilities.some(a => ({ 'Swift Swim': 'RainDance', Chlorophyll: 'SunnyDay' })[a] === (weather || 'none'));
    const most = by * (quick ? 2 : 1);
    // With no alternative ability the same bound applies at both ends,
    // unless another ability could have suppressed the weather.
    const certain = quick && !bare && abilities.length === 1 && !Object.values(active).some(x =>
      x && (x.unknownAbility || Object.values(x.mon.species.abilities).some(a => dex.abilities.get(a).suppressWeather)));
    return { mon: one.mon, least: certain ? most : by, most };
  };
  const paces = options => ({ p1: pace(active.p1, options), p2: pace(active.p2, options) });
  const before = (a, b, strictly = false) => { if (a && b && a.mon !== b.mon) rules.push([a, b, strictly]); };
  for (const [i, line] of lines.entries()) {
    const [, kind, who = '', what = '', on = ''] = line.split('|'), side = who.slice(0, 2), from = /\|\[from\] ?([^|]*)/.exec(line)?.[1] || '';
    const one = active[side];
    if (one && (kind === '-transform' || kind === '-endability' || kind === '-ability' && from)) one.unknownAbility = true;
    // What the first of two replacements met as it came in stands before the other one.
    const met = last?.kind === 'switch' && (from === 'Spikes' || kind === '-weather' && from.startsWith('ability: '));
    if (kind === 'turn') {
      if (ended) weather = '';
      for (const x of Object.values(active)) if (x.later) { x.stage = Math.min(6, x.stage + x.later); x.later = 0; }
      Object.assign(turn, { acts: [], before: paces(), off: false, encored: null, departed: null });
      fallen = {}; last = null;
    } else if (kind === 'switch' || kind === 'drag') {
      // Take two voluntary switches by those leaving, or two
      // replacements by those that fainted.
      const leaving = fallen[side] || (!fallen.p1 && !fallen.p2 && !turn.off && !turn.acts.length && turn.before?.[side]);
      if (kind === 'switch' && leaving && !from) {
        // Entry announcements can separate two voluntary switches.
        const prior = fallen[side] ? last : turn.departed;
        if (prior?.kind === 'switch' && prior.side !== side) before(prior.pace, leaving);
        last = { kind: 'switch', side, pace: leaving };
        if (!fallen[side]) turn.departed = last;
      } else last = null;
      const kept = from === 'Baton Pass' ? one?.stage : 0;
      if (turn.acts.length < 2) turn.off ||= kind === 'drag';
      enter(side, who.slice(5), what);
      active[side].stage = kept || 0;
      if (/ par\b/.test(on)) active[side].mon.status = 'par'; else active[side].mon.status = '';
    } else if (kind === 'move') {
      last = null;
      if (from && from !== 'lockedmove') continue;
      const move = dex.moves.get(what);
      if (move.exists && move.id !== 'struggle') (one?.copied || one?.mon)?.moves.add(move.id);
      // A switch interception can precede the ordinary actions. When
      // the foe has already acted, it counted first either way.
      if (!turn.acts.length && move.condition?.onFoeBeforeSwitchOut) turn.off = true;
      turn.acts.push({ side, selfdestruct: move.selfdestruct, priority: move.exists ? move.priority : null });
      const [a, b] = turn.acts;
      if (b && turn.encored === b.side && a.priority !== null) b.priority = one && slowest(one.mon.species) >= a.priority ? a.priority : null;
      if (b && !turn.off && turn.acts.length === 2 && a.side !== b.side && a.priority !== null && a.priority === b.priority) before(turn.before?.[a.side], turn.before?.[b.side]);
    } else if (kind === 'cant' || kind === 'faint') {
      // A status can print before the chosen move on the very same
      // action. Read its priority from that move, not the whole pool.
      if (kind === 'cant' && lines[i + 1]?.startsWith(`|move|${who}|`)) continue;
      // If the first choice was stopped, a later turn can still
      // complete its moveset and tell us how early it could act.
      if (kind === 'cant' && !turn.off && !turn.acts.length && turn.encored !== side && one && !one.changed) {
        const [, next, foe, name] = (lines[i + 1] || '').split('|');
        const move = next === 'move' && dex.moves.get(name);
        if (move?.exists && !lines[i + 1].includes('[from]') && foe.slice(0, 2) !== side && turn.before?.[side]?.mon === one.mon) {
          interrupted.push([turn.before[side], turn.before[foe.slice(0, 2)], move.priority]);
        }
      }
      // A choice cut short before it was shown still came after the
      // first move. Ask about the whole move pool if the set is incomplete.
      const [first] = turn.acts;
      // A move that costs its user the rest of its HP can also leave
      // the other side's choice unprinted.
      const cost = kind === 'faint' && first?.side === side && first.selfdestruct;
      const later = cost ? (side === 'p1' ? 'p2' : 'p1') : side;
      const start = turn.before?.[later], holder = active[later];
      if (first && turn.acts.length === 1 && first.side !== later && !turn.off && turn.encored !== later && first.priority !== null &&
        start && start.mon === holder?.mon && !holder.changed && !holder.mon.moves.has('mimic')) {
        const { moves, species } = holder.mon;
        // With moves still unseen, require a visible interruption:
        // a bare faint need not be the result of the first attack.
        const stopped = cost || kind === 'cant' || lines[i - 1] === `|-damage|${who}|0 fnt`;
        const certain = moves.size === 4 ? [...moves].every(id => dex.moves.get(id).priority >= first.priority) :
          stopped && slowest(species) >= first.priority;
        if (certain) before(turn.before[first.side], start);
        else if (stopped && moves.size < 4) interrupted.push([turn.before[first.side], start, first.priority, true]);
      }
      if (kind === 'cant') turn.off = true;
      else {
        fallen[side] = one && { ...pace(active[side], { bare: true }) };
        if (!fallen[side]?.mon) delete fallen[side];
        // A faint can finish one residual before the other side's
        // effect, even when a silent drain healed it in between.
        if (last?.side === side && last.kind !== 'switch') continue;
        last = null;
      }
    } else if (kind === '-boost' || kind === '-unboost') {
      const by = (kind === '-boost' ? 1 : -1) * Number(on);
      if (what === 'spe' && one) one[one.lately ? 'later' : 'stage'] = one.lately ? by : Math.max(-6, Math.min(6, one.stage + by));
      if (one) one.lately = false;
    } else if (kind === '-ability') {
      // Every Speed at the end of a turn was read before a Speed Boost there raised one.
      if (one) one.lately = what === 'Speed Boost';
    } else if (kind === '-setboost') {
      if (what === 'spe' && one) one.stage = Number(on);
    } else if (kind === '-clearallboost') {
      for (const x of Object.values(active)) x.stage = 0;
    } else if (/^-(?:copyboost|swapboost|clearboost|clearnegativeboost|clearpositiveboost|invertboost|transform)$/.test(kind)) {
      if (one) one.changed = true;
      // The copy can reveal the rest of the original set, even after
      // its owner has switched out.
      if (one && kind === '-transform') one.copied = active[what.slice(0, 2)]?.mon;
    } else if (kind === '-start') {
      if (what === 'Encore') turn.encored = side;
    } else if (kind === '-status') {
      if (one) one.mon.status = what;
    } else if (kind === '-curestatus') {
      if (one) one.mon.status = '';
    } else if (kind === '-cureteam') {
      for (const [key, mon] of mons) if (key.startsWith(side)) mon.status = '';
    } else if (kind === '-weather') {
      // One that ends still counts for the rest of the turn: every Speed was read before.
      if (who === 'none') ended = true; else { weather = who; ended = false; }
      if (!met) last = null;
    }
    // Two lines in a row at the end of a turn, one for each side, that effects of one place
    // wrote. Among those as fast as one another a second number says which comes first.
    // A timed volatile can expire silently in the same residual
    // order as the other holder's heal. Its suborder still counts.
    const expiry = kind === '-end' && on === '[silent]' && what.startsWith('move: ') &&
      lines[i + 2] === '|upkeep' && dex.moves.get(what.slice(6)).condition;
    const effect = expiry?.duration ? expiry : kind === '-start' ? /^perish\d$/.test(what) && dex.moves.get('Perish Song').condition :
      /^-(?:damage|heal)$/.test(kind) && from && (from === weather ? { onResidualOrder: 'weather' } : effectOf(from));
    if (effect?.onResidualOrder && (expiry || !line.includes('[silent]'))) {
      const then = effect.onResidualSubOrder || 0;
      if (last?.kind === effect.onResidualOrder && last.side !== side) before(last.pace, pace(one), last.then > then);
      last = { kind: effect.onResidualOrder, side, pace: pace(one), then };
      // A transfer can fill the other holder before its item gets
      // to heal. Another turn of the same stay can reveal that item.
      const recipient = /\|\[of\] (p[12]a: [^|]+)$/.exec(line)?.[1];
      if (recipient && kind === '-damage' && lines[i + 1]?.startsWith('|-heal|' + recipient + '|100/100') &&
          lines[i + 1].endsWith('|[silent]') && lines[i - 1]?.startsWith('|-damage|' + recipient + '|')) {
        for (const step of [-1, 1]) for (let j = i + step; j >= 0 && j < lines.length; j += step) {
          const [, event, target] = lines[j].split('|');
          if (target?.slice(0, 3) !== recipient.slice(0, 3)) continue;
          if (['switch', 'drag', '-item', '-enditem', 'faint'].includes(event)) break;
          if (event !== '-heal' || !lines[j].includes('|[from] item: ')) continue;
          const item = effectOf(lines[j].split('|[from] ')[1]);
          if (item.onResidualOrder === last.kind) before(last.pace, pace(active[recipient.slice(0, 2)]), then > item.onResidualSubOrder);
          break;
        }
      }
    } else if (!met && !/^(?:switch|)$/.test(kind) && !line.includes('[silent]')) last = null;
  }
  for (const [first, second, priority, later] of interrupted) {
    const { moves } = (later ? second : first).mon;
    if (moves.size === 4 && !moves.has('mimic') && [...moves].every(id => later ? dex.moves.get(id).priority >= priority : dex.moves.get(id).priority <= priority)) before(first, second);
  }
  // Every order bounds the two it names by one another. A changed Speed is cut to a whole
  // number at each step, so it can be up to 2 less than what the multipliers say.
  for (let moved = true; moved;) {
    moved = false;
    for (const [a, b, strictly] of rules) {
      const slack = a.most === 1 && b.least === 1 ? -Number(strictly) : 2;
      const high = Math.floor((a.mon.high * a.most + slack) / b.least), low = Math.ceil((b.mon.low * b.least - slack) / a.most);
      if (high < b.mon.high) { b.mon.high = high; moved = true; }
      if (low > a.mon.low) { a.mon.low = low; moved = true; }
      if (b.mon.high < b.mon.low || a.mon.high < a.mon.low) return true;
    }
  }
  return false;
}
