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
- **No tokens spent on recording**: the handoff is built from your prompt, the edited file names and the final answer. No model is called.
- **Across tools**: Claude Code, Codex CLI, Antigravity CLI (agy), Muse Code.
- **Your own server**: a Cloudflare Worker and D1 database in your account. There is no shared service.

![A task done in Claude Code, then picked up in Antigravity CLI](docs/handoff-demo.svg)

*Real prompts and replies from a demo project, drawn as a terminal. The second tool was told nothing about the first session.*

**Status: early.** On Windows, all four tools have recorded real conversations to a Cloudflare server. macOS and Linux have not been tried with the real tools. Recording of edited file names was confirmed with Claude Code only.

## Requirements

Node 22.19+ (the deploy tool needs it), a Cloudflare account, and at least one of the tools above.

## 1. Deploy your server

```bash
cd worker
npm install
npx wrangler login
npx wrangler d1 create tasukioku   # put the printed database_id into wrangler.toml
npm run deploy
```

## 2. Create and register tokens

```bash
cd ..
node agent/src/cli.mjs tokens
cd worker
npx wrangler secret put SYNC_TOKEN   # contents of ~/.tasukioku/sync-token
npx wrangler secret put MCP_TOKEN    # contents of ~/.tasukioku/mcp-token
```

## 3. Set up this PC

```bash
cd ..
node agent/src/cli.mjs setup
```

`setup` asks for the server URL, the folder to record, and then asks before adding hooks and the search/save tools to each tool it finds. Automatic sending is on only if you answer `y`. Messages are in Japanese for now.

- **Codex**: hooks do not run until you trust them with `/hooks`.
- **Another PC**: copy the two token files first, then run `setup`. Keep the same folder name.
- Keep the cloned repository where it is: the hooks run from it.

## Optional AI distilling

If you answer `y` in `setup`, each finished turn is passed to one `claude` call (model `haiku`, change with `distillModel`) that stores typed records: discovery, decision, bugfix, change, caution. This uses tokens; `stats` shows how many. Very short turns are skipped and there are at most 100 calls a day (`distillDailyLimit`). The turn is masked before it is sent to the model. It needs the native `claude` executable, whichever tool did the work.

When automatic sending is on, up to three records related to your prompt are also suggested to the model. The words of the prompt are sent to your server for that; set `"promptHints": false` to stop it.

## Search and save

`setup` registers the `tasukioku` MCP server in each tool with that tool's own `mcp add` command. It runs locally and reads the token from its file, so no tool config holds the token.

At the start of a session the model is told to save decisions, preferences and pitfalls you confirm, and to search before asking about past work. Saving uses a few tokens of the model you are already talking to; no other model is called.

The tool may ask you to approve these calls. `codex exec` (non-interactive) cancels them. Saving without being asked was checked with Claude Code only.

## What is recorded and sent

- Only the folders you chose (and their subfolders)
- Your prompt, the names of edited files and the final answer. Long text is cut in the middle
- agy does not pass its final answer to hooks, so it is read from agy's transcript file
- Turns containing a word in `denyTerms` are not recorded; words in `redactTerms` are masked (both in `~/.tasukioku/config.json`)
- Common API key and password formats are masked. **Masking cannot find every secret**

## Viewer

![The viewer with demo data](docs/viewer.png)

Open `<URL>/ui` and enter the contents of `~/.tasukioku/mcp-token` to browse, search, filter by repository and category, and delete records. See [docs/viewer.md](docs/viewer.md).

## Coming from claude-mem

```bash
node agent/src/cli.mjs import claude-mem   # add --db <path> if the database is elsewhere
```

Brings your claude-mem history over: observations become findings, summaries become turns. Projects are matched by folder **name**. You see a preview first, and records claude-mem marked sensitive stay on your PC. Running it again sends only what is new in claude-mem. It does not compare with what tasukioku recorded itself, so if both ran side by side, import once and do not import that period again.

## Commands

```bash
node agent/src/cli.mjs preview   # what would be sent next
node agent/src/cli.mjs sync      # send now
node agent/src/cli.mjs stats     # how much is loaded, and the last send
```

Errors are written to `~/.tasukioku/alerts.log`.

## Cloudflare free plan

Measured with dummy data: CPU time per request was at most 9 ms for sends of the size the client uses, and 1–3 ms for loading a handoff or searching (the free limit is 10 ms). Requests near the server's maximum size took up to 28 ms.

## Uninstall

Remove the hook entries containing `--tasukioku` from each tool's hook file (for agy, the `tasukioku` entry) and, in Claude Code, the hook that runs `.tasukioku/usage.cjs`, run `mcp remove tasukioku` in each tool (for example `claude mcp remove tasukioku`), and delete `~/.tasukioku`. Delete the server with `npx wrangler delete` and `npx wrangler d1 delete tasukioku`.

## License

MIT
