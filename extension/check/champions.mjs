import { battleLines } from '../../scripts/lib/protocol.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { cardsToTeam, interpret, formats } from '../src/champions/model.mjs';
import { alignEffects, endpointErrors } from '../src/champions/protocol.mjs';
import { protocolMoves, simulate } from '../src/champions/simulation.mjs';
import { scanner } from '../src/champions/scan.mjs';
import { raster, videoRaster } from '../src/champions/ocr.mjs';
import { connect, launchChrome } from './harness.mjs';

const { Teams, BattleStream } = createRequire(import.meta.url)('pokemon-showdown');
const message = (time, text) => ({ kind: 'message', time, text });
const hud = (time, side, slot, owner, text) => ({ kind: 'hp', time, side, slot, owner, text });
const field = text => ({ text, confidence: 90 });
const card = name => ({
  species: field(name),
  moves: ['Iron Defense', 'Body Press', 'Pratect', 'Amnesia'].map(field),
  item: field('Leftovers'),
  ability: field('Clear Body'),
});
const stats = name => ({
  species: field(name),
  points: [32, 0, 10, 0, 24, 0].map((n, i) => ({
    text: String(n),
    gauge: n,
    sign: i === 2 ? 1 : i === 3 ? -1 : 0,
  })),
});

export async function run({ dist, headful }) {
  const format = formats[0],
    teams = ['', ''];
  const cards = [
    { stats: true, slots: [stats('Registeel')] },
    { stats: false, slots: [card('Registeel')] },
  ];
  const set = Teams.import(cardsToTeam(format, cards).text)[0];
  assert.equal(set.nature, 'Impish');
  assert.equal(set.evs.spd, 24);
  assert.equal(set.moves[2], 'Protect');
  const mismatch = cardsToTeam(format, [{ stats: true, slots: [stats('Dragonite')] }, cards[1]]);
  assert.ok(mismatch.warnings.some(w => w.includes('match stats')));
  const events = [
    message(1, 'Opponent sent out Incineroar and Espathra!'),
    message(4, 'Go! Registeel and Kangaskhan!'),
    { kind: 'decision', time: 8 },
    hud(8, 0, 0, 'Registeel', '187/187'),
    hud(8, 1, 1, 'Espathra', '100'),
    message(11, 'Kangaskhan used Fake Out!'),
    message(11.5, 'Kangaskhan used Fake Out!'),
    hud(12, 1, 1, 'Espathra', '80%'),
    message(14, 'The opposing Incineroar used Fake Out!'),
    hud(15, 0, 1, 'Kangaskhan', '193/212'),
    message(18, 'Registeel used Iron Defense!'),
  ];
  const v = interpret(format, events, 'auto', teams);
  assert.equal(v.timeline.split('\n').length, 3);
  assert.match(v.timeline, /Fake Out \| Espathra/);
  assert.equal(v.hp[0].value, '187/187');
  assert.equal(v.hp[1].value, '100%');
  const conflict = interpret(
    format,
    [
      { kind: 'decision', time: 1 },
      hud(1, 1, 1, 'Dragonite', '100'),
      hud(1.5, 1, 1, 'Dragonite', '100'),
      hud(2, 1, 1, 'Dragonite', '10'),
    ],
    'auto',
    teams,
  );
  assert.deepEqual(
    conflict.hp.map(h => h.opening),
    [true, true, false],
  );
  assert.ok(Object.values(conflict.hpWarnings).some(w => w.includes('conflicting HP')));
  // Two partial send-outs must not slide the second lead into slot one.
  // A legible numerator can be used without assuming a maximum.
  const cropped = interpret(
    format,
    [
      message(1, 'Go! Rillaboom and ???!'),
      message(2, 'Go! ??? and Gengar!'),
      hud(3, 0, 0, '???', '206/'),
      { kind: 'decision', time: 3.3 },
      hud(3.3, 0, 1, '???', '154/'),
      hud(3.6, 0, 0, 'Rillaboom', '202/206'),
      message(7, 'Gengar used Protect!'),
    ],
    'phone',
  );
  assert.deepEqual(
    cropped.hp.filter(x => x.opening).map(x => [x.species, x.value]),
    [
      ['Gengar', '154/?'],
      ['Rillaboom', '202/206'],
    ],
  );
  assert.ok(cropped.hp[0].bySlot);
  const tie = interpret(
    format,
    [
      message(1, 'Go! Heatran and Greninja!'),
      { kind: 'decision', time: 2 },
      hud(2, 0, 0, '???', '18/'),
      hud(3, 0, 0, '???', '196/'),
      message(7, 'Greninja used Protect!'),
      { kind: 'decision', time: 10 },
      hud(10, 0, 0, '???', '196/'),
    ],
    'auto',
  );
  assert.deepEqual(
    tie.hp.map(h => [h.value, h.opening]),
    [
      ['18/?', false],
      ['196/?', true],
      ['196/?', true],
    ],
  );
  assert.ok(tie.hp[0].alternative);
  const broadcast = interpret(
    format,
    [hud(0, 0, 0, 'Registeel', '59%'), hud(0, 1, 1, 'Espathra', '100%')],
    'broadcast',
    teams,
  );
  assert.equal(broadcast.hp[0].value, '59%');
  const publicOpening = interpret(
    format,
    [
      message(0, 'Opponent sent out Dragonite and Kingambit!'),
      message(2, 'Go! Charizard and Garchomp!'),
      hud(6, 0, 0, 'Charizard', '100%'),
      hud(6, 1, 1, 'Kingambit', '100%'),
      hud(6.7, 1, 0, 'Dragonite', '90%'),
      hud(8, 1, 0, 'Dragonite', '90%'),
      message(15, 'Charizard used Heat Wave!'),
    ],
    'broadcast',
    teams,
  );
  assert.deepEqual(publicOpening.order, ['Charizard, Garchomp', 'Dragonite, Kingambit']);
  assert.ok(publicOpening.hp.every(h => h.opening));
  assert.deepEqual(publicOpening.times, [15]);
  assert.ok(conflict.hp.at(-1).alternative);
  const hits = protocolMoves(
    [
      '|switch|p2a: Gliscor|Gliscor, L50|100/100',
      '|switch|p2b: Archaludon|Archaludon, L50|100/100',
      '|move|p1a: Garchomp|Rock Slide|p2b: Archaludon|[spread] p2a',
      '|switch|p2a: Baxcalibur|Baxcalibur, L50|100/100',
      '|move|p1a: Garchomp|Rock Slide|p2b: Archaludon|[spread] p2a,p2b',
    ],
    new Map(),
  );
  assert.ok(hits[0].targets.has('gliscor'));
  assert.ok(!hits[1].targets.has('gliscor') && hits[1].targets.has('baxcalibur'));
  const cues = interpret(
    format,
    [
      ...events,
      message(19, 'A critical hit on the opposing Espathra!'),
      { kind: 'decision', time: 22 },
      message(24, 'Registeel, came back!'),
      message(26, 'Go! Dragonite!'),
      message(27, 'The battle has ended due to a forfeit.'),
      message(29, 'You defeated Pat!'),
    ],
    'phone',
    teams,
  );
  assert.equal(cues.winner, 0);
  assert.equal(cues.forfeit, true);
  assert.equal(cues.critical[0].species, 'Espathra');
  assert.match(cues.timeline, /2 \| P1 \| Registeel \| switch \| Dragonite/);
  const ending = interpret(
    format,
    [
      message(4, 'The battle has ended due 2 forfeit.'),
      { ...message(5, 'You defs-'), confidence: 55, alternatives: [{ text: 'You defeated Pat!', confidence: 46 }] },
    ],
    'phone',
  );
  assert.equal(ending.forfeit, true);
  assert.equal(ending.winner, 0);
  const switched = interpret(
    format,
    [
      ...events,
      { kind: 'decision', time: 23 },
      message(29, 'Opponent withdrew Incineroar!'),
      message(31, 'Opponent sent out Rillaboom!'),
    ],
    'switch',
    teams,
  );
  assert.match(switched.timeline, /2 \| P2 \| Incineroar \| switch \| Rillaboom/);
  // Visible messages become partial protocol constraints before choosing
  // teams. Do not lose the recipient, confuse starting an effect with its
  // later damage, or choose one of two indistinguishable statuses.
  const seeded = interpret(
    format,
    [
      message(1, 'Gengar used Leech Seed!'),
      message(3, 'The opposing Gyarados was seeded!'),
      message(3.5, 'The opposing Gyarados was seeded!'),
      message(5, 'The opposing Gyarados’s health is sapped'),
      message(5, 'by Leech Seed!'),
      message(6, 'Gengar was hurt by poison!'),
      message(7, 'Gengar’s Attack, Sp. Atk, and Speed rose!'),
      message(8, 'The opposing Gyarados and the opposing Dragonite’s Attack fell!'),
      message(10, 'The opposing Gyarados flinched and couldn’t move!'),
      message(11, 'Gengar knocked off the opposing Gyarados’s Leftovers!'),
      { ...message(13, 'An unfamiliar banner needs review!'), confidence: 92 },
    ],
    'auto',
  );
  assert.match(seeded.timeline, /Leech Seed \| Gyarados/);
  assert.equal(seeded.effects.length, 10);
  assert.equal(seeded.effects[0].until, 3.5);
  assert.deepEqual(seeded.effects[2].alternatives.map(a => a.effect).sort(), ['psn', 'tox']);
  assert.equal(seeded.hints[1].find(s => s.species === 'Gyarados').item, 'Leftovers');
  assert.equal(seeded.unread[0].time, 13);
  const lines = [
    '|turn|1',
    '|move|p1a: Gengar|Leech Seed|p2a: Gyarados',
    '|-start|p2a: Gyarados|move: Leech Seed',
    '|-damage|p2a: Gyarados|76/100|[from] Leech Seed|[of] p1a: Gengar',
    '|-damage|p1a: Gengar|150/160 tox|[from] psn',
    '|-boost|p1a: Gengar|atk|1',
    '|-boost|p1a: Gengar|spa|1',
    '|-boost|p1a: Gengar|spe|1',
    '|-unboost|p2a: Gyarados|atk|1',
    '|-unboost|p2b: Dragonite|atk|1',
    '|cant|p2a: Gyarados|flinch',
    '|-enditem|p2a: Gyarados|Leftovers|[from] move: Knock Off|[of] p1a: Gengar',
  ];
  assert.deepEqual(alignEffects(lines, seeded.effects), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(
    alignEffects(
      lines.map(l => l.replace('p2a: Gyarados', 'p1b: Gyarados')),
      seeded.effects,
    )[0],
    null,
  );
  const noisy = interpret(
    format,
    [
      message(1, 'Aegislash used King’s Shield!'),
      {
        ...message(3, 'The opposing Rillaboom used High Hoepowet!'),
        confidence: 61,
        alternatives: [{ text: 'The opposmg Rillaboom led High Horsepower!', confidence: 36 }],
      },
      message(7, 'The opposing Golisopodlsed Leech Life!'),
    ],
    'phone',
  );
  assert.match(noisy.timeline, /King's Shield/);
  assert.match(noisy.timeline, /Rillaboom \| High Horsepower/);
  assert.match(noisy.timeline, /Golisopod \| Leech Life/);
  const followup = interpret(
    format,
    [
      message(1, 'Incineroar used Parting Shot!'),
      message(3, "The opposing Golisopod's Attack and Sp. Atk fell!"),
      message(5, 'Regieleki hung on using its Focus Sash!'),
      message(7, "The opposing Mimikyu's disguise was busted!"),
      message(9, "The opposing Golisopod's perish count fell to 3!"),
    ],
    'auto',
  );
  assert.match(followup.timeline, /Parting Shot \| Golisopod/);
  assert.equal(followup.hints[0].find(s => s.species === 'Regieleki').item, 'Focus Sash');
  const log = [
    '|turn|1',
    '|-unboost|p2a: Golisopod|atk|1',
    '|-unboost|p2a: Golisopod|spa|1',
    '|-enditem|p1b: Regieleki|Focus Sash',
    '|-activate|p2b: Mimikyu|ability: Disguise',
    '|-start|p2a: Golisopod|perish2',
    '|-start|p2a: Golisopod|perish3',
  ];
  assert.deepEqual(alignEffects(log, followup.effects), [1, 2, 3, 4, 6]);
  const guarded = interpret(
    format,
    [
      message(1, 'The opposing Golisopod used Leech Life!'),
      message(3, 'Primarina protected itseflll'),
      message(6, 'Heatran used Heat Wave!'),
      message(8, "It's super effective on the opposing Lucario and Sinistcha!"),
    ],
    'phone',
  );
  assert.match(guarded.timeline, /Leech Life \| Primarina/);
  assert.deepEqual(
    guarded.effects.slice(-2).map(e => e.alternatives[0].side),
    [1, 1],
  );
  const names = interpret(
    format,
    [
      message(1, 'Go! River and Gengar!'),
      message(2, 'River used Protect!'),
      message(4, 'The opposing River used Protect!'),
    ],
    'auto',
    ['River (Greninja)\n- Protect', 'River (Heatran)\n- Protect'],
  );
  assert.match(names.timeline, /P1 \| Greninja \| Protect/);
  assert.match(names.timeline, /P2 \| Heatran \| Protect/);
  const inferred = interpret(
    format,
    [message(1, 'Sasuke used Gunk Shot!'), { kind: 'decision', time: 4 }, message(6, 'Sasuke used Water Shuriken!')],
    'auto',
  );
  assert.match(inferred.timeline, /Greninja \| Water Shuriken/);
  assert.ok(inferred.warnings.some(x => x.includes('nickname')));
  assert.equal(interpret(format, [message(1, 'Sasuke used Protect!')], 'phone').timeline, '');
  // The menu identifies the nickname but only the banner records a move.
  const menu = interpret(
    format,
    [
      message(1, 'Ge! Froslass and Tumbleweed!'),
      {
        kind: 'moves',
        time: 3,
        owner: 'Tumbleweed',
        moves: ['Moonblast', 'Tailwind', 'Fake Tears', 'Encore'].map(field),
      },
      message(5, 'Tumbleweed used Tailwind!'),
    ],
    'auto',
  );
  assert.equal(menu.timeline, '1 | P1 | Whimsicott | Tailwind |');
  assert.equal(menu.order[0], 'Froslass, Whimsicott');
  const nickname = [
    message(1, 'Flex used Fake Out!'),
    { kind: 'decision', time: 4 },
    message(7, 'Flex used Grassy Glide!'),
  ];
  assert.equal(interpret(format, nickname, 'auto').timeline, '');
  const hpAlias = interpret(
    format,
    [hud(0, 0, 0, 'Flax', '207/207'), hud(0.5, 0, 0, 'Flex', '207/207'), ...nickname],
    'auto',
  );
  assert.match(hpAlias.timeline, /Rillaboom \| Grassy Glide/);
  const former = interpret(
    format,
    [
      message(1, 'The battle has ended due to a forfeit.'),
      message(2, 'You defeated Pat!'),
      message(5, 'Go! Indeedee and Garchomp!'),
      message(7, 'Alex sent out Gengar and Whimsicott!'),
      message(9, 'Indeedee used Follow Me!'),
    ],
    'auto',
  );
  assert.equal(former.forfeit, false);
  assert.equal(former.winner, undefined);
  const form = simulate({ ...former, format, teams, layout: 'auto', attempts: 1, date: '2026-12-20' }).recording;
  assert.match(form.champions.teams[0], /Indeedee-F/);
  assert.ok(form.champions.warnings.some(w => w.includes('check form')));
  assert.equal(form.champions.matched, 1);
  // Both forms learn this move. The repeated maximum distinguishes them.
  const byMaximum = {
    ...former,
    format,
    teams,
    layout: 'auto',
    attempts: 1,
    date: '2026-12-20',
    timeline: former.timeline.replace('Follow Me', 'Trick Room'),
    hp: [1, 2].map(time => ({ time, turn: 1, opening: true, side: 0, species: 'Indeedee', value: '177/177' })),
  };
  const maxForm = simulate(byMaximum).recording.champions;
  assert.match(maxForm.teams[0], /Indeedee-F/);
  assert.equal(maxForm.matchedHP, 1);
  const knownForm = simulate({ ...byMaximum, teams: ['Indeedee\n- Trick Room', ''] }).recording.champions;
  assert.doesNotMatch(knownForm.teams[0], /Indeedee-F/);
  // Several adjacent phone captions can lose the boundary before “used”.
  assert.match(
    interpret(format, [message(1, 'ore wpposing Tatsugini used Muddy Water!')], 'auto').timeline,
    /P2 \| Tatsugiri \| Muddy Water/,
  );
  const joined = interpret(
    format,
    [
      message(1, 'Alex seol oul Golisopod the Peckish and Rillaboom!'),
      message(5, 'The opposing RillaboomiBed Grassy Glide!'),
      message(9, 'The opposing Golisopodsed Leech Life!'),
      message(11, 'The opposing Golisopod protected itself!'),
      { kind: 'decision', time: 16 },
      {
        ...message(20, 'The oppasing Rillaboom sed High orepoweH ;'),
        alternatives: [{ text: 'The cppaonrg Rilaboo~ vued High Howsepawer!' }],
      },
      {
        ...message(25, 'The battle Fas ended due to a ore'),
        alternatives: [{ text: 'The battle has ended due a forfeit.' }],
      },
      message(27, 'You defeated Alex!'),
    ],
    'auto',
  );
  assert.equal(joined.order[1], 'Golisopod, Rillaboom');
  assert.deepEqual(
    joined.timeline.split('\n').map(l => l.split('|')[3].trim()),
    ['Grassy Glide', 'Leech Life', 'High Horsepower'],
  );
  assert.equal(joined.forfeit, true);
  assert.equal(joined.winner, 0);
  const named = interpret(
    format,
    [
      message(1, 'Jay sent out Bloom and Rillaboom!'),
      message(2, "The opposing Bloom's Meganiumite is reacting to Jay’s Omni Ring!"),
      message(5, 'The opposing Bloom used Dazzling Gleam!'),
    ],
    'auto',
  );
  assert.match(named.timeline, /Meganium \| Dazzling Gleam/);
  const opening = [
    message(1, 'Jay sent out Cotton and Stone!'),
    message(2, 'Go! Swampert and Pelipper!'),
    message(3, 'The battlefield got weird!'),
    message(4, "It traced Swampert's Torrent!"),
    message(9, 'The opposing Cotton used Follow Me!'),
    message(11, 'The opposing Stone used Trick Room!'),
    { kind: 'decision', time: 14 },
    message(16, 'The opposing Cotton used Light Screen!'),
    message(17, 'The opposing Stone used Protect!'),
    { kind: 'decision', time: 19 },
    message(21, 'The opposing Stone used Expanding Force!'),
  ];
  const byOpening = interpret(format, opening, 'auto');
  assert.equal(byOpening.order[1], 'Indeedee, Gardevoir');
  const unconfirmed = interpret(
    format,
    opening.filter(e => e.time !== 3 && e.time !== 4),
    'auto',
  );
  assert.equal(unconfirmed.order[1], '');
  const corrected = interpret(format, opening, 'auto', ['', ''], { names: { '1/cotton': 'Clefable' } });
  assert.match(corrected.timeline, /Clefable \| Follow Me/);
  const blurredEffects = interpret(
    format,
    [
      message(1, 'Garchomp used Outrage!'),
      message(2, 'Garchomp became confused due to fatigue!'),
      message(3, 'The opposing Staraptor was damaged by the recail!'),
      message(5, 'The opposing Staraptor is bulfeted by the sandstorm!'),
      message(7, 'The opposing Staraptor fzinted!'),
    ],
    'auto',
  );
  assert.equal(blurredEffects.timeline.split('\n').length, 1);
  assert.ok(!blurredEffects.warnings.some(w => w.includes('Check move')));
  assert.deepEqual(
    blurredEffects.effects.slice(0, 3).map(e => e.alternatives[0].effect),
    ['confusion', 'recoil', 'sandstorm'],
  );
  assert.equal(blurredEffects.faints[0].species, 'Staraptor');
  const recovered = interpret(
    format,
    [
      message(1, 'Go! Tyranitar and Garchomp!'),
      { kind: 'decision', time: 4 },
      hud(4, 0, 0, 'Tyranitar', '193/143'),
      hud(16, 0, 0, 'Tyranitar', '193/193'),
      message(19, 'Tyranitar used Rock Slide!'),
    ],
    'auto',
  );
  assert.deepEqual(
    recovered.hp.filter(h => h.opening).map(h => h.value),
    ['193/193'],
  );
  const gap = interpret(
    format,
    [
      message(1, 'Go! Gengar and Whimsicott!'),
      message(2, 'Gengar used Protect!'),
      { kind: 'decision', time: 5 },
      hud(5, 0, 1, 'Dragonite', '170/170'),
      message(9, 'Dragonite used Protect!'),
    ],
    'auto',
  );
  assert.ok(gap.warnings.some(w => w.includes('visible entrance')));
  assert.doesNotMatch(gap.timeline, /switch/);
  const blurry = interpret(
    format,
    [
      message(1, 'Go! Heatran and Greninja!'),
      message(4, 'Heatran, come back!'),
      message(6, 'Go! Latios!'),
      message(7, 'Go Latico'),
      message(9, 'Latics used Luster Purge!'),
    ],
    'auto',
  );
  assert.match(blurry.timeline, /Latios \| Luster Purge/);
  assert.doesNotMatch(blurry.timeline, /Latias/);
  const similar = interpret(format, [message(1, 'Go! Latios and Latias!'), message(3, 'Latias used Protect!')], 'auto');
  assert.match(similar.timeline, /Latias \| Protect/);
  const twoHits = interpret(
    format,
    [
      message(1, 'Gengar used Shadow Ball!'),
      hud(2, 1, 1, 'Dragonite', '93%'),
      hud(3, 1, 1, 'Dragonite', '76%'),
      message(4, 'The opposing Dragonite is buffeted by the sandstorm!'),
      hud(5, 1, 1, 'Dragonite', '70%'),
    ],
    'auto',
  );
  assert.equal(twoHits.endpoints[0].value, '76%');
  const landed = interpret(
    format,
    [
      message(1, 'The opposing Gengar used Taunt!'),
      message(2, 'Sneasler fell for the taunt!'),
      hud(3, 0, 0, 'Salamence', '160/160'),
      hud(3, 0, 1, 'Sneasler', '152/152'),
    ],
    'auto',
  );
  assert.match(landed.timeline, /Taunt \| Sneasler/);
  const change = interpret(
    format,
    [message(1, 'Gengar used Shadow Ball!'), hud(3, 1, 1, 'Dragonite', '92%'), hud(3.5, 1, 1, 'Dragonite', '76%')],
    'auto',
  );
  assert.equal(change.endpoints[0].value, '76%');
  assert.deepEqual(
    endpointErrors(
      [
        '|turn|1',
        '|move|p1a: Gengar|Shadow Ball|p2b: Dragonite',
        '|-damage|p2b: Dragonite|76/100',
        '|-damage|p2b: Dragonite|70/100|[from] psn',
      ],
      change.endpoints,
    ),
    ['76%'],
  );
  assert.deepEqual(endpointErrors(lines, change.endpoints), [null]);
  const options = { ...v, format, teams, date: '2026-12-11', attempts: 2 };
  const { recording } = simulate(options);
  assert.ok(!recording.inputLog.some(line => line.startsWith('>force')));
  const concession = simulate({ ...options, forfeit: cues.forfeit, winner: cues.winner }).recording;
  assert.equal(concession.inputLog.at(-1), '>forcewin p1');
  assert.equal(concession.champions.simulatedWinner, 0);
  assert.ok(!simulate({ ...options, winner: 0 }).recording.inputLog.some(line => line.startsWith('>force')));
  assert.equal(recording.champions.completed, 1);
  assert.equal(recording.champions.count, 3);
  assert.ok(Number.isInteger(recording.champions.matchedHP));
  assert.ok(recording.champions.matchedHP <= recording.champions.checkedHP);
  assert.ok(!recording.inference && !recording.reconstructed);
  const stream = new BattleStream({ keepAlive: true });
  for (const line of recording.inputLog) await stream.write(line);
  assert.equal(stream.battle.turn, recording.turns);
  assert.deepEqual(battleLines(stream.battle.getDebugLog()), battleLines(recording.log));
  stream.destroy();
  assert.throws(() => simulate({ ...options, timeline: '>eval 1' }), /action line/);
  // Preserve the measured viewport through dark scenes but never
  // carry a crop into the next video or an explicit manual crop.
  const footage = videoRaster(),
    pixels = new Uint8Array(640 * 360 * 4);
  pixels.fill(120, 640 * 4 * 18, 640 * 4 * 342);
  assert.equal(footage(pixels, 640, 360).w, 2133);
  assert.equal(raster(pixels, 640, 360).w, 1920);
  pixels.fill(0);
  assert.equal(footage(pixels, 640, 360).w, 2133);
  assert.equal(videoRaster()(pixels, 640, 360).w, 1920);
  pixels.fill(120);
  assert.equal(footage(pixels, 640, 360).w, 1920);
  pixels.fill(0, 0, 640 * 4 * 18);
  assert.equal(footage(pixels, 640, 360).w, 1920);
  const empty = raster(new Uint8Array(640 * 360 * 4), 640, 360);
  assert.deepEqual(scanner(() => assert.fail('blank frame'))(empty, 0), []);
  console.log('  [PASS] Team cards, player and public HP, move targets, switches and replayable simulator choices');

  // Load both workers in a real MV3 page. A generated line of plain text
  // exercises WASM, language loading and canvas transfers without game art.
  const chrome = await launchChrome({ headful, extension: dist });
  try {
    const target = await (
      await fetch(
        'http://127.0.0.1:' + chrome.port + '/json/new?chrome-extension://' + chrome.extensionId + '/champions.html',
        { method: 'PUT' },
      )
    ).json();
    const page = await connect(chrome.port, target);
    await page.send('Runtime.enable');
    await page.waitFor('!!document.querySelector("#team0")', 15000);
    const result = await page.evaluate(`(async()=>{
      const worker=new Worker('ocr-worker.js');
      const c=new OffscreenCanvas(1920,1080),ctx=c.getContext('2d');
      ctx.fillStyle='#111';ctx.fillRect(0,0,1920,1080);
      ctx.fillStyle='#aaa';ctx.font='36px sans-serif';ctx.fillText('Registeel used Iron Defense!',308,834);
      ctx.fillStyle='#ffed22';ctx.fillText('A critical hit!',308,886);ctx.fillStyle='#fff';
      ctx.font='italic 31px sans-serif';ctx.fillText('Registeel',47,982);
      ctx.font='bold italic 42px sans-serif';ctx.fillText('41',158,1043);
      ctx.font='italic 22px sans-serif';ctx.fillText('%',226,1043);
      const bitmap=c.transferToImageBitmap();
      const reply=await new Promise((resolve,reject)=>{
        worker.onmessage=e=>resolve(e.data);worker.onerror=e=>reject(Error(e.message));
        worker.postMessage({id:1,bitmap,reset:true,time:1,layout:'broadcast'},[bitmap]);
      });
      worker.terminate();
      return reply;
    })()`);
    assert.ifError(result.error);
    // A lower-confidence threshold can be the only readable line.
    // Test the action that reaches the draft, including actor identity.
    assert.match(
      interpret(format, result.result, 'broadcast').timeline,
      /Registeel \| Iron Defense/,
      JSON.stringify(result),
    );
    assert.ok(
      result.result.some(r => r.kind === 'message' && /critical hit/i.test(r.text)),
      JSON.stringify(result),
    );
    assert.ok(
      result.result.some(r => r.kind === 'hp' && r.side === 0 && r.text === '41'),
      JSON.stringify(result),
    );
    await page.evaluate(`(()=>{
      const fields=Object.fromEntries([...document.querySelectorAll('input,textarea,select')].map(e=>[e.id,e.value]));
      fields.order0='Salamence, Tyranitar';
      fields.order1='Greninja, Archaludon';
      fields.timeline='1 | P2 | Greninja | Ice Beam |';
      const draft={championsDraft:1,fields,events:[{kind:'message',time:4,text:'The opposing Greninja used Ice Beam!'}]};
      const inputs=new DataTransfer();
      inputs.items.add(new File([JSON.stringify(draft)],'test.champions.json'));
      const load=document.querySelector('#load');
      load.files=inputs.files;
      load.dispatchEvent(new Event('change'));
    })()`);
    await page.waitFor('!!document.querySelector("#clips select:not(:disabled)")', 30000);
    const edited = await page.evaluate(`(()=>{
      const target=document.querySelector('#clips select');
      target.value='Salamence';
      target.dispatchEvent(new Event('change'));
      return document.querySelector('#timeline').value;
    })()`);
    assert.equal(edited, '1 | P2 | Greninja | Ice Beam | Salamence');
    await page.evaluate("document.querySelector('#build').click()");
    await page.waitFor('!document.querySelector("#build").disabled', 60000);
    assert.equal(
      await page.evaluate('document.querySelector("#result").hidden'),
      false,
      await page.evaluate('document.querySelector("#status").textContent'),
    );
    page.close();
    console.log('  [PASS] Local English OCR and simulation in the packaged Champions importer');
  } finally {
    await chrome.close();
  }
  return true;
}
