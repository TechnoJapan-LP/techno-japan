import { parsePublishAt } from '../article-visibility.mjs';

/* 予約公開した記事は publishAt（日本時間）が実際の公開日時。CMS の date は
   原稿を作った日のままになっていることがあり、2026-12 の5本でページの公開日が
   実際より1〜2日早く出ていた（RSS と sitemap-news は publishAt を使うので食い違っていた）。
   読み込み直後に date を publishAt の暦日へそろえ、時刻を publishedAt / publishedTime に持たせる。
   publishAt の無い記事は時刻が分からないので、推定の時刻は付けない。 */
export function withPublishedTime(article) {
  const publishAt = parsePublishAt(article?.publishAt);
  if (!publishAt) return article;
  const jst = new Date(publishAt.getTime() + 9 * 60 * 60 * 1000).toISOString();
  const date = jst.slice(0, 10);
  // 日付だけの publishAt は時刻が分からない。0:00 を公開時刻として出さない。
  const hasTime = /T\d{2}:\d{2}/.test(String(article.publishAt));
  const next = hasTime
    ? { ...article, date, publishedAt: `${date}T${jst.slice(11, 19)}+09:00`, publishedTime: jst.slice(11, 16) }
    : { ...article, date };
  // 公開より前の「更新日」は更新ではない（下書き中の保存）。出さない。
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(next.updatedAt || '')) && String(next.updatedAt) <= date) delete next.updatedAt;
  return next;
}
