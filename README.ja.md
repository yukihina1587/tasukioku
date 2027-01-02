<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img src="docs/logo.svg" alt="tasukioku" width="330">
  </picture>
</h1>

[English](README.md)

AI コーディングツール共通の記憶です。ツールやPCをまたいで使え、引き継ぎも自動です。
名前は「たすき」と「きおく」を合わせたものです。

- **どのツールでも同じ記憶**: あるツールで保存した決定事項、好み、注意点を、別のツールから探せます
- **自動**: フックが各回のやり取りを記録し、次の会話に短い引き継ぎを渡します
- **トークンは少しだけ**: 引き継ぎは指示、変更したファイル名、最後の返答から AI を呼ばずに作ります。決定や注意点の整理に、小さいモデルを1回呼びます。整理をオフにすれば、記録にトークンは使いません
- **ツールをまたぐ**: Claude Code、Codex CLI、Antigravity CLI（agy）、Muse Code
- **記録は自分のもの**: このPCの1ファイルに置くか、PC間で共有したい場合は自分の Cloudflare アカウントに置きます。共有のサービスはありません

![どのツールで作業しても記録され、次の会話に引き継がれる流れ](docs/flow.ja.svg)

![Claude Code での作業を、Antigravity CLI が引き継ぐ例](docs/handoff-demo.svg)

*デモ用プロジェクトでの実際の指示と返答を、端末の画面の形にしたものです。2つ目のツールには、1回目の内容を何も伝えていません。*

**開発の初期段階です。** Windows では、4つのツールすべてで実際の会話が Cloudflare のサーバーに記録されることを確認しました。macOS と Linux は実際のツールで試していません。変更ファイル名の記録は Claude Code でのみ確認しました。

## すぐ始める（このPCだけ）

Node 22.16 以降と、上のツールのどれかがあれば使えます。アカウント、サーバー、`npm install` は要りません。

```bash
git clone https://github.com/yukihina1587/tasukioku
cd tasukioku
node agent/src/cli.mjs setup   # 最初の質問は Enter
```

記録するフォルダを入力し、見つかったツールごとに、フックと検索・保存の道具を追加するか答えます。

- **Codex**: `/hooks` で信頼するまで、フックは動きません
- **画面なしで実行する場合**（Windows の Codex CLI 0.180、agy 1.6.7、Muse Code 1.5.5 で確認）
  - `codex exec` は Stop フックを呼ばないため、そのやり取りは記録されません。記憶の道具は、`--approve-for-me` などの承認方法を指定しないと取り消されます。指定しても `save` が拒否される場合があります
  - `agy -p` は、`permissions.allow` に `mcp(tasukioku/*)` がないと記憶の道具を拒否します
  - `muse exec` は、信頼していないフォルダ（`--trust-workspace`）では記憶の道具を読み込まず、Muse 内蔵の記憶を使います
- フックはこのリポジトリから実行するので、取得した場所から移動しないでください

## このPCか Cloudflare か

| | このPC | Cloudflare |
|---|---|---|
| 保存先 | `~/.tasukioku/memory.db` | 自分の D1 |
| アカウント | 不要 | Cloudflare |
| ツール間の引き継ぎ | できる | できる |
| PC間の引き継ぎ | できない | できる |
| 画面 | `node agent/src/cli.mjs ui` | `<URL>/ui` |

このPCに置く場合、ファイルは暗号化されません。PCが壊れると記録も失われます。

あとから切り替えられます。先に件数を表示し、移し元は消しません。

```bash
node agent/src/cli.mjs switch https://<自分のWorker>.workers.dev
node agent/src/cli.mjs switch local
```

記録の番号（`f12` など）は、保存先ごとに異なります。

## Cloudflare を使う

サーバーの設置には Node 22.19 以降が必要です。

### 1. サーバーを設置する

```bash
cd worker
npm install
npx wrangler login
npx wrangler d1 create tasukioku   # 表示された database_id を wrangler.toml に書く
npm run deploy
```

### 2. トークンを作って登録する

```bash
cd ..
node agent/src/cli.mjs tokens   # すでにあるトークンは変えません
cd worker
npx wrangler secret put SYNC_TOKEN   # ~/.tasukioku/sync-token の中身
npx wrangler secret put MCP_TOKEN    # ~/.tasukioku/mcp-token の中身
```

### 3. 使う

このPCを設定済みなら、`switch <URL>` を実行します。新しいPCなら、2つのトークンのファイルをコピーしてから `setup` を実行し、URL を入力します。フォルダ名は同じにしてください。自動送信は、同意した場合だけ有効になります。

