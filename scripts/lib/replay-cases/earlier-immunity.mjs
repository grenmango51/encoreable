import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A Ring Target lets the first move hit, but then its holder
  // can't knock the attacker out. Scrappy leaves room for both.
  const game = played('gen9nationaldex', [
    [{ species: 'Stoutland', nature: 'Adamant', happiness: 255, ability: 'Scrappy', item: 'Choice Band',
      moves: ['Return'], evs: { hp: 4, atk: 252, spe: 252 } }],
    [{ species: 'Marowak-Alola', ability: 'Rock Head', nature: 'Brave', item: 'Thick Club',
      moves: ['Low Kick'], evs: { hp: 252, atk: 252, spd: 4 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,1');
  const { built } = await searchReplay({ ...game, sets: readOff(game), battleDate: '2025-12-24',
    known: [false, false] }, null, { opening: 32, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
