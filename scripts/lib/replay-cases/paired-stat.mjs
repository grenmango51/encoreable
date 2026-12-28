import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Iron Hands', ability: 'Quark Drive', item: 'Booster Energy', evs: { spd: 252 }, nature: 'Careful', moves: ['Detect'] },
      { species: 'Murkrow', ability: 'Prankster', evs: { def: 252 }, moves: ['Tailwind'] }],
    [{ species: 'Incineroar', ability: 'Intimidate', evs: { spe: 252 }, moves: ['Protect'] },
      { species: 'Porygon2', ability: 'Download', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|-boost|p2b: Porygon2|spa|1'));
  assert(game.observed.includes('|-start|p1a: Iron Hands|quarkdrivespd'));
  const [ours] = readOff(game);
  // Raising just the announced stat changes what Download announces.
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 16 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
