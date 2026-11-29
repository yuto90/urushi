import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowDownToLine, ArrowRight, BarChart3, Check, ChevronDown, ChevronRight, CircleAlert, Download, FileText, FolderClock, History, Layers2, LoaderCircle, MessageSquare, Plus, RotateCcw, Upload } from 'lucide-react';
import { ApiError, download, downloadArtifact, generate, request, type CompletedGeneration, type Preview, type Provider } from './api';
import { ProjectUpdated, storage, type Message, type Project, type Target } from './storage';
import { Button } from './components/ui/button';
import { presets, type BackgroundChoice } from '../src/backgrounds';
import { BackgroundPicker } from './components/BackgroundPicker';
import { Composer } from './components/Composer';
import { PreviewPane, type Playback } from './components/Preview';
import { accessSession, login, takeDraft } from './hosted';
import './styles.css';

const entire = { kind: 'deck' } as const;
interface Draft { text: string; target: Target }
const emptyDraft: Draft = { text: '', target: entire };
const emptyOutline: { text: string; background: BackgroundChoice } = { text: '', background: 'auto' };
const hosted = import.meta.env.MODE === 'pages';
const examples = ['年間売上を3つの節目で', '新規事業の提案を5枚で', 'プロジェクトの進捗報告'];
const phases = { yaml: 'YAML を生成', build: 'HTML をビルド', check: 'レイアウトを検証', fix: '検証結果をもとに自己修正' };
function excerpt(value: string | number) {
  const chars = Array.from(String(value));
  return chars.length > 18 ? chars.slice(0, 18).join('') + '…' : String(value);
}
function elementField(deck: Preview | undefined, target: Extract<Target, { kind: 'element' }>) {
  return deck?.slides[target.index]?.elements?.find((field) => field.path === target.path);
}
function targetLabel(target: Target, deck?: Preview) {
  if (target.kind === 'deck') return '';
  if (target.kind === 'element') {
    const field = elementField(deck, target);
    if (field?.group) return `${target.index + 1}枚目・${field.label}`;
    return `${target.index + 1}枚目・${field?.label ?? '要素'}「${excerpt(target.value)}」`;
  }
  if (target.kind === 'slide') return `対象：${target.index + 1}枚目`;
  return `対象：${deck?.slides[target.index - 1]?.name} → ${deck?.slides[target.index]?.name}の切り替え`;
}

function revisionSummary(target: Target, result: Preview) {
  switch (target.kind) {
    case 'element': {
      const field = elementField(result, target);
      if (field?.group) return `${field.label}を修正しました。`;
      return field ? `${field.label}を「${excerpt(field.value)}」に修正しました。` : '選択した要素を修正しました。';
    }
    case 'slide': return `${target.index + 1}枚目を修正しました。`;
    case 'transition': return '指定した区間の動きを修正しました。';
    case 'deck': return '資料全体を修正しました。';
  }
}

