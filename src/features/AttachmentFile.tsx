import { useText } from "../i18n";
import { useEffect, useRef, useState } from 'react';
import { attachmentIcon } from '../components/AttachmentThumbnail';
import { Button, Icon } from '../components/ui';
import { demoFileLoader } from '../data/fileDemoSamples';
import { useDemo } from '../data/store';
import type { Attachment } from '../data/types';
import { attachmentKind, attachmentType, formatBytes } from '../happy/attachments';
import { messageError } from '../happy/errors';
import styles from './chat.module.css';

function save(url: string, name: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
}
const fileLabel = (file: Attachment) => {
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1];
  return [extension?.toUpperCase(), formatBytes(file.size)].filter(Boolean).join(' · ');
};

/** A sent or received file that is not an inline image. Rayno loads it only when asked. */
export function AttachmentFile({ sessionId, file }: { sessionId: string; file: Attachment }) {
  const t = useText();
  const live = useDemo(store => store.live);
  const kind = attachmentKind(file);
  const media = kind === 'audio' || kind === 'video';
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const urlRef = useRef('');
  const mounted = useRef(true);
  const player = useRef<HTMLMediaElement | null>(null);
  // A file event can have no type or a generic type. The extension then gives the media type that Safari needs.
  const load = file.ref ? live ? () => live.loadFile(sessionId, file.ref!, attachmentType(file) || file.type) : demoFileLoader(file.ref) : undefined;
  const unplayable = t("This browser cannot play this file. Download it instead.");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = '';
    };
  }, []);
  function start() {
    void player.current?.play().then(() => setBlocked(false), (cause: unknown) => {
      // Safari can refuse a start that comes after the download, outside the tap. Play then starts it from a new tap.
      if (cause instanceof DOMException && cause.name === 'NotAllowedError') setBlocked(true);
      else if (!(cause instanceof DOMException && cause.name === 'AbortError')) setError(unplayable);
    });
  }
  useEffect(() => { if (playing) start(); }, [playing]);
  async function open(action: 'play' | 'download') {
    if (busy || !load) return;
    // The player is already loaded: start it in this tap.
    if (action === 'play' && playing) return start();
    let next = urlRef.current;
    if (!next) {
      setBusy(true);
      setError('');
      try {
        const blob = await load();
        if (!mounted.current) {
          // The row can unmount while the file loads, for example in a long chat. A requested download still finishes.
          if (action === 'download') {
            const temporary = URL.createObjectURL(blob);
            save(temporary, file.name);
            window.setTimeout(() => URL.revokeObjectURL(temporary), 60_000);
          }
          return;
        }
        next = URL.createObjectURL(blob);
        urlRef.current = next;
        setUrl(next);
      } catch (cause) {
        setError(messageError(cause));
        return;
      } finally { setBusy(false); }
    }
    if (action === 'download') save(next, file.name);
    else setPlaying(true);
  }
  return <div className={styles.fileCard} data-kind={kind || 'file'}>
    <div className={styles.fileSummary}>
      <Icon name={attachmentIcon(file)} size={22} />
      <span className={styles.fileName}>
        <strong>{file.name}</strong>
        <small>{fileLabel(file)}</small>
      </span>
    </div>
    {playing && url && (kind === 'video'
      ? <video ref={element => { player.current = element; }} className={styles.filePlayer} src={url} controls playsInline
        onError={() => setError(unplayable)} aria-label={t("Video {name}", { name: file.name })} />
      : <audio ref={element => { player.current = element; }} className={styles.filePlayer} src={url} controls
        onError={() => setError(unplayable)} aria-label={t("Audio {name}", { name: file.name })} />)}
    {error && <p className={styles.fileError} role="alert">{error}</p>}
    {load && <div className={styles.fileActions}>
      {media && (!playing || blocked) && <Button icon="playCircleOutline" disabled={busy} onClick={() => void open('play')}
        aria-label={t("Play {name}", { name: file.name })}>{t("Play")}</Button>}
      <Button icon="downloadOutline" disabled={busy} onClick={() => void open('download')}
        aria-label={t("Download {name}", { name: file.name })}>{t("Download")}</Button>
      {busy && <span role="status">{t("Loading file…")}</span>}
    </div>}
  </div>;
}
