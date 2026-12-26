import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

// A Taunt stopped the Spikes the log names. With a Speed that has the second Skarmory move first, another choice of
// lower priority (Roar) would hide that until the line that names it: the search has to see who was too fast.
export default async ({ played }) => {
  const skarmory = { species: 'Skarmory', ability: 'Keen Eye' };
  const game = played('gen3ou', [
    [{ ...skarmory, evs: { spe: 100 }, moves: ['Taunt', 'Drill Peck'] }],
    [{ ...skarmory, moves: ['Spikes', 'Drill Peck', 'Roar', 'Protect'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2']], 0);
  assert(game.observed.includes('|cant|p2a: Skarmory|move: Taunt|Spikes'));
  const wrong = async (...spe) => {
    const teams = game.sets.map((team, s) => Teams.pack([{ ...team[0], evs: { ...team[0].evs, spe: spe[s] } }]));
    const { report } = await reconstruct({ ...game, packedTeams: teams, guessed: ['p1', 'p2'], maxProbes: 96, maxBacktracks: 0, maxDieBacktracks: 0, maxVariants: 24, stopAtMismatch: true });
    return report.complete || report.diffs[0].expected;
  };
  assert.equal(await wrong(100, 0), true);
  assert.equal(await wrong(0, 100), '|move|p1a: Skarmory|Taunt|p2a: Skarmory');
};
