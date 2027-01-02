import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The target has changed its Defence but retains its possible
  // maxima. Both the entrance and the later HP bar are usable.
  const play = def => played('gen9nationaldex', [
    [{ species: 'Scizor', ability: 'Technician', moves: ['Bullet Punch'], evs: { hp: 4, atk: 252 }, nature: 'Adamant' }],
    [{ species: 'Slowbro', item: 'Slowbronite', ability: 'Regenerator', moves: ['Slack Off'],
      evs: { hp: 252, def }, nature: 'Bold' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1 mega'], ['move 1', 'move 1']], 1);
  const game = play(252), other = play(224);
  assert(verifiedReplay(game.observed, other.observed).match);
  const r = await inferSpreads({ ...game, known: [true, false] });
  assert(r.complete && !r.warnings.length);
  assert.deepEqual(r.events.filter(e => e.damage).map(e => e.turn), [1, 2]);
  const target = r.pokemon.find(p => p.id === 'p2:0');
  assert(target.initialStats?.def);
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(target.contains(set.evs, set.nature, set.ivs));
  }
  assert(!target.contains({ hp: 252, def: 40 }, 'Bold'));

  // With the first hit alone, a later disguise keeps the second
  // reader from contributing any of the exclusions.
  const first = def => played('gen9nationaldex', [
    [{ species: 'Scizor', ability: 'Technician', moves: ['Bullet Punch'], evs: { hp: 4, atk: 252 }, nature: 'Adamant' },
      { species: 'Zoroark', ability: 'Illusion', moves: ['Nasty Plot'] }],
    [{ species: 'Slowbro', item: 'Slowbronite', ability: 'Regenerator', moves: ['Slack Off', 'Water Pulse'],
      evs: { hp: 252, def }, nature: 'Bold' }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1 mega'], ['switch 2', 'move 2']], 1);
  const trial = first(252);
  assert(trial.observed.some(l => l.startsWith('|replace|')));
  const early = await inferSpreads({ ...trial, known: [true, false] });
  assert(early.complete && !early.warnings.length);
  const defender = early.pokemon.find(p => p.id === 'p2:0');
  let matches = 0, rejected = 0;
  for (let def = 0; def <= 252; def += 4) {
    const other = first(def), [set] = other.sets[1];
    const kept = defender.contains(set.evs, set.nature, set.ivs);
    if (verifiedReplay(trial.observed, other.observed).match) {
      matches++;
      assert(kept, String(def));
    } else if (!kept) rejected++;
  }
  assert(matches > 1 && rejected > 0);
};
