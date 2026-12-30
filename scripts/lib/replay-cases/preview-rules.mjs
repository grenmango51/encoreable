import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default async ({ played, readOff, searchReplay, bench }) => {
  const members = [...bench.slice(0, 2), ...[
    ['Espeon', 'Synchronize'], ['Glaceon', 'Ice Body'],
    ['Vaporeon', 'Water Absorb'], ['Jolteon', 'Volt Absorb'], ['Flareon', 'Flash Fire'], ['Umbreon', 'Synchronize'],
  ].map(([species, ability]) => ({ species, ability, moves: ['Protect'] }))];
  const game = played('gen9ou@@@maxteamsize=8,pickedteamsize=3', [members, members.slice(0, 3)],
    ['team 876', 'team 123'], [['move 1', 'move 1']], 0);
  assert(!formatWhenPlayed('gen9ou', game.observed).includes('maxteamsize'));
  game.observed.splice(game.observed.indexOf('|tier|[Gen 9] OU') + 1, 0, '|rated|Tournament battle');
  game.formatid = formatWhenPlayed('gen9ou', game.observed);
  assert(game.formatid.includes('maxteamsize=8'));
  const { built } = await searchReplay({ ...game, sets: readOff(game), known: [false, false], maxTrials: 3 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));

  // The validator objects to the species and separately to the item.
  // One is required by the preview, the other only by the evolution.
  for (const [species, ability, item, tier] of [
    ['Venomicon-Epilogue', 'Tinted Lens', 'Vile Vial', 'venomiconepilogue'],
    ['Crucibelle', 'Regenerator', 'Crucibellite', 'crucibellemega'],
  ]) {
    const rule = '+item:' + item.replaceAll(' ', '').toLowerCase();
    const format = 'gen9nationaldex@@@+pokemon:' + tier + ',' + rule;
    const battle = played(format, [[{ species, ability, item, moves: ['Protect'] }], [bench[0]]],
      ['team 1', 'team 1'], [[tier.endsWith('mega') ? 'move 1 mega' : 'move 1', 'move 1']], 0);
    battle.formatid = formatWhenPlayed('gen9nationaldex', battle.observed);
    assert(battle.formatid.includes(rule) && !battle.formatid.includes('+cap'), battle.formatid);
    assert.equal(readOff(battle)[0][0].item, item);
    const preview = battle.observed.slice(0, battle.observed.indexOf('|start'));
    assert.equal(formatWhenPlayed('gen9nationaldex', preview).includes(rule), !tier.endsWith('mega'));
  }

  // Only the named forme is disallowed by the National Dex set
  // callback. The other species and the rest of the rules stay put.
  for (const species of ['Vikavolt', 'Vikavolt-Totem']) {
    const format = species === 'Vikavolt' ? 'gen9nationaldex' : 'gen9nationaldex@@@+pokemon:vikavolttotem';
    const battle = played(format, [
      [{ species, ability: 'Levitate', moves: ['Protect'] }],
      [{ species: 'Slowbro', ability: 'Own Tempo', moves: ['Calm Mind'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
    battle.formatid = formatWhenPlayed('gen9nationaldex', battle.observed);
    assert.equal(battle.formatid, format);
    const sets = readOff(battle);
    assert.equal(sets[0][0].species, species);
    const { built } = await searchReplay({ ...battle, sets, known: [false, false], maxTrials: 2 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }

  // A wildcard can have just one match in the older generations
  // allowed by this format. Its ban can hide the next preview ban.
  const allowed = 'gen9nationaldex@@@+pokemon:xerneas,+pokemon:roaringmoon';
  const hidden = played(allowed, [
    [{ species: 'Slowbro', ability: 'Own Tempo', moves: ['Calm Mind'] },
      { species: 'Xerneas', ability: 'Fairy Aura', moves: ['Protect'] },
      { species: 'Roaring Moon', ability: 'Protosynthesis', moves: ['Protect'] }],
    [{ species: 'Espeon', ability: 'Synchronize', moves: ['Calm Mind'] }],
  ], ['team 123', 'team 1'], [['move 1', 'move 1']], 0);
  assert(hidden.observed.includes('|poke|p1|Xerneas-*|'));
  hidden.formatid = formatWhenPlayed('gen9nationaldex', hidden.observed);
  assert.equal(hidden.formatid, allowed);
  assert.deepEqual(readOff(hidden)[0].map(set => set.species), ['Slowbro', 'Xerneas', 'Roaring Moon']);

  // The first team can make an item forme legal without covering
  // the base species in the second team's preview.
  for (const [base, item] of [['Dialga', 'Adamant Crystal'], ['Palkia', 'Lustrous Globe']]) {
    const id = base.toLowerCase(), format = `gen9nationaldex@@@+pokemon:${id}origin,+pokemon:${id}`;
    const battle = played(format, [
      [{ species: base + '-Origin', ability: 'Pressure', item, moves: ['Protect'] }],
      [{ species: base, ability: 'Pressure', moves: ['Earth Power'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
    battle.formatid = formatWhenPlayed('gen9nationaldex', battle.observed);
    assert.equal(battle.formatid, format);
    const sets = readOff(battle);
    assert.deepEqual(sets.map(team => team[0].species), [base + '-Origin', base]);
  }

  for (const [species, ability, format] of [
    ['Landorus', 'Sand Force', 'gen9ou@@@+pokemon:landorus'],
    ['Landorus-Therian', 'Intimidate', 'gen9ou'],
  ]) {
    const { observed } = played(format, [
      [{ species, ability, moves: ['Earthquake'] }],
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
    const replay = formatWhenPlayed('gen9ou', observed);
    assert.equal(replay, format);
    assert.equal(readOff({ observed, formatid: replay })[0][0].species, species);
  }
};
