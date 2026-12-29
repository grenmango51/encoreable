import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const play = (iv, hp, channel = 1) => played('gen9ou', [
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    [{ species: 'Raging Bolt', ability: 'Protosynthesis', moves: ['Calm Mind'],
      ivs: { atk: iv, hp: iv }, evs: { hp, atk: 4 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], channel);
  const game = play(31, 252), other = play(20, 0);
  const ownMaximum = (iv, ev) => {
    const line = play(iv, ev, 2).observed.find(l => l.startsWith('|switch|p2a:'));
    return Number(line.split('|')[4].split('/')[1]);
  };
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  // The battle alone says nothing about Attack. Only the modern
  // validator can exclude the IV between the two replay witnesses.
  const observed = game.observed.filter(l => !l.startsWith('|t:|'));
  for (const battleDate of ['2026-03-08', '2024-01-03', null]) {
    const r = await inferSpreads({ ...game, battleDate, observed, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    const target = r.pokemon.find(p => p.id === 'p2:0');
    for (const { sets } of [game, other]) {
      const [set] = sets[1];
      assert(target.contains(set.evs, set.nature, set.ivs));
    }
    assert.equal(target.contains({ hp: 252 }, 'Serious', { atk: 21 }), battleDate !== '2026-03-08');
    if (battleDate === '2026-03-08') {
      // The starting HP range must agree with the two private displays
      // even though the opponent sees a full bar in both replays.
      assert.equal(target.initialStats?.hp?.min, ownMaximum(20, 0));
      assert.equal(target.initialStats.hp.max, ownMaximum(31, 252));
    }
  }
};
