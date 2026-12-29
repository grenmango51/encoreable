import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // One hit drains Slaking, then everything left on the other two.
  // The last recovery needs both another maximum on Bellibolt and
  // a different Defence to leave enough HP after Earthquake. On one
  // roll it is Golduck's Defence, on another it is Blastoise's.
  const play = (channel, seed, hp, donor) => played('gen9doublesou', [
    [{ species: 'Slaking', ability: 'Truant', nature: 'Adamant', item: 'Choice Band',
      moves: ['Earthquake'], evs: { hp: 252, atk: 252 } },
    { species: 'Bellibolt', ability: 'Electromorphosis', item: 'Focus Sash', nature: 'Modest',
      teraType: 'Electric', moves: ['Parabolic Charge'], evs: { hp, spa: 252 } }],
    [{ species: 'Blastoise', ability: 'Torrent', nature: 'Timid',
      moves: ['Tail Whip'], evs: { hp: 252, spe: 252 } },
    { species: 'Golduck', ability: 'Cloud Nine', nature: 'Timid',
      moves: ['Amnesia'], evs: { hp: donor, spe: 252 } }],
  ], ['team 12', 'team 12'], [['move 1, move 1 terastallize', 'move 1, move 1']], channel, '1,2,3,' + seed);
  // From the other side the donors' exact HP are known. Their rolls
  // still have to fit the three gains on the unknown recipient.
  for (const [channel, seed, hp, donor, tries] of [
    [0, 2, 224, 252, 2], [2, 2, 224, 252, 2], [0, 12, 232, 252, 3],
    // The first hit can also fit with a lower Defence IV on Golduck.
    // The last drain needs both less HP and the higher Defence.
    [0, 44, 252, 152, 3],
    // Here the first drain already needs another roll and maximum.
    [0, 65, 252, 4, 4],
  ]) {
    const game = play(channel, seed, hp, donor);
    for (const set of game.sets.flat()) set.level = 100;
    const { built, work } = await searchReplay({ ...game, known: [false, channel === 2], maxTrials: 4 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert(work.rebuilds <= tries, String(work.rebuilds));
  }
};
