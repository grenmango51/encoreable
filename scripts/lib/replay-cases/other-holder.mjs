import assert from '../soft-assert.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { battleLines } from '../protocol.mjs';

// In one case the source is the recipient's ally. In the other
// the source receives an exact hit just before the public response.
export default async function ({ played, readOff }) {
  const mon = (species, ability, moves, item = '', hp = 252) => ({ species, ability, moves, item, evs: { hp, def: 4 } });
  const entry = hp => played('gen9doublesou', [
    [mon('Veluza', 'Sharpness', ['Fillet Away', 'Protect'], 'Leftovers', hp),
      mon('Slowbro', 'Regenerator', ['Calm Mind']), mon('Sinistcha', 'Hospitality', ['Protect'])],
    [mon('Hatterene', 'Magic Bounce', ['Calm Mind']), mon('Dondozo', 'Unaware', ['Curse'])],
  ], ['team 123', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2, switch 3', 'move 1, move 1']], 2);
  const contact = (hp, channel = 2, other = 252, def = 4) => played('gen9ou', [
    [mon('Veluza', 'Sharpness', ['Aqua Jet'], 'Leftovers', hp)],
    [{ ...mon('Dondozo', 'Unaware', ['Curse'], 'Rocky Helmet'), evs: { hp: other, def } }],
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
  const publicGame = contact(252, 0);
  const both = await inferSpreads({ ...publicGame, sets: readOff(publicGame), known: [false, false], maxTrials: 60 });
  assert(both.complete);
  assert.deepEqual(both.warnings, []);
  assert(both.events.some(e => e.what.includes('Rocky Helmet') && e.cuts.some(c => c.id === 'p1:0' && c.initialStats?.hp)));
  // Five different amounts dealt all appear as the same percentage.
  // Showdown must accept every real pair behind the public log.
  const losses = new Set();
  for (const [hp, def] of [[252, 4], [224, 20], [172, 108], [100, 188], [4, 252]]) {
    const candidate = contact(252, 0, hp, def);
    assert.deepEqual(battleLines(candidate.observed), battleLines(publicGame.observed));
    const exact = contact(252, 2, hp, def).observed.filter(l => /^\|(switch|-damage)\|p2a:/.test(l));
    const [max, now] = exact.map(l => Number(l.split('|').at(-1).split('/')[0]));
    losses.add(max - now);
    for (const [s, [set]] of candidate.sets.entries()) assert(both.pokemon[s].contains(set.evs, set.nature, set.ivs));
  }
  assert.equal(losses.size, 5);
}
