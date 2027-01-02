import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Azumarill', ability: 'Huge Power', nature: 'Adamant', evs: { hp: 252, atk: 252 },
      moves: ['Tail Whip', 'Knock Off', 'Play Rough', 'Ice Beam'] }],
    [{ species: 'Hydreigon', ability: 'Levitate', nature: 'Timid', item: 'Fightinium Z', evs: { spa: 252, spe: 252 },
      moves: ['Nasty Plot', 'Dark Pulse', 'Focus Blast'] },
      { species: 'Ogerpon-Wellspring', ability: 'Water Absorb', item: 'Wellspring Mask', nature: 'Jolly',
        evs: { atk: 252, spe: 252 }, moves: ['Swords Dance', 'Horn Leech'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 2'], ['move 3', 'move 3 zmove'],
    ['', 'switch 2'], ['move 3', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,18');
  // Focus Blast can match 45% on Azumarill but one trial gives
  // Ogerpon only 50%. Refit the earlier hit with its physical base.
  assert(game.observed.includes('|-heal|p2a: Ogerpon|51/100|[from] drain|[of] p1a: Azumarill'));
  const sets = readOff(game), attacker = sets[1][0];
  Object.assign(sets[0][0], { item: '', ability: 'Huge Power', nature: 'Adamant' });
  attacker.moves = ['Dark Pulse', 'Superpower'];
  attacker.boxes.standIns = ['Superpower'];
  const { built } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 10, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
