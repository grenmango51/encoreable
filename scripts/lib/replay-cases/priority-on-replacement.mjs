import assert from 'node:assert/strict';

export default async helpers => {
  await replaced(helpers);
  await replacing(helpers);
};

async function replaced({ played, readOff, searchReplay }) {
  const game = played('gen9nationaldex', [
    [{ species: 'Sableye', ability: 'Prankster', moves: ['Calm Mind', 'Encore'], nature: 'Timid', evs: { spe: 252 } }],
    [{ species: 'Klefki', ability: 'Prankster', moves: ['Thunder Wave', 'Foul Play'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0);
  const sets = readOff(game);
  Object.assign(sets[1][0], { moves: ['Thunder Wave', 'Reflect', 'Light Screen', 'Spikes'] });
  sets[1][0].boxes.standIns = ['Spikes'];
  // Its ability worked on the first attempt. The replacement kept
  // the priority of a hidden choice on the second.
  assert(game.observed.includes('|-immune|p1a: Sableye'));
  assert(game.observed.includes('|-status|p1a: Sableye|par'));
  const result = await searchReplay({ ...game, sets: [game.sets[0], sets[1]], known: [true, false], maxTrials: 8 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
}

async function replacing({ played, readOff, searchReplay }) {
  // Losing priority to reach this target puts its apparent move
  // first until the trial changes the choice it replaced.
  const game = played('gen9nationaldex', [
    [{ species: 'Liepard', ability: 'Limber', moves: ['Encore'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }],
    [{ species: 'Grimmsnarl', ability: 'Prankster', moves: ['Reflect', 'Dark Pulse'] }],
  ], ['team 21', 'team 1'], [['switch 2', 'move 1'], ['move 1', 'move 2']], 0);
  const sets = readOff(game);
  Object.assign(sets[0][0], { ability: 'Prankster' });
  Object.assign(sets[1][0], { moves: ['Reflect', 'Taunt'] });
  sets[1][0].boxes.standIns = ['Taunt'];
  const result = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 12 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
}
