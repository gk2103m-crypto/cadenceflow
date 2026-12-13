import { createRequire } from 'node:module';
const req = createRequire(process.cwd() + '/package.json');
const dotenv = req('dotenv');
const { Pool } = req('pg');
dotenv.config({ path: 'src/.env' });

const p = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 1 });
const r = await p.query(`SELECT execution_id, lead_id, status, current_node_id, variables->>'loadRunId' AS run_id FROM executions WHERE lead_id IN ('lead_c626b6db','lead_20f4b739','lead_2c458903','lead_0f73e926')`);
console.table(r.rows);
await p.end();
