import type { Preview, JobEvent } from '../src/editor-protocol';
export type { Preview, JobEvent };
export type Provider = 'mock' | 'vertex-gemini' | 'vertex-claude';
export type CompletedGeneration = Extract<JobEvent, { type: 'done' }>;

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function checked(response: Response) {
  if (!response.ok) {
    const message = (await response.json().catch(() => ({}))).error ?? `HTTP ${response.status}`;
    throw new ApiError(response.status, message);
  }
  return response;
}

export async function request<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? undefined : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return (await checked(res)).json() as Promise<T>;
}

export function asset(preview: Preview, action: 'html' | 'thumb', slide?: number) {
  const url = new URL(`/api/jobs/${preview.id}/${action}`, location.origin);
  if (preview.snapshot) url.searchParams.set('snapshot', String(preview.snapshot));
  if (slide !== undefined) url.searchParams.set('slide', String(slide));
  return url.href;
}

async function readCompletedGeneration(done: CompletedGeneration) {
  const res = await fetch(`/api/jobs/${done.preview.id}/yaml`);
  if (!res.ok) throw new ApiError(res.status, '完成した YAML を取得できません');
  return { ...done, yaml: await res.text() };
}

export async function generate(body: unknown, receive: (event: JobEvent) => void, completed?: CompletedGeneration) {
  if (completed) {
    try {
      return await readCompletedGeneration(completed);
    } catch (err) {
      if (!(err instanceof ApiError && (err.status === 404 || err.status === 410))) throw err;
    }
  }
  const { id } = await request<{ id: string }>('/api/generate', body);
  const done = await new Promise<CompletedGeneration>((resolve, reject) => {
    const events = new EventSource(`/api/jobs/${id}/events`);
    events.onmessage = ({ data }) => {
      const event: JobEvent = JSON.parse(data);
      receive(event);
      if (event.type === 'done') { events.close(); resolve(event); }
      if (event.type === 'failed') { events.close(); reject(new Error(event.error)); }
    };
    events.onerror = () => {
      if (events.readyState === EventSource.CLOSED) reject(new Error('生成ジョブに接続できません。もう一度送信してください'));
    };
  });
  return readCompletedGeneration(done);
}

export async function downloadArtifact(preview: Preview, format: string, filename: string) {
  let url = asset(preview, 'html') + '?download=1';
  if (format !== 'html') {
    await request(`/api/jobs/${preview.id}/export`, {});
    url = `/api/jobs/${preview.id}/download-${format}`;
  }
  const response = await checked(await fetch(url));
  const disposition = response.headers.get('content-disposition') ?? '';
  const attachment = /(?:^|;)\s*filename="([^"]+)"/i.exec(disposition);
  download(await response.blob(), attachment?.[1] ?? filename);
}

export function download(file: Blob, name: string) {
  const href = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
}
