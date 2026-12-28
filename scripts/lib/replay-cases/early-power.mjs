import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A lower friendship alone fits Return. Under that guess the same
  // Attack cannot also reproduce Aqua Jet on the following turn.
  const game = played('gen9championsnationaldex', [
    [{ species: 'Floette-Eternal', ability: 'Flower Veil', moves: ['Calm Mind'], evs: { hp: 1 } },
      { species: 'Solgaleo', ability: 'Full Metal Body', nature: 'Calm', evs: { hp: 1, def: 16 },
        moves: ['Calm Mind', 'Morning Sun'] }],
    [{ species: 'Feraligatr', ability: 'Sheer Force', nature: 'Naive', evs: { atk: 12, spe: 21 },
      moves: ['Return', 'Aqua Jet'], item: 'Feraligite' }],
  ], ['team 12', 'team 1'], [['switch 2', 'move 1 mega'], ['move 2', 'move 2']], 1, '1,2,3,122');
  const [, foes] = readOff(game);
  const result = await searchReplay({ ...game, sets: [game.sets[0], foes], known: [true, false],
    battleDate: '2026-12-10', maxTrials: 30 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
