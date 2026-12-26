import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both replacements are in one runSwitch action. The entry HP and
  // hazard damage match even with the entrants in the opposite order.
  const game = played('gen9nationaldex', [
    [{ species: 'Golisopod', ability: 'Emergency Exit', moves: ['Substitute'], nature: 'Jolly',
      ivs: { hp: 29 }, evs: { hp: 252, spe: 252 } },
    { species: 'Electrode', ability: 'Static', moves: ['Explosion'], nature: 'Adamant', evs: { atk: 252 } },
    { species: 'Gallade', ability: 'Sharpness', moves: ['Swords Dance'] }],
    [{ species: 'Smeargle', ability: 'Own Tempo', moves: ['Stealth Rock', 'Splash'], evs: { hp: 4 } },
    { species: 'Garchomp', ability: 'Rough Skin', moves: ['Swords Dance'], nature: 'Brave', ivs: { spe: 0 } }],
  ], ['team 123', 'team 12'], [['move 1', 'move 1'], ['switch 2', 'move 2'], ['move 1', 'move 2'],
    ['switch 2', 'switch 2'], ['switch 3', 'pass'], ['move 1', 'move 1']], 2, '1,2,3,2');
  const hidden = readOff(game)[0];
  for (const [i, set] of hidden.entries()) {
    const { moves, nature, ability, ivs } = game.sets[0][i];
    Object.assign(set, { moves, ivs, nature: i ? nature : '', ability, item: '' });
  }
  const { built, work } = await searchReplay({ ...game, sets: [hidden, game.sets[1]], known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 5);
};
