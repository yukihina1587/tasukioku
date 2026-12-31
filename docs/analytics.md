# Analysing your records

Your records can be copied into a SQLite file and queried with [DuckDB](https://duckdb.org). DuckDB is only for analysis; tasukioku does not need it.

## 1. Make a copy

```bash
node agent/src/cli.mjs snapshot            # rewrites ~/.tasukioku/snapshot.db
node agent/src/cli.mjs snapshot work.db    # a name of your own (never overwritten)
```

The same command works whether your records are on this PC or in Cloudflare, and does not change where they are kept. With Cloudflare the server has to be up to date (`npm run deploy` in `worker`).

The copy is not encrypted. Do not share it, and delete it when you are done.

## 2. Open it in DuckDB

```sql
INSTALL sqlite; LOAD sqlite;
ATTACH '~/.tasukioku/snapshot.db' AS m (TYPE sqlite, READ_ONLY);
```

## 3. Example queries

Records per month and tool:

```sql
SELECT strftime(make_timestamp(occurred_at * 1000), '%Y-%m') AS month, tool, count(*) AS records
FROM m.records WHERE deleted = 0 GROUP BY ALL ORDER BY ALL;
```

Repositories with the most work:

```sql
SELECT coalesce(repo, '-') AS repo, count(*) AS records,
  count(DISTINCT session) AS sessions
FROM m.records WHERE deleted = 0 GROUP BY ALL ORDER BY records DESC LIMIT 10;
```

Decisions and pitfalls, newest first:

```sql
SELECT make_timestamp(occurred_at * 1000) AS at, type, title
FROM m.records WHERE deleted = 0 AND type IN ('decision', 'caution')
ORDER BY occurred_at DESC LIMIT 20;
```

`occurred_at` is in milliseconds (UTC). Without `deleted = 0` the empty rows of deleted records are counted too.
