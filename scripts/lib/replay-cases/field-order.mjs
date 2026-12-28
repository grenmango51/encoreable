import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Ambipom', ability: 'Technician', moves: ['Fake Out'] },
     { species: 'Zebstrika', ability: 'Sap Sipper', nature: 'Timid', moves: ['Agility'], evs: { spe: 252 } }],
    [{ species: 'Scovillain', ability: 'Chlorophyll', item: 'Air Balloon', moves: ['Fire Blast', 'Grassy Glide', 'Protect', 'Leech Seed'] },
     { species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Grassy Glide'], evs: { spe: 252 } }],
  ],
  ['team 12', 'team 12'], [['move 1 1, move 1', 'move 2 2, move 1 2']], 0);
  // The missing choice has the same listed priority as the guess,
  // but its own callback changes where the flinch is announced.
  const [, team] = readOff(game);
  team.forEach((s, i) => Object.assign(s, game.sets[1][i]));
  team[0].moves = ['Fire Blast', 'Protect', 'Leech Seed'];
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], team], known: [true, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
