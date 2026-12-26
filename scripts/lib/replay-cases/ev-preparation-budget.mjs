import assert from '../soft-assert.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The first hit asks about more equipment assignments than can be
  // completed. A different attacker still has a useful hit later.
  const play = ability => played('gen9ou', [
    [{ species: 'Walking Wake', ability: 'Protosynthesis', moves: ['Agility'], item: 'Loaded Dice' }],
    [{ species: 'Lokix', ability, moves: ['Knock Off'] },
      { species: 'Latios', ability: 'Levitate', moves: ['Aura Sphere'], item: 'Choice Specs',
        nature: 'Modest', evs: { spa: 252 } }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 1']], 1);
  const game = play('Tinted Lens');
  assert(verifiedReplay(game.observed, play('Swarm').observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed', ability: 'assumed' } }));
  const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(result.complete && !result.warnings.length);
  assert(result.census.counts['EV preparations over the branch budget before a batch']);
  assert(result.equipment.get('p2:0').abilities.includes('Swarm'));
  assert(result.events.some(e => e.damage && e.turn === 3));
  const later = result.pokemon.find(p => p.id === 'p2:1');
  const actual = game.sets[1][1];
  assert(later.contains(actual.evs, actual.nature, actual.ivs));
  assert(!later.contains({ spe: 252 }, 'Adamant', { spa: 0 }));
};
