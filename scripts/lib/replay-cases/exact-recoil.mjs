import assert from 'node:assert/strict';
import { evidencePass } from '../inference/evidence.mjs';
import { freshKnowledge, keyOf, pinKnowledge } from '../inference/knowledge.mjs';
import { battleLines, maskTimestamps } from '../protocol.mjs';

export default async ({ played, bench, spare }) => {
  const play = channel => played('gen9championsou', [
    [{ species: 'Staraptor', ability: 'Reckless', evs: { hp: 32, atk: 32 }, moves: ['Brave Bird'] }, ...bench, spare],
    [{ species: 'Blastoise', ability: 'Torrent', evs: { hp: 32, def: 32 }, moves: ['Water Spout'] }, ...bench, spare],
  ], ['team 123456', 'team 123456'], [['move 1', 'move 1']], channel);
  const game = play(0);
  // Start with two possible HP investments on each side. Once both
  // spreads are pinned, one roll must explain the hit and recoil. The
  // next hit must read the exact HP left by the first.
  const read = (cache, exact, traceOnly = false) => {
    const knowledge = new Map(game.sets.flatMap((team, s) => team.map((set, i) => {
      const kn = freshKnowledge(set, i !== 0);
      if (!i) {
        pinKnowledge(kn, set.evs);
        if (!exact) kn.keys[keyOf(31, set.evs.def || 0, 0)] = 1;
      }
      return [`p${s + 1}:${i}`, kn];
    })));
    return evidencePass({ ...game, observed: battleLines(game.observed), knowledge, cache, exact, traceOnly });
  };
  const cache = new Map();
  assert.equal((await read(cache, false)).cutoff, null);
  const reused = await read(cache, true, true);
  const fresh = await read(new Map(), true);
  assert.equal(reused?.rolls?.size, 2);
  assert.deepEqual(reused.rolls, fresh.rolls);
  const turns = pass => [...pass.exact].map(([turn, step]) => [turn, { ...step, lines: maskTimestamps(step.lines) }]);
  assert.deepEqual(turns(reused), turns(fresh));
  const damage = lines => lines.filter(line => line.startsWith('|-damage|'));
  const actual = damage(play(-1).observed);
  assert.equal(actual.length, 3);
  assert.deepEqual(damage(reused.exact.get(1).lines), actual);
};
