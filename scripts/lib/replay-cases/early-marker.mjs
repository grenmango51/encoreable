import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A faster Pokémon that never gets its second turn first reports
  // confusion in a trial with the wrong priority.
  const game = played('gen9ou', [
    [{ species: 'Gengar', ability: 'Cursed Body', item: 'Air Balloon', moves: ['Nasty Plot', 'Trick Room'] }],
    [{ species: 'Spiritomb', ability: 'Pressure', moves: ['Confuse Ray', 'Shadow Ball'], item: 'Life Orb', evs: { spa: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0);
  assert(game.observed.includes('|faint|p1a: Gengar'));
  const [[ghost]] = readOff(game);
  ghost.moves = ['Nasty Plot', 'Protect'];
  ghost.boxes.standIns = ['Protect'];
  Object.assign(ghost, { nature: 'Serious', evs: game.sets[0][0].evs });
  const result = await searchReplay({ ...game, sets: [[ghost], game.sets[1]], known: [false, true], maxTrials: 5 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
