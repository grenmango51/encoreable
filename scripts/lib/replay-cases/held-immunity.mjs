import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Cresselia', ability: 'Levitate', moves: ['Calm Mind'], nature: 'Quiet', ivs: { spe: 0 } }],
    [{ species: 'Mamoswine', ability: 'Thick Fat', moves: ['Stealth Rock', 'Earthquake'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0);
  assert(game.observed.includes('|-immune|p1a: Cresselia|[from] ability: Levitate'));
  const sets = [readOff(game)[0], game.sets[1]];
  Object.assign(sets[0][0], game.sets[0][0], { item: 'Iron Ball', nature: 'Serious', ivs: { spe: 31 } });
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
