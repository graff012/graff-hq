import { PGlite } from '@electric-sql/pglite';
import { Pool, types as pgTypes } from 'pg';
import { EventEmitter } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import type { Database } from '../src/database/database.js';

/** Test-only bridge. Exercises Prisma SQL against embedded PostgreSQL, without
 * sockets. Single connection: does not establish native pooling/locking safety. */
export async function embeddedDatabase(snapshot?: Blob): Promise<{
  db: Database;
  close: () => Promise<void>;
  snapshot: () => Promise<Blob>;
}> {
  const pg = await PGlite.create(snapshot ? { loadDataDir: snapshot } : {});
  if (!snapshot) {
    const migrations = (
      await readdir('prisma/migrations', { withFileTypes: true })
    )
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    // PGlite executes SQL directly rather than using `prisma migrate deploy`.
    // Build a matching migration ledger so readiness exercises the same contract.
    await pg.exec(`CREATE TABLE "_prisma_migrations" (
      migration_name TEXT NOT NULL, checksum TEXT NOT NULL,
      finished_at TIMESTAMPTZ, rolled_back_at TIMESTAMPTZ
    )`);
    for (const migration of migrations) {
      const sql = await readFile(
        `prisma/migrations/${migration}/migration.sql`,
      );
      await pg.exec(sql.toString('utf8'));
      await pg.query(
        'INSERT INTO "_prisma_migrations" (migration_name, checksum, finished_at) VALUES ($1, $2, NOW())',
        [migration, createHash('sha256').update(sql).digest('hex')],
      );
    }
  }
  const pool = new Pool();
  type Config = {
    text: string;
    values?: unknown[];
    types?: {
      getTypeParser: (
        oid: number,
        format: string,
      ) => (value: string) => unknown;
    };
  };
  const query = async (config: Config | string) => {
    const opts = typeof config === 'string' ? { text: config } : config;
    const parsers = Object.fromEntries(
      Object.values(pgTypes.builtins).map((oid) => [
        oid,
        opts.types?.getTypeParser(oid, 'text') ??
          pgTypes.getTypeParser(oid, 'text'),
      ]),
    );
    const result = await pg.query(opts.text, opts.values, {
      rowMode: 'array',
      parsers,
    });
    return {
      rows: result.rows,
      fields: result.fields,
      rowCount: result.affectedRows ?? result.rows.length,
    };
  };
  const connection = Object.assign(new EventEmitter(), {
    query,
    release: () => undefined,
  });
  Object.defineProperty(pool, 'query', { value: query });
  Object.defineProperty(pool, 'connect', { value: async () => connection });
  const db = new PrismaClient({ adapter: new PrismaPg(pool) });
  await db.$connect();
  return {
    db: db as Database,
    snapshot: () => pg.dumpDataDir(),
    close: async () => {
      await db.$disconnect();
      await pg.close();
      await pool.end();
    },
  };
}
