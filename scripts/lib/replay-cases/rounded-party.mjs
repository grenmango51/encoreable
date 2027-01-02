import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The weakest member can take the display from 99% to 98%
  // while a stronger one after it leaves 98% showing.
  const game = played('gen9doublesou', [
    [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Beat Up'], ivs: { atk: 0 }, nature: 'Timid' },
      { species: 'Mudsdale', ability: 'Stamina', moves: ['Iron Defense'], evs: { hp: 252 } },
      { species: 'Glimmora', ability: 'Toxic Debris', moves: ['Protect'] },
      { species: 'Mew', ability: 'Synchronize', moves: ['Protect'] },
      { species: 'Grimmsnarl', ability: 'Prankster', moves: ['Protect'] },
      { species: 'Regidrago', ability: 'Dragons Maw', moves: ['Protect'] }],
    [{ species: 'Incineroar', ability: 'Intimidate', moves: ['Protect'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }],
  ], ['team 123456', 'team 12'], [['move 1 -2, move 1', 'move 1, move 1']], 0, '1,2,3,2');
  const damage = game.observed.filter(l => l.startsWith('|-damage|p1b: Mudsdale|')).map(l => l.split('|')[3]);
  assert.deepEqual(damage, ['99/100', '99/100', '98/100', '98/100', '97/100', '97/100']);
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)) });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
