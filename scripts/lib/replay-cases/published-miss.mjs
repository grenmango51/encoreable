import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inTodaysLines } from '../older-logs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');

function published(game, seed, choices) {
  const updates = [];
  const battle = new Battle({ formatid: game.formatid, seed,
    p1: { name: 'A', team: Teams.pack(game.sets[0]) }, p2: { name: 'B', team: Teams.pack(game.sets[1]) },
    send(type, data) { if (type === 'update') updates.push(...data); },
  });
  for (const pair of choices) {
    battle.makeChoices(...pair);
    battle.sendUpdates();
  }
  battle.destroy();
  return extractChannelMessages(updates.join('\n'), [0])[0];
}

export default async ({ played, searchReplay }) => {
  const seed = '1,2,3,1', choices = [['team 1', 'team 12'], ['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 1']];
  const game = played('gen9nationaldex', [
    [{ species: 'Amoonguss', ability: 'Regenerator', moves: ['Bide'] }],
    [{ species: 'Ampharos', ability: 'Static', moves: ['Zap Cannon'] },
      { species: 'Ninetales', ability: 'Flash Fire', moves: ['Will-O-Wisp'] }],
  ], choices[0], choices.slice(1), 0, seed);
  const updates = published(game, seed, choices), at = game.observed.indexOf('|move|p2a: Ampharos|Zap Cannon||[miss]|[still]');
  const miss = '|move|p2a: Ampharos|Zap Cannon|p1a: Amoonguss|[miss]';
  assert(at >= 0 && updates[at] === miss);
  assert(verifiedReplay(updates, game.observed).match);
  assert(!verifiedReplay(updates.with(at, miss.replace('Amoonguss', 'Ninetales')), game.observed).match);
  assert(!verifiedReplay(updates.slice(0, at + 2), game.observed.slice(0, at + 2)).match);
  const check = async (game, updates) => {
    for (const observed of [updates, game.observed]) {
      const { built } = await searchReplay({ ...game, observed, known: [true, true], maxTrials: 3 });
      assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    }
  };
  await check(game, updates);
  // The earlier move can have succeeded, or already have its own
  // [still]. Both its published target and its own failure tag matter.
  for (const move of ['Amnesia', 'Belly Drum', 'Recover']) {
    const actions = [['team 1', 'team 1'], ...Array(3).fill(['move 1', 'move 1'])];
    const user = move === 'Recover' ? { species: 'Porygon2', ability: 'Analytic' } :
      { species: 'Snorlax', ability: 'Immunity' };
    const g = played('gen9nationaldex', [
      [{ species: 'Shuckle', ability: 'Sturdy', moves: ['Bide'] }],
      [{ ...user, moves: [move] }],
    ], actions[0], actions.slice(1), 0, seed);
    const sent = published(g, seed, actions);
    const i = sent.findIndex((l, n) => n > sent.indexOf('|turn|2') && l.startsWith('|move|'));
    assert.equal(g.observed[i], sent[i].replace(`|p2a: ${user.species}|${move}|p2a: ${user.species}`, `|p2a: ${user.species}|${move}|`) + '|[still]');
    assert(verifiedReplay(sent, g.observed).match);
    assert(!verifiedReplay(sent.with(i, sent[i] + '|[miss]'), g.observed).match);
    await check(g, sent);
  }

  // A later failure can hide the target of an earlier successful
  // move. A hit can also be followed by an immune release.
  for (const move of ['Taunt', 'Stealth Rock', 'Pain Split', 'Night Shade', 'Sludge Bomb']) {
    const user = move === 'Stealth Rock' ? { species: 'Mew', ability: 'Synchronize' } :
      { species: 'Gengar', ability: 'Cursed Body' };
    const actions = [['team 1', 'team 1'], ['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 1']];
    const g = played('gen9nationaldex', [
      [{ species: 'Shuckle', ability: 'Sturdy', moves: ['Bide'] }],
      [{ ...user, moves: ['Nasty Plot', move] }],
    ], actions[0], actions.slice(1), 0, seed);
    const sent = published(g, seed, actions);
    const line = `|move|p2a: ${user.species}|${move}|`, at = sent.indexOf(line + 'p1a: Shuckle');
    assert(at >= 0 && g.observed[at] === line + '|[still]');
    assert(verifiedReplay(sent, g.observed).match);
    assert(!verifiedReplay(sent.with(at, line + 'p2a: ' + user.species), g.observed).match);
    await check(g, sent);
  }

  // The target printed for a move affecting the whole side is its user.
  const wind = [['team 1', 'team 1'], ['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 1']];
  const field = played('gen9nationaldex', [
    [{ species: 'Shuckle', ability: 'Sturdy', moves: ['Bide'] }],
    [{ species: 'Shiftry', ability: 'Wind Rider', moves: ['Swords Dance', 'Tailwind'] }],
  ], wind[0], wind.slice(1), 0, seed);
  const before = published(field, seed, wind);
  assert(before.includes('|move|p2a: Shiftry|Tailwind|p2a: Shiftry'));
  assert(field.observed.includes('|move|p2a: Shiftry|Tailwind||[still]'));
  assert(verifiedReplay(before, field.observed).match);
  await check(field, before);

  // The switch request sends the move before a delayed miss edits it.
  const pivot = [['team 1', 'team 12'], ['move 1', 'move 1'], ['move 1', 'move 2'], ['move 2', 'move 3'], ['', 'switch 2']];
  const future = played('gen9ou', [
    [{ species: 'Dragapult', ability: 'Clear Body', moves: ['Dragon Dance', 'Phantom Force'] }],
    [{ species: 'Slowking', ability: 'Regenerator', moves: ['Future Sight', 'Protect', 'Chilly Reception'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }],
  ], pivot[0], pivot.slice(1), 0, seed);
  const sent = published(future, seed, pivot), line = '|move|p2a: Slowking|Chilly Reception|p2a: Slowking';
  assert(sent.includes(line) && future.observed.includes(line + '|[miss]'), sent.join('\n'));
  assert(verifiedReplay(inTodaysLines(sent), future.observed).match);
  assert.deepEqual(inTodaysLines(future.observed), future.observed);
  await check(future, inTodaysLines(sent));

  // The earlier move left a status instead of a miss, then its
  // user switched out before the failed release.
  const status = [['team 1', 'team 12'], ['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'switch 2']];
  const poison = played('gen9nationaldex', [
    [{ species: 'Pyukumuku', ability: 'Unaware', moves: ['Bide'] }],
    [{ species: 'Salazzle', ability: 'Corrosion', moves: ['Toxic'] },
      { species: 'Volbeat', ability: 'Illuminate', moves: ['Protect'] }],
  ], status[0], status.slice(1), 0, seed);
  const toxic = published(poison, seed, status);
  const changed = toxic.indexOf('|move|p2a: Salazzle|Toxic|p1a: Pyukumuku');
  assert(changed >= 0 && poison.observed[changed] === '|move|p2a: Salazzle|Toxic||[still]');
  assert(verifiedReplay(toxic, poison.observed).match);
  assert(!verifiedReplay(toxic.with(changed, '|move|p2a: Salazzle|Toxic|p2a: Salazzle'), poison.observed).match);
  await check(poison, toxic);
};
