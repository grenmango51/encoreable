import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A guessed late move places the sleeper last and a guessed ability
  // otherwise puts it first. Its actual choice goes between two foes.
  const game = played('gen9doublesou', [
    [{ species: 'Cetitan', ability: 'Thick Fat', moves: ['Amnesia'], nature: 'Adamant' },
      { species: 'Ninetales-Alola', ability: 'Snow Warning', moves: ['Protect', 'Aurora Veil'], nature: 'Timid', evs: { spe: 252 } }],
    [{ species: 'Amoonguss', ability: 'Regenerator', moves: ['Spore', 'Growth'] },
      { species: 'Cloyster', ability: 'Skill Link', moves: ['Protect', 'Shell Smash'], evs: { spe: 252 }, nature: 'Jolly' }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1'], ['move 1, move 2', 'move 2, move 2']], 0, '1,2,3,7');
  assert(game.observed.includes('|cant|p1a: Cetitan|slp'));
  const [ours] = readOff(game);
  Object.assign(ours[0], { ability: 'Slush Rush', nature: 'Adamant', item: '', moves: ['Amnesia', 'Avalanche'] });
  ours[0].boxes.standIns = ['Avalanche'];
  Object.assign(ours[1], { ability: 'Snow Warning', nature: 'Timid', evs: { spe: 252 } });
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
