import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The earlier berry is also a candidate for the disguised attacker.
  // It fits the target's HP, but the recoil reveals a different item.
  const game = played('gen9ou', [
    [{ species: 'Farigiraf', ability: 'Armor Tail', item: 'Sitrus Berry', level: 5, moves: ['Calm Mind'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', item: 'Life Orb', nature: 'Timid', evs: { hp: 252, spe: 252 }, moves: ['Hyper Voice'] },
      { species: 'Amoonguss', ability: 'Regenerator', moves: ['Protect'] }],
    [{ species: 'Krookodile', ability: 'Moxie', evs: { hp: 252, atk: 252 }, moves: ['Knock Off'] }],
  ], ['team 123', 'team 1'], [['move 1', 'move 1'], ['switch 2', ''], ['move 1', 'move 1']], 0);
  const [ours] = readOff(game);
  assert.deepEqual(ours[1].boxes.assumedItems, ['Sitrus Berry', 'Life Orb']);
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
