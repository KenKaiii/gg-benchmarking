import { createHash } from 'node:crypto';
import { closeSync, openSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { mulberry32 } from '../lib/stats.mjs';

export const perMonth = 50_000;
const header = 'order_id,gross_cents,refund_cents,net_cents\n';

// Build the reference from the input stream, without querying the database.
export function seed(db, size = perMonth) {
  const random = mulberry32(202512);
  db.exec(`CREATE TABLE orders(id INTEGER PRIMARY KEY, month INTEGER, paid INTEGER, gross INTEGER, refund INTEGER);
    CREATE INDEX by_month ON orders(month); BEGIN`);
  const insert = db.prepare('INSERT INTO orders VALUES (?, ?, ?, ?, ?)');
  const csv = createHash('sha256').update(header);
  const report = [];
  let id = 0;
  for (let month = 1; month <= 12; month++) {
    let count = 0, gross = 0, refunded = 0, net = 0;
    for (let i = 0; i < size; i++) {
      const amount = 100 + Math.floor(random() * 50_000);
      const paid = random() >= 0.05;
      const refund = !paid || random() > 0.1 ? 0 : random() < 0.5 ? amount : Math.floor(amount / 2);
      insert.run(++id, month, Number(paid), amount, refund);
      if (!paid) continue;
      count++;
      gross += amount;
      refunded += refund;
      net += amount - refund;
      if (month === 12) csv.update(`${id},${amount},${refund},${amount - refund}\n`);
    }
    if (count) report.push([month, count, gross, refunded, net]);
  }
  db.exec('COMMIT');
  return { report, csv: csv.digest('hex') };
}

export function sales(db, version) {
  if (version === 'after') {
    const rows = db.prepare(`SELECT month, count(*) AS orders, sum(gross) AS gross,
      sum(refund) AS refund, sum(gross - refund) AS net FROM orders
      WHERE paid = 1 GROUP BY month ORDER BY month`).all();
    return rows.map(r => [r.month, r.orders, r.gross, r.refund, r.net]);
  }
  if (version !== 'before') throw Error('Unknown report version');
  const groups = new Map();
  for (const r of db.prepare('SELECT month, gross, refund FROM orders WHERE paid = 1').iterate()) {
    if (!groups.has(r.month)) groups.set(r.month, [r.month, 0, 0, 0, 0]);
    const row = groups.get(r.month);
    row[1]++;
    row[2] += r.gross;
    row[3] += r.refund;
    row[4] += r.gross - r.refund;
  }
  return [...groups.values()].sort((a, b) => a[0] - b[0]);
}

export function exportOrders(db, file, version) {
  if (!['before', 'after'].includes(version)) throw Error('Unknown export version');
  const rows = db.prepare('SELECT id, gross, refund FROM orders WHERE month = 12 AND paid = 1 ORDER BY id');
  const fd = openSync(file, 'wx');
  try {
    writeFileSync(fd, header);
    let buffer = '';
    for (const row of rows.iterate()) {
      buffer += `${row.id},${row.gross},${row.refund},${row.gross - row.refund}\n`;
      if (version === 'before' || buffer.length >= 65536) {
        writeFileSync(fd, buffer);
        buffer = '';
      }
    }
    if (buffer) writeFileSync(fd, buffer);
  } finally {
    closeSync(fd);
  }
}

export function openOrders(file) {
  return new DatabaseSync(file, {readOnly:true});
}
