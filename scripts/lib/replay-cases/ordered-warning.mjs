import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Glimmora', ability: 'Toxic Debris', moves: ['Stealth Rock', 'Energy Ball'] },
      { species: 'Arcanine', ability: 'Intimidate', moves: ['Protect'], nature: 'Brave', ivs: { spe: 0 } }],
    [{ species: 'Whiscash', ability: 'Anticipation', nature: 'Jolly', evs: { spe: 252 }, moves: ['Protect'] },
      { species: 'Mew', ability: 'Synchronize', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|-ability|p2a: Whiscash|Anticipation'));
  assert(game.observed.indexOf('|-ability|p2a: Whiscash|Anticipation') <
    game.observed.indexOf('|-ability|p1b: Arcanine|Intimidate|boost'));
  const sets = readOff(game);
  Object.assign(sets[0][0], { moves: ['Stealth Rock', 'Spiky Shield'] });
  sets[0][0].boxes.standIns = ['Spiky Shield'];
  for (const [s, i] of [[0, 1], [1, 0]]) {
    Object.assign(sets[s][i], { ivs: { spe: 31 }, nature: 'Serious', evs: { hp: 252 } });
  }
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 20 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
