import { useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import { ChevronLeft, ChevronRight, Expand, Frame, Monitor, MousePointer2, PencilLine, Play, SquarePen } from 'lucide-react';
import { asset, type Preview } from '../api';
import type { SlideElement } from '../../src/slide-elements';
import type { Target } from '../storage';
import { Button } from './ui/button';

export interface Playback { source: Preview; index: number; mode: 'seek' | 'replay' | 'advance'; before?: boolean }
type PickTarget = Extract<Target, { kind: 'element' | 'slide' }>;
interface Ancestors { elements: SlideElement[]; selected: string; paths: string[] }

function DeckFrame({ playback, src, frame, onSlide, index, elements, selected, onPick, rememberAncestors }: {
  playback: Playback; src: string; frame: RefObject<HTMLIFrameElement | null>; onSlide(index: number): void;
  index: number; elements?: SlideElement[]; selected?: string; onPick(target: PickTarget): void;
  rememberAncestors(ancestors: Ancestors): void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    function receive(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow || event.data?.type !== 'urushi:slide') return;
      if (Number.isInteger(event.data.index) && playback.source.slides[event.data.index]) {
        setReady(true);
        onSlide(event.data.index);
      }
    }
    function forwardKey(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      if (!frame.current || (document.activeElement !== frame.current && document.fullscreenElement !== frame.current)) return;
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      event.preventDefault();
      frame.current.contentWindow?.postMessage({ type: 'urushi:key', key: event.key }, '*');
    }
    window.addEventListener('message', receive);
    window.addEventListener('keydown', forwardKey);
    return () => {
      window.removeEventListener('message', receive);
      window.removeEventListener('keydown', forwardKey);
    };
  }, [frame, onSlide, playback.source]);
  useLayoutEffect(() => {
    if (loaded) frame.current?.contentWindow?.postMessage({ type: 'urushi:' + playback.mode, index: playback.index }, '*');
  }, [frame, loaded, playback]);
  useLayoutEffect(() => {
    const source = frame.current?.contentWindow;
    if (!loaded || !source) return;
    // The sandbox has an opaque origin. Give only this frame a reply port, and
    // disconnect it when its page, playback source or editing state changes.
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }) => {
      if (document.fullscreenElement || !elements) return;
      if (data?.kind === 'slide') {
        onPick({ kind: 'slide', index });
        return;
      }
      if (data?.kind === 'ancestors') {
        if (selected && Array.isArray(data.paths)) rememberAncestors({ elements, selected, paths: data.paths });
        return;
      }
      const field = elements.find((el) => el.path === data?.path);
      if (!field) return;
      if (field.group) {
        if (data.group === true) onPick({ kind: 'element', index, path: field.path, value: field.value });
        return;
      }
      // Shared charts and animated scores may still display a previous value.
      const displayed = typeof field.value === 'number' ? String(field.path.endsWith('.score') ? Math.round(field.value) : field.value) : field.value.replace(/\r\n?/g, '\n').trim();
      if (data.text === displayed) {
        onPick({ kind: 'element', index, path: field.path, value: field.value });
      }
    };
    source.postMessage({ type: 'urushi:picker', index, enabled: !!elements, paths: elements?.filter(el => !el.group).map(el => el.path) ?? [],
      groups: elements?.filter(el => el.group).map(el => el.path) ?? [], selected }, '*', [channel.port2]);
    return () => { channel.port1.onmessage = null; channel.port1.close(); };
  }, [frame, loaded, playback, index, elements, selected, onPick, rememberAncestors]);
  // Reveal only after the runtime has applied the requested state. An early keypress
  // can otherwise race a second seek from the iframe load event.
  return <iframe className="deck-frame" ref={frame} title="スライドプレビュー" sandbox="allow-scripts" allow="fullscreen"
    style={{visibility: ready ? 'visible' : 'hidden'}} src={src} onLoad={() => setLoaded(true)}/>;
}

