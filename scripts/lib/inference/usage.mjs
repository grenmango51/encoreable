/**
 * Smogon's spreads order guesses and rank what survives. In closed sheets,
 * usage also limits hidden item and ability candidates.
 */

import { createRequire } from 'module';
import { REPLAY_FORMATS, VGC as championsVgc, baseFormat, replayFormat } from '../formats.mjs';
import guesses from '../../fixtures/usage-formats.json' with { type: 'json' };
import history from '../../fixtures/usage-equipment.json' with { type: 'json' };

const { Dex, Pokemon, TeamValidator, toID } = createRequire(import.meta.url)('pokemon-showdown');
const validators = new Map();

export const EQUIPMENT_USAGE_FILE = 'scripts/fixtures/usage-equipment.json';
export const equipmentUsage = () => history;
export const CLOSED_USAGE_CUT = 0.01;

export const FORMAT_USAGE_FILE = 'scripts/fixtures/usage-formats.json';

/**
 * A short list of starting guesses, never an equipment cut or evidence. A battle
 * older than every snapshot still starts from one, except in VGC.
 */
export function formatGuesses(formatid, battleDate) {
  const id = baseFormat(formatid);
  const sources = Object.hasOwn(REPLAY_FORMATS, id) ? REPLAY_FORMATS[id] :
    /^gen9championsvgc2026regmd(?:bo3)?$/.test(id) ? [id, 'gen9championsvgc2026regmcbo3'] : null;
  if (!sources || !battleDate || !Number.isFinite(Date.parse(battleDate))) return;
  const month = new Date(battleDate).toISOString().slice(0, 7);
  for (const id of sources) {
    const row = guesses[id];
    if (row && row.month < month) return { ...row, format: id };
  }
  const oldest = Object.hasOwn(REPLAY_FORMATS, id) && sources.find(source => guesses[source]);
  if (oldest) return { ...guesses[oldest], format: oldest };
}

export function closedPlayerView(formatid, channel) {
  return (channel === 1 || channel === 2) && replayFormat(formatid) && Dex.formats.get(formatid).exists;
}

/** Use completed months only, preferring the battle's regulation. */
export function closedUsageFor(battleFormat, battleDate, usageFormat = battleFormat) {
  if (!championsVgc.test(battleFormat) || !championsVgc.test(usageFormat) || !Dex.formats.get(battleFormat).exists) return;
  if (typeof battleDate !== 'string' || !Number.isFinite(Date.parse(battleDate))) return;
  const day = battleDate.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
  const date = new Date(day);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return;
  usageFormat = baseFormat(usageFormat);
  const regulation = format => format.replace(/bo3$/, '');
  const isBo3 = format => format.endsWith('bo3');
  const eligible = history.filter(row => row.month < day.slice(0, 7));
  const matching = eligible.find(row => regulation(row.format) === regulation(usageFormat));
  const when = matching?.month || eligible[0]?.month;
  const rows = eligible.filter(row => row.month === when);
  const sameReg = matching ? rows.filter(row => regulation(row.format) === regulation(usageFormat)) : rows;
  const snapshot = sameReg.find(row => row.format === usageFormat)
    || sameReg.find(row => isBo3(row.format) === isBo3(usageFormat)) || sameReg[0];
  return snapshot && {
    ...snapshot, battleFormat,
    formatFallback: snapshot.format !== usageFormat || regulation(snapshot.format) !== regulation(battleFormat),
  };
}

/** The species a set is counted under: a Mega forme by the species it evolves from. */
export function broughtSpecies(dex, name) {
  const given = dex.species.get(name);
  const from = Array.isArray(given.battleOnly) ? given.battleOnly[0] : given.battleOnly;
  return from ? dex.species.get(from).name : given.name;
}

// The formes the simulator prints under one species name, as it writes a
// Pokemon's details (Battle Bond Greninja is printed as Greninja), and every
// ability one of them can have: what a Pokemon the log shows as that species
// could have.
const printedFormes = new Map();
export function formesShownAs(dex, name) {
  const species = dex.species.get(name);
  const key = `${dex.currentMod}|${species.id}`;
  if (!printedFormes.has(key)) {
    const printed = sp => Pokemon.prototype.getUpdatedDetails.call({ species: sp, gender: '', set: {} }, 100);
    const base = dex.species.get(species.baseSpecies);
    const others = [base, ...(base.otherFormes || []).map(forme => dex.species.get(forme))]
      .filter(sp => sp.exists && sp.id !== species.id && printed(sp) === printed(species));
    printedFormes.set(key, species.exists ? [species, ...others] : []);
  }
  return printedFormes.get(key);
}
export const shownAbilities = (dex, name) => [...new Set(formesShownAs(dex, name)
  .flatMap(sp => Object.values(sp.abilities || {}).filter(Boolean)))];

// Ask only about the ability itself. Checking the guessed item or moves at
// the same time could exclude a legal ability on a different completion.
export function formatAbilities(validator, set) {
  const { dex } = validator;
  return shownAbilities(dex, set.species).filter(ability =>
    !validator.checkAbility({ ...set, ability }, dex.abilities.get(ability), {}));
}

/** A required item is evidence only when every possible starting forme
 * requires one. The Dex can print several formes under the same name. */
