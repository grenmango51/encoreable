/**
 * For some days in the spring of 2026 Showdown rounded the HP it showed down and marked
 * a half and a fifth, in every format as it does in the Champions ones. A rule of our
 * own lets the Showdown of today print it that way, by its own Champions printing.
 *
 * Until 25 June 2025 it took the share of the maximum first and that times a hundred, rounded
 * up. Of a few whole percentages that made one too many: exactly 7% was printed as 8. Another
 * rule prints those the way they were.
 */
import { createRequire } from 'module';
import { delayedTarget, printEnergyLast } from './older-logs.mjs';

const { Dex, toID } = createRequire(import.meta.url)('pokemon-showdown');

// Before f53e9995b a blocked item heal announced the item through
// a refusal. Report the simulator's attempted heal under its holder.
export const BLOCKED_ITEM = 'Blocked Item Mod';
Dex.data.Rulesets[toID(BLOCKED_ITEM)] = {
  effectType: 'Rule', name: BLOCKED_ITEM, desc: 'Names an item that tried to heal its holder through Heal Block',
  onTryHealPriority: 1,
  onTryHeal(amount, holder, source, effect) {
    if (source && source !== holder && holder?.volatiles.healblock && holder.hp !== holder.maxhp &&
        effect?.effectType === 'Item' && effect.onAfterMoveSecondarySelf) {
      this.add('-activate', holder, 'item: ' + effect.name, '[blocked]');
    }
  },
};

export const ROUNDED_DOWN = 'HP Rounded Down Mod';

// Also in a battle that only one side has joined, to ask how HP prints.
const everyone = battle => battle.sides.flatMap(side => side?.pokemon || []);

function roundDown(battle) {
  for (const pokemon of everyone(battle)) {
    const { getHealth } = pokemon;
    pokemon.getHealth = () => {
      const { dex } = battle;
      battle.dex = Object.create(dex, { currentMod: { value: 'champions' } });
      try { return getHealth(); } finally { battle.dex = dex; }
    };
  }
}

export const SHARE_FIRST = 'HP Share First Mod';

/** Percentages that a log from then can print for a whole one below them. */
export const ONE_MORE = Array.from({ length: 99 }, (_, i) => Math.ceil((i + 1) / 100 * 100)).filter((shown, i) => shown > i + 1);

function shareFirst(battle) {
  for (const pokemon of everyone(battle)) {
    const { getHealth } = pokemon;
    pokemon.getHealth = () => {
      const health = getHealth(), { hp, maxhp } = pokemon, now = !battle.reportExactHP && /^(\d+)\/100(?= |$)/.exec(health.shared);
      const then = Math.ceil(hp / maxhp * 100);
      return now && Number(now[1]) * maxhp === hp * 100 && then > now[1] ? { ...health, shared: health.shared.replace(now[1], then) } : health;
    };
  }
}

Dex.data.Rulesets[toID(SHARE_FIRST)] = {
  effectType: 'Rule', name: SHARE_FIRST, desc: 'Shows the HP of Pokemon in percentages, some whole ones as the next',
  onBegin() { shareFirst(this); },
};

Dex.data.Rulesets[toID(ROUNDED_DOWN)] = {
  effectType: 'Rule', name: ROUNDED_DOWN, desc: 'Shows the HP of Pokemon in percentages, rounded down',
  onBegin() { roundDown(this); },
};

// From a8cdef75c to d59e57bc5 the delayed attack could miss its
// slot altogether. When its occupant had already fainted, the only
// visible difference was this hint. Keep every actual hit.
export const SILENT_DELAY = 'Silent Delay Mod';
const FAINTED_TARGET = ' did not hit because the target is fainted.';
export function delayWasSilent(lines, date) {
  if (!(date >= Date.UTC(2024, 11, 1, 16, 8) && date < Date.UTC(2024, 11, 17, 4, 8, 3)) ||
      !lines.includes('|gametype|doubles') || lines.some(l => l.endsWith(FAINTED_TARGET))) return false;
  const moves = lines.filter(l => l.startsWith('|move|') && Dex.moves.get(l.split('|')[3]).flags?.futuremove);
  if (moves.length !== 1) return false;
  const [, , user, , target] = moves[0].split('|');
  return /^p[12][ab]: /.test(target) && user[2] !== target[2] &&
    lines.slice(lines.indexOf(moves[0]) + 1).some(l => l.startsWith(`|faint|${target.slice(0, 3)}: `));
}
function silentDelay(battle) {
  const { hint } = battle;
  battle.hint = function (message, ...args) {
    if (!message.endsWith(FAINTED_TARGET)) return hint.call(this, message, ...args);
  };
}
Dex.data.Rulesets[toID(SILENT_DELAY)] = {
  effectType: 'Rule', name: SILENT_DELAY, desc: 'Omits the delayed attack hint for an already fainted target',
  onBegin() { silentDelay(this); },
};

