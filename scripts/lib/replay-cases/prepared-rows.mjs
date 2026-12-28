import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import '../inference/infer.mjs'; // install the simulator event meter
import { eventsNow, takeCensus } from '../inference/census.mjs';
import { freshKnowledge } from '../inference/knowledge.mjs';
import { checkedRowEvents, evidencePass, readingEvents, reusedRowEvents } from '../inference/evidence.mjs';

const { Battle, Teams, Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, spare, bench }) => {
  const seed = '1,2,3,4', lead = ['team 123456', 'team 123456'], turn = ['move 1', 'move 1'];
  const game = played('gen9championsou', [
    [{ species: 'Feraligatr', ability: 'Torrent', evs: { spa: 32, spe: 32 }, moves: ['Ice Beam'] }, ...bench, spare],
    [{ species: 'Umbreon', ability: 'Synchronize', evs: { hp: 32, spd: 32 }, moves: ['Moonlight'] }, ...bench, spare],
  ], lead, [turn], 2, seed);
  const battle = new Battle({ formatid: game.formatid, seed,
    p1: { name: 'A', team: Teams.pack(game.sets[0]) }, p2: { name: 'B', team: Teams.pack(game.sets[1]) },
  });
  battle.makeChoices(...lead);
  battle.makeChoices(...turn);
  const inputLog = battle.inputLog.slice();
  battle.destroy();

  const dex = Dex.forFormat(game.formatid);
  const read = async (items, cache) => {
    const knowledge = new Map(game.sets.flatMap((team, s) => team.map((set, i) =>
      [`p${s + 1}:${i}`, freshKnowledge(s || i ? set : {}, !!(s || i), false, dex)])));
    const pass = await evidencePass({ ...game, inputLog, knowledge, cache, natureHits: { project: 'p1:0' },
      hidden: { 'p1:0': { items, abilities: ['Torrent', 'Sheer Force'] } },
    });
    assert.equal(pass.cutoff, null);
    return pass.recs.find(r => r.id === 'p1:0').natureSupport;
  };
  // Removing the boosting item changes the union. Only individual
  // rows of the two remaining items can be reused.
  const kept = ['', 'Magnet'];
  const reused = () => takeCensus().counts['prepared class rows reused'] || 0;
  const pair = async () => {
    const cache = new Map();
    const start = readingEvents(), saved = reusedRowEvents;
    const before = await read([...kept, 'Never-Melt Ice'], cache);
    const prior = reused();
    const after = await read(kept, cache);
    if (!process.env.ENCOREABLE_VERIFY_HIDDEN) assert(reused() > prior);
    assert.notDeepEqual(after, before);
    assert(after.get('Serious').spa[32]);
    return { after, cost: readingEvents() - start, saved: reusedRowEvents - saved };
  };
  const ordinary = await pair();
  assert.deepEqual(ordinary.after, await read(kept, new Map()));
  if (process.env.ENCOREABLE_VERIFY_ROWS || process.env.ENCOREABLE_VERIFY_HIDDEN) return;

  // Rereading every shared row adds real work to the score, while the
  // next closed proof still has exactly its usual budget and credits.
  const actual = eventsNow(), checked = checkedRowEvents;
  const previous = process.env.ENCOREABLE_VERIFY_ROWS;
  try {
    process.env.ENCOREABLE_VERIFY_ROWS = '1';
    assert.deepEqual(await pair(), ordinary);
    assert(checkedRowEvents > checked);
    assert.equal(eventsNow() - actual, ordinary.cost + (checkedRowEvents - checked));
  } finally {
    if (previous === undefined) delete process.env.ENCOREABLE_VERIFY_ROWS;
    else process.env.ENCOREABLE_VERIFY_ROWS = previous;
  }
};
