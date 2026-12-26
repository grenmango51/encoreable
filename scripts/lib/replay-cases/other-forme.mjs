import assert from '../soft-assert.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  // The Mega Evolution and the target share a nickname but not an HP bar.
  const attack = { name: 'Ace', species: 'Scizor', ability: 'Technician', item: 'Scizorite', moves: ['Bullet Punch'] };
  const defend = { name: 'Ace', species: 'Great Tusk', ability: 'Protosynthesis', item: 'Booster Energy',
    moves: ['Bulk Up'], nature: 'Impish', evs: { hp: 252, def: 252 } };
  const play = (user, target, choices) => played('gen9nationaldex', [[user], [target]], ['team 1', 'team 1'], [choices], 1);
  const read = async game => {
    const hidden = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 }).sets;
    const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    const p = result.pokemon.find(p => p.id === 'p2:0');
    const real = game.sets[1][0];
    assert(p.contains(real.evs, real.nature, real.ivs));
    return { p, hits: result.events.filter(e => e.damage) };
  };
  const choices = ['move 1 mega', 'move 1'];
  const game = play(attack, defend, choices);
  const { p, hits } = await read(game);
  assert.equal(hits.length, 1);
  assert(p.spreads < p.from && p.initialStats.def);
  // A different spread produces the very same display.
  const other = play(attack, { ...defend, evs: { hp: 248, def: 252 } }, choices);
  const visible = game => game.observed.filter(l => !l.startsWith('|t:|'));
  assert.deepEqual(visible(other), visible(game));
  const alternative = other.sets[1][0];
  assert(p.contains(alternative.evs, alternative.nature, alternative.ivs));

  // If the target itself changes forme its initial defence cannot be used.
  const changed = await read(play({ ...defend, moves: ['Earthquake'] }, attack, ['move 1', 'move 1 mega']));
  assert(!changed.hits.some(e => e.what.includes('Earthquake')));
};