function App() {
  const [editing, setEditing] = useState(false);
  const [project, setProject] = useState<Project>();
  const [recent, setRecent] = useState<Project[]>([]);
  const [version, setVersion] = useState(0);
  const [deck, setDeck] = useState<Preview>();
  const [playback, setPlayback] = useState<Playback>();
  const [index, setIndex] = useState(0);
  const [outline, setOutline] = useState(() => hosted ? takeDraft() : emptyOutline);
  const [draft, setDraft] = useState<Draft>({ text: outline.text, target: entire });
  const { text, target } = draft;
  const [expires, setExpires] = useState<number>();
  const [provider, setProvider] = useState<Provider>('vertex-gemini');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState('');
  const [attempt, setAttempt] = useState<Message>();
  const [steps, setSteps] = useState<string[]>([]);
  const [chars, setChars] = useState(0);
  const partials = useRef<string[]>([]);
  const partialPaint = useRef<string>(undefined);
  const locked = useRef(false);
  const cache = useRef(new Map<string, Preview>());
  const drafts = useRef(new Map<string, Draft>());
  const completedRequest = useRef<{ key: string; result: CompletedGeneration } | undefined>(undefined);
  const upload = useRef<HTMLInputElement>(null);
  const exportMenu = useRef<HTMLDetailsElement>(null);
  const endChat = useRef<HTMLDivElement>(null);
  const activeVersion = project?.versions[version - 1];

  function refreshRecent() {
    storage.list().then(setRecent).catch((err) => setError(String(err)));
  }
  useEffect(() => {
    if (hosted) {
      accessSession().then(setExpires).catch((err) => setError(err.message));
      return;
    }
    refreshRecent();
    request<{ provider: Provider }>('/api/config').then((config) => setProvider(config.provider)).catch((err) => setError(String(err)));
  }, []);
  useEffect(() => {
    if (hosted || editing) return;
    const refresh = () => { if (document.visibilityState === 'visible') refreshRecent(); };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [editing]);
  useEffect(() => {
    if (!hosted || !expires) return;
    const reset = () => location.replace('/');
    const timer = window.setTimeout(reset, Math.max(0, expires * 1000 - Date.now()));
    const refresh = () => {
      if (document.visibilityState === 'visible') accessSession().then((session) => {
        if (!session) reset(); else setExpires(session);
      }).catch(() => setError('生成サーバーに接続できません'));
    };
    const restorePage = (event: PageTransitionEvent) => { if (event.persisted) reset(); };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', restorePage);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('pageshow', restorePage);
    };
  }, [expires]);
  useEffect(() => { endChat.current?.scrollIntoView({ block: 'nearest' }); }, [attempt, steps, project]);
  useEffect(() => {
    if (!project) return;
    const key = project.id + ':' + version;
    if (draft.text) drafts.current.set(key, draft);
    else drafts.current.delete(key);
  }, [project, version, draft]);

  // A written instruction belongs to its version and element while the user inspects other slides.
  const setTarget = useCallback((target: Target) => setDraft(current => ({ ...current, target })), []);
  const hasDraft = text.length > 0;
  const showingBefore = playback?.before === true;
  useLayoutEffect(() => {
    if (!busy && !hasDraft && target.kind === 'element' && (target.index !== index || showingBefore)) setTarget(entire);
  }, [busy, hasDraft, target, index, showingBefore, setTarget]);

  async function perform(work: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError(''); setAttempt(undefined);
    try { await work(); } catch (err) {
      if (err instanceof ProjectUpdated) remember(err.latest);
      setError(err instanceof Error ? err.message : String(err));
    }
    finally { locked.current = false; setBusy(false); }
  }
  function show(media: Preview, at: number) {
    const page = Math.max(0, Math.min(at, media.slides.length - 1));
    setDeck(media); setIndex(page); setPlayback({ source: media, index: page, mode: 'seek' });
  }
  async function mediaFor(doc: Project, number: number, operation?: (media: Preview) => Promise<void>) {
    const key = doc.id + ':' + number;
    const cached = cache.current.get(key);
    // Saved YAML survives a server restart or an expired hosted render job.
    if (cached) {
      try {
        if (operation) await operation(cached);
        else await request(`/api/jobs/${cached.id}`);
        return cached;
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 404)) throw err;
      }
    }
    const media = await request<Preview>('/api/render', { yaml: doc.versions[number - 1].yaml });
    cache.current.set(key, media);
    if (operation) await operation(media);
    return media;
  }
  function remember(doc: Project) {
    setProject(doc); setRecent((items) => [doc, ...items.filter((item) => item.id !== doc.id)]);
  }
  async function open(doc: Project, number: number, at?: number) {
    const media = await mediaFor(doc, number);
    const savedDraft = drafts.current.get(doc.id + ':' + number) ?? emptyDraft;
    setProject(doc); setVersion(number); setEditing(true);
    setDraft(savedDraft);
    show(media, at ?? (savedDraft.target.kind === 'deck' ? 0 : savedDraft.target.index));
  }
  async function openRecent(doc: Project) {
    const latest = hosted ? doc : await storage.get(doc.id);
    if (!latest) {
      setRecent(items => items.filter(item => item.id !== doc.id));
      throw new Error('この資料はブラウザーの保存先に見つかりません');
    }
    await open(latest, latest.versions.length);
  }
  function openChatVersion(number: number) {
    if (!project) return;
    const { target } = project.versions[number - 1];
    void perform(() => open(project, number, target.kind === 'deck' ? 0 : target.index));
  }
  function home(startNew = false) {
    const next = startNew ? emptyOutline : outline;
    if (startNew) setOutline(next);
    completedRequest.current = undefined;
    cache.current.clear(); setEditing(false); setProject(undefined); setVersion(0); setDeck(undefined);
    setPlayback(undefined); setDraft({ text: next.text, target: entire }); setError(''); setAttempt(undefined);
    if (!hosted) refreshRecent();
  }
  function send() {
    const instruction = text.trim();
    if (!instruction) return;
    if (hosted && !expires) { login(text, outline.background); return; }
    if (target.kind === 'element' && (playback?.source !== deck || playback?.before ||
        elementField(deck, target)?.value !== target.value)) {
      setError('編集中の版のプレビューで修正対象を確認してください'); return;
    }
    void perform(async () => {
      if (!hosted && project) await storage.checkVersion(project);
      const next = (project?.versions.length ?? 0) + 1;
      const user: Message = { role: 'user', text: instruction, version: next, scope: targetLabel(target, deck) };
      setAttempt(user); setSteps([]); setChars(0); setEditing(true);
      // Only settle the cleared composer if the user has not begun another request.
      const cleared: Draft = { text: '', target };
      setDraft(current => current === draft ? cleared : current);
      try {
        const background = activeVersion ? undefined : outline.background;
        const key = JSON.stringify([project?.id, version, target, provider, instruction, background]);
        const previous = completedRequest.current;
        const result = await generate({ overview: instruction, provider, yaml: activeVersion?.yaml,
          target: activeVersion ? target : undefined, background }, (event) => {
          if (event.type === 'phase') {
            setSteps((values) => [...values, phases[event.phase] + `（${event.iteration}回目）`]);
            if (event.phase === 'fix') setChars(0);
          }
          if (event.type === 'text') setChars(event.chars);
          if (event.type === 'done') completedRequest.current = { key, result: event };
          if (event.type === 'preview') {
            if (event.from === 0) {
              const bg = event.background;
              partialPaint.current = bg && ('preset' in bg ? presets[bg.preset].paint : bg.paint);
            }
            partials.current.splice(event.from, partials.current.length, ...event.markup);
            show(event.preview, event.preview.slides.length - 1);
          }
        }, previous?.key === key ? previous.result : undefined);
        const reply: Message = { role: 'assistant', version: next, text: project
          ? revisionSummary(target, result.preview)
          : `${result.preview.slides.length}枚の資料を作成しました。` };
        const doc: Project = {
          format: 1, id: project?.id ?? crypto.randomUUID(), title: result.preview.title, updatedAt: new Date().toISOString(),
          messages: [...(project?.messages ?? []), user, reply],
          versions: [...(project?.versions ?? []), { yaml: result.yaml, parent: version, target }],
        };
        if (!hosted) await storage.save(doc, next - 1);
        completedRequest.current = undefined;
        cache.current.set(doc.id + ':' + next, result.preview);
        if (project) drafts.current.delete(project.id + ':' + version);
        else setOutline(emptyOutline);
        remember(doc); setVersion(next); setAttempt(undefined);
        setDraft(current => {
          if (current === cleared) return emptyDraft;
          // A follow-up typed during this change still refers to the same field in its child version.
          const field = target.kind === 'element' && current.target === target && elementField(result.preview, target);
          return field ? { ...current, target: { ...target, value: field.value } } : current;
        });
        show(result.preview, target.kind === 'deck' ? (project ? index : 0) : target.index);
      } catch (err) {
        setDraft(current => current === cleared ? draft : current);
        if (deck) show(deck, index);
        else { setDeck(undefined); setPlayback(undefined); setEditing(false); }
        throw err;
      } finally { setSteps([]); }
    });
  }
  function restore() {
    if (!project || !activeVersion || !deck) return;
    void perform(async () => {
      const latest = project.versions.length;
      const next = latest + 1;
      const doc: Project = { ...project, title: deck.title, updatedAt: new Date().toISOString(),
        versions: [...project.versions, { yaml: activeVersion.yaml, restored: version, parent: latest, target: entire }],
        messages: [...project.messages, { role: 'assistant', version: next, text: `v${version} を復元しました。` }] };
      if (!hosted) await storage.save(doc, latest);
      cache.current.set(doc.id + ':' + next, deck);
      remember(doc); setVersion(next); setDraft(emptyDraft); show(deck, index);
    });
  }
  function loadBackup(file?: File) {
    if (!file || (hosted && !expires)) return;
    void perform(async () => {
      const { readBackup } = await import('./backup');
      const doc = { ...readBackup(await file.text()), id: crypto.randomUUID(), updatedAt: new Date().toISOString() };
      const media = await mediaFor(doc, doc.versions.length);
      if (!hosted) await storage.save(doc, 0);
      remember(doc); setVersion(doc.versions.length); setDraft(emptyDraft); setEditing(true); show(media, 0);
    });
  }
  function exportFile(format: string) {
    if (!project || !deck) return;
    if (exportMenu.current) exportMenu.current.open = false;
    void perform(async () => {
      if (format === 'json') {
        download(new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' }), `${project.title}-v${project.versions.length}.json`);
        return;
      }
      setExporting(format.toUpperCase());
      try {
        const filename = `${deck.title}-v${version}.${format}`;
        const media = await mediaFor(project, version, source => downloadArtifact(source, format, filename));
        if (media.id !== deck.id) {
          setDeck(media);
          setPlayback(current => current?.source === deck ? { ...current, source: media, index, mode: 'seek' } : current);
        }
      } finally { setExporting(''); }
    });
  }
  function edit(scope: Target) {
    setTarget(scope); document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus();
  }
  function setText(text: string) {
    if (!project) setOutline(current => ({ ...current, text }));
    setDraft(current => ({ ...current, text }));
  }
  const comparison = activeVersion?.target.kind === 'transition' ? { parent: activeVersion.parent, version, index: activeVersion.target.index } : undefined;
  function compare(before: boolean) {
    if (!comparison || !project || !deck) return;
    void perform(async () => {
      const source = before ? await mediaFor(project, comparison.parent) : deck;
      setPlayback({ source, index: comparison.index, mode: 'replay', before });
    });
  }
  const composer = <Composer text={text} setText={setText} send={send} scope={targetLabel(target, deck)}
    clearScope={() => edit(entire)} provider={provider} setProvider={setProvider} home={!editing} busy={busy} fixedModel={hosted}>
    {!editing && <BackgroundPicker value={outline.background} change={background => setOutline(current => ({ ...current, background }))}/>}
  </Composer>;
  const notice = error && <div className="error" role="alert"><CircleAlert size={16}/><span>{error}</span></div>;
  return <div className={editing ? 'studio' : 'home'}>
    <header className="app-header">
      <div className="header-start"><button className="brand" onClick={() => home()} disabled={busy} aria-label="Urushi ホーム"><span className="brand-mark" aria-hidden="true"/><span>Urushi</span></button>
        {editing && <><span className="header-divider"/><span className="document-name">{deck?.title ?? project?.title ?? '新しい資料'}</span></>}</div>
      <div className="header-actions">{hosted && (expires
        ? <Button variant="ghost" disabled={busy} onClick={() => location.assign('/cdn-cgi/access/logout')}>ログアウト</Button>
        : <Button variant="outline" onClick={() => login(text, outline.background)}>メールでログイン</Button>)}{editing ? <>
        {activeVersion && <label className="versions"><History size={15}/><select aria-label="表示する版" value={version} disabled={busy}
          onChange={(e) => void perform(() => open(project!, Number(e.target.value), index))}>
          {project!.versions.map((_v, i) => <option key={i} value={i + 1}>v{i + 1}{i === project!.versions.length - 1 ? '（最新）' : ''}</option>).reverse()}</select><ChevronDown size={12}/></label>}
        {activeVersion && version < project!.versions.length && <Button variant="outline" disabled={busy} onClick={restore}><RotateCcw size={14}/>この版を復元</Button>}
        {project && <details ref={exportMenu} className="export-menu"><summary aria-label="書き出し" className={busy ? 'inert' : ''}>{exporting ? <><LoaderCircle size={15} className="spin"/>{exporting} を書き出し中</> : <><Download size={15}/>書き出し<ChevronDown size={12}/></>}</summary>
          <div>{[['html', '単体 HTML'], ['pdf', 'PDF'], ['pptx', 'PowerPoint（PPTX）'], ['json', 'バックアップ JSON']].map(([format, label]) =>
            <button key={format} disabled={busy} onClick={() => exportFile(format)}><ArrowDownToLine size={14}/>{label}</button>)}</div></details>}
        <Button variant="ghost" size="icon" disabled={busy} onClick={() => home(true)} aria-label="新規作成"><Plus size={19}/></Button></>
        : (!hosted || expires) && <Button variant="outline" disabled={busy} onClick={() => upload.current?.click()}><Upload size={15}/>JSON を読み込む</Button>}</div>
      <input hidden type="file" accept=".json,application/json" ref={upload} aria-label="バックアップを読み込む"
        onChange={(e) => { loadBackup(e.target.files?.[0]); e.target.value = ''; }}/>
    </header>
    {!editing ? <main className="home-main"><div className="start">
      <h1>どんな資料をつくりますか？</h1>{composer}
      <div className="examples">{examples.map((item, i) => <button key={item} onClick={() => {
        setText(item); document.querySelector('textarea')?.focus();
      }}>{i === 0 ? <BarChart3 size={14}/> : i === 1 ? <Layers2 size={14}/> : <FileText size={14}/>} {item}<ArrowRight size={12}/></button>)}</div>
      {hosted && !expires && <p className="demo-note">資料を生成するには、許可されたメールアドレスでログインしてください。</p>}
      {notice}
      {recent.length > 0 && <section className="recent"><h2><FolderClock size={17}/>最近の資料</h2>
        {recent.map((doc) => <button key={doc.id} disabled={busy} onClick={() => void perform(() => openRecent(doc))}>
          <FileText size={17}/><strong>{doc.title}</strong><small>v{doc.versions.length}</small><ChevronRight size={15}/></button>)}</section>}
    </div></main> : <main className="workspace">
      <section className="chat-pane" aria-label="チャット"><h2 className="chat-title"><MessageSquare size={17}/>チャット</h2>
        <div className="messages" role="log">{[...(project?.messages ?? []), ...(attempt ? [attempt] : [])].map((msg, i) =>
          <div className={'message ' + msg.role} key={i}>{msg.role === 'assistant' && <span className="assistant-icon"><Layers2 size={15}/></span>}
            <div>{msg.scope && <small>{msg.scope}</small>}<p>{msg.text}</p>{msg.role === 'assistant' &&
            <button disabled={busy} className="version-link" onClick={() => openChatVersion(msg.version)}>v{msg.version} を表示<ChevronRight size={12}/></button>}</div></div>)}
          {attempt && busy && <div className="progress" role="status">{steps.map((step, i) => <div key={i}>
            {i === steps.length - 1 ? <LoaderCircle size={15} className="spin"/> : <Check size={15}/>}
            <span>{step}</span></div>)}<small>{chars.toLocaleString()}文字受信</small></div>}
          {notice}<div ref={endChat}/>
        </div>
        <div className="chat-input"><span className="scope-label">{target.kind === 'deck' ? '修正対象　資料全体' : '修正対象を指定中'}</span>{composer}</div>
      </section>
      <PreviewPane deck={deck} partials={partials.current} backgroundPaint={partialPaint.current} playback={playback} index={index} onSlide={setIndex} edit={edit} target={target} onPick={setTarget} busy={busy} comparison={comparison} compare={compare}
        select={(at, mode = 'seek') => { if (deck) { setIndex(at); setPlayback({ source: deck, index: at, mode }); } }}/>
    </main>}
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
