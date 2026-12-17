// 本番（https://rc-group.co.jp/airlog/）が「つながっているはずのもの全部」とつながっているかを確かめる
//
// 使い方：
//   node tools/check-live.mjs            … 本番を確かめる（tools/deploy-rc.sh が上げたあとに必ず動かす）
//   node tools/check-live.mjs --local    … 手元の admin.html を確かめる（本番の代わりに。上げる前の点検用）
//
// 結果は tools/.check-live.json に残す（いつ・どちらを・何が OK／NG だったか。git には入れない）
// 叩くのは十数回だけ（1回10秒ほど）。記事を1本ずつ叩くことはしない（axis のフォームだけは種類ごとに1回ずつ聞く・2026-12-14）
//
// なぜあるか（2026-11-13）：
//   1か所の決まりを変えたのに、それに頼っているほかの場所を確かめず、同じ形の不具合を何度も出した。
//     ・Firestore のルールを変えた（10/30）→ 管理画面がログイン前に読みに行って一覧が空（11/13）
//     ・APIキーの許可サイトをかけ直した → 本番のアドレスが入っておらずログインできない（11/13）
//     ・「読めなかった」を「0件」として先へ進む作り → 記事がありません／食い違い0 と嘘を出す
//   ここは不具合の名前ではなく「つながり」を1つずつ叩く。1つでも合わなければ失敗で終わる（exit 1）
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const LIVE = 'https://rc-group.co.jp/airlog/';
const LIVE_HOST = 'rc-group.co.jp';
const PROJECT = 'air-log-db';
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const LOCAL = process.argv.includes('--local');
const RESULT_FILE = path.join(ROOT, 'tools/.check-live.json');

const results = [];
const ok = (name, pass, detail) => { results.push({ name, pass: !!pass, detail }); };
const text = async (url, opt) => { const r = await fetch(url, opt); return { status: r.status, body: await r.text() }; };
const PUBLIC_ONLY = { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'public' } } };

// ---- 管理画面の中身（本番 or 手元） ----
const admin = LOCAL ? fs.readFileSync(path.join(ROOT, 'admin.html'), 'utf8') : (await text(LIVE + 'admin.html?check=' + Date.now())).body;
const key = (admin.match(/apiKey:\s*"([^"]+)"/) || [])[1];
ok('管理画面に Firebase の設定がある', !!key, 'apiKey が見つからない');

// 1. APIキーの許可サイト：本番のアドレスから Google のログインの口が通ること／関係ないサイトは通らないこと
if (key) {
  const idt = ref => text(`https://identitytoolkit.googleapis.com/v1/projects?key=${key}`, { headers: { Referer: ref } });
  const live = await idt(LIVE + 'admin.html');
  ok('APIキー：本番のアドレスからログインの口が通る', live.status === 200, `HTTP ${live.status}（403 なら Cloud Console の認証情報 → Browser key → ウェブサイトの制限に https://${LIVE_HOST}/* を足す）`);
  const domains = live.status === 200 ? (JSON.parse(live.body).authorizedDomains || []) : [];
  ok('Firebase のログイン：承認済みドメインに本番がある', domains.includes(LIVE_HOST), `承認済み：${domains.join(', ') || '（読めなかった）'}`);
  const authDomain = (admin.match(/authDomain:\s*"([^"]+)"/) || [])[1];
  const mid = await idt(`https://${authDomain}/`);
  ok('APIキー：ログインの中継ページ（authDomain）から通る', mid.status === 200, `${authDomain} → HTTP ${mid.status}`);
  const other = await idt('https://example.com/');
  ok('APIキー：関係ないサイトからは通らない（制限が効いている）', other.status === 403, `example.com → HTTP ${other.status}`);
}

