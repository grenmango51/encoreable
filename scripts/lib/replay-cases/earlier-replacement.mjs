import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The original choice must beat the faster opponent, but the
  // ally must still act before that choice to replace it.
  const game = played('gen9doublesou', [
    [{ species: 'Primarina', ability: 'Liquid Voice', moves: ['Hyper Voice', 'Aqua Jet'], nature: 'Modest', evs: { spa: 252 } },
      { species: 'Sableye', ability: 'Prankster', moves: ['Rain Dance', 'Encore'], nature: 'Timid', evs: { spe: 252 } }],
    [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Protect', 'Tailwind'], nature: 'Timid', evs: { spe: 252 } },
      { species: 'Gholdengo', ability: 'Good as Gold', moves: ['Nasty Plot'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2 2, move 2 -1', 'move 2, move 1']], 0);
  assert(game.observed.includes('|-start|p1a: Primarina|Encore'));
  const [ours] = readOff(game);
  Object.assign(ours[1], { ability: 'Prankster', nature: 'Careful' });
  for (const guess of ['Protect', 'Aqua Jet']) {
    Object.assign(ours[0], { ability: 'Liquid Voice', nature: 'Modest', moves: ['Hyper Voice', guess] });
    ours[0].boxes.standIns = [guess];
    const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 14 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
