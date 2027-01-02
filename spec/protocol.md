# tasukioku protocol (v1)

All requests except `GET /health` need `Authorization: Bearer <token>`.
`SYNC_TOKEN` covers `/v1/projects/*` and `/v1/sync/*`. `MCP_TOKEN` covers `/v1/context`, `/v1/related` and `/mcp`.

## Record

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Stable id. The bundled client hashes a random install id, the source, the kind, the local id and the time |
| `project_id` | yes | From `/v1/projects/resolve` |
| `content_hash` | yes | Changes when the content changes |
| `occurred_at` | yes | Epoch milliseconds |
| `title`, `body` | findings | Text; `title` is required, a missing `body` is stored as the title |
| `request`, `result`, `next_steps` | turns | Text; `request` is required |

All records may also carry `type` (40), `session` (64), `tool` (40) and `files` (up to 20 names; longer ones keep their end).
`search` can filter by `type`, and file names are searchable.

The server tokenizes text itself, so clients do not send search tokens.

Ids are unique per kind. `occurred_at` is epoch milliseconds, at most one day in the future.

## Limits

Text over a limit is rejected, never cut: `id` and `content_hash` 64 characters, `title` 300, other text fields 8000.
A batch holds at most 20 items and 48000 characters of body text; a request is at most 1 MiB.
`rejected` means the item itself is invalid. A 5xx response means nothing is settled: send the batch again.

## Endpoints

- `POST /v1/projects/resolve` `{project_key, display_name?}` -> `{project_id}`
- `POST /v1/sync/batch` `{source, device, findings: [], turns: []}` -> `{results: [{id, status, reason?}]}`.
  `status` is `accepted`, `duplicate`, `deleted` or `rejected`.
- `GET /v1/context?project=<key>&max_chars=<n>[&private=1]` -> plain text: the latest handoff of the project, then headlines.
  Records categorized life, money or health are left out unless `private=1`; the MCP tools `search` and `get` take
  `include_private`, which the bridge adds from the user's config.
- `POST /v1/related` `{words, common?, project, include_private?}` -> `{items: [{ref, type, title, session}]}`: up to 30 records of the project with
  any of the words (1 to 12) in the title, for the hint at each prompt. Titles sharing two or more of `words` and `common` (up to 12) come first;
  `common` alone never brings up a record. An unknown project gives no items. Private records are left out as above.
- A request stopped by the database's daily allowance answers 429 with `{error}`.
- `POST /mcp` JSON-RPC 2.0: `search`, `get`, `save`, `update`, `delete`, `projects`, `log`.
- `search` leaves Japanese particles and auxiliary verbs (`spec/particles.mjs`) out of the query, unless nothing else is left.
- `log` `{project, request, result, next_steps?, files?, tool?}` -> `{ref, status}` (`recorded`, `duplicate` or `deleted`) stores a turn
  for apps without hooks. Secrets are masked and long text is cut on the server (over 8000 characters is
  rejected). The project must already exist. `save` and `update` are masked there too. The local bridge hides this tool.

Deleting clears the text, tags, hash, source, device name, type, session, tool and files. The id, kind, project and time stay, so a later sync
cannot bring the record back. The database's own history (D1 Time Travel) may still hold old text for a while.

## Backup

`wrangler d1 export` does not support virtual tables. To export, drop `records_fts` and its two triggers,
export, then recreate them from the migration and run `INSERT INTO records_fts(records_fts) VALUES('rebuild')`.
