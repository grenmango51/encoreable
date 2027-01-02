/** Concrete sets for a branch. Guessing and proving are separate: validate
 * each guess in the battle's own format and keep the log's unknowns marked. */
import { createRequire } from 'module';
import { broughtSpecies, formatAbilities, formatGuesses, formesShownAs, shownAbilities } from './inference/usage.mjs';
import { SPAN } from './inference/knowledge.mjs';

const { Battle, Dex, TeamValidator, Teams, toID } = createRequire(import.meta.url)('pokemon-showdown');

/** Limits on the inputs to TeamValidator. The stat each input produces
 * comes from Battle.statModify, including the effect of natures and IVs. */
export function trainingFor(formatid) {
  const dex = Dex.forFormat(formatid);
  const rules = dex.formats.getRuleTable(dex.formats.get(formatid));
  const evs = !dex.currentMod.startsWith('champions');
  const tera = evs && dex.gen === 9 && !rules.has('terastalclause');
  return { evs, cap: evs ? 255 : SPAN - 1, budget: rules.evLimit, ivCap: 31, tera };
}

// Moves with which the validator turns the species into another forme. The
// replay would have shown that one instead: a Keldeo with Secret Sword is a
// Keldeo-Resolute.
function otherFormeMoves(dex, formatid, speciesid) {
  const species = dex.species.get(speciesid);
  return (species.otherFormes || []).map(forme => toID(dex.species.get(forme).requiredMove)).filter(move => {
    if (!move) return false;
    const set = { species: species.name, item: '', ability: species.abilities[0], moves: [move] };
    TeamValidator.get(formatid).validateForme(set);
    return set.species !== species.name;
  });
}

// A mod can host both ladders. In particular Champions species that do
// not appear in its regional Dex may have an empty default move pool.
export function replayMovePool(dex, formatid, speciesid, { historical = true } = {}) {
  const rules = dex.formats.getRuleTable(dex.formats.get(formatid));
  const pool = dex.species.getMovePool(speciesid, rules.has('natdexmod'));
  if (rules.has('natdexmod')) {
    const line = dex.species.getFullLearnset(speciesid);
    // A regional evolution's pool omits pre-evolution moves other
    // than egg moves. A pool expanded beyond the listed learnsets
    // (Sketch) includes only today's moves. Ask about older ones too.
    const expanded = [...pool].some(move => !line.some(({ learnset }) => Object.hasOwn(learnset, move)));
    if (expanded || line.some(({ species }) => species.evoRegion)) {
      const learned = new Set(line.flatMap(({ learnset }) => Object.keys(learnset)));
      if (expanded) for (const move of dex.moves.all()) if (move.isNonstandard === 'Past') learned.add(move.id);
      const validator = TeamValidator.get(formatid), species = dex.species.get(speciesid);
      for (const move of learned) if (!pool.has(move) && !validator.checkCanLearn(dex.moves.get(move), species)) pool.add(move);
    }
  }
  // The Champions National Dex learnability hook also consults the
  // main generation. Its historical sources need not be present in
  // the mod's own learnset, even for species common to both.
  if (historical && rules.has('natdexmod') && rules.checkCanLearn) {
    const past = dex.mod('gen' + dex.gen);
    const species = dex.species.get(speciesid), validator = TeamValidator.get(formatid);
    if (past !== dex && past.species.get(speciesid).exists) {
      for (const id of past.species.getMovePool(speciesid, true)) {
        if (!pool.has(id) && !rules.checkCanLearn[0].call(validator, dex.moves.get(id), species, validator.allSources(species), {})) pool.add(id);
      }
    }
  }
  const other = otherFormeMoves(dex, formatid, speciesid);
  return other.length ? new Set([...pool].filter(move => !other.includes(move))) : pool;
}

// On the move immediately following its own -zpower, a type change
// can name the base move as the source. The request still uses that
// slot even when its Z-Move has a different name at execution.
export function poweredBase(dex, shown, from) {
  if (!from?.startsWith('move: ') || !dex.moves.get(shown).isZ || broughtForward(from)) return;
  const move = dex.moves.get(from.slice(6));
  if (move.onModifyType) return move.id;
}

// The public name of an attacking Z-Move usually hides its base move.
// Ask the request generator about every slot together. The probe itself
// is never played. The ordinary set and team checks apply to its answers.
export function zMoveOptions(formatid, species, shown, base = null) {
  const { dex } = TeamValidator.get(formatid);
  const moves = [...replayMovePool(dex, formatid, dex.species.get(species).id)];
  if (!moves.length) return [];
  const battle = new Battle({ formatid, p1: { name: 'probe', team: Teams.pack([{ species, moves: moves.slice(0, 1) }]) } });
  try {
    const mon = battle.p1.pokemon[0];
    // The team reader caps even unvalidated movesets. Present the request
    // probe with one enabled slot per move in the full pool instead.
    mon.moveSlots = moves.map(m => ({ move: dex.moves.get(m).name, pp: 1, disabled: false }));
    const options = [];
    for (const item of dex.items.all()) {
      if (!item.zMove) continue;
      mon.item = item.id;
      const offered = battle.actions.canZMove(mon);
      if (!offered) continue;
      for (const [i, choice] of offered.entries()) {
        if (choice && (base ? moves[i] === base : toID(choice.move) === toID(shown))) {
          options.push({ item: item.name, move: mon.moveSlots[i].move });
        }
      }
    }
    return options;
  } finally { battle.destroy(); }
}

