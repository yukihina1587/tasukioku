// The viewer is one page without data. It keeps the token in memory only and writes text, never HTML.
import { NO_REPO } from './classify.mjs';

const STYLE = String.raw`
:root { --bg:#fbf7f0; --card:#fff; --ink:#1f2933; --dim:#6b7280; --line:#e4ddd2; --accent:#d9480f; }
@media (prefers-color-scheme: dark) { :root { --bg:#14181d; --card:#1f2630; --ink:#f0f3f6; --dim:#9aa4af; --line:#333d49; } }
* { box-sizing:border-box; }
[hidden] { display:none !important; }
body { margin:0; font:14px/1.6 system-ui, sans-serif; background:var(--bg); color:var(--ink); }
header, main { max-width:1100px; margin:0 auto; padding:12px 16px; }
header { display:flex; align-items:baseline; gap:14px; flex-wrap:wrap; }
.stats { color:var(--dim); font-size:13px; }
.stats b { color:var(--ink); font-size:16px; }
h1 { font-size:20px; margin:0; } h1 span { color:var(--accent); }
input, select, button { font:inherit; color:inherit; background:var(--card); border:1px solid var(--line); border-radius:6px; padding:6px 10px; }
button { cursor:pointer; }
.bar { display:flex; flex-wrap:wrap; gap:8px; margin:10px 0; }
.groups { display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:12px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:10px 14px; }
.chip { display:inline-block; margin:2px; padding:2px 8px; font-size:13px; }
.chip.on { border-color:var(--accent); color:var(--accent); }
.item { display:block; width:100%; text-align:left; margin:6px 0; border-left:4px solid var(--line); }
.item:hover { border-color:var(--accent); }
.item .title { font-weight:600; }
.badge { display:inline-block; padding:0 7px; margin-right:5px; border:1px solid var(--line); border-radius:99px; font-size:12px; color:var(--dim); }
.badge.tool { color:var(--accent); border-color:var(--accent); }
.badge.guess { border-style:dashed; }
.day { margin:18px 0 4px; font-weight:700; color:var(--dim); }
.active { display:flex; flex-wrap:wrap; gap:6px; margin:8px 0; }
.active:empty { display:none; }
.period .chip.on, .repos .chip.on { background:var(--accent); color:#fff; border-color:var(--accent); }
@media (max-width:640px) { .groups { grid-template-columns:minmax(0,1fr); } input[size] { width:100%; } }
.chip, .badge, .item { max-width:100%; overflow-wrap:anywhere; }
.meta { color:var(--dim); font-size:12px; }
.tabs { position:sticky; top:0; z-index:1; display:flex; gap:2px; overflow-x:auto; background:var(--bg); border-bottom:1px solid var(--line); }
.tabs button { flex:none; white-space:nowrap; background:none; border:0; border-bottom:3px solid transparent; border-radius:0; padding:8px 12px; color:var(--dim); }
.tabs button[aria-selected=true] { color:var(--ink); border-color:var(--accent); font-weight:700; }
.tabs button:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
.head { display:flex; flex-wrap:wrap; align-items:center; gap:8px 14px; margin:8px 0; }
.head h2 { flex:1; margin:0; font-size:17px; }
.head button { flex:none; }
.active { scroll-margin-top:56px; }
.tiles { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:8px; margin:12px 0; }
.tiles b { display:block; font-size:24px; line-height:1.3; overflow-wrap:anywhere; }
.chart { display:flex; gap:2px; height:150px; margin-top:8px; border-bottom:1px solid var(--dim); }
.col { flex:1; min-width:0; display:flex; align-items:flex-end; }
.col div { width:100%; background:var(--accent); border-radius:3px 3px 0 0; }
.col.on { background:var(--line); }
.axis { display:flex; justify-content:space-between; }
.days { columns:140px; margin:6px 0 0; padding:0; list-style:none; }
.share { display:block; width:100%; margin:4px 0; padding:4px 0; text-align:left; background:none; border:0; }
button.share:hover .name { color:var(--accent); text-decoration:underline; }
.share .line { display:flex; justify-content:space-between; gap:10px; }
.share .name { min-width:0; overflow-wrap:anywhere; }
.share .value { flex:none; color:var(--dim); }
.track { display:block; height:8px; background:var(--line); border-radius:4px; overflow:hidden; }
.fill { display:block; height:100%; min-width:2px; background:var(--accent); border-radius:4px; }
.steps { margin:4px 0; padding-left:10px; border-left:2px solid var(--accent); white-space:pre-wrap; }
.group { margin:18px 0 26px; }
.group h3 { margin:0; padding-bottom:4px; font-size:16px; border-bottom:2px solid var(--line); overflow-wrap:anywhere; }
.group .day { margin-top:10px; }
pre { white-space:pre-wrap; overflow-wrap:anywhere; font:inherit; }
dialog { width:min(800px, 92vw); color:var(--ink); background:var(--card); border:1px solid var(--line); border-radius:10px; }
`;

