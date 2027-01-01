import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Without the priority ability, even maximum Speed cannot put
  // the user ahead of its target. The guessed item has to go too.
  const game = played('gen9ou', [
    [{ species: 'Grafaiai', ability: 'Unburden', item: 'Choice Scarf', moves: ['Parting Shot'] },
      { species: 'Mew', ability: 'Synchronize', moves: ['Psychic'] }],
    [{ species: 'Greninja', ability: 'Torrent', moves: ['Spikes'], evs: { spe: 252 }, nature: 'Timid' }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', '']], 0);
  const sets = readOff(game);
  sets[1] = game.sets[1];
  Object.assign(sets[0][0], { ability: 'Prankster', item: 'Heavy-Duty Boots' });
  const result = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 12 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));

  // A guessed lock on the target can also make it move first.
  const battle = played('gen9nationaldex', [
    [{ species: 'Starly', level: 1, ability: 'Keen Eye', moves: ['Tackle'] },
      { species: 'Grafaiai', ability: 'Unburden', item: 'Mirror Herb', moves: ['Swagger'], evs: { spe: 252 }, nature: 'Jolly' }],
    [{ species: 'Samurott-Hisui', ability: 'Sharpness', evs: { hp: 252, atk: 252, spe: 4 }, moves: ['Aqua Jet', 'Swords Dance'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', ''], ['move 1', 'move 2']], 0, '1,2,3,2');
  assert(battle.observed.some(l => l.includes('[from] confusion')));
  const both = readOff(battle);
  both.forEach((team, s) => team.forEach((set, i) => Object.assign(set, battle.sets[s][i])));
  both[0][1].ability = 'Prankster';
  both[1][0].item = 'Choice Scarf';
  const after = await searchReplay({ ...battle, sets: both, known: [false, false], maxTrials: 12 });
  assert(after.built.report.complete, JSON.stringify(after.built.report.diffs[0]));
};
