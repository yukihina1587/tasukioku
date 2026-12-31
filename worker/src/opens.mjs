// Counts what agents actually fetch, to tell later which records are used. The viewer is not counted.
import { notPrivate } from './classify.mjs';
import { toRef } from './store.mjs';

const TOP = 5;

// Counting is extra: a full daily allowance or a missing table must not stop the records being read.
export async function countOpens(db, rows) {
  if (!rows.length) return;
  try {
    await db.prepare(`INSERT INTO opens (ref, count, last_at) SELECT value, 1, ? FROM json_each(?) WHERE true
      ON CONFLICT(ref) DO UPDATE SET count = count + 1, last_at = excluded.last_at`)
      .bind(Date.now(), JSON.stringify(rows.map(row => row.ref))).run();
  } catch (error) { console.error(error); }
}

export async function openStats(db) {
  try {
    const from = 'FROM opens o CROSS JOIN records r ON r.ref = o.ref WHERE r.deleted = 0';
    const sum = await db.prepare(`SELECT COUNT(*) AS records, COALESCE(SUM(o.count), 0) AS total ${from}`).first();
    const { results } = await db.prepare(`SELECT r.ref, r.kind, r.title, o.count ${from} AND ${notPrivate('r.category')}
      ORDER BY o.count DESC, o.last_at DESC LIMIT ${TOP}`).all();
    return { ...sum, top: results.map(row => ({ ref: toRef(row), title: row.title, count: row.count })) };
  } catch (error) {
    console.error(error);
    return null;
  }
}

export async function openCount(db, ref) {
  try { return (await db.prepare('SELECT count FROM opens WHERE ref = ?').bind(ref).first())?.count ?? 0; }
  catch { return 0; }
}
