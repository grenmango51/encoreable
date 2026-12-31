/**
 * Holds a battle to a replay in all that only the spreads decide.
 *
 * HP goes where the replay has it, and of those that nothing but Speed tells apart the one
 * it shows next goes first. What else happens is up to Showdown, so a battle that parts from
 * the replay under this does so for something no spread mends: an item, an ability, a move, a
 * choice or a die. This only asks what to look for. No battle played so is ever an answer.
 */
const ACT = /^\|(?:move|cant|switch)\|/;
const ACTIONS = /^(?:move|switch|instaswitch|megaEvo.?|terastallize|runDynamax|runSwitch)$/;
const holderOf = x => [x, x.pokemon, x.effectHolder].find(mon => mon?.getActionSpeed);
const alike = (a, b) => (a.order || 0) === (b.order || 0) && (a.priority || 0) === (b.priority || 0);

/** `sofar()` gives the lines the replay has on this turn and those of the battle, `sees` the side whose own HP is shown exactly. */
export function holdTo(battle, sofar, sees) {
  let length = -1, last;
  // The lines still to come, or none once the two have parted.
  const ahead = () => {
    if (length === battle.log.length) return last;
    length = battle.log.length;
    const { want, got } = sofar();
    return last = got.length <= want.length && got.every((line, i) => line === want[i]) ? want.slice(got.length) : [];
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
      .filter(x => x > 0 && x <= mon.maxhp && shown(mon, x) === text);
    return near.sort((a, b) => Math.abs(a - would) - Math.abs(b - would))[0];
  };
  for (const mon of battle.sides.flatMap(side => side.pokemon)) {
    const { damage, heal, sethp } = mon;
    const next = (kind, within = 1) => ahead().slice(0, within).find(line => line.startsWith(`|${kind}|${mon}|`));
    mon.damage = function (amount, ...rest) {
      const hp = amount > 0 && this.hp ? nearest(this, next('-damage'), Math.max(this.hp - Math.trunc(amount), 0)) : undefined;
      if (hp === undefined) return damage.call(this, amount, ...rest);
      if (hp >= this.hp) this.hp = hp + 1;
      return damage.call(this, this.hp - hp, ...rest);
    };
    mon.heal = function (amount, ...rest) {
      const hp = amount > 0 && this.hp && this.hp < this.maxhp ? nearest(this, next('-heal'), Math.min(this.hp + Math.trunc(amount), this.maxhp)) : undefined;
      if (hp === undefined) return heal.call(this, amount, ...rest);
      if (hp <= this.hp) this.hp = Math.max(hp - 1, 1);
      return heal.call(this, hp - this.hp, ...rest);
    };
    mon.sethp = function (to) {
      return sethp.call(this, this.hp && nearest(this, next('-sethp', 2), to) || to);
    };
  }
  const { runEvent, speedSort, runAction } = battle, { switchIn } = battle.actions;
  battle.runEvent = function (event, target, source, effect, value, ...rest) {
    const gives = runEvent.call(this, event, target, source, effect, value, ...rest);
    if (event !== 'SubDamage') return gives;
    // A Substitute shows whether it held.
    const [line = ''] = ahead(), { hp } = target.volatiles.substitute;
    return line.startsWith(`|-end|${target}|Substitute`) ? Math.max(gives, hp) : line.startsWith(`|-activate|${target}|`) ? Math.min(gives, hp - 1) : gives;
  };
  // What it healed on its way out shows as it comes back.
  battle.actions.switchIn = function (mon, ...rest) {
    const [line = ''] = ahead(), [, kind, , , text] = line.split('|');
    if (/^(?:switch|drag)$/.test(kind) && mon.hp && text) {
      const hp = nearest(mon, `|${text}`, mon.hp);
      if (hp && Math.abs(hp - mon.hp) <= mon.maxhp / 50) mon.hp = hp;
    }
    return switchIn.call(this, mon, ...rest);
  };
  // Of what one sort put together, who prints first in the replay goes first.
  const place = (list, same, keyOf) => {
    for (const x of list) {
      const group = list.flatMap((y, i) => (same(x, y) ? [i] : [])).filter(i => holderOf(list[i]));
      if (group.length < 2 || group[0] !== list.indexOf(x)) continue;
      const keyed = group.map(i => [list[i], keyOf(list[i])]).filter(([, key]) => key < Infinity), at = group.filter(i => keyed.some(([y]) => y === list[i]));
      keyed.sort(([, a], [, b]) => a - b).forEach(([y], k) => { list[at[k]] = y; });
    }
  };
  battle.speedSort = function (list, comparator) {
    speedSort.call(this, list, ...comparator ? [comparator] : []);
    if (list.length < 2 || list === this.queue.list) return;
    const lines = ahead(), first = (mon, name) => { const at = name ? lines.findIndex(line => line.includes(`|${mon}`) && line.includes(name)) : -1; return at < 0 ? Infinity : at; };
    if (comparator) { if (this.effect?.name) place(list, () => true, mon => first(mon, this.effect.name)); }
    else if (list.some(x => x.effectHolder)) place(list, alike, x => first(holderOf(x), x.effect.name));
  };
  battle.runAction = function (action) {
    const { list } = this.queue, line = ACTIONS.test(action.choice) && ahead().find(line => ACT.test(line) && !line.includes('[from]'));
    if (!line) return runAction.call(this, action);
    const [, kind, who] = line.split('|'), goes = x => holderOf(x) && (kind === 'switch' ? /switch$/.test(x.choice) && holderOf(x).getSlot() === who.slice(0, 3) : `${holderOf(x)}` === who);
    const at = goes(action) ? -1 : list.findIndex(x => alike(x, action) && ACTIONS.test(x.choice) && goes(x));
    if (at < 0) return runAction.call(this, action);
    const [now] = list.splice(at, 1);
    list.unshift(action);
    return runAction.call(this, now);
  };
}
