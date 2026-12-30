import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both guesses activate when the replacement enters. Removing
  // Fennekin's item lets it steal the earlier target's Focus Sash.
  const game = played('gen9doublesou', [
    [{ species: 'Glimmora', ability: 'Corrosion', moves: ['Memento'] },
     { species: 'Snorlax', ability: 'Thick Fat', item: 'Focus Sash', moves: ['Amnesia'] },
     { species: 'Indeedee-F', level: 1, ability: 'Psychic Surge', moves: ['Protect'] }],
    [{ species: 'Fennekin', level: 10, ability: 'Magician', item: 'Assault Vest', moves: ['Psychic'] },
     { species: 'Raichu', ability: 'Static', moves: ['Nasty Plot'] }],
  ], ['team 123', 'team 12'], [['move 1 2, move 1', 'move 1 2, move 1'], ['switch 3', ''],
    ['move 1, move 1', 'move 1 1, move 1']], 0);
  const sets = readOff(game);
  sets.forEach((team, s) => team.forEach((set, i) => Object.assign(set, game.sets[s][i])));
  sets[0][2].item = sets[1][0].item = 'Psychic Seed';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
