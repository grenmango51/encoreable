import assert from 'node:assert/strict';
import { verifiedReplay } from '../reconstruct.mjs';
import { playInput } from '../replay-grade.mjs';

export default async ({ played, readOff, searchReplay }) => {
  for (const species of ['Zoroark', 'Zoroark-Hisui']) {
    const game = played('gen9nationaldex', [
      [{ species, name: 'Something', ability: 'Illusion', moves: ['Memento'] },
        { species: 'Heatran', ability: 'Flash Fire', moves: ['Protect'] }],
      [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Surf'] }],
    ], ['team 12', 'team 1'], [['move 1', 'move 1']], 0);
    assert(game.observed.includes('|move|p2a: Slowbro|Surf|p1: Something|[notarget]'), game.observed.join('\n'));
    const { built } = await searchReplay({ ...game, sets: readOff(game), known: [false, false], maxTrials: 40 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert(verifiedReplay(game.observed, (await playInput(built.inputLog)).channels[0]).match);
  }
};
