import { spawn } from 'node:child_process';
import { Client } from '@libsql/client';

/**
 * Any SQL an agent writes, over the data of its own group only. The database holds every group, so the query never
 * touches it: a separate process gets a copy of the group's rows in memory. It has no environment (secrets), may not
 * attach files or load extensions, and is killed when it takes too long.
 */
const TABLES: Record<string, string> = {
    accounts: `id, name, type, currency, description, "order", hidden, external_id, data_json`,
    transactions: `id, account_id, account, amount, date, booking_date, COALESCE(NULLIF(booking_date, ''), date) AS ledger_day,
        executed_at, executed_at_precision, category, payee, memo, cleared_status, split_id, external_id, data_json`,
    categories: `id, category, color, "order", data_json`,
    projects: `id, project, data_json`,
    asserts: `id, account_id, date, value, data_json`,
};

const TIMEOUT_MS = 10_000;
const MAX_ROWS = 2000;
const MAX_OUTPUT = 2_000_000;

const CHILD = `
const { DatabaseSync, constants: c } = require('node:sqlite');
let input = '';
process.stdin.setEncoding('utf8').on('data', (d) => { input += d; }).on('end', () => {
  let out;
  try {
    const { sql, tables, maxRows } = JSON.parse(input);
    const db = new DatabaseSync(':memory:');
    db.exec('BEGIN');
    for (const [name, { columns, rows }] of Object.entries(tables)) {
      const list = columns.map((x) => '"' + x + '"');
      db.exec('CREATE TABLE ' + name + ' (' + list.join(', ') + ')');
      const insert = db.prepare('INSERT INTO ' + name + ' VALUES (' + list.map(() => '?').join(', ') + ')');
      for (const row of rows) insert.run(...row);
    }
    db.exec('COMMIT');
    db.exec('CREATE INDEX tx_account ON transactions(account_id, ledger_day)');
    const allowed = new Set([c.SQLITE_SELECT, c.SQLITE_READ, c.SQLITE_FUNCTION, c.SQLITE_RECURSIVE]);
    db.setAuthorizer((action) => (allowed.has(action) ? c.SQLITE_OK : c.SQLITE_DENY));
    const rows = [];
    let truncated = false;
    for (const row of db.prepare(sql).iterate()) {
      if (rows.length >= maxRows) { truncated = true; break; }
      rows.push(row);
    }
    out = { rows, truncated };
  } catch (e) { out = { error: String(e && e.message || e) }; }
  process.stdout.write(JSON.stringify(out, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
});`;

export async function querySandbox(
    db: Client,
    groupId: string,
    sql: string,
    timeoutMs = TIMEOUT_MS,
): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
    const tables: Record<string, { columns: string[]; rows: unknown[][] }> = {};
    for (const [name, columns] of Object.entries(TABLES)) {
        const result = await db.execute({ sql: `SELECT ${columns} FROM ${name} WHERE group_id = ?`, args: [groupId] });
        tables[name] = { columns: result.columns, rows: result.rows.map((row) => result.columns.map((_, i) => row[i])) };
    }
    const rates = await db.execute(`SELECT date, currency, rate FROM exchange_rates`);
    tables.exchange_rates = { columns: rates.columns, rows: rates.rows.map((row) => [row[0], row[1], row[2]]) };

    const output = await new Promise<string>((resolve, reject) => {
        const child = spawn(process.execPath, ['--max-old-space-size=256', '-e', CHILD], {
            env: {},
            stdio: ['pipe', 'pipe', 'ignore'],
        });
        let out = '';
        let failure = 'The query failed (out of memory?)';
        const stop = (reason: string) => {
            failure = reason;
            child.kill('SIGKILL');
        };
        const timer = setTimeout(() => stop(`The query took longer than ${timeoutMs / 1000} s`), timeoutMs);
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
            out += chunk;
            if (out.length > MAX_OUTPUT) stop('The result is too large: select fewer columns or rows');
        });
        child.on('error', reject);
        child.on('close', (code) => {
            clearTimeout(timer);
            if (code === 0) resolve(out);
            else reject(new Error(failure));
        });
        child.stdin.on('error', () => undefined); // the child was killed while reading
        child.stdin.end(JSON.stringify({ sql, tables, maxRows: MAX_ROWS }));
    });
    const result = JSON.parse(output);
    if (result.error) throw new Error(result.error);
    return result;
}
