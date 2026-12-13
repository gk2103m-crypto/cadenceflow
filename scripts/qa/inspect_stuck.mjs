import { createRequire } from 'node:module';
const req = createRequire(process.cwd() + '/package.json');
const dotenv = req('dotenv');
const { Pool } = req('pg');
dotenv.config({ path: 'src/.env' });

const p = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 1 });
const r0 = await p.query(`SELECT execution_id, lead_id, status, current_node_id, updated_at, last_error, checkpoints FROM executions WHERE variables->>'loadRunId' = 'load_5ffc4e21' AND status = 'RUNNING'`);
console.log('STUCK_EXEC:', JSON.stringify(r0.rows, null, 2));
if (r0.rows[0]) {
  const lid = r0.rows[0].lead_id;
  const rq = await p.query(`SELECT message_id, topic, event_type, status, attempts, error FROM queue_messages WHERE partition_key = $1`, [lid]);
  console.log('STUCK_Q:', rq.rows);
}
const rp = await p.query(`SELECT id, name, state, started_on, data FROM pgboss.job WHERE state = 'active' LIMIT 10`);
console.log('ACTIVE_PGBOSS_JOBS:', rp.rows.map(x => ({ id: x.id, name: x.name, started_on: x.started_on, leadId: x.data?.leadId })));
await p.end();
