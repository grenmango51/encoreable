import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Removing the guessed ability exposes the wrong move.
  {
    const game = played('gen9ou', [
      [{ species: 'Porygon-Z', ability: 'Adaptability', moves: ['Tri Attack', 'Protect'] }],
      [{ species: 'Hypno', ability: 'Forewarn', moves: ['Calm Mind'] }],
    ], ['team 1', 'team 1'], [['move 2', 'move 1']], 0);
    assert(game.observed.includes('|-activate|p2a: Hypno|ability: Forewarn|Tri Attack|[of] p1a: Porygon-Z'));
    const [user] = readOff(game)[0];
    Object.assign(user, { ability: 'Download', moves: ['Protect', 'Tri Attack', 'Ice Beam'] });
    user.boxes.standIns = ['Tri Attack', 'Ice Beam'];
    const { built } = await searchReplay({ ...game, sets: [[user], game.sets[1]], known: [false, true], maxTrials: 12 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }

  // Protection from a hazard can expose the same disagreement.
  {
    const game = played('gen9ou', [
      [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Stealth Rock', 'Iron Head', 'Swords Dance'] }],
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] },
        { species: 'Hypno', ability: 'Forewarn', item: 'Heavy-Duty Boots', moves: ['Calm Mind'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 3', 'switch 2']], 0);
    assert(game.observed.includes('|-activate|p2a: Hypno|ability: Forewarn|Iron Head|[of] p1a: Garchomp'));
    const sets = readOff(game);
    const user = sets[0][0];
    Object.assign(user, { moves: ['Stealth Rock', 'Swords Dance', 'Iron Head', 'Earthquake'] });
    user.boxes.standIns = ['Iron Head', 'Earthquake'];
    sets[1][1].item = '';
    const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 16 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
