import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The rolls that fit the first two hits can leave 64% on
  // re-entry. A change to the maximum has to fit both returns.
  const game = played('gen9ou', [
    [{ species: 'Toxapex', ability: 'Regenerator', evs: { hp: 216, spd: 252, def: 4 },
      item: 'Heavy-Duty Boots', nature: 'Calm', moves: ['Toxic Spikes'] },
      { species: 'Furret', ability: 'Run Away', moves: ['Protect'] }],
    [{ species: 'Darkrai', ability: 'Bad Dreams', item: 'Life Orb', nature: 'Timid',
      evs: { spa: 252, spe: 252 }, moves: ['Dark Pulse', 'Protect'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['switch 2', 'move 2'],
    ['switch 2', 'move 1'], ['switch 2', 'move 2'], ['switch 2', 'move 2']], 0, '1,2,3,165');
  const sets = [readOff(game)[0], game.sets[1]];
  sets[0][1].ability = 'Run Away';
  Object.assign(sets[0][0], { ability: 'Regenerator', item: 'Heavy-Duty Boots', nature: 'Calm' });
  const { built } = await searchReplay({ ...game, sets, known: [false, true], battleDate: '2025-11-02' },
    null, { opening: 12, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
