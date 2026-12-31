import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Jirachi', ability: 'Serene Grace', moves: ['Doom Desire', 'Calm Mind'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] },
      { species: 'Snorlax', gender: 'M', ability: 'Thick Fat', moves: ['Curse'] }],
  ], ['move 1', 'move 1'], [['move 2', 'switch 2'], ['move 2', 'move 1']], 0, '1,2,3,2');
  const turns = splitTurns(battleLines(game.observed));
  const index = turns[3].findIndex(line => line.startsWith('|-damage|p2a: Snorlax|'));
  assert(index > 0);
  const { built } = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  const slots = game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, name, side: 'p' + (s + 1) })));
  const line = turns[3][index];
  const { hits } = await readHits({ built }, slots, turns, 0, { turn: 3, index, expected: line, actual: built.report.diffs[0]?.actual || line });
  const hit = hits.find(h => h.turn === 3);
  assert.equal(hit.target.name, 'Snorlax');
  assert.equal(hit.against.slot.name, 'Blissey');
  const [least, most] = hit.exact.room(hit.max);
  assert(hit.exact.amounts(1).some(amount => amount >= least && amount <= most));
};
