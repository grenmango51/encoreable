import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Regice', ability: 'Clear Body', nature: 'Calm', evs: { hp: 44, spa: 168, spd: 212 }, moves: ['Flash Cannon', 'Amnesia'] }],
    [{ species: 'Comfey', ability: 'Triage', nature: 'Calm', item: 'Leftovers', moves: ['Leech Seed'] },
      { species: 'Cinderace', ability: 'Blaze', nature: 'Adamant', evs: { hp: 216 }, moves: ['Pyro Ball'] }],
  ], ['team 1', 'team 12'], [['move 2', 'move 1'], ['move 1', 'switch 2']], 0, '1,2,3,5');
  assert(game.observed.includes('|-heal|p2a: Cinderace|97/100|[silent]'));
  const sets = [game.sets[0], readOff(game)[1]];
  const { built } = await searchReplay({ ...game, battleDate: '2026-03-01', sets, known: [true, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
