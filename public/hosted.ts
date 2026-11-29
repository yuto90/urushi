import { backgroundChoices, type BackgroundChoice } from '../src/backgrounds';

const draftKey = 'urushi-login-draft';

export function login(text: string, background: BackgroundChoice) {
  sessionStorage.setItem(draftKey, JSON.stringify({ text, background }));
  location.assign('/api/login');
}

export function takeDraft(): { text: string; background: BackgroundChoice } {
  const draft = sessionStorage.getItem(draftKey) ?? '';
  sessionStorage.removeItem(draftKey);
  try {
    const saved = JSON.parse(draft);
    if (typeof saved?.text === 'string' && backgroundChoices.includes(saved.background)) return saved;
  } catch { /* Drafts from earlier versions contain just the outline. */ }
  return { text: draft, background: 'auto' };
}

export async function accessSession(): Promise<number | undefined> {
  const response = await fetch('/api/config', { redirect: 'manual', cache: 'no-store' });
  if (response.type === 'opaqueredirect' || response.status === 401 || response.status === 403) return;
  if (!response.ok) throw new Error('生成サーバーに接続できません。時間をおいて再度お試しください');
  const config = await response.json();
  if (typeof config.expires !== 'number' || config.expires <= Date.now() / 1000) return;
  return config.expires;
}
