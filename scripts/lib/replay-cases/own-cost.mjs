import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { battleLines } from '../protocol.mjs';

// Each ally spends HP without naming a cause on the damage line.
// Rounded displays can distinguish maxima even with both teams hidden.
export default async function ({ played, readOff }) {
  const play = (hp, iv) => played('gen9doublesou', [
    [{ species: 'Gholdengo', ability: 'Good as Gold', moves: ['Substitute'] },
      { species: 'Veluza', ability: 'Sharpness', moves: ['Fillet Away'] }]
      .map(set => ({ ...set, item: 'Leftovers', evs: { hp }, ivs: { hp: iv } })),
    [{ species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] },
      { species: 'Slowbro', ability: 'Oblivious', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  const game = play(252, 31);
  const result = await inferSpreads({ ...game, sets: readOff(game), known: [false, false], maxTrials: 80 });
  assert(result.complete);
  const allies = result.pokemon.filter(p => p.side === 'p1');
  for (const [i, p] of allies.entries()) {
    const move = game.sets[0][i].moves[0];
    assert(result.events.some(e => e.what.endsWith(move) && e.residual === '-damage'), move);
    assert(p.initialStats.hp.count < p.initialStats.hp.max - p.initialStats.hp.min + 1);
  }
  let witnesses = 0;
  for (const hp of [252, 244, 224, 172, 116, 12]) for (const iv of [31, 29, 0]) {
    const other = play(hp, iv);
    if (battleLines(other.observed).join('\n') !== battleLines(game.observed).join('\n')) continue;
    for (const [i, set] of other.sets[0].entries()) assert(allies[i].contains(set.evs, set.nature, set.ivs));
    witnesses++;
  }
  assert(witnesses > 1);
}
