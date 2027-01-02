import assert from 'node:assert/strict';

// An Encore hides what its target had chosen, and at whom. The same move used again goes there.
export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Oranguru', ability: 'Telepathy', evs: { hp: 252, spe: 252 }, moves: ['Encore', 'Instruct', 'Protect'] },
      { species: 'Blastoise', ability: 'Torrent', evs: { hp: 252, def: 252 }, moves: ['Protect', 'Withdraw'] }],
    [{ species: 'Ursaluna', ability: 'Guts', evs: { hp: 252 }, moves: ['Headlong Rush', 'Facade'] },
      { species: 'Clefable', ability: 'Unaware', moves: ['Calm Mind', 'Protect'] }],
  ], ['team 12', 'team 12'], [
    ['move 3, move 2', 'move 1 2, move 1'],
    ['move 1 1, move 2', 'move 2 1, move 1'],
    ['move 2 1, move 2', 'move 1 1, move 1'],
  ], 0, 'sodium,00000000000000000000000000000001');
  assert.deepEqual(game.observed.filter(line => line.startsWith('|move|p2a: Ursaluna|')).map(line => line.split('|')[4]),
    ['p1b: Blastoise', 'p1b: Blastoise', 'p1a: Oranguru', 'p1a: Oranguru']);
  const { built } = await searchReplay({ ...game, known: [true, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
