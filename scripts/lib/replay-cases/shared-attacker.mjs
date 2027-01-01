import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, fitSharedHits, readHits } from '../inference/hit-fit.mjs';
import { itemTimes } from '../inference/replay-search.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The earlier attack and four gains from two different donors
  // must fit at once. The itemless attack falls short at the high end.
  const play = item => played('gen9nationaldex', [
    [{ species: 'Alakazam', ability: 'Synchronize', moves: ['Focus Blast'], item, nature: 'Timid', evs: { spa: 252 } },
      { species: 'Landorus-Therian', ability: 'Intimidate', moves: ['Stealth Rock'], evs: { hp: 252 } },
      { species: 'Scizor', ability: 'Technician', moves: ['Swords Dance'], evs: { hp: 248 } }],
    [{ species: 'Ferrothorn', ability: 'Iron Barbs', moves: ['Leech Seed', 'Protect', 'Iron Defense'],
      evs: { hp: 248, spd: 196 }, nature: 'Careful' }],
  ], ['team 123', 'team 1'], [
    ['move 1', 'move 3'], ['switch 2', 'move 1'], ['move 1', 'move 2'], ['switch 3', 'move 1'],
    ['move 1', 'move 2'],
  ], 0);
  const item = 'Choice Specs', game = play(item), built = play('');
  const { sets, formatid } = built;
  const slots = sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const turns = splitTurns(battleLines(game.observed)), index = turns[5].findLastIndex(l => l.includes('|-heal|'));
  const { hits, chains } = await readHits({ built }, slots, turns, 0, { turn: 5, index });
  const source = slots[0], [hit] = await itemTimes({ built }, source, [item], 1);
  const gear = new Map([[source, [{ item, by: new Map([[hits[0].key, hit.weights.get(item)]]) }]]]);
  const model = new Battle({ formatid }), jointHP = [];
  try {
    for (const set of sets.flat()) set.level = 100;
    const settings = { training: trainingFor(formatid), health: true, fixed: () => true, chains };
    fitHits(model, hits, sets, { ...settings, jointHP, steps: 0 });
    const group = jointHP.at(-1);
    assert.equal(group.length, 3);
    assert(fitHits(model, hits, sets, { ...settings, maxima: new Map(group) }).unfit);
    const [patches] = fitSharedHits(model, hits, sets, settings, group, gear);
    for (const { slot, patch } of patches) Object.assign(sets[slot.s][slot.i], patch);
    assert.equal(sets[0][0].item, item);
    for (const [slot, hp] of group) assert.equal(sets[slot.s][slot.i].evs.hp, hp);
    const replay = await reconstruct({ ...game, packedTeams: sets.map(team => Teams.pack(team)) });
    assert(replay.report.complete, JSON.stringify(replay.report.diffs[0]));
  } finally { model.destroy(); }
};
