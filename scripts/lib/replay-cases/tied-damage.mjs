import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct, tagsOf } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Without the item, either effect leaves the same incorrect HP.
  // The spread search still needs the cause of the loss to match.
  const mon = (species, ability, moves, item = '') => ({ species, ability, moves, item, evs: { hp: 252 } });
  const game = played('gen9doublesou', [
    [mon('Garganacl', 'Purifying Salt', ['Salt Cure']), mon('Toxapex', 'Merciless', ['Infestation'], 'Binding Band')],
    [mon('Sinistcha', 'Heatproof', ['Calm Mind'], 'Leftovers'), mon('Cleffa', 'Cute Charm', ['Charm'])],
  ], ['team 12', 'team 12'], [['move 1 1, move 1 1', 'move 1, move 1 1']], -1, '1,2,3,3');
  for (const item of ['', 'Binding Band']) {
    game.sets[0][1].item = item;
    const { report } = await reconstruct({ ...game, packedTeams: game.sets.map(t => Teams.pack(t)), sampleSeed: 3,
      stopAtMismatch: true, maxBacktracks: 0, directed: 0.03, maxProbes: 32, guessed: ['p1', 'p2'] });
    if (item) assert(report.complete);
    else {
      const { expected, actual } = report.diffs[0];
      assert.equal(tagsOf(expected).from, 'move: Infestation');
      assert.equal(tagsOf(actual).from, tagsOf(expected).from);
    }
  }
};