const SCRIPT = String.raw`
const LABELS = { life:'生活相談・人間関係', money:'家計・お金', health:'健康・睡眠', work:'仕事・業務', tech:'個人開発・技術',
  study:'学習・調査', shopping:'買い物・手続き', other:'その他・未判定', turn:'やり取り', finding:'発見など', note:'保存した記憶',
  discovery:'発見', decision:'決定', bugfix:'不具合修正', change:'変更', caution:'注意', resolved:'解決', '-':'未判定' };
const TITLES = { repo:'リポジトリ', category:'内容の分類', kind:'記録の形', type:'種類', tool:'ツール', project:'プロジェクト' };
let token = '';
let chosen = {};
let next = null;
const $ = id => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const label = name => Object.hasOwn(LABELS, name) ? LABELS[name] : name;
// Repository, tool and project names are shown as they are.
const TRANSLATED = ['category', 'kind', 'type'];
// A missing repository has a key of its own, as a repository may really be called '-'.
const NO_REPO = '${NO_REPO}';
const shown = (group, name) => {
  if (group === 'repo') return name === NO_REPO ? 'リポジトリなし' : name;
  return TRANSLATED.includes(group) || name === '-' ? label(name) : name;
};
// A guessed repository always says so, and what the guess is based on.
const BASES = { path:'ファイルのパス', session:'同じセッション' };
const repoText = row => row.repo_guess ? row.repo + '（推測: ' + BASES[row.repo_guess] + '）' : row.repo;
let query = new URLSearchParams();
let period = '';
let session = '';
let latest = null;
let tab = 'records';
let viewSeq = 0;
let viewNext = null;
// The first page of sessions, kept as it was received: titles are held back each time it is drawn.
// The epoch keeps an answer that was asked for before a change from being kept after it.
let sessionPage = null;
let sessionEpoch = 0;
const dropSessions = () => { sessionPage = null; sessionEpoch += 1; };
let seq = 0;
let typing;
const when = ms => new Date(ms).toLocaleString('ja-JP');
const dayKey = ms => new Date(ms).toLocaleDateString('ja-JP');
const ago = ms => { const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return 'たった今'; if (m < 60) return m + '分前';
  if (m < 1440) return Math.floor(m / 60) + '時間前'; if (m < 10080) return Math.floor(m / 1440) + '日前';
  return dayKey(ms); };

async function api(path, body) {
  const res = await fetch('/ui/api/' + path, { method: body ? 'POST' : 'GET',
    headers: { ...(token && { authorization: 'Bearer ' + token }), 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  // Without a valid sign-in, or once it has run out, the token still works.
  if (res.status === 401) $('login').hidden = false;
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.status);
  return data;
}

async function loadStats() {
  const stats = latest = await api('stats');
  if (stats.counts) $('stats').textContent = '';
  if (stats.counts) for (const [n, text] of [[stats.counts.total, '件の記録'], [stats.counts.today ?? 0, '件（24時間）'], [stats.counts.week ?? 0, '件（7日）']]) {
    const b = el('b', String(n)); $('stats').append(b, ' ' + text + '　');
  }
  $('pending').hidden = !stats.pending;
  $('pending').textContent = '未分類 ' + stats.pending + ' 件を分類する';
  $('groups').replaceChildren(...Object.keys(TITLES).map(name => {
    const card = el('section', null, 'card');
    card.append(el('strong', TITLES[name]), el('br'));
    for (const row of stats[name]) {
      const chip = el('button', shown(name, row.name) + ' ' + row.count, 'chip' + (chosen[name] === row.name ? ' on' : ''));
      chip.dataset.group = name; chip.dataset.name = row.name;
      chip.onclick = () => {
        chosen[name] = chosen[name] === row.name ? '' : row.name;
        for (const other of card.querySelectorAll('.chip')) other.classList.remove('on');
        chip.classList.toggle('on', !!chosen[name]);
        run(loadList);
      };
      card.append(chip);
    }
    return card;
  }));
}

const hidden = row => row.private && !$('reveal').checked;
const titleOf = row => hidden(row) ? '（' + label(row.category) + 'の記録。題名は伏せています）' : row.title;

function item(row) {
  const button = el('button', null, 'item card');
  button.dataset.ref = row.ref;
  const badges = el('div');
  for (const [text, cls] of [[row.tool, 'badge tool'], [label(row.kind), 'badge'], [row.type && label(row.type), 'badge'], [repoText(row), row.repo_guess ? 'badge guess' : 'badge']])
    if (text) badges.append(el('span', text, cls));
  button.append(badges);
  button.append(el('div', titleOf(row), 'title'));
  // Next steps say as much as the title, so they are held back with it.
  if (row.next_steps && !hidden(row)) button.append(el('div', row.next_steps, 'steps'));
  button.append(el('div', [ago(row.occurred_at), when(row.occurred_at), row.device, row.ref].filter(Boolean).join(' ・ '), 'meta'));
  button.onclick = () => run(() => open(row.ref));
  return button;
}

function sessionItem(row) {
  const button = el('button', null, 'item card');
  const badges = el('div');
  for (const name of row.tools) badges.append(el('span', name, 'badge tool'));
  for (const name of row.repos) badges.append(el('span', name, 'badge'));
  for (const name of row.guessed_repos) badges.append(el('span', name + '（推測）', 'badge guess'));
  button.append(badges, el('div', titleOf(row) || '（題名なし）', 'title'),
    el('div', [row.count + '件', ago(row.last_at), when(row.first_at) + ' 〜 ' + when(row.last_at)].join(' ・ '), 'meta'));
  button.onclick = () => showRecords({}, row.session);
  return button;
}

// Rows under a heading per day. The last heading is kept on the box, so that the next page continues it.
function clearRows(box) { box.replaceChildren(); box.dataset.day = ''; }
function addRows(box, rows, make = item) {
  for (const row of rows) {
    const day = dayKey(row.occurred_at ?? row.last_at);
    if (day !== box.dataset.day) { box.dataset.day = day; box.append(el('div', day, 'day')); }
    box.append(make(row));
  }
}

// The sections are repositories, so each item names its project.
function stepItem(row) {
  const button = item(row);
  if (row.project) button.firstChild.append(el('span', TITLES.project + ': ' + row.project, 'badge'));
  return button;
}

// Steps in one section per repository, the most recent repository first. A later page continues the sections already there.
let stepCounts = new Map();
function addSteps(box, rows) {
  for (const row of rows) {
    const name = row.repo ?? NO_REPO;
    let group = [...box.children].find(child => child.dataset.repo === name);
    if (!group) {
      group = el('section', null, 'group');
      group.dataset.repo = name;
      group.append(el('h3'));
      box.append(group);
    }
    addRows(group, [row], stepItem);
  }
  for (const group of box.children) {
    const name = group.dataset.repo;
    const loaded = group.querySelectorAll('.item').length;
    const total = stepCounts.get(name) ?? loaded;
    group.firstChild.replaceChildren(shown('repo', name) + ' ',
      el('span', total + '件' + (loaded < total ? '（' + loaded + '件を表示中）' : ''), 'meta'));
  }
}

// The chips set the same repository filter as the records tab, so the two cannot disagree.
function stepChips(repos) {
  stepCounts = new Map(repos.map(row => [row.name, row.count]));
  const rows = [{ name: '', count: repos.reduce((sum, row) => sum + row.count, 0) }, ...repos];
  // The chosen repository stays visible even if nothing in it matches any more.
  if (chosen.repo && !stepCounts.has(chosen.repo)) rows.push({ name: chosen.repo, count: 0 });
  const box = $('stepRepos');
  const focused = box.contains(document.activeElement);
  box.replaceChildren(...rows.map(row => {
    const chip = el('button', (row.name ? shown('repo', row.name) : '全部') + ' ' + row.count, 'chip');
    chip.type = 'button';
    chip.dataset.name = row.name;
    chip.onclick = () => {
      chosen.repo = chosen.repo === row.name ? '' : row.name;
      syncChosen();
      run(reload);
    };
    return chip;
  }));
  syncChosen();
  if (focused) box.querySelector('.on').focus();
}

function activeBar(bar, skip) {
  bar.replaceChildren();
  const add = (text, clear) => { const chip = el('button', text + ' ×', 'chip on'); chip.onclick = () => { clear(); syncChosen(); run(reload); }; bar.append(chip); };
  for (const [name, value] of Object.entries(chosen)) if (value && name !== skip) add(TITLES[name] + ': ' + shown(name, value), () => { chosen[name] = ''; });
  if (period) add('期間: ' + period + '日', () => { period = ''; syncPeriod(); });
  if (session) add('同じセッション', () => { session = ''; });
  if ($('q').value) add('検索: ' + $('q').value, () => { $('q').value = ''; });
}
function syncChosen() {
  for (const chip of document.querySelectorAll('#groups .chip')) chip.classList.toggle('on', chosen[chip.dataset.group] === chip.dataset.name);
  for (const chip of $('stepRepos').children) {
    const on = chip.dataset.name === (chosen.repo || '');
    chip.classList.toggle('on', on);
    chip.setAttribute('aria-pressed', String(on));
  }
}
function syncPeriod() {
  for (const chip of document.querySelectorAll('.period .chip')) chip.classList.toggle('on', chip.dataset.days === period);
}

// The filters of the records tab, as the API takes them.
function conditions() {
  const wanted = new URLSearchParams(Object.entries(chosen).filter(([, v]) => v));
  if ($('q').value) wanted.set('q', $('q').value);
  if (period) wanted.set('days', period);
  if (session) wanted.set('session', session);
  return wanted;
}

async function loadList(more) {
  // 'More' continues the last search, not whatever has been typed since.
  if (!more) {
    query = conditions();
    activeBar($('active'));
    // The old cursor does not belong to the new query, so 'more' waits for the new first page.
    next = null;
    $('more').hidden = true;
  }
  const mine = ++seq;
  const data = await api('records?' + query + (more ? '&before=' + encodeURIComponent(next) : ''));
  if (mine !== seq) return;
  next = data.next;
  if (!more) clearRows($('list'));
  addRows($('list'), data.items);
  if (!more && !data.items.length) $('list').append(el('p', '該当する記録はありません。'));
  $('more').hidden = !next;
}

// Opens the records tab with only these filters.
function showRecords(filter, name = '') {
  clearTimeout(typing);
  chosen = filter;
  session = name;
  period = '';
  $('q').value = '';
  syncChosen();
  syncPeriod();
  selectTab('records');
  run(async () => {
    await loadList();
    if (tab === 'records') $('active').scrollIntoView();
  });
}

// One bar of a share chart. Without a filter it is only text.
function share(name, count, total, filter) {
  const row = el(filter ? 'button' : 'div', null, 'share');
  const line = el('span', null, 'line');
  const percent = total ? count / total * 100 : 0;
  line.append(el('span', name, 'name'), el('span', count + '件（' + (percent > 0 && percent < 1 ? '1%未満' : Math.round(percent) + '%') + '）', 'value'));
  const track = el('span', null, 'track');
  const fill = el('span', null, 'fill');
  fill.style.width = Math.min(percent, 100) + '%';
  track.append(fill);
  row.append(line, track);
  if (filter) row.onclick = () => showRecords(filter);
  return row;
}

function shares(group, limit) {
  const card = el('section', null, 'card');
  card.append(el('strong', TITLES[group] + '別'));
  const total = latest.counts.total;
  const rows = latest[group].slice(0, limit);
  for (const row of rows) card.append(share(shown(group, row.name), row.count, total, { [group]: row.name }));
  const rest = total - rows.reduce((sum, row) => sum + row.count, 0);
  if (rest > 0) card.append(share('そのほか', rest, total));
  if (group === 'repo' && latest.guessed) card.append(el('p', '推測したリポジトリの記録 ' + latest.guessed + ' 件を含みます。', 'meta'));
  if (!total) card.append(el('p', '記録はありません。', 'meta'));
  return card;
}

function grid(...cards) {
  const box = el('div', null, 'groups');
  box.append(...cards);
  return box;
}

const shortDay = day => Number(day.slice(5, 7)) + '/' + Number(day.slice(8));

function dayChart(days) {
  const card = el('section', null, 'card');
  const text = day => shortDay(day.day) + '　' + day.count + '件';
  const most = Math.max(...days.map(day => day.count));
  const picked = el('div', '最多 ' + most + '件／日。棒に触れると、その日の件数を表示します。', 'meta');
  const chart = el('div', null, 'chart');
  chart.setAttribute('role', 'img');
  chart.setAttribute('aria-label', '日ごとの記録数（30日）。数値は下の一覧にあります。');
  for (const day of days) {
    const col = el('div', null, 'col');
    const bar = el('div');
    bar.style.height = most ? day.count / most * 100 + '%' : '0';
    if (day.count) bar.style.minHeight = '2px';
    col.append(bar);
    col.onpointerenter = col.onclick = () => {
      for (const other of chart.children) other.classList.toggle('on', other === col);
      picked.textContent = text(day);
    };
    chart.append(col);
  }
  const axis = el('div', null, 'axis meta');
  for (const day of [days[0], days[Math.floor(days.length / 2)], days.at(-1)]) axis.append(el('span', shortDay(day.day)));
  const table = el('details');
  const list = el('ul', null, 'days');
  for (const day of [...days].reverse()) list.append(el('li', text(day)));
  table.append(el('summary', '数値で見る'), list);
  card.append(el('strong', '日ごとの記録数（30日）'), picked, chart, axis, table);
  return card;
}

async function statsView() {
  const { days } = await api('activity?tz=' + encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone));
  const tiles = el('div', null, 'tiles');
  for (const [name, count] of [['全期間', latest.counts.total], ['7日', latest.counts.week ?? 0], ['30日', days.reduce((sum, day) => sum + day.count, 0)]]) {
    const tile = el('div', name, 'card meta');
    tile.append(el('b', String(count)));
    tiles.append(tile);
  }
  return [tiles, dayChart(days), el('p', '割合は全期間の記録に対するものです。押すとその記録に絞り込みます。', 'meta'),
    grid(shares('tool', 10), shares('category', 10), shares('repo', 10))];
}

// The counts are asked for with the first page only, as later pages do not change them.
function stepsPath(more) {
  const wanted = conditions();
  wanted.set('next_steps', '1');
  if (!more) wanted.set('by_repo', '1');
  return 'records?' + wanted;
}

// Every tab but the records tab. A view either draws itself or lists pages of rows.
const VIEWS = {
  stats: { title: '統計', note: '', render: statsView },
  sessions: { title: 'セッション', note: '押すと、そのセッションの記録に絞り込みます。', path: () => 'sessions?', make: sessionItem },
  decisions: { title: '決定事項', note: '種類が「決定」の記録です。', path: () => 'records?type=decision' },
  steps: { title: '次の一手', note: '次にすることが書かれた記録です。「記録」タブの検索・期間などの絞り込みも反映します。', path: stepsPath, add: addSteps },
  cautions: { title: '注意', note: '種類が「注意」の記録です。', path: () => 'records?type=caution' + ($('unresolved').checked ? '&unresolved=1' : '') },
  projects: { title: 'プロジェクト', note: '押すと、その記録に絞り込みます。', render: () => [grid(shares('project'), shares('repo'))] },
};

async function loadView(more) {
  const view = VIEWS[tab];
  const mine = ++viewSeq;
  const keep = view === VIEWS.sessions && !more;
  const epoch = sessionEpoch;
  if (!more) { clearRows($('viewList')); viewNext = null; $('viewMore').hidden = true; }
  if (!more && view === VIEWS.steps) activeBar($('stepsActive'), 'repo');
  $('viewNote').textContent = '読み込み中…';
  try {
    if (view.render) {
      const nodes = await view.render();
      if (mine === viewSeq) $('viewList').append(...nodes);
      return;
    }
    const data = (keep && sessionPage) || await api(view.path(more) + (more ? '&before=' + encodeURIComponent(viewNext) : ''));
    if (keep && epoch === sessionEpoch) sessionPage = data;
    if (mine !== viewSeq) return;
    viewNext = data.next;
    if (data.repos) stepChips(data.repos);
    (view.add ?? addRows)($('viewList'), data.items, view.make);
    if (!more && !data.items.length) $('viewList').append(el('p', '該当する記録はありません。'));
    $('viewMore').hidden = !viewNext;
  } finally {
    if (mine === viewSeq) $('viewNote').textContent = view.note;
  }
}

const tabs = [...document.querySelectorAll('[role=tab]')];
function selectTab(name) {
  tab = name;
  // An answer for the tab that was left must not be drawn.
  viewSeq += 1;
  for (const button of tabs) {
    const on = button.dataset.tab === name;
    button.setAttribute('aria-selected', String(on));
    button.tabIndex = on ? 0 : -1;
    if (on) button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  $('records').hidden = name !== 'records';
  $('view').hidden = name === 'records';
  if (name === 'records') return;
  $('view').setAttribute('aria-labelledby', 'tab-' + name);
  $('viewTitle').textContent = VIEWS[name].title;
  $('unresolvedBox').hidden = name !== 'cautions';
  $('stepsBox').hidden = name !== 'steps';
  // Counts from an earlier visit may belong to other filters.
  $('stepRepos').replaceChildren();
}

async function open(ref) {
  const record = await api('record?ref=' + encodeURIComponent(ref));
  const box = $('detail');
  const meta = [when(record.occurred_at), repoText(record), record.tool, record.device, ref, record.opened && 'AI が開いた回数 ' + record.opened].filter(Boolean).join(' ・ ');
  const parts = [el('h3', record.title), el('div', meta, 'meta'), el('pre', record.body)];
  if (record.files.length) parts.push(el('div', 'ファイル: ' + record.files.join(', '), 'meta'));
  const close = el('button', '閉じる');
  close.onclick = () => box.close();
  const remove = el('button', 'この記録を削除');
  remove.onclick = () => run(async () => {
    if (!confirm('この記録を削除します。元に戻せません。')) return;
    await api('delete', { ref });
    // Its session may have another count or title now, or be gone.
    dropSessions();
    box.close();
    // The same record may be listed in the records tab and in another one.
    for (const row of document.querySelectorAll('.item')) if (row.dataset.ref === ref) row.remove();
    await Promise.all([loadStats(), ['sessions', 'steps'].includes(tab) && loadView()]);
  });
  const buttons = [close, ' ', remove];
  if (record.session) {
    const same = el('button', '同じセッションの記録');
    same.onclick = () => { box.close(); showRecords({}, record.session); };
    buttons.push(' ', same);
  }
  box.replaceChildren(...parts, ...buttons);
  box.showModal();
}

async function reload() { await Promise.all([loadList(), tab !== 'records' && loadView()]); }
async function refresh() { await loadStats(); await reload(); }

async function run(task) {
  $('error').textContent = '';
  try { await task(); } catch (error) { $('error').textContent = '失敗しました: ' + error.message; }
}

async function enter() { await refresh(); $('token').value = ''; $('login').hidden = true; $('app').hidden = false; }
// Signed in through Cloudflare Access, the list opens at once. In every other case the page asks for the token.
async function start() {
  let signedIn = false;
  try { signedIn = (await api('session')).authenticated === true; } catch {}
  if (signedIn) await run(enter);
  if ($('app').hidden) $('login').hidden = false;
}
$('login').onsubmit = event => {
  event.preventDefault();
  token = $('token').value.trim();
  run(enter);
};
$('search').onsubmit = event => { event.preventDefault(); clearTimeout(typing); run(loadList); };
for (const [id, load, current] of [['more', loadList, () => seq], ['viewMore', loadView, () => viewSeq]]) {
  // The number of the request in flight. Once a newer one has started, it no longer blocks the button.
  let busy = 0;
  $(id).onclick = () => {
    if (busy === current()) return;
    const done = run(() => load(true));
    // The load has already taken its number.
    const mine = busy = current();
    done.finally(() => { if (busy === mine) busy = 0; });
  };
}
$('reveal').onchange = () => {
  // Private titles leave every tab at once, even if the reload fails.
  if (!$('reveal').checked) { clearRows($('list')); clearRows($('viewList')); }
  run(reload);
};
for (const button of tabs) button.onclick = () => {
  selectTab(button.dataset.tab);
  if (tab !== 'records') run(loadView);
};
$('tabs').onkeydown = event => {
  const at = tabs.indexOf(document.activeElement);
  const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: -1 }[event.key];
  if (at < 0 || to === undefined) return;
  event.preventDefault();
  tabs.at(to % tabs.length).focus();
};
$('unresolved').onchange = () => run(loadView);
// The counts are read again only on request; opening a tab uses the ones already here.
$('viewRefresh').onclick = () => run(async () => {
  if (tab === 'sessions') dropSessions();
  if (VIEWS[tab].render) await loadStats();
  if (tab !== 'records') await loadView();
});
$('clear').onclick = () => {
  clearTimeout(typing);
  chosen = {};
  period = '';
  session = '';
  $('q').value = '';
  syncChosen();
  syncPeriod();
  run(loadList);
};
for (const chip of document.querySelectorAll('.period .chip')) chip.onclick = () => {
  period = period === chip.dataset.days ? '' : chip.dataset.days;
  syncPeriod();
  run(loadList);
};
const later = () => { clearTimeout(typing); typing = setTimeout(() => run(loadList), 400); };
$('q').oninput = e => { if (!e.isComposing) later(); };
$('q').addEventListener('compositionstart', () => clearTimeout(typing));
$('q').addEventListener('compositionend', later);
$('pending').onclick = () => run(async () => {
  let total = 0;
  let done;
  try {
    do {
      done = (await api('reindex', {})).done;
      total += done;
      $('pending').textContent = total + ' 件を分類しました…';
    } while (done);
  } finally {
    // A session kept from before may have become private, even if a later batch failed.
    dropSessions();
  }
  await refresh();
});
start();
`;

