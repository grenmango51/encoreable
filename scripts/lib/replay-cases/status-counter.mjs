import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  const play = (hp, gap = false) => played('gen9ou', [
    [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Toxic', 'Haze'] }],
    [{ species: 'Great Tusk', ability: 'Protosynthesis', item: 'Booster Energy', moves: ['Bulk Up'], evs: { hp } },
      { species: 'Dragonite', ability: 'Multiscale', moves: ['Dragon Dance'] }],
  ], ['team 1', 'team 12'], [
    ['move 1', 'move 1'], ['move 2', gap ? 'switch 2' : 'move 1'], ['move 2', gap ? 'switch 2' : 'move 1'],
  ], 1);
  const read = async game => {
    const hidden = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 });
    const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden.sets], known: [true, false], maxTrials: 120 });
    assert(result.complete);
    const p = result.pokemon.find(p => p.id === 'p2:0');
    const real = game.sets[1][0];
    assert(p.contains(real.evs, real.nature, real.ivs));
    return { p, hits: result.events.filter(e => e.residual === '-damage') };
  };
  const game = play(252);
  const { p, hits } = await read(game);
  assert(hits.length >= 2 && hits.at(-1).turn === 3);
  assert(p.initialStats.hp.count < 64);
  const visible = game => game.observed.filter(l => !l.startsWith('|t:|'));
  const other = play(248);
  assert.deepEqual(visible(game), visible(other));
  const alternative = other.sets[1][0];
  assert(p.contains(alternative.evs, alternative.nature, alternative.ivs));

  // Do not assume the previous counter after an intervening switch.
  const interrupted = await read(play(252, true));
  assert.deepEqual(interrupted.hits.map(e => e.turn), [1]);
};
