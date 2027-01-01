import assert from 'node:assert/strict';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  // Before slot conditions belonged to the active Pokémon, two
  // adjacent hits could also trade places on the same side.
  for (const channel of [0, 1, 2]) {
    const team = ['Slowbro', 'Slowking'].map(species =>
      ({ species, ability: 'Regenerator', moves: ['Future Sight', 'Calm Mind'] }));
    const game = played('gen9doublesou', [team, [
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] },
      { species: 'Snorlax', ability: 'Immunity', moves: ['Amnesia'] },
    ]], ['team 12', 'team 12'], [
      ['move 1 1, move 1 2', 'move 1, move 1'], ['move 2, move 2', 'move 1, move 1'], ['move 2, move 2', 'move 1, move 1'],
    ], channel);
    const now = game.observed, old = now.map(l => l.startsWith('|t:|') ? '|t:|1717459200' : l);
    const at = old.indexOf('|-end|p2a: Blissey|move: Future Sight');
    assert(at > 0 && old[at + 2] === '|-end|p2b: Snorlax|move: Future Sight');
    old.splice(at, 0, ...old.splice(at + 2, 2));
    assert(verifiedReplay(old, now).match);
    assert(!verifiedReplay(old.with(at + 1, old[at + 3]), now).match);
    assert(!verifiedReplay(old.map(l => l.startsWith('|t:|') ? '|t:|1767225600' : l), now).match);
    const { built } = await searchReplay({ ...game, observed: old, known: [true, true], maxTrials: 1 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert.equal(built.report.reorderedSlots, 3);
  }
};
