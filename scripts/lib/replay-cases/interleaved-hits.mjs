import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The target of the intervening hit is also the second attacker.
  // Its spread must fit both hits without spoiling the first attack.
  for (const format of ['gen9doublesou', 'gen9championsdoublesou', 'gen9championsvgc2026regmd']) {
    const ev = format === 'gen9doublesou', stat = n => ev ? n * 8 : n;
    const bench = ['Venusaur Overgrow', 'Charizard Blaze', 'Garchomp Rough Skin', 'Arbok Intimidate']
      .map(text => text.split(/ (.*)/)).map(([species, ability]) => ({ species, ability, moves: ['Protect'], evs: { hp: stat(20) } }));
    const preview = format.includes('vgc') ? 'team 1234' : 'team 123456';
    const examples = [[60421, 29, 3, 27], [60428, 18, 14, 10]];
    // From the attackers' screen, the known team is hit first. The
    // subsequent recovery distinguishes maxima that fit both losses.
    if (ev) examples.push([60470, 12, 20, 8, 1]);
    if (format.includes('vgc')) examples.push([60466, 14, 18, 7, 1]);
    for (const [seed, hp, spd, spa, channel = 0] of examples) {
      const game = played(format, [
        [{ species: 'Slowbro', gender: 'M', ability: 'Oblivious', nature: 'Modest', moves: ['Psychic'],
          evs: { hp: stat(30), spa: stat(spa) } },
        { species: 'Gengar', gender: 'M', ability: 'Cursed Body', nature: 'Timid', moves: ['Shadow Ball'],
          evs: { hp: stat(1), spa: stat(spa), spe: stat(30) } }, ...bench],
        [{ species: 'Corviknight', gender: 'F', ability: 'Pressure', nature: 'Careful', item: channel ? 'Leftovers' : '', moves: ['Iron Defense'],
          evs: { hp: stat(hp), spd: stat(spd), def: stat(1) } },
        { species: 'Scizor', gender: 'F', ability: 'Technician', moves: [channel ? 'Bullet Punch' : 'X-Scissor'], evs: { hp: stat(22) } }, ...bench],
      ], [preview, preview], [['move 1 1, move 1 1', 'move 1, move 1 1']], channel, '1,2,3,' + seed);
      assert.deepEqual(game.observed.filter(l => l.startsWith('|-damage|')).map(l => l.split('|')[2]),
        channel ? ['p1a: Slowbro', 'p2a: Corviknight', 'p2a: Corviknight'] : ['p2a: Corviknight', 'p1a: Slowbro', 'p2a: Corviknight']);
      for (const set of game.sets.flat()) set.level = ev ? 100 : 50;
      if (channel) {
        assert(game.observed.some(l => l.startsWith('|-heal|p2a: Corviknight|')));
      } else {
        for (const set of game.sets[0].slice(0, 2)) set.evs = { hp: stat(25), spa: stat(2), spe: stat(5) };
      }
      game.sets[1][0].evs = { hp: stat(30), spd: stat(2) };
      const { built } = await searchReplay({ ...game, known: [!!channel, false], maxTrials: 12 });
      assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    }
  }
};
