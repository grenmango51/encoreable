import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import './install-showdown-config.mjs';
import { ACTION_KINDS } from './lib/inference/speed.mjs';

const require = createRequire(import.meta.url);

// 1. Provision to ensure config exists
import './provision-local-server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const RUNTIME_DIR = path.join(process.cwd(), 'runtime');
const configPath = path.join(RUNTIME_DIR, 'config', 'config.js');
const QUEUE = 'runtime/sim/battle-queue.ts';
const queuePath = path.join(RUNTIME_DIR, 'sim', 'battle-queue.ts');

/**
 * The kinds of action the simulator queues, read off its own source: the keys
 * of the order table `resolveAction` gives each kind, and the kinds it lets
 * through with none, which sort at the moves' 200. Null when either is not
 * where it was, or holds anything but plain names: the simulator changed, and
 * this reading has to be looked at again rather than pass on part of it.
 */
function queuedKinds(source) {
  const table = /const orders\b[^=]*=\s*\{([^}]*)\};/.exec(source);
  if (!table) return null;
  const free = /if \(!\[([^\]]*)\]\.includes\(action\.choice\)\)/.exec(source.slice(table.index));
  if (!free) return null;
  const kinds = [];
  for (const raw of table[1].split('\n')) {
    const line = raw.replace(/\/\/.*/, '').trim();
    if (!line) continue;
    const entry = /^(\w+)\s*:\s*\d+\s*,?$/.exec(line);
    if (!entry) return null;
    kinds.push(entry[1]);
  }
  for (const raw of free[1].split(',')) {
    const entry = /^'(\w+)'$/.exec(raw.trim());
    if (!entry) return null;
    kinds.push(entry[1]);
  }
  return kinds.length ? kinds : null;
}

/**
 * What does not agree between the kinds the simulator queues and the order
 * reader's two lists (`ACTION_KINDS`, speed.mjs), one message per kind. A kind
 * on neither list is one whose order is skipped without a word, as faint
 * replacements' was; a listed kind the simulator no longer queues means the
 * lists were written for another Showdown.
 */
function actionKindFailures(source, { read, ignored }) {
  const queued = queuedKinds(source);
  if (!queued) {
    return [`the action order table (resolveAction's \`orders\`, and the kinds it lets through with none) is not where scripts/local-check.mjs reads it in ${QUEUE}. The simulator changed: find the table and fix the reading there.`];
  }
  const out = [];
  const listed = new Set([...read, ...Object.keys(ignored)]);
  for (const kind of read) {
    if (Object.hasOwn(ignored, kind)) out.push(`speed.mjs lists the action kind '${kind}' both as read and as ignored. Keep one.`);
  }
  for (const [kind, why] of Object.entries(ignored)) {
    if (typeof why !== 'string' || !why.trim()) out.push(`speed.mjs ignores the action kind '${kind}' without saying why. Give the reason beside it in ACTION_KINDS.ignored.`);
  }
  for (const kind of queued) {
    if (!listed.has(kind)) out.push(`the simulator queues the action kind '${kind}' (${QUEUE}), and speed.mjs neither reads its order nor lists it as ignored. Read it there, or add it to ACTION_KINDS.ignored with why skipping it loses no order.`);
  }
  for (const kind of listed) {
    if (!queued.includes(kind)) out.push(`speed.mjs lists the action kind '${kind}' as ${read.includes(kind) ? 'read' : 'ignored'}, but the simulator no longer queues it (${QUEUE}). Find what took its place, classify that in speed.mjs, and drop '${kind}'.`);
  }
  return out;
}

if (fs.existsSync(configPath)) {
  const content = fs.readFileSync(configPath, 'utf-8');
  if (!content.includes("'127.0.0.1'") && !content.includes('"127.0.0.1"')) {
    console.error('FAIL: bindaddress is not 127.0.0.1');
    process.exit(1);
  }
} else {
  console.error('FAIL: config.js not found.');
  process.exit(1);
}

// Every action kind the simulator queues is one the order reader reads or sets
// aside on purpose
if (!fs.existsSync(queuePath)) {
  console.error(`FAIL: ${QUEUE} not found.`);
  process.exit(1);
}
const kindFailures = actionKindFailures(fs.readFileSync(queuePath, 'utf-8'), ACTION_KINDS);
if (kindFailures.length) {
  for (const failure of kindFailures) console.error(`FAIL: ${failure}`);
  process.exit(1);
}
console.log(`PASS: every action kind the simulator queues is read (${ACTION_KINDS.read.length}) or ignored with a reason (${Object.keys(ACTION_KINDS.ignored).length}) by the order reader.`);

// Test format loading dynamically from the provisioned runtime
import('file://' + path.join(RUNTIME_DIR, 'dist', 'sim', 'dex.js')).then((mod) => {
  const Dex = mod.default.Dex;
  const format = Dex.formats.get('gen9championsvgc2026regmc');
  if (!format.exists) {
    console.error('FAIL: Format gen9championsvgc2026regmc not found in the simulator.');
    process.exit(1);
  }
  const md = Dex.formats.get('gen9championsvgc2026regmd');
  const bo3 = Dex.formats.get('gen9championsvgc2026regmdbo3');
  if (!md.exists || !bo3.exists) {
    console.error('FAIL: Format gen9championsvgc2026regmd is not loaded from config/custom-formats.js.');
    process.exit(1);
  }
  const { TeamValidator } = require('pokemon-showdown');
  const failures = regMdFailures(TeamValidator);
  if (failures.length) {
    for (const failure of failures) console.error(`FAIL: ${failure}`);
    process.exit(1);
  }
  console.log('PASS: loopback configuration and format verification successful.');
  process.exit(0);
}).catch(err => {
  console.error('Error verifying format:', err);
  process.exit(1);
});

