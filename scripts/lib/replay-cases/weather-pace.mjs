import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played }) => {
  // Neither voluntary switch nor Protect compares the new pair's
  // Speeds. Only the two lines of sand damage reveal this order.
  for (const item of ['', 'Safety Goggles']) {
    const game = played('gen9ou', [
      [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Crunch'] },
        { species: 'Alomomola', ability: 'Regenerator', moves: ['Protect'], item }],
      [{ species: 'Meloetta', ability: 'Serene Grace', moves: ['Calm Mind'] }],
    ], ['team 12', 'team 1'], [['switch 2', 'move 1'], ['move 1', 'move 1']], 0);
    const turns = splitTurns(battleLines(game.observed));
    const slots = game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
    const diff = { turn: 2, index: 0, expected: turns[2][0], actual: turns[2][0] };
    const { paces } = await readHits({ built: game }, slots, turns, 0, diff);
    assert.deepEqual(paces.map(p => [p.fast.slot.name, p.slow.slot.name]), item ? [] : [['Meloetta', 'Alomomola']]);
  }
};
