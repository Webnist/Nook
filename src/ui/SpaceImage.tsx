import { useState } from 'react';
import type { Space } from '../domain/model';

const SIZE = 64;
/**
 * Re-draws the chosen picture as a 64px square (centre crop) so only a few KB of plain pixels are
 * stored. SVG is not accepted: rasterising here also drops any scripts or external references.
 */
export async function toSpaceImage(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error('PNG・JPEG・WebP・GIFの画像を選んでください');
  if (file.size > 10_000_000) throw new Error('画像は10MB以下にしてください');
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas'); canvas.width = SIZE; canvas.height = SIZE;
    const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('画像を処理できません');
    const side = Math.min(bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
    let url = canvas.toDataURL('image/webp', 0.86);
    if (!url.startsWith('data:image/webp')) url = canvas.toDataURL('image/png');
    if (url.length > 24000) throw new Error('画像を十分に小さくできませんでした。別の画像を選んでください');
    return url;
  } finally { bitmap.close(); }
}

/** The Space's picture when set, otherwise its icon character. */
export function SpaceIcon({ space }: { space: Pick<Space, 'icon' | 'image'> }) {
  return space.image ? <img className="space-image" src={space.image} alt="" width="18" height="18" /> : <>{space.icon}</>;
}

/**
 * Form field for the Space editor. Submits hidden input "image": 'keep' | 'remove' | data URL.
 */
export function SpaceImageField({ initial }: { initial?: string }) {
  const [value, setValue] = useState<string | undefined>(initial);
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState('');
  const pick = (file: File | undefined) => {
    setError(''); if (!file) return;
    void toSpaceImage(file).then(url => { setValue(url); setChanged(true); }).catch(e => setError(e instanceof Error ? e.message : '画像を読み込めません'));
  };
  return <div className="image-field">
    <input type="hidden" name="image" value={!changed ? 'keep' : value ?? 'remove'} />
    <span className="image-preview" aria-hidden="true">{value ? <img src={value} alt="" width="40" height="40" /> : '—'}</span>
    <div>
      <label>画像（アイコンの代わりに表示）<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={e => pick(e.target.files?.[0])} /></label>
      {value && <button type="button" onClick={() => { setValue(undefined); setChanged(true); }}>画像を外す</button>}
      <p className="hint">正方形に切り抜き、64pxに縮小して保存します。タブグループの名前には文字のアイコンを使います。</p>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  </div>;
}
