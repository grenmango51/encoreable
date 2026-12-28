import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Torkoal', ability: 'Drought', moves: ['Protect', 'Eruption'] },
      { species: 'Oranguru', ability: 'Inner Focus', moves: ['Trick Room', 'Protect'] }],
    [{ species: 'Pikachu', ability: 'Static', level: 5, moves: ['Growl'] },
      { species: 'Yungoos', ability: 'Stakeout', level: 5, moves: ['Leer'] },
      { species: 'Walking Wake', ability: 'Protosynthesis', evs: { spa: 252 }, moves: ['Protect'] },
      { species: 'Iron Valiant', ability: 'Quark Drive', item: 'Booster Energy', evs: { spa: 252 }, moves: ['Protect'] }],
  ], ['team 12', 'team 1234'], [
    ['move 1, move 1', 'move 1, move 1'], ['move 2, move 2', 'move 1, move 1'], ['', 'switch 3, switch 4'],
  ], 0);
  // Correcting the second announcement reverses the order of the
  // two replacements until the first one's investment changes too.
  assert(game.observed.at(-5).endsWith('|protosynthesisspa'));
  assert(game.observed.at(-2).endsWith('|quarkdrivespa'));
  const [, theirs] = readOff(game);
  const { built } = await searchReplay({ ...game, battleDate: '2025-08-03', sets: [game.sets[0], theirs],
    known: [true, false], maxTrials: 16 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
