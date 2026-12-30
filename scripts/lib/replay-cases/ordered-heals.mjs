import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Moving points on the donor to fit both heals can reorder the
  // opening abilities. The attacker stopped the donor's first move.
  const game = played('gen9doublesou', [
    [{ species: 'Meganium', ability: 'Overgrow', item: 'Big Root', moves: ['Leech Seed', 'Ingrain'],
       evs: { hp: 252, spd: 252 }, nature: 'Calm' },
     { species: 'Ting-Lu', ability: 'Vessel of Ruin', evs: { hp: 252, spe: 160 }, moves: ['Ruination', 'Protect'] }],
    [{ species: 'Porygon2', ability: 'Download', moves: ['Agility'], evs: { hp: 100 } },
     { species: 'Incineroar', ability: 'Intimidate', nature: 'Brave', ivs: { spe: 0 },
       evs: { hp: 252, atk: 220 }, moves: ['Fake Out'] }],
  ], ['team 12', 'team 12'], [
    ['move 1 1, move 1 -1', 'move 1, move 1 -1'],
    ['move 2, move 2', 'move 1, move 1 -1'],
  ], 0, '1,2,3,2');
  for (const set of game.sets.flat()) {
    delete set.nature;
    set.level = 100;
  }
  const [[holder], [donor]] = game.sets;
  Object.assign(holder, { item: '', boxes: { item: 'assumed' } });
  holder.evs.hp = 0;
  donor.evs.hp = 252;
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 14 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
