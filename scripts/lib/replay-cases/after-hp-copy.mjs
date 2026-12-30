import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // At level one, holding on at one HP prints 9% or 10%. The
  // maximum that prints 9% also changes the earlier copy.
  const held = played('gen9nationaldex', [
    [{ species: 'Glimmora', ability: 'Corrosion', item: 'Air Balloon', moves: ['Spikes', 'Power Gem'], evs: { hp: 252 } }],
    [{ species: 'Rattata', level: 1, ability: 'Guts', item: 'Focus Sash', evs: { hp: 252 },
      moves: ['Return', 'Endeavor', 'Quick Attack'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 3'], ['move 2', 'move 3']], 0, '1,2,3,1');
  assert(held.observed.includes('|-damage|p2a: Rattata|9/100'));

  // The second recovery needs a different donor. Its maximum also
  // has to reproduce the first copy, before Volt Switch.
  const recovered = played('gen9nationaldex', [
    [{ species: 'Lanturn', item: 'Damp Rock', ability: 'Volt Absorb', nature: 'Calm',
      moves: ['Thunder Wave', 'Rain Dance', 'Volt Switch'], evs: { hp: 72, spa: 16, spe: 4 }, ivs: { hp: 15 } },
      { species: 'Serperior', item: 'Leftovers', ability: 'Contrary', nature: 'Timid',
        moves: ['Substitute'], evs: { hp: 252, spd: 4, spe: 252 } }],
    [{ species: 'Mightyena', item: 'Metronome', ability: 'Moxie', nature: 'Bashful',
      moves: ['Endeavor', 'Sucker Punch'], evs: { hp: 24, atk: 84, spe: 252 }, ivs: { hp: 23, spd: 0 } }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 3', 'move 1'], ['switch 2', ''], ['move 1', 'move 2']], 0, '1,2,3,32');
  assert(recovered.observed.some(l => l.includes('Serperior|32/100')));
  for (const [game, opening] of [[held, 60], [recovered, 40]]) {
    const { built } = await searchReplay({ ...game, sets: readOff(game), known: [false, false], battleDate: '2025-11-01' },
      null, { opening, pause: true });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
