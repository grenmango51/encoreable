/**
 * For some days in the spring of 2026 Showdown rounded the HP it showed down and marked
 * a half and a fifth, in every format as it does in the Champions ones. A rule of our
 * own lets the Showdown of today print it that way, by its own Champions printing.
 */
import { createRequire } from 'module';

const { Dex, toID } = createRequire(import.meta.url)('pokemon-showdown');

export const ROUNDED_DOWN = 'HP Rounded Down Mod';

function roundDown(battle) {
  for (const pokemon of battle.getAllPokemon()) {
    const { getHealth } = pokemon;
    pokemon.getHealth = () => {
      const { dex } = battle;
      battle.dex = Object.create(dex, { currentMod: { value: 'champions' } });
      try { return getHealth(); } finally { battle.dex = dex; }
    };
  }
}

Dex.data.Rulesets[toID(ROUNDED_DOWN)] = {
  effectType: 'Rule', name: ROUNDED_DOWN, desc: 'Shows the HP of Pokemon in percentages, rounded down',
  onBegin() { roundDown(this); },
};

/** A battle restored from its state never begins: give it the rule again. */
export function printHpAsBefore(battle) {
  if (battle.ruleTable.has(toID(ROUNDED_DOWN))) roundDown(battle);
}
