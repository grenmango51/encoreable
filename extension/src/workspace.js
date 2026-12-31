// The input log is the only persistent simulator state. A cursor can move
// across it without discarding the future. Only committing replaces the tip.
let opening;
async function transaction(mode, fn) {
  const db = await (opening ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('encoreable-analysis', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('games');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  }));
  return new Promise((resolve, reject) => {
    const tx = db.transaction('games', mode);
    const result = fn(tx.objectStore('games'));
    tx.oncomplete = () => resolve(result.result);
    tx.onabort = () => reject(tx.error || new Error('Analysis updated in another tab. Reopen it to continue.'));
  });
}

export const readGame = id => transaction('readonly', store => store.get(id));
export function saveGame(game) {
  // Avoid a silent overwrite if two Showdown tabs have the same replay open.
  const snapshot = structuredClone(game);
  snapshot.revision = (game.revision || 0) + 1;
  return transaction('readwrite', store => {
    const request = store.get(snapshot.id);
    request.onsuccess = () => {
      if ((request.result?.revision || 0) !== snapshot.revision - 1) return store.transaction.abort();
      store.put(snapshot, snapshot.id);
    };
    return request;
  }).then(() => { game.revision = snapshot.revision; });
}

export const current = game => game.lines.find(line => line.id === game.active);

export function addLine(game, turn, parent = null, prefix = null) {
  const id = ++game.serial;
  // A new Quick Play entry also splits from the saved replay at its decision.
  const source = parent || game.lines.find(l => l.state.original && !l.parent && l.state.generation === game.latest);
  const line = {
    id, name: 'Branch ' + id, undo: [], redo: [], parent: source?.id, fork: turn, entry: turn,
    state: parent ? {
      generation: parent.state.generation, locks: structuredClone(parent.state.locks),
      start: parent.state.original ? turn : Math.min(parent.state.start, turn),
      turn, last: turn, log: prefix, position: prefix, original: false, finished: false,
    } : {
      generation: game.latest, turn, start: turn, locks: {}, original: true,
      last: game.bases[game.latest].last, finished:game.bases[game.latest].finished,
    },
  };
  // Put later splits nearer their source, keeping each subtree together.
  let index = game.lines.length;
  if (source) {
    index = game.lines.indexOf(source) + 1;
    const subtree = new Set([source.id]);
    while (index < game.lines.length) {
      const next = game.lines[index];
      if (!subtree.has(next.parent) || (next.parent === source.id && next.fork <= turn)) break;
      subtree.add(next.id);
      index++;
    }
  }
  game.lines.splice(index, 0, line);
  game.active = id;
  return line;
}

export function commit(line, patch) {
  line.undo.push(line.state);
  if (line.undo.length > 30) line.undo.shift();
  line.redo = [];
  line.state = { ...line.state, ...patch };
}

export function travel(line, direction) {
  const next = line[direction].pop();
  if (!next) return;
  line[direction === 'undo' ? 'redo' : 'undo'].push(line.state);
  line.state = next;
  return true;
}

