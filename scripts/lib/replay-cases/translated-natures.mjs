import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { evidencePass } from '../inference/evidence.mjs';
import { freshKnowledge, keyOf } from '../inference/knowledge.mjs';
import { battleLines } from '../protocol.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // With the attacker's nature open, every union of damage rows is
  // nonlethal here. A single defence class spans many starting HPs.
  const game = played('gen9championsnationaldex', [
    [{ species: 'Garchomp', ability: 'Rough Skin', evs: { atk: 32 }, moves: ['Dragon Claw'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', evs: { hp: 32 }, moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const { inputLog, formatid, sets } = game;
  const observed = battleLines(game.observed), dex = Dex.forFormat(formatid);
  const knowledge = new Map(sets.map(([set], s) => [
    'p' + (s + 1) + ':0', freshKnowledge(s ? set : { ...set, nature: '' }, false, false, dex),
  ]));
  clearCensus();
  const pass = await evidencePass({ inputLog, observed, channel: 0, knowledge, cache: new Map(), record: true, natureHits: { project: true } });
  assert.equal(pass.cutoff, null);
  const { counts } = takeCensus();
  assert(counts['damage readings with open natures']);
  assert(pass.recs.find(r => r.id === 'p1:0').flat.atk[32]);
  assert(pass.recs.find(r => r.id === 'p2:0').keys.includes(keyOf(32, 0, 0)));
  assert(counts['damage tables shifted within a class']);
};
