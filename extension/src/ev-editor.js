/** The live Showdown stat form, isolated from the player's saved teams.
 * Keep the original export lines (including nickname, ball and tera type)
 * until a field is explicitly changed. */
import { STAT_IDS } from '../../scripts/lib/inference/knowledge.mjs';

const labels = ['HP','Atk','Def','SpA','SpD','Spe'];
const split = text => text.trim().split(/\n\s*\n/);

export function evEditor(root, model, inference, drafts, save) {
  const gen = Number(/^gen(\d+)/.exec(model.formatid)[1]);
  const dex = Dex.forGen(gen);
  const teams = drafts.map(text => split(text).map(block => Storage.importTeam(block)[0]));
  const nav = document.createElement('nav');
  const card = document.createElement('article');
  root.replaceChildren(nav, card);
  function select(side, slot) {
    const set = teams[side][slot];
    const id = 'p' + (side + 1) + ':' + slot;
    root.dataset.selected = id;
    for (const button of nav.querySelectorAll('button')) button.setAttribute('aria-pressed',button.dataset.id === id);
    const blocks = split(drafts[side]);
    let lines = blocks[slot].split('\n').map(l => l.trim());
    const update = () => {
      blocks[slot] = lines.join('\n');
      drafts[side] = blocks.join('\n\n');
      save();
    };
    const replace = (match, line) => {
      const i = lines.findIndex(l=>match.test(l));
      if (i !== -1) lines.splice(i,1,...(line ? [line] : []));
      else if (line) lines.splice(1,0,line);
    };
    const fields = document.createElement('div');
    fields.className = 'enc-ev-fields';
    function field(name,value,change) {
      const input = document.createElement('input');
      input.className = 'textbox';
      input.value = value || '';
      input.placeholder = name;
      input.setAttribute('aria-label',name);
      input.onchange = () => { change(input.value.trim()); update(); };
      fields.append(input);
      return input;
    }
    const unseen = inference?.pokemon?.some(p=>p.id === id && p.species === null);
    if (unseen) field('Species',set.species,value=>{
      lines[0] = value + (set.item ? ' @ ' + set.item : '');
      set.species = value;
      set.name = value;
      draw();
    });
    field('Item',set.item,value=>{
      set.item = value;
      lines[0] = lines[0].split(' @ ')[0] + (value ? ' @ ' + value : '');
    });
    field('Ability',set.ability,value=>{ set.ability = value; replace(/^Ability:/,'Ability: '+value); });
    if (model.training.tera) field('Tera Type',set.teraType,value=>replace(/^Tera Type:/,value ? 'Tera Type: '+value : ''));
    const moves = Array.from({length:4},(_,i)=>field('Move '+(i+1),set.moves?.[i],()=>{
      set.moves = moves.map(m=>m.value.trim()).filter(Boolean);
      lines = lines.filter(l=>!l.startsWith('- ')).concat(set.moves.map(m=>'- '+m));
    }));
    const chart = document.createElement('div');
    chart.className = 'enc-ev-chart';
    card.replaceChildren(fields,chart);
    function draw() {
      const $chart = jQuery(chart);
      const builder = Object.assign(Object.create(TeambuilderRoom.prototype),{
        curTeam:{format:model.formatid,gen,dex},curSet:set,curChartType:'stats',$chart,
        $:selector=>$chart.find(selector),checkStatOptimizations(){},smogdexLink:()=>'',save(){},
      });
      set.evs ||= {};
      set.ivs ||= {};
      for (const k of STAT_IDS) {
        set.evs[k] ??= 0;
        set.ivs[k] ??= 31;
      }
      builder.updateStatForm();
      $chart.find('.resultheader,p:not(:has(select))').remove();
      $chart.find('input[type=range]').removeAttr('aria-hidden tabindex');
      builder.natureChange();
      const names = {stat:'EV',iv:'IV',evslider:'EV slider'};
      for (const el of chart.querySelectorAll('input,select')) {
        const [type,key] = el.name.split('-');
        el.setAttribute('aria-label',key ? labels[STAT_IDS.indexOf(key)]+' '+names[type] : el.name);
        const handler = {stat:'statChange',iv:'statChange',nature:'natureChange',ivspread:'ivSpreadChange',evslider:'statSlide'}[type];
        if (!handler) continue;
        el.addEventListener(type === 'evslider' ? 'input' : 'change',event=>{
          if (type === 'stat' || type === 'evslider') {
            const left = model.training.budget - STAT_IDS.reduce((sum,k)=>sum+(k===key ? 0 : set.evs[k]),0);
            const cap = Math.max(0, Math.min(left,gen===3 && type==='stat' ? 255 : 252));
            const value = Math.min(cap, Math.abs(parseInt(el.value,10)) || 0);
            el.value = String(value) + (type==='stat' ? el.value.match(/[+\-−]$/)?.[0] || '' : '');
            if (value > 252) {
              set.evs[key] = value;
              builder.updateStatGraph();
            } else builder[handler](event);
          } else builder[handler](event);
          if (type === 'iv') el.value = set.ivs[key];
          const statLine = key => STAT_IDS.map((s,i)=>set[key][s]+' '+labels[i]).join(' / ');
          replace(/^EVs:/,'EVs: '+statLine('evs'));
          replace(/^IVs:/,'IVs: '+statLine('ivs'));
          replace(/^[A-Za-z]+ Nature$/,set.nature+' Nature');
          if (type === 'iv' || type === 'ivspread') {
            set.moves.forEach((move,i)=>{ moves[i].value = move; });
            lines = lines.filter(l=>!l.startsWith('- ')).concat(set.moves.map(m=>'- '+m));
          }
          update();
        });
      }
    }
    draw();
  }
  teams.forEach((team,s)=>{
    const title = document.createElement('strong');
    title.textContent = model.players[s];
    nav.append(title);
    team.forEach((set,i)=>{
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button';
      button.dataset.id = 'p'+(s+1)+':'+i;
      const icon = document.createElement('i');
      icon.style.cssText = Dex.getPokemonIcon(set.species);
      button.append(icon,set.name || set.species);
      button.onclick = ()=>select(s,i);
      nav.append(button);
    });
  });
  (nav.querySelector('[data-id="'+root.dataset.selected+'"]') || nav.querySelector('button')).click();
}
