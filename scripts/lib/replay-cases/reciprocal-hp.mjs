import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Seed recovery and recoil on a broken Substitute run both ways.
  // The resulting maxima need an item on the attacker that left on turn 1.
  // At the second pair of maxima, trying every tied recipient
  // for the first amount leaves no time for another donor.
  for (const [seed, atk, donor, recipient] of [[56, 252, 252, 252], [65, 168, 148, 220]]) {
    const game = played('gen9nationaldex', [
      [{ species: 'Urshifu-Rapid-Strike', ability: 'Unseen Fist', moves: ['U-turn'], nature: 'Jolly', evs: { atk, spe: 252 }, item: 'Choice Band' },
        { species: 'Skarmory', ability: 'Sturdy', moves: ['Stealth Rock', 'Brave Bird'], evs: { hp: donor }, item: 'Rocky Helmet' }],
      [{ species: 'Volcarona', ability: 'Flame Body', moves: ['Quiver Dance'] },
        { species: 'Serperior', ability: 'Contrary', moves: ['Substitute', 'Leech Seed'], nature: 'Timid', item: 'Leftovers', evs: { hp: recipient, spe: 252 } }],
    ], ['team 12', 'team 12'], [['move 1', 'switch 2'], ['switch 2', ''], ['move 1', 'move 1'],
      ['move 2', 'move 2'], ['move 2', 'move 1'], ['move 2', 'move 1']], 0, '1,2,3,' + seed);
    const { built, work } = await searchReplay({ ...game, sets: readOff(game), known: [false, false] }, null, { opening: 45, pause: true });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert(work.rebuilds <= 45);
  }
};