// Level Clause Mod and fixed-HP species make a printed maximum unsafe to
// invert arithmetically. Ask the same simulator that will play this team.
export function hpAt(battle, species, set, hp, iv = set.ivs?.hp ?? 31) {
  return species.maxHP || battle.statModify(species.baseStats, {
    ...set, evs: { ...set.evs, hp }, ivs: { ...set.ivs, hp: iv },
  }, 'hp');
}

// Some take a forme in battle that has another maximum than their species (Terapagos): the
// one of its formes with that maximum, for a set as it is.
export function bodyOf(battle, set, max) {
  const { species } = battle.dex, own = species.get(set.species), has = forme => hpAt(battle, forme, set, set.evs.hp) === max;
  if (!max || has(own)) return own;
  return (species.get(own.baseSpecies).formeOrder || []).map(name => species.get(name)).find(forme => forme.exists && has(forme)) || own;
}

export function hpGuess(battle, set, max) {
  const species = battle.dex.species.get(set.species || set.name);
  if (species.maxHP) return;
  const { cap } = trainingFor(battle.format.id);
  for (let hp = 0; hp <= cap; hp++) if (hpAt(battle, species, set, hp) === max) return hp;
}

const unique = values => [...new Map(values.map(value => [toID(value), value])).values()];
// The validator assumes that a supplied IV table has all six entries.
// A one-stat trial must mean the same thing after packing, when the
// simulator fills the omitted entries. Leave absent tables for the
// validator to choose defaults for moves with IV constraints.
const copySet = set => ({
  ...set, moves: [...set.moves], ...(set.evs && { evs: { ...set.evs } }),
  ...(set.ivs && { ivs: TeamValidator.fillStats(set.ivs, 31) }),
});

// The dates Showdown started enforcing event data on these species.
// 07479e17a added the DLC2 tables. ef97b292f marked existing ones event-only.
const EVENT_DATES = [
  [Date.UTC(2024, 0, 11, 19, 36, 16), ['gougingfire', 'ragingbolt', 'ironboulder', 'ironcrown', 'terapagos']],
  [Date.UTC(2025, 1, 10, 5, 40, 13), ['cosmoem', 'solgaleo', 'lunala', 'naganadel', 'enamorus', 'enamorustherian']],
];
const EARLY_EVENTS = 'Early Event IVs Mod';
const eventRule = toID(EARLY_EVENTS);
Dex.data.Rulesets[eventRule] = {
  effectType: 'Rule', name: EARLY_EVENTS, hasValue: true, desc: 'Keeps the event checks on every other species',
  onValidateSet(set, format) {
    // Obtainable Misc applies to the whole format. Put Showdown's
    // normal validator back on each set outside the dated exception.
    if (this.ruleTable.valueRules.get(eventRule).split(' ').includes(toID(set.species))) return;
    const rules = format.customRules.filter(r => r !== '!obtainablemisc' && !r.startsWith(eventRule + '='));
    return TeamValidator.get(format.id + (rules.length ? '@@@' + rules.join() : '')).validateSet(copySet(set), {});
  },
};

export function eventIVsWhenPlayed(formatid, date, lines) {
  if (!formatid.startsWith('gen9') || formatid.includes('!obtainablemisc')) return formatid;
  const early = EVENT_DATES.flatMap(([until, species]) => date < until ? species : []);
  if (!early.length) return formatid;
  const seen = new Set(lines.filter(l => l.startsWith('|poke|')).map(l => toID(l.split('|')[3]?.split(',')[0])));
  const missing = early.filter(id => seen.has(id));
  return missing.length ? formatid + (formatid.includes('@@@') ? ',' : '@@@') +
    '!obtainablemisc,' + eventRule + '=' + missing.join(' ') : formatid;
}

export function legalSet(validator, set) {
  return !validator.validateSet(copySet(set), {})?.length;
}

/** The IVs Showdown gives a set that leaves some out: a typed Hidden Power or an event needs its own. */
export function ivsGiven(validator, set) {
  const own = copySet(set);
  validator.validateSet(own, {});
  return own.ivs;
}

/** Those of a set that leaves some out, or that says the highest everywhere though its Hidden Power needs others. */
export function ivsLeftOpen(validator, set, cap) {
  const { ivs: own } = set, stats = Object.keys(TeamValidator.fillStats(null, cap));
  if (stats.every(stat => own?.[stat] != null) && stats.some(stat => own[stat] !== cap)) return;
  const ivs = TeamValidator.fillStats(ivsGiven(validator, set) || null, cap);
  if (stats.some(stat => ivs[stat] !== cap)) return ivs;
}

/**
 * The IVs worth asking for in one stat of this set beside its others, lowest
 * first: all of them where the least and the most are legal, or where the set is
 * refused whatever it has there. The validator writes the IVs of a typed Hidden Power into a set
 * that has none, so the others are read after it.
 */
export function legalIvs(validator, set, stat, cap) {
  const every = Array.from({ length: cap + 1 }, (_, iv) => iv);
  const own = ivsGiven(validator, set);
  const legal = iv => legalSet(validator, { ...set, ivs: { ...own, [stat]: iv } });
  const some = legal(0) && legal(cap) ? every : every.filter(legal);
  return some.length ? some : every;
}

