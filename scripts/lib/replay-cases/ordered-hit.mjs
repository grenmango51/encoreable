import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, readOff }) => {
  const match = (spa, seed) => played('gen9ou', [
    [{ species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Bulk Up'], evs: { spe: 252, spd: 252 } }],
    [{ species: 'Polteageist', ability: 'Weak Armor', moves: ['Shadow Ball'], evs: { spa, spe: 252 }, nature: 'Timid', item: 'Choice Scarf' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,' + seed);
  const game = match(252, 4), alternate = match(200, 13);
  assert(verifiedReplay(game.observed, alternate.observed).match);
  const hidden = readOff(game)[1];
  const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false], maxTrials: 120 });
  assert(result.complete, JSON.stringify(result.built.report.diffs));
  const p = result.pokemon.find(p => p.id === 'p2:0');
  // The order proves the Scarf. A weaker stat that needed another
  // item for this loss is out, but two distinct rolls still fit.
  assert.deepEqual(result.equipment.get(p.id).items, ['Choice Scarf']);
  assert.deepEqual(p.initialStats.spa, { min: 327, max: 390, count: 50 });
  for (const other of [game, alternate]) {
    const set = other.sets[1][0];
    assert(p.contains(set.evs, set.nature, set.ivs));
  }
};
