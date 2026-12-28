import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Vaporeon', gender: 'M', ability: 'Water Absorb', moves: ['Substitute', 'Ice Beam', 'Baton Pass'] },
      { species: 'Dugtrio', gender: 'M', ability: 'Arena Trap', moves: ['Growl'] }],
    [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Calm Mind', 'Hidden Power Fire', 'Giga Drain'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2'], ['move 3', 'move 1'], ['switch 2', ''], ['move 1', 'move 3']], 0);
  const turns = splitTurns(battleLines(game.observed));
  const index = turns[4].findIndex(line => line.includes('[from] drain'));
  assert(index > 0, game.observed.join('\n'));
  const { built } = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  const slots = game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, name, side: 'p' + (s + 1) })));
  const line = turns[4][index];
  const { hits } = await readHits({ built }, slots, turns, 0, { turn: 4, index, expected: line, actual: line });
  const drain = hits.find(h => h.turn === 4 && h.index === index);
  assert.equal(drain?.given?.slot.name, 'Vaporeon');
};
