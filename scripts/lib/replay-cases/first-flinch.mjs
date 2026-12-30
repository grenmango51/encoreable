import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The second attacker has already shown its item. The first
  // can still have caused the flinch, two hits before the action.
  const game = played('gen9doublesou', [
    [{ species: 'Primeape', ability: 'Vital Spirit', item: "King's Rock", moves: ['Seismic Toss'] },
      { species: 'Hariyama', ability: 'Guts', item: 'Air Balloon', moves: ['Seismic Toss'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
      { species: 'Torkoal', ability: 'White Smoke', moves: ['Curse'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1 1', 'move 1, move 1']], 0, '1,2,3,13');
  assert(game.observed.includes('|cant|p2a: Slowbro|flinch'));
  const sets = [readOff(game)[0], game.sets[1]];
  sets[0][0].item = '';
  const { built, work } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));

  // The target may also need to lose the item that suppressed
  // the secondary. Neither change on its own restores the flinch.
  const hidden = readOff(game);
  hidden.forEach((team, side) => team.forEach((set, i) => Object.assign(set, game.sets[side][i])));
  hidden[0][0].item = '';
  hidden[1][0].item = 'Covert Cloak';
  const again = await searchReplay({ ...game, sets: hidden, known: [false, false], maxTrials: 16 });
  assert(again.built.report.complete, JSON.stringify(again.built.report.diffs[0]));
};
