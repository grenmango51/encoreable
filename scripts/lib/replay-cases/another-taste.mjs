import assert from 'node:assert/strict';

export default function ({ played, readOff }) {
  // The repeated Berry and its boost both belong to the earlier
  // throw. The eater's starting item is still there to take.
  for (const [species, ability, move] of [
    ['Gholdengo', 'Good as Gold', 'Trick'],
    ['Weavile', 'Pressure', 'Knock Off'],
  ]) {
    const game = played('gen9doublesou', [
      [{ species: 'Deoxys-Speed', ability: 'Pressure', item: 'Ganlon Berry', moves: ['Fling', 'Calm Mind'] },
        { species: 'Farigiraf', ability: 'Cud Chew', item: 'Covert Cloak', moves: ['Calm Mind'] }],
      [{ species, ability, moves: ['Protect', move] },
        { species: 'Corviknight', ability: 'Pressure', moves: ['Hone Claws'] }],
    ], ['team 12', 'team 12'], [['move 1 -2, move 1', 'move 1, move 1'],
      ['move 2, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 2 2, move 1']], 0);
    const at = game.observed.indexOf('|turn|3');
    assert(game.observed.slice(0, at).includes('|-enditem|p1b: Farigiraf|Ganlon Berry|[eat]'));
    const [[giver, eater]] = readOff({ ...game, observed: game.observed.slice(0, at) });
    assert.equal(giver.item, 'Ganlon Berry');
    assert.equal(eater.boxes.item, 'assumed');
    assert.equal(readOff(game)[0][1].item, 'Covert Cloak');
  }

  // An ability activation can also precede a genuine consumption.
  const own = played('gen9ou', [
    [{ species: 'Appletun', ability: 'Ripen', item: 'Sitrus Berry', moves: ['Substitute'] }],
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['Drill Peck'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  assert(own.observed.includes('|-activate|p1a: Appletun|ability: Ripen'));
  assert.equal(readOff(own)[0][0].item, 'Sitrus Berry');
}
