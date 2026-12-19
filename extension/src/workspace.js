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

export function addLine(game, turn, copy = null) {
  const id = ++game.serial;
  const line = {
    id, name: 'Branch ' + id, undo: [], redo: [], parent: copy?.id, fork: turn, entry: copy?.entry ?? turn,
    state: copy ? structuredClone(copy.state) : {
      generation: game.latest, turn, start: turn, locks: {}, original: true,
      last: game.bases[game.latest].last, finished:game.bases[game.latest].finished,
    },
  };
  game.lines.push(line);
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
.enc-tree {position:absolute;left:640px;top:33px;right:0;bottom:0;background:#f4f6f9;color:#34455b;z-index:5;overflow:auto;overscroll-behavior:contain}
.enc-tree header {position:sticky;top:0;display:flex;gap:4px;padding:7px;z-index:2;background:#e6ebf0;border-bottom:1px solid #bec7d1}
.enc-tree header input {min-width:50px;width:100%;max-width:180px}
.enc-tree main {display:flex;align-items:flex-start;width:max-content;padding:0 12px 24px;min-height:90%;cursor:grab}
.enc-tree section {display:grid;grid-template-rows:32px;grid-auto-rows:39px;justify-items:center;width:108px}
.enc-tree section button {position:relative;cursor:pointer;border:1px solid #aebaca;border-radius:16px;align-self:center;background:white;color:inherit;width:46px;height:26px;font:12px Verdana}
.enc-tree section button:not(:first-child)::before {content:'';position:absolute;bottom:100%;height:15px;left:50%;border-left:1px solid #9cadc1}
.enc-tree section button.enc-origin::before {border-left:3px double #8998a7}
.enc-tree section button.enc-join::after {content:'';position:absolute;right:100%;top:50%;width:var(--gap);border-top:1px solid #9cadc1;pointer-events:none;z-index:-1}
.enc-tree section button.enc-reversed::after {right:auto;left:100%}
.enc-tree section button.enc-start {box-shadow:0 0 0 2px #f4f6f9,0 0 0 3px #8e9da9}
.enc-tree section button:first-child {position:sticky;top:40px;z-index:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;width:104px;border:none;background:#f4f6f9;font-weight:bold}
.enc-tree section button:hover {background:#dce9f7}
.enc-tree section button[aria-current=true] {background:#355d85;color:white}
.enc-tree section button[aria-pressed=true] {color:#185699}
@media(max-width:930px){.enc-tree{left:auto;width:min(380px,100%)}}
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
    btn.className = 'button';
    btn.dataset.op = name;
    btn.title = label;
    btn.setAttribute('aria-label', label);
    if (icon) btn.innerHTML = '<i class="fa fa-' + icon + '"></i>';
    else btn.textContent = label;
    btn.onclick = () => action ? action() : run(name);
    parent.append(btn);
    return btn;
  };
  const toggle = control(bar,'tree','code-fork','Tree', () => {
    b.tree = !b.tree;
    panel.hidden = !b.tree;
    render();
  });
  control(bar,'copy','clone','Copy branch');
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
    panel.innerHTML = '<header><input class="textbox" aria-label="Branch name" maxlength="32"></header><main></main>';
    const header = panel.firstChild, main = panel.lastChild;
    const input = header.firstChild;
    input.value = active.name;
    input.onchange = () => run('rename', input.value);
    input.onkeydown = e => { if (e.key === 'Enter') input.blur(); };
    control(header,'up','arrow-left','Move left').disabled = game.lines[0] === active;
    control(header,'down','arrow-right','Move right').disabled = game.lines.at(-1) === active;
    control(header,'delete','trash','Delete branch').disabled = game.lines.length < 2;
    if (game.deleted) control(header,'restore','undo','Restore deleted branch');
    const scale = delta => { b.zoom = Math.max(.65, Math.min(1.6,(b.zoom || 1)+delta)); main.style.zoom = b.zoom; };
    control(header,'out','minus','Zoom out',()=>scale(-.1));
    control(header,'in','plus','Zoom in',()=>scale(.1));
    scale(0);
    main.onpointerdown = e => {
      if (e.target.closest('button')) return;
      main.setPointerCapture(e.pointerId);
      main.onpointermove = move => { panel.scrollBy(-move.movementX, -move.movementY); };
      main.onlostpointercapture = () => { main.onpointermove = null; };
    };
    for (const [index,line] of game.lines.entries()) {
      const col = document.createElement('section');
      main.append(col);
      const state = line.state;
      const title = control(col,'select','',line.name,()=>run('jump',line.id));
      title.setAttribute('aria-pressed', line === active);
      if (state.original && !game.lines.slice(0,index).some(l => l.state.original && l.state.generation === state.generation)) title.insertAdjacentHTML('afterbegin','<i class="fa fa-film"></i> ');
      for (let turn = 1; turn <= state.last; turn++) {
        const node = control(col,'turn','',String(turn),()=>run('jump',line.id,turn));
        node.title = 'Turn ' + turn;
        node.setAttribute('aria-current', line === active && turn === state.turn && !state.ended);
        if (state.original || turn <= state.start) node.classList.add('enc-origin');
        if (turn === line.fork) node.classList.add('enc-start');
        const parent = game.lines.findIndex(l => l.id === line.parent);
        if (turn === line.fork && parent >= 0 && parent !== index && game.lines[parent].state.last >= turn) {
          node.classList.add('enc-join');
          if (parent > index) node.classList.add('enc-reversed');
          node.style.setProperty('--gap', Math.abs(index-parent)*108-45+'px');
        }
      }
      if (state.finished) {
        const end = control(col,'end','flag-checkered','Result',()=>run('jump',line.id,'end'));
        end.setAttribute('aria-current',line === active && !!state.ended);
      }
    }
    main.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  b.refresh = render;
  render();
}
