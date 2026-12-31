// The setup questions about distilling: who does it, and for which tools' turns.
import fs from 'node:fs';
import { findAgy, findClaude, findCodex, findMuse, MODEL_NAME } from '../../recorder/src/distill-call.mjs';
import { configFile } from './config.mjs';
import { TOOLS } from './tools.mjs';

export const FINDERS = { claude: findClaude, muse: findMuse, codex: findCodex, agy: findAgy };

// What is left open when a tool distills its own turns, said before it is chosen.
const OWN_RISK = {
  codex: 'ツールを完全には無効にできないため、会話に紛れた指示を実行する恐れがあります',
  agy: 'ファイル、コマンド、MCP は拒否しますが、ツール自体は残るため、会話に紛れた指示を完全には防げません。agy の会話履歴に、整理のたびに1件残ります',
};
const YES = ['y', 'yes', 'はい'];

// An earlier choice is what Enter keeps. null means no answer and nobody at a terminal.
function questions({ saved, ask, log, interactive }) {
  const confirm = async (question, byDefault) => {
    const reply = (await ask(`${question} ${byDefault ? '[Y/n]' : '[y/N]'}: `)).trim().toLowerCase();
    if (reply) return YES.includes(reply);
    return interactive ? byDefault : null;
  };
  const model = async (label, key) => {
    const current = saved[key] ?? null;
    const name = (await ask(`整理に使う ${label} のモデル（Enter で ${current ?? '標準'}）: `)).trim();
    if (!name) return current;
    if (MODEL_NAME.test(name)) return name;
    log('モデル名に使えない文字があるため、変更しません。');
    return current;
  };
  return { confirm, model };
}

// The one command line that distills every tool's turns. Claude is preferred: one call costs far
// fewer tokens than with Muse. Returns null when nothing was answered.
async function chooseShared({ saved, previous, tools, find, confirm, model, log, interactive }) {
  let answered = false;
  const claudePath = find.claude();
  if (claudePath) {
    const byDefault = previous === 'claude' || (saved.distill === undefined && interactive);
    const yes = await confirm('回答のたびに claude の小さいモデル（haiku）を1回呼び、決定や注意点を整理します。トークンを使い、他のツールの記録も claude に送られます。使いますか？', byDefault);
    if (yes === null) return null;
    if (yes) return { answered: true, choices: { distillWith: 'claude', claudePath } };
    answered = true;
  }
  const musePath = tools.includes('muse') || previous === 'muse' ? find.muse() : null;
  if (musePath) {
    const yes = await confirm('回答のたびに muse を1回呼んで整理しますか？ 1回で約2万トークン以上を使い、他のツールの記録も muse に送られます。', previous === 'muse');
    if (yes === null) return null;
    if (yes) return { answered: true, choices: { distillWith: 'muse', musePath, museModel: await model('Muse', 'museModel') } };
    return { answered: true, choices: null };
  }
  // An earlier choice whose program is not found right now is kept, not silently dropped.
  if ((previous === 'muse') || (previous === 'claude' && !claudePath)) {
    log(`${previous} が見つかりませんが、整理の設定はそのままにします。`);
    return { answered, choices: { distillWith: previous } };
  }
  return { answered, choices: null };
}

// Per tool: whether its turns are distilled at all, and for codex and agy whether by themselves.
async function chooseTools({ saved, tools, find, confirm, model, shared }) {
  const distillBy = { ...saved.distillBy };
  const own = {};
  const asked = [];
  let chosen = false;
  for (const tool of tools) {
    const { label } = TOOLS[tool];
    if (shared) {
      const on = await confirm(`${label} の会話を整理しますか？`, distillBy[tool] !== 'off');
      if (on === false) distillBy[tool] = 'off';
      else if (on === true && distillBy[tool] === 'off') delete distillBy[tool];
      if (distillBy[tool] === 'off') continue;
    }
    const file = OWN_RISK[tool] && find[tool]();
    if (!file) continue;
    const byDefault = saved.distill === true && distillBy[tool] === tool;
    const use = await confirm(`${label} の会話は ${label} 自身で整理しますか？（他の会社には送りません。注意: ${OWN_RISK[tool]}）`, byDefault);
    if (use === null) continue;
    asked.push(tool);
    if (use) {
      chosen = true;
      distillBy[tool] = tool;
      Object.assign(own, { [`${tool}Path`]: file, [`${tool}Model`]: await model(label, `${tool}Model`) });
    } else if (distillBy[tool] === tool) delete distillBy[tool];
  }
  return { distillBy, own, asked, chosen };
}

// Returns the settings to save. Without an answer nothing is written.
export async function chooseDistill({ home, tools, ask, log, interactive, find }) {
  if (!tools.length) return {};
  const saved = JSON.parse(fs.readFileSync(configFile(home), 'utf8'));
  const finders = { ...FINDERS, ...find };
  const { confirm, model } = questions({ saved, ask, log, interactive });
  const previous = saved.distill === true ? saved.distillWith ?? 'claude' : null;
  const shared = await chooseShared({ saved, previous, tools, find: finders, confirm, model, log, interactive });
  if (!shared) return {};
  const { distillBy, own, asked, chosen } = await chooseTools({ saved, tools, find: finders, confirm, model, shared: Boolean(shared.choices) });
  if (shared.choices) return { distill: true, ...shared.choices, distillBy, ...own };
  // Own distilling counts only if said yes now, or if it was on and was not asked about.
  const kept = saved.distill === true && Object.entries(distillBy).some(([tool, by]) => tool === by && !asked.includes(tool));
  if (chosen || kept) return { distill: true, distillWith: 'none', distillBy, ...own };
  if (!shared.answered && !asked.length) return {};
  const offOnly = Object.fromEntries(Object.entries(distillBy).filter(([tool, by]) => tool !== by));
  return { distill: false, distillBy: offOnly };
}
