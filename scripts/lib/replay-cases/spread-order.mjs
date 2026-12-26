import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Cresselia moves before its ally but still takes the spread hit.
  // Restoring its item alone reverses the order on the previous turn.
  const game = played('gen9doublesou', [
    [{ species: 'Cresselia', level: 80, ability: 'Levitate', item: 'Iron Ball', moves: ['Calm Mind'] },
      { species: 'Snorlax', ability: 'Thick Fat', moves: ['Belly Drum', 'Earthquake'],
        evs: { hp: 196, atk: 252, spe: 4 }, ivs: { spe: 0 } }],
    [{ species: 'Dondozo', level: 10, ability: 'Unaware', moves: ['Curse'] },
      { species: 'Slowbro', level: 10, ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 1, move 2', 'move 1, move 1']], 0);
  const [target, ally] = game.sets[0];
  Object.assign(target, { item: '', boxes: { item: 'assumed' } });
  delete ally.ivs;
  const { built, work } = await searchReplay({ ...game, known: [false, true], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
