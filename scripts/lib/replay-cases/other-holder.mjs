import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { battleLines } from '../protocol.mjs';

// In one case the source is the recipient's ally. In the other
// the source receives an exact hit just before the public response.
export default async function ({ played }) {
  const mon = (species, ability, moves, item = '', hp = 252) => ({ species, ability, moves, item, evs: { hp, def: 4 } });
  const entry = hp => played('gen9doublesou', [
    [mon('Veluza', 'Sharpness', ['Fillet Away', 'Protect'], 'Leftovers', hp),
      mon('Slowbro', 'Regenerator', ['Calm Mind']), mon('Sinistcha', 'Hospitality', ['Protect'])],
    [mon('Hatterene', 'Magic Bounce', ['Calm Mind']), mon('Dondozo', 'Unaware', ['Curse'])],
  ], ['team 123', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2, switch 3', 'move 1, move 1']], 2);
  const contact = (hp, channel = 2) => played('gen9ou', [
    [mon('Veluza', 'Sharpness', ['Aqua Jet'], 'Leftovers', hp)],
    [mon('Dondozo', 'Unaware', ['Curse'], 'Rocky Helmet')],
  ], ['team 1', 'team 1'], Array(2).fill(['move 1', 'move 1']), channel);
  for (const [play, source] of [[entry, 'Hospitality'], [contact, 'Rocky Helmet']]) {
    const game = play(252);
    const result = await inferSpreads({ ...game, known: [false, true], maxTrials: 8 });
    assert(result.complete);
    assert(result.events.some(e => e.what.includes(source) && e.cuts.some(c => c.id === 'p1:0' && c.initialStats?.hp)));
    const holder = result.pokemon.find(p => p.id === 'p1:0');
    let kept = 0;
    for (let hp = 0; hp <= 252; hp += 12) {
      const other = play(hp);
      if (battleLines(other.observed).join('\n') !== battleLines(game.observed).join('\n')) continue;
      const set = other.sets[0][0];
      assert(holder.contains(set.evs, set.nature, set.ivs));
      kept++;
    }
    assert(kept > 1, source);
  }
  const both = await inferSpreads({ ...contact(252, 0), known: [false, true], maxTrials: 12 });
  assert(both.complete);
  assert(!both.events.some(e => e.what.includes('Rocky Helmet')));
}