// Before 7bb2fd186 the empty slot could resolve first. If the
// opposite attack now ends the battle first, ask the pending slot's
// callback for its hint, without playing a hit or moving a faint.
export const LAST_DELAY = 'Last Delay Mod';
export function lastDelay(lines, date) {
  return date < Date.UTC(2025, 0, 28, 22, 51, 17) && lines.includes('|gametype|singles') &&
    lines.includes('|gen|9') && lines.some((line, i) => line.endsWith(FAINTED_TARGET) &&
      delayedTarget(lines[i + 1], Dex) &&
      lines.slice(i + 2).find(l => /^\|(?:turn|win|tie)\b/.test(l))?.startsWith('|win|'));
}
function lastHint(battle) {
  const { win } = battle;
  battle.win = function (...args) {
    if (!this.ended && this.effect?.id === 'futuremove' && this.event.id === 'End') {
      for (const side of this.sides) {
        const pending = side.slotConditions[0]?.[this.effect.id], target = side.active[0];
        if (!target?.fainted || !pending || pending === this.effectState || pending.endingTurn !== this.effectState.endingTurn) continue;
        const earlier = Object.create(this);
        earlier.log = [];
        earlier.effectState = pending;
        this.effect.onEnd.call(earlier, target);
        if (earlier.log.length === 1 && earlier.log[0].endsWith(FAINTED_TARGET)) this.log.push(earlier.log[0]);
      }
    }
    return win.apply(this, args);
  };
}
Dex.data.Rulesets[toID(LAST_DELAY)] = {
  effectType: 'Rule', name: LAST_DELAY, desc: 'Prints the missed delayed attack alongside a simultaneous winning hit',
  onBegin() { lastHint(this); },
};

// Before efe494857 Showdown announced a redirection on release only.
// A move that finishes on the first turn can still announce it then.
export const SILENT_CHARGE = 'Silent Charge Mod';
function drawn(line) {
  const name = /^\|-activate\|[^|]*\|ability: (.*)$/.exec(line)?.[1];
  if (!name) return false;
  const ability = Dex.abilities.get(name);
  return Boolean(ability.onAnyRedirectTarget || ability.onFoeRedirectTarget);
}
export function chargeWasSilent(lines, date) {
  if (!(date < Date.UTC(2026, 8, 9, 14, 50, 30))) return false;
  return lines.some((line, i) => {
    if (!line.startsWith('|move|') || !/\|\[from\] ?lockedmove/.test(line) || !drawn(lines[i + 1])) return false;
    const [, , who, move] = line.split('|');
    // Its user can change forme on the way (Gulp Missile).
    let used = lines.lastIndexOf(`|-prepare|${who}|${move}`, i) - 1;
    while (lines[used]?.startsWith(`|-formechange|${who}|`)) used--;
    return lines[used]?.startsWith(`|move|${who}|${move}|`);
  });
}
function silentCharge(battle) {
  const { attrLastMove } = battle;
  battle.attrLastMove = function (...tags) {
    const at = this.lastMoveLine + 1;
    if (tags.includes('[still]') && this.activePokemon?.volatiles.twoturnmove &&
        drawn(this.log[at])) {
      let next = at + 1;
      while (this.log[next]?.startsWith('|-formechange|')) next++;
      if (this.log[next]?.startsWith('|-prepare|')) this.log.splice(at, 1);
    }
    return attrLastMove.apply(this, tags);
  };
}
Dex.data.Rulesets[toID(SILENT_CHARGE)] = {
  effectType: 'Rule', name: SILENT_CHARGE, desc: 'Omits a redirection announcement while charging a move',
  onBegin() { silentCharge(this); },
};

