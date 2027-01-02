# Viewer

A browser page served by your own Worker, to see what has been saved and remove what should not be there.

![The viewer with demo data](viewer.png)

The screenshot shows made-up records.

## Open it

1. Open `<URL>/ui` in a browser. `<URL>` is your Worker's address (`endpoint` in `~/.tasukioku/config.json`).
2. Enter the contents of `~/.tasukioku/mcp-token`.

The page itself holds no data. The token stays in the page's memory only, so reloading asks for it again. Anyone who has the token can read and delete your records, so do not share it.

## What you can do

- Browse records, newest first, and search them.
- Filter by repository, content category, record kind, type, tool and project. Click a filter again to clear it.
- Open a record to read its full text and the files it touched.
- Delete a record. This cannot be undone: the text is erased on the server. Copies in the local store of the PC that created it (`~/.tasukioku/recorder.db`) are not touched.

## How repository and category are decided

No model is called, so both are estimates and can be wrong.

- **Repository**: the folder right below your project folder in the paths of the files involved. A record with no files takes the most common repository of its session.
- **Guessed repository**: if none is found when a record is stored, the server guesses one at the same time, and the viewer marks it as a guess (推測) with its basis. Counts and filters include it. It looks at the file paths first, then at the other records of the session, and needs two thirds of them to agree. If neither decides, it uses the title when that names exactly one repository. Common names such as docs, and the titles of private records, are not used. If the paths disagree or the title names several, the record stays without a repository. Guesses are saved apart from the repository itself, so the two are never mixed up, and they are not exported.
- **Category**: keywords. Records that involve files or technical words count as development. Personal matters, money and health need at least two matching words.

Titles in those three private categories are hidden until you tick the checkbox. This only prevents them from showing by accident; it does not protect the data.

## Updating an existing server

```bash
cd worker
npm run deploy
```

Then open the viewer and press the button that classifies older records and guesses their repositories. It appears only while some are left.

### Filling in and renewing guesses

Showing and filtering records only reads saved guesses. Records from before guesses were saved show as having no repository until you press the button. To spare the database's daily write allowance, a request guesses for at most 100 records and one press for about 1,000. Press again if some are left.

A guess uses the repository names known when the record was stored, and the other records of its session. A repository that appears later does not change older guesses. To apply it, run the command below. Each call goes through 100 records without a repository and writes only what changed. Repeat it with the `next` of the answer as `after`, until `next` is `null`.

```bash
curl -X POST "<URL>/ui/api/reguess" -H "Authorization: Bearer $(cat ~/.tasukioku/mcp-token)" \
  -H "Content-Type: application/json" -d '{"after": 0}'
```

A full round reads every record, so run it only when needed.

The page is in Japanese for now.
