/** Typed pc-app-tunnel HTTP client for Nimi DSH remote sessions (`/api/dsh/*`). */

const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;

export interface RemoteSessionSummary {
  readonly id: string;
  readonly title: string;
  readonly status?: 'idle' | 'running' | 'waiting' | 'error';
  readonly hasPendingDecision?: boolean;
  readonly workspaceLabel?: string;
  readonly updatedAt?: number;
}

export interface RemoteHistoryEntry {
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'tool';
  readonly text: string;
  readonly toolName?: string;
  readonly toolFailure?: 'invalid-arguments' | 'blocked' | 'interrupted' | 'other' | boolean;
  readonly truncated?: boolean;
  readonly timestamp?: number;
}

export interface RemoteProgressSnapshot {
  readonly stage: 'idle' | 'queued' | 'placed' | 'generating' | 'waiting' | 'tools' | 'done' | 'unanswered';
  readonly turn: number;
  readonly text: string;
  readonly truncated: boolean;
  readonly activeTool?: string;
  readonly hasPendingDecision?: boolean;
}

export interface RemoteDiffPreview {
  readonly kind: 'write' | 'edit' | 'command';
  readonly path?: string;
  readonly content?: string;
  readonly command?: string;
  readonly replacements?: readonly { readonly oldText: string; readonly newText: string }[];
}

export interface RemoteDecisionReview {
  readonly state: 'none' | 'open-on-pc' | 'review';
  readonly taskId?: string | number;
  readonly revision?: number | string;
  readonly tool?: string;
  readonly title?: string;
  readonly summary?: string;
  readonly argumentsJson?: string;
  readonly diffPreview?: RemoteDiffPreview;
}

export interface RemoteWorkspaceFile {
  readonly name: string;
  readonly ref: string;
  readonly directory: boolean;
  readonly size?: number;
}

