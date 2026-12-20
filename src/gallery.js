// [v46] Home page: an endless pixel-art display cabinet with two modes.
//   - Mine: works from the local IndexedDB; can be previewed, edited again or deleted.
//   - Community: public works fetched from GET /api/works; pictures only, read-only.
import { t, getLang, applyI18n, onLang, initLangToggle } from './i18n.js';
import { askConfirm } from './confirm.js'; // [v54] shared custom confirm dialog
import { listWorks, putWork, deleteWork, exportAll, importAll, getPubCreds, removePubCred, addPubCred } from './store.js';
import { initSfx, sfx, setMuted, isMuted } from './sfx.js';
import { initMixer, initSoundTest } from './mixerui.js';
import { CONTACT_EMAIL, SHARE_ENDPOINT } from './config.js';
import { loadImage, uploadPhoto } from './kiln.js';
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
  let localWorks = []; // local IndexedDB records, kept so the community view can tell which piece belongs to this device
  let pubCreds = [];  // standalone public receipts, survive even after the local work record is deleted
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
  // Normalize a name before comparing: trim, drop all spaces, ignore case. Covers stray spaces / full-width
  // spacing / capitalization differences between the saved record and the public ledger.
  const normName = (s) => String(s || '').trim().replace(/\s+/g, '').toLowerCase();
  // Match a public ledger piece to this device: a local work record first (exact pubId, then same normalized name),
  // then a standalone public receipt (kept after the local work is deleted). Unnamed pieces are not matched by name.
  function matchLocal(pub) {
    if (!normName(pub.name)) return null;
    const local = localWorks.find((l) => l.pubId === pub.id)
      || localWorks.find((l) => normName(l.name) === normName(pub.name));
    if (local) return { local, cred: null };
    const cred = pubCreds.find((c) => c.pubId === pub.id || normName(c.name) === normName(pub.name));
    return cred ? { local: null, cred } : null;
  }
  async function refresh() {
    communityError = false;
    try { localWorks = await listWorks(); } catch (e) { console.warn(e); localWorks = []; }
    try { pubCreds = getPubCreds(); } catch (e) { console.warn(e); pubCreds = []; }
    if (mode === 'community') {
      try {
        const r = await fetch(COMMUNITY_URL);
        if (!r.ok) throw new Error('http ' + r.status);
        works = await r.json();
        works.forEach((w) => { const m = matchLocal(w); w._local = (m && m.local) || undefined; w._cred = (m && m.cred) || undefined; w._mine = !!m; });
      } catch (e) { console.warn(e); works = []; communityError = true; }
    } else {
      // mine mode: also check the ledger so older local pieces that were once public (and never stored a pubId) can still be recognised
      try {
        const r = await fetch(COMMUNITY_URL);
        if (r.ok) {
          const pub = await r.json();
          localWorks.forEach((l) => {
            const hit = pub.find((p) => p.id === l.pubId || (normName(l.name) && normName(p.name) === normName(l.name)));
            if (hit) { l._mine = true; if (!l.pubId) l.pubId = hit.id; }
          });
        }
      } catch (e) { console.warn(e); }
      works = localWorks;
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
    const mine = !!(w.pubId || w._mine); // this device owns the piece (local record with pubId, or a matched community piece)
    $('#pvName').textContent = displayName(w);
    $('#pvImg').src = fixImage(w.image || w.thumb || '');
    $('#pvEdit').hidden = isCommunity;
    // carry the local work id so the studio restores the saved state instead of a fresh lump
    $('#pvEdit').href = isCommunity ? 'studio.html' : 'studio.html?id=' + encodeURIComponent(w.id);
    $('#pvDelete').hidden = isCommunity;
    $('#pvPublish').hidden = isCommunity || !!w.pubId; // local piece that is not public yet
    $('#pvUnpub').hidden = !mine;
    $('#pvMeta').textContent = isCommunity
      ? t('pub.authorMeta', { author: w.author || t('pub.authorDefault') })
      : t('preview.created', { date: new Date(w.createdAt || Date.now()).toLocaleDateString(getLang() === 'zh' ? 'zh-CN' : 'en-US') });
    pv.showModal();
  }
  $('#pvClose').addEventListener('click', () => pv.close());
  function toast(msg) {
    let el = document.querySelector('.toast');
    if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); }
    el.textContent = msg; el.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('show'), 1800);
  }
  // Publish a local piece to the public gallery (same flow as the studio save dialog): cream backdrop, upload, register.
  async function publishLocal(rec) {
    const author = (localStorage.getItem('gp-author') || '').trim().slice(0, 24);
    const img = await loadImage(rec.thumb);
    const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
    const g = cv.getContext('2d');
    g.fillStyle = '#f0e6d5'; g.fillRect(0, 0, cv.width, cv.height);
    g.drawImage(img, 0, 0);
    const share = await uploadPhoto(cv, new URL(SHARE_ENDPOINT, location.href).href);
    if (!share) throw new Error('no-share');
    const r = await fetch(new URL('api/works', location.href).href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: rec.name, author, image: share.image || share.url })
    });
    if (!r.ok) throw new Error('http ' + r.status);
    const j = await r.json();
    return { pubId: j.id, author, image: share.image || share.url };
  }
  // Publish the local piece from the cabinet (no studio detour).
  $('#pvPublish').addEventListener('click', async () => {
    if (!pvWork || pvWork.image || pvWork.pubId) return;
    if (!(await askConfirm(t('pub.publishConfirm', { name: displayName(pvWork) })))) return;
    const btn = $('#pvPublish');
    btn.disabled = true; btn.textContent = t('pub.publishing');
    try {
      const pub = await publishLocal(pvWork);
      pvWork.pubId = pub.pubId;
      addPubCred({ pubId: pub.pubId, name: pvWork.name, author: pub.author, image: pub.image, createdAt: Date.now() });
      await putWork(pvWork);
      toast(t('pub.publishDone'));
      pv.close(); refresh();
    } catch (e) {
      console.warn(e); toast(t('pub.fail'));
      btn.disabled = false; btn.textContent = t('pub.publish');
    }
  });
  // Unpublish: remove this piece from the public gallery, keep the local copy on this device.
  $('#pvUnpub').addEventListener('click', async () => {
    if (!pvWork) return;
    const ledgerId = pvWork.pubId || pvWork.id; // a community record's id is already the ledger id
    if (!ledgerId) return;
    if (!(await askConfirm(t('pub.unpublishConfirm', { name: displayName(pvWork) })))) return;
    try {
      const r = await fetch('api/works/' + ledgerId, { method: 'DELETE' });
      if (!r.ok) throw new Error('http ' + r.status);
      const localRec = pvWork._local || (pvWork.pubId ? pvWork : null);
      if (localRec) { delete localRec.pubId; try { await putWork(localRec); } catch (e) { console.warn(e); } }
      removePubCred(ledgerId); // drop the standalone receipt too
      toast(t('pub.unpublishDone'));
      pv.close(); refresh();
    } catch (e) { console.warn(e); toast(t('pub.unpublishFail')); }
  });
  $('#pvDelete').addEventListener('click', async () => {
    if (!pvWork || pvWork.image) return;
    if (!(await askConfirm(t('preview.deleteConfirm', { name: displayName(pvWork) })))) return;
    // If it was public, take it off the public gallery too before deleting the local copy.
    if (pvWork.pubId) {
      try { await fetch('api/works/' + pvWork.pubId, { method: 'DELETE' }); } catch (e) { console.warn(e); }
      removePubCred(pvWork.pubId);
    }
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