// 2. Firestore のルールと、それに頼っている読み方
const post = (url, body) => text(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const all = await text(`${FS}/posts?pageSize=1`);
ok('Firestore：ログインなしでは全件を読めない（非公開の記事を守る）', all.status === 403, `HTTP ${all.status}`);
const settings = await text(`${FS}/settings/authors`);
ok('Firestore：ログインなしでは設定を読めない', settings.status === 403, `HTTP ${settings.status}`);
const cnt = await post(`${FS}:runAggregationQuery`, { structuredAggregationQuery: { structuredQuery: { from: [{ collectionId: 'posts' }], where: PUBLIC_ONLY }, aggregations: [{ alias: 'n', count: {} }] } });
const publicCount = cnt.status === 200 ? Number(JSON.parse(cnt.body)[0]?.result?.aggregateFields?.n?.integerValue) : NaN;
ok('Firestore：公開の記事はログインなしで数えられる（公開ページが使う読み方）', Number.isFinite(publicCount) && publicCount > 0, `HTTP ${cnt.status}・公開 ${publicCount} 本`);

// 3. 管理画面の作り：ログイン前は読めない前提で作ってあるか（読めなかったを 0件 にしない）
const has = (name, re, why) => ok(name, re.test(admin), why);
has('管理画面：ログインできた時点で記事一覧を読み直す', /airlogLoadAuthors\s*=\s*async function\s*\(\)\s*\{[^}]*renderGrid\(\)/, 'ログインの直後に一覧が空になる（ページを開いた時点ではログイン前で読めない）');
has('管理画面：記事を読めなかったら「記事がありません」と出さない', /if \(loadDataError\) \{[\s\S]{0,300}読み込めませんでした/, '読めなかったのに 0件 と出る');
has('管理画面：複製ボタンが複製元の id（copiedFrom）を持たせて保存する', /p-card__btn--copy[\s\S]{0,200}duplicatePost/.test(admin) ? /copiedFrom: post\.copiedFrom \|\| post\.id/ : /$^/, '複製した記事が公開ページで元と違う見え方になる（表紙・目次の位置・人材ニュース）');
// 2026-11-17 宮村さん「保存押して初めて複製されて、複製されたものにはコピーが先頭につくように」：窓は保存する／保存せずに終わるの2択・題の先頭に【コピー】・非公開
ok('管理画面：複製は窓で「保存する／保存せずに終わる」の2択、保存した記事は題の先頭に【コピー】・非公開', /id="btnCopyCancel">保存せずに終わる</.test(admin) && /id="btnCopyConfirm">保存する</.test(admin) && /title: COPY_MARK \+ \(post\.title/.test(admin) && /const COPY_MARK = '【コピー】'/.test(admin) && /status: 'private',\s*date: now/.test(admin) && !/'（コピー）'/.test(admin), '複製の窓のボタンか、増えた記事の題・公開設定が決めと違う');
has('管理画面：作成者の一覧を読めなかったら保存しない', /if \(authorsLoadError\) throw/, '読めていない空の一覧で上書きして、登録済みの作成者を消す');
// ばらつき：記事を読む loadData() を呼ぶ場所は、どこも「読めなかった」を見ていること（描く・保存・編集・削除）
const calls = [...admin.matchAll(/await loadData\(\);([\s\S]{0,260})/g)];
const blind = calls.filter(m => !/loadDataError/.test(m[1])).length;
ok('管理画面：記事を読む場所は全部「読めなかった」を見ている', calls.length > 0 && blind === 0, `読む場所 ${calls.length} か所のうち、見ていない ${blind} か所`);

// 4. 本番のファイルどうしの食い違い（本番を見るときだけ）
if (!LOCAL) {
  const top = await text(LIVE);
  ok('本番：トップが開く', top.status === 200, `HTTP ${top.status}`);
  ok('公開ページ：目録を読めなかったら「記事が無いサイト」に見せない', /indexLoadError = e;/.test(top.body) && /if \(indexLoadError && [\s\S]{0,400}LOAD_FAILED_HTML/.test(top.body), '読めなかったのに No Article・空の一覧が出る');
  ok('公開ページ：記事・一覧ごとにタブ名と説明文を入れる（検索結果の見出しがサイト名だけにならない）', /setPageMeta\(\(post\.title/.test(top.body) && /setPageMeta\(tabName \+/.test(top.body), '記事ページのタブ名がどれもサイト名のままになる');
  ok('公開ページ：見え方（表紙・目次・人材ニュース）を複製元の id で決める', (top.body.match(/lookId\(post(, id)?\)\.startsWith\('kuma-/g) || []).length === 3 && !/String\(post\.id \|\| (id|'')\)\.startsWith\('kuma-/.test(top.body) && /'endDate', 'copiedFrom'\]/.test(top.body), '管理画面で複製した記事が、元の記事と違う見え方になる');
  const rc = await text(LIVE + '.firebaserc');
  ok('本番：設定ファイル（.firebaserc）を外に出していない', rc.status === 404 || rc.status === 403, `HTTP ${rc.status}`);
  // カードの題は、どれも記事へのリンクの形（a タグ）になっていること。押すと動く仕掛けだけだと Google が記事を辿れない
  const cardTitles = [...top.body.matchAll(/<h3 class="p-card__title">(.{0,24})/g)];
  const cardLinked = cardTitles.filter(m => m[1].startsWith('<a href="?id=')).length;
  ok('公開ページ：カードの題が記事へのリンクの形になっている（Google が辿れる）', cardTitles.length > 0 && cardLinked === cardTitles.length, `カードの題 ${cardTitles.length} か所のうち、リンクの形 ${cardLinked} か所`);
  ok('公開ページ：一覧のタブ名で「一覧」が重ならない', /\/一覧\$\/\.test\(info\.title\)/.test(top.body) && !/setPageMeta\(info\.title \+ 'の記事一覧/.test(top.body), '題が「一覧」で終わる一覧（最新記事一覧）のタブ名が「一覧の記事一覧」になる');
  // トップの説明文（検索結果で見出しの下に出る文）。文言は固定しない：ある・空でない・長すぎない、だけを見る
  const topDesc = (top.body.match(/<meta name="description" content="([^"]*)">/) || [])[1];
  ok('本番：トップに説明文がある（空でなく120字以内）', !!topDesc && topDesc.trim().length >= 30 && topDesc.length <= 120, topDesc === undefined ? '説明文の行が無い' : `${topDesc.length} 字`);
  ok('本番：トップに検索よけ（noindex）が無い', !/<meta name="robots"/i.test(top.body), 'noindex が入っていると検索に出ない');
  const idx = await text(LIVE + 'data/index.json?check=' + Date.now());
  const index = idx.status === 200 ? JSON.parse(idx.body) : [];
  ok('本番：記事の目録が読める', index.length > 0, `HTTP ${idx.status}・${index.length} 本`);
  // サイトマップ：sitemap.xml は sitemap.php がその場で Firestore から作る（2026-11-17）。予備（deploy-rc.sh が上げたもの）は ?static=1 で見る
  const smIdsOf = body => {
    const locs = [...body.matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1].replace(/&amp;/g, '&'));
    return { locs, ids: new Set(locs.filter(l => l.includes('?id=')).map(l => decodeURIComponent(l.split('?id=')[1]))) };
  };
  // 期間の指定が無いのにサイトマップに無いもの・相手に無いのにサイトマップにあるものを数える（公開日がまだ・掲載終了の記事は載らなくてよい）
  const diff = (sm, posts) => {
    const all = new Set(posts.map(p => p.id));
    return { extra: [...sm.ids].filter(i => !all.has(i)), missing: posts.filter(p => !sm.ids.has(p.id) && !p.startDate && !p.endDate).map(p => p.id) };
  };
  const smRes = await fetch(LIVE + 'sitemap.xml?check=' + Date.now());
  const smSource = smRes.headers.get('x-sitemap-source') || '';
  const sm = smIdsOf(await smRes.text());
  ok('本番：サイトマップが読める', smRes.status === 200 && sm.locs.length > 0, `HTTP ${smRes.status}・${sm.locs.length} 件`);
  ok('本番：サイトマップを Firestore からその場で作っている（sitemap.php）', /^(live|cache)$/.test(smSource), `X-Sitemap-Source: ${smSource || '（無し）'}。static なら Firestore を読めず予備を返している／無しなら .htaccess の振り分けが効いていない`);
  const pq = await post(`${FS}:runQuery`, { structuredQuery: { from: [{ collectionId: 'posts' }], where: PUBLIC_ONLY, select: { fields: [{ fieldPath: 'startDate' }, { fieldPath: 'endDate' }] } } });
  const fsPosts = pq.status === 200 ? JSON.parse(pq.body).filter(r => r.document).map(r => ({ id: r.document.name.split('/').pop(), startDate: r.document.fields?.startDate?.stringValue || r.document.fields?.startDate?.timestampValue, endDate: r.document.fields?.endDate?.stringValue || r.document.fields?.endDate?.timestampValue })) : [];
  const d1 = diff(sm, fsPosts);
  // cache は最大10分前のもの。その間に足した・消した記事のぶんはずれてよいので、live のときだけ食い違いを NG にする
  ok('本番：サイトマップと Firestore の公開記事が食い違わない', fsPosts.length > 0 && (smSource !== 'live' || (d1.extra.length === 0 && d1.missing.length === 0)), `Firestore 公開 ${fsPosts.length} 本・載っているのに公開に無い ${d1.extra.length}・期間の指定が無いのに載っていない ${d1.missing.length}（${smSource}）`);
  const smPublic = Number(smRes.headers.get('x-sitemap-public'));
  ok('本番：サイトマップの印（X-Sitemap-Public）が Firestore の公開の数と合う（見張り tools/watch-sitemap.mjs が頼っている）', fsPosts.length > 0 && (smSource !== 'live' || smPublic === fsPosts.length) && Number.isFinite(smPublic), `X-Sitemap-Public: ${smRes.headers.get('x-sitemap-public') ?? '（無し）'}・Firestore 公開 ${fsPosts.length} 本（${smSource}）`);
  const st = await text(LIVE + 'sitemap.xml?static=1&check=' + Date.now());
  const sms = smIdsOf(st.body);
  const d2 = diff(sms, index);
  ok('本番：予備のサイトマップ（?static=1）が読めて目録と食い違わない', st.status === 200 && sms.locs.length > 0 && d2.extra.length === 0 && d2.missing.length === 0, `HTTP ${st.status}・${sms.locs.length} 件・目録に無いのに載っている ${d2.extra.length}・期間の指定が無いのに載っていない ${d2.missing.length}`);
  // html を上げ直したらすぐ新しい版が出ること（.htaccess の Cache-Control: no-cache。無いと古い版が控えから出続ける）
  for (const f of ['', 'admin.html', 'thanks.html']) {
    const cc = (await fetch(LIVE + f, { method: 'HEAD' })).headers.get('cache-control') || '';
    ok(`本番：${f || 'トップ'} は控えを使う前にサーバーへ聞く`, /no-cache/.test(cc), `Cache-Control: ${cc || '（無し）'}。上げ直しても古い版が出続ける`);
  }
  // キーワードを探す（2026-11-25）：seo.php が Google の検索候補とニュースを読めているか。読めないと管理画面の欄が「探せませんでした」になる
  const seo = await text(LIVE + 'seo.php?q=' + encodeURIComponent('採用') + '&fresh=1');
  let seoJ = null; try { seoJ = JSON.parse(seo.body); } catch (e) {}
  ok('本番：キーワードを探す（seo.php）が Google の検索候補とニュースを返す', seo.status === 200 && seoJ && Array.isArray(seoJ.phrases) && seoJ.phrases.length > 0 && Array.isArray(seoJ.articles) && seoJ.articles.length > 0 && seoJ.errors.length === 0,
     seoJ ? `HTTP ${seo.status}・候補 ${seoJ.phrases ? seoJ.phrases.length : '-'}・ニュース ${seoJ.articles ? seoJ.articles.length : '-'}・読めなかったもの ${JSON.stringify(seoJ.errors || seoJ.error)}` : `HTTP ${seo.status}・JSON でない（PHP が動いていない？）`);
  const thanks = await text(LIVE + 'thanks.html');
  ok('本番：管理画面・サンクスページは検索よけのまま', /<meta name="robots"[^>]*noindex/i.test(admin) && /<meta name="robots"[^>]*noindex/i.test(thanks.body), 'noindex が外れている');
}

// 管理画面の「キーワードを探す」（2026-11-25）：欄があり、seo.php を読み、言葉を決まった言葉で埋めない（Streamlit 版の「単語14」を持ち込まない）
ok('管理画面：キーワードを探すの欄があり seo.php を読む', /id="seoQuery"/.test(admin) && /fetch\('seo\.php\?q='/.test(admin) && /airlogPostsForSeo = loadDataError \? null/.test(admin), '欄・seo.php の呼び出し・記事を読めなかったら似た記事を数えない、のどれかが無い');
if (LOCAL) {
  const seoSrc = fs.readFileSync(path.join(ROOT, 'seo.php'), 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');   // 説明書きの行は見ない
  ok('seo.php：足りない分を決まった言葉で埋めない', !/単語|backup_pool|huge_fallback/.test(seoSrc), '決まった言葉で埋める処理が入っている');
}

// Google アナリティクス（2026-12-08）：公開の2枚が ga.js を読み、管理画面は読まない。番号は空か G-／GTM- の形だけ
{
  const read = async f => LOCAL ? fs.readFileSync(path.join(ROOT, f), 'utf8') : (await text(LIVE + f + '?check=' + Date.now())).body;
  const [top, thx, ga] = [await read('index.html'), await read('thanks.html'), await read('ga.js')];
  ok('アナリティクス：トップ・サンクスページが ga.js を読み、管理画面は読まない', /<script src="ga\.js"><\/script>/.test(top) && /<script src="ga\.js"><\/script>/.test(thx) && !/ga\.js/.test(admin), 'どれかの読み込みが無い・管理画面が読んでいる');
  const gaId = (ga.match(/window\.AIRLOG_GA_ID\s*=\s*'([^']*)'/) || [])[1];
  ok('アナリティクス：ga.js の番号が空か G-／GTM- の形', gaId !== undefined && /^(|G-[A-Z0-9]+|GTM-[A-Z0-9]+)$/.test(gaId.trim()), `番号：${gaId === undefined ? '（ga.js が読めない・書き方が違う）' : gaId}`);
  console.log(`アナリティクスの番号：${gaId ? gaId : '空（計測していない）'}`);
}

// 日付は公開日（2026-12-17 宮村さん「公開日にそろえる」）：「更新日」と書いて作った日を出していた（ラベルと中身の食い違い）。
// ばらつき：日付を出す場所・並べる場所を数え、全部が公開日（pubLabel／pubWhen）を通っているかを見る
{
  const top = LOCAL ? fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8') : (await text(LIVE + '?check=' + Date.now())).body;
  const shown = (top.match(/\$\{(?:post|p)\.displayDate/g) || []).length;
  const labels = (top.match(/公開日(?:<\/span>|&nbsp;:&nbsp;| )\$\{pubLabel\((?:post|p)\)\}/g) || []).length;
  ok('公開ページ：日付は全部「公開日」で、公開日（pubLabel）を出す', !/更新日/.test(top) && shown === 0 && labels === 4, `「更新日」${/更新日/.test(top) ? 'が残っている' : '無し'}・作った日を直接出す場所 ${shown}・公開日を出す場所 ${labels}（4のはず：カード2・関連記事・記事ページ）`);
  ok('公開ページ：並び（新しい順）は公開日（pubWhen）で決める', /function pubWhen\(post\)/.test(top) && !/new Date\(b\.date \|\| 0\) - new Date\(a\.date/.test(top), '並びが作った日（date）のまま');
  ok('管理画面：初めて公開にした保存で公開日を記録し、複製は持ち越さない', /const dates = publishDates\(existing, statusVal, startWhen, now\);/.test(admin) && /\.\.\.dates,/.test(admin) && /delete copy\.publishedAt;/.test(admin) && !/date: originalDate/.test(admin), '保存で作った日を引き継いだまま／複製が元の公開日を持ち越す');
  ok('管理画面：フォームで保存しても、フォームで扱わない項目（作業表のメモ・移行元）を消さない', /const postData = \{\s*(\/\/[^\n]*\n\s*)*\.\.\.\(existing \|\| \{\}\),/.test(admin) && /existing = currentData\.find\(p => p\.id === inputs\.id\.value\) \|\| null;/.test(admin), '記事を丸ごと置き換えて、作業表の修正1・修正2のメモと「済」・移行元の記録が消える');
  ok('管理画面：日付のラベルに「更新:」で作った日を出さない', !/更新: ' \+ \(?p(ost)?\.displayDate|更新: \$\{post\.displayDate\}/.test(admin), '「更新:」のまま作った日を出す場所が残っている');
}

// フォームの貼り替え（2026-12-14 BowNow → axis。担当者の「フォーム貼り替え表」）
//   ・問い合わせの窓は axis（BowNow のフォームが残っていない）
//   ・ばらつき：公開記事の本文にある BowNow のフォームのうち、axis の対応表（AIRLOG_AXIS_FORMS）に無いもの＝BowNow のまま出ている記事を数える
//   ・本文に axis の埋め込みコードを直接貼った記事でも枠を描く処理がある（今後の資料DLの記事はこの形で足す・担当者の返事）
//   ・使う axis のフォーム（窓・対応表・本文に直接貼った枠）が axis で公開中（止まっている・消えていると、記事や窓にフォームが出ない）
// LONG-RUN-OK：axis は種類ごとに1回（2026-12-14 で39個・同時に聞いて0.2秒ほど）。結果はほかの項目と同じく ok() に入り、最後に tools/.check-live.json へ書き出す（RESULT_FILE）。
//   点検は上げるたびに今の状態を見るためのものなので、前回の結果は使い回さない
{
  const read = async f => LOCAL ? fs.readFileSync(path.join(ROOT, f), 'utf8') : (await text(LIVE + f + '?check=' + Date.now())).body;
  const top = await read('index.html');
  const modal = (top.split('class="c-contact-modal__form">')[1] || '').slice(0, 400);
  const modalId = (modal.match(/data-axis-contact="([a-z0-9]+)"/) || [])[1];
  ok('フォーム：問い合わせの窓が axis（BowNow のフォームが残っていない）', !!modalId && /<script src="https:\/\/axis\.rc-group\.co\.jp\/contact\.js" async><\/script>/.test(modal) && !/_bownow_cs_sid_/.test(modal), `窓の axis ID：${modalId || '（無し）'}・BowNow：${/_bownow_cs_sid_/.test(modal) ? '残っている' : '無し'}`);
  const axisMap = Object.fromEntries([...((top.match(/const AIRLOG_AXIS_FORMS = \{([\s\S]*?)\};/) || [])[1] || '').matchAll(/(sid_[0-9a-f]{20}): '([a-z0-9]+)'/g)].map(m => [m[1], m[2]]));
  ok('フォーム：本文の BowNow を axis の枠に置き換え、本文に直接貼った axis の枠も描く', Object.keys(axisMap).length > 0 && /const axisId = AIRLOG_AXIS_FORMS\[from\];/.test(top) && /if \(container\.querySelector\('\.p-article__content \[data-axis-contact\]'\)\) loadAxisContact\(\);/.test(top) && /function loadAxisContact\(\)/.test(top), `対応表 ${Object.keys(axisMap).length} 件。置き換え・直接貼った枠を描く・読み込みのどれかが無い`);
  const cq = await post(`${FS}:runQuery`, { structuredQuery: { from: [{ collectionId: 'posts' }], where: PUBLIC_ONLY, select: { fields: [{ fieldPath: 'content' }] } } });
  const bodies = cq.status === 200 ? JSON.parse(cq.body).filter(r => r.document).map(r => ({ id: r.document.name.split('/').pop(), content: r.document.fields?.content?.stringValue || '' })) : [];
  const withBownow = bodies.map(b => ({ id: b.id, sids: [...new Set([...b.content.matchAll(/_bownow_cs_(sid_[0-9a-f]{20})/g)].map(m => m[1]))] })).filter(b => b.sids.length);
  const leftover = withBownow.filter(b => b.sids.some(s => !axisMap[s]));
  ok('フォーム：公開記事の BowNow のフォームは全部 axis の対応表にある（BowNow のまま出ている記事が無い）', bodies.length > 0 && leftover.length === 0, `HTTP ${cq.status}・公開 ${bodies.length} 本・BowNow のフォーム入り ${withBownow.length} 本・対応表に無い ${leftover.length} 本 ${leftover.slice(0, 5).map(b => `${b.id}(${b.sids.join(',')})`).join(' ')}`);
  const pasted = bodies.flatMap(b => [...b.content.matchAll(/data-axis-contact=\\?["']([a-z0-9]+)/g)].map(m => m[1]));
  const axisIds = [...new Set([modalId, ...Object.values(axisMap), ...pasted].filter(Boolean))];
  const dead = [];
  await Promise.all(axisIds.map(async id => {
    try {
      const r = await fetch('https://axis.rc-group.co.jp/api/contact/public/' + encodeURIComponent(id));
      const j = r.ok ? await r.json() : null;
      if (!j || j.status !== 'active') dead.push(`${id}(${j ? j.status : 'HTTP ' + r.status})`);
    } catch (e) { dead.push(`${id}(読めない)`); }
  }));
  ok('フォーム：使う axis のフォームが全部公開中（窓・対応表・本文に直接貼った枠）', axisIds.length > 0 && dead.length === 0, `${axisIds.length} 個のうち出ないもの ${dead.length} 個 ${dead.join(' ')}`);
  console.log(`axis のフォーム：${axisIds.length} 個（本文に直接貼った枠 ${new Set(pasted).size} 個）・BowNow のフォーム入りの公開記事 ${withBownow.length} 本`);
}

const bad = results.filter(r => !r.pass);
for (const r of results) console.log(`${r.pass ? 'OK ' : 'NG '} ${r.name}${r.pass ? '' : ' … ' + r.detail}`);
console.log(`${LOCAL ? '手元' : '本番'}の点検：${results.length} 件中 OK ${results.length - bad.length}・NG ${bad.length}`);
fs.writeFileSync(RESULT_FILE, JSON.stringify({ at: new Date().toISOString(), target: LOCAL ? '手元' : '本番', ok: results.length - bad.length, ng: bad.length, results }, null, 1));
if (bad.length) process.exit(1);
