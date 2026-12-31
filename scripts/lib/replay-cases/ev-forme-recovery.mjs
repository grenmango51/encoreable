import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, readOff }) => {
  // A later disguise breaks. The first HP reader alone sees the
  // earlier recovery, after the new forme has shown its own HP.
  const play = input => played('gen9nationaldex', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Protect'] },
      { species: 'Zoroark', ability: 'Illusion', moves: ['Nasty Plot'] }],
    [{ species: 'Scizor', ability: 'Technician', item: 'Scizorite', moves: ['Substitute', 'Swords Dance', 'Bullet Punch'],
      evs: { hp: Math.max(0, input - 31) * 4, atk: 4 }, ivs: { hp: Math.min(input, 31) } }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1 mega'], ['move 1', 'move 2'], ['switch 2', 'move 3']], 1, '1,2,3,7');
  const game = play(94);
  assert(game.observed.some(l => l.startsWith('|replace|')));
  const result = await inferSpreads({ ...game, sets: [game.sets[0], readOff(game)[1]], known: [true, false] });
  assert(result.complete && !result.warnings.length);
  const target = result.pokemon.find(p => p.id === 'p2:0');
  const log = ({ observed }) => battleLines(observed).join('\n');
  let matches = 0, rejected = 0;
  for (let input = 0; input <= 94; input++) {
    const other = play(input), [set] = other.sets[1];
    const kept = target.contains(set.evs, set.nature, { hp: Math.min(input, 31) });
    if (log(other) === log(game)) {
      matches++;
      assert(kept, String(input));
    } else if (!kept) rejected++;
  }
  assert(matches > 1 && rejected > 0);
};
