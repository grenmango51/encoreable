import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
      { species: 'Hatterene', ability: 'Magic Bounce', moves: ['Calm Mind'] }],
    [{ species: 'Farigiraf', ability: 'Armor Tail', moves: ['Imprison', 'Calm Mind', 'Ally Switch'] },
      { species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 3, move 1']], 0);
  assert.equal(game.observed.filter(l => l.startsWith('|move|p1') && l.includes('|Struggle|')).length, 2);
  const sets = readOff(game);
  for (const set of sets[0]) {
    set.moves = ['Calm Mind', 'Protect'];
    set.boxes.standIns = ['Protect'];
  }
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
