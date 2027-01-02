// Keyword classification for the viewer. No model is called, so these are estimates.
export const PRIVATE_CATEGORIES = ['life', 'money', 'health'];

// Private records stay out of handoffs, hints and search unless the user's setup asks for them.
// Rows not classified yet are kept. The names are constants, so they are written into the SQL.
export const notPrivate = column => `(${column} IS NULL OR ${column} NOT IN (${PRIVATE_CATEGORIES.map(name => `'${name}'`).join(', ')}))`;

const WORDS = {
  life: ['恋愛', '交際', '夫婦', '家族', '友人', '人間関係', '悩み', '相談相手', '不安', '喧嘩', 'けんか', '結婚', '離婚'],
  money: ['家計', '給料', '給与', '年収', '貯金', '投資', '税金', '確定申告', 'ローン', '保険料', '支出', '収入'],
  health: ['睡眠', '健康', '病院', '通院', '服薬', '症状', '体調', '頭痛', 'ストレス', '体重', '診断'],
  work: ['業務', '会議', '顧客', '取引先', '上司', '同僚', '納期', '見積', '請求書', '職場'],
  study: ['学習', '勉強', '調査', '調べ', '講座', '試験', '教材', '論文'],
  shopping: ['購入', '注文', '返品', '配送', '解約', '申し込み', '手続き', '予約', '価格比較'],
};
const TECH = /\b(git|github|npm|api|sql|worker|deploy|build|test|bug|readme|cli|hook|server|database|commit|push)\b|コード|実装|修正|不具合|テスト|デプロイ|設定/i;
// One passing word is not enough to call something private.
const PRIVATE_HITS = 2;

// English is matched as whole words, so that tax is not found in syntax.
const ENGLISH = {
  life: /\b(girlfriend|boyfriend|marriage|divorce|family|friend|relationship|wedding|quarrel|anxious)\b/g,
  money: /\b(salary|income|savings|mortgage|loan|debt|taxes|rent|insurance|budget)\b/g,
  health: /\b(sleep|hospital|doctor|medication|symptom|diagnosis|headache|depression|therapy|illness)\b/g,
};

const count = (text, words) => words.reduce((n, word) => n + (text.includes(word) ? 1 : 0), 0);
const countEnglish = (text, pattern) => (pattern ? new Set(text.toLowerCase().match(pattern)).size : 0);

export function categorize(title, body, files = []) {
  const text = `${title}\n${body}`;
  const scores = Object.entries(WORDS).map(([name, words]) => [name, count(text, words) + countEnglish(text, ENGLISH[name])]).sort((a, b) => b[1] - a[1]);
  const [name, score] = scores[0];
  // Work on files is development, whatever words it mentions.
  if (files.length || TECH.test(text)) return 'tech';
  if (PRIVATE_CATEGORIES.includes(name)) return score >= PRIVATE_HITS ? name : 'other';
  return score ? name : 'other';
}

// Folder names that hold several repositories.
export const PARENTS = new Set(['repos', 'repositories', 'repositries', 'projects', 'workspace']);

// Stands for "no repository" in the viewer. Names are single path parts, so none can contain a slash.
export const NO_REPO = '/';

// The repository the files belong to: the folder right below a parent folder, otherwise the
// project itself when the files are inside it.
export function inferRepo(files, projectKey) {
  const project = String(projectKey ?? '').split(/[:/]/).pop().toLowerCase();
  const votes = new Map();
  for (const file of files) {
    const parts = String(file).split(/[\\/]+/);
    const lower = parts.map(part => part.toLowerCase());
    // .claude/projects holds session data, not repositories.
    const at = lower.findLastIndex((part, i) => PARENTS.has(part) && lower[i - 1] !== '.claude');
    let repo = null;
    // Needs something below it, or it is just a file in the parent folder itself.
    if (at >= 0 && at + 2 < parts.length) repo = parts[at + 1];
    else if (at < 0 && project && !PARENTS.has(project)) {
      const relative = !/^([a-z]:|[\\/])/i.test(file);
      if (relative || lower.includes(project)) repo = project;
    }
    if (repo) votes.set(repo, (votes.get(repo) ?? 0) + 1);
  }
  return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
