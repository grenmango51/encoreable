import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Gholdengo moved first on turn one, but cannot still be locked
  // into Nasty Plot when Sucker Punch succeeds on turn two.
  const game = played('gen9ou', [
    [{ species: 'Kingambit', ability: 'Defiant', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Swords Dance', 'Sucker Punch'] }],
    [{ species: 'Gholdengo', ability: 'Good as Gold', evs: { spe: 252 }, moves: ['Nasty Plot', 'Shadow Ball'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0);
  assert(game.observed.includes('|faint|p2a: Gholdengo'));
  const [, team] = readOff(game);
  Object.assign(team[0], game.sets[1][0], { item: 'Choice Scarf', evs: { hp: 4, spa: 252 } });
  team[0].boxes.standIns = ['Shadow Ball'];
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], team], known: [true, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