const BODY = String.raw`
<header><h1>tasu<span>kioku</span></h1><div id="stats" class="stats"></div><div id="error" role="alert"></div></header>
<main>
<form id="login" class="bar" hidden>
  <input id="token" type="password" autocomplete="off" placeholder="mcp-token の中身" size="48" required>
  <button>開く</button>
  <span class="meta">鍵は保存しません。ページを閉じると消えます。</span>
</form>
<div id="app" hidden>
  <div id="tabs" class="tabs" role="tablist" aria-label="表示の切り替え">
    <button type="button" role="tab" id="tab-records" data-tab="records" aria-controls="records" aria-selected="true">記録</button>
    <button type="button" role="tab" id="tab-stats" data-tab="stats" aria-controls="view" aria-selected="false" tabindex="-1">統計</button>
    <button type="button" role="tab" id="tab-sessions" data-tab="sessions" aria-controls="view" aria-selected="false" tabindex="-1">セッション</button>
    <button type="button" role="tab" id="tab-decisions" data-tab="decisions" aria-controls="view" aria-selected="false" tabindex="-1">決定事項</button>
    <button type="button" role="tab" id="tab-steps" data-tab="steps" aria-controls="view" aria-selected="false" tabindex="-1">次の一手</button>
    <button type="button" role="tab" id="tab-cautions" data-tab="cautions" aria-controls="view" aria-selected="false" tabindex="-1">注意</button>
    <button type="button" role="tab" id="tab-projects" data-tab="projects" aria-controls="view" aria-selected="false" tabindex="-1">プロジェクト</button>
  </div>
  <div class="bar">
    <label><input type="checkbox" id="reveal"> 私的な分類の題名を表示</label>
    <button type="button" id="pending" hidden></button>
  </div>
  <div id="records" role="tabpanel" aria-labelledby="tab-records">
  <form id="search" class="bar">
    <input id="q" placeholder="検索" size="32"><button>検索</button>
    <button type="button" id="clear">絞り込みを解除</button>
  </form>
  <div class="bar period"><span class="meta">期間:</span>
    <button type="button" class="chip" data-days="1">24時間</button>
    <button type="button" class="chip" data-days="7">7日</button>
    <button type="button" class="chip" data-days="30">30日</button>
  </div>
  <div id="groups" class="groups"></div>
  <p class="meta">分類とリポジトリは、言葉とファイルのパスからの推定です。保存時にリポジトリが決まらなかった記録は、表示する時に推測し、「推測」と付けます。</p>
  <div id="active" class="active"></div>
  <div id="list"></div>
  <button id="more" hidden>さらに表示</button>
  </div>
  <div id="view" role="tabpanel" hidden>
    <div class="head">
      <h2 id="viewTitle"></h2>
      <label id="unresolvedBox" hidden><input type="checkbox" id="unresolved" checked> 解決済みを除く</label>
      <button type="button" id="viewRefresh">更新</button>
    </div>
    <div id="stepsBox" hidden>
      <div id="stepsActive" class="active"></div>
      <div id="stepRepos" class="bar repos" role="group" aria-label="リポジトリで絞り込む"></div>
    </div>
    <p id="viewNote" class="meta" role="status"></p>
    <div id="viewList"></div>
    <button type="button" id="viewMore" hidden>さらに表示</button>
  </div>
</div>
<dialog id="detail"></dialog>
</main>
`;

export async function uiPage() {
  // Only this exact script may run, and it may only talk to this server.
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(SCRIPT));
  const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>tasukioku</title><style>${STYLE}</style></head><body>${BODY}<script>${SCRIPT}</script></body></html>`;
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    },
  });
}
