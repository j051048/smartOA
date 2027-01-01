<script setup lang="ts">
// 账号会话仅存在于进程内存，重新启动后需要登录。
</script>

<style>
page {
  --brand: #006d60;
  --ink: #1b3236;
  --muted: #607577;
  --line: #e6edeb;
  --mist: #e5f4ee;
  --wot-button-primary-bg: #006d60;
  --wot-button-primary-bg-active: #125348;
  --tap-time: 125ms;
  --panel-time: 180ms;
  --ease-out: cubic-bezier(.2, .8, .2, 1);
  --tap-scale: .975;
  background: #f4f7f6;
  font-variant-numeric: tabular-nums;
  color: var(--ink);
  font-family: "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 28rpx;
  line-height: 1.55;
}
input,textarea{font-variant-numeric:tabular-nums;caret-color:var(--brand)}
input:focus,textarea:focus{outline:2px solid #007a6c;outline-offset:2px}
view, navigator, button, text { box-sizing: border-box; }
button {
  padding: 0;
  margin: 0;
  color: inherit;
  font: inherit;
  line-height: inherit;
  background: transparent;
  text-align: inherit;
}
button::after { border: none; pointer-events: none; }
/* Native hover classes keep touch feedback on the view layer. Never scale an annotation or a whole list row. */
button, navigator { transition: opacity var(--tap-time) var(--ease-out); }
button[disabled] { opacity: .65; }
.pressed, .button-hover, .navigator-hover { opacity: .72; }
.primary, .tile, .wd-button {
  transition: transform var(--tap-time) var(--ease-out), opacity var(--tap-time) var(--ease-out);
}
.primary.pressed, .primary.button-hover, .tile.pressed, .wd-button--active { transform: scale(var(--tap-scale)); }
.primary[disabled] { transform: none; }
.busy-ring {
  display: inline-block; vertical-align: middle; width: 1em; height: 1em; margin-right: .5em;
  border-radius: 50%; border: 3rpx solid currentColor; border-right-color: transparent;
  animation: campus-turn .82s linear infinite;
}
@keyframes campus-turn { to { transform: rotate(360deg); } }
@keyframes campus-reveal { from { opacity: 0; } to { opacity: 1; } }
.preview-surface { animation: campus-reveal var(--panel-time) var(--ease-out); }
@media (prefers-reduced-motion: reduce) {
  page { --tap-time: 0ms; --panel-time: 0ms; --tap-scale: 1; }
  .preview-surface, .busy-ring, .wd-loading__spinner { animation: none !important; }
}
/* #ifdef H5 */
body::after { animation: none !important; display: none !important; }
uni-button, uni-navigator { touch-action: manipulation; }
uni-button:active:not([disabled]), uni-navigator:active { opacity: .72; }
uni-button[disabled] { cursor: not-allowed; }
uni-button:focus-visible, uni-navigator:focus-visible, .preview-surface a:focus-visible {
  outline: 2px solid var(--brand); outline-offset: 2px;
}
uni-button::after { pointer-events: none; }
@media (prefers-reduced-motion: reduce) {
  .uni-page-refresh__spinner, .uni-page-refresh__path { animation: none !important; }
  .uni-page-refresh--refreshing .uni-page-refresh__path { stroke: var(--brand); stroke-dasharray: 89, 200; }
}
@media (min-width: 501px) {
  html, body { background: #e6edeb; }
  uni-app { margin: 0 auto; max-width: 440px; background: #f4f7f6; box-shadow: 0 0 42px rgba(15, 58, 70, .08); }
  uni-page-wrapper, uni-page-refresh, .uni-page-head, uni-tabbar .uni-tabbar, uni-page { max-width: 440px; margin: 0 auto; left: 0; right: 0; }
}
/* #endif */
.sheet { padding: 26rpx 24rpx calc(48rpx + env(safe-area-inset-bottom)); }
.card { padding: 28rpx; background: #fff; border: 1px solid var(--line); border-radius: 28rpx; box-shadow: 0 3rpx 8rpx #1e453005; }
.card + .card { margin-top: 22rpx; }
.row { display: flex; align-items: center; }
.between { display: flex; align-items: center; justify-content: space-between; }
.heading { font-size: 31rpx; line-height: 1.45; font-weight: 650; }
.hint { font-size: 26rpx; line-height: 1.65; color: var(--muted); }
.link { color: var(--brand); font-size: 28rpx; font-weight: 600; }
.error { color: #ad412a; font-size: 26rpx; margin-top: 20rpx; }
.chevron { width: 14rpx; height: 14rpx; border: solid currentColor; border-width: 3rpx 3rpx 0 0; transform: rotate(45deg); }
.dot { width: 14rpx; height: 14rpx; border-radius: 50%; background: #a5b6b9; margin-right: 12rpx; }
.online { background: #009981; }
.field { display: block; margin-top: 30rpx; font-size: 28rpx; font-weight: 600; }
.field input, .field textarea {
  box-sizing: border-box; background: #f5f8f8; margin-top: 14rpx; border: 1px solid var(--line);
  width: 100%; padding: 18rpx 22rpx; font-size: 30rpx; font-weight: 400; border-radius: 14rpx;
}
.field input { height: 90rpx; }
.field textarea { height: 196rpx; line-height: 1.6; }
/* #ifdef MP-WEIXIN */
input:focus, textarea:focus { border-color: var(--brand); box-shadow: 0 0 0 4rpx var(--mist); }
/* #endif */
/* #ifdef H5 */
uni-input:focus-within, uni-textarea:focus-within, .search:focus-within {
  border-color: var(--brand); box-shadow: 0 0 0 1px var(--brand), 0 0 0 4px var(--mist);
}
.search uni-input:focus-within { box-shadow: none; }
/* #endif */
.actions { margin-top: 34rpx; }
.notice { margin-top: 20rpx; font-size: 26rpx; padding: 20rpx; background: #eaf6f1; border-radius: 14rpx; overflow-wrap: anywhere; }
.warning { background: #fff2df; color: #804918; }
.empty { text-align: center; padding: 70rpx 20rpx; }
.empty .hint { margin-top: 14rpx; }
.state { color: #156077; background: #e8f4f8; font-size: 24rpx; padding: 6rpx 16rpx; border-radius: 12rpx; flex-shrink: 0; }
.state.rejected { color: #954521; background: #fff0df; }
.state.archived { color: var(--brand); background: var(--mist); }
.address { font-size: 25rpx; color: var(--muted); overflow-wrap: anywhere; }
.wrap { overflow-wrap: anywhere; white-space: pre-wrap; }
</style>
