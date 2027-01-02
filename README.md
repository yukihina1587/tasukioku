<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img src="docs/logo.svg" alt="tasukioku" width="330">
  </picture>
</h1>

[日本語](README.ja.md)

Shared memory for your AI coding tools, across tools and PCs, with automatic handoff.
*tasuki* (the relay sash) + *kioku* (memory).

- **One memory for every tool**: decisions, preferences and pitfalls saved in one tool are found from the others.
- **Automatic**: hooks record each turn and give the next session a short handoff.
- **Light on tokens**: the handoff is built from your prompt, the edited file names and the final answer without calling a model. One small-model call per turn sorts out decisions and pitfalls; turn it off and recording uses no tokens.
- **Across tools**: Claude Code, Codex CLI, Antigravity CLI (agy), Muse Code.
- **Your data stays yours**: keep it in one file on your PC, or in a Cloudflare Worker and D1 database in your own account to share it between PCs. There is no shared service.

![Work recorded from any tool is handed to the next session in any tool](docs/flow.svg)

![A task done in Claude Code, then picked up in Antigravity CLI](docs/handoff-demo.svg)

*Real prompts and replies from a demo project, drawn as a terminal. The second tool was told nothing about the first session.*

**Status: early.** On Windows, all four tools have recorded real conversations to a Cloudflare server. macOS and Linux have not been tried with the real tools. Recording of edited file names was confirmed with Claude Code only.

## Quick start (this PC only)

Needs Node 22.16+ and at least one of the tools above. No account, no server, no `npm install`.

```bash
git clone https://github.com/yukihina1587/tasukioku
cd tasukioku
node agent/src/cli.mjs setup   # press Enter at the first question
```

`setup` asks for the folder to record, then asks before adding hooks and the search/save tools to each tool it finds. Messages are in Japanese for now.

- **Codex**: hooks do not run until you trust them with `/hooks`.
- **Without a screen** (checked on Windows with Codex CLI 0.180, agy 1.6.7, Muse Code 1.5.5):
  - `codex exec` does not run the Stop hook, so the turn is not recorded. Calls to the memory tools are cancelled unless an approval mode such as `--approve-for-me` is used, and that review may still refuse `save`.
  - `agy -p` denies the memory tools unless `permissions.allow` holds `mcp(tasukioku/*)`.
  - `muse exec` does not load the memory tools in a folder it does not trust (`--trust-workspace`) and uses its own memory instead.
- Keep the cloned repository where it is: the hooks run from it.

## This PC or Cloudflare

| | This PC | Cloudflare |
|---|---|---|
| Stored in | `~/.tasukioku/memory.db` | your own D1 database |
| Account | none | Cloudflare |
| Handoff between tools | yes | yes |
| Handoff between PCs | no | yes |
| Viewer | `node agent/src/cli.mjs ui` | `<URL>/ui` |

On this PC the file is not encrypted, and if the PC is lost so are the records.

Move between them at any time. You see the number of records first, and the old copy stays:

```bash
node agent/src/cli.mjs switch https://<your-worker>.workers.dev
node agent/src/cli.mjs switch local
```

Record numbers such as `f12` differ between the two.

## Using Cloudflare

Needs Node 22.19+ for the deploy tool.

### 1. Deploy your server

```bash
cd worker
npm install
npx wrangler login
npx wrangler d1 create tasukioku   # put the printed database_id into wrangler.toml
npm run deploy
```

### 2. Create and register tokens

```bash
cd ..
node agent/src/cli.mjs tokens   # keeps tokens that already exist
cd worker
npx wrangler secret put SYNC_TOKEN   # contents of ~/.tasukioku/sync-token
npx wrangler secret put MCP_TOKEN    # contents of ~/.tasukioku/mcp-token
```

### 3. Use it

Already set up on this PC: run `switch <URL>`. New PC: copy the two token files, run `setup` and enter the URL. Keep the same folder name. Automatic sending is on only if you agree.

