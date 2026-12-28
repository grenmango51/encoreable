import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Cresselia', ability: 'Levitate', moves: ['Psychic', 'Moonblast'] }],
    [{ species: 'Sableye', ability: 'Prankster', moves: ['Taunt', 'Disable', 'Encore'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 2', 'move 3']], 0);
  assert.equal(game.observed.filter(l => l === '|cant|p1a: Cresselia|Disable|Psychic').length, 2);
  const [ours] = readOff(game);
  Object.assign(ours[0], { item: '', moves: ['Psychic', 'Protect', 'Trick Room', 'Calm Mind'] });
  ours[0].boxes.standIns = ours[0].moves.slice(1);
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
