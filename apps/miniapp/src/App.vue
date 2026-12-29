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
  background: #f4f7f6;
  font-variant-numeric: tabular-nums;
  color: var(--ink);
  font-family: "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 28rpx;
  line-height: 1.55;
}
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
/* #ifdef H5 */
body::after { animation: none !important; display: none !important; }
uni-button::after { pointer-events: none; }
@media (min-width: 501px) {
  html, body { background: #e6edeb; }
  uni-app { margin: 0 auto; max-width: 440px; background: #f4f7f6; box-shadow: 0 0 42px rgba(15, 58, 70, .08); }
  uni-page-wrapper, .uni-page-head, uni-tabbar .uni-tabbar, uni-page { max-width: 440px; margin: 0 auto; left: 0; right: 0; }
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
.pressed { opacity: .72; }
.field { display: block; margin-top: 30rpx; font-size: 28rpx; font-weight: 600; }
.field input, .field textarea {
  box-sizing: border-box; background: #f5f8f8; margin-top: 14rpx; border: 1px solid var(--line);
  width: 100%; padding: 18rpx 22rpx; font-size: 30rpx; font-weight: 400; border-radius: 14rpx;
}
.field input { height: 90rpx; }
.field textarea { height: 196rpx; line-height: 1.6; }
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
