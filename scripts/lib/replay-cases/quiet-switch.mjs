import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Silencing the entrant exposes a different wrong guess. Even at
  // its lowest Speed the scarf holder goes before the wounded partner.
  const game = played('gen9doublesou', [
    [{ species: 'Hippowdon', ability: 'Sand Stream', moves: ['Protect'] },
      { species: 'Incineroar', ability: 'Blaze', moves: ['Protect', 'Swords Dance'], nature: 'Jolly', evs: { spe: 252 } },
      { species: 'Sinistcha', ability: 'Heatproof', moves: ['Calm Mind'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
      { species: 'Krookodile', ability: 'Moxie', moves: ['Hone Claws'] }],
  ], ['team 123', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['switch 3, move 2', 'move 1, move 1']], 0);
  const sets = readOff(game);
  sets.forEach((team, s) => team.forEach((set, i) => Object.assign(set, game.sets[s][i])));
  sets[0][2].ability = 'Hospitality';
  Object.assign(sets[1][1], { item: 'Choice Scarf', evs: { spe: 252 }, nature: 'Jolly' });
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 7 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
