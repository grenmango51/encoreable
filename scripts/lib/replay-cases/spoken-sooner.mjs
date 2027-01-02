import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inTodaysLines } from '../older-logs.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

// What older versions printed sooner than the pinned Showdown does.
export default function ({ played }) {
  const on = (observed, date) => observed.map(line => (line.startsWith('|t:|') ? `|t:|${date / 1000}` : line));
  const same = (older, today) => { assert.deepEqual(inTodaysLines(older), today); assert.deepEqual(inTodaysLines(today), today); };

  // A move left its hazard before anything answered its hit. Every ability and item that can is tried.
  const before = Date.UTC(2023, 5, 1), shown = new Set();
  for (const [kind, all] of [['ability', Dex.abilities.all()], ['item', Dex.items.all()]]) for (const effect of all) {
    if (!effect.onDamagingHit && !effect.onSourceDamagingHit || effect.isNonstandard === 'Future') continue;
    for (let n = 1; n < 12 && !shown.has(effect.name); n++) {
      const { observed } = played('gen9purehackmons', [
        [{ species: 'Samurott-Hisui', ability: 'Sharpness', moves: ['Ceaseless Edge', 'Stone Axe'] }],
        [{ species: 'Blissey', ability: 'Healer', moves: ['Recover'], evs: { hp: 252, def: 252 }, [kind]: effect.name }, { species: 'Chansey', ability: 'Healer', moves: ['Recover'] }],
      ], ['team 1', 'team 12'], [[`move ${1 + n % 2}`, 'move 1']], 0, `${n * 7919},${n * 1047},${n},9`);
      const today = on(observed, before), set = today.findIndex(line => line.startsWith('|-sidestart|p2: '));
      const hit = today.slice(0, set).findLastIndex(line => line.startsWith('|-damage|p2a: ') && !line.includes('[from]'));
      if (hit < 0 || set === hit + 1) continue;
      shown.add(effect.name);
      same(today.toSpliced(set, 1).toSpliced(hit + 1, 0, today[set]), today);
    }
  }
  assert(shown.size > 20 && ['Rough Skin', 'Weak Armor', 'Toxic Debris', 'Illusion', 'Jaboca Berry', 'Air Balloon'].every(name => shown.has(name)), [...shown].join());

  // An ability spoke as its holder came in, before the hazards there.
  for (const layers of [['Stealth Rock'], ['Spikes', 'Toxic Spikes'], ['Stealth Rock', 'Sticky Web', 'Toxic Spikes', 'Spikes']]) {
    const { observed } = played('gen9nationaldexag', [
      [{ species: 'Palafin', ability: 'Zero to Hero', moves: ['Flip Turn'] }, { species: 'Blissey', ability: 'Healer', moves: ['Soft-Boiled'] }],
      [{ species: 'Smeargle', ability: 'Own Tempo', moves: layers }, { species: 'Chansey', ability: 'Healer', moves: ['Soft-Boiled'] }],
    ], ['team 12', 'team 12'], [['switch 2', 'move 1'], ...layers.slice(1).map((_, k) => ['move 1', `move ${k + 2}`]), ['switch 2', 'move 1']], 0);
    const today = on(observed, Date.UTC(2022, 11, 1)), line = today.findLastIndex(line => line.endsWith('|ability: Zero to Hero'));
    const entry = today.slice(0, line).findLastIndex(line => line.startsWith('|switch|'));
    assert(line - entry > layers.length);
    same(today.toSpliced(line, 1).toSpliced(entry + 1, 0, today[line]), today);
  }

  // A hit that an ability took whole was called critical all the same.
  for (const [species, ability, taker, move] of [['Mimikyu', 'Disguise', 'Ursaluna-Bloodmoon', 'Hyper Voice'], ['Mimikyu', 'Disguise', 'Decidueye-Hisui', 'Triple Arrows']]) {
    const { observed } = played('gen9doublesou', [
      [{ species: taker, ability: taker === 'Decidueye-Hisui' ? 'Scrappy' : "Mind's Eye", moves: [move] }, { species: 'Blissey', ability: 'Healer', moves: ['Soft-Boiled'] }],
      [{ species, ability, moves: ['Swords Dance'] }, { species: 'Chansey', ability: 'Healer', moves: ['Soft-Boiled'] }],
    ], ['team 12', 'team 12'], [[`move 1${move === 'Hyper Voice' ? '' : ' 1'}, move 1`, 'move 1, move 1']], 0);
    const today = on(observed, Date.UTC(2024, 7, 4)), act = today.findIndex(line => line.startsWith(`|move|p1a: `));
    assert(today.includes(`|-activate|p2a: ${species}|ability: ${ability}`));
    for (const kind of ['crit', 'resisted']) same(today.toSpliced(act + 1, 0, `|-${kind}|p2a: ${species}`), today);
    // That of another target stays.
    const other = today.toSpliced(act + 1, 0, '|-crit|p2b: Chansey');
    same(other, other);
  }

  // One server leaves out that Dancer acts.
  const { observed } = played('gen9ou', [
    [{ species: 'Oricorio', ability: 'Dancer', moves: ['Roost'] }],
    [{ species: 'Kingambit', ability: 'Pressure', moves: ['Swords Dance'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const today = observed.filter(line => !line.startsWith('|t:|')), dancer = '|-activate|p1a: Oricorio|ability: Dancer';
  assert(today.includes(dancer));
  same(today.filter(line => line !== dancer), today);
};
