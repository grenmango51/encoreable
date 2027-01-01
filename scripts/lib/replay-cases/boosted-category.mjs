import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // With the boost on entry, even the nature and all the investment
  // together leave the wrong attack ahead at the guessed IV.
  const play = atk => played('gen9doublesou', [
    [{ species: 'Malamar', ability: 'Contrary', nature: 'Modest', teraType: 'Stellar',
      moves: ['Tera Blast'], evs: { hp: 252, spa: 252 }, ivs: { atk } },
    { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Iron Bundle', ability: 'Quark Drive', item: 'Booster Energy',
      moves: ['Snowscape'], evs: { spa: 252, spe: 252 } },
    { species: 'Arcanine-Hisui', ability: 'Intimidate', moves: ['Will-O-Wisp'] }],
  ], ['team 12', 'team 12'], [['move 1 1 terastallize, move 1', 'move 1, move 1 1']], 0, '1,2,3,7');
  const game = play(0);
  const damage = g => g.observed.find(l => l.startsWith('|-damage|p2a: Iron Bundle|'));
  assert.notEqual(damage(game), damage(play(31)));
  Object.assign(game.sets[0][0], { nature: undefined, ivs: { atk: 31 }, evs: { atk: 252, hp: 252 } });
  const first = await searchReplay({ ...game, known: [false, true], budgetScale: 0.1 }, null, { opening: 1, pause: true });
  const { built, sets } = await first.more(() => true);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(sets[0][0].ivs.atk < 31);
};