export function PreviewPane({ deck, partials, backgroundPaint, playback, index, select, onSlide, edit, target, onPick, compare, comparison, busy }: {
  deck?: Preview; partials: string[]; backgroundPaint?: string; playback?: Playback; index: number;
  select(index: number, mode?: Playback['mode']): void; onSlide(index: number): void;
  target: Target; onPick(target: PickTarget): void; edit(target: Target): void; compare(before: boolean): void; comparison?: { parent: number; version: number; index: number }; busy: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const streamFrame = useRef<HTMLIFrameElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useLayoutEffect(() => {
    const changed = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);
  const currentThumb = useRef<HTMLButtonElement>(null);
  const canvasArea = useRef<HTMLDivElement>(null);
  const presentButton = useRef<HTMLButtonElement>(null);
  const [presentation, setPresentation] = useState<'native' | 'page'>();
  useLayoutEffect(() => {
    if (!presentation) return;
    const area = canvasArea.current;
    area?.focus({ preventScroll: true });
    if (presentation !== 'native') return;
    function fullscreenChanged() {
      if (document.fullscreenElement !== area) finishPresentation();
    }
    document.addEventListener('fullscreenchange', fullscreenChanged);
    fullscreenChanged();
    return () => document.removeEventListener('fullscreenchange', fullscreenChanged);
  }, [presentation]);
  async function present(event: ReactMouseEvent<HTMLButtonElement>) {
    const slideFrame = frame.current;
    const touch = matchMedia('(pointer: coarse)').matches || ('pointerType' in event.nativeEvent && event.nativeEvent.pointerType === 'touch');
    const host = touch ? canvasArea.current : slideFrame;
    if (!slideFrame || !host) return;
    if (host.requestFullscreen) {
      try {
        await host.requestFullscreen();
        if (touch) setPresentation('native');
        else slideFrame.contentWindow?.focus();
        return;
      } catch {
        // Embedded browsers can expose the API but deny the request.
      }
    }
    setPresentation('page');
  }
  function finishPresentation() {
    setPresentation(undefined);
    requestAnimationFrame(() => presentButton.current?.focus({ preventScroll: true }));
  }
  function returnToEditor() {
    if (document.fullscreenElement === canvasArea.current) {
      void document.exitFullscreen().catch(() => canvasArea.current?.focus({ preventScroll: true }));
    } else finishPresentation();
  }
  function step(direction: -1 | 1) {
    if (presentation) {
      frame.current?.contentWindow?.postMessage({ type: 'urushi:key', key: direction > 0 ? 'ArrowRight' : 'ArrowLeft' }, '*');
    } else {
      select(index + direction, direction > 0 ? 'advance' : 'seek');
    }
  }
  function presentationKey(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Escape') returnToEditor();
    else if (event.key === 'ArrowRight' || event.key === 'PageDown' || (event.key === ' ' && event.target === event.currentTarget)) step(1);
    else if (event.key === 'ArrowLeft' || event.key === 'PageUp') step(-1);
    else if ((event.key === 'Home' || event.key === 'End') && playback) {
      frame.current?.contentWindow?.postMessage({ type: 'urushi:seek', index: event.key === 'Home' ? 0 : playback.source.slides.length - 1 }, '*');
    } else return;
    event.preventDefault();
  }
  useLayoutEffect(() => {
    const thumb = currentThumb.current;
    const strip = thumb?.parentElement;
    if (!thumb || !strip) return;
    const reveal = () => {
      const item = thumb.getBoundingClientRect();
      const viewport = strip.getBoundingClientRect();
      if (item.left < viewport.left || item.right > viewport.right) {
        strip.scrollLeft += item.left - viewport.left + (item.width - viewport.width) / 2;
      }
    };
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(strip);
    return () => resize.disconnect();
  }, [deck, index]);
  const partial = !!playback?.source.snapshot;
  const src = !partial && playback && asset(playback.source, 'preview');
  const sendPartial = () => {
    if (!partial || !playback) return;
    streamFrame.current?.contentWindow?.postMessage({ type: 'urushi:partial', backgroundPaint, html: partials[playback.index],
      position: `${playback.index + 1} / ${playback.source.slides.length}` }, '*');
  };
  useLayoutEffect(sendPartial, [partial, partials, backgroundPaint, playback]);
  const slide = deck?.slides[index];
  const elements = !busy && !fullscreen && !presentation && !partial && !playback?.before && playback?.source === deck ? slide?.elements : undefined;
  const [ancestry, rememberAncestors] = useState<Ancestors>();
  const groups = elements?.filter(field => field.group) ?? [];
  const selectedPath = (target.kind === 'element' || target.kind === 'slide') && target.index === index
    ? target.kind === 'element' ? target.path : 'slide' : '';
  const currentAncestry = ancestry?.elements === elements && ancestry?.selected === selectedPath ? ancestry : undefined;
  const ancestorPaths = currentAncestry?.paths ?? [];
  const ancestors = ancestorPaths.flatMap(path => groups.find(group => group.path === path) ?? []);
  const nearest = ancestors[0];
  const cardOrChart = ancestors.find(field => field.group === 'card' || field.group === 'chart');
  const shortcuts = ancestors.filter(field => field === nearest || field === cardOrChart);
  const selectedGroup = groups.some(field => field.path === selectedPath);
  const otherGroups = groups.filter(field => !ancestorPaths.includes(field.path));
  function pickScope(path: string) {
    if (path === 'slide') onPick({ kind: 'slide', index });
    else {
      const group = groups.find(field => field.path === path);
      if (group) onPick({ kind: 'element', index, path, value: group.value });
    }
  }
  function groupOption(field: SlideElement) {
    return <option key={field.path} value={field.path}>{field.label}</option>;
  }
  const interval = slide?.interval && index > 0 ? `${deck!.slides[index - 1].name} → ${slide.name}` : '';
  return <section className="preview-pane" aria-label="プレビュー">
    <div className="preview-toolbar"><h2><Monitor size={17}/>プレビュー</h2>
      <div className="toolbar-actions"><Button variant="outline" onClick={() => edit({ kind: 'slide', index })} disabled={busy || !slide}><SquarePen size={15}/>この1枚を修正</Button>
        <Button ref={presentButton} variant="ghost" size="icon" aria-label="全画面で発表" disabled={!slide || partial} onClick={present}><Expand size={17}/></Button></div></div>
    <div className={'canvas-area' + (presentation ? ' presenting' : '')} ref={canvasArea} role={presentation ? 'dialog' : undefined}
      aria-modal={presentation ? true : undefined} aria-label={presentation ? 'スライド発表' : undefined} tabIndex={presentation ? -1 : undefined}
      onKeyDown={presentation ? presentationKey : undefined}><div className="canvas">
      <iframe className={'stream-frame' + (partial ? ' visible-frame' : '')} ref={streamFrame} title="生成途中のスライド"
        aria-hidden={!partial} tabIndex={-1} sandbox="allow-scripts" src="/api/preview-frame" onLoad={sendPartial}/>
      {src && playback ? <DeckFrame key={src} src={src} frame={frame} playback={playback} onSlide={onSlide}
        index={index} elements={elements} rememberAncestors={rememberAncestors} selected={selectedPath} onPick={onPick}/>
        : !partial && <div className="empty-canvas"><Frame size={38}/><span>最初のスライドを待っています</span></div>}
    </div>
    {elements && <div className="group-picker">
      <select aria-label="修正する範囲を選択" value={selectedGroup || selectedPath === 'slide' ? selectedPath : ''}
        onChange={e => pickScope(e.target.value)}>
        <option value="" disabled>修正する範囲を選択</option>
        <optgroup label={selectedPath && selectedPath !== 'slide' ? '選択した要素を含む範囲' : 'スライド'}>
          {ancestors.map(groupOption)}
          <option value="slide">このスライド全体</option>
        </optgroup>
        {!!otherGroups.length && <optgroup label="スライド内の範囲">{otherGroups.map(groupOption)}</optgroup>}
      </select>
      {shortcuts.map(field => <Button key={field.path} size="small" variant="outline" title={field.label} onClick={() => pickScope(field.path)}>
        {field.group === 'chart' ? 'このグラフ全体' : field.group === 'card' ? 'このカード全体' : field.label}を選択</Button>)}
      {currentAncestry && !nearest && <Button size="small" variant="outline" onClick={() => pickScope('slide')}>このスライド全体を選択</Button>}
    </div>}
    {deck && <div className="page-controls">{!!elements?.length && <span className="pick-hint"><MousePointer2 size={13}/>クリックして修正対象を選択</span>}<Button variant="ghost" size="icon" aria-label="前の節目" disabled={!index}
      onClick={() => step(-1)}><ChevronLeft size={16}/></Button><span>{index + 1} / {deck.slides.length}</span>
      <Button variant="ghost" size="icon" aria-label="次の節目" disabled={index + 1 >= deck.slides.length}
        onClick={() => step(1)}><ChevronRight size={16}/></Button>
      {presentation && <Button variant="outline" size="small" onClick={returnToEditor}>編集に戻る</Button>}</div>}</div>
    {deck && <div className="filmstrip-area">
      <div className={deck.slides.some((s) => s.interval) ? 'interval-row' : undefined}>{interval && <div className="interval-controls"><Button variant="ghost" size="small" disabled={partial} onClick={() => select(index, 'replay')}><Play size={14}/>{interval}を再生</Button>
        <Button variant="outline" size="small" disabled={busy} onClick={() => edit({ kind: 'transition', index })}><PencilLine size={14}/>この区間を修正</Button></div>}</div>
      <div className={comparison ? 'interval-row' : undefined}>{comparison?.index === index && <div className="compare"><span>区間を比較</span>
        <Button size="small" variant={playback?.before ? 'default' : 'outline'} disabled={busy} onClick={() => compare(true)}><Play size={13}/>変更前 v{comparison.parent}</Button>
        <Button size="small" variant={!playback?.before ? 'default' : 'outline'} disabled={busy} onClick={() => compare(false)}><Play size={13}/>変更後 v{comparison.version}</Button></div>}</div>
      <nav className="filmstrip" aria-label="スライド一覧">{deck.slides.map((item, i) =>
        <button key={i} className="thumb" ref={i === index ? currentThumb : undefined} aria-current={i === index ? 'page' : undefined} onClick={() => select(i)}>
          <span className="thumb-image"><iframe title={`${i + 1}枚目の縮小表示`} sandbox="" tabIndex={-1} loading="lazy" src={asset(deck, 'thumb', i)}/></span>
          <span className="thumb-name"><b>{String(i + 1).padStart(2, '0')}</b>{item.name}</span>
        </button>)}</nav>
    </div>}
  </section>;
}