// Before Showdown a9042fb1a, a status inflicted by contact with a
// protecting move named its condition as source. Safeguard still stopped
// it, silently. Only change the printing: an absent line doesn't prove
// that the attack made contact or even that the status was attempted.
export const SILENT_GUARD = 'Silent Guard Mod';
const namedGuards = new Set(['Baneful Bunker', 'Burning Bulwark']);
export function guardWasSilent(lines, date) {
  return date < Date.UTC(2026, 9, 1, 7, 29, 24) &&
    lines.some(line => /^\|-sidestart\|[^|]*\|Safeguard(?:\||$)/.test(line)) &&
    lines.some(line => line.startsWith('|move|') && namedGuards.has(line.split('|')[3]));
}
function silentGuard(battle) {
  const { add } = battle;
  battle.add = function (...parts) {
    if (parts[0] === '-activate' && parts[2] === 'move: Safeguard' && this.event.id === 'SetStatus' &&
        namedGuards.has(this.event.effect?.name)) return;
    return add.apply(this, parts);
  };
}

Dex.data.Rulesets[toID(SILENT_GUARD)] = {
  effectType: 'Rule', name: SILENT_GUARD, desc: 'Omits the Safeguard announcement on contact with a protecting move',
  onBegin() { silentGuard(this); },
};

// Before Showdown 412331b93 on 2 December the Champions condition
// inherited no start announcement. Suppress only that line: a later
// immunity still prints, and silence by itself identifies no ability.
export const SILENT_FLASH = 'Silent Flash Fire Mod';
export function flashWasSilent(lines, date) {
  return date >= Date.UTC(2026, 11, 2) && date < Date.UTC(2026, 11, 3, 5) &&
    !lines.some(l => /^\|-start\|[^|]*\|ability: Flash Fire$/.test(l));
}
function silentFlash(battle) {
  const { add } = battle;
  battle.add = function (...parts) {
    if (parts[0] === '-start' && parts[2] === 'ability: Flash Fire') return;
    return add.apply(this, parts);
  };
}
Dex.data.Rulesets[toID(SILENT_FLASH)] = {
  effectType: 'Rule', name: SILENT_FLASH, desc: 'Omits the start announcement of Flash Fire',
  onBegin() { silentFlash(this); },
};

// Before 08562488b an attack that knocked out a departing Pokemon
// could reveal its disguise before the faint. This still printed on
// February 9. Request it only where the replay shows that reveal.
export const EXIT_NAME = 'Exit Name Mod';
export const revealedLeaving = (lines, date) => date < Date.UTC(2026, 1, 10) &&
  lines.some((line, i) => {
    if (!line.startsWith('|replace|')) return false;
    const target = line.split('|')[2];
    const attack = lines.findLast((l, k) => k < i && /^\|(?:move|turn)\|/.test(l));
    const [, , , move, mask, called] = attack?.split('|') || [];
    return move && called === '[from] ' + move && lines[i - 1] === `|-damage|${mask}|0 fnt` &&
      lines[i + 1] === `|-end|${target}|Illusion` && lines[i + 2] === `|faint|${target}`;
  });

function exitName(battle) {
  const { add } = battle;
  battle.add = function (...parts) {
    const mon = parts[1];
    if (parts[0] === 'faint' && mon?.beingCalledBack && mon.illusion) {
      // Ask the simulator to print the reveal on a copy. The real
      // switch and faint must still run against the original Pokemon.
      const shown = Object.create(mon);
      shown.beingCalledBack = false;
      this.dex.abilities.get('Illusion').onEnd.call(this, shown);
      parts[1] = shown;
    }
    return add.apply(this, parts);
  };
}
Dex.data.Rulesets[toID(EXIT_NAME)] = {
  effectType: 'Rule', name: EXIT_NAME, desc: 'Shows a disguise broken by a knockout while switching out',
  onBegin() { exitName(this); },
};

