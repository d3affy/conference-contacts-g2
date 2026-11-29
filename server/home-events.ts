import type { Pool } from 'pg';
import { eventPageUrl,eventSource } from './event-links.ts';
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
    )
    , candidates AS (SELECT COALESCE(known.id,legacy.id) AS event_id,COALESCE(known.info,legacy.info) AS info,b.title,i.url,i.seen_at
    FROM imports i
    LEFT JOIN events known ON known.id=i.event_id
    LEFT JOIN LATERAL (
      SELECT id,info FROM events WHERE known.id IS NULL AND info->>'url'=i.url
      ORDER BY collected_at DESC NULLS LAST LIMIT 1
    ) legacy ON true
    LEFT JOIN briefs b ON b.id::text=i.brief_id AND b.owner=$1
    UNION ALL
    SELECT e.id,e.info,NULL,e.info->>'url',b.saved_at FROM bookmarks b
    JOIN events e ON e.id=b.event_id JOIN briefs r ON r.id=b.brief_id AND r.owner=b.owner
    LEFT JOIN connections c ON c.id=r.connection_id
    WHERE b.owner=$1 AND b.upcoming AND (r.connection_id IS NULL OR (c.owner=$1 AND ${grantActive})))
    SELECT * FROM candidates x WHERE NOT EXISTS (SELECT 1 FROM meetings m JOIN connections l
      ON l.id=m.connection_id AND l.owner=m.owner AND l.provider='luma_account' AND l.active
      WHERE m.owner=$1 AND (m.event_url=x.url OR m.luma_event_id=x.event_id OR x.info->'source_urls' ? m.event_url))
    ORDER BY seen_at DESC`,[owner]);

  const items = new Map();
  for (const row of rows) {
    const url = eventPageUrl(row.info?.url ?? row.url ?? '');
    const title = row.info?.name?.trim() || row.title?.trim();
    if (!url || !title || items.has(url)) continue;
    items.set(url,{
      event_id:row.event_id ?? undefined,title,url,city:row.info?.city,timezone:row.info?.timezone,
      source:row.info?.source ?? eventSource(url),venue:row.info?.venue,source_urls:row.info?.source_urls,
      starts_at:row.info?.start,ends_at:row.info?.end,seen_at:row.seen_at,
    });
  }
  return {items:[...items.values()]};
}
