/* 瞬間英作文 — 収集した文を間隔反復（SRS）で練習する PWA
   データはこの端末内（localStorage）にのみ保存されます。 */
'use strict';

// ---------- 定数 ----------
const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const LEARN_STEPS = [1, 10];        // 分
const RELEARN_STEPS = [10];         // 分
const GRADUATE_IVL = 1;             // 日
const EASY_IVL = 4;                 // 日
const LEARN_AHEAD = 20 * MIN;
const KEY = 'shunkan.v1';
const JP_RE = /[\u3040-\u30ff\u3400-\u9fff\uff66-\uff9f]/;

const DEFAULT_SETTINGS = {
  newPerDay: 10, reviewLimit: 200, autoSpeak: true, typing: false,
  showHint: true, ttsRate: 0.95, voice: '', dayStartHour: 4, lastDeck: '', reviewDeck: '', lastBackup: 0,
};

// ---------- ストレージ ----------
const store = (() => {
  let ok = false, mem = null;
  try { const t = '__t'; localStorage.setItem(t, '1'); localStorage.removeItem(t); ok = true; } catch (e) { ok = false; }
  return {
    persistent: ok,
    load() {
      if (!ok) return mem;
      try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; }
    },
    getRaw(k) { if (!ok) return null; try { return localStorage.getItem(k); } catch (e) { return null; } },
    setRaw(k, v) { if (!ok) return; try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
    save(data) {
      if (!ok) { mem = data; return true; }
      try { localStorage.setItem(KEY, JSON.stringify(data)); return true; }
      catch (e) { toast('保存に失敗しました。容量を確認してください'); return false; }
    },
  };
})();

let db = store.load() || { version: 1, cards: [], log: {} };
db.settings = Object.assign({}, DEFAULT_SETTINGS, db.settings || {});
db.log = db.log || {};
if (!Array.isArray(db.decks) || !db.decks.length) db.decks = [{ id: 'd1', name: 'ファイル1' }];
db.deleted = db.deleted || {}; db.deckDeleted = db.deckDeleted || {};
for (const c of db.cards) if (!db.decks.some((d) => d.id === c.deck)) c.deck = db.decks[0].id;
const save = () => { const ok = store.save(db); if (ok && window.cloudRef) window.cloudRef.markDirty(); return ok; };

if (navigator.storage && navigator.storage.persist) { navigator.storage.persist().catch(() => {}); }

// ---------- ユーティリティ ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const isJP = (s) => JP_RE.test(s || '');
const isDraft = (c) => !c.jp?.trim() || !c.en?.trim();