// Some moves bring a queued one forward and are named on its line (Round, the
// pledges). That one is still what its own user chose.
let forwarding;
export const broughtForward = (from) => {
  forwarding ??= new Set(Dex.moves.all().filter(move => Object.values(move).some(fn =>
    typeof fn === 'function' && /prioritizeAction\([^()]*,/.test(String(fn)))).map(move => `move: ${move.name}`));
  return forwarding.has(from);
};

/**
 * The happiness that gives a set's moves the most power, where one of them asks
 * for it: Showdown's own import sets it to 0 for Frustration, and no log shows it.
 */
export function happinessFor(dex, moves) {
  for (const name of moves) {
    const power = dex.moves.get(name).basePowerCallback;
    if (!power || !/\.happiness\b/.test(String(power))) continue;
    const [none, full] = [0, 255].map(happiness => power.call({ debug() {} }, { happiness }));
    return none > full ? 0 : 255;
  }
}

/** Validate a copy. Showdown rewrites levels, formes and sometimes moves. */
export function checkedTeam(formatid, team, side, { trial = false, noStart = false } = {}) {
  const copy = team.map(copySet);
  // A published one-space name survives validation when the signs
  // on either side are removed after Showdown trims the nickname.
  for (const [i, set] of team.entries()) if (set.boxes && set.name === ' ') copy[i].name = '\u239b \u239b';
  const errors = TeamValidator.get(formatid).validateTeam(copy);
  if (errors?.length && trial) return null;
  if (errors?.length) throw Object.assign(new Error(
    `${side} is not legal in ${Dex.formats.get(formatid).name}: ${errors.join(' ')}`
  ), { noStart });
  return copy;
}

/** The server receives a validated team. Match it one-to-one to team preview
 * before adopting the names and cosmetic details visible in this battle. Those
 * never seen come last, or where `party` puts them by the hits of an old Beat Up. */
export function teamInLogOrder(formatid, packed, seen, side, party = team => team) {
  const dex = Dex.forFormat(formatid);
  const left = checkedTeam(formatid, Teams.unpack(packed), side);
  const ordered = seen.map(mon => {
    // The validator can choose an internal forme with the same public
    // details. A wildcard preview can also conceal a whole family of
    // formes until its first switch-in.
    const printed = formesShownAs(dex, mon.species).map(sp => broughtSpecies(dex, sp.name));
    const at = left.findIndex(set => printed.includes(broughtSpecies(dex, set.species)) ||
      (mon.boxes?.maskedForm && dex.species.get(set.species).baseSpecies === dex.species.get(mon.species).baseSpecies));
    if (at < 0) throw new Error(`${side}: ${mon.species} appears in the replay but not on this team.`);
    const [set] = left.splice(at, 1);
    const entered = mon.boxes?.entered !== false;
    return { ...set, name: entered ? mon.name : set.name, shiny: entered ? mon.shiny : mon.shiny || set.shiny,
      gender: mon.gender || set.gender };
  });
  // Event and transfer restrictions can also concern gender or shininess.
  // Validate the team that will actually be handed to the simulator.
  return Teams.pack(checkedTeam(formatid, party([...ordered, ...left]), side));
}

// No team preview: the starting roster size is public but some Pokémon
// never appear. Fill only a trial team. A slot's name and evidence both
// flag that even its species is a guess. No species usage cut applies. `gaps` are
// the places a Beat Up showed for them, with how well each base Attack explains its hits.
export function completeRoster(formatid, seen, size, date, gaps = []) {
  const validator = TeamValidator.get(formatid);
  const { dex, ruleTable } = validator;
  if (!Number.isInteger(size) || size < seen.length || size > ruleTable.maxTeamSize) {
    throw new Error(`The announced roster size ${size} is inconsistent with the replay.`);
  }
  const team = seen.slice();
  const usage = formatGuesses(formatid, date);
  const ranks = new Map(Object.entries(usage?.spreads || {}).map(([name, rows]) =>
    [name, rows.reduce((sum, row) => sum + row[2], 0)]));
  const pool = dex.species.all().filter(sp => sp.exists && !sp.isNonstandard && !sp.battleOnly)
    .sort((a, b) => (ranks.get(b.name) || 0) - (ranks.get(a.name) || 0));
  const total = [...ranks.values()].reduce((sum, n) => sum + n, 0) || 1;
  const fill = (likely) => {
    const odds = sp => Math.log((ranks.get(sp.name) || 0) / total + 1e-4) + (likely.get(sp.baseStats.atk) ?? -Infinity);
    for (const species of likely ? pool.slice().sort((a, b) => odds(b) - odds(a)) : pool) {
      if (team.some(m => dex.species.get(m.species).baseSpecies === species.baseSpecies)) continue;
      // A real nickname can itself be "Unseen 6", especially when a
      // previous reconstruction was played on. Keep identities unique.
      let number = team.length + 1;
      while (team.some(m => toID(m.name || m.species) === toID(`Unseen ${number}`))) number++;
      const name = `Unseen ${number}`;
      const blank = {
        name, species: species.name, level: ruleTable.defaultLevel, moves: [], item: '', ability: '',
        nature: '', dynamaxLevel: 0,
      };
      Object.defineProperty(blank, 'boxes', {
        value: { species: 'assumed', item: 'assumed', ability: 'assumed', nature: 'unknown' },
      });
      const [set] = guessTeam(formatid, [blank], date, { trial: true });
      if (!set) continue;
      const probe = [...team, set].map(m => ({ ...m, nature: 'Serious', evs: { hp: 1 } }));
      if (checkedTeam(formatid, probe, 'trial', { trial: true })) return set;
    }
  };
  while (team.length < size) {
    const gap = gaps[team.length - seen.length];
    const set = gap?.likely && fill(gap.likely) || fill();
    if (!set) break;
    team.splice(gap ? gap.at : team.length, 0, set);
  }
  if (team.length !== size) throw Object.assign(new Error(
    'No legal completion of the hidden roster was found. Supply the team to try another.'
  ), { noStart: true });
  return team;
}

function rejectedPreview(validator, set, lines, side, megaMove) {
  const { dex } = validator;
  const species = dex.species.get(set.species);
  if (!species.exists) return;
  // A wildcard stands for any of its formes. Where today's rules take none of them, all may have been allowed.
  if (set.boxes.maskedForm) {
    if (set.boxes.entered) return;
    // A species from a previous generation can be the only
    // obtainable match for a National Dex wildcard.
    const past = validator.ruleTable.has('+tag:past');
    const formes = dex.species.all().filter(sp => sp.baseSpecies === species.baseSpecies && !sp.battleOnly &&
      !/Gmax$/.test(sp.forme) && (!sp.isNonstandard || past && sp.isNonstandard === 'Past'));
    const reasons = formes.map(sp => validator.checkSpecies({ species: sp.name, name: sp.name, ability: sp.abilities[0], item: '', moves: [] }, sp, sp, {}));
    return reasons.length && reasons.every(Boolean) ? { rule: formes.map(sp => `+pokemon:${sp.id}`).join(), reason: reasons[0] } : undefined;
  }
  // The preview names it, or its first entrance does: Gen 3 has no preview, and a
  // wildcard on one (Urshifu-*) names no forme.
  const preview = lines.find((line) => {
    const [, kind, who, name] = line.split('|');
    return ['poke', 'switch', 'drag'].includes(kind) && who.slice(0, 2) === side && !name.includes('-*') &&
      dex.species.get(name.split(',')[0]).id === species.id;
  });
  if (!preview) return;
  // National Dex can reject a named forme in its set callback even
  // when checkSpecies accepts it. Ask without any guessed equipment
  // or moves, and restore only the forme the preview names.
  if (validator.ruleTable.has('natdexmod')) {
    const rule = dex.formats.get('natdexmod');
    const [reason] = rule.onValidateSet?.call(validator, { species: species.name, moves: [], item: '' }, validator.format, {}, {}) || [];
    if (reason) return { line: preview, species: species.name, reason };
  }
  // A base species is sometimes allowed with one of its items. Require
  // the actual form change or check even the tier tags of the forms it can take.
  const evolution = (megaMove || set.boxes.item === 'read') && lines.find(line => {
    const [, kind, who, name, item] = line.split('|');
    return kind === '-mega' && who.slice(0, 2) === side && dex.species.get(name).id === species.id &&
      (megaMove ? !item : toID(item) === toID(set.item));
  });
  // A separately named preview forme does not supply the base
  // species' tier just because it requires an item. Only allow
  // alternatives the base species can become in battle.
  const related = dex.species.all().filter(sp => sp.baseSpecies === species.baseSpecies && !/Gmax$/.test(sp.forme) &&
    (sp.isMega || sp.isPrimal || [sp.battleOnly].flat().includes(species.name)));
  let first;
  for (const form of formesShownAs(dex, species.name)) {
    for (const ability of Object.values(form.abilities)) {
      const candidate = { species: form.name, name: species.name, ability, item: evolution && !megaMove ? set.item : '', moves: megaMove ? [megaMove] : [] };
      const { tierSpecies } = validator.getValidationSpecies(candidate);
      if (evolution && !tierSpecies.isMega) return;
      for (const tier of evolution ? [tierSpecies] : [tierSpecies, ...related]) {
        const reason = validator.checkSpecies(candidate, form, tier, {});
        if (!reason) return;
        first ??= { line: evolution || preview, species: tier.name, reason };
      }
    }
  }
  return first;
}

function rejectedChoice(validator, set) {
  // A format-wide move ban can reject a public choice independently
  // of guesses about the species or its moveset.
  for (const [name, line] of set.choices || []) {
    const move = validator.dex.moves.get(name);
    if (!move.exists || !validator.ruleTable.check('move:' + move.id)) continue;
    const reason = validator.checkMove(set, move, {});
    if (reason) return { line, move: move.name, reason };
  }
}

// Of two with an Illusion on one side, either can have come in as another one without a word of it.
const canHide = (dex, set) => Object.values(dex.species.get(set.species).abilities).some(name => dex.abilities.get(name).id === 'illusion');

// What a set shows can also break a ban on its ability or its item, or a clause that
// prints no line of its own when a battle begins.
function rejectedShown(validator, set, hidden, legal) {
  const { dex, ruleTable, format } = validator, { boxes } = set;
  const banned = kind => id => ruleTable.isBanned(`${kind}:${toID(id)}`);
  const abilities = boxes.ability === 'read' ? [set.ability] : shownAbilities(dex, set.species);
  if (abilities.length && abilities.every(banned('ability'))) return { rule: `+ability:${toID(abilities[0])}`, reason: `${abilities[0]} is banned.` };
  // A named forme can require a single item. A tag ban can reject it
  // even when the item itself does not appear on the ban list.
  const required = !boxes.maskedForm && dex.species.get(set.species).requiredItems;
  const item = dex.items.get(boxes.item === 'read' ? set.item : required?.length === 1 ? required[0] : '');
  const reason = item.exists && validator.checkItem(set, item, {});
  if (reason) return { rule: `+item:${item.id}`, reason };
  // The validator itself holds what an event Pokemon has to be (a Terapagos could be female).
  for (const id of [...ruleTable.keys()].filter(id => id !== 'obtainablemisc').concat(ruleTable.has('obtainablemisc') ? 'obtainablemisc' : [])) {
    // Showdown checks a nickname against other species inside validateSet.
    // The clause's callback only checks duplicates across the team.
    const { onBegin, onValidateSet, name } = /^\w+$/.test(id) ? dex.formats.get(id) : {};
    if (onBegin || !onValidateSet && id !== 'obtainablemisc' && id !== 'nicknameclause') continue;
    const without = TeamValidator.get(`${format.id}@@@${[...(format.customRules || []), `!${id}`].join()}`);
    if (legal(without)) return { rule: `!${id}`, reason: `${name} rejects ${set.name}.` };
  }
  // What a species can learn changes as well.
  if (ruleTable.has('obtainablemoves') && !hidden && legal(TeamValidator.get(`${format.id}@@@${[...(format.customRules || []), '!obtainablemoves'].join()}`))) {
    return { rule: '!obtainablemoves', reason: `${set.name} cannot have all the moves it showed.` };
  }
}

// So can what the whole team shows break a clause on teams (a Baton Pass along with Belly Drum).
function rejectedTeam(validator, team) {
  const { dex, ruleTable, format } = validator;
  const shown = team.map(set => ({ ...copySet(set), item: set.boxes.item === 'read' ? set.item : '', ability: ['read', 'only'].includes(set.boxes.ability) ? set.ability : '',
    moves: set.moves.filter(move => ![...set.boxes.standIns, ...set.boxes.assumedMoves || []].includes(move)) }));
  for (const id of ruleTable.keys()) {
    const { onValidateTeam } = /^\w+$/.test(id) ? dex.formats.get(id) : {};
    const [reason] = onValidateTeam?.call(validator, shown, format, {}) || [];
    if (reason) return { rule: `!${id}`, reason };
  }
}

const refused = (validator, conflict) => Object.assign(new Error(
  `The current ${validator.format.name} validator rejects this replay. ${conflict.reason} The rules may have changed since the battle.`
), { conflict });

// A set can pass validateSet and still break a team rule on its
// own. If dropping the guessed fillers lets the entire team pass,
// restore as many as it accepts. Keep every observed move in place.
function legalFillers(validator, team) {
  const valid = team => !validator.validateTeam(team.map(set => ({
    ...copySet(set), nature: 'Serious', evs: { hp: 1 },
  })))?.length;
  const optional = set => set.item && set.boxes.item === 'assumed';
  if (!team.some(m => m.boxes.standIns.length || optional(m)) || valid(team)) return team;
  const subset = (set, moves) => Object.defineProperty({ ...set, moves }, 'boxes', {
    value: { ...set.boxes, standIns: set.boxes.standIns.filter(m => moves.includes(m)) },
  });
  const result = team.map(set => {
    const required = set.moves.filter(m => !set.boxes.standIns.includes(m));
    return subset(set, required.length ? required : set.moves.slice(0, 1));
  });
  if (!valid(result)) {
    // Two individually legal guesses can break a team clause together.
    // Try the same revealed moves without optional items, then restore
    // each item the validator accepts before adding moves back.
    const guesses = result.filter(optional).map(set => [set, set.item]);
    for (const [set] of guesses) set.item = '';
    if (!valid(result)) {
      const conflict = rejectedTeam(validator, team);
      if (conflict) throw refused(validator, conflict);
      return team;
    }
    for (const [set, item] of guesses) {
      set.item = item;
      if (!valid(result)) set.item = '';
    }
  }
  for (const [i, set] of team.entries()) {
    for (const move of set.boxes.standIns) {
      const current = result[i];
      if (current.moves.includes(move)) continue;
      result[i] = subset(set, [...current.moves, move]);
      result[i].item = current.item;
      if (!valid(result)) result[i] = current;
    }
  }
  return result;
}

/** These abilities, those last with which Showdown would have kept a status off
 * this Pokemon that the log shows it getting (an Immunity takes no poison, not
 * even from its holder's own Toxic Orb). Its ability may have changed by then,
 * so such a one is a last guess, never an impossible one. A later forme
 * suggests its required ability for the same reason. */
export function abilitiesByStatus(formatid, set, abilities, lines, side) {
  if (abilities.length < 2) return abilities;
  const statuses = new Set(), hurt = new Set();
  let current;
  for (const line of lines) {
    if (!line.startsWith('|-status|') && !line.startsWith('|-damage|') && !line.startsWith('|-formechange|')) continue;
    const [, kind, who, value, from] = line.split('|');
    if (who.slice(0, 2) !== side || who.slice(who.indexOf(': ') + 2) !== set.name) continue;
    if (kind === '-formechange') {
      const { requiredAbility } = Dex.forFormat(formatid).species.get(value.split(',')[0]);
      const first = requiredAbility && abilities.findIndex(a => toID(a) === toID(requiredAbility));
      if (first > 0) abilities = [abilities[first], ...abilities.toSpliced(first, 1)];
    } else if (kind === '-status') {
      current = value;
      statuses.add(current);
    } else if (current && from?.startsWith('[from] ') &&
        Dex.forFormat(formatid).conditions.get(from.slice(7)).effectType === 'Status') hurt.add(current);
  }
  if (!statuses.size) return abilities;
  const takes = (ability, status) => {
    const battle = new Battle({ formatid });
    try {
      const team = [{ name: 'A', species: set.species, ability, item: '', moves: ['Splash'], level: set.level || 100 }];
      for (const player of ['p1', 'p2']) battle.setPlayer(player, { name: player, team });
      const mon = battle.sides[0].pokemon[0];
      mon.isActive = true;
      if (!mon.setStatus(status, mon)) return false;
      if (!hurt.has(status)) return true;
      // A status can stick without ever costing HP. Ask its callback
      // before favoring the ability that spared the trial holder.
      const before = mon.hp;
      battle.singleEvent('Residual', mon.getStatus(), mon.statusState, mon);
      return mon.hp < before;
    } finally { battle.destroy(); }
  };
  const fit = abilities.filter(ability => [...statuses].every(status => takes(ability, status)));
  return [...fit, ...abilities.filter(ability => !fit.includes(ability))];
}

const arrivals = new Map();
/** What Showdown says of one of this species, with this ability and item, that begins the battle on the field: the lines
 * about it, and its forme. */
function arrival(formatid, species, ability, item = '') {
  const key = [formatid, species, ability, item].join('|');
  if (!arrivals.has(key)) {
    const battle = new Battle({ formatid });
    try {
      // Two a side, as doubles wants.
      for (const [player, names] of [['p1', 'AB'], ['p2', 'CD']]) battle.setPlayer(player, { name: player, team: [...names].map(name => (
        { name, species, ability: name === 'A' ? ability : 'No Ability', item: name === 'A' ? item : '', moves: ['Tackle'], level: 50 })) });
      if (battle.requestState === 'teampreview') battle.makeChoices('team 12', 'team 12');
      arrivals.set(key, { forme: battle.p1.pokemon[0].species.name, lines: battle.log.filter(line => line.startsWith('|-') && line.includes('p1a: A')) });
    } finally { battle.destroy(); }
  }
  return arrivals.get(key);
}
/** The line with which this one first came in. */
const entrance = ({ name }, lines, side) => lines.find(line => { const [, kind, who = ''] = line.split('|'); return /^(?:switch|drag)$/.test(kind) && who.startsWith(side) && who.slice(who.indexOf(': ') + 2) === name; });

/** These abilities, those last that Showdown tells of as their holder comes in (an Intimidate), for one that came in and
 * of which the log tells none. Something can have kept it quiet, so such a one stays a last guess. */
export function abilitiesByEntry(formatid, set, abilities, lines, side) {
  if (abilities.length < 2 || !entrance(set, lines, side)) return abilities;
  const tells = ability => arrival(formatid, set.species, ability).lines.some(line => line.includes(Dex.forFormat(formatid).abilities.get(ability).name));
  return [...abilities.filter(ability => !tells(ability)), ...abilities.filter(tells)];
}

/** Whether one with this item comes in as the forme the log shows. Some take theirs from it as the battle begins, which
 * nothing later in it undoes. */
export function comesAs(formatid, set, item, lines, side) {
  const dex = Dex.forFormat(formatid), { baseSpecies } = dex.species.get(set.species), shown = dex.items.get(item).itemUser?.some(user => dex.species.get(user).baseSpecies === baseSpecies) && entrance(set, lines, side);
  return !shown || arrival(formatid, set.species, set.ability, item).forme === shown.split('|')[3].split(',')[0];
}

/** Count the hits whose effectiveness agrees with each variant of a move.
 * The variants can come from the Dex (Hidden Power) or from items the move
 * can spend. A target may be disguised, so this only orders guesses. */
export function variantsByHits(dex, lines, side, name, move, variants) {
  const species = new Map(), turned = new Map(), temporary = new Set(), hits = [];
  let target;
  for (const line of lines) {
    const [, kind, who, what, at] = line.split('|');
    if (!kind?.startsWith('-') && kind !== 'debug') target = null;
    // A one-turn condition can change the types the simulator reads.
    // Skip those hits when ranking variants by the usual types.
    if (kind === 'turn') temporary.clear();
    if (kind === '-singleturn' && what && dex.conditions.get(what.replace(/^move: /, '')).onType) temporary.add(who);
    // One that terastallized has that type alone, also when it comes back. A Stellar one keeps its own.
    if (['switch', 'drag', 'replace', '-terastallize'].includes(kind)) {
      const type = dex.types.get((kind === '-terastallize' ? what : /, tera:(\w+)/.exec(what)?.[1]) || '');
      if (type.exists && type.name !== 'Stellar') turned.set(who, [type.name]);
      else turned.delete(who);
    }
    if (['switch', 'drag', 'replace', 'detailschange', '-formechange'].includes(kind)) species.set(who, dex.species.get(what.split(',')[0]).types);
    else if (kind === '-transform' && species.has(what)) species.set(who, species.get(what));
    else if (kind === '-transform' || kind === '-start' && what === 'typechange') species.delete(who);
    else if (kind === 'move' && who.slice(0, 2) === side && who.slice(who.indexOf(': ') + 2) === name && what === move.name && (turned.has(at) || species.has(at))) {
      target = at;
    } else if (target && who === target) {
      const effect = { '-supereffective': 1, '-resisted': -1, '-immune': null, '-damage': 0 }[kind];
      if (effect !== undefined && !temporary.has(target) && !line.includes('|[from]')) hits.push({ types: turned.get(target) || species.get(target), effect });
      if (effect !== undefined) target = null;
    }
  }
  const effect = (type, types) => (dex.getImmunity(type, types) ? Math.sign(dex.getEffectiveness(type, types)) : null);
  return !hits.length ? [] : (variants || dex.moves.all().filter(other => other.id === move.id && other.name !== move.name))
    .map(({ name, type, basePower }) => ({ name, type, basePower, fits: hits.filter(hit => effect(type, hit.types) === hit.effect).length, all: hits.length }));
}

/** A search move is never evidence. In particular, Showdown must accept
 * the complete movepool on the witness, including moves it never used. */
export function guessTeam(formatid, sets, date, { trial = false, lines = [], unmasked = lines, side } = {}) {
  const validator = TeamValidator.get(formatid);
  const { dex, ruleTable } = validator;
  const usage = formatGuesses(formatid, date);
  // A whole set that was supplied stays as it is.
  const held = sets.filter(set => !set.boxes || set.boxes.item === 'read');
  const clause = ruleTable.has('itemclause') && dex.formats.get('itemclause').onValidateTeam;
  const clash = !trial && clause && clause.call(validator, held, validator.format, {});
  if (clash?.length) throw refused(validator, { rule: '!itemclause', reason: clash.join(' ') });
  const guess = (set, retry = false, keepGender = set.gender === 'M' || set.gender === 'F') => {
    if (!set.boxes) return set;
    const species = dex.species.get(set.species);
    const prior = usage?.sets[broughtSpecies(dex, species.name)];
    const { boxes } = set;
    const tera = set.teraType || species.requiredTeraType || (!ruleTable.has('terastalclause') && prior?.tera?.[0]);
    const teraType = tera && dex.types.get(tera);
    // An unsettled entrance puts the observed move on both possible
    // owners. Offer it to each validator, never require both to learn it.
    const possible = boxes.assumedMoves || [];
    const filler = new Set([...(boxes.standIns || []), ...possible].map(toID));
    const alternatives = [];
    const moves = set.moves.filter(m => !filler.has(toID(m))).map((name, at) => {
      const move = dex.moves.get(name);
      // Some distinct Showdown moves share one public ID. A typed
      // variant from usage is just a first guess for this slot.
      if (move.id !== toID(name)) return name;
      const preferred = prior?.moves.find(m => dex.moves.get(m).id === move.id);
      // With no preferred one, the type that perfect IVs give goes first of those its hits allow.
      const first = preferred ? dex.moves.get(preferred).type : dex.getHiddenPower({ hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }).type;
      const [best, ...rest] = variantsByHits(dex, unmasked, side, set.name || species.name, move)
        .sort((a, b) => b.fits - a.fits || (b.type === first) - (a.type === first));
      for (const variant of rest) alternatives.push({ at, name: variant.name });
      return best && best.type !== first ? best.name : preferred ? dex.moves.get(preferred).name : name;
    });
    // A Mega Evolution can require a move even when it never ran.
    // Ask the validator about that forme with the same move present.
    const megaMove = species.otherFormes?.map(name => dex.species.get(name)).find(form => form.isMega && form.requiredMove &&
      lines.some((line, i) => {
        if (!line.startsWith(`|detailschange|${side}`)) return false;
        const [, , who, details] = line.split('|');
        return details?.split(',')[0] === form.name && lines[i + 1] === `|-mega|${who}|${species.name}|`;
      }))?.requiredMove;
    const required = species.requiredMove || megaMove;
    if (required && !moves.some(m => toID(m) === toID(required))) moves.push(required);
    const couldHold = item => !clause || !clause.call(validator, [...held, { ...set, item }], validator.format, {})?.length;
    const allowed = formatAbilities(validator, set);
    const named = { ...set, name: set.name || species.name };
    const abilities = boxes.ability !== 'assumed' ? [set.ability] : abilitiesByStatus(formatid, named, abilitiesByEntry(formatid, named, unique([
      ...(prior?.abilities || []), set.ability, ...allowed,
    ]).filter(id => allowed.some(a => toID(a) === toID(id))), lines, side), lines, side);
    const zOptions = boxes.zOptions || [];
    const items = boxes.item !== 'assumed' ? [set.item] : unique([
      ...zOptions.map(o => o.item), ...(boxes.assumedItems || []), ...(species.requiredItems || []), ...(prior?.items || []), set.item, '',
    ]).filter(item => couldHold(item) && !boxes.barredItems?.includes(dex.items.get(item).name) && comesAs(formatid, { ...named, ability: abilities[0] }, item, lines, side));
    // An effect ending on its usual turn suggests starting without
    // the extender. It could have been suppressed, so keep it legal.
    if (boxes.unextended?.includes(toID(items[0])) && !boxes.assumedItems?.includes(items[0])) {
      items.sort((a, b) => Number(!!a) - Number(!!b));
    }
    const otherForme = otherFormeMoves(dex, formatid, species.id);
    const guesses = unique([...possible, ...(prior?.moves || []), ...(boxes.standIns || []), boxes.fallbackMove,
      ...(replayMovePool(dex, formatid, species.id) || [])].filter(Boolean))
      .map(m => dex.moves.get(m)).filter(m => m.exists && !boxes.acquired?.includes(m.id) && !otherForme.includes(m.id) &&
        !moves.some(shown => dex.moves.get(shown).id === m.id));
    // The test spread is incidental. Stat inference supplies the witness's
    // own investment, which is checked again on the whole team.
    const legal = (candidate, offered) => {
      // A legal event set can silently change the gender shown on
      // preview. Prefer guesses that survive validation as displayed.
      const copy = copySet({ ...candidate, moves: offered, nature: 'Serious', evs: { hp: 1 } });
      return !validator.validateSet(copy, {})?.length && (!keepGender || copy.gender === set.gender);
    };
    for (const item of items) {
      for (const ability of abilities) {
        const candidate = {
          ...set, item: dex.items.get(item).name || '', ability: dex.abilities.get(ability).name, moves: [...moves],
          ...(teraType?.exists ? { teraType: teraType.name } : {}),
        };
        // A type suggested by the hit may fail the validator's IV
        // requirements. Try other variants of the same public move.
        if (moves.length && !legal(candidate, moves)) {
          const other = alternatives.find(({ at, name }) => legal(candidate, moves.with(at, name)));
          if (!other) continue;
          candidate.moves[other.at] = other.name;
        }
        const bases = zOptions.filter(o => toID(o.item) === toID(item)).map(o => toID(o.move));
        if (bases.length && !moves.some(m => bases.includes(toID(m)))) {
          // With only the powered move shown, its usual base can be
          // chosen for its ordinary effect. Keep the same category
          // but try a stronger legal base first.
          let base = guesses.find(m => bases.includes(m.id) && legal(candidate, [...candidate.moves, m.name]));
          if (!moves.length && base?.zMove?.basePower) for (const move of guesses) {
            if (move.category === base.category && move.zMove?.basePower > base.zMove.basePower &&
                bases.includes(move.id) && legal(candidate, [move.name])) base = move;
          }
          if (!base) continue;
          candidate.moves.push(base.name);
        }
        const copied = boxes.copiedBases;
        if (copied && candidate.moves.length < ruleTable.maxMoveCount && !candidate.moves.some(m => copied.includes(m))) {
          const base = guesses.find(m => copied.includes(m.name) && legal(candidate, [...candidate.moves, m.name]));
          if (base) candidate.moves.push(base.name);
        }
        for (const move of guesses) {
          if (candidate.moves.length >= ruleTable.maxMoveCount) break;
          if (candidate.moves.some(m => dex.moves.get(m).id === move.id)) continue;
          if (legal(candidate, [...candidate.moves, move.name])) candidate.moves.push(move.name);
        }
        if (!candidate.moves.length) continue;
        const happiness = happinessFor(dex, candidate.moves);
        if (happiness !== undefined) candidate.happiness = happiness;
        if (boxes.item === 'assumed') held.push(candidate);
        Object.defineProperty(candidate, 'boxes', {
          value: { ...boxes, standIns: candidate.moves.slice(moves.length).filter(m => !possible.includes(m)) },
        });
        return candidate;
      }
    }
    // The validator checks fixed event IVs but does not supply them.
    // Retry a rejected guess with the whole table, even on an unseen lead.
    if (!set.ivs) for (const { ivs } of validator.getEventOnlyData(species)?.eventData || []) {
      if (!ivs) continue;
      const event = { ...set, ivs: TeamValidator.fillStats(ivs, 31) };
      Object.defineProperty(event, 'boxes', { value: boxes });
      const candidate = guess(event, true, keepGender);
      if (candidate) return candidate;
    }
    // A wildcard is still a wildcard if the base forme is banned.
    // Ask the same validator about its siblings without claiming that
    // the replay revealed the first one it accepts.
    if (!retry && boxes.maskedForm && !boxes.entered) {
      for (const form of dex.species.all()) {
        if (form.baseSpecies !== species.baseSpecies || form.id === species.id || form.battleOnly) continue;
        const other = { ...set, name: form.name, species: form.name };
        Object.defineProperty(other, 'boxes', { value: boxes });
        const candidate = guess(other, true, keepGender);
        if (candidate) return candidate;
      }
    }
    // Showdown did not always correct a gender that its species cannot have (a male Latias).
    if (!trial && !retry && keepGender && dex.gen > 5 && species.gender && species.gender !== set.gender && ruleTable.has('obtainablemisc')) {
      throw refused(validator, { rule: '!obtainablemisc', reason: `${set.name || species.name} shows a gender that ${species.name} never has.` });
    }
    if (!retry && keepGender) return guess(set, false, false);
    if (retry || trial) return null;
    // A failed starting guess by itself cannot establish a rules conflict.
    // Ask about the public preview separately, with no guess supplied.
    const conflict = rejectedPreview(validator, set, lines, side, megaMove) || rejectedChoice(validator, set) ||
      // One that showed no move is asked about with each it could have.
      rejectedShown(validator, set, sets.filter(x => canHide(dex, x)).length > 1, without => abilities.some(ability => (moves.length ? [moves] : guesses.map(m => [m.name])).some(shown => !without.validateSet(copySet({
        ...set, ability, item: boxes.item === 'read' ? set.item : '', moves: [...shown], nature: 'Serious', evs: { hp: 1 },
      }), {})?.length)));
    if (conflict) throw refused(validator, conflict);
    throw Object.assign(new Error(`No legal starting set found for ${species.name} in ${validator.format.name}. The replay may hide a forme or a move.`),
      { noStart: true });
  };
  const team = sets.map(set => guess(set));
  return trial ? team : legalFillers(validator, team);
}
