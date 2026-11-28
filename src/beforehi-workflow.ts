import { BeforehiError } from './beforehi-client.ts';
import type { BookmarkPage, Brief, ChatAttachment, ChatContext, ChatThread, ChatTurn, Job, OpenTopic, Started, TopicRef, TopicPersonal } from './beforehi-client.ts';

type Request = <T>(path: string, method?: string, data?: unknown) => Promise<T>;
type Question = { message: string; threadId?: string; context?: ChatContext; timezone?: string; attachments?: ChatAttachment[] };
type ChatStarted = Started & { thread_id: string };
type BriefResult = NonNullable<Job['result']> & { brief: Brief };
type SaveReceipt = { bookmark_id: string; saved_at: string };
type JobOptions = {
  signal?: AbortSignal;
  intervalMs?: number;
  timeoutMs?: number | null;
  retryDelayMs?: (attempt: number) => number;
  onProgress?: (job: Job, elapsedMs: number) => void;
};

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function pause(ms: number, signal: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await abortable(new Promise<void>(resolve => { timer = setTimeout(resolve, ms); }), signal);
  } finally {
    clearTimeout(timer);
  }
}

function temporary(error: unknown) {
  if (error instanceof BeforehiError) return error.status >= 500 || error.status === 429 || error.status === 408;
  return error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError');
}

export function createBeforehiWorkflow(request: Request) {
  const questions = new Map<string, string>();
  const saves = new Map<string, string>();

  async function withReceipt<T>(receipts: Map<string, string>, scope: string, send: (key: string) => Promise<T>) {
    const key = receipts.get(scope) ?? crypto.randomUUID();
    receipts.set(scope, key);
    try {
      const result = await send(key);
      if (receipts.get(scope) === key) receipts.delete(scope);
      return result;
    } catch (error) {
      // A transport failure can hide a successful write. Preserve its key for retry.
      if (!temporary(error) && receipts.get(scope) === key) receipts.delete(scope);
      throw error;
    }
  }

  async function waitForJob(id: string, options: JobOptions = {}) {
    const { signal, intervalMs = 500, timeoutMs = 45_000, retryDelayMs, onProgress } = options;
    const controller = new AbortController();
    const stop = () => controller.abort(signal?.reason);
    signal?.throwIfAborted();
    signal?.addEventListener('abort', stop, { once: true });
    const started = performance.now();
    const deadline = timeoutMs === null ? undefined : setTimeout(() => controller.abort(
      new Error('Still preparing your brief. Wait a moment and try opening it again.')), timeoutMs);
    const active = controller.signal;
    let retries = 0;

    try {
      for (;;) {
        active.throwIfAborted();
        let job: Job;
        try {
          job = await abortable(request<Job>('/jobs/' + encodeURIComponent(id)), active);
        } catch (error) {
          active.throwIfAborted();
          if (!retryDelayMs || !temporary(error)) throw error;
          await pause(retryDelayMs(++retries), active);
          continue;
        }
        active.throwIfAborted();
        if (job.state !== 'queued' && job.state !== 'running') return job;
        retries = 0;
        onProgress?.(job, performance.now() - started);
        await pause(intervalMs, active);
      }
    } finally {
      clearTimeout(deadline);
      signal?.removeEventListener('abort', stop);
    }
  }

  return {
    async sendQuestion({ message, threadId, context, timezone, attachments }: Question): Promise<ChatStarted> {
      const text = message.trim();
      const scope = JSON.stringify([text, threadId, context?.brief_id, context?.meeting_id, context?.event_id, timezone, attachments]);
      return withReceipt(questions, scope, async key => {
        const result = await request<Started>('/chat/turns', 'POST', {
          message: text, context, timezone, attachments, thread_id: threadId, client_request_id: key,
        });
        if (!result.thread_id) throw new Error('Could not open this conversation.');
        return { ...result, thread_id: result.thread_id };
      });
    },
    openTopic: (ref: TopicRef, { prepare = true, retry = false } = {}) =>
      request<OpenTopic>('/chat/topics/open', 'POST', { ref, prepare, retry }),
    editTopic: (threadId:string, edit:Record<string,unknown>) =>
      request<TopicPersonal & Pick<ChatTurn,'topic_change'>>('/chat/topics/' + encodeURIComponent(threadId) + '/brief', 'POST', edit),
    loadRecentChat: () => request<{ thread_id: string | null }>('/chat/recent'),
    loadThread: (id: string, before?: string) => request<ChatThread>('/chat/threads/' + encodeURIComponent(id) +
      (before ? '?before=' + encodeURIComponent(before) : '')),
    async loadBrief(id: string, thread?: string) {
      const brief = await request<Brief>('/briefs/' + encodeURIComponent(id));
      return { brief, thread_id: thread ?? brief.thread_id };
    },
    waitForJob,
    async waitForBrief(started: Started, options?: JobOptions): Promise<BriefResult> {
      const job = await waitForJob(started.job_id, options);
      const result = job.result;
      if (!result?.brief) throw new Error(job.stage || 'Brief is unavailable.');
      return { ...result, brief: result.brief, thread_id: result.thread_id ?? started.thread_id };
    },
    loadCards({ limit, cursor }: { limit?: number; cursor?: string } = {}) {
      const params = new URLSearchParams();
      if (limit !== undefined) params.set('limit', String(limit));
      if (cursor) params.set('cursor', cursor);
      return request<BookmarkPage>('/bookmarks' + (params.size ? '?' + params : ''));
    },
    saveCard: (briefId: string) => withReceipt(saves, briefId, key => request<SaveReceipt>('/bookmarks', 'POST', {
      brief_id: briefId, client_action_id: key,
    })),
    resetQuestions: () => questions.clear(),
    resetSession() { questions.clear(); saves.clear(); },
  };
}
