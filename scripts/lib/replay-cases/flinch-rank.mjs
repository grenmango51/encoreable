import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The flinch comes before the partner moves. When the boost asks for
  // a slower spread, the partner has to slow down with it.
  const game = played('gen9doublesou', [
    [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'] },
      { species: 'Iron Hands', ability: 'Quark Drive', moves: ['Fake Out', 'Swords Dance'] },
      { species: 'Torkoal', ability: 'Drought', moves: ['Eruption'] }],
    [{ species: 'Thundurus-Therian', ability: 'Volt Absorb', moves: ['Nasty Plot'] },
      { species: 'Walking Wake', ability: 'Protosynthesis', nature: 'Timid', evs: { spa: 252, spe: 116 }, ivs: { spa: 0 }, moves: ['Agility'] }],
  ], ['team 123', 'team 12'], [
    ['move 1, move 1 2', 'move 1, move 1'],
    ['switch 3, move 2', 'move 1, move 1'],
  ], 0);
  assert(game.observed.includes('|cant|p2b: Walking Wake|flinch'));
  assert(game.observed.includes('|-start|p2b: Walking Wake|protosynthesisspa'));
  const [, theirs] = readOff(game);
  theirs[0].nature = 'Timid';
  Object.assign(theirs[1], { nature: 'Timid', item: '', ivs: { spa: 0 } });
  const { built } = await searchReplay({ ...game, battleDate: '2025-08-03', sets: [game.sets[0], theirs],
    known: [true, false], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
