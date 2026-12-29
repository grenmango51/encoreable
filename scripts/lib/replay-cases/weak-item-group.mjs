import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { containsSpread } from '../inference/knowledge.mjs';
import { battleLines } from '../protocol.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  // A single broad group hides much of what the two hits say.
  // Both of the last two items to dominate the reading really do
  // play, even with no Speed investment for one of them.
  const play = (item, atk, seed = 4, spe = 32) => played('gen9championsnationaldex', [
    [{ species: 'Garchomp', ability: 'Rough Skin', item, nature: 'Jolly', evs: { def: 6, atk, spe }, moves: ['Outrage'] }],
    [{ species: 'Mew', ability: 'Synchronize', item: 'Light Clay', nature: 'Jolly', evs: { hp: 32, def: 2, spe: 32 }, moves: ['Psyshock', 'Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 2, '1,2,3,' + seed);
  const game = play('Chesto Berry', 28);
  const hidden = setsFromLog(game.observed, 'p1', game.formatid, { standIn: true, channel: 2 });
  const result = await inferSpreads({ ...game, sets: [hidden.sets, game.sets[1]], known: [false, true], battleDate: '2026-12-20' });
  assert(result.complete);
  const p = result.pokemon.find(p => p.id === 'p1:0');
  const { items, classes } = result.equipment.get(p.id);
  assert.deepEqual(new Set(classes.flatMap(c => c.items)), new Set(items));
  for (const other of [
    game, play('Dragon Fang', 0), play('Muscle Band', 13), play('Muscle Band', 28, 160),
    play('Shell Bell', 28), play('Choice Scarf', 28, 4, 0),
  ]) {
    assert.deepEqual(battleLines(other.observed), battleLines(game.observed));
    const { evs, nature, item, ability } = other.sets[0][0];
    assert(p.contains(evs, nature));
    assert(classes.some(c => c.items.includes(item) && c.abilities.includes(ability) &&
      containsSpread(c.knowledge, evs, nature)));
  }
  // With Hasty and no Defence investment, no return roll leaves
  // 75%. Chesto Berry has its own class. Muscle Band shares one
  // with items outside the group that rules out this spread.
  const unguarded = { atk: 28, spe: 32 };
  for (const item of ['Chesto Berry', 'Muscle Band']) {
    assert(!classes.some(c => c.items.includes(item) && containsSpread(c.knowledge, unguarded, 'Hasty')), item);
  }
  assert(p.spreads < 200_000_000, String(p.spreads));
};
