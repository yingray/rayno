import { useEffect, useState } from 'react';
import { attachmentKind, inlineImage, type AttachmentKind } from '../happy/attachments';
import { Icon, type IconName } from './ui';

const kindIcons: Record<AttachmentKind, IconName> = {
  image: 'imageOutline', audio: 'musicalNotesOutline', video: 'filmOutline',
  document: 'documentTextOutline', spreadsheet: 'gridOutline', presentation: 'easelOutline',
};
export function attachmentIcon(file: { name: string; type: string }): IconName {
  const kind = attachmentKind(file);
  return kind ? kindIcons[kind] : 'documentOutline';
}

export function AttachmentThumbnail({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  const image = inlineImage(file);
  useEffect(() => {
    if (!image) return;
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file, image]);
  if (!image) return <Icon name={attachmentIcon(file)} size={20} />;
  return url ? <img src={url} alt="" width={36} height={36}
    style={{ objectFit: 'cover', borderRadius: 6, flexShrink: 0 }} /> : null;
}
