import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The older header counts everyone at preview. Only three of the
  // four are picked, including the last teammate Zoroark copies.
  const game = played('gen9nationaldex@@@pickedteamsize=3', [
    [{ species: 'Smeargle', ability: 'Own Tempo', moves: ['Spore'] },
      { species: 'Ditto', ability: 'Limber', moves: ['Transform'] },
      { species: 'Mew', ability: 'Synchronize', moves: ['Protect'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Shadow Ball'] }],
    [{ species: 'Scizor', ability: 'Technician', moves: ['Bullet Punch'] },
      { species: 'Absol', ability: 'Super Luck', moves: ['Protect'] },
      { species: 'Gliscor', ability: 'Poison Heal', moves: ['Earthquake'] }],
  ], ['team 143', 'team 123'], [['switch 3', 'move 1'], ['switch 2', 'move 1']], 0);
  assert(game.observed.includes('|teampreview|3'));
  const observed = game.observed.filter(l => !l.startsWith('|teamsize|'));
  observed.splice(observed.indexOf('|clearpoke'), 0, '|teamsize|p1|4', '|teamsize|p2|3');
  const packedTeams = game.sets.map(t => Teams.pack(t));
  const { report } = await reconstruct({ ...game, observed, packedTeams, maxVariants: 1, maxBacktracks: 0 });
  assert(report.complete, JSON.stringify(report.diffs[0]));
};
