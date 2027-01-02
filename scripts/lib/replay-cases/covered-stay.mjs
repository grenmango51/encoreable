import assert from 'node:assert/strict';

export default ({ played, readOff }) => {
  // Both stays have the same name. The first move is legal for the
  // teammate too, but the second stay needs all four slots together.
  const game = played('gen9nationaldex', [
    [{ species: 'Zoroark', ability: 'Illusion', moves: ['Shadow Ball'] },
      { species: 'Zorua-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Volbeat', ability: 'Prankster', moves: ['Encore', 'Infestation', 'Moonlight', 'Thunder Wave'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['team 123', 'team 1'], [['move 1', 'move 1'], ['switch 3', 'move 1'], ['move 1', 'move 1'],
    ['move 2', 'move 1'], ['move 3', 'move 1'], ['move 4', 'move 1']], 0);
  assert(game.observed.includes('|move|p1a: Volbeat|Shadow Ball|p2a: Blissey'));
  const [user, , shown] = readOff(game)[0];
  assert(user.moves.includes('Shadow Ball'));
  assert.deepEqual(new Set(shown.moves), new Set(game.sets[0][2].moves));
  assert(!shown.boxes.shownMoves.includes('Encore'));
};
