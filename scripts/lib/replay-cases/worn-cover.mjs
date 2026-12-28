import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The first drain prints the same HP on two spreads. The second
  // takes the rest of the Substitute and distinguishes the two.
  const read = async (hp, own, spa) => {
    const game = played('gen9ou', [
      [{ species: 'Zamazenta', ability: 'Dauntless Shield', moves: ['Substitute', 'Iron Defense'], evs: { hp, spe: 252 } }],
      [{ species: 'Tropius', ability: 'Harvest', moves: ['Substitute', 'Giga Drain'], evs: { hp: own, spa, spe: 4 } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 2']], 0, '1,2,3,2');
    const slots = game.sets.map(([set], s) => ({ s, i: 0, side: 'p' + (s + 1), name: set.species }));
    const turns = splitTurns(battleLines(game.observed)), index = turns[3].findIndex(x => x.includes('[from] drain'));
    const { hits, lines } = await readHits({ built: game }, slots, turns, 0,
      { turn: 3, index, expected: turns[3][index], actual: turns[3][index] });
    const heal = x => x.turn === 3 && x.index === index;
    return { turns, hit: hits.find(heal), healed: lines.find(heal).by };
  };
  const a = await read(60, 0, 0), b = await read(188, 60, 40);
  assert.deepEqual(a.turns.slice(0, 3), b.turns.slice(0, 3));
  assert.notDeepEqual(a.turns[3], b.turns[3]);
  const ratio = b.hit.given.value / a.hit.given.value;
  assert(!a.hit.exact.amounts(ratio).flat().includes(b.healed));
  assert(a.hit.exact.amounts(ratio, [], 1, b.hit.max).flat().includes(b.healed));
};
