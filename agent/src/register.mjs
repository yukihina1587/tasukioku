// Registers the search-and-save tools using each tool's own `mcp` command.
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { quote } from './tools.mjs';

const BRIDGE = fileURLToPath(new URL('./mcp-bridge.mjs', import.meta.url));
const NAME = 'tasukioku';

const CLI = {
  'claude-code': { add: `claude mcp add --scope user ${NAME} --`, remove: `claude mcp remove --scope user ${NAME}` },
  codex: { add: `codex mcp add ${NAME} --`, remove: `codex mcp remove ${NAME}` },
  agy: { add: `agy mcp add ${NAME} --`, remove: `agy mcp remove ${NAME}` },
  muse: { add: `muse mcp add ${NAME} --user --`, remove: `muse mcp remove ${NAME} --user` },
};

const run = command => execSync(command, { stdio: 'ignore', timeout: 60000 });

export function registerMcp(tool, home, exec = run) {
  const { add, remove } = CLI[tool];
  // Replacing our own entry makes a second setup pick up a moved repository.
  try { exec(remove); } catch {}
  exec(`${add} ${quote(process.execPath)} ${quote(BRIDGE)} --home ${quote(home)}`);
}