秘密情報をファイルに置けないPCでは、トークンを表示するコマンドを指定できます。`setup` を実行する前に `~/.tasukioku` フォルダを作り、中の `config.json` に次の内容を書いて（ファイルがある場合は `tokenCommands` の項目を足して）から `setup` で URL を入力し、トークンのファイルのコピーは省きます。ファイルがある場合は、そちらが優先されます。コマンドは鍵だけを表示するものにしてください。Windows では cmd.exe、それ以外では `/bin/sh` で実行します。フックのたびに実行されるので、確認を求めずにすぐ返るコマンドを使ってください。

```json
{
  "tokenCommands": {
    "sync-token": "op read op://vault/tasukioku/sync-token",
    "mcp-token": "op read op://vault/tasukioku/mcp-token"
  }
}
```

## AI による整理

標準で有効です。`setup` の質問で Enter を押すとオン、`n` でオフになります。回答が終わるたびにモデルを1回呼び、発見、決定、不具合修正、変更、注意に分類して保存します。ごく短いやり取りは対象外で、1日100回まで（`distillDailyLimit`）です。送る前に伏せ字にします。使った量は `stats` で確認できます。

| 入っているもの | 呼ぶもの | モデル |
|---|---|---|
| `claude` | どのツールの記録も `claude` | `haiku`（常に最新の Haiku。`distillModel` で変更可） |
| Muse Code だけ | `muse`。`y` と答えた場合のみ（1回で入力が約22,000トークン） | Muse の標準、または `museModel` |
| Codex、agy（自分の記録のみ） | `codex` / `agy`。`y` と答えた場合のみ | 各ツールの標準、または `codexModel` / `agyModel`（実測で1回の入力が Codex 約7,000、agy 約13,000トークン） |

`setup` では、ツールごとに整理するかどうかも選べます。Codex や agy に自分で整理させない場合、その記録は Anthropic か Meta に送られます。

**Codex や agy で整理する場合はリスクがあります。** 会話の文章には、Web ページやファイルから入った指示が含まれることがあります。`claude` と Muse は、ツールを持たない状態で呼びます。Codex は、任意の機能を無効にしてもツールが一部残ります（2回の試験ではファイルを読めませんでした）。agy は、読み込み、書き込み、コマンド、MCP を拒否する設定で呼びます。試した範囲ではすべて止まりましたが、ツール自体は残っています。また agy は、整理のたびに会話を履歴に残します。止める指定はありません。

`claude` があっても、Codex や agy だけで整理できます。`claude` の質問に `n` と答えてください。

指定したモデルが使えない場合は、標準のモデルで1回だけ試します。そのときと失敗したときは、次の会話の開始時と `stats` で知らせます。

指示に関係する過去の記録を最大3件、モデルに案内します。Cloudflare の場合は自動送信が必要で、指示の単語を自分のサーバーへ送ります。止めるには `"promptHints": false` を指定します。更新後はサーバーを設置し直してください。それまで案内は出ません。

**解決した注意点は外れます。** 後のやり取りで注意が不要になったと分かると、AI の整理がそれを記録し、引き継ぎに出さなくなります。記録は消しません。判定は間違うことがあります。対象は、同じPCで記録した直近7日の注意点のうち新しい5件で、整理するモデルが同じツールのものだけです。Cloudflare の場合は、更新後にサーバーを設置し直してください。

**私的な話は持ち込みません。** 生活相談、家計、健康らしい記録は、引き継ぎ、案内、検索に出しません。判定は言葉によるため、漏れることがあります。保護の仕組みではありません。こうしたやり取りは、AI による整理もしません。含める場合は、`~/.tasukioku/config.json` に `"includePrivate": true` を指定します。Cloudflare の場合は、更新後にサーバーを設置し直さないと除外されません。分類がなかった初期の版の記録は、画面を開くと判定されます。

## 検索と保存

`setup` は、各ツールの `mcp add` コマンドで `tasukioku` の MCP サーバーを登録します。このPCで動いて鍵のファイルを読むので、ツールの設定に鍵は書かれません。

会話の開始時に、あなたが決めたことや好み、注意点を保存し、過去の作業は聞く前に検索するようモデルに伝えます。保存には、会話中のモデルのトークンを少し使います。別のモデルは呼びません。

ツールが呼び出しの許可を求めることがあります。`codex exec`（対話なし）では取り消されます。頼まずに保存されることは、Claude Code でのみ確認しました。

### フックのないアプリ

