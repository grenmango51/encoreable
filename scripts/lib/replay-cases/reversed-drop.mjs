import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The target drops its own stats, but the same ability turns the
  // attacker's drop into a gain. Only the latter depends on the item.
  const evs = { hp: 252, spa: 252, spe: 6 };
  for (const item of ['Covert Cloak', '']) {
    const game = played('gen9doublesou', [
      [{ species: 'Serperior', ability: 'Contrary', item, evs, moves: ['Calm Mind'] },
        { species: 'Farigiraf', ability: 'Armor Tail', evs, moves: ['Helping Hand'] }],
      [{ species: 'Chi-Yu', ability: 'Beads of Ruin', moves: ['Snarl'] },
        { species: 'Chansey', ability: 'Natural Cure', moves: ['Protect'] }],
    ], ['team 12', 'team 12'], [['move 1, move 1 -1', 'move 1, move 1']], 0);
    assert(game.observed.includes('|-unboost|p1a: Serperior|spa|1'));
    assert.equal(game.observed.includes('|-boost|p1a: Serperior|spa|1'), !item);
    const [ours] = readOff(game);
    Object.assign(ours[0], { ability: 'Contrary', item: item ? '' : 'Covert Cloak' });
    ours[1].item = '';
    const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 5 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