function dayStart(now = Date.now()) {
  const d = new Date(now);
  d.setHours(db.settings.dayStartHour, 0, 0, 0);
  if (d.getTime() > now) d.setTime(d.getTime() - DAY);
  return d.getTime();
}
function dayKey(now = Date.now()) {
  const d = new Date(dayStart(now));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function todayLog() {
  const k = dayKey();
  db.log[k] = db.log[k] || { new: 0, reviews: 0 };
  return db.log[k];
}
function fmtIvl(ms) {
  if (ms < HOUR) return Math.max(1, Math.round(ms / MIN)) + '分';
  if (ms < DAY) return Math.round(ms / HOUR) + '時間';
  const d = ms / DAY;
  if (d < 30) return Math.round(d) + '日';
  if (d < 365) return (d / 30).toFixed(1).replace(/\.0$/, '') + 'か月';
  return (d / 365).toFixed(1).replace(/\.0$/, '') + '年';
}
function fmtDate(t) {
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function newCard({ jp = '', en = '', note = '', deck = currentDeckId() } = {}) {
  const now = Date.now();
  return { id: uid(), jp: jp.trim(), en: en.trim(), note: note.trim(), deck, created: now, updated: now,
    state: 'new', due: 0, ivl: 0, ease: 2.5, reps: 0, lapses: 0, step: 0, suspended: false };
}

// ---------- ファイル（デッキ） ----------
const deckById = (id) => db.decks.find((d) => d.id === id);
const deckName = (id) => deckById(id)?.name || '';
function currentDeckId() { return deckById(db.settings.lastDeck) ? db.settings.lastDeck : db.decks[0].id; }
function nextDeckName() {
  let n = db.decks.length + 1;
  while (db.decks.some((d) => d.name === `ファイル${n}`)) n++;
  return `ファイル${n}`;
}
function removeCards(pred) {
  const now = Date.now();
  db.cards = db.cards.filter((c) => { if (pred(c)) { db.deleted[c.id] = now; return false; } return true; });
}
function restoreCard(c) { delete db.deleted[c.id]; db.cards.push({ ...c, updated: Date.now() }); }
function addDeck(name) {
  const d = { id: 'd' + uid(), name: (name || '').trim() || nextDeckName(), updated: Date.now() };
  db.decks.push(d); save(); return d;
}
function deckSelect(id, selected, withAll = false) {
  return `<select id="${id}" aria-label="ファイル">${withAll ? `<option value="" ${!selected ? 'selected' : ''}>すべてのファイル</option>` : ''}${db.decks.map((d) =>
    `<option value="${d.id}" ${d.id === selected ? 'selected' : ''}>${esc(d.name)}（${db.cards.filter((c) => c.deck === d.id).length}）</option>`).join('')}</select>`;
}
function openDeckName(title, initial, onOk) {
  openDialog(`<h3>${esc(title)}</h3>
    <input type="text" id="dn" value="${esc(initial)}" maxlength="40">
    <div class="row" style="margin-top:12px"><button class="btn ghost" id="dc" type="button">キャンセル</button><button class="btn primary" id="do" type="button" style="flex:1">決定</button></div>`, (d) => {
    const inp = $('#dn', d); inp.focus(); inp.select();
    $('#dc', d).onclick = closeDialog;
    $('#do', d).onclick = () => { const v = inp.value.trim(); if (!v) { toast('名前を入力してください'); return; } closeDialog(); onOk(v); };
  });
}

// ---------- スケジューラ（Anki SM-2 方式の簡易版） ----------
function fuzz(ivl) {
  if (ivl < 3) return ivl;
  const r = Math.max(1, Math.round(ivl * 0.05));
  return ivl + Math.round((Math.random() * 2 - 1) * r);
}
function schedule(card, grade, now = Date.now(), withFuzz = true) {
  const c = { ...card };
  const f = withFuzz ? fuzz : (x) => x;
  const toReview = (ivl) => {
    c.ivl = Math.min(36500, Math.max(1, Math.round(ivl)));
    c.state = 'review'; c.step = 0;
    c.due = dayStart(now) + f(c.ivl) * DAY;
  };
  c.reps += 1;
  if (c.state === 'new' || c.state === 'learning') {
    const steps = LEARN_STEPS;
    if (grade === 1) { c.state = 'learning'; c.step = 0; c.due = now + steps[0] * MIN; }
    else if (grade === 2) {
      c.state = 'learning';
      const m = c.step === 0 ? (steps[0] + (steps[1] ?? steps[0] * 2)) / 2 : steps[c.step];
      c.due = now + m * MIN;
    } else if (grade === 3) {
      if (c.step + 1 < steps.length) { c.state = 'learning'; c.step += 1; c.due = now + steps[c.step] * MIN; }
      else toReview(GRADUATE_IVL);
    } else toReview(EASY_IVL);
  } else if (c.state === 'relearning') {
    if (grade === 1) { c.step = 0; c.due = now + RELEARN_STEPS[0] * MIN; }
    else if (grade === 2) { c.due = now + RELEARN_STEPS[c.step] * 1.5 * MIN; }
    else if (grade === 3) {
      if (c.step + 1 < RELEARN_STEPS.length) { c.step += 1; c.due = now + RELEARN_STEPS[c.step] * MIN; }
      else toReview(c.ivl || 1);
    } else toReview((c.ivl || 1) + 1);
  } else { // review
    const overdue = Math.max(0, (dayStart(now) - (c.due - (c.due % 1))) / DAY);
    const ivl = c.ivl || 1;
    if (grade === 1) {
      c.lapses += 1; c.ease = Math.max(1.3, c.ease - 0.2);
      c.ivl = 1; c.state = 'relearning'; c.step = 0; c.due = now + RELEARN_STEPS[0] * MIN;
    } else {
      const hard = Math.max(ivl + 1, ivl * 1.2);
      const good = Math.max(hard + 1, (ivl + overdue / 2) * c.ease);
      const easy = Math.max(good + 1, (ivl + overdue) * c.ease * 1.3);
      if (grade === 2) { c.ease = Math.max(1.3, c.ease - 0.15); toReview(hard); }
      else if (grade === 3) toReview(good);
      else { c.ease += 0.15; toReview(easy); }
    }
  }
  c.lastReview = now;
  return c;
}

// ---------- キュー ----------
function counts(now = Date.now()) {
  const endToday = dayStart(now) + DAY;
  const rd = deckById(db.settings.reviewDeck) ? db.settings.reviewDeck : '';
  const active = db.cards.filter((c) => !c.suspended && !isDraft(c) && (!rd || c.deck === rd));
  const learning = active.filter((c) => (c.state === 'learning' || c.state === 'relearning'));
  const learnDue = learning.filter((c) => c.due <= now);
  const reviewAll = active.filter((c) => c.state === 'review' && c.due < endToday).sort((a, b) => a.due - b.due);
  const log = todayLog();
  const reviewLeft = Math.max(0, db.settings.reviewLimit - log.reviews);
  const review = reviewAll.slice(0, reviewLeft);
  const newLeft = Math.max(0, db.settings.newPerDay - log.new);
  const newCards = active.filter((c) => c.state === 'new').sort((a, b) => a.created - b.created).slice(0, newLeft);
  return { learning, learnDue, review, newCards, drafts: db.cards.filter(isDraft).length, deck: rd };
}
function nextCard(now = Date.now()) {
  const q = counts(now);
  if (q.learnDue.length) return q.learnDue.sort((a, b) => a.due - b.due)[0];
  if (q.review.length) return q.review[0];
  if (q.newCards.length) return q.newCards[0];
  const ahead = q.learning.filter((c) => c.due <= now + LEARN_AHEAD).sort((a, b) => a.due - b.due);
  return ahead[0] || null;
}

// ---------- 音声 ----------
let voices = [];
function loadVoices() {
  if (!('speechSynthesis' in window)) return;
  voices = speechSynthesis.getVoices().filter((v) => /^en[-_]/i.test(v.lang));
}
if ('speechSynthesis' in window) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
function speak(text) {
  if (!('speechSynthesis' in window) || !text) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-US'; u.rate = db.settings.ttsRate;
  const v = voices.find((x) => x.name === db.settings.voice) || voices.find((x) => x.lang === 'en-US');
  if (v) u.voice = v;
  speechSynthesis.speak(u);
}

// ---------- UI 共通 ----------
let toastTimer;
function toast(msg, action) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>` + (action ? `<button type="button">${esc(action.label)}</button>` : '');
  t.hidden = false;
  if (action) $('button', t).onclick = () => { t.hidden = true; action.fn(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, action ? 5000 : 2200);
}
function openDialog(html, onMount) {
  const d = $('#dialog');
  d.innerHTML = `<div class="inner">${html}</div>`;
  if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
  d.onclick = (e) => { if (e.target === d) closeDialog(); };
  onMount && onMount(d);
}
function closeDialog() { const d = $('#dialog'); if (d.open) d.close(); d.removeAttribute('open'); }
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('コピーしました'); return true; }
  catch (e) { toast('コピーできませんでした。テキストを長押しで選択してください'); return false; }
}
function updateBadges() {
  const q = counts();
  const due = q.learnDue.length + q.review.length + q.newCards.length;
  const b = $('#badge-due'); b.hidden = !due; b.textContent = due;
  const d = $('#badge-draft'); d.hidden = !q.drafts; d.textContent = q.drafts;
}
const ICON = {
  speak: '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>',
};

// ---------- 頭文字ヒント ----------
// 各語の先頭の1文字だけ残し、残りの文字を「—」に置き換える（記号・アポストロフィは残す）
function initialsHintHTML(en) {
  // 隠した文字の連なりを、文字数に比例した下線の空欄で表示する
  return esc(initialsHint(en)).replace(/—+/g, (m) => `<span class="blank" style="width:${(m.length * 0.52).toFixed(2)}em"></span>`);
}
function initialsHint(en) {
  return String(en || '').replace(/\s*[—–]\s*/g, ' – ').trim().split(/\s+/).map((w) => {
    let seen = false;
    return w.replace(/[A-Za-z0-9\u00C0-\u024F]/g, (ch) => { if (!seen) { seen = true; return ch; } return '—'; });
  }).join(' ');
}

// ---------- 復習 ----------
let current = null, revealed = false, undoStack = null, typedAnswer = '';
function renderReview() {
  const v = $('#view');
  const q = counts();
  const card = nextCard();
  if (!card || current?.id !== card.id) { current = card; revealed = false; typedAnswer = ''; }
  const syncWarn = cloud.enabled() && cloud.cfg.error ? `<div class="notice warn small" style="margin-bottom:8px">自動同期が止まっています：${esc(cloud.cfg.error)}（<a href="#settings">設定</a>）</div>` : '';
  const deckBar = syncWarn + (db.decks.length > 1 ? `<div style="margin-bottom:4px">${deckSelect('rdeck', q.deck, true)}</div>` : '');
  const stats = `<div class="stats"><span class="n"><b>${q.newCards.length}</b>新規</span><span class="l"><b>${q.learning.length}</b>学習中</span><span class="r"><b>${q.review.length}</b>復習</span></div>`;

  if (!db.cards.length) {
    v.innerHTML = `<h1>瞬間英作文</h1>
      <div class="empty"><div class="big">まだ文がありません</div>
      <p>日常・仕事・修論・英会話で気になった文を「追加」から集めましょう。和文か英文の片方だけでも保存できます。</p>
      <div class="stack" style="max-width:320px;margin:18px auto 0">
        <a class="btn primary block" href="#add" style="display:block;text-decoration:none">文を追加する</a>
        <button class="btn block" id="seed" type="button">サンプルを6件入れて試す</button>
      </div></div>`;
    $('#seed').onclick = seedSamples;
    return;
  }
  if (!card) {
    const later = db.cards.filter((c) => !c.suspended && !isDraft(c) && c.state !== 'new' && c.due > Date.now()).sort((a, b) => a.due - b.due)[0];
    const moreNew = db.cards.filter((c) => !c.suspended && !isDraft(c) && c.state === 'new').length;
    v.innerHTML = `<div class="spread"><h1>瞬間英作文</h1>${stats}</div>${deckBar}
      <div class="empty"><div class="big">今日の分は完了です</div>
      <p>${later ? `次の復習は ${esc(fmtIvl(later.due - Date.now()))}後（${fmtDate(later.due)}）。` : ''}
      ${moreNew ? `未学習の新規カードが ${moreNew} 件あります（1日の上限 ${db.settings.newPerDay} 件）。` : ''}</p>
      ${q.drafts ? `<p><a href="#list?f=draft">下書き ${q.drafts} 件</a>を完成させると出題されます。</p>` : ''}
      <div class="stack" style="max-width:320px;margin:18px auto 0">
        ${moreNew ? '<button class="btn block" id="extra" type="button">新規をあと5件学習する</button>' : ''}
        <a class="btn ghost block" href="#add" style="display:block;text-decoration:none">文を追加する</a>
      </div></div>`;
    bindReviewDeck();
    const ex = $('#extra'); if (ex) ex.onclick = () => { todayLog().new -= 5; save(); render(); };
    return;
  }

  const stateLabel = { new: '新規', learning: '学習中', relearning: '再学習', review: '復習' }[card.state];
  const labels = [1, 2, 3, 4].map((g) => fmtIvl(schedule(card, g, Date.now(), false).due - Date.now()));
  v.innerHTML = `<div class="spread"><h1>瞬間英作文</h1>${stats}</div>${deckBar}
    <article class="card">
      <div class="meta"><span><span class="tag">${esc(deckName(card.deck))}</span> ${esc(stateLabel)}</span>
        <button class="icon-btn" id="edit" type="button" aria-label="このカードを編集">${ICON.edit}</button></div>
      <div class="prompt" lang="ja">${esc(card.jp)}</div>
      ${db.settings.showHint ? `<div class="hint" lang="en" aria-label="頭文字ヒント">${initialsHintHTML(card.en)}</div>` : ''}
      ${db.settings.typing && !revealed ? `<div class="typed"><textarea id="typed" lang="en" autocapitalize="sentences" placeholder="英文を入力（任意）">${esc(typedAnswer)}</textarea></div>` : ''}
      ${revealed ? `<div class="answer">
          <div class="spread" style="align-items:flex-start"><div class="en" lang="en">${esc(card.en)}</div>
          <button class="icon-btn" id="speak" type="button" aria-label="英文を読み上げ">${ICON.speak}</button></div>
          ${typedAnswer ? `<div class="yours">あなた：${esc(typedAnswer)}</div>` : ''}
          ${card.note ? `<div class="note">${esc(card.note)}</div>` : ''}
        </div>` : ''}
      <div class="reveal">
        ${revealed ? `<div class="grades">
            <button class="grade again" data-g="1" type="button"><strong>もう一度</strong><small>${labels[0]}</small></button>
            <button class="grade hard" data-g="2" type="button"><strong>難しい</strong><small>${labels[1]}</small></button>
            <button class="grade good" data-g="3" type="button"><strong>正解</strong><small>${labels[2]}</small></button>
            <button class="grade easy" data-g="4" type="button"><strong>簡単</strong><small>${labels[3]}</small></button>
          </div>` : `<button class="btn primary block" id="show" type="button">${matchMedia('(hover: hover) and (pointer: fine)').matches ? '答えを見る（Spaceキー／評価は1〜4キー）' : 'タップして答えを見る'}</button>`}
      </div>
    </article>
    ${undoStack ? '<div style="text-align:center;margin-top:12px"><button class="btn ghost small" id="undo" type="button">直前の評価を取り消す</button></div>' : ''}`;

  bindReviewDeck();
  $('#edit').onclick = () => openEditor(card);
  const ta = $('#typed'); if (ta) ta.oninput = () => { typedAnswer = ta.value; };
  const show = $('#show'); if (show) show.onclick = reveal;
  if (!revealed) $('.card').onclick = (e) => { if (!e.target.closest('button,textarea')) reveal(); };
  const sp = $('#speak'); if (sp) sp.onclick = () => speak(card.en);
  $$('[data-g]').forEach((b) => b.onclick = () => grade(+b.dataset.g));
  const u = $('#undo'); if (u) u.onclick = undo;
}
function bindReviewDeck() {
  const sel = $('#rdeck'); if (!sel) return;
  sel.onchange = () => { db.settings.reviewDeck = sel.value; save(); current = null; renderReview(); updateBadges(); };
}
function reveal() {
  const ta = $('#typed'); if (ta) typedAnswer = ta.value.trim();
  revealed = true; renderReview();
  if (db.settings.autoSpeak) speak(current.en);
}
function grade(g) {
  if (!current || !revealed) return;
  const before = { ...current }, log = todayLog(), logBefore = { ...log };
  const after = schedule(current, g);
  if (before.state === 'new') log.new += 1; else log.reviews += 1;
  db.cards[db.cards.findIndex((c) => c.id === before.id)] = after;
  undoStack = { before, logBefore, key: dayKey() };
  save(); current = null; render();
}
function undo() {
  if (!undoStack) return;
  const i = db.cards.findIndex((c) => c.id === undoStack.before.id);
  if (i >= 0) db.cards[i] = undoStack.before;
  db.log[undoStack.key] = undoStack.logBefore;
  current = undoStack.before; revealed = true; undoStack = null;
  save(); updateBadges(); renderReview();
}

// ---------- 追加 ----------
function renderAdd(params = {}) {
  const v = $('#view');
  const byName = params.file && db.decks.find((d) => d.name === params.file);
  let deck = byName ? byName.id : currentDeckId();
  v.innerHTML = `<h1>文を追加</h1>
    <div class="stack">
      <div class="row"><div style="flex:1">${deckSelect('adeck', deck)}</div><button class="btn" id="newdeck" type="button" style="flex:none">新しいファイル</button></div>
      <label class="field"><span>和文（出題）</span><textarea id="jp" lang="ja" placeholder="例：結論から申し上げると、予算の追加は必要ありません。">${esc(params.jp || '')}</textarea></label>
      <label class="field"><span>英文（正解）</span><textarea id="en" lang="en" autocapitalize="sentences" placeholder="例：To get straight to the point, we don't need any additional budget.">${esc(params.en || '')}</textarea></label>
      <div class="field"><span class="small muted" style="font-weight:600">出題時のヒント（自動）</span><div class="hint preview" id="hintPrev" lang="en"></div></div>
      <label class="field"><span>メモ（任意）</span><input type="text" id="note" value="${esc(params.note || '')}" placeholder="例：会議で結論を先に言うとき"></label>
      <p class="small muted" id="hint">片方だけでも保存できます。下書きとして一覧に入り、あとでAIでまとめて補完できます。</p>
      <button class="btn primary block" id="save" type="button">保存して次へ</button>
      <button class="btn block" id="bulk" type="button">まとめて貼り付けて追加</button>
    </div>
    <h2>iPhoneからすばやく集める</h2>
    <p class="small muted">ショートカットアプリで「URLを開く」に下のURLを設定すると、共有シートやSiriから文を送れます（「設定」に手順があります）。</p>
    <pre id="urlTemplate">${esc(location.href.split('#')[0])}#add?text=（共有されたテキスト）</pre>`;
  $('#adeck').onchange = (e) => { deck = e.target.value; db.settings.lastDeck = deck; save(); };
  $('#newdeck').onclick = () => openDeckName('新しいファイル', nextDeckName(), (name) => {
    const d = addDeck(name); deck = d.id; db.settings.lastDeck = d.id; save();
    renderAdd({ jp: $('#jp')?.value, en: $('#en')?.value, note: $('#note')?.value }); toast(`「${name}」を作りました`);
  });
  const jp = $('#jp'), en = $('#en'), note = $('#note');
  const prev = () => { $('#hintPrev').innerHTML = en.value.trim() ? initialsHintHTML(en.value) : '<span class="small">英文を入力すると、ここに頭文字ヒントが自動で作られます</span>'; };
  en.oninput = prev; prev();
  const doSave = () => {
    const J = jp.value.trim(), E = en.value.trim();
    if (!J && !E) { toast('和文か英文を入力してください'); return; }
    const c = newCard({ jp: J, en: E, note: note.value, deck });
    db.cards.push(c); db.settings.lastDeck = deck; save(); updateBadges();
    jp.value = en.value = note.value = ''; prev();
    toast(isDraft(c) ? '下書きとして保存しました' : '保存しました', { label: '取り消す', fn: () => { removeCards((x) => x.id === c.id); save(); updateBadges(); } });
    jp.focus();
  };
  $('#save').onclick = doSave;
  $('#bulk').onclick = openBulk;
  if (params.save === '1' && (params.jp || params.en)) { doSave(); location.hash = '#add'; }
}
function parseLine(line) {
  const parts = line.split(/\t|\s\|\s|｜/).map((s) => s.trim()).filter(Boolean);
  let jp = '', en = '', note = '';
  if (parts.length >= 2) {
    const [a, b] = parts;
    if (isJP(a) && !isJP(b)) { jp = a; en = b; } else if (!isJP(a) && isJP(b)) { en = a; jp = b; } else { jp = a; en = b; }
    note = parts.slice(2).join(' ');
  } else if (parts.length === 1) { if (isJP(parts[0])) jp = parts[0]; else en = parts[0]; }
  return { jp, en, note };
}
function openBulk() {
  openDialog(`<h3>まとめて追加</h3>
    <p class="small muted">1行に1件。「和文 | 英文 | メモ」またはタブ区切り。片方だけの行は下書きになります。</p>
    ${deckSelect('bdeck', currentDeckId())}
    <textarea id="bulkText" style="min-height:180px;margin-top:10px" placeholder="それは一理ありますね | That's a fair point.&#10;I'll circle back to you on that.&#10;詳細は追ってご連絡します。"></textarea>
    <div class="row" style="margin-top:12px"><button class="btn ghost" id="bc" type="button">閉じる</button><button class="btn primary" id="bo" type="button" style="flex:1">追加する</button></div>`, (d) => {
    $('#bc', d).onclick = closeDialog;
    $('#bo', d).onclick = () => {
      const lines = $('#bulkText', d).value.split(/\n/).map((l) => l.trim()).filter(Boolean);
      const added = lines.map(parseLine).filter((p) => p.jp || p.en).map((p) => newCard({ ...p, deck: $('#bdeck', d).value }));
      db.cards.push(...added); db.settings.lastDeck = $('#bdeck', d).value; save(); updateBadges(); closeDialog();
      toast(`${added.length}件追加しました（下書き ${added.filter(isDraft).length}件）`);
    };
  });
}

// ---------- 一覧 ----------
let listFilter = 'all', listDeck = '', listQuery = '';
function renderList(params = {}) {
  if (params.f) listFilter = params.f;
  const v = $('#view');
  const drafts = db.cards.filter(isDraft);
  const now = Date.now();
  const filtered = db.cards.filter((c) => {
    if (listFilter === 'draft' && !isDraft(c)) return false;
    if (listFilter === 'new' && (isDraft(c) || c.state !== 'new')) return false;
    if (listFilter === 'learn' && (isDraft(c) || c.state === 'new')) return false;
    if (listFilter === 'susp' && !c.suspended) return false;
    if (listDeck && c.deck !== listDeck) return false;
    if (listQuery) { const q = listQuery.toLowerCase(); if (!(`${c.jp} ${c.en} ${c.note}`.toLowerCase().includes(q))) return false; }
    return true;
  }).sort((a, b) => b.created - a.created);

  v.innerHTML = `<div class="spread"><h1>一覧</h1><span class="small muted">${db.cards.length}件</span></div>
    ${drafts.length ? `<div class="notice warn spread"><span>下書き ${drafts.length}件：和文か英文が未入力です。</span><button class="btn primary" id="ai" type="button" style="flex:none">AIで補完</button></div>` : ''}
    <div class="stack" style="margin-top:12px">
      <input type="search" id="q" placeholder="和文・英文・メモを検索" value="${esc(listQuery)}">
      <div class="seg" role="group" aria-label="状態">
        ${[['all', 'すべて'], ['draft', '下書き'], ['new', '新規'], ['learn', '学習済'], ['susp', '停止中']].map(([k, l]) =>
          `<button type="button" data-f="${k}" aria-pressed="${listFilter === k}">${l}</button>`).join('')}
      </div>
      <div class="row"><div style="flex:1">${deckSelect('ldeck', listDeck, true)}</div>
        ${listDeck ? '<button class="btn" id="rename" type="button" style="flex:none">名前を変更</button>' : ''}
        <button class="btn" id="ladd" type="button" style="flex:none" aria-label="新しいファイル">＋</button></div>
    </div>
    <ul class="list">${filtered.map((c) => `<li><button class="item" type="button" data-id="${c.id}">
        <div class="jp" lang="ja">${c.jp ? esc(c.jp) : '<span class="missing">和文が未入力</span>'}</div>
        <div class="en" lang="en">${c.en ? esc(c.en) : '<span class="missing">英文が未入力</span>'}</div>
        <div class="sub">${listDeck ? '' : `<span class="tag">${esc(deckName(c.deck))}</span>`}${statusText(c, now)}</div>
      </button></li>`).join('') || '<li class="muted small" style="justify-content:center">該当する文はありません</li>'}</ul>`;

  const qi = $('#q');
  qi.oninput = () => { listQuery = qi.value; const pos = qi.selectionStart; renderList(); const n = $('#q'); n.focus(); n.setSelectionRange(pos, pos); };
  $$('[data-f]').forEach((b) => b.onclick = () => { listFilter = b.dataset.f; renderList(); });
  if (listDeck && !deckById(listDeck)) listDeck = '';
  $('#ldeck').onchange = (e) => { listDeck = e.target.value; renderList(); };
  const rn = $('#rename'); if (rn) rn.onclick = () => openDeckEdit(listDeck);
  $('#ladd').onclick = () => openDeckName('新しいファイル', nextDeckName(), (name) => { listDeck = addDeck(name).id; renderList(); toast(`「${name}」を作りました`); });
  $$('[data-id]').forEach((b) => b.onclick = () => openEditor(db.cards.find((c) => c.id === b.dataset.id)));
  const ai = $('#ai'); if (ai) ai.onclick = openAI;
}
function openDeckEdit(id) {
  const dk = deckById(id); if (!dk) return;
  const n = db.cards.filter((c) => c.deck === id).length;
  openDialog(`<h3>ファイルの名前を変更</h3>
    <input type="text" id="dn" value="${esc(dk.name)}" maxlength="40">
    <div class="row" style="margin-top:12px"><button class="btn ghost" id="dc" type="button">キャンセル</button><button class="btn primary" id="do" type="button" style="flex:1">保存</button></div>
    ${db.decks.length > 1 ? `<button class="btn danger block small" id="ddel" type="button" style="margin-top:16px">このファイルを削除（${n}件の文も削除）</button>` : ''}`, (d) => {
    $('#dc', d).onclick = closeDialog;
    $('#do', d).onclick = () => { const v = $('#dn', d).value.trim(); if (!v) { toast('名前を入力してください'); return; } dk.name = v; dk.updated = Date.now(); save(); closeDialog(); render(); toast('名前を変更しました'); };
    let armed = false;
    const del = $('#ddel', d);
    if (del) del.onclick = () => {
      if (!armed) { armed = true; del.textContent = 'もう一度押すと削除します'; return; }
      removeCards((c) => c.deck === id); db.decks = db.decks.filter((x) => x.id !== id); db.deckDeleted[id] = Date.now();
      if (db.settings.lastDeck === id) db.settings.lastDeck = ''; if (db.settings.reviewDeck === id) db.settings.reviewDeck = '';
      listDeck = ''; save(); closeDialog(); render(); toast('ファイルを削除しました');
    };
  });
}
function statusText(c, now) {
  if (c.suspended) return '<span>停止中</span>';
  if (isDraft(c)) return '<span>下書き</span>';
  if (c.state === 'new') return '<span>新規</span>';
  const due = c.due <= now ? '期限' : `次回 ${fmtDate(c.due)}`;
  return `<span>${due}</span><span>間隔 ${c.state === 'review' ? c.ivl + '日' : '学習中'}</span>${c.lapses ? `<span>失敗 ${c.lapses}</span>` : ''}`;
}
function openEditor(card) {
  if (!card) return;
  openDialog(`<h3>カードを編集</h3>
    <div class="stack">
      ${deckSelect('edeck', card.deck)}
      <label class="field"><span>和文（出題）</span><textarea id="ejp" lang="ja">${esc(card.jp)}</textarea></label>
      <label class="field"><span>英文（正解）</span><textarea id="een" lang="en">${esc(card.en)}</textarea></label>
      <div class="hint preview" id="ehint" lang="en">${initialsHintHTML(card.en)}</div>
      <label class="field"><span>メモ</span><textarea id="enote" style="min-height:56px">${esc(card.note)}</textarea></label>
      <p class="small muted">登録 ${fmtDate(card.created)}・復習 ${card.reps}回・失敗 ${card.lapses}回</p>
      <div class="row"><button class="btn primary" id="es" type="button" style="flex:1">保存</button><button class="btn ghost" id="ec" type="button">閉じる</button></div>
      <div class="row" style="flex-wrap:wrap">
        <button class="btn small" id="esus" type="button">${card.suspended ? '出題を再開' : '出題を停止'}</button>
        <button class="btn small" id="ereset" type="button">学習をリセット</button>
        <button class="btn small danger" id="edel" type="button">削除</button>
      </div>
    </div>`, (d) => {
    const commit = (patch) => {
      const i = db.cards.findIndex((c) => c.id === card.id);
      if (i < 0) return;
      db.cards[i] = { ...db.cards[i], ...patch, updated: Date.now() };
      save(); closeDialog(); current = null; render();
    };
    $('#een', d).oninput = (e) => { $('#ehint', d).innerHTML = initialsHintHTML(e.target.value); };
    $('#ec', d).onclick = closeDialog;
    $('#es', d).onclick = () => commit({ jp: $('#ejp', d).value.trim(), en: $('#een', d).value.trim(), note: $('#enote', d).value.trim(), deck: $('#edeck', d).value });
    $('#esus', d).onclick = () => commit({ suspended: !card.suspended });
    $('#ereset', d).onclick = () => commit({ state: 'new', due: 0, ivl: 0, ease: 2.5, reps: 0, lapses: 0, step: 0 });
    let armed = false;
    $('#edel', d).onclick = (e) => {
      if (!armed) { armed = true; e.target.textContent = 'もう一度押すと削除'; return; }
      const backup = card;
      removeCards((c) => c.id === card.id); save(); closeDialog(); current = null; render();
      toast('削除しました', { label: '元に戻す', fn: () => { restoreCard(backup); save(); render(); } });
    };
  });
}

// ---------- AI 補完（プロンプトをコピー → 結果を貼り付け） ----------
function aiPrompt(items) {
  const payload = items.map((c) => ({ id: c.id, jp: c.jp, en: c.en, note: c.note }));
  return `あなたは英語教育の専門家です。以下は「瞬間英作文」（日本語を見て即座に英語を口に出す練習）の教材候補で、学習者が日常生活・仕事・研究・英会話で集めた文です。
各項目の空欄（jp または en）を補ってください。

ルール：
- 既に入力されている jp・en は変更しない。
- en：ネイティブが実際に使う自然な英文。note があれば場面に合った丁寧さにする。
- jp：英文の意味とニュアンスを保った自然な日本語。英文の構造が思い浮かぶ程度にやや直訳寄りにする。
- note：空欄なら、要となる表現や文法のポイントを日本語で1〜2文。既にあれば残す。
- 出力はJSON配列のみ（説明文やコードブロック記号は不要）。形式：[{"id":"...","jp":"...","en":"...","note":"..."}]

入力：
${JSON.stringify(payload, null, 1)}`;
}
function openAI() {
  const drafts = db.cards.filter(isDraft);
  const prompt = aiPrompt(drafts);
  openDialog(`<h3>AIで下書きを補完（${drafts.length}件）</h3>
    <ol class="small" style="padding-left:18px;line-height:1.7;margin:0 0 10px">
      <li>下の指示文をコピーして、PerplexityなどのAIに貼り付けます。</li>
      <li>返ってきたJSONをコピーし、下の欄に貼り付けて「取り込む」を押します。</li>
    </ol>
    <pre id="aiPrompt">${esc(prompt)}</pre>
    <button class="btn block" id="cp" type="button" style="margin-top:8px">指示文をコピー</button>
    <label class="field" style="margin-top:14px"><span>AIの回答を貼り付け</span><textarea id="aiIn" style="min-height:120px" placeholder='[{"id":"...","jp":"...","en":"...","note":"..."}]'></textarea></label>
    <div class="row" style="margin-top:12px"><button class="btn ghost" id="ac" type="button">閉じる</button><button class="btn primary" id="ao" type="button" style="flex:1">取り込む</button></div>`, (d) => {
    $('#cp', d).onclick = () => copyText(prompt);
    $('#ac', d).onclick = closeDialog;
    $('#ao', d).onclick = () => {
      const r = importAIJson($('#aiIn', d).value);
      if (r.error) { toast(r.error); return; }
      closeDialog(); render(); toast(`${r.updated}件を更新、${r.added}件を追加しました`);
    };
  });
}
function importAIJson(text) {
  const s = text.indexOf('['), e = text.lastIndexOf(']');
  if (s < 0 || e < s) return { error: 'JSON配列が見つかりません' };
  let arr;
  try { arr = JSON.parse(text.slice(s, e + 1)); } catch (err) { return { error: 'JSONの形式が正しくありません' }; }
  let updated = 0, added = 0;
  for (const it of arr) {
    if (!it || typeof it !== 'object') continue;
    const c = it.id && db.cards.find((x) => x.id === it.id);
    if (c) {
      if (!c.jp && it.jp) c.jp = String(it.jp).trim();
      if (!c.en && it.en) c.en = String(it.en).trim();
      if (!c.note && it.note) c.note = String(it.note).trim();
      c.updated = Date.now(); updated++;
    } else if (it.jp || it.en) {
      db.cards.push(newCard({ jp: String(it.jp || ''), en: String(it.en || ''), note: String(it.note || ''), deck: currentDeckId() }));
      added++;
    }
  }
  save(); updateBadges();
  return { updated, added };
}

// ---------- 設定 ----------
function renderSettings() {
  const s = db.settings, v = $('#view');
  const total = db.cards.length, reviewed = db.cards.filter((c) => c.reps > 0).length;
  const last7 = [...Array(7)].map((_, i) => db.log[dayKey(Date.now() - i * DAY)] || { new: 0, reviews: 0 });
  const week = last7.reduce((a, l) => a + l.new + l.reviews, 0);
  v.innerHTML = `<h1>設定</h1>
    <div class="panel">
      <div class="kv"><span>登録数</span><b>${total}件（学習済 ${reviewed}）</b></div>
      <div class="kv"><span>直近7日の回答数</span><b>${week}回</b></div>
    </div>
    <h2>学習</h2>
    <div class="panel">
      <label class="kv"><span>1日の新規カード数</span><input type="number" id="npd" min="0" max="200" value="${s.newPerDay}"></label>
      <label class="kv"><span>1日の復習上限</span><input type="number" id="rl" min="10" max="9999" value="${s.reviewLimit}"></label>
      <label class="kv"><span>頭文字ヒントを表示</span><input type="checkbox" id="sh" ${s.showHint ? 'checked' : ''}></label>
      <label class="kv"><span>答えを見たら自動で読み上げ</span><input type="checkbox" id="as" ${s.autoSpeak ? 'checked' : ''}></label>
      <label class="kv"><span>英文を入力してから答え合わせ</span><input type="checkbox" id="ty" ${s.typing ? 'checked' : ''}></label>
      <label class="kv"><span>読み上げ速度</span><input type="number" id="rate" min="0.5" max="1.5" step="0.05" value="${s.ttsRate}"></label>
      <label class="kv" style="gap:10px"><span style="flex:none">声</span><select id="voice"><option value="">標準（en-US）</option>${voices.map((x) =>
        `<option value="${esc(x.name)}" ${x.name === s.voice ? 'selected' : ''}>${esc(x.name)}（${esc(x.lang)}）</option>`).join('')}</select></label>
      <button class="btn block" id="test" type="button" style="margin-top:10px">読み上げを試す</button>
    </div>
    <h2>自動同期・バックアップ（iPhone・パソコン共通）</h2>
    <div class="panel stack">
      <div class="small" id="syncStatus">${cloud.statusHTML()}</div>
      ${cloud.enabled() ? `<p class="small muted" style="margin:0">保存先：${esc(cloud.cfg.repo)}（非公開）。変更から約15秒後に送信し、開いたとき・画面に戻ったとき・90秒ごとに他の端末の変更を取り込みます。</p>
        <button class="btn primary block" id="syncNow" type="button">今すぐ同期</button>
        <button class="btn ghost block small" id="syncOff" type="button">接続を解除</button>`
      : `<p class="small muted" style="margin:0">あなた専用の非公開GitHubリポジトリを通して、iPhoneやパソコンなど複数の端末のデータを自動でそろえます。新しい端末でも同じ設定をすれば、そのまま復元できます。</p>
        <label class="field"><span>リポジトリ（所有者/名前）</span><input type="text" id="syncRepo" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="ユーザー名/shunkan-backup"></label>
        <label class="field"><span>アクセストークン</span><input type="password" id="syncToken" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="github_pat_..."></label>
        <button class="btn primary block" id="syncOn" type="button">接続する</button>`}
    </div>
    <h2>手動バックアップ</h2>
    <div class="panel stack">
      <p class="small muted" style="margin:0">自動バックアップとは別に、ファイルとして控えを残せます（iCloud Driveなどに保存）。${s.lastBackup ? `前回：${fmtDate(s.lastBackup)}` : 'まだ書き出していません。'}</p>
      <button class="btn block" id="exp" type="button">バックアップを書き出す（JSON）</button>
      <button class="btn block" id="anki" type="button">Anki用に書き出す（ヒント付きTSV）</button>
      <label class="btn block" style="text-align:center">バックアップから復元<input type="file" id="imp" accept="application/json,.json" hidden></label>
    </div>
    <h2>iPhoneのショートカットで集める</h2>
    <div class="panel small" style="line-height:1.7">
      <ol style="padding-left:18px;margin:0">
        <li>ショートカットアプリで新規ショートカットを作り、「共有シートに表示」をオンにします。</li>
        <li>アクション「URLエンコード」で「ショートカットの入力」をエンコードします。</li>
        <li>アクション「URLを開く」に次を設定します（末尾にエンコード結果を差し込む）。</li>
      </ol>
      <pre id="sc">${esc(location.href.split('#')[0])}#add?save=1&amp;text=</pre>
      <p class="muted" style="margin:6px 0 0">日本語なら和文、英語なら英文として下書き保存されます。保存先は最後に使ったファイルです。file=ファイル名 を加えると保存先を指定できます。save=1 を外すと確認画面で止まります。</p>
    </div>
    <h2>この端末の保存状態</h2>
    <p class="small muted">${store.persistent ? '端末内に保存されています。' : 'この環境では保存できません（プレビュー表示中）。ホーム画面に追加したアプリで使ってください。'}</p>
    <h2>出題のしくみ</h2>
    <p class="small muted">Ankiと同じSM-2方式です。新規カードは1分→10分の学習ステップを経て1日後へ。以降は「正解」で間隔×易しさ係数（初期2.5）に伸び、「難しい」で係数が下がり、「もう一度」で10分後に再学習します。日付の切り替えは午前${s.dayStartHour}時です。</p>
    <h2>データの消去</h2>
    <button class="btn danger block" id="wipe" type="button">すべてのカードを削除</button>`;

  const num = (id, key, min, max) => { const el = $('#' + id); el.onchange = () => { const n = Math.min(max, Math.max(min, Number(el.value) || min)); s[key] = n; el.value = n; save(); updateBadges(); }; };
  num('npd', 'newPerDay', 0, 200); num('rl', 'reviewLimit', 10, 9999); num('rate', 'ttsRate', 0.5, 1.5);
  $('#sh').onchange = (e) => { s.showHint = e.target.checked; save(); };
  $('#as').onchange = (e) => { s.autoSpeak = e.target.checked; save(); };
  $('#ty').onchange = (e) => { s.typing = e.target.checked; save(); };
  $('#voice').onchange = (e) => { s.voice = e.target.value; save(); };
  $('#test').onclick = () => speak("Let me bring this up again at next week's meeting.");
  $('#exp').onclick = exportBackup;
  const on = $('#syncOn');
  if (on) on.onclick = async () => {
    on.disabled = true; on.textContent = '確認中…';
    try {
      const { added } = await cloud.connect($('#syncRepo').value, $('#syncToken').value);
      toast(added ? `接続しました。${added}件を取り込みました` : '接続して同期しました');
      render();
    } catch (e) { toast(e.message); on.disabled = false; on.textContent = '接続する'; }
  };
  const now = $('#syncNow'); if (now) now.onclick = async () => { now.disabled = true; const ok = await cloud.sync('manual'); toast(ok ? '同期しました' : '失敗しました：' + (cloud.cfg.error || '')); now.disabled = false; };
  let offArmed = false;
  const off = $('#syncOff'); if (off) off.onclick = () => { if (!offArmed) { offArmed = true; off.textContent = 'もう一度押すと解除（データは消えません）'; return; } cloud.disconnect(); renderSettings(); toast('接続を解除しました'); };
  $('#anki').onclick = exportAnki;
  $('#imp').onchange = (e) => importBackup(e.target.files[0]);
  let armed = false;
  $('#wipe').onclick = (e) => {
    if (!armed) { armed = true; e.target.textContent = 'もう一度押すとすべて削除'; return; }
    removeCards(() => true); db.log = {}; save(); updateBadges(); render(); toast('削除しました');
  };
}
function exportBackup() {
  const data = JSON.stringify({ app: 'shunkan', exported: new Date().toISOString(), ...db }, null, 1);
  const name = `shunkan-backup-${dayKey()}.json`;
  try {
    const file = new File([data], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: name }).then(markBackup).catch(() => {});
      return;
    }
  } catch (e) { /* fall through */ }
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  markBackup();
}
function exportAnki() {
  const clean = (t) => String(t || '').replace(/[\t\r\n]+/g, ' ');
  const rows = db.cards.filter((c) => !isDraft(c)).map((c) =>
    [clean(c.jp) + '<br><br>' + clean(initialsHint(c.en)), clean(c.en) + (c.note ? '<br><br>' + clean(c.note) : ''), clean(deckName(c.deck)).replace(/\s+/g, '_')].join('\t'));
  const data = '#separator:tab\n#html:true\n#tags column:3\n' + rows.join('\n') + '\n';
  downloadText(data, `shunkan-anki-${dayKey()}.txt`, 'text/plain');
}
function downloadText(data, name, type) {
  try {
    const file = new File([data], name, { type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file], title: name }).catch(() => {}); return; }
  } catch (e) { /* fall through */ }
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function markBackup() { db.settings.lastBackup = Date.now(); save(); toast('書き出しました'); if (route().name === 'settings') renderSettings(); }
const touched = (c) => Math.max(c.updated || 0, c.lastReview || 0);
const PRUNE = 180 * DAY;
// 2つのデータを統合する。カードは新しく更新された方を採用し、削除の記録（tombstone）も反映する。
function mergeInto(data, { persist = true } = {}) {
  if (!data || !Array.isArray(data.cards)) throw new Error('bad');
  const before = canon();
  for (const [id, t] of Object.entries(data.deleted || {})) db.deleted[id] = Math.max(db.deleted[id] || 0, t);
  for (const [id, t] of Object.entries(data.deckDeleted || {})) db.deckDeleted[id] = Math.max(db.deckDeleted[id] || 0, t);
  let added = 0, replaced = 0;
  for (const d of data.decks || []) {
    const mine = deckById(d.id);
    if (!mine) db.decks.push({ id: d.id, name: d.name, updated: d.updated || 0 });
    else if ((d.updated || 0) > (mine.updated || 0)) { mine.name = d.name; mine.updated = d.updated; }
  }
  for (const c of data.cards.filter((x) => x && x.id)) {
    const i = db.cards.findIndex((x) => x.id === c.id);
    if (i >= 0) { if (touched(c) > touched(db.cards[i])) { db.cards[i] = c; replaced++; } }
    else if (!(db.deleted[c.id] >= touched(c))) { db.cards.push(c); added++; }
  }
  db.cards = db.cards.filter((c) => !(db.deleted[c.id] >= touched(c)));
  for (const c of db.cards) if (db.deleted[c.id]) delete db.deleted[c.id];
  db.decks = db.decks.filter((d) => !(db.deckDeleted[d.id] >= (d.updated || 0)) || db.cards.some((c) => c.deck === d.id));
  if (!db.decks.length) db.decks = [{ id: 'd1', name: 'ファイル1', updated: 0 }];
  for (const c of db.cards) if (!deckById(c.deck)) c.deck = db.decks[0].id;
  if (data.log) for (const [k, v] of Object.entries(data.log)) {
    const m = db.log[k]; db.log[k] = m ? { new: Math.max(m.new, v.new || 0), reviews: Math.max(m.reviews, v.reviews || 0) } : v;
  }
  const changed = canon() !== before;
  if (changed) persist ? save() : store.save(db);
  return { added, replaced, changed };
}
function snapshotOf(x) {
  const cut = Date.now() - PRUNE;
  const keep = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, t]) => t > cut).sort());
  const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { decks: [...(x.decks || [])].sort(byId), cards: [...(x.cards || [])].sort(byId), deleted: keep(x.deleted), deckDeleted: keep(x.deckDeleted),
    log: Object.fromEntries(Object.entries(x.log || {}).sort()) };
}
function canon(x = db) { return JSON.stringify(snapshotOf(x)); }
function mergeData(data) { const r = mergeInto(data); updateBadges(); render(); return r; }
function importBackup(file) {
  if (!file) return;
  const r = new FileReader();
  r.onload = () => {
    try { const { added, replaced } = mergeData(JSON.parse(r.result)); toast(`復元：追加${added}件・更新${replaced}件`); }
    catch (e) { toast('バックアップファイルを読み込めませんでした'); }
  };
  r.readAsText(file);
}

