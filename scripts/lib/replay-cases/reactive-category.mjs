import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both initial guesses can reproduce the damage without triggering
  // the ability. The first needs another base move, the second both
  // a different spread and a different item.
  for (const crystal of [true, false]) {
    const game = played(crystal ? 'gen9nationaldex@@@+pokemon:dragapult' : 'gen9ou@@@+move:terablast', [
      [{ species: 'Dragapult', ability: 'Clear Body', ...(crystal ?
        { item: 'Ghostium Z', moves: ['Phantom Force'] } :
        { item: 'Choice Band', teraType: 'Ghost', moves: ['Tera Blast'], evs: { atk: 252 }, nature: 'Adamant' }) }],
      [{ species: 'Glimmora', ability: 'Toxic Debris', item: 'Air Balloon', moves: ['Stealth Rock'],
        evs: { hp: 252, def: crystal ? 180 : 0 } }],
    ], ['team 1', 'team 1'], [[crystal ? 'move 1 zmove' : 'move 1 terastallize', 'move 1']], 0);
    assert(game.observed.includes('|-activate|p2a: Glimmora|ability: Toxic Debris'));
    const sets = readOff(game);
    if (crystal) {
      sets[0][0].moves = ['Hex'];
      sets[0][0].boxes.standIns = ['Hex'];
    } else {
      sets[0][0].item = 'Choice Specs';
      game.battleDate = '2024-06-01';
    }
    const { built } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 8, pause: true });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
