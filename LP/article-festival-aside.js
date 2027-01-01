const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function fmtMetaDateJa(start, end) {
  if (!ISO_DAY.test(String(start || ''))) return '';
  const [sy, sm, sd] = String(start).split('-').map(Number);
  if (!ISO_DAY.test(String(end || '')) || end === start) return `${sy}年${sm}月${sd}日`;
  const [ey, em, ed] = String(end).split('-').map(Number);
  if (sy === ey && sm === em) return `${sy}年${sm}月${sd}日〜${ed}日`;
  if (sy === ey) return `${sy}年${sm}月${sd}日〜${em}月${ed}日`;
  return `${sy}年${sm}月${sd}日〜${ey}年${em}月${ed}日`;
}

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

export function articleFestivalNextHtml(href, date, mobile = false) {
  return `<a class="${mobile ? 'article-festival-mobile-next' : 'article-overview-next'}" href="${escapeHtml(href)}"><span class="mono red">Next</span><span>${escapeHtml(date)}</span><span class="article-next-arrow" aria-hidden="true">→</span></a>`;
}

export function articleFestivalAsideHtml({ related, name, href, imageHtml, date, place, status, nextDate, festivalHeading = 'Festival' }) {
  const url = escapeHtml(href);
  const title = escapeHtml(name);
  const arrow = '<span class="mono article-festival-arrow" aria-hidden="true">→</span>';
  if (related) {
    return `<section class="article-related-fest">
    <h2 class="mono red">Related festival</h2>
    <a class="article-related-fest-card" href="${url}">
      ${imageHtml}
      <span class="article-related-fest-copy"><span class="disp">${title}</span>${date ? `<span>${escapeHtml(date)}</span>` : ''}${place ? `<span class="article-related-fest-place">${escapeHtml(place)}</span>` : ''}</span>
      ${arrow}
    </a>
  </section>`;
  }
  return `<section class="article-festival">
    <div class="article-festival-desktop">
      <h2 class="mono red">${festivalHeading}</h2>
      <a class="article-festival-name disp" href="${url}">${title}</a>
      <a class="article-festival-details mono" href="${url}">Festival details →</a>
    </div>
    <a class="article-festival-mobile" href="${url}">
      <span class="article-festival-thumb">${imageHtml}</span>
      <span class="article-festival-copy"><span class="mono red">${escapeHtml(date)} · ${escapeHtml(status)}</span><span class="disp">${title}</span><span class="mono">${escapeHtml(place)}</span></span>
      ${arrow}
    </a>${nextDate ? `\n    ${articleFestivalNextHtml(href, nextDate, true)}` : ''}
  </section>`;
}

export function articleFestivalOverviewHtml({ date, venue, lineup, genre, sound, status, nextHtml = '', editionId, heading = 'Overview' }) {
  const statusHtml = status && status.toLowerCase() !== 'announced'
    ? `<div class="article-overview-row is-status"><dt>STATUS</dt><dd>${escapeHtml(status)}</dd></div>`
    : '';
  const optionalRows = [
    lineup ? `<div class="article-overview-row"><dt>ARTISTS</dt><dd class="article-overview-artists">${lineup}</dd></div>` : '',
    genre ? `<div class="article-overview-row"><dt>GENRE</dt><dd>${escapeHtml(genre)}</dd></div>` : '',
    sound ? `<div class="article-overview-row"><dt>SOUND</dt><dd>${escapeHtml(sound)}</dd></div>` : '',
    statusHtml,
  ].filter(Boolean).join('\n    ');
  return `<section class="article-overview">
  <h2 class="mono red">${heading}</h2>
  <dl>
    <div class="article-overview-row"><dt>DATE</dt><dd>${escapeHtml(date || '—')}</dd></div>
    <div class="article-overview-row"><dt>VENUE</dt><dd>${escapeHtml(venue || '—')}</dd></div>
${optionalRows ? `    ${optionalRows}\n` : ''}  </dl>
${nextHtml}  <p class="article-overview-source mono">From festivals DB · ${escapeHtml(editionId)}</p>
</section>`;
}
