import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { evidencePass } from '../inference/evidence.mjs';
import { freshKnowledge, keyOf } from '../inference/knowledge.mjs';
import { battleLines } from '../protocol.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const game = played('gen9championsnationaldex', [
    [{ species: 'Garchomp', ability: 'Rough Skin', evs: { atk: 32 }, moves: ['Dragon Claw'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', evs: { hp: 32 }, moves: ['Calm Mind'] },
      { species: 'Corviknight', ability: 'Pressure', evs: { hp: 32 }, moves: ['Agility'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2']], 1);
  const { inputLog, formatid, sets } = game;
  const observed = battleLines(game.observed), dex = Dex.forFormat(formatid);
  const read = async focus => {
    const knowledge = new Map(sets.flatMap((team, s) => team.map((set, i) => [
      'p' + (s + 1) + ':' + i, freshKnowledge(s ? { ...set, nature: '' } : set, !s, false, dex),
    ])));
    clearCensus();
    const pass = await evidencePass({ inputLog, observed, channel: 1, knowledge, cache: new Map(), record: false,
      natureHits: { project: focus || true } });
    assert.equal(pass.cutoff, null);
    const { counts } = takeCensus();
    const r = pass.recs.find(r => r.id === 'p2:1');
    return { keys: r.keys, support: r.natureSupport, hits: counts['damage readings with open natures'] };
  };
  const full = await read(), one = await read('p2:1');
  assert(one.support);
  assert(one.keys.includes(keyOf(32, 0, 0)));
  assert.deepEqual(one.keys, full.keys);
  assert.deepEqual(one.support, full.support);
  assert(one.hits < full.hits);
};
