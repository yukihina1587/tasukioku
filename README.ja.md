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
- **記録にトークンを使いません**: 指示、変更したファイル名、最後の返答から作り、AI は呼びません
- **ツールをまたぐ**: Claude Code、Codex CLI、Antigravity CLI（agy）、Muse Code
- **自分のサーバー**: 自分の Cloudflare アカウントに置きます。共有のサービスはありません

![Claude Code での作業を、Antigravity CLI が引き継ぐ例](docs/handoff-demo.svg)

*デモ用プロジェクトでの実際の指示と返答を、端末の画面の形にしたものです。2つ目のツールには、1回目の内容を何も伝えていません。*

**開発の初期段階です。** Windows では、4つのツールすべてで実際の会話が Cloudflare のサーバーに記録されることを確認しました。macOS と Linux は実際のツールで試していません。変更ファイル名の記録は Claude Code でのみ確認しました。

## 必要なもの

Node 22.19 以降（サーバーの設置に使う道具の条件です）、Cloudflare アカウント、上のツールのどれか

## 1. サーバーを設置する

```bash
cd worker
npm install
npx wrangler login
npx wrangler d1 create tasukioku   # 表示された database_id を wrangler.toml に書く
npm run deploy
```

## 2. トークンを作って登録する

```bash
cd ..
node agent/src/cli.mjs tokens
cd worker
npx wrangler secret put SYNC_TOKEN   # ~/.tasukioku/sync-token の中身
npx wrangler secret put MCP_TOKEN    # ~/.tasukioku/mcp-token の中身
```

## 3. このPCを設定する

```bash
cd ..
node agent/src/cli.mjs setup
```

サーバーの URL と記録するフォルダを入力し、見つかったツールごとに、フックと検索・保存の道具を追加するか答えます。自動送信は `y` と答えた場合だけ有効になります。

- **Codex**: `/hooks` で信頼するまで、フックは動きません
- **2台目以降**: 2つのトークンのファイルをコピーしてから `setup` を実行します。フォルダ名は同じにしてください
- フックはこのリポジトリから実行するので、取得した場所から移動しないでください

## AI による整理（任意）

`setup` で `y` と答えると、回答が終わるたびに `claude` を1回呼び（モデルは `haiku`、`distillModel` で変更可）、発見、決定、不具合修正、変更、注意に分類して保存します。トークンを使います。使った量は `stats` で確認できます。ごく短いやり取りは対象外で、1日100回まで（`distillDailyLimit`）です。どのツールで作業しても、`claude` コマンドが必要です。

自動送信が有効なら、指示に関係する過去の記録を最大3件、モデルに案内します。そのために指示の単語を自分のサーバーへ送ります。止めるには `"promptHints": false` を指定します。

## 検索と保存

`setup` は、各ツールの `mcp add` コマンドで `tasukioku` の MCP サーバーを登録します。このPCで動いて鍵のファイルを読むので、ツールの設定に鍵は書かれません。

会話の開始時に、あなたが決めたことや好み、注意点を保存し、過去の作業は聞く前に検索するようモデルに伝えます。保存には、会話中のモデルのトークンを少し使います。別のモデルは呼びません。

ツールが呼び出しの許可を求めることがあります。`codex exec`（対話なし）では取り消されます。頼まずに保存されることは、Claude Code でのみ確認しました。

## 記録するものと送るもの

- 選んだフォルダ（とその中）だけ
- 指示、変更したファイル名、最後の返答。長い文章は途中を省きます
- agy は最後の返答をフックに渡さないため、agy の会話記録ファイルから読みます
- `denyTerms` の言葉を含むやり取りは記録せず、`redactTerms` の言葉は伏せ字にします（どちらも `~/.tasukioku/config.json`）
- よくある形式の APIキーやパスワードは伏せ字にします。**すべての秘密情報を見つけることはできません**

## 画面で見る

![デモ用データを表示した画面](docs/viewer.png)

ブラウザで `<URL>/ui` を開き、`~/.tasukioku/mcp-token` の中身を入力すると、記録の一覧、検索、リポジトリや分類での絞り込み、削除ができます。詳しくは [docs/viewer.ja.md](docs/viewer.ja.md) を見てください。

## claude-mem からの乗り換え

```bash
node agent/src/cli.mjs import claude-mem   # データベースが別の場所なら --db <パス>
```

これまでの claude-mem の記録を取り込みます。観察記録は発見などの記録に、要約はやり取りの記録になります。プロジェクトはフォルダの**名前**で対応させます。先に内容を表示し、claude-mem が sensitive と分類した記録は送りません。もう一度実行すると、claude-mem で増えた分だけ送ります。`tasukioku` 自身の記録とは照合しないので、併用した期間の分をあとから取り込むと重複します。

## コマンド

```bash
node agent/src/cli.mjs preview   # 次に送る内容
node agent/src/cli.mjs sync      # 今すぐ送る
node agent/src/cli.mjs stats     # 読み込み量と、最後の送信の結果
```

失敗の記録は `~/.tasukioku/alerts.log` にあります。

## Cloudflare の無料枠

ダミーデータで測った処理時間は、クライアントが送る大きさなら1回 9ms 以下、引き継ぎの読み込みと検索は 1〜3ms でした（無料枠は 10ms）。サーバーの上限に近い大きさでは 28ms かかりました。

## やめる

各ツールのフック設定から `--tasukioku` を含む項目（agy は `tasukioku` の項目）と、Claude Code の `.tasukioku/usage.cjs` を実行するフックを削除し、各ツールで `mcp remove tasukioku`（例: `claude mcp remove tasukioku`）を実行して、`~/.tasukioku` を削除します。サーバーは `npx wrangler delete` と `npx wrangler d1 delete tasukioku` で削除します。

## ライセンス

MIT
