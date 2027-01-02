/**
 * Holds a battle to a replay in all that only the spreads decide.
 *
 * HP goes where the replay has it, and of those that nothing but Speed tells apart the one
 * it shows next goes first. What else happens is up to Showdown, so a battle that parts from
 * the replay under this does so for something no spread mends: an item, an ability, a move, a
 * choice or a die. This only asks what to look for. No battle played so is ever an answer.
 */
import { createRequire } from 'module';
import { battleLines } from './protocol.mjs';

const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');

// The line that shows an action as it is taken.
const SHOWS = [[/switch$/, /^\|switch\|/], [/^terastallize$/, /^\|-terastallize\|/], [/^megaEvo/, /^\|-(?:mega|burst)\|/], [/^runDynamax$/, /^\|-start\|[^|]*\|(?:Dyna|Giganta)max/], [/^(?:beforeTurn|priorityCharge)Move$/, /^\|-singleturn\|/], [/^move$/, /^\|(?:move|cant)\|/]];
const SOFT = /^\|(?:tier|rated|rule|showteam|teampreview)\b/;
// Whether a handler adds lines of this kind itself.
const addsSuch = (handler, kind) => String(handler ?? '').includes(`.add("${kind.split('|')[1]}"`);
/** Where the lines of a turn show an action of its queue, which for a switch is that of the one going out. */
export function shownAt(dex, action, lines) {
  const mon = holderOf(action), [out, shows] = SHOWS.find(([choice]) => choice.test(action.choice)) || [];
  if (!mon || !shows) return Infinity;
  const slot = `|${mon.getSlot()}: `;
  // One in disguise can drop it before it acts.
  const real = lines.find(line => line.startsWith(`|replace${slot}`)), whose = out.test('switch') ? [slot] : [`|${mon}|`, ...real ? [`|${real.split('|')[2]}|`] : []];
  // What comes before a move can stop it without a word of it (confusion, Bide).
  const stops = (line, kind) => action.choice === 'move' && line.startsWith(kind) && addsSuch(dex.conditions.get(line.split('|')[3]?.replace(/^move: /, '')).onBeforeMove, kind);
  const own = line => whose.some(name => line.replace(/^\|[^|]*/, '').startsWith(name));
  const at = lines.findIndex(line => (shows.test(line) || stops(line, '|-activate|')) && !/\[from\](?! ?lockedmove)/.test(line) && own(line));
  // A Bide that comes to nothing shows only its end.
  const ended = at < 0 ? lines.findIndex(line => stops(line, '|-end|') && own(line)) : at;
  return ended < 0 ? Infinity : ended;
}
const ACTIONS = /^(?:move|beforeTurnMove|priorityChargeMove|switch|instaswitch|megaEvo.?|terastallize|runDynamax)$/;
const holderOf = x => [x, x.pokemon, x.effectHolder].find(mon => mon?.getActionSpeed);
const alike = (a, b) => (a.order || 0) === (b.order || 0) && (a.priority || 0) === (b.priority || 0);

/** Calls this as the battle starts, once its rules are in force: with no preview the leads are in before the last command of its header is done. */
export function beforeStart(battle, hook) {
  const { runPickTeam } = battle;
  battle.runPickTeam = function (...args) {
    battle.runPickTeam = runPickTeam;
    hook();
    return runPickTeam.apply(this, args);
  };
}

/**
 * Holds a battle that was played so while it is played again. `turns` has the replay's lines by
 * turn. Gives how much each hit takes and each heal gives by itself, by where the log stood.
 * With `ties` only those as fast as one another go in the replay's order.
 */
export function holdAgain(battle, turns, channel, ties = false) {
  return holdTo(battle, () => {
    const from = battle.log.findLastIndex(line => line.startsWith('|turn|')) + 1;
    const got = battleLines(extractChannelMessages(battle.log.slice(from).join('\n'), [channel])[channel]);
    return { want: turns[battle.turn] || [], got: battle.turn ? got : got.filter(line => !SOFT.test(line)) };
  }, channel, undefined, ties);
}

