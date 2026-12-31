WITH updates AS (
  SELECT festival_id, julianday(updated_at) AS updated FROM festivals
  UNION ALL
  SELECT festival_id, julianday(updated_at) FROM editions
), changes AS (
  SELECT festival_id, MAX(updated) AS changed_at
  FROM updates
  GROUP BY festival_id
)
SELECT f.festival_id
FROM festivals AS f
JOIN changes AS c ON c.festival_id = f.festival_id
LEFT JOIN festival_images AS i ON i.festival_id = f.festival_id
WHERE c.changed_at BETWEEN julianday('now', '-3 days') AND julianday('now')
  AND (
    julianday(i.fetched_at) IS NULL
    /* 公開 API の写しは最大6時間、応答キャッシュは最大1時間古い。 */
    OR julianday(i.fetched_at) < julianday(c.changed_at, '+8 hours')
  )
