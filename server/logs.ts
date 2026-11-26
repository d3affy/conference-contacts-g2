type Level = 'info' | 'warn' | 'error';
type SafeFields = { trace?: string; route?: string; method?: string; status?: number; ms?: number; kind?: string; outcome?: string; attempt?: number; count?: number };

export function structuredLog(level: Level, event: string, fields: SafeFields = {}, write = process.stdout.write.bind(process.stdout)) {
  const record: Record<string, string | number> = { at: new Date().toISOString(), level, event: event.slice(0, 64) };
  const labels = ['trace', 'route', 'method', 'kind', 'outcome'] as const;
  for (const name of labels) {
    const value = fields[name];
    if (value && /^[A-Za-z0-9_/:. -]{1,128}$/.test(value)) record[name] = value;
  }
  const numbers = ['status', 'ms', 'attempt', 'count'] as const;
  for (const name of numbers) {
    const value = fields[name];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) record[name] = Math.round(value);
  }
  const line = JSON.stringify(record);
  // Keep one line per event even if a future route adds high-cardinality labels.
  if (Buffer.byteLength(line) <= 2048) write(line + '\n');
}
