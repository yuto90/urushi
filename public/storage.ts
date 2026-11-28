import type { Project } from './backup';
export type { Project, Message, Target } from './backup';

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('urushi-editor', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('projects', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export class ProjectUpdated extends Error {
  constructor(readonly latest: Project) {
    super(`別のタブで v${latest.versions.length} が追加されました。版を確認して、送信または復元をやり直してください。`);
  }
}

function versionError(stored: Project | undefined, expected: number) {
  if ((stored?.versions.length ?? 0) === expected) return;
  if (stored && expected > 0 && stored.versions.length > expected) return new ProjectUpdated(stored);
  return new Error('保存先の資料が変わりました。「最近の資料」から開き直してください');
}

export const storage = {
  async list(): Promise<Project[]> {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('projects');
      const req = tx.objectStore('projects').getAll();
      tx.oncomplete = () => { db.close(); resolve((req.result as Project[]).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    });
  },
  async get(id: string): Promise<Project | undefined> {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('projects');
      const req = tx.objectStore('projects').get(id);
      tx.oncomplete = () => { db.close(); resolve(req.result); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    });
  },
  async checkVersion(project: Project) {
    const error = versionError(await storage.get(project.id), project.versions.length);
    if (error) throw error;
  },
  async save(project: Project, expectedVersions: number) {
    const db = await database();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction('projects', 'readwrite');
      const table = tx.objectStore('projects');
      const existing = table.get(project.id);
      let conflict: Error | undefined;
      existing.onsuccess = () => {
        conflict = versionError(existing.result, expectedVersions);
        if (conflict) { tx.abort(); return; }
        table.put(project);
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(conflict ?? tx.error); };
    });
  },
};
