import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The damage percentages fit a permutation with Gliscor last.
  // The lead must actually take the last place when it switches.
  const game = played('gen9ou', [
    [{ species: 'Maushold', ability: 'Friend Guard', moves: ['Beat Up'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Gliscor', ability: 'Hyper Cutter', moves: ['Swords Dance'] },
      { species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'] }],
    [{ species: 'Pelipper', ability: 'Keen Eye', moves: ['Roost', 'Surf'] }],
  ], ['team 1234', 'team 1'], [['move 1', 'move 1'], ['switch 4', 'move 1'], ['switch 2', 'move 2']], 0);
  assert(game.observed.some(l => l.startsWith('|replace|p1a: Zoroark|')));
  const packedTeams = game.sets.map(team => Teams.pack(team));
  const { report } = await reconstruct({ ...game, packedTeams, maxVariants: 1, maxBacktracks: 0, maxDieBacktracks: 0 });
  assert(report.complete, JSON.stringify(report.diffs[0]));
};