If secrets must not sit in files on a PC, name a command that prints each token instead. Before running `setup`, create the `~/.tasukioku` folder and put this in `config.json` inside it (if the file exists, add the `tokenCommands` key to it), then enter the URL in `setup`, and skip copying the token files. A token file, when present, wins over the command. The command must print only the token, and runs in cmd.exe on Windows and `/bin/sh` elsewhere. Every hook starts a new process and runs it again, so use one that answers quickly without asking for confirmation.

```json
{
  "tokenCommands": {
    "sync-token": "op read op://vault/tasukioku/sync-token",
    "mcp-token": "op read op://vault/tasukioku/mcp-token"
  }
}
```

## AI distilling

On by default: press Enter at the question in `setup`, or answer `n` to turn it off. After each finished turn one model call stores typed records: discovery, decision, bugfix, change, caution. Very short turns are skipped and there are at most 100 calls a day (`distillDailyLimit`). The turn is masked before it is sent. `stats` shows the tokens used.

| Installed | Called | Model |
|---|---|---|
| `claude` | `claude` for every tool's turns | `haiku`, which follows the newest Haiku (`distillModel`) |
| Muse Code only | `muse`, off unless you answer `y` (about 22,000 input tokens a call) | Muse's default, or `museModel` |
| Codex or agy, for their own turns | `codex` / `agy`, off unless you answer `y` | their default, or `codexModel` / `agyModel` (about 7,000 input tokens a call for Codex, 13,000 for agy in our test) |

`setup` also asks for each tool whether its turns are distilled at all. Unless Codex or agy distill their own, their turns go to Anthropic or Meta.

**Distilling with Codex or agy carries a risk.** The text of a turn can contain instructions picked up from a web page or a file. `claude` and Muse are run with no tools. Codex keeps some tools even with the optional features switched off (in two tries it could not read a file). agy is run with rules that deny reading, writing, commands and MCP, which blocked every attempt we made, but its tools are still there. agy also keeps each distilled turn in its own conversation history; it has no option to turn that off.

With `claude` installed you can still choose Codex or agy only: answer `n` to the `claude` question.

If the chosen model cannot be used, the tool's default model is tried once. That, and any failure, is reported at the start of the next session and by `stats`.

Up to three records related to your prompt are also suggested to the model. With Cloudflare this needs automatic sending, and the words of the prompt are sent to your server; set `"promptHints": false` to stop it. Redeploy the server after updating; until then nothing is suggested.

**Settled cautions drop out.** When a later turn shows that a caution no longer applies, AI distilling notes it and the handoff stops showing it. Nothing is deleted. The judgement can be wrong. Only the five newest cautions of the last seven days are considered, recorded on the same PC by tools that share the same distiller. With Cloudflare, redeploy the server after updating.

**Private matters stay out.** Records that look like life, money or health talk are left out of the handoff, the suggestions and search. The judgement is by keywords, so it can miss; it is not a protection. Such turns are also not distilled. To include them, set `"includePrivate": true` in `~/.tasukioku/config.json`. With Cloudflare, redeploy the server after updating, or nothing is left out. Records stored by an early version without categories are judged once you open the viewer.

## Search and save

`setup` registers the `tasukioku` MCP server in each tool with that tool's own `mcp add` command. It runs locally and reads the token from its file, so no tool config holds the token.

At the start of a session the model is told to save decisions, preferences and pitfalls you confirm, and to search before asking about past work. Saving uses a few tokens of the model you are already talking to; no other model is called.

The tool may ask you to approve these calls. `codex exec` (non-interactive) cancels them. Saving without being asked was checked with Claude Code only.

### Apps without hooks

