import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Sandy Shocks', ability: 'Protosynthesis', item: 'Firium Z', nature: 'Modest', evs: { spa: 252 }, moves: ['Sunny Day'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] },
      { species: 'Great Tusk', ability: 'Protosynthesis', nature: 'Adamant', evs: { hp: 252, atk: 252 }, moves: ['Earthquake'] }],
  ], ['team 1', 'team 12'], [['move 1 zmove', 'switch 2']], 0);
  assert.deepEqual(game.observed.filter(line => line.includes('|protosynthesis')), [
    '|-start|p1a: Sandy Shocks|protosynthesisspa',
    '|-start|p2a: Great Tusk|protosynthesisatk',
  ]);
  const sets = readOff(game);
  Object.assign(sets[0][0], { nature: '', item: 'Firium Z', moves: ['Sunny Day'] });
  Object.assign(sets[1][1], { nature: '', item: 'Heavy-Duty Boots', moves: ['Earthquake'] });
  const { built } = await searchReplay({ ...game, battleDate: '2023-12-02', sets, known: [false, false], maxTrials: 16 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
