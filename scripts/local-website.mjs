// Build the same worker and room for a static site, with a pinned native client.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
const pin = 'ff6bfb926cc2b8a576300ce286fad4ef7f34aa8b';
const root = path.resolve('vendor/encoreable-client');
const client = path.join(root, 'play.pokemonshowdown.com');
const out = 'website/dist';
const run = (exe,args) => execFileSync(exe,args,{cwd:root,stdio:'inherit'});
if (!fs.existsSync(root)) {
  fs.mkdirSync(root,{recursive:true});
  run('git',['init','-q']);
  run('git',['fetch','--depth=1','https://github.com/smogon/pokemon-showdown-client.git',pin]);
  run('git',['checkout','--detach','FETCH_HEAD']);
}
if (execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim() !== pin) throw new Error('Unexpected Showdown client revision');
const files = JSON.parse(fs.readFileSync('website/client-data.json'));
for (const [file,hash] of Object.entries(files)) {
  const local = path.join(client,file);
  if (!fs.existsSync(local)) {
    const r = await fetch('https://play.pokemonshowdown.com/' + file);
    if (!r.ok) throw new Error('Missing client data ' + file);
    const bytes = Buffer.from(await r.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error('Review changed client data: '+file);
    fs.mkdirSync(path.dirname(local),{recursive:true});
    fs.writeFileSync(local, bytes);
  }
  if (createHash('sha256').update(fs.readFileSync(local)).digest('hex') !== hash) throw new Error('Client data changed: '+file);
}
if (!fs.existsSync(path.join(client,'js/battledata.js'))) {
  run('npm',['ci','--ignore-scripts','--no-audit','--no-fund']);
  const sim = path.join(root,'caches/pokemon-showdown');
  if (!fs.existsSync(sim)) fs.symlinkSync(path.resolve('node_modules/pokemon-showdown'),sim,'junction');
  fs.writeFileSync(path.join(client,'data/graphics.js'),'');
  run(process.execPath,['build']);
}
fs.rmSync(out,{force:true,recursive:true});
const copy = (from,to) => fs.cpSync(from,path.join(out,to),{recursive:true,dereference:true});
for (const name of ['icons','privacy.html','champions.html','champions.js','ocr-worker.js','tesseract-core-simd-lstm.js','tesseract-core-simd-lstm.wasm','eng.traineddata','sim-worker.js','rng-panel.js','recordings.js','licenses']) copy('extension/dist/'+name,name);
for (const name of ['worlds-2026-game-3.log.json','_headers','battle.css','config.js','globals.js']) copy('website/'+name,name);
copy(root+'/LICENSE','licenses/showdown-client.txt');
const style = ['battle','oldclient','sim-types','utilichart','font-awesome'].map(s=>'style/'+s+'.css');
const scripts = ['config/config.js','config.js','js/lib/jquery-2.2.4.min.js','js/lib/jquery-cookie.js','js/lib/autoresize.jquery.min.js',
  'js/battle-sound.js','js/lib/html-css-sanitizer-minified.js','js/lib/lodash.core.js','js/lib/backbone.js','js/lib/d3.v3.min.js',
  'globals.js','js/battledata.js','data/pokedex-mini.js','data/pokedex-mini-bw.js','data/typechart.js','js/battle.js','js/lib/color-thief.min.js',
  ...['client','client-topbar','client-mainmenu','client-teambuilder','client-ladder','client-chat','client-chat-tournament'].map(s=>'js/oldclient/'+s+'.js'),
  'js/battle-tooltips.js','js/oldclient/client-battle.js','js/oldclient/client-rooms.js','js/oldclient/storage.js','data/graphics.js',
  'data/pokedex.js','data/moves.js','data/items.js','data/abilities.js','data/teambuilder-tables.js','data/aliases.js'];
for (const file of [...style,...scripts,'style/fonts','style/battle-log.css']) {
  if (!['config.js','globals.js'].includes(file)) copy(path.join(client,file),file);
}
for (const name of [...style,'style/battle-log.css']) {
  const file = path.join(out,name);
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replaceAll('../fx/', 'https://play.pokemonshowdown.com/fx/').replaceAll('../sprites/', 'https://play.pokemonshowdown.com/sprites/'));
}
for (const name of ['coil','colors']) fs.writeFileSync(out+'/config/'+name+'.json','{}');
await build({entryPoints:['extension/src/room.js','website/battle.js'],bundle:true,outdir:out,entryNames:'[name]',
  platform:'browser',charset:'utf8',define:{ENCOREABLE_SITE:'true'},target:'chrome120'});
const rev = execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const source = '<a href="https://github.com/grenmango51/encoreable/tree/'+rev+'">Source</a> · <a href="https://github.com/smogon/pokemon-showdown-client/tree/'+pin+'">Showdown client</a> · <a href="/licenses/showdown-client.txt">AGPLv3</a>';
const demo = JSON.parse(fs.readFileSync('recordings/showdown/others-open/gen9championsvgc2026regmd-2729029399.json'));
demo.log = demo.log.split('\n').filter(l=>!/^\|(?:c|c:|chat|j|l|join|leave|J|L|raw|html|uhtml|inactive|inactiveoff)\|/.test(l)).join('\n');
fs.writeFileSync(out+'/example.json',JSON.stringify(demo));
const home = fs.readFileSync('extension/src/recordings.html','utf8').replaceAll('Encoreable recordings','Encoreable')
  .replace('<label class="button">','<a style="color:var(--text);align-self:center" href="/battle?demo=worlds-2026" title="Reconstructed from the broadcast and published teams">2026 Worlds final · Game 3</a><label class="button">')
  .replace('Privacy</a>', 'Privacy</a> · '+source);
fs.writeFileSync(out+'/index.html',home);
fs.writeFileSync(out+'/battle.html',`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta id="viewport" name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="icons/32.png"><title>Encoreable</title>
${[...style,'battle.css'].map(f=>'<link rel="stylesheet" href="'+f+'">').join('\n')}</head>
<body><div id="header" class="header"><a class="home" href="/">← Encoreable</a><div class="maintabbarbottom"></div></div>
<div class="ps-room scrollable" id="mainmenu"><div class="mainmenuwrapper"></div></div>
<div id="startup">Loading…</div>
${[...scripts,'room.js','rng-panel.js','battle.js'].map(f=>'<script src="'+f+'"></script>').join('\n')}</body></html>`);