// ---------- 自動バックアップ（非公開のGitHubリポジトリへ） ----------
// 接続情報（トークン）は端末内の別キーに保存し、書き出すバックアップには含めない。
const cloud = (() => {
  const SKEY = 'shunkan.sync';
  const PATH = 'backup/shunkan.json';
  const DEBOUNCE = 15 * 1000, MIN_GAP = 60 * 1000, POLL = 90 * 1000;
  let cfg = {}; try { cfg = JSON.parse(store.getRaw(SKEY) || '{}'); } catch (e) { cfg = {}; }
  let timer = null, busy = false, again = false;
  const persist = () => store.setRaw(SKEY, JSON.stringify(cfg));
  const enabled = () => !!(cfg.repo && cfg.token);
  const api = (path, opt = {}) => fetch(`https://api.github.com/repos/${cfg.repo}/contents/${path}`, {
    ...opt, cache: 'no-store',
    headers: { Authorization: `Bearer ${cfg.token}`, 'X-GitHub-Api-Version': '2022-11-28', Accept: 'application/vnd.github+json', ...(opt.headers || {}) },
  });
  const b64 = (str) => { const bytes = new TextEncoder().encode(str); let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); };
  const unb64 = (b) => new TextDecoder().decode(Uint8Array.from(atob(b.replace(/\s/g, '')), (ch) => ch.charCodeAt(0)));
  const errText = (st) => st === 401 ? 'トークンが無効か期限切れです' : st === 403 ? 'トークンに書き込み権限がありません' : st === 404 ? 'リポジトリが見つかりません（名前か権限を確認）' : `GitHubエラー（${st}）`;
  async function getRemote() {
    const r = await api(PATH);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(errText(r.status));
    const meta = await r.json();
    let text;
    if (meta.content && meta.encoding === 'base64') text = unb64(meta.content);
    else { const raw = await api(PATH, { headers: { Accept: 'application/vnd.github.raw+json' } }); if (!raw.ok) throw new Error(errText(raw.status)); text = await raw.text(); }
    return { sha: meta.sha, data: JSON.parse(text) };
  }
  async function putRemote(sha, reason) {
    const snap = snapshotOf(db);
    const body = JSON.stringify({ app: 'shunkan', exported: new Date().toISOString(), version: db.version, ...snap }, null, 1);
    const r = await api(PATH, { method: 'PUT', body: JSON.stringify({ message: `sync ${new Date().toISOString()} (${db.cards.length} cards, ${reason})`, content: b64(body), ...(sha ? { sha } : {}) }) });
    if (r.status === 409 || r.status === 422) return 'conflict';
    if (!r.ok) throw new Error(errText(r.status));
    return (await r.json()).content.sha;
  }
  // 同期：クラウドの最新を取り込み → 統合 → 差があれば書き戻す
  async function sync(reason = 'auto') {
    if (!enabled() || !navigator.onLine) return false;
    if (busy) { again = true; return false; }
    busy = true; clearTimeout(timer);
    let ok = false, localChanged = false;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const remote = await getRemote();
        let needPush = cfg.dirty || !remote;
        if (remote && remote.sha !== cfg.sha) {
          const r = mergeInto(remote.data, { persist: false });
          localChanged = localChanged || r.changed;
          needPush = canon() !== canon(remote.data);
        }
        if (!needPush) { cfg.sha = remote ? remote.sha : cfg.sha; ok = true; break; }
        const sha = await putRemote(remote && remote.sha, reason);
        if (sha === 'conflict') continue;
        cfg.sha = sha; cfg.lastPush = Date.now(); ok = true; break;
      }
      if (!ok) throw new Error('同時に更新されたため保存できませんでした。少し待って再試行します');
      cfg.dirty = false; cfg.lastSync = Date.now(); cfg.error = ''; persist();
    } catch (e) {
      cfg.error = e.message || '通信に失敗しました'; persist();
    } finally {
      busy = false;
      if (localChanged) { if (!revealed && !$('#dialog').open) render(); else updateBadges(); }
      refreshStatus();
      if (again) { again = false; schedule(); }
    }
    return ok;
  }
  function schedule(delay = DEBOUNCE) {
    if (!enabled()) return;
    clearTimeout(timer);
    const wait = Math.max(delay, (cfg.lastPush || 0) + MIN_GAP - Date.now());
    timer = setTimeout(() => sync(), wait);
  }
  function markDirty() { if (!enabled()) return; cfg.dirty = true; persist(); schedule(); }
  async function pull() { const r = await getRemote(); if (!r) throw new Error('まだバックアップがありません'); return r.data; }
  async function connect(repo, token) {
    cfg = { repo: repo.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, ''), token: token.trim() };
    const r = await fetch(`https://api.github.com/repos/${cfg.repo}`, { headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/vnd.github+json' } });
    if (!r.ok) { const m = errText(r.status); cfg = {}; persist(); throw new Error(m); }
    const info = await r.json();
    if (!info.private) { cfg = {}; persist(); throw new Error('公開リポジトリには保存できません。非公開のリポジトリを指定してください'); }
    persist();
    const before = db.cards.length;
    const ok = await sync('connect');
    if (!ok) throw new Error(cfg.error || '同期に失敗しました');
    return { added: Math.max(0, db.cards.length - before) };
  }
  function disconnect() { cfg = {}; persist(); clearTimeout(timer); }
  function refreshStatus() { const el = $('#syncStatus'); if (el) el.innerHTML = statusHTML(); updateBadges(); }
  function statusHTML() {
    if (!enabled()) return '未設定';
    if (cfg.error) return `<span style="color:var(--again)">失敗：${esc(cfg.error)}</span>`;
    if (!cfg.lastSync) return '設定済み（まだ同期していません）';
    const d = new Date(cfg.lastSync);
    return `最終同期 ${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}${cfg.dirty ? '（未送信の変更あり）' : ''}`;
  }
  // 開いたとき・画面に戻ったとき・定期的に、他の端末の変更を取り込む。閉じるときは未送信分を送る。
  document.addEventListener('visibilitychange', () => { if (!enabled()) return; if (document.hidden) { if (cfg.dirty) sync('close'); } else sync('focus'); });
  window.addEventListener('online', () => sync('online'));
  setInterval(() => { if (enabled() && !document.hidden) sync('poll'); }, POLL);
  if (enabled()) setTimeout(() => sync('start'), 1500);
  return { enabled, sync, pull, connect, disconnect, markDirty, statusHTML, get cfg() { return cfg; } };
})();
window.cloudRef = cloud;

