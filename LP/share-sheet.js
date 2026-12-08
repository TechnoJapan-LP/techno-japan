import { renderStoryCard } from './share-card.js?v=3';

function blobFromCanvas(canvas) { return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('JPEG変換に失敗しました')), 'image/jpeg', .92)); }
function esc(value) { return String(value || '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

export function openShareSheet(data) {
  const previous = document.activeElement;
  const lang = data.lang === 'en' ? 'en' : 'ja';
  const id = String(location.pathname).split('/').pop().replace(/\.html$/, '') || 'article';
  const dialog = document.createElement('dialog'); dialog.className = 'tj-share-sheet';
  const copyLabel = lang === 'en' ? 'Copy link' : 'リンクをコピー';
  const labels = lang === 'en' ? {group:'Background', hp:'Background: Website texture', glow:'Background: Red glow', blur:'Background: Photo'} : {group:'背景', hp:'背景: サイトの質感', glow:'背景: 赤い光', blur:'背景: 写真'};
  dialog.innerHTML = `<div class="tj-share-sheet-head"><h2>${lang === 'en' ? 'Story image' : 'ストーリー画像'}</h2><button class="tj-share-sheet-close" type="button" aria-label="${lang === 'en' ? 'Close' : '閉じる'}">×</button></div><canvas class="tj-share-preview" width="1080" height="1920"></canvas><div class="tj-share-backgrounds" role="group" aria-label="${labels.group}"><button class="tj-share-bg tj-share-bg-hp" type="button" data-bg="hp" aria-label="${labels.hp}" aria-pressed="true"></button><button class="tj-share-bg tj-share-bg-hpglow" type="button" data-bg="hpglow" aria-label="${labels.glow}" aria-pressed="false"></button><button class="tj-share-bg tj-share-bg-blur" type="button" data-bg="blur" aria-label="${labels.blur}" aria-pressed="false"></button></div><div class="tj-share-actions"><button class="tj-share-primary" type="button" disabled>${lang === 'en' ? 'Preparing…' : '準備中…'}</button><button class="tj-share-copy" type="button">${copyLabel}</button></div><p class="tj-share-note" aria-live="polite"></p><div class="tj-share-links"><a target="_blank" rel="noopener" href="https://twitter.com/intent/tweet?text=${encodeURIComponent(`${data.title} — TECHNO JAPAN`)}&url=${encodeURIComponent(data.url)}">X</a><a target="_blank" rel="noopener" href="https://social-plugins.line.me/lineit/share?url=${encodeURIComponent(data.url)}">LINE</a></div>`;
  document.body.append(dialog); dialog.showModal();
  const canvas = dialog.querySelector('canvas'), primary = dialog.querySelector('.tj-share-primary'), note = dialog.querySelector('.tj-share-note');
  const blobs = new Map(); let active = 'hp'; let busy = false; let prepareGeneration = 0;
  const canShare = typeof navigator.canShare === 'function' && typeof File !== 'undefined';
  const copyButton = dialog.querySelector('.tj-share-copy'); let copyTimer = null;
  const setNote = () => { note.textContent = lang === 'en' ? 'The link is copied. Paste it into the link sticker in Stories.' : 'リンクはコピー済みです。ストーリーズでリンクスタンプに貼り付けてください'; };
  const setCopySuccess = (persistent) => { if (copyTimer) { window.clearTimeout(copyTimer); copyTimer = null; } copyButton.classList.add('is-copied'); copyButton.textContent = lang === 'en' ? (persistent ? '✓ Link copied' : '✓ Copied') : (persistent ? '✓ リンクはコピー済み' : '✓ コピーしました'); if (!persistent) copyTimer = window.setTimeout(() => { copyButton.classList.remove('is-copied'); copyButton.textContent = copyLabel; copyTimer = null; }, 2000); };
  const setCopyFailure = () => { note.textContent = lang === 'en' ? "Couldn't copy. Please try again." : 'コピーできませんでした。もう一度押してください'; const retry = document.createElement('button'); retry.className = 'tj-share-copy'; retry.type = 'button'; retry.textContent = copyLabel; retry.addEventListener('click', copy); note.append(' ', retry); };
  const writeUrl = () => { try { return navigator.clipboard?.writeText(data.url); } catch (_) { return null; } };
  const copy = () => { const promise = writeUrl(); if (!promise) { setCopyFailure(); return; } promise.then(() => { setCopySuccess(false); setNote(); }).catch(setCopyFailure); };
  const copyForPrimary = () => { const promise = writeUrl(); if (!promise) { setCopyFailure(); return; } promise.then(() => { setCopySuccess(true); setNote(); }).catch(setCopyFailure); };
  const prepare = async (background) => { const generation = ++prepareGeneration; active = background; const backgroundButtons = dialog.querySelectorAll('.tj-share-bg'); backgroundButtons.forEach((button) => { button.disabled = true; button.setAttribute('aria-pressed', String(button.dataset.bg === background)); }); primary.disabled = true; await renderStoryCard(canvas, data, { background, lang }); if (generation !== prepareGeneration) return; const blob = await blobFromCanvas(canvas); if (generation !== prepareGeneration) return; blobs.set(background, blob); primary.disabled = false; primary.textContent = canShare ? (lang === 'en' ? 'Share image' : '画像をシェア') : (lang === 'en' ? 'Save image' : '画像を保存'); backgroundButtons.forEach((button) => { button.disabled = false; }); };
  dialog.querySelector('.tj-share-sheet-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => { dialog.remove(); previous?.focus?.(); });
  dialog.querySelectorAll('.tj-share-bg').forEach((button) => button.addEventListener('click', () => { if (!busy) void prepare(button.dataset.bg); }));
  copyButton.addEventListener('click', copy);
  primary.addEventListener('click', () => { if (busy) return; busy = true; const blob = blobs.get(active); if (!blob) { busy = false; return; } const file = new File([blob], `${id}-story.jpg`, {type:'image/jpeg'}); copyForPrimary(); const contentType = data.kind || 'article'; if (canShare && navigator.canShare({files:[file]})) { navigator.share({files:[file]}).then(() => window.tjTrack?.('share', {method:'story_image', content_type:contentType, item_id:location.pathname})).catch((error) => { if (error.name !== 'AbortError') note.textContent = error.message; }).finally(() => { busy = false; }); } else { const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = `${id}-story.jpg`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); window.tjTrack?.('share', {method:'story_image_download', content_type:contentType, item_id:location.pathname}); busy = false; } });
  void prepare('hp');
  return dialog;
}
