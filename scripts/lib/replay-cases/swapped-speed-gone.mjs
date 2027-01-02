import assert from 'node:assert/strict';

// One that swapped its Speed with an ally leaves. What that ally does first from then on still goes by the one that left.
export default async ({ played, bench, heldTo }) => {
  const full = team => [...team.map(set => ({ evs: { hp: 32 }, ...set })), ...bench].slice(0, 6), all = 'team 123456';
  const game = played('gen9championsdoublesou', [
    full([{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] }, { species: 'Jolteon', ability: 'Volt Absorb', moves: ['Agility', 'Protect'] }]),
    full([{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Swords Dance'] }, { species: 'Alakazam', ability: 'Inner Focus', evs: { spe: 32 }, moves: ['Speed Swap'] },
      { species: 'Umbreon', ability: 'Inner Focus', moves: ['Calm Mind'] }]),
  ], [all, all], [['move 1, move 2', 'move 1, move 1 -1'], ['move 1, move 2', 'move 1, switch 3'], ['move 1, move 1', 'move 1, move 1']], 0);
  const { paces } = await heldTo(game, game.sets), last = paces.filter(({ turn }) => turn > 1);
  const pace = last.find(({ fast, slow }) => fast.who === 'p2: Garchomp' && slow.who === 'p1: Jolteon');
  assert.equal(pace?.fast.slot.name, 'Alakazam', JSON.stringify(last.map(({ fast, slow }) => [fast.who, fast.slot?.name, slow.who])));
};
