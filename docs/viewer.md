# Viewer

A browser page served by your own Worker, to see what has been saved and remove what should not be there.

![The viewer with demo data](viewer.png)

The screenshot shows made-up records.

## Open it

1. Open `<URL>/ui` in a browser. `<URL>` is your Worker's address (`endpoint` in `~/.tasukioku/config.json`).
2. Enter the contents of `~/.tasukioku/mcp-token`.

The page itself holds no data. The token stays in the page's memory only, so reloading asks for it again. Anyone who has the token can read and delete your records, so do not share it.

## Open it without the token (Cloudflare Access, optional)

People who sign in through Cloudflare Access can open the list without entering the token. Without this setup the token is needed, as before.

**Protect only `/ui` with Access.** If it covers the whole host, AI tools and the sync, which use `/mcp` and `/v1/*`, are stopped by its login. Turning on Access for `workers.dev` in the Worker's settings covers the whole host, so do not use that switch.

1. In Cloudflare Zero Trust, add a self-hosted application for your Worker's host name with the path `ui`.
2. Give it a single Allow policy that names your own email address.
3. Note the application's AUD tag and your team domain (`<team>.cloudflareaccess.com`).
4. Store the three values in the Worker. Type each value when asked. They stay out of the repository and survive the next deploy.

   ```bash
   cd worker
   npx wrangler secret put ACCESS_TEAM_DOMAIN   # <team>.cloudflareaccess.com, without https://
   npx wrangler secret put ACCESS_AUD           # the AUD tag
   npx wrangler secret put ALLOWED_EMAILS       # allowed addresses, separated by commas
   ```

5. Check what is covered.

   ```bash
   curl -sI <URL>/ui                              # a redirect to Access (302)
   curl -sI <URL>/ui/api/session                  # 302 as well; if not, add the path ui/* too
   curl -s -o /dev/null -w '%{http_code}\n' -X POST <URL>/mcp   # 401; a 302 means too much is covered
   ```

Good to know:

- The Worker also checks the signature, issuer, AUD, expiry and email address itself (ignoring upper and lower case). If anything does not match, a setting is missing, or the signing keys cannot be fetched, the page asks for the token. The Worker log gives the reason as `Access sign-in refused: …`.
- Someone who is signed in can read and delete records in the viewer, like someone who has the token. `/mcp` and `/v1/*` need the token even then.
- If the sign-in runs out while the list is open, loading fails. Reload the page.
- **Effect on the CLI**: the `rules` command, and the part of `stats` that shows how often agents opened records, use `/ui/api/*`, so with Cloudflare they stop working once Access covers `/ui`. To keep them, add a custom domain to the Worker just for the viewer, protect only that domain with Access, and leave `endpoint` at the original address.

## What you can do

- Browse records, newest first, and search them.
- Filter by repository, content category, record kind, type, tool and project. Click a filter again to clear it.
- Open a record to read its full text and the files it touched.
- Delete a record. This cannot be undone: the text is erased on the server. Copies in the local store of the PC that created it (`~/.tasukioku/recorder.db`) are not touched.

## How repository and category are decided

No model is called, so both are estimates and can be wrong.

- **Repository**: the folder right below your project folder in the paths of the files involved. A record with no files takes the most common repository of its session.
- **Guessed repository**: if none was found when a record was stored, the viewer guesses one when it shows the record, and marks it as a guess (推測) with its basis. Counts and filters include it. It looks at the file paths first, then at the other records of the session, and needs two thirds of them to agree; otherwise the record stays without a repository. Guesses are never saved.
- **Category**: keywords. Records that involve files or technical words count as development. Personal matters, money and health need at least two matching words.

Titles in those three private categories are hidden until you tick the checkbox. This only prevents them from showing by accident; it does not protect the data.

## Updating an existing server

```bash
cd worker
npm run deploy
```

Then open the viewer and press the button that classifies older records.

The page is in Japanese for now.