const style = `
.enc-team-toolbar {display:flex;gap:4px;align-items:center;flex-wrap:wrap}
.enc-team-toolbar .button {position:relative}
.enc-team-toolbar .enc-outdated:after {content:'!';position:absolute;top:-6px;right:-5px;color:white;background:#b32325;border-radius:10px;font:bold 12px/15px Verdana;width:15px}
.enc-team-toolbar .enc-who {margin-left:auto;max-width:92px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.enc-tree {container-type:inline-size;flex:0 0 calc(100% + 16px);min-width:0;margin:0 -8px -5px;max-height:52vh;overflow:auto;overscroll-behavior:contain;border-top:1px solid #c5d0dc;background:#f4f6f9 radial-gradient(#dbe2eb .8px,transparent 1px) 0 0/16px 16px;color:#425975}
.enc-tree main {--lane:clamp(104px,calc((100cqw - 14px)/var(--cols)),124px);--gap:18px;--node:24px;--step:calc(var(--node) + var(--gap));display:flex;align-items:flex-start;width:max-content;min-width:100%;padding:2px 6px 24px 8px;box-sizing:border-box;cursor:grab;user-select:none}
.enc-tree main:active {cursor:grabbing}
.enc-tree section {position:relative;flex:0 0 var(--lane);margin-top:calc(var(--skip) * var(--step));--rail:#9baec3}
.enc-tree section.active {--rail:#4778ac}
.enc-tree button {display:block;cursor:pointer;background:none;border:0;color:inherit;padding:0;box-sizing:border-box;font:12px Verdana,sans-serif}
.enc-tree button:focus-visible {outline:2px solid #337dc5;outline-offset:1px}
.enc-tree .enc-label {position:absolute;top:var(--gap);left:calc(var(--node) + 3px);height:var(--node);display:flex;align-items:center;z-index:2;border-radius:5px;background:#f4f6f9}
.enc-tree [data-op=select],.enc-tree input {min-width:0;max-width:calc(var(--lane) - 48px);min-height:24px;box-sizing:border-box;font:bold 11px/13px Arial,sans-serif;overflow:hidden;border-radius:5px;padding:0 2px;text-align:left}
.enc-tree [data-op=select] {display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow-wrap:anywhere}
.enc-tree input {width:calc(var(--lane) - 29px);max-width:none}
.enc-tree .enc-label:has(input) button {display:none}
.enc-tree .active .enc-label {color:#185699;background:#e1ebf8}
.enc-tree .enc-label button:enabled:hover,.enc-tree [data-op=restore]:hover {background:#d6e5f7;color:#164e88}
.enc-tree .enc-tools {position:absolute;top:100%;left:0;display:flex;opacity:0;pointer-events:none;background:#f4f6f9;border-radius:5px}
.enc-tree .enc-label:is(:hover,:focus-within) .enc-tools {opacity:1;pointer-events:auto}
.enc-tree .enc-label button:not([data-op=select]),.enc-tree [data-op=restore] {width:20px;height:22px;border-radius:5px}
.enc-tree [data-op=rename] {color:#627c96}
.enc-tree button:disabled {opacity:.3;cursor:default}
.enc-tree [data-op=restore] {position:sticky;bottom:4px;left:6px;background:white;box-shadow:0 1px 5px #21375033;margin-top:-22px}
.enc-tree .enc-step {position:relative;width:var(--node);padding-top:var(--gap)}
.enc-tree .enc-step::before {content:'';position:absolute;top:0;left:calc(50% - 1px);width:2px;height:var(--gap);background:var(--rail)}
.enc-tree .enc-label + .enc-step::before {display:none}
.enc-tree .enc-step .enc-node {position:relative;border-radius:50%;width:var(--node);height:var(--node);border:1px solid #9aafc4;background:white;font-weight:bold;z-index:1}
.enc-tree .enc-step .enc-node:hover {background:#e3effd;border-color:#4874a2;color:#144f8e}
.enc-tree .enc-step .enc-node[aria-current=true] {background:#305e90;border-color:#244f7b;color:white;box-shadow:0 0 0 2px #f4f6f9,0 0 0 3px #8eaccb}
.enc-tree .enc-join {position:absolute;right:calc(50% - 1px);width:calc(var(--lane) * var(--span) + 1px);height:calc(var(--gap)/2 + 1px);top:calc(var(--gap)/2 - 1px);border:solid var(--rail);border-width:2px 2px 0 0;border-radius:0 9px 0 0;pointer-events:none;box-sizing:border-box}
.enc-tree .enc-join.reverse {left:calc(50% - 1px);right:auto;transform:scaleX(-1)}
.enc-tree .enc-join::before {content:'';position:absolute;left:-3px;top:-4px;background:var(--rail);width:6px;height:6px;border-radius:50%}
.enc-tree .enc-step [data-op=fork] {position:absolute;top:0;display:grid;place-items:center;width:100%;height:var(--gap);z-index:1}
.enc-tree [data-op=fork] i {display:grid;place-items:center;width:var(--gap);height:var(--gap);font-size:10px;color:#255a8c;background:#fff;border:1px solid #769cc4;border-radius:50%;box-sizing:border-box;opacity:0}
.enc-tree .enc-step:is(:hover,:focus-within) [data-op=fork] i {opacity:1}
.enc-tree [data-op=fork]:is(:hover,:focus-visible) i {background:#28669e;border-color:#215583;color:#fff}
@media (pointer:coarse) {
 .enc-tree main {--gap:26px;--node:30px;--lane:146px}
 .enc-tree [data-op=fork] i {opacity:1}
 .enc-tree .enc-tools {opacity:1;pointer-events:auto}
}
`;

