// Google アナリティクス（2026-12-08）
//
// 計測の番号はここ1か所にだけ書く。公開ページ（index.html・thanks.html）がこのファイルを読む。管理画面は数えない
//   ・G- で始まる番号（GA4 の測定 ID）→ GA4 のタグを読む
//   ・GTM- で始まる番号（タグマネージャー）→ タグマネージャーを読む
//   ・空のあいだは何も読まない（計測しない）
// 番号を変えたら tools/deploy-rc.sh で本番へ上げる。形が正しいかは tools/check-live.mjs が見る
window.AIRLOG_GA_ID = 'GTM-KVSF8VL9';

(function () {
  var id = String(window.AIRLOG_GA_ID || '').trim();
  if (!id) return;
  var s = document.createElement('script');
  s.async = true;
  if (/^G-[A-Z0-9]+$/.test(id)) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    window.gtag('config', id);
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(id);
  } else if (/^GTM-[A-Z0-9]+$/.test(id)) {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });
    s.src = 'https://www.googletagmanager.com/gtm.js?id=' + encodeURIComponent(id);
  } else {
    // 形の違う番号は読まない（黙って計測が止まらないよう、画面の裏に印を出す）
    if (window.console) console.warn('ga.js：計測の番号の形が違うので読みません：' + id);
    return;
  }
  document.head.appendChild(s);
})();
