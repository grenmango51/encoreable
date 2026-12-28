import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Quiet fits the order. The physical hit needs a different nature
  // that still leaves its user moving second.
  const game = played('gen9ou@@@+move:terablast', [
    [{ species: 'Farigiraf', ability: 'Armor Tail', item: 'Life Orb', nature: 'Brave',
      teraType: 'Fighting', evs: { hp: 252, atk: 252 }, moves: ['Tera Blast'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', nature: 'Calm',
      evs: { hp: 252, spd: 252 }, moves: ['Seismic Toss'] }],
  ], ['team 1', 'team 1'], [['move 1 terastallize', 'move 1']], 0);
  const { built } = await searchReplay({ ...game, sets: readOff(game), known: [false, false] }, null, { opening: 40, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
