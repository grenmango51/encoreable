import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The first order repair fits the sand damage and the attack, but the boost
  // on the next turn requires slowing both partners while preserving that hit.
  const game = played('gen9doublesou', [
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Dragon Dance'] },
      { species: 'Excadrill', ability: 'Sand Rush', moves: ['Swords Dance'] },
      { species: 'Torkoal', ability: 'Drought', moves: ['Eruption'] }],
    [{ species: 'Latias', ability: 'Levitate', moves: ['Calm Mind'] },
      { species: 'Walking Wake', ability: 'Protosynthesis', nature: 'Timid', evs: { spa: 252, spe: 116 }, ivs: { spa: 0 }, moves: ['Protect', 'Dragon Pulse', 'Agility'] }],
  ], ['team 123', 'team 12'], [
    ['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 1, move 2 1'],
    ['switch 3, move 1', 'move 1, move 3'],
  ], 0);
  assert(game.observed.includes('|-start|p2b: Walking Wake|protosynthesisspa'));
  const [, theirs] = readOff(game);
  theirs[0].nature = 'Timid';
  Object.assign(theirs[1], { item: '', ivs: { spa: 0 } });
  const { built } = await searchReplay({ ...game, battleDate: '2025-08-03', sets: [game.sets[0], theirs],
    known: [true, false], maxTrials: 26 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
