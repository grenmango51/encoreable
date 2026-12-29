import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The donors move on opposite sides of the attacker. The first
  // keeps its item. Matching the Speed tie changes its bulk.
  const game = played('gen9doublesou', [
    [{ species: 'Hoopa-Unbound', ability: 'Magician', nature: 'Adamant', moves: ['Protect', 'Expanding Force'],
      evs: { spe: 4 }, ivs: { spe: 0, spa: 0 } },
      { species: 'Indeedee-F', ability: 'Psychic Surge', moves: ['Trick Room', 'Protect'] }],
    [{ species: 'Toxapex', ability: 'Regenerator', item: 'Leftovers', nature: 'Serious', teraType: 'Steel',
      moves: ['Iron Defense', 'Protect'], evs: { spe: 240, spd: 252, hp: 16 } },
      { species: 'Cresselia', ability: 'Levitate', item: 'Safety Goggles', nature: 'Brave',
        moves: ['Calm Mind'], evs: { spe: 40, spd: 252, hp: 216 }, ivs: { spe: 0, spa: 0 } }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 2, move 1'], ['move 2 2, move 2', 'move 1 terastallize, move 1']], 0, '1,2,3,6');
  assert(game.observed.includes('|-item|p1a: Hoopa|Safety Goggles|[from] ability: Magician|[of] p2b: Cresselia'));
  for (const set of game.sets.flat()) Object.assign(set, { level: 100, nature: '', evs: { hp: 4 }, ivs: {} });
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 16 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
