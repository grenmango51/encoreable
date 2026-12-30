import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  // The damage on the recipient still comes from the donor's
  // maximum. On the last turn it comes from the donor's last HP.
  const play = turns => played('gen9ou', [
    [{ species: 'Venusaur', ability: 'Overgrow', item: 'Black Sludge', moves: ['Leech Seed', 'Protect'], evs: { hp: 252, spd: 144 } }],
    [{ species: 'Tentacruel', ability: 'Liquid Ooze', moves: ['Sludge Bomb', 'Rain Dance'], evs: { hp: 188, def: 4 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ...Array(turns - 1).fill(['move 2', 'move 2'])], 0, '1,2,3,2');
  const game = play(9), turns = splitTurns(battleLines(game.observed));
  const slots = game.sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
  const index = turns[9].findIndex(x => x.includes('Liquid Ooze'));
  const { lines } = await readHits({ built: game }, slots, turns, 0, { turn: 9, index });
  const losses = lines.filter(l => l.line?.includes('Liquid Ooze'));
  assert.equal(losses.length, 9);
  const last = losses.pop();
  assert.equal(last.ofRest?.who, slots[1]);
  assert(last.ofRest.sharesOf(last.left.last.now).includes(-last.by));
  for (const loss of losses) assert.equal(loss.transfer(loss.gift.max), loss.by);

  const short = play(3);
  for (const set of short.sets.flat()) set.level = 100;
  short.sets[1][0].evs.hp = 0;
  const { built } = await searchReplay({ ...short, known: [true, false] }, null, { opening: 8, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