export function mountTree(room, b, run) {
  if (!document.getElementById('enc-workspace-style')) {
    const sheet = document.createElement('style');
    sheet.id = 'enc-workspace-style';
    sheet.textContent = style;
    document.head.append(sheet);
  }
  const bar = room.el.querySelector('.enc-team-toolbar');
  const panel = document.createElement('aside');
  panel.className = 'enc-tree';
  panel.hidden = !b.tree;
  const control = (parent, name, icon, label, action) => {
    const btn = document.createElement('button');
    if (parent === bar) btn.className = 'button';
    btn.dataset.op = name;
    btn.title = label;
    btn.setAttribute('aria-label', label);
    if (icon) btn.innerHTML = '<i class="fa fa-' + icon + '"></i>';
    else btn.textContent = label;
    btn.onclick = event => {
      event.stopPropagation();
      if (action) action();
      else run(name);
    };
    parent.append(btn);
    return btn;
  };
  const toggle = control(bar,'tree','code-fork','Tree', () => {
    b.tree = !b.tree;
    render();
  });
  if (b.game.replay) {
    const reload = control(bar,'reload','','Reload');
    reload.classList.toggle('enc-outdated', b.game.bases[b.game.latest].engine !== b.currentEngine);
  }
  control(bar,'switch','random','Switch sides',()=>room.switchViewpoint());
  const who = document.createElement('strong');
  who.className = 'enc-who';
  bar.append(who, panel);
  function render() {
    const log = bar.parentElement;
    const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 2;
    panel.hidden = !b.tree;
    who.textContent = b.actor ? b.players[+b.actor[1]-1] : '';
    toggle.setAttribute('aria-pressed', !!b.tree);
    if (!b.tree) return;
    const game = b.game, active = current(game);
    const main = document.createElement('main');
    main.style.setProperty('--cols',game.lines.length);
    panel.replaceChildren(main);
    main.onpointerdown = e => {
      if (e.target.closest('button,input') || e.button !== 0 || e.pointerType === 'touch') return;
      const left = panel.scrollLeft + e.clientX, top = panel.scrollTop + e.clientY;
      main.setPointerCapture(e.pointerId);
      main.onpointermove = move => { panel.scrollTo(left - move.clientX, top - move.clientY); };
      main.onlostpointercapture = () => { main.onpointermove = null; };
    };
    const indices = new Map(game.lines.map((line,i) => [line.id,i]));
    // Older saves allowed navigating and forking before a line's own split.
    // Follow that prefix back to the column that actually displays the turn.
    function owner(line, turn) {
      while (line && turn < line.fork && line.state.last >= line.fork) {
        const parent = game.lines[indices.get(line.parent)];
        if (!parent || parent.state.last < line.fork) break;
        line = parent;
      }
      return line;
    }
    const selected = owner(active,active.state.turn);
    for (const [index,line] of game.lines.entries()) {
      const row = document.createElement('section');
      row.dataset.line = line.id;
      row.classList.toggle('active', line === active);
      main.append(row);
      const state = line.state;
      // The parent owns the shared prefix. A deleted or shortened parent
      // must never hide turns that are still playable on its child.
      const origin = owner(game.lines[indices.get(line.parent)],line.fork);
      const parent = indices.get(origin?.id);
      const joined = origin && origin.state.last >= line.fork && state.last >= line.fork;
      const first = joined ? line.fork : 1;
      row.style.setProperty('--skip',first - 1);
      const label = document.createElement('div');
      label.className = 'enc-label';
      row.append(label);
      const title = control(label,'select','',line.name,()=>run('jump',line.id));
      title.setAttribute('aria-pressed', line === active);
      const name = document.createElement('span');
      name.textContent = line.name;
      title.replaceChildren(name);
      if (state.original && !game.lines.slice(0,index).some(l => l.state.original && l.state.generation === state.generation)) title.insertAdjacentHTML('afterbegin','<i class="fa fa-film"></i> ');
      const tools = document.createElement('div');
      tools.className = 'enc-tools';
      label.append(tools);
      control(label,'rename','pencil','Rename branch', () => {
        if (label.querySelector('input')) return;
        const input = document.createElement('input');
        input.className = 'textbox';
        input.setAttribute('aria-label','Branch name');
        input.maxLength = 32;
        input.value = line.name;
        title.replaceWith(input);
        input.focus();
        input.select();
        input.onkeydown = e => {
          e.stopPropagation();
          if (e.isComposing) return;
          if (e.key === 'Escape') input.value = line.name;
          if (e.key === 'Enter' || e.key === 'Escape') input.blur();
        };
        input.onblur = () => {
          const value = input.value.trim();
          input.replaceWith(title);
          if (!value || value === line.name) return;
          name.textContent = title.title = value;
          title.setAttribute('aria-label',value);
          for (const node of row.querySelectorAll('.enc-node')) node.setAttribute('aria-label', value + ' · ' + node.title);
          run('rename',line.id,value);
        };
      });
      if (game.lines.length > 1) {
        control(tools,'up','arrow-left','Move left',()=>run('up',line.id)).disabled = index === 0;
        control(tools,'down','arrow-right','Move right',()=>run('down',line.id)).disabled = index === game.lines.length-1;
        control(tools,'delete','trash','Delete branch',()=>run('delete',line.id));
      }
      for (let turn = first; turn <= state.last + Number(!!state.finished); turn++) {
        const end = turn > state.last;
        const step = document.createElement('div');
        step.className = 'enc-step';
        row.append(step);
        if (joined && turn === line.fork) {
          const join = document.createElement('span');
          join.className = 'enc-join' + (parent > index ? ' reverse' : '');
          join.style.setProperty('--span',Math.abs(parent-index));
          step.append(join);
        }
        if (!end) {
          const fork = control(step,'fork','plus','Branch at turn ' + turn,()=>run('fork',line.id,turn));
          fork.dataset.turn = turn;
        }
        const node = control(step,end ? 'end' : 'turn',end ? 'flag-checkered' : '',end ? 'Result' : String(turn),
          ()=>run('jump',line.id,end ? 'end' : turn));
        node.className = 'enc-node';
        if (!end) node.title = 'Turn ' + turn;
        node.setAttribute('aria-label',line.name + ' · ' + node.title);
        node.setAttribute('aria-current', line === selected && (end ? !!active.state.ended : turn === active.state.turn && !active.state.ended));
      }
    }
    const save = control(panel,'export','download','Export analysis with teams and history');
    save.style.cssText = 'position:sticky;bottom:4px;left:34px;background:white';
    if (game.deleted) control(panel,'restore','undo','Restore deleted branch');
    if (atEnd) log.scrollTop = log.scrollHeight;
    const chosen = main.querySelector('[aria-current=true]');
    if (chosen) {
      const view = panel.getBoundingClientRect(), box = chosen.getBoundingClientRect();
      const lane = chosen.closest('section').getBoundingClientRect();
      if (lane.left < view.left || lane.right > view.right) panel.scrollLeft += lane.left - view.left - (view.width - lane.width) / 2;
      if (box.top < view.top + 18 || box.bottom > view.bottom - 8) panel.scrollTop += box.top - view.top - view.height * .4;
    }
  }
  b.refresh = render;
  render();
  bar.parentElement.scrollTop = bar.parentElement.scrollHeight;
}
