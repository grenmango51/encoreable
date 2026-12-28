import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Porygon2', ability: 'Analytic', item: 'Eviolite', moves: ['Tri Attack', 'Recover'] }],
    [{ species: 'Iron Treads', ability: 'Quark Drive', nature: 'Jolly', evs: { spe: 252 }, moves: ['Rapid Spin'] },
      { species: 'Infernape', ability: 'Iron Fist', moves: ['Drain Punch'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2']], 0);
  const sets = [readOff(game)[0], game.sets[1]];
  Object.assign(sets[0][0], { nature: 'Serious', ability: 'Trace', item: 'Eviolite', evs: { spa: 252, hp: 252 },
    moves: ['Tri Attack', 'Recover'] });
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