/**
 * `sofar()` gives the lines the replay has on this turn and those of the battle. How far the HP
 * that a hit or a heal would have left is from what the replay shows goes to `off`, as a share.
 * `other` of what it gives says where an effect was made to choose the other of two stats, `at`
 * has the same amounts by the line of the replay, and `gaps` how much faster the first of two
 * was that the replay has act in that order (`after` has all that come before one, `beside` those that only stand where their holder's others do). `covered` has the hits that a Substitute took, and
 * `sets` the HP it would have had where a move set it or where it came back in. `singleEvent`
 * is the one that answers by the HP they have.
 */
export function holdTo(battle, sofar, channel, off, ties = false) {
  const naturals = Object.assign(new Map(), { other: new Set(), covered: new Map(), sets: new Map(), at: new Map(), gaps: new Map(), after: new Map(), beside: new WeakSet(), sure: new Map() });
  let raised, compared;
  const sees = channel < 0 ? 'all' : `p${channel}`;
  let length = -1, last, here = 0;
  // The lines still to come, or none once the two have parted.
  const ahead = () => {
    if (length === battle.log.length) return last;
    length = battle.log.length;
    const { want, got } = sofar();
    // Showdown still adds to the line of the last move: whom it reached, or that it failed.
    const open = got.findLastIndex(line => line.startsWith('|move|')), bare = line => line.split('|', 4).join('|');
    here = got.length;
    return last = got.length <= want.length && got.every((line, i) => line === want[i] || i === open && bare(line) === bare(want[i])) ? want.slice(got.length) : [];
  };
  const hpOf = (line) => line?.split('|').find(x => /^\d+(?:\/\d+)?[a-z]?(?: |$)/.test(x))?.split(' ')[0];
  const shown = (mon, hp) => {
    const was = mon.hp;
    mon.hp = hp;
    try { const { side, secret, shared } = mon.getHealth(); return (sees === side || sees === 'all' ? secret : shared).split(' ')[0]; } finally { mon.hp = was; }
  };
  // The HP nearest to what it would have that shows as the replay has it.
  const nearest = (mon, line, would) => {
    const text = hpOf(line);
    if (text === undefined) return;
    if (text === '0') return 0;
    const [hp, most = 100] = text.replace(/[a-z]$/, '').split('/').map(Number), middle = hp / most * mon.maxhp;
    const near = Array.from({ length: Math.ceil(mon.maxhp / most) * 2 + 3 }, (_, k) => Math.floor(middle - mon.maxhp / most) - 1 + k)
      .filter(x => x > 0 && x <= mon.maxhp && shown(mon, x) === text).sort((a, b) => Math.abs(a - would) - Math.abs(b - would));
    // What it ate because of this says that it was low enough for that.
    const [, then = ''] = ahead().slice(ahead().indexOf(line)).filter(x => x.split('|')[2] === `${mon}`);
    if (near.length) return then.startsWith('|-enditem|') && then.endsWith('|[eat]') ? Math.min(...near) : near[0];
    // No HP out of this maximum shows as that, so another maximum has to: show it all the same. One that
    // shows as the same number marked otherwise is on the wrong side of a half or a fifth.
    const bare = text => text.replace(/[a-z]$/, ''), able = [Math.round, Math.floor, Math.ceil].map(cut => Math.min(Math.max(cut(middle), 1), mon.maxhp));
    const as = able.find(x => bare(shown(mon, x)) !== bare(text)) ?? able[0];
    told.set(mon, { hp: as, text });
    return as;
  };
  // The least and the most HP that show as what it has, or the next beyond: out of another maximum the share can lie in between.
  const span = mon => [-1, 1].map(by => {
    let { hp } = mon;
    const text = shown(mon, hp);
    while (hp + by > 0 && hp + by <= mon.maxhp && shown(mon, hp + by) === text) hp += by;
    return hp + by > 0 && hp + by < mon.maxhp ? hp + by : hp;
  });
  const told = new Map();
  for (const mon of battle.sides.flatMap(side => side.pokemon)) {
    const { damage, heal, sethp, getBestStat, getHealth, getStat } = mon;
    mon.getStat = function (...args) { compared = battle.log.length; return getStat.apply(this, args); };
    mon.getHealth = () => {
      const health = getHealth(), { hp, text } = told.get(mon) || {};
      if (hp !== mon.hp) return health;
      const [field, own] = sees === 'all' || sees === health.side ? ['secret', health.secret] : ['shared', health.shared];
      return { ...health, [field]: [text, ...own.split(' ').slice(1)].join(' ') };
    };
    const next = (kind, within = 1) => ahead().slice(0, within).find(line => line.startsWith(`|${kind}|${mon}|`));
    mon.damage = function (amount, ...rest) {
      // A hit for nothing still shows how much it took where that went by the HP of both, but not where something took it all (Disguise).
      const line = next('-damage'), hp = this.hp && line && (amount > 0 || amount === 0 && hpOf(line) !== shown(this, this.hp)) ? nearest(this, line, Math.max(this.hp - Math.trunc(amount), 0)) : undefined;
      if (hp === undefined) return damage.call(this, amount, ...rest);
      const own = raised?.mon === this ? raised.value : amount;
      raised = null;
      naturals.set(battle.log.length, -Math.max(Math.trunc(own), 1));
      naturals.at.set(here, own / this.maxhp);
      off?.(Math.abs(Math.max(this.hp - Math.trunc(own), 0) - hp) / this.maxhp);
      if (hp >= this.hp) this.hp = hp + 1;
      return damage.call(this, this.hp - hp, ...rest);
    };
    mon.heal = function (amount, ...rest) {
      const hp = amount > 0 && this.hp && this.hp < this.maxhp ? nearest(this, next('-heal'), Math.min(this.hp + Math.trunc(amount), this.maxhp)) : undefined;
      if (hp === undefined) return heal.call(this, amount, ...rest);
      naturals.set(battle.log.length, Math.trunc(amount));
      naturals.at.set(here, amount / this.maxhp);
      off?.(Math.abs(Math.min(this.hp + Math.trunc(amount), this.maxhp) - hp) / this.maxhp);
      if (hp <= this.hp) this.hp = Math.max(hp - 1, 1);
      return heal.call(this, hp - this.hp, ...rest);
    };
    // Which of its stats is the best goes by the spread, and the line about it says so.
    mon.getBestStat = function (...rest) {
      const line = ahead().find(line => new RegExp(`^\\|-(?:start|boost)\\|${this.side.id}[a-d]: `).test(line) && line.split('|')[2] === `${this}`);
      const own = getBestStat.call(this, ...rest);
      return /(?:protosynthesis|quarkdrive|\|)(atk|def|spa|spd|spe)(?:\||$)/.exec(line)?.[1] || own;
    };
    mon.sethp = function (to) {
      // One that is revived shows it as a heal.
      const hp = this.hp && nearest(this, next('-sethp', 2) || next('-heal'), to);
      // Showdown cuts it to a whole number there.
      if (hp) naturals.sets.set(battle.log.length, Math.trunc(to));
      return sethp.call(this, hp || to);
    };
  }
  const { runEvent, singleEvent, eachEvent, speedSort, boost } = battle, { switchIn, getDamage } = battle.actions;
  naturals.singleEvent = singleEvent;
  // What an effect raises after it compared stats (Download) goes by the spreads of those it read.
  battle.boost = function (boosts, target = this.event?.target, ...rest) {
    const [[stat, by] = [], ...more] = Object.entries(boosts), [, kind, who, other, times] = ahead().slice(0, 2).find(line => /^\|-(?:un)?boost\|/.test(line))?.split('|') || [];
    if (compared === this.log.length && !more.length && kind === (by > 0 ? '-boost' : '-unboost') && who === `${target}` && other !== stat && Number(times) === Math.abs(by)) {
      naturals.other.add(this.log.length);
      boosts = { [other]: by };
    }
    return boost.call(this, boosts, target, ...rest);
  };
  // A move that compares the stats of both to choose what it goes by shows which that was. Its own
  // handler makes the same of it when one of those stats is far larger.
  battle.singleEvent = function (event, effect, state, user, target, move, ...rest) {
    const ask = () => singleEvent.call(this, event, effect, state, user, target, move, ...rest);
    // Whether one goes on at all can be up to the HP of its user (Substitute), which shows as a share of the
    // maximum, or to who of two has more (Endeavor), where the maxima that nobody sees count as well.
    if (event.startsWith('Try') && /\.hp\b/.test(String(effect?.[`on${event}`])) && user?.hp && ahead().length) {
      const at = this.log.length, mons = [user, target].filter(mon => mon?.hp), line = ahead()[0];
      const refused = /^\|-(?:immune|fail)\|/.test(line) && mons.some(mon => line.split('|')[2] === `${mon}`);
      const ends = mon => (mons.some(other => other !== mon) ? [1, mon.maxhp] : span(mon));
      for (const [mon, as] of [[user, user.hp], ...mons.flatMap(mon => ends(mon).map(as => [mon, as]))]) {
        const { hp } = mon;
        mon.hp = as;
        let gives;
        try { gives = ask(); } finally { mon.hp = hp; }
        // What it prints itself tells (Dive); where it prints nothing, whether the move then failed.
        if (this.log.length > at ? ahead().length : refused === !(gives || gives === undefined)) return gives;
        this.log.length = at;
      }
    }
    if (event !== 'ModifyMove' || !target || !move?.flags) return ask();
    const was = { ...move, flags: { ...move.flags } }, gave = ask(), [, shows] = /\|\[anim\] [^|]* (Physical|Special)(?:\||$)/.exec(ahead()[0]) || [];
    if (!shows || shows === move.category) return gave;
    const { getStat } = user;
    for (const more of ['atk', 'spa']) {
      Object.assign(move, was, { flags: { ...was.flags } });
      user.getStat = function (stat, ...how) { return getStat.call(this, stat, ...how) * (stat === more ? 1000 : 1); };
      try { ask(); } finally { user.getStat = getStat; }
      if (shows === move.category) break;
    }
    return gave;
  };
  battle.runEvent = function (event, target, source, effect, value, ...rest) {
    // Something can keep it up at 1 HP only where a hit is as much as it has left.
    if (event === 'Damage' && value > 0 && target?.hp) {
      const lines = ahead(), own = lines.slice(0, 3).findIndex(line => line.startsWith(`|-damage|${target}|`)), hp = own < 0 ? undefined : nearest(target, lines[own], Math.max(target.hp - value, 0));
      const was = value;
      // How strong it was also counts where something then keeps it from landing so.
      if (own === 0) naturals.at.set(here, value / target.maxhp);
      if (hp && value >= target.hp && own === 0) value = Math.max(target.hp - hp, 1);
      else if (own > 0 && hp <= target.maxhp / 50 && value < target.hp && effect?.effectType === 'Move' && lines[0].includes(`|${target}|`)) value = target.hp;
      raised = value === was ? null : { mon: target, value: was };
    }
    const gives = runEvent.call(this, event, target, source, effect, value, ...rest);
    if (event === 'Damage') {
      naturals.asked = value;
      // What takes a share of it off (Heatproof) would have taken as much off the whole of it. What leaves it at 1 HP would not.
      if (raised?.mon === target && value > 0 && gives > 0 && gives !== target.hp - 1) raised.value *= gives / value;
    }
    return gives;
  };
  // A Substitute shows whether it held.
  battle.actions.getDamage = function (source, target, ...rest) {
    const outer = working;
    working = true;
    let amount;
    try { amount = getDamage.call(this, source, target, ...rest); } finally { working = outer; }
    const { hp } = target?.volatiles.substitute || {};
    if (!hp || typeof amount !== 'number' || battle.event?.id !== 'TryPrimaryHit') return amount;
    naturals.covered.set(battle.log.length, amount);
    const line = ahead()[0] || '', about = kind => line.startsWith(`|-${kind}|${target}|`) && /\|(?:move: )?Substitute(?:\||$)/.test(line);
    return about('end') ? Math.max(amount, hp) : about('activate') ? Math.min(amount, hp - 1) : amount;
  };
  // What it healed on its way out shows as it comes back.
  battle.actions.switchIn = function (mon, ...rest) {
    // What ends on the one going out prints first (Protosynthesis).
    const line = ahead().find(line => !line.startsWith('|-')) || '', [, kind, , , text] = line.split('|');
    if (/^(?:switch|drag)$/.test(kind) && mon.hp && text) {
      const hp = nearest(mon, `|${text}`, mon.hp);
      if (hp && Math.abs(hp - mon.hp) <= mon.maxhp / 50) {
        const own = mon.hp, from = battle.log.length;
        mon.hp = hp;
        const gives = switchIn.call(this, mon, ...rest), at = battle.log.findIndex((line, i) => i > from && line.startsWith(`|${kind}|`));
        if (at > 0) naturals.sets.set(at - 1, own);
        return gives;
      }
    }
    return switchIn.call(this, mon, ...rest);
  };
  // Of what one sort put together, who prints first in the replay goes first.
  // One that was gone (`goneAt`) before it printed anything only comes after those before that.
  // Where only a guess says which line was its own, that tells nothing of their Speeds, save with those
  // it has in `guessed`: these came before it whatever else did. Or where it then does print that line itself (`sure`).
  let compare, working = false;
  const guessed = new Map();
  const place = (list, same, keyOf, goneAt = () => Infinity) => {
    for (const x of list) {
      const group = list.flatMap((y, i) => (same(x, y) && !(ties && compare(x, y)) ? [i] : [])).filter(i => holderOf(list[i]));
      if (group.length < 2 || group[0] !== list.indexOf(x)) continue;
      const keyed = group.map(i => { const y = list[i], key = keyOf(y); return key < Infinity ? [y, key] : [y, goneAt(y), true]; }).filter(([, key]) => key < Infinity), shows = y => keyed.some(([x]) => x === y);
      // Of those as fast as one another the ones that show nothing go first, whichever a draw put there, so that the same dice lead here again.
      for (let k = 1; k < group.length; k++) for (let j = k; j && !shows(list[group[j]]) && shows(list[group[j - 1]]) && !compare(list[group[j - 1]], list[group[j]]); j--) {
        [list[group[j - 1]], list[group[j]]] = [list[group[j]], list[group[j - 1]]];
      }
      const at = group.filter(i => shows(list[i]));
      keyed.sort(([, a], [, b]) => a - b).forEach(([y], k) => { list[at[k]] = y; });
      for (let k = 1; k < keyed.length; k++) {
        const two = keyed[k][0], open = x => guessed.has(x) && !naturals.sure.has(x);
        const before = keyed.slice(0, k).map(([x]) => x).filter((x, i) => (open(two) ? guessed.get(two).includes(x) : !keyed[i][2] && !open(x))), one = before.findLast(x => !naturals.sure.has(x));
        if (before.length) naturals.after.set(two, before);
        if (!one || naturals.sure.has(two)) continue;
        // Where the slower goes first a Speed can count as less than nothing.
        naturals.gaps.set(`${here}|${holderOf(one).fullname}|${holderOf(two).fullname}`, Math.log(one.speed / two.speed) * Math.sign(one.speed));
      }
    }
  };
  let each;
  battle.eachEvent = function (event, ...rest) {
    const was = each;
    each = event;
    try { return eachEvent.call(this, event, ...rest); } finally { each = was; }
  };
  battle.speedSort = function (list, comparator) {
    speedSort.call(this, list, ...comparator ? [comparator] : []);
    compare = comparator || this.comparePriority;
    for (const x of list) naturals.after.delete(x);
    if (list.length < 2) return;
    // Nothing shows an action after the turn, another effect once the next one acts, or what bears on a hit behind what that took.
    const until = (lines, ends) => { const at = lines.findIndex(line => ends.test(line)); return at < 0 ? lines : lines.slice(0, at); };
    const lines = until(ahead(), list === this.queue.list ? /^\|turn\|/ : working ? /^\|(?:move|cant|switch|drag|turn|upkeep|-damage)\b/ : /^\|(?:move|cant|switch|drag|turn|upkeep)\b/);
    if (list === this.queue.list) {
      place(list, (a, b) => alike(a, b) && ACTIONS.test(a.choice) && ACTIONS.test(b.choice), x => shownAt(this.dex, x, lines), (x) => {
        // What never shows comes after all that does where the battle was over by then, or a faint ended the turn (Gen 3). Else
        // something stopped it without a word (Sky Drop), whenever that was. The action of one that is down already says nothing either, nor does one that need not show (Pursuit).
        if (holderOf(x).fainted || /^(?:beforeTurn|priorityCharge)Move$/.test(x.choice)) return Infinity;
        const mon = holderOf(x), slot = `${mon.getSlot()}: `, at = lines.findIndex(line => line === `|faint|${mon}` || line.startsWith(`|-damage|${mon}|0`) || /^\|(?:drag|switch)\|/.test(line) && line.split('|')[2].startsWith(slot));
        return at >= 0 ? at : lines.some(line => /^\|(?:win|tie|faint)\b/.test(line)) ? lines.length : Infinity;
      });
      return;
    }
    // What starts on the whole field names whose it is behind that, and so does what one gives to somebody else.
    const outside = line => { const who = /^\|[^|]*\|(p[12][a-d]?: [^|]*)/.exec(line)?.[1]; return !who || !list.some(x => `${holderOf(x)}` === who); };
    // So does one that does something to another which has no such effect itself (Frisk).
    const others = (line, by) => by && !list.some(y => y.effect === by.effect && `${holderOf(y)}` === line.split('|')[2]);
    // What one of them brought about is no line of what it did that to (Trace, Frisk).
    const causeOf = line => /\[from\] (?:[a-z]+: )?([^|]+)/.exec(line)?.[1];
    const caused = (line, by) => by && by.effect?.name !== causeOf(line) && list.some(y => y.effect && y.effect.name === causeOf(line) && line.includes(`${holderOf(y)}`));
    const about = (line, mon, by) => !caused(line, by) && (line.includes(`|${mon}`) || (outside(line) || others(line, by)) && line.includes(`|[of] ${mon}`));
    // The status beside its HP is not what the line is about, and one name can end in another (Toxic Spikes). Nor is what
    // the effect it names did that with (the item that Symbiosis gives away).
    const says = (line, name) => line.replace(/^(\|-activate\|[^|]*\|[^|]*)(?:\|[^[|][^|]*)+/, '$1').replace(/(\|\d+(?:\/\d+)?[a-z]?) [a-z]+(?=\||$)/, '$1').split(/\||: |\] |\[/).some(part => part.startsWith(name));
    // Where both it names have that effect, either can have done it to the other (Frisk). A status that is cured did not do that.
    const unsaid = (line, by) => by?.effect?.effectType === 'Status' && line.startsWith('|-curestatus|') ||
      by && by.effect?.name === causeOf(line) && [/^\|[^|]*\|([^|]*)/, /\|\[of\] ([^|]*)/].map(whose => whose.exec(line)?.[1]).every((name, i, two) => name !== two[1 - i] && list.some(y => y.effect === by.effect && `${holderOf(y)}` === name));
    // Nor is it the one that another with that effect did it to (Imposter).
    const undergone = (line, mon, by) => by && !line.includes('|[of] ') && line.split('|')[2] !== `${mon}` && list.some(y => y !== by && y.effect === by.effect && `${holderOf(y)}` === line.split('|')[2]);
    const first = (mon, name, by) => { const at = name ? lines.findIndex(line => about(line, mon, by) && says(line, name) && !unsaid(line, by) && !undergone(line, mon, by)) : -1; return at < 0 ? Infinity : at; };
    if (comparator || list.every(x => x.getAbility)) {
      if (list.some(mon => first(mon, this.effect?.name) < Infinity)) {
        // Where one gives to somebody else nobody was asked before.
        const gives = !comparator && !each && lines.find(line => line.includes(this.effect.name) && /^\|[^|]*\|p[12][a-d]?: /.test(line) && outside(line));
        // Save one that had no item to take (Magician), or one that nobody can take.
        const taken = mon => {
          const at = this.log.length, item = mon.getItem(), asks = [[item, mon.itemState], [mon.getAbility(), mon.abilityState]];
          try { return item.exists && asks.every(([effect, state]) => singleEvent.call(this, 'TakeItem', effect, state, mon, this.event?.target, null, item) !== false); } finally { this.log.length = at; }
        };
        place(list, () => true, mon => first(mon, this.effect.name), mon => (gives && (!gives.startsWith('|-item|') || taken(mon)) ? lines.length : Infinity));
        return;
      }
      // Where what happens to all prints nothing of its own, what each of them has can answer it at once: an event
      // by its handler, or an effect that lets all of them start again. The sort of an entrance only settles ties.
      if (!each && (comparator || !this.effect?.id)) return;
      const answers = x => x?.name && (each ? x[`on${each}`] : x.onStart);
      // One that just came in has started nothing yet, which its own first lines are still to come from (Trace).
      const has = mon => [mon.getAbility?.(), mon.getItem?.(), ...Object.keys(mon.volatiles || {}).map(id => this.dex.conditions.get(id))];
      const asked = mon => (each === 'Update' && !mon.isStarted ? [] : has(mon).filter(answers));
      // What another of its handlers prints is no answer to this one (Attract, before a move).
      const elsewhere = (x, line) => each && !addsSuch(x[`on${each}`], line) && Object.keys(x).some(on => /^on[A-Z]/.test(on) && typeof x[on] === 'function' && addsSuch(x[on], line));
      // Nor is what an item that waits for an update does then, behind all that start again (Booster Energy).
      const later = (x, line) => !each && x?.onUpdate && line.startsWith('|-enditem|') && says(line, x.name);
      // A line about somebody else names whose it is behind that (Hospitality).
      // What something else did to it is no answer of its own (Frisk, which names its item).
      // Another forme is, though its line names only that (Disguise).
      const own = mon => {
        const all = asked(mon), at = lines.findIndex(line => [`|${mon}|`, `|[of] ${mon}|`].some(whose => `${line}|`.includes(whose)) && (all.some(x => line.includes(x.name) && (causeOf(line) ?? x.name) === x.name && !elsewhere(x, line) && !later(x, line)) || all.length && /^\|(?:detailschange|-formechange)\|/.test(line)));
        // Once something else it has printed a line, which has no answer to this, this is over (a Booster Energy behind a Terrain).
        // Nor was there anything to answer yet where something else befell it first (a berry behind a recoil).
        const over = lines.slice(0, at).some(line => about(line, mon) && (each === 'Update' || has(mon).some(x => later(x, line) || each && x?.name && !answers(x) && says(line, x.name))));
        return at < 0 || over ? Infinity : at;
      };
      // Everybody is asked for an update after almost anything, so there it takes two in a row.
      const soon = each === 'Update' ? 4 : Infinity, prints = list.map(own).filter(at => at < soon);
      if (prints.includes(0) && (each !== 'Update' || prints.length > 1)) place(list, () => true, mon => (own(mon) < soon ? own(mon) : Infinity));
    }
    else if (list.some(x => x.effectHolder)) {
      // Of two with the same effect on the field one can show nothing because the other came first.
      // Showdown prints bad poison as poison.
      const nameOf = effect => (effect?.id === 'tox' ? 'psn' : effect?.name);
      // The lines about its holder that name nothing of what is put in order here, nor are what an ability just said it raises.
      const announced = i => /^\|-(?:un)?boost\|/.test(lines[i]) && lines.slice(0, i).findLast(line => !/^\|-(?:un)?boost\|/.test(line))?.endsWith('|boost');
      // A loss without a cause is that of a hit.
      const answers = x => lines.flatMap((line, i) => (line.startsWith('|-') && !line.endsWith('|[silent]') && !/^\|-damage\|[^|]*\|[^|]*$/.test(line) && !announced(i) && line.split('|')[2] === `${holderOf(x)}` && !list.some(y => y.effect?.name && says(line, nameOf(y.effect))) ? [i] : []));
      // What meets those that come in need not say its name (Toxic Spikes), until somebody ends it. What waits for
      // one of them in its place (Healing Wish) says it, and stays there for the next if it had nothing to do.
      const meets = x => {
        if (!x.state?.target?.pokemon || x.state.isSlotCondition || !x.effect) return -1;
        const named = lines.findIndex(line => line.includes(x.effect.name)), at = answers(x).find(i => !lines[i].includes('[from]')) ?? -1;
        return named < 0 || at < named && !/^\|[^|]*\|p[12][a-d]: /.test(lines[named]) ? at : -1;
      };
      // One can also answer the weather or the terrain that another of them brought, whenever its own turn is (Protosynthesis).
      const brought = (x, at) => [['onWeatherChange', '|-weather|'], ['onTerrainChange', '|-fieldstart|']].some(([on, kind]) => x.effect?.[on] && !x.effect[`on${each}`] && lines.slice(0, at).some(line => line.startsWith(kind) && !line.includes('[upkeep]')));
      const own = x => { const at = first(holderOf(x), nameOf(x.effect), x), bare = at < Infinity ? -1 : meets(x); return at < Infinity && brought(x, at) ? Infinity : bare < 0 ? at : bare; }, same = x => list.filter(y => y !== x && y.effect?.id === x.effect?.id && holderOf(y) && holderOf(x)).map(y => [own(y), y]).filter(([at]) => at < Infinity && !/^\|[^|]*\|p[12][a-d]: /.test(lines[at])).sort(([a], [b]) => b - a)[0];
      // All that its holder has at that point goes together, in the order it has by now. What shows of it tells where the rest was.
      const beside = x => {
        const all = list.filter(y => holderOf(y) && holderOf(y) === holderOf(x) && alike(x, y)), k = all.indexOf(x), shows = y => own(y) < Infinity;
        const before = all.slice(0, k).findLast(shows), after = all.slice(k).find(shows);
        naturals.beside.add(x);
        return before ? own(before) + 0.25 : after ? own(after) - 0.25 : Infinity;
      };
      // It can print under another name (Perish Song), which is then the same one for all that have it, whatever it counts. Or something else answers it (Poison Heal).
      // Where one of them shows its own name, another had nothing to show (Leftovers at full HP).
      const shape = line => line.split('|').toSpliced(2, 1).join('|').replace(/\|\d+(?:\/\d+)?[^|]*/, '').replace(/\d+/g, '');
      guessed.clear();
      place(list, alike, x => {
        const at = own(x), twin = at < Infinity ? undefined : same(x), by = at < Infinity ? at : twin ? twin[0] + 0.5 : beside(x);
        // A hazard can have nothing for one that comes in, whoever was first.
        if (twin) guessed.set(x, x.state?.target?.pokemon ? [] : [twin[1]]);
        if (by < Infinity || !holderOf(x)) return by;
        const all = answers(x), peers = list.filter(y => y !== x && y.effect && y.effect === x.effect).map(y => answers(y).map(at => shape(lines[at])));
        const alike = peers.length && !list.some(y => y.effect && y.effect === x.effect && own(y) < Infinity) ? all.find(at => peers.every(shapes => shapes.includes(shape(lines[at])))) : undefined;
        if (alike === undefined) guessed.set(x, []);
        if (alike === undefined && all.length && x.callback) {
          const { callback } = x, shown = lines[all[0]], kind = shape(shown), whom = shown.split('|')[2];
          naturals.sure.set(x, false);
          x.callback = function (...args) {
            const from = battle.log.length, gives = callback.apply(this, args);
            if (battle.log.slice(from).some(line => line.split('|')[2] === whom && shape(line) === kind)) naturals.sure.set(x, true);
            return gives;
          };
        }
        return alike ?? all[0] ?? Infinity;
      });
      guessed.clear();
    }
  };
  return naturals;
}
