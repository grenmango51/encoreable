import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Lopunny', item: 'Assault Vest', ability: 'Klutz', moves: ['Switcheroo', 'Agility'] }],
    [{ species: 'Pichu', ability: 'Static', moves: ['Charm'] },
      { species: 'Espeon', ability: 'Magic Bounce', item: 'Flame Orb', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 12'], [['move 1', 'switch 2'], ['move 2', 'move 1']], 0);
  assert(game.observed.includes('|-activate|p2a: Espeon|move: Struggle'));
  const sets = [game.sets[0], readOff(game)[1]];
  const user = sets[1][1];
  assert.equal(user.item, 'Flame Orb');
  user.moves = ['Psychic'];
  user.boxes.standIns = user.moves;
  const { built } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
