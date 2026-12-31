// Copies the records into one SQLite file for analysis. Where memory is kept does not change.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { importRecords } from '../../worker/src/transfer.mjs';
import { loadConfig } from './config.mjs';
import { openLocalDb } from './local-db.mjs';
import { eachPage } from './switch.mjs';

export async function runSnapshot(target, { home = os.homedir(), log = console.log } = {}) {
  const cfg = loadConfig(home);
  const file = target ? path.resolve(target) : path.join(cfg.dir, 'snapshot.db');
  // Only the default snapshot is replaced: a named file might be something else.
  if (target && fs.existsSync(file)) throw new Error(`${file} は既にあります。別の名前を指定してください。`);
  if (path.basename(file).toLowerCase() === 'memory.db') throw new Error('memory.db は記録の本体です。別の名前を指定してください。');
  const partial = `${file}.${process.pid}.tmp`;
  let total = 0;
  try {
    const db = openLocalDb(path.dirname(partial), path.basename(partial));
    try {
      await eachPage(cfg, async records => {
        await importRecords(db, { records });
        total += records.filter(r => !r.deleted).length;
      });
      db.seal();
    } finally { db.close(); }
    fs.renameSync(partial, file);
  } finally {
    // Left over only when something failed.
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(partial + suffix, { force: true });
  }
  log(`記録 ${total} 件をコピーしました: ${file}\nこのファイルは暗号化されていません。不要になったら削除してください。`);
  return { file, total };
}
