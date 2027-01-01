import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The first hit can match with the wrong item. The extra residual
  // gives it away, but removing it also changes the hit.
  const game = played('gen9ou', [
    [{ species: 'Great Tusk', item: 'Booster Energy', ability: 'Protosynthesis', moves: ['Knock Off'], evs: { hp: 252, atk: 252 } }],
    [{ species: 'Jumpluff', ability: 'Chlorophyll', moves: ['Swords Dance'], evs: { hp: 252, def: 20 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const [, theirs] = readOff(game);
  Object.assign(theirs[0], game.sets[1][0], { item: 'Sticky Barb', nature: 'Bold', evs: { hp: 252, def: 252 } });
  const result = await searchReplay({ ...game, sets: [game.sets[0], theirs], known: [true, false], maxTrials: 5 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));

  // A pivot with an empty slot takes the item the opponent needs to
  // exchange. Its usual item announces itself before either move.
  const exchange = played('gen9ou@@@+pokemon:roaringmoon', [
    [{ species: 'Roaring Moon', ability: 'Protosynthesis', item: 'Heavy-Duty Boots', moves: ['U-turn'], evs: { hp: 4, atk: 252, spe: 252 } },
      { species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', moves: ['Calm Mind'] }],
    [{ species: 'Clefable', ability: 'Magic Guard', item: 'Sticky Barb', moves: ['Trick'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', '']], 0);
  const [ours] = readOff(exchange);
  Object.assign(ours[0], exchange.sets[0][0], { item: '' });
  ours[1] = exchange.sets[0][1];
  const retry = await searchReplay({ ...exchange, sets: [ours, exchange.sets[1]], battleDate: '2026-03-23',
    known: [false, true], maxTrials: 4 });
  assert(retry.built.report.complete, JSON.stringify(retry.built.report.diffs[0]));
};
