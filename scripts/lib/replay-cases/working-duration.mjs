import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Lopunny', ability: 'Cute Charm', item: 'Damp Rock', moves: ['Rain Dance'] },
     { species: 'Pikachu', ability: 'Static', moves: ['Agility'] }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 1'], ...Array(3).fill(['move 1', 'move 1'])], 0);
  const sets = readOff(game), setter = sets[0][0];
  assert.equal(setter.item, 'Damp Rock');
  assert.equal(setter.boxes.item, 'read');
  setter.ability = 'Klutz';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 3 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
