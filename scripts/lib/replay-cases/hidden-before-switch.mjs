import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A faster Smeargle must be replaced first. At that Speed the
  // guessed move also runs before the hit that knocked it out.
  const game = played('gen9doublesou', [
    [{ species: 'Torkoal', ability: 'Drought', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Eruption'] },
     { species: 'Chansey', ability: 'Natural Cure', moves: ['Protect'] }],
    [{ species: 'Cutiefly', ability: 'Shield Dust', moves: ['Calm Mind'] },
     { species: 'Smeargle', ability: 'Own Tempo', moves: ['Roar'], evs: { spe: 252 } },
     { species: 'Raichu', ability: 'Static', moves: ['Protect'] },
     { species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] }],
  ], ['team 12', 'team 1234'], [['move 1, move 1', 'move 1, move 1 1'], ['pass, pass', 'switch 3, switch 4']], 0);
  assert(game.observed.some(l => l.startsWith('|switch|p2b: Slowbro|')));
  assert(!game.observed.some(l => l.startsWith('|move|p2b: Smeargle|')));
  const sets = readOff(game);
  sets.forEach((team, s) => team.forEach((x, i) => Object.assign(x, game.sets[s][i])));
  const user = sets[1][1];
  user.moves = user.boxes.standIns = ['Spore'];
  user.evs = { spe: 0 };
  user.ivs = { spe: 0 };
  user.nature = 'Brave';
  const { built } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
