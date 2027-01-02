import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Mew needs its Scarf to precede Dragapult on turn two, but then
  // its partner needs Swift Swim to stay ahead of Mew on turn one.
  // An Iron Ball guessed for the earlier order must also come off.
  const fast = { nature: 'Timid', evs: { spe: 252 } };
  for (const [species, ability, item] of [['Floatzel', 'Water Veil', ''], ['Barraskewda', 'Propeller Tail', 'Iron Ball']]) {
    const game = played('gen9doublesou', [
      [{ species, ability: 'Swift Swim', moves: ['Rain Dance', 'Protect'], ...fast },
        { species: 'Mew', ability: 'Synchronize', item: 'Choice Scarf', moves: ['Calm Mind'], level: item ? 95 : 100, ...fast }],
      [{ species: 'Dragapult', ability: 'Clear Body', moves: ['Protect', 'Dragon Dance'], level: item ? 98 : 100, ...fast },
        { species: 'Politoed', ability: 'Drizzle', moves: ['Rain Dance'], nature: 'Quiet' }],
    ], ['team 12', 'team 12'], [
      ['move 1, move 1', 'move 1, move 1'],
      ['move 2, move 1', 'move 2, move 1'],
    ], 2);
    const [hidden] = readOff(game);
    hidden.forEach((set, i) => Object.assign(set, game.sets[0][i]));
    Object.assign(hidden[0], { ability, item });
    hidden[1].item = '';
    if (item) Object.assign(hidden[1], { ivs: { spe: 0 }, evs: { hp: 252 }, nature: 'Serious' });
    const result = await searchReplay({ ...game, sets: [hidden, game.sets[1]], known: [false, true], maxTrials: 16 });
    assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
  }
};