// From 08562488b until 20923d437 the simulator kept the disguise
// on the bench until the next entrance. A party cure printed it.
export const BENCHED_NAME = 'Benched Name Mod';
export const keptName = (lines, date) => date >= Date.UTC(2026, 1, 3, 23, 9, 4) &&
  date < Date.UTC(2026, 11, 7, 12, 50, 6) && lines.some(l => /^\|-curestatus\|p[12]: /.test(l));

function benchName(battle) {
  const { add } = battle;
  battle.add = function (...parts) {
    const mon = parts[1];
    if (parts[0] === '-curestatus' && mon?.m?.benchedName && !mon.isActive && !mon.fainted) parts[1] = mon.m.benchedName;
    return add.apply(this, parts);
  };
}
Dex.data.Rulesets[toID(BENCHED_NAME)] = {
  effectType: 'Rule', name: BENCHED_NAME, desc: 'Prints the last disguise of a benched party member when cured',
  onSwitchOut(mon) { mon.m.benchedName = mon.illusion?.fullname; },
  onBegin() { benchName(this); },
};

// Before 7bb2fd186 a rule and a terrain could tie on SetStatus.
// If both refuse the very same status, print the rule's explanation
// in a replay that showed it. Keep the terrain's real result.
export const CLAUSE_FIRST = 'Clause First Mod';
export function clauseFirst(lines, date) {
  if (!(date < Date.UTC(2025, 0, 28, 22, 51, 17)) || !lines.includes('|-message|Sleep Clause Mod activated.')) return false;
  let terrain;
  for (const line of lines) {
    if (/^\|-field(?:start|end)\|/.test(line)) {
      const [, kind, name] = line.split('|');
      const effect = Dex.conditions.get(name.replace(/^move: /, ''));
      if (effect.effectType === 'Terrain') terrain = kind === '-fieldstart' && effect.onSetStatus;
    }
    if (terrain && line === '|-message|Sleep Clause Mod activated.') return true;
  }
  return false;
}
function printClause(battle) {
  const { findEventHandlers } = battle;
  battle.findEventHandlers = function (target, event, ...rest) {
    const handlers = findEventHandlers.call(this, target, event, ...rest);
    if (event !== 'SetStatus') return handlers;
    const clause = handlers.find(h => h.effect.id === 'sleepclausemod');
    const terrain = handlers.find(h => h.effect.effectType === 'Terrain');
    if (clause && terrain) {
      const { callback } = terrain;
      terrain.callback = function (...args) {
        const at = this.log.length;
        const result = callback.apply(this, args);
        if (result === false) {
          const earlier = Object.create(this);
          earlier.log = [];
          if (clause.callback.apply(earlier, args) === false) this.log.splice(at, this.log.length - at, ...earlier.log);
        }
        return result;
      };
    }
    return handlers;
  };
}
Dex.data.Rulesets[toID(CLAUSE_FIRST)] = {
  effectType: 'Rule', name: CLAUSE_FIRST, desc: 'Shows a sleep clause refusal before a terrain refusal',
  onBegin() { printClause(this); },
};

// Before 7bb2fd186 one entrant could announce its field boost
// before the other's entry hazard ended the game. The log reader
// puts the announcement after the faint. Ask the skipped callback
// for its lines on a copy, keeping the terminal state unchanged.
export const LAST_ENTRY = 'Last Entry Mod';
const fieldBoosts = new Set(['Quark Drive', 'Protosynthesis']);
export function lastEntry(lines, date) {
  if (!(date < Date.UTC(2025, 0, 28, 22, 51, 17)) || !lines.includes('|gametype|singles') || !lines.includes('|gen|9')) return false;
  const end = lines.slice(lines.findLastIndex(l => l.startsWith('|turn|')));
  return end.some((l, i) => {
    const [, who, name] = /^\|-activate\|([^|]+)\|ability: ([^|]+)$/.exec(l) || [];
    return who && end[i - 1]?.startsWith('|faint|') && end[i + 1]?.startsWith(`|-start|${who}|`) &&
      fieldBoosts.has(name) && end.slice(i + 2).some(line => line.startsWith('|win|'));
  });
}
function lastFieldBoost(battle) {
  const { fieldEvent } = battle;
  battle.fieldEvent = function (id, targets) {
    const result = fieldEvent.call(this, id, targets);
    if (id !== 'SwitchIn' || !this.ended || targets?.length !== 2 || !targets.some(p => p.fainted)) return result;
    for (const mon of targets) {
      const ability = mon.getAbility();
      if (mon.fainted || mon.volatiles[ability.id] || !fieldBoosts.has(ability.name)) continue;
      const earlier = Object.create(this);
      earlier.log = [];
      earlier.prng = this.prng.clone();
      const copy = Object.assign(Object.create(mon), { battle: earlier, volatiles: { ...mon.volatiles } });
      earlier.singleEvent('Start', ability, { ...mon.abilityState, target: copy }, copy);
      if (earlier.log.length === 2 && earlier.log[0].startsWith('|-activate|')) this.log.splice(-2, 0, ...earlier.log);
    }
    return result;
  };
}
Dex.data.Rulesets[toID(LAST_ENTRY)] = {
  effectType: 'Rule', name: LAST_ENTRY, desc: 'Prints the opposing field boost alongside a winning hazard knockout',
  onBegin() { lastFieldBoost(this); },
};

