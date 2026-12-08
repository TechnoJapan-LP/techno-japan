/* Instagram story card renderer shared by article pages and the CMS. */
const RED = '#f04b45';
const JP_FONT = '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif';
let budouxParser;

export function splitStoryTitle(value) {
  const parts = String(value || '').split(/\s*[|｜]\s*/);
  return { main: (parts.shift() || '').trim(), sub: parts.join(' ').trim() };
}

export function formatStoryDate(value) {
  const match = String(value || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : String(value || '').trim().replace(/\//g, '.');
}

export function formatStoryLabel(category, date, maxWidth = Infinity, measure = null) {
  const prefix = String(category || 'NEWS').toUpperCase();
  const formattedDate = formatStoryDate(date);
  const full = formattedDate ? `${prefix} · ${formattedDate}` : prefix;
  if (!measure || !Number.isFinite(maxWidth) || measure(full) <= maxWidth) return full;
  let value = full;
  while (value && measure(`${value}…`) > maxWidth) value = Array.from(value).slice(0, -1).join('');
  return `${value}…`;
}

export function joinStoryPhrases(current, phrase, budoux = false) {
  const next = String(phrase || '');
  if (!current) return next.trimStart();
  return budoux ? `${current}${next}` : `${current} ${next}`;
}

async function phrasesFor(text) {
  const value = String(text || '');
  if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(value)) {
    return { values: value.split(/\s+/).filter(Boolean), budoux: false };
  }
  if (!budouxParser) {
    const module = await import('/vendor/budoux/parser.js');
    const model = await import('/vendor/budoux/model-ja.js');
    budouxParser = new module.Parser(model.model);
  }
  return { values: budouxParser.parse(value), budoux: true };
}

function cover(ctx, image, x, y, width, height) {
  if (!image) return;
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
  const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
  ctx.save(); ctx.beginPath(); ctx.rect(x, y, width, height); ctx.clip();
  ctx.drawImage(image, x + (width - w) / 2, y + (height - h) / 2, w, h); ctx.restore();
}

function roundedRect(ctx, x, y, width, height, radius) {
  ctx.beginPath(); ctx.roundRect(x, y, width, height, radius);
}

function drawHpTexture(ctx, grain, x, y, width, height, glow = false) {
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y, width, height); ctx.clip();
  ctx.fillStyle = '#080808'; ctx.fillRect(x, y, width, height);
  if (grain) {
    const pattern = ctx.createPattern(grain, 'repeat');
    ctx.setTransform(1.5, 0, 0, 1.5, 0, 0);
    ctx.fillStyle = pattern;
    ctx.fillRect(x / 1.5, y / 1.5, width / 1.5, height / 1.5);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  if (glow) {
    const red = ctx.createRadialGradient(x + width * .9, y + height, 0, x + width * .9, y + height, width * .8);
    red.addColorStop(0, 'rgba(240,75,69,.28)'); red.addColorStop(1, 'rgba(240,75,69,0)');
    ctx.fillStyle = red; ctx.fillRect(x, y, width, height);
  }
  ctx.fillStyle = 'rgba(240,237,232,.07)';
  for (let gx = Math.ceil(x / 90) * 90; gx <= x + width; gx += 90) ctx.fillRect(gx, y, 2, height);
  for (let gy = Math.ceil(y / 90) * 90; gy <= y + height; gy += 90) ctx.fillRect(x, gy, width, 2);
  ctx.restore();
}

function loadImage(src) {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const image = new Image();
    if (/^https?:\/\//i.test(src) && typeof location !== 'undefined' && !src.startsWith(location.origin)) image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

async function waitForFonts() {
  if (!document.fonts?.load) return;
  await Promise.all([
    document.fonts.load('128px "Bebas Neue"'),
    document.fonts.load('700 28px "Space Mono"'),
    document.fonts.load('600 40px "DM Sans"'),
  ].map((promise) => Promise.resolve(promise).catch(() => undefined)));
}

function fitTitle(ctx, text, maxWidth) {
  for (let size = 128; size >= 60; size -= 4) {
    ctx.font = `${size}px "Bebas Neue", sans-serif`;
    if (ctx.measureText(text).width <= maxWidth) return size;
  }
  return 60;
}

async function wrapSubtitle(ctx, text, maxWidth, maxLines) {
  const { values, budoux } = await phrasesFor(text);
  const lines = [];
  for (const phrase of values) {
    const current = lines.at(-1) || '';
    const next = joinStoryPhrases(current, phrase, budoux);
    if (ctx.measureText(next).width <= maxWidth || !current) {
      if (lines.length) lines[lines.length - 1] = next; else lines.push(next);
    } else {
      lines.push(String(phrase).trimStart());
    }
  }
  if (lines.length > maxLines) {
    lines.length = maxLines;
    let last = lines[maxLines - 1];
    while (ctx.measureText(`${last}…`).width > maxWidth && last) last = Array.from(last).slice(0, -1).join('');
    lines[maxLines - 1] = `${last}…`;
  }
  return lines;
}

export async function renderStoryCard(canvas, data, { background = 'hp', lang = 'ja' } = {}) {
  const width = 1080, height = 1920;
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  await waitForFonts();
  const [image, logo, grain] = await Promise.all([loadImage(data?.image), loadImage('/images/logo-wordmark.png'), loadImage('/images/bg-grain.webp')]);
  const hasImage = Boolean(image);

  if (background === 'blur' && hasImage) {
    ctx.save(); ctx.filter = 'blur(70px) saturate(1.3)'; cover(ctx, image, -200, -200, width + 400, height + 400); ctx.restore();
    ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(0, 0, width, height);
  } else {
    drawHpTexture(ctx, grain, 0, 0, width, height, background === 'hpglow');
  }

  const cardWidth = 840, imageHeight = 840, x = (width - cardWidth) / 2;
  const title = splitStoryTitle(data?.title);
  const subtitle = title.sub || String(data?.excerpt || '').trim();
  ctx.font = '128px "Bebas Neue", sans-serif';
  const titleSize = fitTitle(ctx, title.main.toUpperCase(), cardWidth - 112);
  ctx.font = `600 40px "DM Sans", ${JP_FONT}`;
  const subtitleLines = await wrapSubtitle(ctx, subtitle, cardWidth - 112, 3);
  const panelHeight = 56 + 34 + 28 + titleSize * .95 + 24 + subtitleLines.length * 40 * 1.55 + 10 + 34 + 56;
  const cardHeight = imageHeight + panelHeight;
  const y = Math.round((height - cardHeight) / 2 - 150);

  ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 60; ctx.shadowOffsetY = 20;
  roundedRect(ctx, x, y, cardWidth, cardHeight, 36); ctx.fillStyle = '#0e0e0e'; ctx.fill(); ctx.restore();
  ctx.save(); roundedRect(ctx, x, y, cardWidth, cardHeight, 36); ctx.clip();
  if (image) cover(ctx, image, x, y, cardWidth, imageHeight); else { ctx.fillStyle = '#1a1a1a'; ctx.fillRect(x, y, cardWidth, imageHeight); }
  drawHpTexture(ctx, grain, x, y + imageHeight, cardWidth, cardHeight - imageHeight);
  ctx.restore();

  if (background !== 'blur') {
    ctx.save(); roundedRect(ctx, x, y, cardWidth, cardHeight, 36); ctx.strokeStyle = 'rgba(240,237,232,.16)'; ctx.lineWidth = 2; ctx.stroke(); ctx.restore();
  }

  let textY = y + imageHeight + 56 + 26;
  ctx.fillStyle = RED; ctx.font = '700 28px "Space Mono", monospace';
  const label = formatStoryLabel(data?.category, data?.date, cardWidth - 112, (value) => ctx.measureText(value).width);
  ctx.fillText(label, x + 56, textY);
  textY += 28 + titleSize * .85;
  ctx.fillStyle = '#fff'; ctx.font = `${titleSize}px "Bebas Neue", sans-serif`; ctx.fillText(title.main.toUpperCase(), x + 56, textY);
  textY += 24 + 40 * 1.1;
  ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.font = `600 40px "DM Sans", ${JP_FONT}`;
  subtitleLines.forEach((line, index) => ctx.fillText(line, x + 56, textY + index * 40 * 1.55));
  textY += subtitleLines.length * 40 * 1.55 + 10;
  if (logo) { const logoHeight = 34, logoWidth = logoHeight * logo.naturalWidth / logo.naturalHeight; ctx.drawImage(logo, x + 56, textY, logoWidth, logoHeight); }
  ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.font = '700 28px "Space Mono", monospace'; ctx.textAlign = 'center';
  const viaLabel = data?.kind && data.kind !== 'article'
    ? (lang === 'en' ? '↓ More via the link' : '↓ 詳しくはリンクから')
    : (lang === 'en' ? '↓ Read via the link' : '↓ 記事はリンクから');
  ctx.fillText(viaLabel, width / 2, y + cardHeight + 80); ctx.textAlign = 'left';
  return { canvas, imageLoaded: hasImage };
}

export async function renderFeedCard(canvas, data, { lang = 'ja' } = {}) {
  const width = 1080, height = 1350;
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d'); await waitForFonts();
  const [image, logo, grain] = await Promise.all([loadImage(data?.image), loadImage('/images/logo-wordmark.png'), loadImage('/images/bg-grain.webp')]);
  drawHpTexture(ctx, grain, 0, 0, width, height);
  const photoHeight = Math.round(height * .72);
  if (image) {
    const photo = document.createElement('canvas'); photo.width = width; photo.height = photoHeight;
    const photoCtx = photo.getContext('2d'); cover(photoCtx, image, 0, 0, width, photoHeight);
    photoCtx.globalCompositeOperation = 'destination-in';
    const mask = photoCtx.createLinearGradient(0, photoHeight * .42, 0, photoHeight);
    mask.addColorStop(0, 'rgba(0,0,0,1)'); mask.addColorStop(1, 'rgba(0,0,0,0)');
    photoCtx.fillStyle = mask; photoCtx.fillRect(0, 0, width, photoHeight); ctx.drawImage(photo, 0, 0);
  }
  const title = splitStoryTitle(data?.title), subtitle = title.sub || String(data?.excerpt || '').trim();
  const pad = 80; ctx.font = '1px x'; const titleSize = fitTitle(ctx, title.main.toUpperCase(), width - pad * 2);
  ctx.font = `600 44px "DM Sans", ${JP_FONT}`; const subtitleLines = await wrapSubtitle(ctx, subtitle, width - pad * 2, 3);
  const foot = height - 80; let textY = foot - 70 - subtitleLines.length * 44 * 1.55 - titleSize * .95 - 36;
  ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 18;
  ctx.fillStyle = RED; ctx.fillRect(pad, textY - 38, 64, 8);
  ctx.font = '700 30px "Space Mono", monospace'; ctx.fillText(`${String(data?.category || 'NEWS').toUpperCase()} · ${formatStoryDate(data?.date)}`, pad + 84, textY - 26);
  textY += titleSize * .88; ctx.fillStyle = '#fff'; ctx.font = `${titleSize}px "Bebas Neue", sans-serif`; ctx.fillText(title.main.toUpperCase(), pad, textY);
  textY += 36 + 44; ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.font = `600 44px "DM Sans", ${JP_FONT}`;
  subtitleLines.forEach((line, index) => ctx.fillText(line, pad, textY + index * 44 * 1.55)); ctx.restore();
  ctx.fillStyle = 'rgba(240,237,232,.14)'; ctx.fillRect(pad, foot - 46, width - pad * 2, 2);
  if (logo) { const logoHeight = 32; ctx.drawImage(logo, pad, foot - 12, logoHeight * logo.naturalWidth / logo.naturalHeight, logoHeight); }
  ctx.fillStyle = 'rgba(255,255,255,.55)'; ctx.font = '700 24px "Space Mono", monospace'; ctx.textAlign = 'right'; ctx.fillText('techno-japan.media', width - pad, foot + 14); ctx.textAlign = 'left';
  return { canvas, imageLoaded: Boolean(image) };
}
