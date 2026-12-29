import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played, bench, spare }) => {
  // Three quiet turns precede the only damage. The first, shortened
  // pass on one item group stops just before the two hits.
  const rest = [...bench, spare];
  const game = played('gen9championsbssregmd', [
    [{ species: 'Clefable', ability: 'Magic Guard', item: 'Sitrus Berry', nature: 'Bold',
      evs: { hp: 32, def: 32, spa: 2 }, moves: ['Moonblast', 'Calm Mind'] }, ...rest],
    [{ species: 'Arcanine-Hisui', ability: 'Rock Head', item: 'Focus Sash', nature: 'Jolly',
      evs: { hp: 1, atk: 32, spd: 1, spe: 32 }, moves: ['Extreme Speed', 'Agility'] }, ...rest],
  ], ['team 123', 'team 123'], [...Array(3).fill(['move 2', 'move 2']), ['move 1', 'move 1']], 1);
  const hidden = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 });
  const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden.sets], known: [true, false],
    budgetScale: 0.068, battleDate: '2026-12-20' });
  assert(result.complete);
  const p = result.pokemon.find(p => p.id === 'p2:0');
  assert(result.census.counts['closed item group prefixes shortened'] > 0);
  assert(p.spreads < p.from * 2 / 3, String(p.spreads));
  const { evs, nature } = game.sets[1][0];
  assert(p.contains(evs, nature));
};
