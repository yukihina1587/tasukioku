// Text a tool puts in the prompt's place or in front of it: the user did not write it.
const BLOCK = /^\s*<(task-notification|system-reminder|local-command-stdout|local-command-caveat)\b[^>]*>[\s\S]*?<\/\1>/;
const WHOLE = /^\s*(<(task-notification|system-reminder|local-command-stdout|local-command-caveat)\b|\[SYSTEM NOTIFICATION|This session is being continued from a previous conversation)/;

// What the user wrote, or '' when all of it is a notice.
export function userText(text) {
  let rest = String(text ?? '');
  while (BLOCK.test(rest)) rest = rest.replace(BLOCK, '');
  return WHOLE.test(rest) ? '' : rest.trim();
}