export const DELAYED_ENERGY = 'Delayed Energy Mod';
function delayEnergy(battle) {
  const { fieldEvent } = battle;
  battle.fieldEvent = function (id, targets) {
    const at = this.log.length;
    const result = fieldEvent.call(this, id, targets);
    if (id === 'SwitchIn' && targets?.length > 1) printEnergyLast(this.log, at);
    return result;
  };
}

Dex.data.Rulesets[toID(DELAYED_ENERGY)] = {
  effectType: 'Rule', name: DELAYED_ENERGY, desc: 'Prints Booster Energy after simultaneous entrance abilities',
  onBegin() { delayEnergy(this); },
};

// Before Showdown 20dead22c the first immunity switched off silent
// targeting before the second check. Some servers still printed that
// line on 16 February. Restore it only on a log that shows it, after
// the simulator has rejected both targets.
export const SECOND_IMMUNITY = 'Second Immunity Mod';
export const secondImmunity = (lines, date) => date < Date.UTC(2024, 2, 1) &&
  lines.some((line, i) => line.startsWith('|move|') && lines[i + 1]?.startsWith('|-immune|') &&
    Dex.moves.get(line.split('|')[3]).smartTarget);

function showSecond(battle) {
  const { hitStepTypeImmunity } = battle.actions;
  battle.actions.hitStepTypeImmunity = function (targets, pokemon, move) {
    const result = hitStepTypeImmunity.apply(this, arguments);
    if (move.smartTarget && result.length === 2 && result.every(hit => hit === false)) {
      this.battle.add('-immune', targets[1]);
    }
    return result;
  };
}

Dex.data.Rulesets[toID(SECOND_IMMUNITY)] = {
  effectType: 'Rule', name: SECOND_IMMUNITY, desc: 'Shows the second immunity when neither target can be hit',
  onBegin() { showSecond(this); },
};

