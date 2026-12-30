import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  // The recipient leaves at 15% and comes back at 15%. A guess at the
  // donor's maximum fills it on return, but the replay leaves it short.
  const play = hp => played('gen9ou', [
    [{ species: 'Hoopa-Unbound', ability: 'Magician', item: 'Heavy-Duty Boots', nature: 'Adamant',
      evs: { hp: 4, atk: 252 }, moves: ['Drain Punch', 'Knock Off'] },
    { species: 'Alomomola', ability: 'Regenerator', item: 'Heavy-Duty Boots', evs: { hp, def: 252 }, moves: ['Wish', 'Flip Turn'] }],
    [{ species: 'Tyranitar', ability: 'Unnerve', item: 'Heavy-Duty Boots', nature: 'Adamant',
      evs: { atk: 252 }, moves: ['Crunch', 'Dragon Dance', 'Protect'] }],
  ], ['team 12', 'team 1'], [['move 2', 'move 1'], ['switch 2', 'move 2'], ['move 1', 'move 3'], ['switch 2', 'move 2']], 0, '1,2,3,8');
  const game = play(0), full = play(252);
  assert(game.observed.includes('|-heal|p1a: Hoopa|93/100|[from] move: Wish|[wisher] Alomomola'));
  const slots = game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, name, side: 'p' + (s + 1) })));
  const turns = splitTurns(battleLines(game.observed));
  const index = turns[4].findIndex(x => x.includes('[wisher]'));
  const read = built => readHits({ built }, slots, turns, 0, { turn: 4, index });
  const { lines, chains } = await read(full);
  const end = lines.at(-1), wanted = (await read(game)).lines.at(-1);
  assert.equal(end.now, end.max);
  assert(end.healed.amount > end.now - end.last.now);
  assert.equal(end.gift.slot, slots[1]);
  assert.equal(end.transfer(wanted.gift.max), wanted.by);
  assert.equal(chains.find(c => c.slot === slots[0]).items.at(-1).key, `4|${index}`);
  for (const set of game.sets.flat()) set.level = 100;
  game.sets[0][1].evs.hp = 252;
  const { built } = await searchReplay({ ...game, known: [false, true] }, null, { opening: 9, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
