import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou@@@!speedpassclause', [
    [{ species: 'Jolteon', gender: 'M', ability: 'Volt Absorb', moves: ['Substitute', 'Agility', 'Rain Dance', 'Baton Pass'], item: 'Leftovers', nature: 'Timid', evs: { hp: 252, spe: 252 } },
      { species: 'Gorebyss', gender: 'F', evs: { spa: 252 }, ability: 'Swift Swim', moves: ['Hydro Pump'] }],
    [{ species: 'Skarmory', gender: 'F', ability: 'Keen Eye', moves: ['Spikes'] },
      { species: 'Jolteon', gender: 'M', ability: 'Volt Absorb', moves: ['Hidden Power Grass', 'Thunder Wave'], nature: 'Timid', evs: { spa: 252 } }],
  ], ['move 1', 'switch 2'], [['move 2', 'move 1'], ['move 3', 'move 1'], ['move 1', 'move 2'], ['move 4', 'move 1'], ['switch 2', ''], ['move 1', 'move 2']], 0);
  const [ours, theirs] = readOff(game);
  const result = await searchReplay({ ...game, sets: [ours, theirs], known: [false, false], battleDate: '2024-08-01' });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
