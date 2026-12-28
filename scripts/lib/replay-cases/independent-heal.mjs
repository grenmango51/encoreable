import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played }) => {
  // Both losses name the holder of Rocky Helmet. Only the drain
  // passes that lost HP back to it. Its switch heals independently.
  for (const move of ['Growth', 'Leech Seed']) {
    const game = played('gen9championsnationaldex', [
      [{ species: 'Tangrowth', ability: 'Regenerator', item: 'Rocky Helmet', moves: [move], evs: { hp: 28 } },
        { species: 'Mew', ability: 'Synchronize', moves: ['Calm Mind'], evs: { hp: 32 } }],
      [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Dragon Claw', 'Swords Dance'], evs: { atk: 32 } }],
    ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 2']], 0);
    const turns = splitTurns(battleLines(game.observed));
    const slots = game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
    const { lines } = await readHits({ built: game }, slots, turns, 0, { turn: 2, index: turns[2].length });
    const recovery = lines.find(line => line.line.includes('Regenerator'));
    assert(recovery);
    assert(!recovery.gift);
    if (move === 'Leech Seed') assert.equal(lines.find(line => line.turn === 1 && line.kind === '-heal')?.gift?.who, 'p2 Garchomp');
  }
};
