import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The two hits must fit a single maximum and defence. Either
  // display can be the first to disagree with the initial guess.
  for (const format of ['gen9championsdoublesou', 'gen9championsvgc2026regmd', 'gen9doublesou']) {
    const ev = format === 'gen9doublesou', stat = n => ev ? n * 8 : n;
    const bench = ['Venusaur Overgrow', 'Charizard Blaze', 'Garchomp Rough Skin', 'Arbok Intimidate']
      .map(text => text.split(/ (.*)/)).map(([species, ability]) => ({ species, ability, moves: ['Protect'], evs: { hp: stat(20) } }));
    const preview = format.includes('vgc') ? 'team 1234' : 'team 123456';
    for (const [seed, amount, defence] of [[40204, 16, 16], [40212, 8, 24]]) {
      const spa = stat(amount);
      const game = played(format, [
        [{ species: 'Slowbro', ability: 'Oblivious', nature: 'Modest', moves: ['Psychic'], evs: { hp: stat(30), spa } },
          { species: 'Gengar', ability: 'Cursed Body', nature: 'Timid', moves: ['Shadow Ball'], evs: { hp: stat(1), spa, spe: stat(30) } }, ...bench],
        [{ species: 'Corviknight', ability: 'Pressure', nature: 'Careful', moves: ['Iron Defense'],
          evs: { hp: stat(amount), spd: stat(defence), def: stat(1) } },
        { species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'], evs: { hp: stat(20) } }, ...bench],
      ], [preview, preview], [['move 1 1, move 1 1', 'move 1, move 1']], 0, '1,2,3,' + seed);
      assert.equal(game.observed.filter(l => l.startsWith('|-damage|p2a: Corviknight|')).length, 2);
      for (const set of game.sets.flat()) set.level = ev ? 100 : 50;
      for (const set of game.sets[0].slice(0, 2)) set.evs = { hp: stat(25), spa: stat(2), spe: stat(5) };
      game.sets[1][0].evs = { hp: stat(30), spd: stat(2) };
      const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 12 });
      assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    }
  }

  // The first attacker can have switched out before its hit lands.
  const game = played('gen9ou', [
    [{ species: 'Slowbro', ability: 'Regenerator', nature: 'Modest', moves: ['Surf', 'Future Sight'], evs: { hp: 252, spa: 132 } },
      { species: 'Gengar', ability: 'Cursed Body', nature: 'Timid', moves: ['Shadow Ball'], evs: { hp: 4, spa: 84, spe: 252 } }],
    [{ species: 'Dondozo', ability: 'Oblivious', nature: 'Careful', moves: ['Curse'],
      evs: { hp: 20, spd: 204, def: 4 }, ivs: { hp: 28 } }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['switch 2', 'move 1'], ['move 1', 'move 1']], 0, '1,2,3,7');
  for (const [side, team] of game.sets.entries()) for (const set of team) {
    set.level = 100;
    set.evs = { hp: 252, [side ? 'spd' : 'spa']: 4 };
    set.ivs = { ...set.ivs, hp: 31 };
  }
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 36 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
