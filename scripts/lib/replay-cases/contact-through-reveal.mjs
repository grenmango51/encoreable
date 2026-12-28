import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  for (const [seed, poisoned] of [[7, true], [1, false]]) {
    const game = played('gen9ou', [
      [{ species: 'Muk-Alola', ability: 'Poison Touch', moves: ['Knock Off'], evs: { atk: 252 } }],
      [{ species: 'Zoroark-Hisui', ability: 'Illusion', item: 'Focus Sash', moves: ['Hyper Voice'] },
        { species: 'Donphan', ability: 'Sturdy', moves: ['Protect'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1']], 0, `1,2,3,${seed}`);
    const at = game.observed.findIndex(line => line.endsWith('|Illusion'));
    assert(at > 0 && game.observed[at - 1].startsWith('|replace|'));
    assert.equal(game.observed[at + 1].includes('|[from] ability: Poison Touch|'), poisoned);
    const { report } = await reconstruct({ ...game, packedTeams: game.sets.map(t => Teams.pack(t)),
      maxBacktracks: 0, maxDieBacktracks: 0 });
    assert(report.complete, JSON.stringify(report.diffs[0]));
  }
};
