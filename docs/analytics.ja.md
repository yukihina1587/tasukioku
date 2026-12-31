# 記録を分析する

`tasukioku` の記録は SQLite のファイルにできるので、[DuckDB](https://duckdb.org) で集計できます。DuckDB は分析のときだけ使い、本体には必要ありません。

## 1. コピーを作る

```bash
node agent/src/cli.mjs snapshot            # ~/.tasukioku/snapshot.db を作り直す
node agent/src/cli.mjs snapshot work.db    # 名前を指定(同じ名前があれば上書きしません)
```

このPCと Cloudflare のどちらに置いていても同じコマンドです。保存先は変わりません。Cloudflare の場合は、サーバーが最新である必要があります(`worker` フォルダで `npm run deploy`)。

コピーは暗号化されていません。共有せず、不要になったら削除してください。

## 2. DuckDB で開く

```sql
INSTALL sqlite; LOAD sqlite;
ATTACH '~/.tasukioku/snapshot.db' AS m (TYPE sqlite, READ_ONLY);
```

## 3. 集計の例

月ごと、ツールごとの記録数:

```sql
SELECT strftime(make_timestamp(occurred_at * 1000), '%Y-%m') AS month, tool, count(*) AS records
FROM m.records WHERE deleted = 0 GROUP BY ALL ORDER BY ALL;
```

作業の多いリポジトリ:

```sql
SELECT coalesce(repo, '-') AS repo, count(*) AS records,
  count(DISTINCT session) AS sessions
FROM m.records WHERE deleted = 0 GROUP BY ALL ORDER BY records DESC LIMIT 10;
```

決定と注意点(新しい順):

```sql
SELECT make_timestamp(occurred_at * 1000) AS at, type, title
FROM m.records WHERE deleted = 0 AND type IN ('decision', 'caution')
ORDER BY occurred_at DESC LIMIT 20;
```

`occurred_at` はミリ秒単位の時刻(UTC)です。`deleted = 0` を付けないと、削除した記録の空の行も数えます。
