import type { Pool, PoolClient } from 'pg';
import { problem } from './input.ts';

export type ProjectRef = { name: string; url: string };
type Project = ProjectRef & { description: string };
type Fact = { kind: string; text: string; subject?: string; url?: string };
type Snapshot = { provider: string; url: string; projects: Project[]; facts?: Fact[] };

const nameKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();

function urlKey(value?: string) {
  if (!value) return '';
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    const path = url.pathname.replace(/\/+$/, '');
    return url.origin + (url.hostname === 'github.com' ? path.toLowerCase() : path) + url.search + url.hash;
  } catch { return ''; }
}

function importedProjects(source: Snapshot) {
  if (source.provider !== 'linkedin_archive' || source.projects.length) return source.projects;
  const projects = new Map<string, Project>();
  for (const fact of source.facts ?? []) {
    if (fact.kind !== 'project' || !fact.subject) continue;
    const entry = { name: fact.subject, description: fact.text, url: fact.url ?? '' };
    projects.set(JSON.stringify([entry.name, entry.url]), entry);
  }
  return [...projects.values()];
}

// A profile URL can be the fallback link for every project in a LinkedIn import.
function projectIdentity(project: ProjectRef, projects: ProjectRef[], sourceUrl: string): ProjectRef {
  const href = urlKey(project.url);
  const shared = href === urlKey(sourceUrl) || projects.some(item => item.name !== project.name && urlKey(item.url) === href);
  return { name: project.name, url: shared ? '' : href };
}

export function importedProjectIdentities(source: Snapshot) {
  const projects = importedProjects(source);
  return projects.map(project => projectIdentity(project, projects, source.url));
}

export async function listProjectExclusions(db: Pool | PoolClient, owner: string) {
  const result = await db.query<ProjectRef>(
    'SELECT project_name AS name,project_url AS url FROM profile_project_exclusions WHERE owner=$1', [owner]);
  return result.rows;
}

export async function restoreImportedProjects(c: PoolClient, owner: string, projects: ProjectRef[]) {
  if (!projects.length) return false;
  const names = new Set(projects.map(project => nameKey(project.name)));
  const urls = new Set(projects.map(project => urlKey(project.url)).filter(Boolean));
  const excluded = await listProjectExclusions(c, owner);
  const matches = excluded.filter(project => names.has(nameKey(project.name)) || urls.has(urlKey(project.url)));
  if (!matches.length) return false;
  const removed = await c.query(`DELETE FROM profile_project_exclusions e USING unnest($2::text[],$3::text[]) AS p(name,url)
    WHERE e.owner=$1 AND e.project_name=p.name AND e.project_url=p.url`, [owner, matches.map(p => p.name), matches.map(p => p.url)]);
  return Boolean(removed.rowCount);
}

export function excludedTextFilter(excluded: ProjectRef[]) {
  const names = [...new Set(excluded.map(project => nameKey(project.name)))].filter(Boolean)
    .map(name => name.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&'));
  if (!names.length) return (text: string) => text;
  const mentions = new RegExp('(?<![\\p{L}\\p{N}])(?:' + names.join('|') + ')(?![\\p{L}\\p{N}])', 'u');
  return (text: string) => mentions.test(nameKey(text))
    ? text.split(/(?<=[.!?;])\s+|\n+/u).filter(sentence => !mentions.test(nameKey(sentence))).join(' ').trim()
    : text;
}

/** Project the latest import through the owner's exclusions, including facts that belong to a removed project. */
export function visibleSource<T extends Snapshot & { summary: string; aboutText?: string }>(
  source: T, excluded: ProjectRef[], preserveMemoryKeys = false,
): T {
  const projects = importedProjects(source);
  if (!excluded.length) return projects === source.projects ? source : { ...source, projects };
  const names = new Set(excluded.map(project => nameKey(project.name)));
  const urls = new Set(excluded.map(project => urlKey(project.url)).filter(Boolean));
  const sourceUrl = urlKey(source.url);
  const isExcluded = (project: ProjectRef) =>
    names.has(nameKey(project.name)) || (urlKey(project.url) !== sourceUrl && urls.has(urlKey(project.url)));
  if (urls.has(sourceUrl) || (source.provider === 'github_private' && names.has(nameKey(sourceUrl.split('/').at(-1) ?? '')))) {
    return { ...source, projects: [], facts: [], summary: '', aboutText: undefined };
  }
  const removed = projects.filter(isExcluded);
  const filterText = excludedTextFilter([...excluded, ...removed]);
  const keepOriginalText = preserveMemoryKeys && removed.every(project => names.has(nameKey(project.name)));
  for (const project of removed) names.add(nameKey(project.name));
  const facts = source.facts?.flatMap(fact => {
    if (fact.subject && names.has(nameKey(fact.subject))) return [];
    const href = urlKey(fact.url);
    if (href && href !== sourceUrl && (urls.has(href) || (href.startsWith('https://github.com/') &&
      urls.has(href.split('/').slice(0, 5).join('/'))))) return [];
    if (keepOriginalText) return [fact];
    const text = filterText(fact.text);
    return text ? [text === fact.text ? fact : { ...fact, text }] : [];
  });
  return { ...source, projects: projects.filter(project => !isExcluded(project)), facts,
    summary: keepOriginalText ? source.summary : filterText(source.summary),
    aboutText: source.aboutText && filterText(source.aboutText) };
}

export async function excludeImportedProject(c: PoolClient, owner: string, sourceId: string, selection: ProjectRef) {
  const { rows: [source] } = await c.query<Snapshot>(
    "SELECT provider,url,projects,facts FROM profile_sources WHERE owner=$1 AND id=$2 AND provider IN ('website','github','linkedin','linkedin_archive') FOR UPDATE",
    [owner, sourceId]);
  const projects = source && importedProjects(source);
  const project = projects?.find(item => item.name === selection.name && (item.url ?? '') === selection.url);
  if (!project) throw problem(404, 'Imported project not found.');
  const identity = projectIdentity(project, projects, source.url);
  const result = await c.query(
    'INSERT INTO profile_project_exclusions(owner,project_name,project_url) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
    [owner, identity.name, identity.url]);
  return Boolean(result.rowCount);
}
