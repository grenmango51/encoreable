import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';
import { evKnowledge } from '../inference/evs.mjs';
import { evEvidence } from '../inference/evidence.mjs';

const { Teams, Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Golisopod', ability: 'Emergency Exit', moves: ['Aqua Jet'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    [{ species: 'Feraligatr', ability: 'Sheer Force', item: 'Life Orb', nature: 'Adamant',
      moves: ['Dragon Dance', 'Liquidation'], evs: { atk: 252, spe: 252 } }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 2']], 0);
  // The damage that crossed the threshold did not trigger a switch.
  // Showdown asks again at the end of the turn, with the new HP.
  assert(game.observed.includes('|-damage|p1a: Golisopod|19/100'));
  assert(!game.observed.some(l => l.includes('ability: Emergency Exit')));
  await retainsHP(game);

  // The target fell to half without taking damage. The simulator
  // passes zero to the ability, not its HP before the move.
  const split = played('gen9nationaldex', [
    [{ species: 'Golisopod', ability: 'Emergency Exit', moves: ['Aqua Jet'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    [{ species: 'Solosis', ability: 'Magic Guard', item: 'Focus Sash', level: 1, moves: ['Pain Split'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1']], 0);
  assert(split.observed.some(l => l.startsWith('|-sethp|p1a: Golisopod|50/100|')));
  assert(!split.observed.some(l => l.includes('ability: Emergency Exit')));
  await retainsHP(split);

  // A contact penalty can already have been paid when the failed
  // move snapshots the user's HP for a later ability check.
  const contact = played('gen9nationaldex', [
    [{ species: 'Golisopod', ability: 'Emergency Exit', moves: ['Substitute', 'Aqua Jet'],
      evs: { hp: 252, spe: 252 }, nature: 'Jolly' },
    { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    [{ species: 'Chesnaught', ability: 'Overgrow', moves: ['Wood Hammer', 'Spiky Shield'],
      evs: { atk: 252 }, ivs: { spe: 0 }, nature: 'Brave' }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 2', 'move 2']], 0);
  assert(contact.observed.some(l => l.startsWith('|-damage|p1a: Golisopod|38/100|')));
  assert(!contact.observed.some(l => l.includes('ability: Emergency Exit')));
  await retainsHP(contact);
};

async function retainsHP(game) {
  const { inputLog, report } = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)) });
  assert(report.complete);
  const training = { cap: 255, ivCap: 31, budget: 510 };
  const knowledge = new Map(game.sets.flatMap((team, s) => team.map((_, i) => [`p${s + 1}:${i}`, evKnowledge(training)])));
  const result = await evEvidence({ inputLog, observed: game.observed, channel: game.channel,
    knowledge, hidden: {}, natures: Dex.natures.all().map(n => n.name) });
  const user = result.recs.find(r => r.id === 'p1:0');
  assert(user.keys.includes(94), 'The original HP investment must survive.');
}
