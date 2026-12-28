import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Under Trick Room the slower Pokemon would move first. Its last
  // choice never appears, and is only in the historical learnset.
  const game = played('gen9championsnationaldex', [
    [{ species: 'Gastrodon', ability: 'Storm Drain', item: 'Air Balloon', evs: { hp: 32 }, moves: ['Recover', 'Counter'] }],
    [{ species: 'Alakazam', ability: 'Magic Guard', evs: { spa: 32, spe: 32 }, moves: ['Trick Room', 'Energy Ball'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 2);
  assert(game.observed.includes('|faint|p1a: Gastrodon'));
  assert(!game.observed.some(l => l.includes('|Counter|')));
  const sets = [readOff(game)[0], game.sets[1]];
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 30 });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
};
