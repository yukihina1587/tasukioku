import fs from 'node:fs';
import path from 'node:path';

export const settingsFile = home => path.join(home, '.claude', 'settings.json');
const forwardSlashes = p => p.replace(/\\/g, '/');

export function readSettings(home) {
  const file = settingsFile(home);
  if (!fs.existsSync(file)) return {};
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) { throw new Error(`settings.json を読めないため変更しません: ${error.message}`); }
}

export function hasHook(settings, event, isOurs) {
  return (settings.hooks?.[event] || []).some(g => (g.hooks || []).some(h => isOurs(forwardSlashes(String(h.command || '')))));
}

// Replaces only our own outdated entries and keeps every other hook.
export function addHook(settings, event, hook, isOurs, matcher) {
  const groups = settings.hooks?.[event] || [];
  const ours = h => isOurs(forwardSlashes(String(h.command || '')));
  const found = groups.flatMap(g => g.hooks || []).filter(ours);
  if (found.length === 1 && found[0].command === hook.command) return settings;
  const kept = groups.flatMap(g => {
    const hooks = (g.hooks || []).filter(h => !ours(h));
    if (hooks.length === (g.hooks || []).length) return [g];
    return hooks.length ? [{ ...g, hooks }] : [];
  });
  return { ...settings, hooks: { ...settings.hooks, [event]: [...kept, { ...(matcher && { matcher }), hooks: [hook] }] } };
}

export function installHook({ home, event, hook, isOurs, matcher, log }) {
  const link = settingsFile(home);
  const file = fs.existsSync(link) ? fs.realpathSync(link) : link;
  const settings = readSettings(home);
  const next = addHook(settings, event, hook, isOurs, matcher);
  if (next === settings) return log(`${event} フックは設定済みです。`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak-${Date.now()}`);
  const mode = fs.existsSync(file) ? fs.statSync(file).mode : 0o600;
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2), { mode });
  fs.renameSync(`${file}.tmp`, file);
  return log(`${event} フックを追加しました。`);
}
