import type { Pool } from 'pg';
import { transaction } from './db.ts';

export type Phase = 'development' | 'judging';
export type Provider = 'openai' | 'exa' | 'getxapi' | 'deepgram' | 'pdl';
const sharedCaps: Record<Provider, {providers: Provider[]; limit: number}> = {
  openai: {providers: ['openai'], limit: 16_000_000},
  exa: {providers: ['exa','getxapi'], limit: 7_000_000},
  getxapi: {providers: ['exa','getxapi'], limit: 7_000_000},
  deepgram: {providers: ['deepgram'], limit: 3_000_000},
  pdl: {providers: ['pdl'], limit: 3_000_000},
};
const project = 'beforehi';
// The project's maximum allocations for earlier research and hosting are withheld until reconciled.
const externalAllocation = 9_000_000;

export async function paidOwner(db:Pool,owner:string) {
  if(process.env.BEFOREHI_PAID!=='1')return false;
  return Boolean((await db.query('SELECT 1 FROM accounts WHERE id=$1 AND telegram_user_id IS NOT NULL',[owner])).rowCount);
}

export async function paidInstallation(db:Pool,installation:string) {
  if(process.env.BEFOREHI_PAID!=='1')return false;
  return Boolean((await db.query(`SELECT 1 FROM account_installations i JOIN accounts a ON a.id=i.account_id
    WHERE i.installation_id=$1 AND a.telegram_user_id IS NOT NULL`,[installation])).rowCount);
}

export async function reserve(db: Pool, run: string, phase: Phase, provider: Provider, id: string, maximum: number, tariff: string,
  limits = { total: 50_000_000 - externalAllocation, development: 35_000_000 - externalAllocation, judging: 15_000_000 }) {
  if (!Number.isSafeInteger(maximum) || maximum <= 0 || maximum > limits.total) return false;
  return transaction(db, async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('beforehi-spend'))");
    const cap = sharedCaps[provider];
    const tally = (await c.query<{total: number; phase: number; provider: number}>(`SELECT
      COALESCE(sum(COALESCE(actual,reserved_max)),0)::int AS total,
      COALESCE(sum(COALESCE(actual,reserved_max)) FILTER(WHERE phase=$2),0)::int AS phase,
      COALESCE(sum(COALESCE(actual,reserved_max)) FILTER(WHERE provider=ANY($3) AND phase=$2),0)::int AS provider
      FROM spend_entries WHERE project=$1`, [project, phase, cap.providers])).rows[0];
    if (tally.total + maximum > limits.total || tally.phase + maximum > limits[phase] || tally.provider + maximum > cap.limit) return false;
    const inserted = await c.query(`INSERT INTO spend_entries(project,phase,provider,run_id,idempotency_key,reserved_max,status,tariff)
      VALUES($1,$2,$3,$4,$5,$6,'reserved',$7) ON CONFLICT DO NOTHING RETURNING reserved_max`,
    [project, phase, provider, run, id, maximum, tariff]);
    return Boolean(inserted.rowCount);
  });
}

export async function settle(db: Pool, provider: Provider, id: string, actual: number | null) {
  await db.query(`UPDATE spend_entries SET status=CASE WHEN $4::integer IS NULL OR $4>reserved_max THEN 'uncertain' ELSE 'settled' END,
    actual=CASE WHEN $4<=reserved_max THEN $4 ELSE NULL END WHERE project=$1 AND provider=$2 AND idempotency_key=$3
    AND status='reserved'`, [project, provider, id, actual]);
}

export class ResearchBudget {
  readonly db: Pool;
  readonly run: string;
  readonly deadline: number;
  readonly phase: Phase;
  private used = 0;
  private x = 0;
  private committed = 0;
  private readonly maxCalls: number;
  private readonly maxTurn: number;
  constructor(db: Pool, run: string, deadline: number, phase: Phase = 'development',
    maxCalls=4,maxTurn=250_000) {
    this.db = db; this.run = run; this.deadline = deadline; this.phase = phase;
    this.maxCalls=maxCalls;this.maxTurn=maxTurn;
  }
  async call<T>(provider: Provider, maximum: number, tariff: string, invoke: (signal: AbortSignal) => Promise<T>,
    billed?: (result:T) => number | null): Promise<T | undefined> {
    if (Date.now()>=this.deadline || this.used>=this.maxCalls || this.committed+maximum>this.maxTurn ||
      (provider==='getxapi' && this.x>=2)) return;
    if (provider === 'getxapi') this.x++;
    const key = this.run + ':' + ++this.used;
    this.committed += maximum;
    if (!await reserve(this.db, this.run, this.phase, provider, key, maximum, tariff)) {
      this.committed -= maximum;
      return;
    }
    try {
      const data = await invoke(AbortSignal.timeout(Math.max(1, this.deadline - Date.now())));
      const quoted = billed?.(data);
      const actual = typeof quoted==='number'&&Number.isSafeInteger(quoted)&&quoted>=0&&quoted<=maximum ? quoted:null;
      await settle(this.db, provider, key, actual);
      if(actual!==null) this.committed -= maximum-actual;
      return data;
    } catch {
      await settle(this.db, provider, key, null);
      return;
    }
  }
}
