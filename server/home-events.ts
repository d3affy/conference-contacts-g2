import type { Pool } from 'pg';
import { lumaUrl } from './luma.ts';
import { grantActive } from './personal.ts';
import type { EventInfo } from './types.ts';

export async function listHomeEvents(db: Pool, owner: string) {
  const { rows } = await db.query<{event_id:string|null;info:EventInfo|null;title:string|null;url:string|null;seen_at:Date}>(`
    WITH imports AS (
      SELECT j.result->>'event_id' AS event_id, j.input->>'eventUrl' AS url,
        j.result->>'brief_id' AS brief_id, j.created_at AS seen_at
      FROM work_jobs j LEFT JOIN connections c ON c.id=j.connection_id AND c.owner=j.owner
      WHERE j.owner=$1 AND j.kind='event' AND j.state IN ('done','partial') AND j.input ? 'eventUrl'
        AND (j.connection_id IS NULL OR ${grantActive})
      ORDER BY j.created_at DESC LIMIT 20
    ), lookups AS (
      (SELECT s.event_id, COALESCE(s.completed_at,s.created_at) AS seen_at
       FROM searches s JOIN account_installations a ON a.installation_id=s.owner
       WHERE a.account_id=$1 AND s.status='done' AND s.event_id IS NOT NULL
       ORDER BY seen_at DESC LIMIT 20)
      UNION ALL
      (SELECT j.input->'chat'->'context'->>'event_id' AS event_id, j.created_at AS seen_at
       FROM work_jobs j LEFT JOIN connections c ON c.id=j.connection_id AND c.owner=j.owner
       WHERE j.owner=$1 AND j.kind='brief' AND j.state IN ('done','partial')
         AND j.input->'chat'->'context'->>'event_id' IS NOT NULL
         AND (j.connection_id IS NULL OR ${grantActive})
       ORDER BY seen_at DESC LIMIT 20)
    )
    SELECT COALESCE(known.id,legacy.id) AS event_id,COALESCE(known.info,legacy.info) AS info,b.title,i.url,i.seen_at
    FROM imports i
    LEFT JOIN events known ON known.id=i.event_id
    LEFT JOIN LATERAL (
      SELECT id,info FROM events WHERE known.id IS NULL AND info->>'url'=i.url
      ORDER BY collected_at DESC NULLS LAST LIMIT 1
    ) legacy ON true
    LEFT JOIN briefs b ON b.id::text=i.brief_id AND b.owner=$1
    UNION ALL
    SELECT e.id,e.info,NULL,e.info->>'url',l.seen_at FROM lookups l JOIN events e ON e.id=l.event_id
    ORDER BY seen_at DESC`,[owner]);

  const items = new Map();
  for (const row of rows) {
    const url = lumaUrl(row.info?.url ?? row.url ?? '');
    const title = row.info?.name?.trim() || row.title?.trim();
    if (!url || !title || items.has(url)) continue;
    items.set(url,{
      event_id:row.event_id ?? undefined,title,url,city:row.info?.city,timezone:row.info?.timezone,
      starts_at:row.info?.start,ends_at:row.info?.end,seen_at:row.seen_at,
    });
  }
  return {items:[...items.values()].slice(0,16)};
}
