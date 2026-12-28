import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The guessed Speeds explain the sand damage order, but the boost
  // on the next turn requires slowing both partners together.
  const game = played('gen9doublesou', [
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Dragon Dance'] },
      { species: 'Excadrill', ability: 'Sand Rush', moves: ['Swords Dance'] },
      { species: 'Torkoal', ability: 'Drought', moves: ['Eruption'] }],
    [{ species: 'Latias', ability: 'Levitate', moves: ['Calm Mind'] },
      { species: 'Walking Wake', ability: 'Protosynthesis', nature: 'Modest', evs: { spa: 252, spe: 252 }, moves: ['Protect', 'Agility'] }],
  ], ['team 123', 'team 12'], [
    ['move 1, move 1', 'move 1, move 1'], ['switch 3, move 1', 'move 1, move 2'],
  ], 0);
  assert(game.observed.includes('|-start|p2b: Walking Wake|protosynthesisspa'));
  const [, theirs] = readOff(game);
  theirs[0].nature = 'Timid';
  theirs[1].ivs = { spa: 0 };
  const { built } = await searchReplay({ ...game, battleDate: '2025-08-03', sets: [game.sets[0], theirs],
    known: [true, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
