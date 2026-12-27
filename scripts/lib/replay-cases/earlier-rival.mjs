import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Mew needs its Scarf to precede Dragapult on turn two, but then
  // Floatzel needs Swift Swim to stay ahead of Mew on turn one.
  const fast = { nature: 'Timid', evs: { spe: 252 } };
  const game = played('gen9doublesou', [
    [{ species: 'Floatzel', ability: 'Swift Swim', moves: ['Rain Dance', 'Protect'], ...fast },
      { species: 'Mew', ability: 'Synchronize', item: 'Choice Scarf', moves: ['Calm Mind'], ...fast }],
    [{ species: 'Dragapult', ability: 'Clear Body', moves: ['Protect', 'Dragon Dance'], ...fast },
      { species: 'Politoed', ability: 'Drizzle', moves: ['Rain Dance'], nature: 'Quiet' }],
  ], ['team 12', 'team 12'], [
    ['move 1, move 1', 'move 1, move 1'],
    ['move 2, move 1', 'move 2, move 1'],
  ], 2);
  const [hidden] = readOff(game);
  hidden.forEach((set, i) => Object.assign(set, game.sets[0][i]));
  hidden[0].ability = 'Water Veil';
  hidden[1].item = '';
  const result = await searchReplay({ ...game, sets: [hidden, game.sets[1]], known: [false, true], maxTrials: 16 });
  assert(result.built.report.complete);
};
