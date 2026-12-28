import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { evidencePass } from '../inference/evidence.mjs';
import { containsSpread, freshKnowledge, intersectKnowledge, spreadsLeft, tighten } from '../inference/knowledge.mjs';
import { battleLines } from '../protocol.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, bench, spare }) => {
  const formatid = 'gen9championsou', dex = Dex.forFormat(formatid);
  // Showdown queues Clefable's faint before it reads Chandelure's
  // boosted defence. A probe with Clefable standing would ignore it.
  const game = played(formatid, [
    [{ species: 'Clefable', ability: 'Unaware', nature: 'Bold', evs: { hp: 32, def: 32, spd: 2 }, moves: ['Calm Mind', 'Misty Explosion'] },
      { species: 'Garchomp', ability: 'Rough Skin', evs: { atk: 32 }, moves: ['Earthquake'] }, ...bench],
    [{ species: 'Chandelure', item: 'Choice Scarf', ability: 'Infiltrator', nature: 'Sassy', evs: { hp: 1, def: 1, spd: 9, spa: 22, atk: 10 }, moves: ['Calm Mind'] }, ...bench, spare],
  ], ['team 123456', 'team 123456'], [['move 1', 'move 1'], ['move 2', 'move 1']], 1);
  const knowledge = new Map(game.sets.flatMap((team, s) => team.map((set, i) => [
    'p' + (s + 1) + ':' + i, freshKnowledge(s ? { ...set, nature: '' } : set, !s, false, dex),
  ])));
  const id = 'p2:0', hidden = knowledge.get(id), before = spreadsLeft(hidden);
  const pass = await evidencePass({ inputLog: game.inputLog, observed: battleLines(game.observed), channel: 1,
    knowledge, cache: new Map(), record: false, natureHits: { project: id } });
  assert.equal(pass.cutoff, null);
  const r = pass.recs.find(r => r.id === id);
  intersectKnowledge(hidden, r.keys, r.flat, r.ties, null, r.natureSupport);
  tighten(hidden);
  const real = game.sets[1][0];
  assert(containsSpread(hidden, real.evs, real.nature));
  assert(spreadsLeft(hidden) < before);
};
