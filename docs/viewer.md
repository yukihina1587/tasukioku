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
- **Guessed repository**: if none was found when a record was stored, the viewer guesses one when it shows the record, and marks it as a guess (推測) with its basis. Counts and filters include it. It looks at the file paths first, then at the other records of the session, and needs two thirds of them to agree. If neither decides, it uses the title when that names exactly one repository. Common names such as docs, and the titles of private records, are not used. If the paths disagree or the title names several, the record stays without a repository. Guesses are never saved.
- **Category**: keywords. Records that involve files or technical words count as development. Personal matters, money and health need at least two matching words.

Titles in those three private categories are hidden until you tick the checkbox. This only prevents them from showing by accident; it does not protect the data.

## Updating an existing server

```bash
cd worker
npm run deploy
```

Then open the viewer and press the button that classifies older records.

The page is in Japanese for now.