export function randomUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export function sha256Text(text: string): Promise<string> {
  return sha256Hex(new TextEncoder().encode(text));
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export class RemoteHarnessClient {
  private async requestJson<T>(
    path: string,
    init: { method?: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal } = {},
  ): Promise<T> {
    const response = await fetch(path, {
      method: init.method ?? 'GET',
      headers: init.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
    });
    if (!response.ok) {
      let detail = `Request failed (${response.status})`;
      try {
        const parsed = (await response.json()) as { error?: string; message?: string };
        if (parsed?.error) detail = parsed.error;
        else if (parsed?.message) detail = parsed.message;
      } catch {
        // retain HTTP status fallback
      }
      throw new Error(detail);
    }
    return (await response.json()) as T;
  }

  checkHealth(signal?: AbortSignal): Promise<{ readonly ok: boolean }> {
    return this.requestJson('/api/dsh/health', { signal });
  }

  listSessions(offset?: number, signal?: AbortSignal): Promise<{ readonly sessions: readonly RemoteSessionSummary[]; readonly nextOffset: number | null }> {
    const query = offset === undefined ? '' : `?offset=${encodeURIComponent(String(offset))}`;
    return this.requestJson(`/api/dsh/sessions${query}`, { signal });
  }

  getHistory(sessionId: string, cursor?: number, limit = 50, signal?: AbortSignal): Promise<{
    readonly sessionId: string;
    readonly entries: readonly RemoteHistoryEntry[];
    readonly nextCursor: number | null;
  }> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor !== undefined) params.set('cursor', String(cursor));
    return this.requestJson(`/api/dsh/sessions/${encodeURIComponent(sessionId)}/history?${params.toString()}`, { signal });
  }

  createSession(options?: { readonly requestId?: string; readonly signal?: AbortSignal }): Promise<{ readonly id: string; readonly title: string }> {
    return this.requestJson('/api/dsh/sessions', {
      method: 'POST',
      body: { requestId: options?.requestId ?? randomUuid() },
      signal: options?.signal,
    });
  }

  submitPrompt(sessionId: string, text: string, requestId?: string, signal?: AbortSignal): Promise<{ readonly requestId: string }> {
    return this.requestJson(`/api/dsh/sessions/${encodeURIComponent(sessionId)}/submit`, {
      method: 'POST',
      body: {
        requestId: requestId ?? randomUuid(),
        text,
      },
      signal,
    });
  }

  inputStatus(sessionId: string, requestId: string, signal?: AbortSignal): Promise<{
    readonly requestId: string;
    readonly status: 'not-found' | 'queued' | 'placed' | 'done' | 'unanswered';
  }> {
    return this.requestJson(
      `/api/dsh/sessions/${encodeURIComponent(sessionId)}/inputs/${encodeURIComponent(requestId)}/status`,
      { signal },
    );
  }

  readAnswer(sessionId: string, requestId: string, signal?: AbortSignal): Promise<{
    readonly requestId: string;
    readonly status: 'not-found' | 'queued' | 'placed' | 'done' | 'unanswered';
    readonly text?: string;
    readonly truncated?: boolean;
  }> {
    return this.requestJson(
      `/api/dsh/sessions/${encodeURIComponent(sessionId)}/inputs/${encodeURIComponent(requestId)}/answer`,
      { signal },
    );
  }

  stopInput(sessionId: string, requestId: string, signal?: AbortSignal): Promise<{
    readonly requestId: string;
    readonly outcome: 'not-found' | 'settled' | 'requested' | 'check-again';
  }> {
    return this.requestJson(
      `/api/dsh/sessions/${encodeURIComponent(sessionId)}/inputs/${encodeURIComponent(requestId)}/stop`,
      { method: 'POST', body: {}, signal },
    );
  }

  observeProgress(sessionId: string, signal?: AbortSignal): Promise<RemoteProgressSnapshot> {
    return this.requestJson(`/api/dsh/sessions/${encodeURIComponent(sessionId)}/progress`, { signal });
  }

  subscribeProgress(
    sessionId: string,
    onSnapshot: (snapshot: RemoteProgressSnapshot) => void,
    signal: AbortSignal,
  ): () => void {
    const controller = new AbortController();
    const onAbort = () => { controller.abort(); };
    signal.addEventListener('abort', onAbort, { once: true });

    const run = async () => {
      while (!controller.signal.aborted) {
        try {
          const snap = await this.observeProgress(sessionId, controller.signal);
          if (!controller.signal.aborted) onSnapshot(snap);
        } catch {
          // Ignore transient tunnel errors until next interval.
        }
        await sleep(1_500, controller.signal);
      }
    };

    void run();
    return () => {
      controller.abort();
      signal.removeEventListener('abort', onAbort);
    };
  }

  reviewDecision(sessionId: string, signal?: AbortSignal): Promise<RemoteDecisionReview> {
    return this.requestJson(`/api/dsh/sessions/${encodeURIComponent(sessionId)}/decision`, { signal });
  }

  resolveDecision(
    sessionId: string,
    taskId: string | number,
    revision: number | string,
    allow: boolean,
    feedback?: string,
    signal?: AbortSignal,
  ): Promise<{ readonly outcome: 'recorded' | 'stale' }> {
    return this.requestJson(`/api/dsh/sessions/${encodeURIComponent(sessionId)}/decision`, {
      method: 'POST',
      body: {
        taskId: String(taskId),
        revision: Number(revision),
        allow,
        ...(feedback && feedback.trim() ? { feedback: feedback.trim() } : {}),
      },
      signal,
    });
  }

  listFiles(sessionId: string, folder?: string, offset?: number, signal?: AbortSignal): Promise<{
    readonly items: readonly RemoteWorkspaceFile[];
    readonly nextOffset: number | null;
  }> {
    const params = new URLSearchParams();
    if (folder) params.set('folder', folder);
    if (offset !== undefined) params.set('offset', String(offset));
    const qs = params.toString();
    return this.requestJson(
      `/api/dsh/sessions/${encodeURIComponent(sessionId)}/files${qs ? `?${qs}` : ''}`,
      { signal },
    );
  }

  async uploadFile(sessionId: string, file: File, signal?: AbortSignal): Promise<{ readonly fileId: string }> {
    if (file.size === 0 || file.size > MAX_UPLOAD_BYTES) {
      throw new Error('Choose a nonempty file up to 32 MiB.');
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    return this.requestJson(`/api/dsh/sessions/${encodeURIComponent(sessionId)}/files/upload`, {
      method: 'POST',
      body: {
        mediaType: file.type || 'application/octet-stream',
        dataBase64: encodeBase64(bytes),
      },
      signal,
    });
  }

  async downloadFile(
    sessionId: string,
    target: { readonly ref?: string; readonly fileId?: string; readonly name?: string },
    signal?: AbortSignal,
  ): Promise<{ readonly name: string; readonly blob: Blob }> {
    const result = await this.requestJson<{
      readonly fileId: string;
      readonly name?: string;
      readonly mediaType?: string;
      readonly dataBase64: string;
    }>(`/api/dsh/sessions/${encodeURIComponent(sessionId)}/files/download`, {
      method: 'POST',
      body: {
        ...(target.ref ? { ref: target.ref } : {}),
        ...(target.fileId ? { fileId: target.fileId } : {}),
      },
      signal,
    });
    const bytes = decodeBase64(result.dataBase64);
    const blob = new Blob([bytes], { type: result.mediaType || 'application/octet-stream' });
    return { name: result.name || target.name || 'download.bin', blob };
  }
}