// Before Showdown a99ea8717 the ordinary immunity check ran before
// the check for trapping. Both can prevent the same move, but only
// the former can name the attacker's ability. Ask that same simulator
// step for its earlier message, keeping the real result and target.
export const EARLY_HINT = 'Early Hint Mod';
const traps = move => /\.runTrappingImmunity\(/.test(move.onTryImmunity);
export const earlierHint = (lines, date) => date < Date.UTC(2026, 10, 24, 18, 37, 48) &&
  lines.some((line, i) => line.startsWith('|move|') &&
    (lines[i + 1]?.startsWith('|-hint|') && lines[i + 1].includes('Prankster') ||
      // A called or reflected move names its source after the empty target.
      line.endsWith('|[still]') && line.split('|')[4] === '' &&
      lines[i + 1]?.startsWith('|-fail|') && lines.includes('|gametype|doubles')) &&
    traps(Dex.moves.get(line.split('|')[3])));

// Before acd02f8ef the immunity hint was hidden under Illusion
// and printed even if the status itself would have failed.
export const DISGUISED_HINT = 'Disguised Hint Mod';
export const disguisedHint = (lines, date) => date < Date.UTC(2024, 0, 3, 5, 49, 13) &&
  lines.includes('|gen|9') && lines.includes('|gametype|singles') && lines.some((line, i) => line.startsWith('|-immune|') &&
    (lines[i - 1]?.startsWith('|-hint|') && lines[i - 1].includes('Prankster') ||
     lines[i - 1]?.startsWith('|move|') && Dex.moves.get(lines[i - 1].split('|')[3]).category === 'Status'));

function earlyHint(battle) {
  const hidden = battle.ruleTable.has(toID(DISGUISED_HINT));
  const { hitStepTryImmunity } = battle.actions;
  battle.actions.hitStepTryImmunity = function (targets, pokemon, move) {
    const at = battle.log.length;
    const result = hitStepTryImmunity.apply(this, arguments);
    if (targets.length !== 1 || battle.log.length === at || !battle.log.at(-1)?.startsWith('|-immune|')) return result;
    const trap = traps(move) && battle.ruleTable.has(toID(EARLY_HINT));
    if (hidden && targets[0].illusion) {
      if (battle.log.length === at + 2 && battle.log[at].startsWith('|-hint|') && battle.log[at].includes('Prankster')) battle.log.splice(at, 1);
      return result;
    }
    const status = hidden && move.status && move.pranksterBoosted && !move.onTryImmunity;
    if (battle.log.length === at + 1 && (trap || status)) {
      const earlier = Object.create(battle);
      earlier.log = [];
      const [passed] = hitStepTryImmunity.call({ battle: earlier, dex: this.dex }, targets, pokemon,
        { ...move, onTryImmunity: undefined, ...status ? { status: undefined } : {} });
      const [hint, immune] = earlier.log;
      if (hint?.startsWith('|-hint|') && immune === battle.log[at]) battle.log.splice(at, 0, hint);
      // When the ordinary check passed, the trap used to fail without
      // naming a target. With just one foe the reader restores its name.
      // With two, leave the choice open and print the old failure.
      if (trap && passed && pokemon.foes().length > 1 && battle.log[battle.lastMoveLine]?.startsWith('|move|')) {
        battle.log.pop();
        battle.attrLastMove('[still]');
        battle.add('-fail', pokemon);
      }
    }
    return result;
  };
}

Dex.data.Rulesets[toID(DISGUISED_HINT)] = {
  effectType: 'Rule', name: DISGUISED_HINT, desc: 'Shows the immunity hint only outside a disguise',
  onBegin() { if (!this.ruleTable.has(toID(EARLY_HINT))) earlyHint(this); },
};

Dex.data.Rulesets[toID(EARLY_HINT)] = {
  effectType: 'Rule', name: EARLY_HINT, desc: 'Prints the earlier immunity hint or unnamed failure on a trapping move',
  onBegin() { earlyHint(this); },
};

/** A battle restored from its state never begins, and neither does one without a second side: give it the rule again. */
export function printAsBefore(battle) {
  if (battle.ruleTable.has(toID(CLAUSE_FIRST))) printClause(battle);
  if (battle.ruleTable.has(toID(EXIT_NAME))) exitName(battle);
  if (battle.ruleTable.has(toID(BENCHED_NAME))) benchName(battle);
  if (battle.ruleTable.has(toID(SECOND_IMMUNITY))) showSecond(battle);
  if (battle.ruleTable.has(toID(EARLY_HINT)) || battle.ruleTable.has(toID(DISGUISED_HINT))) earlyHint(battle);
  if (battle.ruleTable.has(toID(DELAYED_ENERGY))) delayEnergy(battle);
  if (battle.ruleTable.has(toID(SILENT_FLASH))) silentFlash(battle);
  if (battle.ruleTable.has(toID(SILENT_DELAY))) silentDelay(battle);
  if (battle.ruleTable.has(toID(LAST_DELAY))) lastHint(battle);
  if (battle.ruleTable.has(toID(LAST_ENTRY))) lastFieldBoost(battle);
  if (battle.ruleTable.has(toID(SILENT_CHARGE))) silentCharge(battle);
  if (battle.ruleTable.has(toID(SILENT_GUARD))) silentGuard(battle);
  if (battle.ruleTable.has(toID(ROUNDED_DOWN))) roundDown(battle);
  if (battle.ruleTable.has(toID(SHARE_FIRST))) shareFirst(battle);
}