// ---------- サンプル ----------
function seedSamples() {
  const S = [
    ['', '駅まで歩いて10分くらいです。', "It's about a ten-minute walk to the station.", '「徒歩◯分」は a ◯-minute walk。minute は単数形'],
    ['', 'この件は来週の会議で改めて議論させてください。', "Let me bring this up again at next week's meeting.", 'bring up：話題に出す'],
    ['', '結論から申し上げると、予算の追加は必要ありません。', "To get straight to the point, we don't need any additional budget.", ''],
    ['', '本研究は、日本と北欧の予防接種データベースを比較するものである。', 'This study compares immunization databases in Japan and the Nordic countries.', '論文の目的文は現在形で簡潔に'],
    ['', 'それについては、まだ考えがまとまっていません。', "I haven't made up my mind about that yet.", 'make up one\'s mind：決心する'],
    ['', '', "That's a fair point, but I see it a little differently.", '下書きの例：和文をAIで補完してみてください'],
  ];
  const base = Date.now();
  S.forEach(([, jp, en, note], i) => { const c = newCard({ jp, en, note }); c.created = base + i; db.cards.push(c); });
  save(); updateBadges(); render();
}

// ---------- ルーター ----------
function route() {
  const h = location.hash.replace(/^#/, '') || 'review';
  const [name, qs] = h.split('?');
  const params = {};
  if (qs) for (const [k, val] of new URLSearchParams(qs)) params[k] = val;
  if (params.text) { if (isJP(params.text)) params.jp = params.jp || params.text; else params.en = params.en || params.text; }
  return { name: ['review', 'add', 'list', 'settings'].includes(name) ? name : 'review', params };
}
function render() {
  const r = route();
  $$('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === r.name));
  ({ review: renderReview, add: renderAdd, list: renderList, settings: renderSettings })[r.name](r.params);
  updateBadges();
}
window.addEventListener('hashchange', () => { closeDialog(); render(); window.scrollTo(0, 0); });
document.addEventListener('keydown', (e) => {
  if (route().name !== 'review' || $('#dialog').open || /TEXTAREA|INPUT|SELECT/.test(e.target.tagName)) return;
  if ((e.key === ' ' || e.key === 'Enter') && !revealed && current) { e.preventDefault(); reveal(); }
  else if (revealed && '1234'.includes(e.key)) grade(+e.key);
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && route().name === 'review' && !revealed) render(); });
setInterval(() => { if (route().name === 'review' && !revealed && !$('#dialog').open) renderReview(); updateBadges(); }, 30 * 1000);

if (!store.persistent) {
  const b = $('#banner'); b.hidden = false;
  b.textContent = 'プレビュー表示中：この画面では保存されません。ホーム画面に追加したアプリで使ってください。';
}
if ('serviceWorker' in navigator && store.persistent) {
  try { navigator.serviceWorker.register('./sw.js').catch(() => {}); } catch (e) { /* ignore */ }
}
render();