リモートの MCP サーバーに接続できるだけのアプリ（スマホのアシスタントなど）は、`https://<あなたの Worker>/mcp` に `Authorization: Bearer <mcp-token>` を付けて接続できます。この接続には `log` という道具があり、1回のやり取りを記録して、他のツールへ引き継げます。呼ぶかどうかはモデルの判断なので、記録されない回があり、呼ぶたびに出力トークンを少し使います。鍵の伏せ字と私的な内容の除外はサーバーで行います。PC の `denyTerms` と `redactTerms` は適用されません。`mcp-token` は記録の削除もできるので、信頼できるアプリにだけ渡してください。

## 記録するものと送るもの

- 選んだフォルダ（とその中）だけ
- 指示、変更したファイル名、最後の返答。長い文章は途中を省きます
- agy は最後の返答をフックに渡さないため、agy の会話記録ファイルから読みます
- `denyTerms` の言葉を含むやり取りは記録せず、`redactTerms` の言葉は伏せ字にします（どちらも `~/.tasukioku/config.json`）
- よくある形式の APIキーやパスワードは伏せ字にします。**すべての秘密情報を見つけることはできません**

## 画面で見る

![デモ用データを表示した画面](docs/viewer.png)

Cloudflare の場合はブラウザで `<URL>/ui` を開き、このPCの場合は `node agent/src/cli.mjs ui` を実行します。`~/.tasukioku/mcp-token` の中身を入力すると、記録の一覧、検索、リポジトリや分類での絞り込み、削除ができます。詳しくは [docs/viewer.ja.md](docs/viewer.ja.md) を見てください。

## claude-mem からの乗り換え

```bash
node agent/src/cli.mjs import claude-mem   # データベースが別の場所なら --db <パス>
```

これまでの claude-mem の記録を取り込みます。観察記録は発見などの記録に、要約はやり取りの記録になります。プロジェクトはフォルダの**名前**で対応させます。先に内容を表示し、claude-mem が sensitive と分類した記録は送りません。もう一度実行すると、claude-mem で増えた分だけ送ります。`tasukioku` 自身の記録とは照合しないので、併用した期間の分をあとから取り込むと重複します。

## コマンド

```bash
node agent/src/cli.mjs preview   # 次に送る内容
node agent/src/cli.mjs sync      # 今すぐ送る
node agent/src/cli.mjs stats     # 読み込んだ量、AI が開いた記録、最後の送信
node agent/src/cli.mjs snapshot  # 分析用に、記録を1つのファイルにコピー
```

コピーを DuckDB で集計する方法は [docs/analytics.ja.md](docs/analytics.ja.md) にあります。

失敗の記録は `~/.tasukioku/alerts.log` にあります。

## 記録をルールにする

記録の対象にしたプロジェクトのフォルダで実行します。

```bash
node <path>/agent/src/cli.mjs rules              # これまでの決定と注意点
node <path>/agent/src/cli.mjs rules add f12 f15  # AGENTS.md に書き込む
node <path>/agent/src/cli.mjs rules remove f12
```

このプロジェクトの一覧から選んだ記録の題名だけを、専用の枠の中に書きます。枠の外は変更せず、UTF-8 でないファイルには触れません。書く前に確認し、端末がなければ何も書きません。書いた内容は AI への指示になり、記録には Web ページやファイルから入った文章が含まれることがあるので、1行ずつ確かめてください。ルールは AI へのお願いで、操作を止める仕組みではありません。Claude Code では `CLAUDE.md` に `@AGENTS.md` と書きます。

## Markdown への書き出し

`export --md` は、プロジェクトと月ごとのファイルを `~/.tasukioku/export-md` に書き出します（`--out <フォルダ>` も指定できます。空か、以前の書き出し先に限ります）。私的らしい記録は、`--private` を付けない限り含めません。同期用のトークンを使います。

開いた回数は、記録を返したサーバーに保存します。`switch` では移りません。

## Cloudflare の無料枠

D1 には1日に書き込める行数の上限があります。ふだんの利用では届きませんが、1日に数千件を移したり取り込んだりすると超えることがあります。その間の記録はこのPCに残り、日本時間の午前9時以降に送られます。

ダミーデータで測った処理時間は、クライアントが送る大きさなら1回 9ms 以下、引き継ぎの読み込みと検索は 1〜3ms でした（無料枠は 10ms）。サーバーの上限に近い大きさでは 28ms かかりました。

## やめる

各ツールのフック設定から `--tasukioku` を含む項目（agy は `tasukioku` の項目）と、Claude Code の `.tasukioku/usage.cjs` を実行するフックを削除し、各ツールで `mcp remove tasukioku`（例: `claude mcp remove tasukioku`）を実行して、`~/.tasukioku` を削除します。サーバーは `npx wrangler delete` と `npx wrangler d1 delete tasukioku` で削除します。

## ライセンス

MIT
