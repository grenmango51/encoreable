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
  const line = {
    id, name: 'Branch ' + id, undo: [], redo: [], parent: parent?.id, fork: turn, entry: turn,
    state: parent ? {
      generation: parent.state.generation, locks: structuredClone(parent.state.locks),
      start: parent.state.original ? turn : Math.min(parent.state.start, turn),
      turn, last: turn, log: prefix, position: prefix, original: false, finished: false,
    } : {
      generation: game.latest, turn, start: turn, locks: {}, original: true,
      last: game.bases[game.latest].last, finished:game.bases[game.latest].finished,
    },
  };
  if (parent) game.lines.splice(game.lines.indexOf(parent) + 1, 0, line);
  else game.lines.push(line);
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
.enc-tree {position:absolute;left:640px;top:33px;right:0;bottom:0;z-index:5;overflow:auto;overscroll-behavior:contain;container-type:inline-size;background:#f4f6f9 radial-gradient(#dbe2eb .8px,transparent 1px) 0 0/16px 16px;color:#425975}
.enc-tree {scroll-padding-left:104px}
.enc-tree main {--step:clamp(43px,calc((100cqw - 112px) / var(--cols)),74px);--node:clamp(24px,calc(var(--step) - 22px),36px);--gap:calc(var(--step) - var(--node));--row:82px;min-width:100%;width:max-content;box-sizing:border-box;padding:20px 8px 24px 0;min-height:100%;cursor:grab;user-select:none}
.enc-tree main:active {cursor:grabbing}
.enc-tree section {display:flex;align-items:center;height:var(--row);--rail:#abbacb}
.enc-tree section.active {--rail:#4778ac}
.enc-tree button {display:block;cursor:pointer;background:none;border:0;color:inherit;padding:0;box-sizing:border-box;font:12px Verdana,sans-serif}
.enc-tree button:focus-visible {outline:2px solid #337dc5;outline-offset:2px}
.enc-tree .enc-label {position:sticky;left:0;z-index:3;flex:0 0 100px;background:#f4f6f9;border-radius:6px;box-shadow:0 0 6px 3px #f4f6f9}
.enc-tree [data-op=select],.enc-tree input {width:100px;height:30px;box-sizing:border-box;font-weight:bold;text-overflow:ellipsis;overflow:hidden;white-space:nowrap;border-radius:6px;padding:0 4px}
.enc-tree [data-op=select][aria-pressed=true] {color:#185699;background:#e1ebf8}
.enc-tree [data-op=select]:hover,.enc-tree .enc-tools button:enabled:hover,.enc-tree [data-op=restore]:hover {background:#d6e5f7;color:#164e88}
.enc-tree .enc-tools {position:absolute;top:100%;left:0;display:flex;opacity:0;pointer-events:none;padding-top:2px}
.enc-tree .enc-label:is(:hover,:focus-within) .enc-tools {opacity:1;pointer-events:auto}
.enc-tree .enc-tools button,.enc-tree [data-op=restore] {width:25px;height:25px;border-radius:5px}
.enc-tree button:disabled {opacity:.3;cursor:default}
.enc-tree [data-op=restore] {position:sticky;bottom:10px;left:10px;background:white;box-shadow:0 1px 5px #21375033;margin-top:-35px}
.enc-tree .enc-step {display:flex;align-items:center;height:42px;width:var(--step);position:relative}
.enc-tree .enc-step::before {content:'';position:absolute;left:0;right:var(--node);height:2px;background:var(--rail)}
.enc-tree .enc-step.past::before {height:0;border-top:1px dashed #b6c3d2}
.enc-tree .enc-step .enc-node {position:relative;margin-left:auto;border-radius:50%;width:var(--node);height:var(--node);border:1px solid #9aafc4;background:white;font-weight:bold}
.enc-tree .past .enc-node {border-color:transparent;background:#f4f6f9;color:#677e97;font-weight:normal}
.enc-tree .enc-step .enc-node:hover {background:#e3effd;border-color:#4874a2;color:#144f8e}
.enc-tree .enc-step .enc-node[aria-current=true] {background:#305e90;border-color:#244f7b;color:white;box-shadow:0 0 0 2px #f4f6f9,0 0 0 3px #8eaccb}
.enc-tree .enc-join {position:absolute;left:calc(var(--gap)/2);width:calc(var(--gap)/2 + 2px);height:var(--rise);bottom:50%;border:solid var(--rail);border-width:0 0 2px 2px;border-radius:0 0 0 10px;pointer-events:none;box-sizing:border-box}
.enc-tree .enc-join.reverse {top:50%;bottom:auto;transform:scaleY(-1)}
.enc-tree .enc-join::before {content:'';position:absolute;left:-4px;top:-3px;background:var(--rail);width:6px;height:6px;border-radius:50%}
.enc-tree .enc-step:has(.enc-join)::before {display:none}
.enc-tree [data-op=fork] {position:relative;display:grid;place-items:center;width:var(--gap);height:100%;z-index:1}
.enc-tree [data-op=fork] i {display:grid;place-items:center;width:20px;height:20px;font-size:11px;color:#255a8c;background:#fff;border:1px solid #769cc4;border-radius:50%;box-sizing:border-box;opacity:0}
.enc-tree .enc-step:is(:hover,:focus-within) [data-op=fork] i {opacity:1}
.enc-tree [data-op=fork]:is(:hover,:focus-visible) i {background:#28669e;border-color:#215583;color:#fff}
@media (pointer:coarse) {
 .enc-tree main {--step:66px;--node:34px}
 .enc-tree [data-op=fork] i {opacity:1;width:26px;height:26px}
 .enc-tree .enc-tools {opacity:1;pointer-events:auto}
}
@media(max-width:930px){.enc-tree{left:auto;width:min(410px,100%)}}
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
  room.el.append(panel);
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
    panel.hidden = !b.tree;
    render();
  });
  if (b.game.replay) {
    const reload = control(bar,'reload','','Reload');
    reload.classList.toggle('enc-outdated', b.game.bases[b.game.latest].engine !== b.currentEngine);
  }
  control(bar,'switch','random','Switch sides',()=>room.switchViewpoint());
  const who = document.createElement('strong');
  who.className = 'enc-who';
  bar.append(who);
  function render() {
    who.textContent = b.actor ? b.players[+b.actor[1]-1] : '';
    toggle.setAttribute('aria-pressed', !!b.tree);
    if (!b.tree) return;
    panel.style.top = bar.offsetHeight + 'px';
    const game = b.game, active = current(game);
    const main = document.createElement('main');
    main.style.setProperty('--cols',Math.max(...game.lines.map(l => l.state.last + Number(!!l.state.finished))));
    panel.replaceChildren(main);
    main.onpointerdown = e => {
      if (e.target.closest('button,input') || e.button !== 0 || e.pointerType === 'touch') return;
      const left = panel.scrollLeft + e.clientX, top = panel.scrollTop + e.clientY;
      main.setPointerCapture(e.pointerId);
      main.onpointermove = move => { panel.scrollTo(left - move.clientX, top - move.clientY); };
      main.onlostpointercapture = () => { main.onpointermove = null; };
    };
    for (const [index,line] of game.lines.entries()) {
      const row = document.createElement('section');
      row.dataset.line = line.id;
      row.classList.toggle('active', line === active);
      main.append(row);
      const state = line.state;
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
      control(tools,'rename','pencil','Rename branch', () => {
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
        control(tools,'up','arrow-up','Move up',()=>run('up',line.id)).disabled = index === 0;
        control(tools,'down','arrow-down','Move down',()=>run('down',line.id)).disabled = index === game.lines.length-1;
        control(tools,'delete','trash','Delete branch',()=>run('delete',line.id));
      }
      const parent = game.lines.findIndex(l => l.id === line.parent);
      const joined = parent >= 0 && game.lines[parent].state.last >= line.fork && line.fork <= state.last;
      for (let turn = 1; turn <= state.last + Number(!!state.finished); turn++) {
        const end = turn > state.last;
        const step = document.createElement('div');
        step.className = 'enc-step';
        step.classList.toggle('past',joined && turn < line.fork);
        row.append(step);
        if (joined && turn === line.fork) {
          const join = document.createElement('span');
          join.className = 'enc-join' + (parent > index ? ' reverse' : '');
          join.style.setProperty('--rise','calc(var(--row) * ' + Math.abs(parent-index) + ')');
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
        node.setAttribute('aria-current', line === active && (end ? !!state.ended : turn === state.turn && !state.ended));
      }
    }
    if (game.deleted) control(panel,'restore','undo','Restore deleted branch');
    const chosen = main.querySelector('[aria-current=true]');
    if (chosen) {
      const view = panel.getBoundingClientRect(), box = chosen.getBoundingClientRect();
      if (box.left < view.left + 130 || box.right > view.right - 8) panel.scrollLeft += box.left - view.left - Math.max(130,view.width * .4);
      if (box.top < view.top + 18 || box.bottom > view.bottom - 34) panel.scrollTop += box.top - view.top - view.height * .4;
    }
  }
  b.refresh = render;
  render();
}
