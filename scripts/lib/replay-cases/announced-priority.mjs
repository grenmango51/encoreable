import assert from '../soft-assert.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  const race = (spe, item = 'Choice Scarf', seed) => played('gen9ou', [
    [{ species: 'Dragapult', ability: 'Infiltrator', moves: ['Dragon Dance'], evs: { spe: 252 } }],
    [{ species: 'Dragonite', ability: 'Inner Focus', moves: ['Dragon Dance'], evs: { hp: 4, spe }, nature: 'Jolly', item }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, seed);
  const original = race(252);
  const read = async game => {
    const hidden = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 });
    const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden.sets], known: [true, false], maxTrials: 100 });
    assert(result.complete);
    const p = result.pokemon.find(p => p.id === 'p2:0');
    const real = game.sets[1][0];
    assert(p.contains(real.evs, real.nature, real.ivs || {}));
    // The item did not print. Only one can reach the displayed order.
    if (game === original) assert.deepEqual(result.equipment.get('p2:0').items, ['Choice Scarf']);
    return p;
  };
  const p = await read(original);
  assert(p.stats.spe.min > 0);
  const alt = race(240);
  const visible = g => g.observed.filter(l => !l.startsWith('|t:|'));
  assert.deepEqual(visible(alt), visible(original));
  const other = alt.sets[1][0];
  assert(p.contains(other.evs, other.nature, other.ivs || {}));

  const proc = race(0, 'Quick Claw', '1,2,3,1');
  assert(proc.observed.some(l => l.startsWith('|-activate|p2a:')));
  assert.equal((await read(proc)).stats.spe.min, 0);
};
