import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  // All the lost HP goes into the drain. Even though the response
  // is damage, Showdown cut the amount as a heal before it reversed.
  const game = played('gen9ou', [
    [{ species: 'Ogerpon-Wellspring', item: 'Wellspring Mask', ability: 'Water Absorb', moves: ['Horn Leech'], evs: { atk: 252 } }],
    [{ species: 'Tentacruel', level: 50, ability: 'Liquid Ooze', moves: ['Toxic'], evs: { hp: 5 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const { built } = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  assert(built.report.complete);
  const slots = game.sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
  const turns = splitTurns(battleLines(game.observed));
  const index = turns[1].findIndex(l => l.includes('[from] ability: Liquid Ooze'));
  assert(turns[1][index - 1].endsWith('|0 fnt'));
  const { hits } = await readHits({ built }, slots, turns, 0, { turn: 1, index });
  const loss = hits.find(h => h.index === index);
  assert.equal(loss?.given?.slot, slots[1]);
  const [low, high] = loss.exact.room(loss.max);
  assert(loss.exact.amounts(1).flat().some(n => n >= low && n <= high));
};
