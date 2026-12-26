import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay, bench }) => {
  // Before Farigiraf can move, it is knocked out. The only two slow
  // moves in its guessed set are both sealed by the other side.
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Indeedee-F', ability: 'Psychic Surge', evs: { hp: 32 }, moves: ['Imprison', 'Trick Room', 'Psychic', 'Follow Me'] },
      { species: 'Sneasler', ability: 'Unburden', evs: { atk: 32, spe: 32 }, moves: ['Swords Dance', 'Close Combat'] }, ...bench],
    [{ species: 'Farigiraf', ability: 'Armor Tail', evs: { hp: 32 }, moves: ['Trick Room', 'Hyper Voice', 'Protect'] },
      { species: 'Primarina', ability: 'Liquid Voice', evs: { hp: 32 }, moves: ['Calm Mind', 'Protect'] }, ...bench],
  ], ['team 1234', 'team 1234'], [
    ['move 1, move 1', 'move 1, move 1'], ['move 4, move 2 +1', 'move 3, move 1'],
    ['move 4, move 2 +1', 'move 2, move 2'], ['pass, pass', 'switch 3, pass'],
  ], 1);
  assert(game.observed.includes('|faint|p2a: Farigiraf'));
  const hidden = readOff(game)[1];
  for (const [i, set] of hidden.entries()) {
    const { ability, nature, evs, moves } = game.sets[1][i];
    Object.assign(set, { ability, nature, evs, moves });
    set.boxes.standIns = [];
  }
  hidden[0].boxes.standIns = ['Psychic', 'Helping Hand'];
  hidden[0].moves = ['Trick Room', 'Protect', ...hidden[0].boxes.standIns];
  const { built, work } = await searchReplay({ ...game, sets: [game.sets[0], hidden], known: [true, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
