import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Ferrothorn', ability: 'Iron Barbs', nature: 'Sassy', evs: { hp: 252, def: 84, spd: 168 }, moves: ['Spikes'] }],
    [{ species: 'Aegislash', ability: 'Stance Change', item: 'Steelium Z', nature: 'Quiet',
      evs: { atk: 84, spa: 196, spe: 228 }, moves: ['Flash Cannon', 'Sacred Sword'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1 zmove'], ['move 1', 'move 2']], 0);
  // Iron Head can print the first hit. The second needs the first to
  // have used different stats, and the original spreads are hidden.
  const sets = readOff(game), attacker = sets[1][0];
  attacker.moves = ['Sacred Sword', 'Iron Head'];
  attacker.boxes.standIns = ['Iron Head'];
  const { built } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 24, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
