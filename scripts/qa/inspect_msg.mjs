import { createRequire } from 'node:module';
const req = createRequire(process.cwd() + '/package.json');
const dotenv = req('dotenv');
const { Pool } = req('pg');
dotenv.config({ path: 'src/.env' });

const p = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 1 });
const r = await p.query(`SELECT id, name, state, singleton_key, started_on, completed_on, output FROM pgboss.job WHERE data->>'messageId' = 'msg_e571317e85' OR data->>'leadId' = 'lead_00155ca6'`);
console.table(r.rows);
await p.end();
