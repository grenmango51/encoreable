import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The missing terrain heal must follow its partner's. The item
  // lets the target heal, but cannot put it second by itself.
  const game = played('gen9doublesou', [
    [{ species: 'Articuno-Galar', ability: 'Competitive', item: 'Iron Ball', moves: ['Trick Room'], evs: { hp: 252 }, nature: 'Jolly' },
      { species: 'Clefable', ability: 'Magic Guard', moves: ['Calm Mind'], evs: { hp: 252 } }],
    [{ species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Fake Out'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1 2']], 0);
  assert.deepEqual(game.observed.filter(l => l.startsWith('|-heal|')).map(l => l.split('|')[2]), ['p1b: Clefable', 'p1a: Articuno']);
  Object.assign(game.sets[0][0], { item: '', evs: { hp: 252, spe: 252 }, boxes: { item: 'assumed' } });
  const result = await searchReplay({ ...game, known: [false, true], maxTrials: 12 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
