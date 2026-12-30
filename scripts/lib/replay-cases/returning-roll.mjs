import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Before each switch Toxapex shows 27%. The two returns a
  // point apart constrain the hit before the fixed damage.
  const game = played('gen9ou', [
    [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Toxic Spikes'], nature: 'Bold', evs: { hp: 252, def: 252 } },
     { species: 'Slowking', ability: 'Regenerator', moves: ['Slack Off'] }],
    [{ species: 'Salamence', ability: 'Intimidate', moves: ['Dragon Dance', 'Earthquake'], item: 'Expert Belt',
      nature: 'Jolly', evs: { hp: 4, atk: 252 } },
     { species: 'Blissey', ability: 'Natural Cure', item: 'Heavy-Duty Boots', moves: ['Seismic Toss', 'Soft-Boiled'] }],
  ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['switch 2', 'switch 2'],
    ['switch 2', 'move 1'], ['switch 2', 'move 2'], ['switch 2', 'move 2']], 0, '1,2,3,70');
  assert.deepEqual(game.observed.filter(l => l.includes('Toxapex') && l.includes('/100')).map(l => l.split('|').at(-1)),
    ['100/100', '27/100', '60/100', '27/100', '61/100']);
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[1][0], { item: 'Heavy-Duty Boots', nature: 'Adamant', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, false] }, null, { opening: 8, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
