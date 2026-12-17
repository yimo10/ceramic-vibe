// [v46] Home page: an endless pixel-art display cabinet with two modes.
//   - Mine: works from the local IndexedDB; can be previewed, edited again or deleted.
//   - Community: public works fetched from GET /api/works; pictures only, read-only.
import { t, getLang, applyI18n, onLang, initLangToggle } from './i18n.js';
import { listWorks, deleteWork, exportAll, importAll } from './store.js';
import { initSfx, sfx, setMuted, isMuted } from './sfx.js';
import { initMixer, initSoundTest } from './mixerui.js';
import { CONTACT_EMAIL } from './config.js';
import { pixelize } from './pixelart.js';

const $ = (s) => document.querySelector(s);
const COLS = () => (window.innerWidth < 520 ? 2 : window.innerWidth < 900 ? 3 : 4);
const COMMUNITY_URL = 'api/works';
// Keep the image on the current origin: strip the scheme/host/port so a LAN-IP URL still resolves when opened from localhost.
const toSameOrigin = (url) => {
  if (!url || !/^https?:\/\//.test(url)) return url;
  try { const u = new URL(url); return u.pathname + (u.search || ''); } catch { return url; }
};
// Old records may have stored the /s/<id> page link instead of the .jpg direct link; fall back to the jpg photo.
const fixImage = (url) => {
  const s = toSameOrigin(url);
  if (/^\/s\/[a-z2-7]{10}$/.test(s)) return s + '.jpg';
  return s;
};

async function main() {
  initSfx();
  // [v16] cabinet music: starts at once if the browser already allows sound, otherwise on the first click / key press
  const startMusic = () => sfx.ambientStart('cabinet');
  if (navigator.userActivation && navigator.userActivation.hasBeenActive) startMusic();
  else { window.addEventListener('pointerdown', startMusic, { once: true }); window.addEventListener('keydown', startMusic, { once: true }); }
  applyI18n();
  initLangToggle($('#btnLang'));
  const shelves = $('#shelves'), sentinel = $('#sentinel'), cabEl = $('#cab');
  const displayName = (w) => w.name || t('untitled');

  let mode = 'mine'; // 'mine' | 'community'
  let works = [];
  let communityError = false;
  let newId = null; try { newId = sessionStorage.getItem('gp-new-work'); sessionStorage.removeItem('gp-new-work'); } catch {}

  // ---- cells ----
  const art = new Map(); // id -> pixel canvas (made once, when the cell is on screen)
  const seen = new IntersectionObserver((es) => {
    for (const e of es) if (e.isIntersecting) { seen.unobserve(e.target); fill(e.target); }
  }, { rootMargin: '200px' });
  async function fill(cell) {
    const w = works.find((x) => x.id === cell.dataset.id); if (!w || !w.thumb) return;
    try {
      let cv = art.get(w.id); if (!cv) { cv = await pixelize(w.thumb, 48); art.set(w.id, cv); }
      const out = cell.querySelector('canvas'); out.width = cv.width; out.height = cv.height;
      out.getContext('2d').drawImage(cv, 0, 0); cell.classList.add('ready');
    } catch (e) { console.warn('[cabinet] pixel art failed', e); }
  }
  // local work: pixelated canvas
  function cellFor(w, i) {
    const c = document.createElement('button'); c.type = 'button'; c.className = 'cell has'; c.dataset.id = w.id;
    c.innerHTML = '<span class="glass"></span><canvas width="48" height="48"></canvas><span class="plaque"></span><span class="spark"></span>';
    c.querySelector('.plaque').textContent = displayName(w);
    c.addEventListener('click', () => { sfx.click(); openPreview(w); });
    c.addEventListener('pointerenter', () => sfx.tick());
    if (w.id === newId) c.classList.add('fresh');
    seen.observe(c); return c;
  }
  // community work: the uploaded picture is shown directly
  function communityCell(w) {
    const c = document.createElement('button'); c.type = 'button'; c.className = 'cell has community'; c.dataset.id = w.id;
    c.innerHTML = '<span class="glass"></span><img alt="" /><span class="plaque"></span>';
    c.querySelector('img').src = fixImage(w.image);
    c.querySelector('.plaque').textContent = displayName(w);
    c.addEventListener('click', () => { sfx.click(); openPreview(w); });
    c.addEventListener('pointerenter', () => sfx.tick());
    return c;
  }
  function emptyCell(first) {
    if (first) { const a = document.createElement('a'); a.className = 'cell slot add'; a.href = 'studio.html'; a.innerHTML = '<span class="glass"></span><b></b>'; a.querySelector('b').textContent = t('cab.new'); return a; }
    const c = document.createElement('div'); c.className = 'cell slot'; c.innerHTML = '<span class="glass"></span>'; return c;
  }
  let rows = 0;
  function addRow() { // one shelf row: works first, then empty compartments (the first empty one is a "+ New piece" link, local mode only)
    const n = COLS(), row = document.createElement('div'); row.className = 'shelf'; row.style.setProperty('--cols', n);
    const isCommunity = mode === 'community';
    for (let i = 0; i < n; i++) {
      const k = rows * n + i;
      row.appendChild(k < works.length ? (works[k].image ? communityCell(works[k]) : cellFor(works[k], k)) : emptyCell(!isCommunity && k === works.length));
    }
    shelves.appendChild(row); rows++;
  }
  function emptyNotice() {
    const d = document.createElement('div'); d.className = 'cab-notice';
    d.textContent = communityError ? t('pub.fail') : t('pub.empty');
    return d;
  }
  function build() {
    shelves.textContent = ''; rows = 0; art.clear();
    if (mode === 'community' && works.length === 0) { shelves.appendChild(emptyNotice()); return; }
    const need = Math.max(3, Math.ceil((works.length + 1) / COLS()) + 1);
    for (let i = 0; i < need; i++) addRow();
  }
  async function refresh() {
    if (mode === 'mine') {
      communityError = false;
      try { works = await listWorks(); } catch (e) { console.warn(e); works = []; }
    } else {
      try {
        const r = await fetch(COMMUNITY_URL);
        if (!r.ok) throw new Error('http ' + r.status);
        works = await r.json(); communityError = false;
      } catch (e) { console.warn(e); works = []; communityError = true; }
    }
    build();
  }

  // ---- tabs ----
  const tabMine = $('#tabMine'), tabCommunity = $('#tabCommunity');
  const setMode = (m) => {
    mode = m;
    tabMine.classList.toggle('active', m === 'mine');
    tabCommunity.classList.toggle('active', m === 'community');
    refresh();
  };
  tabMine.addEventListener('click', () => { sfx.click(); setMode('mine'); });
  tabCommunity.addEventListener('click', () => { sfx.click(); setMode('community'); });

  refresh();
  // endless: whenever the bottom comes into view, add more shelves (local mode only)
  new IntersectionObserver((es) => { if (es[0].isIntersecting && mode === 'mine') for (let i = 0; i < 2; i++) addRow(); }, { rootMargin: '600px' }).observe(sentinel);
  let lastCols = COLS();
  window.addEventListener('resize', () => { const c = COLS(); if (c !== lastCols) { lastCols = c; build(); } });
  onLang(() => {
    shelves.querySelectorAll('.cell.has').forEach((c) => {
      const w = works.find((x) => x.id === c.dataset.id); if (!w) return;
      c.querySelector('.plaque').textContent = displayName(w);
    });
    shelves.querySelectorAll('.slot.add b').forEach((b) => (b.textContent = t('cab.new')));
    const notice = shelves.querySelector('.cab-notice'); if (notice) notice.textContent = communityError ? t('pub.fail') : t('pub.empty');
    paintSound();
  });

  // the new piece drops in with a sparkle
  if (newId) setTimeout(() => { const c = shelves.querySelector('.cell.fresh'); if (c) { cabEl.scrollTop = 0; try { sfx.ding(0.9); setTimeout(() => sfx.star(1), 700); setTimeout(() => sfx.star(2), 880); } catch {} } }, 900);

  // ---- preview ----
  const pv = $('#preview'); let pvWork = null;
  function openPreview(w) {
    pvWork = w;
    const isCommunity = !!w.image;
    $('#pvName').textContent = displayName(w);
    $('#pvImg').src = fixImage(w.image || w.thumb || '');
    $('#pvEdit').hidden = isCommunity;
    $('#pvDelete').hidden = isCommunity;
    $('#pvMeta').textContent = isCommunity
      ? t('pub.authorMeta', { author: w.author || t('pub.authorDefault') })
      : t('preview.created', { date: new Date(w.createdAt || Date.now()).toLocaleDateString(getLang() === 'zh' ? 'zh-CN' : 'en-US') });
    pv.showModal();
  }
  $('#pvClose').addEventListener('click', () => pv.close());
  $('#pvDelete').addEventListener('click', async () => {
    if (!pvWork || pvWork.image) return;
    try { await deleteWork(pvWork.id); } catch (e) { console.warn(e); return; }
    works = works.filter((x) => x.id !== pvWork.id); art.delete(pvWork.id); pvWork = null; pv.close(); build();
  });

  // ---- panels ----
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => document.getElementById(b.dataset.close).close()));
  const aboutDlg = $('#aboutDlg'), msgDlg = $('#msgDlg');
  $('#btnAbout').addEventListener('click', () => { $('#aboutMsg').textContent = ''; aboutDlg.showModal(); });
  $('#btnMsg').addEventListener('click', () => { $('#msgNote').textContent = CONTACT_EMAIL ? '' : t('msg.local'); msgDlg.showModal(); });
  $('#msgSend').addEventListener('click', () => {
    const text = $('#msgText').value.trim();
    if (!text) { $('#msgNote').textContent = t('msg.empty'); return; }
    if (CONTACT_EMAIL) location.href = 'mailto:' + CONTACT_EMAIL + '?subject=' + encodeURIComponent(t('brand')) + '&body=' + encodeURIComponent(text);
    else { try { const all = JSON.parse(localStorage.getItem('gp-messages') || '[]'); all.push({ t: Date.now(), text }); localStorage.setItem('gp-messages', JSON.stringify(all.slice(-50))); } catch {} }
    $('#msgText').value = ''; $('#msgNote').textContent = t('msg.sent');
  });
  $('#btnExport').addEventListener('click', async () => {
    const txt = await exportAll();
    if (!JSON.parse(txt).works.length) { $('#aboutMsg').textContent = t('about.exportEmpty'); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'application/json' })); a.download = 'tao-cabinet-works.json';
    document.body.appendChild(a); a.click(); a.remove();
  });
  $('#btnImport').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { const n = await importAll(await f.text()); $('#aboutMsg').textContent = t('about.imported', { n }); setTimeout(() => location.reload(), 900); } catch { $('#aboutMsg').textContent = t('about.importFail'); }
    e.target.value = '';
  });
  const btnSound = $('#btnSound');
  function paintSound() { btnSound.textContent = t(isMuted() ? 'nav.soundOff' : 'nav.soundOn'); }
  btnSound.addEventListener('click', () => { setMuted(!isMuted()); paintSound(); sfx.click(); });
  initMixer($('#btnMix'), { onMute: paintSound }); if (location.search.includes('sound')) initSoundTest();
  paintSound();
}

main();
//（注：内容由AI生成）
