import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  // Five switches against a lone move, then a real race. Computing
  // all the unpaired Speed tables costs another 34k simulator events.
  const game = played('gen9ou', [
    [{ species: 'Dragapult', ability: 'Infiltrator', moves: ['Dragon Dance'] },
      { species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Bulk Up'], evs: { spe: 128 } }],
    [{ species: 'Dragonite', ability: 'Inner Focus', moves: ['Roost'], evs: { hp: 252, spe: 252, def: 4 } }],
  ], ['team 12', 'team 1'], [...Array.from({ length: 5 }, () => ['switch 2', 'move 1']), ['move 1', 'move 1']], 1);
  const hidden = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 });
  const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden.sets], known: [true, false] });
  assert(result.complete);
  const p = result.pokemon.find(p => p.id === 'p2:0');
  const real = game.sets[1][0];
  assert(p.contains(real.evs, real.nature, real.ivs || {}));
  assert(p.initialStats?.spe);
  assert(result.work.events < 185000, String(result.work.events));
};
