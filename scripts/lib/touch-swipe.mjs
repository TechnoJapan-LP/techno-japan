/**
 * 指で横に送る操作を、実際のタッチ（触る→動かす→離す）として Chrome に送る。
 * Input.synthesizeScrollGesture は Chrome 159（Linux）で「触る→離す」だけになり、
 * 動きが1つも届かないため使わない（2027-01-02 にイベントを数えて確認）。
 * send は (method, params) => Promise。
 */
export async function swipeX(send, { x, y, distance, steps = 12 }) {
  const touch = (type, touchPoints) => send('Input.dispatchTouchEvent', { type, touchPoints });
  await touch('touchStart', [{ x, y }]);
  for (let step = 1; step <= steps; step += 1) {
    await touch('touchMove', [{ x: Math.round(x + (distance * step) / steps), y }]);
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
  await touch('touchEnd', []);
  // 画面側の送りが scrollLeft に反映されるまで少し待つ。
  await new Promise((resolve) => setTimeout(resolve, 200));
}
