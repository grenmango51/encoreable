import assert from 'node:assert/strict';

// Late in a game the search fits the investments together. Moving
// Tauros's HP investment drops the EV that confirms its level.
export default async ({ played, readOff, searchReplay }) => {
  const wait = ['move 2', 'move 1'];
  const game = played('gen3ou', [
    [{ species: 'Tauros', ability: 'Intimidate', nature: 'Adamant', level: 50, evs: { hp: 1, atk: 252 }, moves: ['Double-Edge', 'Rest'] }],
    [{ species: 'Porygon2', ability: 'Trace', nature: 'Bold', level: 50, evs: { hp: 253, def: 200 }, moves: ['Recover'] }],
  ], wait, [...Array(14).fill(wait), ['move 1', 'move 1']], 0);
  const sets = readOff(game);
  sets[0][0].nature = 'Adamant';
  sets[1] = game.sets[1];
  const { built } = await searchReplay({ ...game, battleDate: '2026-12-19', sets, known: [false, true] },
    null, { pause: true, opening: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
