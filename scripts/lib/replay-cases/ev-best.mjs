import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';

export default async ({ played, searchReplay }) => {
  const play = (iv, nature) => played('gen9doublesou', [
    [{ species: 'Brute Bonnet', ability: 'Protosynthesis', moves: ['Spore'],
      nature, evs: { spe: 252 }, ivs: { def: iv, spd: iv } },
      { species: 'Whimsicott', ability: 'Prankster', moves: ['Sunny Day'] }],
    [{ species: 'Incineroar', ability: 'Intimidate', moves: ['Protect'] },
      { species: 'Dondozo', ability: 'Unaware', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  const game = play(25, 'Jolly');
  const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  const read = battleDate => inferEVs({ ...game, battleDate, known: [false, false] }, replay, {
    fielded: [], candidatesFor: (s, i, field) => [game.sets[s][i][field]],
  });
  const result = await read('2026-03-01');
  assert(result.complete);
  assert(result.events.some(e => e.shown === 'spe'));
  assert.deepEqual(result.warnings, []);
  const rec = result.pokemon.find(p => p.id === 'p1:0');
  const earlier = await read('2022-11-25');
  const open = earlier.pokemon.find(p => p.id === 'p1:0');
  // The competing Defence at IV 6 wins under Serious, but not
  // with the favourable Speed of another nature.
  for (const [iv, nature] of [[25, 'Jolly'], [26, 'Jolly'], [0, 'Serious'], [1, 'Serious'],
    [5, 'Serious'], [6, 'Serious'], [6, 'Jolly'], [18, 'Naive']]) {
    const other = play(iv, nature);
    const [set] = other.sets[0];
    const speed = other.observed.some(l => l.endsWith('|protosynthesisspe'));
    assert(open.contains(set.evs, set.nature, set.ivs));
    assert.equal(rec.contains(set.evs, set.nature, set.ivs), speed, iv + ' ' + nature);
  }
};
