import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both abilities give a neutral hit on Slowking. The same choice
  // on a target weak to Psychic can reveal that its type did not change.
  for (const [species, moves, actual] of [
    ['Slowking-Galar', ['Nasty Plot'], 'Liquid Voice'],
    ['Toxapex', ['Haze'], 'Torrent'],
  ]) {
    const game = played('gen9ou', [
      [{ species: 'Primarina', ability: actual, item: 'Leftovers', nature: 'Modest', evs: { spa: 252 }, moves: ['Psychic Noise'] }],
      [{ species, ability: 'Regenerator', item: 'Heavy-Duty Boots', nature: 'Calm', evs: { hp: 252, spd: 112 }, moves }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
    const sets = [readOff(game)[0], game.sets[1]];
    sets[0][0].ability = 'Torrent';
    const { built } = await searchReplay({ ...game, battleDate: '2025-11-01', sets, known: [false, true] },
      null, { opening: 1, pause: true });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
