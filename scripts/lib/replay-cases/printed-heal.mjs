import assert from 'node:assert/strict';
import { battleLines } from '../protocol.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';

export default async function ({ played }) {
  // The energy activation happens first. Older logs print the heal
  // before it, then the next burn exposes a heal counted twice.
  const play = hp => played('gen9doublesou@@@delayedenergymod', [
    [{ species: 'Slowking', ability: 'Regenerator', item: 'Flame Orb', evs: { hp }, moves: ['Substitute', 'Surf', 'Protect'] },
      { species: 'Vulpix', ability: 'Flash Fire', moves: ['Tail Whip'], level: 5 },
      { species: 'Sinistcha', ability: 'Hospitality', moves: ['Protect'] }],
    [{ species: 'Vaporeon', ability: 'Water Absorb', moves: ['Growl'] },
      { species: 'Charmander', ability: 'Blaze', moves: ['Growl'], level: 5 },
      { species: 'Iron Hands', ability: 'Quark Drive', moves: ['Protect'], item: 'Booster Energy', evs: { spe: 252 }, nature: 'Jolly' }],
  ], ['team 123', 'team 123'], [['move 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 1, move 1'],
    ['pass, switch 3', 'pass, switch 3'], ['move 3, move 1', 'move 1, move 1']], 0);
  const game = play(252), other = play(240);
  const heal = game.observed.findIndex(l => l.includes('ability: Hospitality'));
  assert(heal > 0 && game.observed[heal + 1].includes('Booster Energy'));
  const r = await inferSpreads({ ...game, known: [false, false] });
  assert(r.complete);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(battleLines(other.observed), battleLines(game.observed));
  for (const { sets: [[set]] } of [game, other]) {
    assert(acceptsEVs(r.knowledge.get('p1:0'), set.evs, set.nature, set.ivs || {}));
  }
}
