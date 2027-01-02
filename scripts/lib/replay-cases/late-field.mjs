import assert from 'node:assert/strict';

export default async ({ played, readOff }) => {
  // A delayed hit brings the field up after Showdown has collected
  // this turn's residual effects. Its first countdown is next turn.
  const setter = (item, delayed, turns) => {
    const game = played('gen9ou', [
      [{ species: 'Arboliva', ability: 'Seed Sower', item, moves: ['Growth'] }],
      [{ species: 'Slowking', ability: 'Regenerator', moves: ['Future Sight', 'Water Gun', 'Calm Mind'] }],
    ], ['team 1', 'team 1'], Array.from({ length: turns }, (_, i) =>
      ['move 1', i ? 'move 3' : delayed ? 'move 1' : 'move 2']), 0);
    assert(game.observed.includes('|-fieldend|move: Grassy Terrain'));
    return readOff(game)[0][0];
  };
  const healing = setter('Leftovers', true, 8);
  assert.equal(healing.item, 'Leftovers');
  assert.equal(healing.boxes.item, 'read');
  assert.equal(setter('', true, 8).boxes.item, 'assumed');
  for (const delayed of [false, true]) {
    const extended = setter('Terrain Extender', delayed, delayed ? 11 : 8);
    assert.equal(extended.item, 'Terrain Extender');
    assert.equal(extended.boxes.item, 'read');
  }

  // So does one that only the faint of the one whose gas kept it away lets in, at the end of a turn.
  const gas = played('gen9ou', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', item: 'Leftovers', moves: ['Swords Dance'] }],
    [{ species: 'Weezing', ability: 'Neutralizing Gas', item: 'Sticky Barb', moves: ['Toxic Spikes'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 12'], [...Array(9).fill(['move 1', 'move 1']), ['', 'switch 2'], ...Array(6).fill(['move 1', 'move 1'])], 0);
  const at = gas.observed.findIndex(line => line.startsWith('|-fieldstart|'));
  assert(at >= 0 && gas.observed.indexOf('|upkeep', at) < gas.observed.findIndex((line, i) => i > at && line.startsWith('|turn|')) && gas.observed.some(line => line.startsWith('|-fieldend|')), gas.observed.join('\n'));
  assert.notEqual(readOff(gas)[0][0].item, 'Terrain Extender');
};