export function requiredItems(validator, species) {
  if (!validator.ruleTable.has('obtainableformes')) return null;
  const forms = formesShownAs(validator.dex, species);
  if (!forms.length || forms.some(sp => sp.battleOnly || !sp.requiredItems?.length)) return null;
  return new Set(forms.flatMap(sp => sp.requiredItems));
}

export function closedUsageShares(snapshot, dex, set, field) {
  const bySpecies = field === 'item' ? snapshot?.items : snapshot?.abilities;
  return bySpecies?.[broughtSpecies(dex, set.species)];
}

function allowsEquipment(format, set, field, id) {
  if (!validators.has(format)) {
    validators.set(format, Dex.formats.get(format).exists ? TeamValidator.get(format) : null);
  }
  const validator = validators.get(format);
  if (!validator) return null;
  const { dex, ruleTable } = validator;
  const species = dex.species.get(broughtSpecies(dex, set.species));
  const candidate = { name: species.name, species: species.name, [field]: id };
  // The forme the value starts the Pokemon as must be allowed too: Battle
  // Bond starts Greninja as Greninja-Bond, which Reg M-C bans.
  const startsAllowed = () => {
    const start = { ...candidate, moves: [] };
    if (validator.validateForme(start).length) return false;
    const forme = dex.species.get(start.species);
    return !validator.checkSpecies(start, forme, forme, {});
  };
  if (field === 'item') {
    const item = dex.items.get(id);
    return (!id || item.exists) && !validator.checkItem(candidate, item, {}) && startsAllowed();
  }
  const ability = dex.abilities.get(id);
  return ability.exists && (!ruleTable.has('obtainableabilities') || shownAbilities(dex, species.name).some(name => toID(name) === id))
    && !validator.checkAbility(candidate, ability, {}) && startsAllowed();
}

/** Whether the usage prior permits a value. The log and format decide legality. */
export function withinUsageCut(snapshot, dex, set, field, value) {
  if (set.boxes?.[field] !== 'assumed') return true;
  const id = toID(value);
  if (field === 'item' && (set.boxes.assumedItems || [set.boxes.assumedItem])
    .some(item => item != null && id === toID(item))) return true;
  const shares = closedUsageShares(snapshot, dex, set, field);
  if (!shares || (shares[id] ?? 0) >= CLOSED_USAGE_CUT) return true;
  // A format that could not observe this item or ability supplies no usage evidence for it.
  return Boolean(snapshot.battleFormat && snapshot.format !== snapshot.battleFormat
    && allowsEquipment(snapshot.battleFormat, set, field, id)
    && allowsEquipment(snapshot.format, set, field, id) !== true);
}

export function outsideUsageFields(snapshot, dex, read, truth) {
  return ['item', 'ability'].filter(field => !withinUsageCut(snapshot, dex, read, field, truth[field]));
}

/**
 * The spreads people run with this set's species and nature - or across every
 * nature when the set's nature is unknown - most run first.
 */
export function usualSpreads(usage, dex, set) {
  if (!usage) return [];
  const rows = usage[broughtSpecies(dex, set.species || set.name)] || [];
  const matching = set.nature ? rows.filter(([n]) => n === set.nature) : rows;
  return matching.map(([n, sp, weight]) => {
    const v = sp.split('/').map(Number);
    const data = dex.natures.get(n);
    const nature = data.exists && data.plus ? data.name : 'Serious';
    return {
      evs: { hp: v[0], atk: v[1], def: v[2], spa: v[3], spd: v[4], spe: v[5] },
      ...(set.nature ? {} : { nature }),
      weight,
    };
  });
}

/**
 * Every distinct nature class for `dex`, ordered by how often people run it on
 * this species when `usage` is given, else `'Serious'` first and then the
 * natures boosting this species' higher base stats.
 */
export function orderedNatures(usage, dex, set) {
  const classes = ['Serious', ...dex.natures.all().filter(n => n.exists && n.plus).map(n => n.name)];
  const weights = new Map();
  if (usage) {
    for (const [n, , weight] of usage[broughtSpecies(dex, set.species || set.name)] || []) {
      const data = dex.natures.get(n);
      const canonical = data.exists && data.plus ? data.name : 'Serious';
      weights.set(canonical, (weights.get(canonical) || 0) + weight);
    }
  }
  const base = dex.species.get(set.species || set.name).baseStats;
  const statScore = (n) => {
    const data = dex.natures.get(n);
    if (!data.plus) return 1e6; // 'Serious' first when no usage distinguishes
    return (base[data.plus] || 0) * 100 - (base[data.minus] || 0);
  };
  return classes.slice().sort((a, b) => (weights.get(b) || 0) - (weights.get(a) || 0)
    || statScore(b) - statScore(a)
    || a.localeCompare(b));
}

/**
 * The spreads people run that a Pokemon can still have, most run first, each
 * with its share of them; and the share of all the spreads people run with its
 * species and nature that are still possible.
 */
export function likelySpreads(usual, contains) {
  const total = usual.reduce((t, u) => t + u.weight, 0);
  const alive = usual.filter(u => contains(u.evs, u.nature));
  const left = alive.reduce((t, u) => t + u.weight, 0);
  return {
    likely: alive.map(u => ({ evs: u.evs, ...(u.nature ? { nature: u.nature } : {}), share: u.weight / left })),
    covered: total ? left / total : 0,
  };
}
