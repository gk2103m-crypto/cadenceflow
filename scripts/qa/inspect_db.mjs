import { createRequire } from 'node:module';
const req = createRequire(process.cwd() + '/package.json');
const dotenv = req('dotenv');
const { Pool } = req('pg');
dotenv.config({ path: 'src/.env' });

const p = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 1 });
const r0 = await p.query(`SELECT variables->>'loadRunId' AS run_id FROM executions WHERE variables->>'loadRunId' IS NOT NULL ORDER BY started_at DESC LIMIT 1`);
const rid = r0.rows[0]?.run_id;
console.log('LATEST_RUN_ID:', rid);
const r1 = await p.query(`SELECT status, current_node_id, COALESCE(variables->>'loadOutcomeType','') AS otype, COUNT(*)::int AS cnt FROM executions WHERE variables->>'loadRunId' = $1 GROUP BY 1,2,3`, [rid]);
console.table(r1.rows);
const r2 = await p.query(`SELECT name, state, COUNT(*)::int AS cnt, MIN(started_on) AS min_start, MAX(created_on) AS max_created FROM pgboss.job WHERE state IN ('created','retry','active') GROUP BY 1,2`);
console.table(r2.rows);
await p.end();
