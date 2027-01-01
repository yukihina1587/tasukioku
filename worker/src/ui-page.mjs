// The viewer is one page without data. It keeps the token in memory only and writes text, never HTML.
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
.day { margin:18px 0 4px; font-weight:700; color:var(--dim); }
.active { display:flex; flex-wrap:wrap; gap:6px; margin:8px 0; }
.active:empty { display:none; }
.period .chip.on { background:var(--accent); color:#fff; border-color:var(--accent); }
@media (max-width:640px) { .groups { grid-template-columns:minmax(0,1fr); } input[size] { width:100%; } }
.chip, .badge, .item { max-width:100%; overflow-wrap:anywhere; }
.meta { color:var(--dim); font-size:12px; }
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
let query = new URLSearchParams();
let period = '';
let session = '';
let lastDay = '';
let seq = 0;
let typing;
let busy = false;
const when = ms => new Date(ms).toLocaleString('ja-JP');
const dayKey = ms => new Date(ms).toLocaleDateString('ja-JP');
const ago = ms => { const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return 'たった今'; if (m < 60) return m + '分前';
  if (m < 1440) return Math.floor(m / 60) + '時間前'; if (m < 10080) return Math.floor(m / 1440) + '日前';
  return dayKey(ms); };

async function api(path, body) {
  const res = await fetch('/ui/api/' + path, { method: body ? 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.status);
  return data;
}

async function loadStats() {
  const stats = await api('stats');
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
      const shown = TRANSLATED.includes(name) || row.name === '-' ? label(row.name) : row.name;
      const chip = el('button', shown + ' ' + row.count, 'chip' + (chosen[name] === row.name ? ' on' : ''));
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

function item(row) {
  const button = el('button', null, 'item card');
  const hide = row.private && !$('reveal').checked;
  const badges = el('div');
  for (const [text, cls] of [[row.tool, 'badge tool'], [label(row.kind), 'badge'], [row.type && label(row.type), 'badge'], [row.repo, 'badge']])
    if (text) badges.append(el('span', text, cls));
  button.append(badges);
  button.append(el('div', hide ? '（' + label(row.category) + 'の記録。題名は伏せています）' : row.title, 'title'));
  button.append(el('div', [ago(row.occurred_at), when(row.occurred_at), row.device, row.ref].filter(Boolean).join(' ・ '), 'meta'));
  button.onclick = () => run(() => open(row.ref, button));
  return button;
}

function activeBar() {
  const bar = $('active');
  bar.replaceChildren();
  const add = (text, clear) => { const chip = el('button', text + ' ×', 'chip on'); chip.onclick = () => { clear(); syncChosen(); run(loadList); }; bar.append(chip); };
  for (const [name, value] of Object.entries(chosen)) if (value) add(TITLES[name] + ': ' + (TRANSLATED.includes(name) || value === '-' ? label(value) : value), () => { chosen[name] = ''; });
  if (period) add('期間: ' + period + '日', () => { period = ''; syncPeriod(); });
  if (session) add('同じセッション', () => { session = ''; });
  if ($('q').value) add('検索: ' + $('q').value, () => { $('q').value = ''; });
}
function syncChosen() {
  for (const chip of document.querySelectorAll('#groups .chip')) chip.classList.toggle('on', chosen[chip.dataset.group] === chip.dataset.name);
}
function syncPeriod() {
  for (const chip of document.querySelectorAll('.period .chip')) chip.classList.toggle('on', chip.dataset.days === period);
}

async function loadList(more) {
  // 'More' continues the last search, not whatever has been typed since.
  if (!more) {
    query = new URLSearchParams(Object.entries(chosen).filter(([, v]) => v));
    if ($('q').value) query.set('q', $('q').value);
    if (period) query.set('days', period);
    if (session) query.set('session', session);
    activeBar();
    // The old cursor does not belong to the new query, so 'more' waits for the new first page.
    next = null;
    $('more').hidden = true;
  }
  const mine = ++seq;
  const data = await api('records?' + query + (more ? '&before=' + encodeURIComponent(next) : ''));
  if (mine !== seq) return;
  next = data.next;
  if (!more) { $('list').replaceChildren(); lastDay = ''; }
  for (const row of data.items) {
    const day = dayKey(row.occurred_at);
    if (day !== lastDay) { lastDay = day; $('list').append(el('div', day, 'day')); }
    $('list').append(item(row));
  }
  if (!more && !data.items.length) $('list').append(el('p', '該当する記録はありません。'));
  $('more').hidden = !next;
}

async function open(ref, row) {
  const record = await api('record?ref=' + encodeURIComponent(ref));
  const box = $('detail');
  const meta = [when(record.occurred_at), record.repo, record.tool, record.device, ref, record.opened && 'AI が開いた回数 ' + record.opened].filter(Boolean).join(' ・ ');
  const parts = [el('h3', record.title), el('div', meta, 'meta'), el('pre', record.body)];
  if (record.files.length) parts.push(el('div', 'ファイル: ' + record.files.join(', '), 'meta'));
  const close = el('button', '閉じる');
  close.onclick = () => box.close();
  const remove = el('button', 'この記録を削除');
  remove.onclick = () => run(async () => {
    if (!confirm('この記録を削除します。元に戻せません。')) return;
    await api('delete', { ref });
    box.close();
    row.remove();
    await loadStats();
  });
  const buttons = [close, ' ', remove];
  if (record.session) {
    const same = el('button', '同じセッションの記録');
    same.onclick = () => { chosen = {}; period = ''; $('q').value = ''; session = record.session; syncChosen(); syncPeriod(); box.close(); run(loadList); };
    buttons.push(' ', same);
  }
  box.replaceChildren(...parts, ...buttons);
  box.showModal();
}

async function refresh() { await loadStats(); await loadList(); }

async function run(task) {
  $('error').textContent = '';
  try { await task(); } catch (error) { $('error').textContent = '失敗しました: ' + error.message; }
}

$('login').onsubmit = event => {
  event.preventDefault();
  token = $('token').value.trim();
  run(async () => { await refresh(); $('token').value = ''; $('login').hidden = true; $('app').hidden = false; });
};
$('search').onsubmit = event => { event.preventDefault(); clearTimeout(typing); run(loadList); };
$('more').onclick = () => {
  if (busy) return;
  busy = true;
  run(() => loadList(true)).finally(() => { busy = false; });
};
$('reveal').onchange = () => {
  // Private titles leave the screen at once, even if the reload fails.
  if (!$('reveal').checked) $('list').replaceChildren();
  run(loadList);
};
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
  do {
    done = (await api('reindex', {})).done;
    total += done;
    $('pending').textContent = total + ' 件を分類しました…';
  } while (done);
  await refresh();
});
`;

const BODY = String.raw`
<header><h1>tasu<span>kioku</span></h1><div id="stats" class="stats"></div><div id="error" role="alert"></div></header>
<main>
<form id="login" class="bar">
  <input id="token" type="password" autocomplete="off" placeholder="mcp-token の中身" size="48" required>
  <button>開く</button>
  <span class="meta">鍵は保存しません。ページを閉じると消えます。</span>
</form>
<div id="app" hidden>
  <form id="search" class="bar">
    <input id="q" placeholder="検索" size="32"><button>検索</button>
    <button type="button" id="clear">絞り込みを解除</button>
    <label><input type="checkbox" id="reveal"> 私的な分類の題名を表示</label>
    <button type="button" id="pending" hidden></button>
  </form>
  <div class="bar period"><span class="meta">期間:</span>
    <button type="button" class="chip" data-days="1">24時間</button>
    <button type="button" class="chip" data-days="7">7日</button>
    <button type="button" class="chip" data-days="30">30日</button>
  </div>
  <div id="active" class="active"></div>
  <div id="groups" class="groups"></div>
  <p class="meta">分類とリポジトリは、言葉とファイルのパスからの推定です。</p>
  <div id="list"></div>
  <button id="more" hidden>さらに表示</button>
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
