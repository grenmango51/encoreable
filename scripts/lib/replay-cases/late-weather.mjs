import assert from 'node:assert/strict';

export default async ({ played, readOff }) => {
  // A residual knockout lets an ally's weather start after this
  // turn's weather handlers have already run.
  const play = item => played('gen9doublesou', [
    [{ species: 'Weezing', ability: 'Neutralizing Gas', moves: ['Stockpile'] },
      { species: 'Torkoal', ability: 'Drought', item, moves: ['Iron Defense'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    [{ species: 'Smeargle', level: 1, ability: 'Own Tempo', moves: ['Endeavor', 'Agility'] },
      { species: 'Venusaur', ability: 'Overgrow', moves: ['Leech Seed', 'Growth'] }],
  ], ['team 123', 'team 12'], [
    ['move 1, move 1', 'move 1 1, move 1 1'], ['switch 3, pass', ''],
    ...Array(6).fill(['move 1, move 1', 'move 2, move 2']),
  ], 0);
  for (const item of ['', 'Heat Rock']) {
    const game = play(item);
    const [, setter] = readOff(game)[0];
    assert(game.observed.some(l => l.startsWith('|-weather|SunnyDay|[from] ability: Drought')));
    assert.equal(setter.boxes.item, item ? 'read' : 'assumed');
    if (item) assert.equal(setter.item, item);
  }
};
