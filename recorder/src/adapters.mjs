// One entry per tool: turn its hook input into a common event, and its context into its output format.
// Verified on Windows with Claude Code 2.1, Codex CLI 0.180, Antigravity CLI 1.6 and Muse Code 1.5.
import fs from 'node:fs';

const FILE_KEYS = ['file_path', 'path', 'Path', 'filePath', 'TargetFile', 'AbsolutePath'];
const WRITE_TOOLS = /edit|write|patch|replace|create/i;

export function editedFiles(toolName, input) {
  if (!WRITE_TOOLS.test(String(toolName)) || !input) return [];
  const direct = FILE_KEYS.map(key => input[key]).filter(v => typeof v === 'string');
  const patch = typeof input === 'string' ? input : String(input.input ?? input.patch ?? input.command ?? '');
  const patched = [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(m => m[1].trim());
  return [...new Set([...direct, ...patched])];
}

// Claude Code, Codex and Muse share the same hook input shape.
function claudeStyle(event, data) {
  const base = { session: data.session_id, cwd: data.cwd };
  if (event === 'SessionStart') return { ...base, type: 'start' };
  if (event === 'UserPromptSubmit') return { ...base, type: 'prompt', text: data.prompt };
  if (event === 'PostToolUse') return { ...base, type: 'files', files: editedFiles(data.tool_name, data.tool_input) };
  if (event === 'Stop') return { ...base, type: 'end', text: data.last_assistant_message };
  return null;
}

// Antigravity does not pass the final answer, so it is read from the transcript it points to.
function lastAnswer(file) {
  let lines;
  try { lines = fs.readFileSync(file, 'utf8').trim().split('\n').reverse(); }
  catch { return ''; }
  for (const line of lines) {
    let entry;
    // A line still being written must not hide the rest.
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry.type === 'PLANNER_RESPONSE' && entry.content) return entry.content;
    // Never reach back into an earlier turn.
    if (entry.type === 'USER_INPUT') break;
  }
  return '';
}

function antigravity(event, data) {
  const base = { session: data.conversationId, cwd: data.cwd ?? data.workspacePaths?.[0] };
  if (event === 'SessionStart') return { ...base, type: 'start' };
  if (event === 'PreInvocation') return data.invocationNum === 0 ? { ...base, type: 'prompt', text: data.lastUserInput } : null;
  if (event === 'PostToolUse') return { ...base, type: 'files', files: editedFiles(data.toolCall?.name, data.toolCall?.args) };
  if (event === 'Stop') return { ...base, type: 'end', text: lastAnswer(data.transcriptPath) };
  return null;
}

const asAdditionalContext = (text, event) => JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });

export const ADAPTERS = {
  'claude-code': { events: ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop'], read: claudeStyle, context: asAdditionalContext },
  codex: { events: ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop'], read: claudeStyle, context: asAdditionalContext },
  muse: { events: ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop'], read: claudeStyle, context: text => text },
  agy: {
    events: ['SessionStart', 'PreInvocation', 'PostToolUse', 'Stop'],
    read: antigravity,
    context: text => JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] }),
    empty: '{}',
  },
};
