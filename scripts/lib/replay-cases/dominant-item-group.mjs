import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { containsSpread } from '../inference/knowledge.mjs';
import { battleLines } from '../protocol.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played, bench, spare }) => {
  // No group keeps half the starting spreads, but one still accounts
  // for most of the union. Both Attack investments really do play.
  const rest = [...bench, spare];
  // A quiet tail makes the full passes too costly. With a quiet
  // start, a short pass can instead miss the only useful hit.
  for (const [clefable, arcanine, before, after, budgetScale] of [
    ['Flamethrower', 'Flare Blitz', 0, 1, 1],
    ['Calm Mind', 'Howl', 0, 10, 0.055],
    ['Calm Mind', 'Agility', 3, 0, 0.068],
  ]) {
    const otherTurns = n => Array(n).fill(['move 2', 'move 2']);
    const play = (item, atk) => played('gen9championsbssregmd', [
      [{ species: 'Clefable', ability: 'Magic Guard', item: 'Sitrus Berry', nature: 'Bold',
        evs: { hp: 32, def: 32, spa: 2 }, moves: ['Moonblast', clefable] }, ...rest],
      [{ species: 'Arcanine-Hisui', ability: 'Rock Head', item, nature: 'Jolly',
        evs: { hp: 1, atk, spd: 1, spe: 32 }, moves: ['Extreme Speed', arcanine] }, ...rest],
    ], ['team 123', 'team 123'], [...otherTurns(before), ['move 1', 'move 1'], ...otherTurns(after)], 1);
    const game = play('Focus Sash', 32);
    const hidden = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 });
    const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden.sets], known: [true, false],
      budgetScale, battleDate: '2026-12-20' });
    assert(result.complete);
    const p = result.pokemon.find(p => p.id === 'p2:0');
    for (const other of [game, play('Muscle Band', 16)]) {
      assert.deepEqual(battleLines(other.observed), battleLines(game.observed));
      const { evs, nature, item, ability } = other.sets[1][0];
      assert(p.contains(evs, nature));
      assert(result.equipment.get(p.id).classes.some(c => c.items.includes(item) && c.abilities.includes(ability) &&
        containsSpread(c.knowledge, evs, nature)));
    }
    assert(p.spreads < p.from * (before ? 2 : 1) / 3, String(p.spreads));
    if (budgetScale < 1) assert(result.census.counts['closed item group prefixes shortened'] > 0);
  }
};
