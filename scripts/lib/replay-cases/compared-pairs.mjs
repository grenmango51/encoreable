import assert from 'node:assert/strict';
import { evidencePass } from '../inference/evidence.mjs';
import { freshKnowledge, keyOf, pairName, pinKnowledge, SPAN } from '../inference/knowledge.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, bench, spare }) => {
  const read = async (actor, target, prepare) => {
    const game = played('gen9championsou', [[actor, ...bench, spare], [target, ...bench, spare]],
      ['team 123456', 'team 123456'], [['move 1', 'move 1']], 0);
    const knowledge = new Map(game.sets.flatMap((team, s) => team.map((set, i) =>
      [`p${s + 1}:${i}`, freshKnowledge(set, i !== 0)])));
    prepare(knowledge.get('p1:0'), knowledge.get('p2:0'));
    const observed = battleLines(game.observed);
    assert(!observed.some(l => l.startsWith('|-damage|')));
    const pass = await evidencePass({ ...game, observed, knowledge, cache: new Map() });
    assert.equal(pass.cutoff, null);
    return pass.recs.filter(r => r.id.endsWith(':0'));
  };

  // Each attack has eight values, but only eight pairs are possible.
  // Crossing 64 pairs with all defences would exceed the comparison
  // limit. Protect leaves only the animation to tell them apart.
  const attacks = pairName('atk', 'spa');
  const [user, foe] = await read(
    { species: 'Slowbro-Galar', ability: 'Own Tempo', moves: ['Shell Side Arm'], evs: { spa: 32 } },
    { species: 'Snorlax', ability: 'Gluttony', moves: ['Protect'], evs: { def: 23, spd: 2 } },
    kn => {
      pinKnowledge(kn, { spa: 32 });
      const tied = kn.ties[attacks] = new Uint8Array(SPAN * SPAN);
      for (const x of [0, 1, 2, 3, 4, 5, 6, 32]) {
        kn.dom.atk[x] = kn.dom.spa[32 - x] = 1;
        tied[x * SPAN + 32 - x] = 1;
      }
    });
  assert(user.ties[attacks][32]);
  assert(!user.ties[attacks][32 * SPAN]);
  assert(foe.keys.includes(keyOf(0, 23, 2)));
  assert(!foe.keys.includes(keyOf(0, 0, 32)));

  // An entry announcement asks the same question about two defences.
  const [, target] = await read(
    { species: 'Porygon-Z', ability: 'Download', moves: ['Agility'], evs: { hp: 32 } },
    { species: 'Pelipper', ability: 'Drizzle', moves: ['Tailwind'], evs: { hp: 2, spd: 32, spe: 32 } },
    (_, kn) => {
      pinKnowledge(kn, { hp: 2, spd: 32, spe: 32 });
      kn.keys[keyOf(2, 32, 0)] = 1;
    });
  assert.deepEqual([...target.keys], [keyOf(2, 0, 32)]);
};
