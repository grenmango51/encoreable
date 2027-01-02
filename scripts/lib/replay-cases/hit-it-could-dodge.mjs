import assert from 'node:assert/strict';
import { containsSpread, freshKnowledge, intersectKnowledge, spreadsLeft } from '../inference/knowledge.mjs';
import { evidencePass } from '../inference/evidence.mjs';

// A hidden Bright Powder turns the accuracy check of a sure hit into a chance, and under the dice of this play the move
// would miss. The replay shows that it hit, so the other outcome is the one to read: the hit tells as much as ever.
export default async ({ played, spare, bench }) => {
  const game = played('gen9championsou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', evs: { atk: 32 }, moves: ['Dragon Claw'] }, ...bench, spare],
    [{ species: 'Salamence', ability: 'Intimidate', evs: { hp: 32, def: 20 }, moves: ['Roost'] }, ...bench, spare],
  ], ['team 123456', 'team 123456'], [['move 1', 'move 1']], 1);
  const knowledge = new Map(game.sets.flatMap((team, s) => team.map((_, i) => [`p${s + 1}:${i}`, freshKnowledge(s === 0)])));
  const pass = await evidencePass({ ...game, knowledge, cache: new Map(), record: true, natureHits: { project: true },
    hidden: { 'p2:0': { items: ['', 'Bright Powder'], abilities: ['Intimidate'] } } });
  const rec = pass.recs.find(r => r.id === 'p2:0'), kn = knowledge.get('p2:0'), before = spreadsLeft(kn), { evs, nature } = game.sets[1][0];
  intersectKnowledge(kn, rec.keys, rec.flat, rec.ties, null, rec.natureSupport);
  assert(spreadsLeft(kn) < before);
  assert(containsSpread(kn, evs, nature));
};
