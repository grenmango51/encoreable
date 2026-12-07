/**
 * Smogon's spreads order guesses and rank what survives. In closed sheets,
 * usage also limits hidden item and ability candidates.
 */

import { createRequire } from 'module';
import usage from '../../fixtures/usage-spreads.json' with { type: 'json' };

const { toID } = createRequire(import.meta.url)('pokemon-showdown');

export const USAGE_FILE = 'scripts/fixtures/usage-spreads.json';
export const usageSpreads = () => usage;
export const CLOSED_USAGE_CUT = 0.01;

/** Use the latest eligible month, preferring the battle's regulation when dated. */
export function closedUsageFor(formatid, battleDate) {
  const history = usage.history || [];
  const regulation = format => format.replace(/bo3$/, '');
  const isBo3 = format => format.endsWith('bo3');
  const month = battleDate?.slice(0, 7);
  const eligible = month ? history.filter(row => row.month <= month) : history;
  const matching = month && eligible.find(row => regulation(row.format) === regulation(formatid));
  const when = matching?.month || eligible[0]?.month;
  const rows = eligible.filter(row => row.month === when);
  const sameReg = matching ? rows.filter(row => regulation(row.format) === regulation(formatid)) : rows;
  return sameReg.find(row => row.format === formatid)
    || sameReg.find(row => isBo3(row.format) === isBo3(formatid)) || sameReg[0];
}

/** The species a set is counted under: a Mega forme by the species it evolves from. */
export function broughtSpecies(dex, name) {
  const given = dex.species.get(name);
  const from = Array.isArray(given.battleOnly) ? given.battleOnly[0] : given.battleOnly;
  return from ? dex.species.get(from).name : given.name;
}

export function closedUsageShares(snapshot, dex, set, field) {
  const bySpecies = field === 'item' ? snapshot?.items : snapshot?.abilities;
  return bySpecies?.[broughtSpecies(dex, set.species)];
}

/** Whether the usage prior permits a value. The log and format decide legality. */
export function withinUsageCut(snapshot, dex, set, field, value) {
  if (set.boxes?.[field] !== 'assumed') return true;
  const id = toID(value);
  if (field === 'item' && set.boxes.assumedItem && id === toID(set.boxes.assumedItem)) return true;
  const shares = closedUsageShares(snapshot, dex, set, field);
  return !shares || (shares[id] ?? 0) >= CLOSED_USAGE_CUT;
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
