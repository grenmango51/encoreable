import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, readOff }) => {
  // The cost alone prints alike for several maxima. Some give a
  // different end-of-turn heal. Keep every indistinguishable witness.
  const play = (hp, iv = 31, item = '') => played('gen9ou', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Protect'] }],
    [{ species: 'Veluza', ability: 'Sharpness', moves: ['Fillet Away'], item, evs: { hp, atk: 4 }, ivs: { hp: iv } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const game = play(252);
  const result = await inferSpreads({ ...game, sets: [game.sets[0], readOff(game)[1]], known: [true, false] });
  assert(result.complete);
  assert(result.census.counts['hidden assignments sharing a restore'] > 0);
  assert(result.events.some(e => e.residual === '-heal'));
  const mon = result.pokemon.find(p => p.id === 'p2:0');
  const log = ({ observed }) => battleLines(observed).join('\n');
  const before = b => log(b).split('|-heal|')[0];
  let kept = 0, cut = 0;
  for (let raw = 0; raw <= 94; raw++) {
    const other = play(Math.max(0, raw - 31) * 4, Math.min(31, raw), raw % 3 ? 'Mental Herb' : '');
    if (before(other) !== before(game)) continue;
    const set = other.sets[1][0];
    const fits = mon.contains(set.evs, set.nature, set.ivs);
    if (log(other) === log(game)) {
      assert(fits);
      kept++;
    } else if (!fits) cut++;
  }
  assert(kept > 1 && cut > 0);
};
