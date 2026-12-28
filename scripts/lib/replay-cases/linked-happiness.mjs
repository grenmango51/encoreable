import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Weakening the first hit instead of fitting the recipient's bulk
  // leaves the second hit too strong. A genuinely weak first hit must
  // still be available after trying a change of spread.
  for (const happiness of [255, 80]) {
    const game = played('gen9nationaldex', [
      [{ species: 'Swampert', ability: 'Torrent', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Stealth Rock'] }],
      [{ species: 'Lopunny', item: 'Lopunnite', ability: 'Limber', nature: 'Jolly', evs: { atk: 252, spe: 252 },
        happiness, moves: ['Return', 'Drain Punch', 'Agility'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 3 mega'], ['move 1', 'move 1'], ['move 1', 'move 2']], 0, '1,2,3,1');
    const trial = await searchReplay({ ...game, sets: readOff(game), known: [false, false] }, null, { opening: 18, pause: true });
    assert(trial.built.report.complete, JSON.stringify(trial.built.report.diffs[0]));
  }
};