/**
 * Reg M-D keeps the December roster the pin still marks Past or Future, and
 * Reg M-C does not. The balance numbers stay on the Champions mod; Reg M-B
 * keeps the old ones.
 */
function regMdFailures(TeamValidator) {
  const { Dex } = require('pokemon-showdown');
  const mc = Dex.forFormat('gen9championsvgc2026regmc');
  const md = Dex.forFormat('gen9championsvgc2026regmd');
  const out = [];
  const blank = (dex, species, extra = {}) => {
    const s = dex.species.get(species);
    return {
      name: s.name, species: s.name, item: '', ability: Object.values(s.abilities)[0] || '',
      moves: [], nature: 'Serious', evs: {}, ivs: {}, level: 50, ...extra,
    };
  };
  const mcV = new TeamValidator('gen9championsvgc2026regmc');
  const mdV = new TeamValidator('gen9championsvgc2026regmd');
  const brought = [
    'Grumpig', 'Flygon', 'Zangoose', 'Seviper', 'Kecleon', 'Regirock', 'Regice', 'Registeel',
    'Latias', 'Latios', 'Porygon-Z', 'Heatran', 'Regigigas', 'Cryogonal', 'Cobalion', 'Terrakion',
    'Virizion', 'Greninja-Bond', 'Regieleki', 'Regidrago', 'Grafaiai', 'Flamigo', 'Dondozo',
    'Tatsugiri', 'Tatsugiri-Droopy', 'Tatsugiri-Stretchy',
  ];
  for (const name of brought) {
    const s = md.species.get(name);
    const set = blank(md, name);
    const why = mdV.checkSpecies(set, s, s, {});
    if (why) out.push(`${name} is not legal in Reg M-D: ${why}`);
    const old = mc.species.get(name);
    if (!mcV.checkSpecies(blank(mc, name), old, old, {})) out.push(`${name} became legal in Reg M-C`);
  }
  const holder = md.species.get('Heatran');
  for (const itemName of ['Choice Band', 'Choice Specs', 'Toxic Orb', 'Flame Orb', 'Weakness Policy', 'Assault Vest', 'Adrenaline Orb', 'Mirror Herb', 'Heatranite', 'Latiasite', 'Latiosite', 'Tatsugirinite']) {
    const item = md.items.get(itemName);
    const species = item.itemUser?.length ? md.species.get(item.itemUser[0]) : holder;
    const why = mdV.checkItem(blank(md, species.name, { item: item.name, ability: Object.values(species.abilities)[0] }), item, {});
    if (why) out.push(`${itemName} is not legal in Reg M-D: ${why}`);
  }
  const rock = md.moves.get('rockslide');
  if (rock.accuracy !== 95 || rock.secondary?.chance !== 20) out.push(`Rock Slide is ${rock.accuracy}% / ${rock.secondary?.chance}% flinch on the Champions mod`);
  if (!String(md.abilities.get('stalwart').onModifyMove || '').includes('bypasssub')) out.push('Stalwart does not hit through a Substitute on the Champions mod');
  const mb = Dex.forFormat('gen9championsvgc2026regmb');
  const oldRock = mb.moves.get('rockslide');
  if (oldRock.accuracy !== 90 || oldRock.secondary?.chance !== 30) out.push(`Reg M-B Rock Slide is ${oldRock.accuracy}% / ${oldRock.secondary?.chance}% flinch`);
  const filled = (dex, species, extra) => blank(dex, species, {
    nature: 'Hardy', evs: { hp: 32, atk: 0, def: 32, spa: 0, spd: 2, spe: 0 },
    ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
    moves: ['Protect', 'Tackle', 'Rest', 'Sleep Talk'], ...extra,
  });
  const bondWhy = mdV.validateTeam([
    filled(md, 'Greninja', { ability: 'Battle Bond', gender: 'M', moves: ['Protect', 'Ice Beam', 'Dark Pulse', 'Water Shuriken'] }),
    filled(md, 'Incineroar', { moves: ['Fake Out', 'Flare Blitz', 'Parting Shot', 'Protect'] }),
    filled(md, 'Pelipper', { moves: ['Hurricane', 'Weather Ball', 'Tailwind', 'Protect'] }),
    filled(md, 'Gholdengo', { moves: ['Make It Rain', 'Shadow Ball', 'Nasty Plot', 'Protect'] }),
    filled(md, 'Rillaboom', { moves: ['Grassy Glide', 'Wood Hammer', 'Fake Out', 'Protect'] }),
    filled(md, 'Heatran', { item: 'Heatranite', ability: 'Flash Fire', moves: ['Heat Wave', 'Earth Power', 'Flash Cannon', 'Protect'] }),
  ]);
  if (bondWhy) out.push(`a Reg M-D team with Battle Bond Greninja and Heatranite failed: ${bondWhy.join('; ')}`);
  return out;
}
