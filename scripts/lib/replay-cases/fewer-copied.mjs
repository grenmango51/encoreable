// One that copied somebody with fewer moves than it knows still knows all of its own in a battle that is opened again.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reopened } from '../reconstruct.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default ({ played }) => {
  const { formatid, sets } = played('gen9ou', [
    [{ species: 'Mew', ability: 'Synchronize', evs: { spe: 252 }, moves: ['Transform', 'Psychic', 'Calm Mind', 'Taunt'] }, { species: 'Umbreon', ability: 'Inner Focus', moves: ['Wish'] }],
    [{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Curse'] }],
  ], ['team 12', 'team 1'], [], 0);
  const [a, b] = sets.map(team => Teams.pack(team)), battle = new Battle({ formatid, seed: '1,2,3,4', p1: { name: 'A', team: a }, p2: { name: 'B', team: b } });
  battle.makeChoices('team 12', 'team 1');
  battle.makeChoices('move 1', 'move 1');
  const saved = battle.toJSON(), before = JSON.stringify(saved), again = reopened(saved), known = mon => [mon.moveSlots, mon.baseMoveSlots].map(slots => slots.map(x => `${x.id} ${x.pp}`));
  assert.deepEqual(known(battle.p1.active[0]).map(slots => slots.length), [1, 4]);
  assert.deepEqual(known(again.p1.active[0]), known(battle.p1.active[0]));
  assert.equal(JSON.stringify(saved), before);
  for (const one of [battle, again]) for (const both of [['switch 2', 'move 1'], ['switch 2', 'move 1'], ['move 2', 'move 1']]) one.makeChoices(...both);
  assert.deepEqual(known(again.p1.active[0]), known(battle.p1.active[0]));
  assert.deepEqual(again.log.slice(-8), battle.log.slice(-8));
};
