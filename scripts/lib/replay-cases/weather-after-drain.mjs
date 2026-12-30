import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A guessed item fits the drain to 56% but leaves one point too
  // much after the weather. Both the earlier hit and the drain change.
  const game = played('gen9ou', [
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Protect'] },
      { species: 'Excadrill', nature: 'Lonely', ability: 'Sand Rush', moves: ['Swords Dance', 'Iron Head'],
        evs: { hp: 8, atk: 192, spe: 252 }, ivs: { def: 0 } }],
    [{ species: 'Rillaboom', nature: 'Lonely', ability: 'Grassy Surge', moves: ['Growth', 'Drain Punch'],
      evs: { hp: 32, atk: 220, def: 20, spe: 236 } }],
  ], ['team 12', 'team 1'], [['switch 2', 'move 1'], ['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,12');
  const sets = readOff(game);
  Object.assign(sets[1][0], { item: 'Big Root', ivs: { def: 18 }, nature: 'Brave' });
  Object.assign(sets[0][1], { item: 'Ability Shield', nature: 'Adamant', ivs: { hp: 0, def: 0 } });
  const result = await searchReplay({ ...game, battleDate: '2025-11-02', sets, known: [false, false] },
    null, { opening: 5, pause: true });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