An app that can only connect to a remote MCP server (an assistant on a phone, for example) can use `https://<your worker>/mcp` with the header `Authorization: Bearer <mcp-token>`. It gets one more tool, `log`, which records an exchange so that other tools can continue from it. The tool asks the model to call it by itself, so a turn can be missed, and each call costs a few output tokens. Secrets are masked and private topics are set aside on the server; `denyTerms` and `redactTerms` from a PC do not apply. `mcp-token` can also delete records, so give it only to apps you trust.

## What is recorded and sent

- Only the folders you chose (and their subfolders)
- Your prompt, the names of edited files and the final answer. Long text is cut in the middle
- agy does not pass its final answer to hooks, so it is read from agy's transcript file
- Turns containing a word in `denyTerms` are not recorded; words in `redactTerms` are masked (both in `~/.tasukioku/config.json`)
- Common API key and password formats are masked. **Masking cannot find every secret**

## Viewer

![The viewer with demo data](docs/viewer.png)

With Cloudflare, open `<URL>/ui`; for this PC, run `node agent/src/cli.mjs ui`. Enter the contents of `~/.tasukioku/mcp-token` to browse, search, filter by repository and category, and delete records. See [docs/viewer.md](docs/viewer.md).

## Coming from claude-mem

```bash
node agent/src/cli.mjs import claude-mem   # add --db <path> if the database is elsewhere
```

Brings your claude-mem history over: observations become findings, summaries become turns. Projects are matched by folder **name**. You see a preview first, and records claude-mem marked sensitive stay on your PC. Running it again sends only what is new in claude-mem. It does not compare with what tasukioku recorded itself, so if both ran side by side, import once and do not import that period again.

## Commands

```bash
node agent/src/cli.mjs preview   # what would be sent next
node agent/src/cli.mjs sync      # send now
node agent/src/cli.mjs stats     # how much is loaded, what agents opened, and the last send
node agent/src/cli.mjs snapshot  # copy the records to one file for analysis
node agent/src/cli.mjs rules     # list decisions and cautions; add chosen ones to AGENTS.md
node agent/src/cli.mjs export --md  # write the records as Markdown
```

See [docs/analytics.md](docs/analytics.md) for querying the copy with DuckDB.

Errors are written to `~/.tasukioku/alerts.log`.

## Turning records into rules

Run these in a recorded project folder.

```bash
node <path>/agent/src/cli.mjs rules              # decisions and cautions so far
node <path>/agent/src/cli.mjs rules add f12 f15  # write them into AGENTS.md
node <path>/agent/src/cli.mjs rules remove f12
```

Only the titles you choose from this project's list are written, inside a marked block; the rest of the file is left alone, and a file that is not UTF-8 is not touched. It asks first and writes nothing without a terminal. Read each line: it becomes an instruction to your agents, and records can carry text picked up from web pages or files. A rule is a request to the agent, not something that blocks an action. For Claude Code, put `@AGENTS.md` in `CLAUDE.md`.

## Markdown export

`export --md` writes one file per project and month to `~/.tasukioku/export-md` (or `--out <folder>`, which must be empty or an earlier export). Records that look private are left out unless you add `--private`. It uses the sync token.

Open counts are kept on the server that served the records; `switch` does not move them.

## Cloudflare free plan

D1 limits how many rows can be written per day. Normal use stays far below it, but moving or importing thousands of records in one day can reach it. Records then wait on your PC and are sent after midnight UTC.

Measured with dummy data: CPU time per request was at most 9 ms for sends of the size the client uses, and 1–3 ms for loading a handoff or searching (the free limit is 10 ms). Requests near the server's maximum size took up to 28 ms.

## Uninstall

Remove the hook entries containing `--tasukioku` from each tool's hook file (for agy, the `tasukioku` entry) and, in Claude Code, the hook that runs `.tasukioku/usage.cjs`, run `mcp remove tasukioku` in each tool (for example `claude mcp remove tasukioku`), and delete `~/.tasukioku`. Delete the server with `npx wrangler delete` and `npx wrangler d1 delete tasukioku`.

## License

MIT
