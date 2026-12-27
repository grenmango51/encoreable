import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { evidencePass } from '../inference/evidence.mjs';
import { freshKnowledge } from '../inference/knowledge.mjs';
import { battleLines } from '../protocol.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, bench, spare }) => {
  const incineroar = { species: 'Incineroar', evs: { hp: 32, spe: 32 } };
  const last = [spare, ...bench.slice(0, 3)];
  const game = played('gen9championsvgc2026regmd', [
    [{ ...incineroar, ability: 'Blaze', moves: ['Fake Out', 'Protect'] },
      { species: 'Sinistcha', ability: 'Hospitality', moves: ['Strength Sap'], evs: { hp: 32 } }, ...last],
    [{ ...incineroar, ability: 'Intimidate', moves: ['Protect', 'Darkest Lariat'] },
      { species: 'Scizor', ability: 'Technician', moves: ['Swords Dance'], evs: { hp: 32 } }, ...last],
  ], ['team 1234', 'team 1234'], [
    ['move 1 +1, move 1 -1', 'move 1, move 1'],
    ['move 2, move 1 +1', 'move 2 +2, move 1'],
  ], 0);
  const { inputLog, formatid, sets } = game;
  const observed = battleLines(game.observed), dex = Dex.forFormat(formatid);
  assert(observed.includes('|-heal|p1b: Sinistcha|100/100'));
  // Only the first target has had its Attack lowered on entry. Read
  // one target per nature pass, sharing the cache as inference does.
  const read = async (side, cache) => {
    const knowledge = new Map(sets.flatMap((team, s) => team.map((set, i) => [
      'p' + (s + 1) + ':' + i, freshKnowledge(!i && s !== side ? { ...set, nature: '' } : set, !!i, false, dex),
    ])));
    const id = 'p' + (side + 1) + ':0';
    const pass = await evidencePass({ inputLog, observed, channel: 0, knowledge, cache, record: true, natureOf: id });
    assert.equal(pass.cutoff, null);
    return pass.recs.find(r => r.id === id).flat.atk;
  };
  const cache = new Map();
  await read(0, cache);
  const single = await read(1, new Map());
  assert(single[0]);
  assert.deepEqual(await read(1, cache), single);
};
