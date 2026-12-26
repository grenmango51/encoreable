import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const play = hp => played('gen9doublesou', [
    [{ species: 'Cyclizar', gender: 'M', ability: 'Regenerator', moves: ['Shed Tail'], evs: { hp, spe: 4 }, ivs: { hp: hp ? 31 : 0 } },
      { species: 'Mew', ability: 'Synchronize', moves: ['Protect'] },
      { species: 'Kommo-o', gender: 'M', nature: 'Bold', ability: 'Bulletproof', moves: ['Body Press'], evs: { def: 252, hp: 4 } }],
    [{ species: 'Garchomp', gender: 'F', ability: 'Rough Skin', moves: ['Earthquake'], evs: { hp: 4 } },
      { species: 'Tornadus', ability: 'Prankster', moves: ['Protect'] }],
  ], ['team 123', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['switch 3, pass', '']], 0);
  const game = play(252), low = play(0);
  assert(low.observed.includes('|-end|p1a: Kommo-o|Substitute'));
  assert(game.observed.includes('|-activate|p1a: Kommo-o|move: Substitute|[damage]'));
  // Keep the recipient fixed to isolate the HP of the one that left.
  const result = await searchReplay({ ...low, sets: game.sets, known: [false, true],
    pin: { id: 'p1:2', evs: game.sets[0][2].evs }, maxTrials: 3 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
