import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // A coloured percentage anywhere in the sequence used to make
  // every order score NaN, including those distinguished before it.
  for (const [species, ability, def, order, seed, mark] of [
    ['Slowbro', 'Regenerator', 0, '1324', 54, '50/100g'],
    ['Latios', 'Levitate', 252, '1423', 57, '50/100y'],
  ]) {
    const game = played('gen9ou@@@hproundeddownmod', [
      [{ species: 'Weavile', ability: 'Pressure', moves: ['Beat Up'], evs: { atk: 252 }, nature: 'Adamant' },
        { species: 'Tyranitar', ability: 'Sand Stream', moves: ['Protect'] },
        { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] },
        { species: 'Garchomp', ability: 'Rough Skin', moves: ['Protect'] }],
      [{ species, ability, moves: ['Calm Mind'], evs: { hp: 252, def } }],
    ], ['team ' + order, 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,' + seed);
    assert(game.observed.includes(`|-damage|p2a: ${species}|${mark}`));
    const built = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)), maxVariants: 1 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
