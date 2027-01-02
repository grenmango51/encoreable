import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The earlier transfer can look right without the item. The next
  // recovery reveals the need to refit both maxima with it held.
  // For Meganium, the following transfer distinguishes the donor's
  // possible maxima even after both earlier heals match.
  for (const [species, ability, hp, initial, heals, maxTrials] of [
    ['Wo-Chien', 'Tablets of Ruin', 96, 12, [65, 73, 87], 6],
    ['Meganium', 'Overgrow', 100, 0, [66, 74, 89], 4],
    // Fitting only the donor first misses the middle recovery.
    ['Meganium', 'Overgrow', 60, 4, [65, 73, 87], 6],
  ]) {
    const game = played('gen9doublesou', [
      [{ species, ability, item: 'Big Root', moves: ['Leech Seed', 'Ingrain'],
         evs: { hp: 252, spd: 252 }, nature: 'Calm' },
       { species: 'Maushold', ability: 'Friend Guard', moves: ['Super Fang', 'Protect'] }],
      [{ species: 'Porygon2', ability: 'Download', moves: ['Agility'], evs: { hp } },
       { species: 'Umbreon', ability: 'Synchronize', moves: ['Calm Mind'] }],
    ], ['team 12', 'team 12'], [['move 1 1, move 1 -1', 'move 1, move 1'], ['move 2, move 2', 'move 1, move 1']], 0, '1,2,3,7');
    assert.deepEqual(game.observed.filter(l => l.startsWith('|-heal|p1a:')).map(l => l.split('|')[3]),
      heals.map(hp => hp + '/100'));
    for (const set of game.sets.flat()) set.level = 100;
    const [[holder], [donor]] = game.sets;
    Object.assign(holder, { item: '', boxes: { item: 'assumed' } });
    holder.evs.hp = initial;
    donor.evs.hp = 252;
    const { built } = await searchReplay({ ...game, known: [false, false], maxTrials });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }

  // The guessed item and both maxima can fit the first heal.
  // The hit between recoveries also has to fit at one of its rolls.
  const bench = [['Venusaur', 'Overgrow'], ['Charizard', 'Blaze'], ['Garchomp', 'Rough Skin']]
    .map(([species, ability]) => ({ species, ability, moves: ['Protect'], evs: { hp: 160 } }));
  const game = played('gen9doublesou', [
    [{ species: 'Meganium', gender: 'M', ability: 'Overgrow', moves: ['Leech Seed', 'Ingrain', 'Protect'], evs: { hp: 120 } },
      { species: 'Maushold', ability: 'Friend Guard', moves: ['Super Fang', 'Protect'], evs: { hp: 240 } },
      { species: 'Slowbro', gender: 'F', ability: 'Oblivious', moves: ['Protect'], evs: { hp: 144 } }, ...bench],
    [{ species: 'Sylveon', gender: 'F', ability: 'Cute Charm', moves: ['Calm Mind', 'Psychic'], evs: { hp: 176, spa: 240 } },
      { species: 'Scizor', gender: 'M', ability: 'Technician', moves: ['Agility'], evs: { hp: 160 } },
      { species: 'Torkoal', gender: 'F', ability: 'Drought', moves: ['Protect'], evs: { hp: 144 } }, ...bench],
  ], ['team 123456', 'team 123456'], [['move 1 1, move 1 -1', 'move 1, move 1'], ['move 2, move 2', 'move 2 1, move 1'],
    ['move 3, move 2', 'move 1, move 1']], 0, '1,2,3,54350');
  for (const set of game.sets.flat()) set.level = 100;
  const [[holder], [donor, ally]] = game.sets;
  Object.assign(holder, { item: 'Big Root', boxes: { item: 'assumed' } });
  for (const set of [holder, donor, ally]) set.evs.hp = 248;
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};

// The first hit reads current HP. Fit the roll that paid for the
// first heal before guessing an item that also changes the second.
export const battles = [{
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Venusaur', ability: 'Chlorophyll', nature: 'Calm', evs: { hp: 232, spd: 252 },
      moves: ['Giga Drain', 'Leech Seed', 'Protect'] }],
    [{ species: 'Pawmot', ability: 'Iron Fist', nature: 'Jolly', evs: { hp: 72, spe: 252 }, moves: ['Super Fang'] },
      { species: 'Snorlax', ability: 'Thick Fat', evs: { hp: 248, atk: 252 }, ivs: { hp: 22 }, moves: ['Amnesia'] }],
  ],
  lead: ['team 1', 'team 12'],
  choices: [['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 3', 'move 1']],
  guess(sets) {
    for (const set of sets.flat()) set.item = '';
  },
  maxTrials: 40, seed: '1,2,3,48956',
}];
