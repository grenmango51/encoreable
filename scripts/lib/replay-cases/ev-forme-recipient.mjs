import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const play = atk => played('gen9nationaldex', [
    [{ species: 'Slowbro', item: 'Slowbronite', ability: 'Regenerator', moves: ['Slack Off'],
      evs: { hp: 252, def: 252 }, nature: 'Bold' }],
    [{ species: 'Scizor', ability: 'Technician', moves: ['Bullet Punch'], evs: { hp: 4, atk }, nature: 'Adamant' }],
  ], ['team 1', 'team 1'], [['move 1 mega', 'move 1'], ['move 1', 'move 1']], 1);
  const game = play(252), other = play(236);
  assert(verifiedReplay(game.observed, other.observed).match);
  const r = await inferSpreads({ ...game, known: [true, false] });
  assert(r.complete && !r.warnings.length);
  assert.deepEqual(r.events.filter(e => e.damage).map(e => e.turn), [1, 2]);
  const attacker = r.pokemon.find(p => p.id === 'p2:0');
  assert(attacker.initialStats?.atk);
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(attacker.contains(set.evs, set.nature, set.ivs));
  }
  assert(!attacker.contains({ hp: 4, atk: 120 }, 'Adamant'));

  // The player knows the exact HP before Mega Evolution. The forme
  // changes the defence for the first hit but leaves that maximum alone.
  const beforeDisguise = atk => played('gen9nationaldex', [
    [{ species: 'Slowbro', item: 'Slowbronite', ability: 'Regenerator', moves: ['Slack Off', 'Water Pulse'],
      evs: { hp: 252, def: 252 }, nature: 'Bold' }],
    [{ species: 'Scizor', ability: 'Technician', moves: ['Bullet Punch', 'Swords Dance'], evs: { hp: 4, atk }, nature: 'Adamant' },
      { species: 'Zoroark', ability: 'Illusion', moves: ['Nasty Plot'] }],
  ], ['team 1', 'team 12'], [['move 1 mega', 'move 1'], ['move 2', 'switch 2']], 1);
  const first = beforeDisguise(252);
  assert(first.observed.some(l => l.startsWith('|replace|')));
  const early = await inferSpreads({ ...first, known: [true, false] });
  assert(early.complete && !early.warnings.length);
  assert(early.events.some(e => e.damage && e.turn === 1));
  const lead = early.pokemon.find(p => p.id === 'p2:0');
  let matches = 0, kept = 0;
  for (let atk = 0; atk <= 252; atk += 4) {
    const trial = beforeDisguise(atk), [set] = trial.sets[1];
    const allowed = lead.contains(set.evs, set.nature, set.ivs);
    if (allowed) kept++;
    if (verifiedReplay(first.observed, trial.observed).match) {
      matches++;
      assert(allowed, String(atk));
    }
  }
  assert(matches > 1 && kept < 64);
};
