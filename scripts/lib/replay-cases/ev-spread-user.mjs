import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const rest = [
    { species: 'Flareon', ability: 'Flash Fire', moves: ['Protect'] },
    { species: 'Vaporeon', ability: 'Water Absorb', moves: ['Protect'] },
  ];
  const play = (item = '', spa = 252, nature = 'Modest', iv = 31, seed) => played('gen9doublesou', [
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Rain Dance'] },
      { species: 'Sylveon', ability: 'Pixilate', evs: { hp: 252, spd: 252 }, moves: ['Rain Dance'] }, ...rest],
    [{ species: 'Gholdengo', ability: 'Good as Gold', item, nature, evs: { spa, spe: 252 },
      ivs: { spa: iv }, moves: ['Make It Rain'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }, ...rest],
  ], ['team 1234', 'team 1234'], [['move 1, move 1', 'move 1, move 1']], 1, seed);
  const game = play();
  const playback = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  // Changed critical odds, accuracy, starting IVs and natures all
  // have witnesses for the very same pair of damage lines.
  const alternatives = [
    ['Choice Specs', 0, 'Serious', 3, '12325,23202,64126,43701'],
    ['Choice Specs', 0, 'Adamant', 18, '1984,33313,33795,53771'],
    ['Choice Specs', 120, 'Adamant', 31, '13291,4634,37461,12672'],
    ['Wide Lens', 240, 'Modest', 31, '40774,6441,35114,6447'],
    ['Scope Lens', 252, 'Modest', 31, '40774,6441,35114,6447'],
  ];
  const items = ['', ...new Set(alternatives.map(a => a[0])), 'Adamant Crystal'];
  const result = await inferEVs({ ...game, known: [true, false] }, playback, {
    fielded: [],
    candidatesFor: (s, i, field) => s && !i && field === 'item' ? items.slice() : [game.sets[s][i][field] || ''],
  });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const user = result.pokemon.find(p => p.id === 'p2:0');
  assert.deepEqual(result.equipment.get(user.id).items, items);
  assert(user.contains({ spa: 252, spe: 252 }, 'Modest', { spa: 31 }));
  for (const [item, spa, nature, iv, seed] of alternatives) {
    assert(verifiedReplay(game.observed, play(item, spa, nature, iv, seed).observed).match);
    assert(user.contains({ spa, spe: 252 }, nature, { spa: iv }));
  }
  // Each of these matches one recipient exactly. Neither can
  // explain both HP losses under any item in the pool.
  const losses = g => g.observed.filter(l => l.startsWith('|-damage|'));
  const [a, b] = losses(game);
  for (const [iv, seed, index] of [[15, '7574,2324,58971,23646', 0], [19, '27525,27952,59588,17203', 1]]) {
    const other = play('Choice Specs', 0, 'Adamant', iv, seed);
    assert.equal(losses(other)[index], [a, b][index]);
    assert.notEqual(losses(other)[1 - index], [a, b][1 - index]);
    assert(!user.contains({ spe: 252 }, 'Adamant', { spa: iv }));
  }
};
