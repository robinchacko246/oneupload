const $ = (s) => document.querySelector(s);
// Language helper: tr('മലയാളം', 'English'). English unless the user picked Malayalam.
const tr = (ml, en) => (window.LANG === 'ml' ? ml : en);
const $$ = (s) => [...document.querySelectorAll(s)];
// Build URLs from the origin so the page also works when opened as http://user:pass@host/
const api = (p) => new URL(p, location.origin).toString();
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(bytes > 100 * 1024 * 1024 ? 0 : 1)} MB`;

// Any API call that comes back 401 means the login expired: go to the login page.
async function apiFetch(path, options) {
  const res = await fetch(api(path), { credentials: 'same-origin', ...options });
  if (res.status === 401) {
    location.href = `/login.html?next=${encodeURIComponent(location.pathname)}`;
    throw new Error('Login required');
  }
  return res;
}

// ---------- icons ----------
const ICONS = {
  youtube: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M9.5 7.8v8.4L16.5 12z"/></svg>',
  instagram:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="16" height="16" rx="5"/><circle cx="12" cy="12" r="3.6"/><circle cx="16.9" cy="7.1" r="1" fill="currentColor" stroke="none"/></svg>',
  facebook:
    '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13.4 20v-7h2.4l.4-2.8h-2.8V8.4c0-.8.2-1.4 1.4-1.4h1.5V4.5c-.3 0-1.1-.1-2.1-.1-2.1 0-3.5 1.3-3.5 3.6v2.1H8.3V13h2.4v7z"/></svg>',
  rocket:
    '<svg class="rocket" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 15c-1.5 1.3-2 4-2 4s2.7-.5 4-2"/><path d="M9 18l-3-3c.9-3.6 3.4-8.4 9-11 1.3 0 2.7 1.3 2.7 2.7-2.6 5.6-7.4 8.1-11 9z" fill="rgba(255,255,255,.12)"/><circle cx="14.5" cy="9.5" r="1.6"/><path d="M8.6 10.6L5 10l2-3h4M13.4 15.4L14 19l3-2v-4"/></svg>',
  check:
    '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#34d399"/><path d="M7 12.5l3.2 3.2L17 9" fill="none" stroke="#06281c" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  cross:
    '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#f87171"/><path d="M8.5 8.5l7 7M15.5 8.5l-7 7" stroke="#3b0a0a" stroke-width="2.6" stroke-linecap="round"/></svg>',
  spin: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#1a1a26"/><circle cx="12" cy="12" r="7" fill="none" stroke="#fbbf24" stroke-width="3" stroke-dasharray="30 14" stroke-linecap="round"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.9s" repeatCount="indefinite"/></circle></svg>',
};
const PI_CLASS = { youtube: 'yt', instagram: 'ig', facebook: 'fb' };
const NAMES = { youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook' };
const fillIcons = (root = document) =>
  root.querySelectorAll('[data-icon]').forEach((el) => {
    if (!el.innerHTML.trim()) el.innerHTML = ICONS[el.dataset.icon] || '';
  });
fillIcons();

// ---------- banner ----------
function showBanner(text, isError = false) {
  const banner = $('#banner');
  banner.hidden = false;
  banner.classList.toggle('error', isError);
  banner.textContent = text;
}
const params = new URLSearchParams(location.search);
if (params.get('error')) showBanner(params.get('error'), true);
else if (params.get('connected')) showBanner(`${params.get('connected')} connected ✓`);
const pendingPick = params.get('pick');
const pendingJoin = params.get('join');
if (params.size) history.replaceState(null, '', `/${location.hash}`);

$('#logout').addEventListener('click', async () => {
  await fetch(api('/api/logout'), { method: 'POST' });
  location.href = '/login.html';
});

// ---------- user & channels ----------
let status = {};
let channels = []; // channels of the selected client (all when no client is selected)
let allChannels = [];
let workspaces = [];
let musicTracks = []; // built-in music (loaded from /music/tracks.json)
let musicAudio = null;
let currentWs = ''; // the client filter was replaced by client folders in the sidebar
localStorage.removeItem('oneupload.ws');
let channelHealth = {}; // channel id -> { ok, error } (is the login still working?)
const chanById = (id) => allChannels.find((c) => c.id === id) || channels.find((c) => c.id === id);

// Round avatar with a small platform badge. `c` is a channel or a post target.
function avatar(c, size = '') {
  const platform = c.platform;
  const name = c.name || c.channelName || NAMES[platform] || '?';
  const letter = esc(name.replace(/^@/, '').slice(0, 1).toUpperCase() || '?');
  const img = c.avatar
    ? `<img src="${esc(c.avatar)}" alt="" referrerpolicy="no-referrer" data-letter="${letter}" />`
    : `<span class="ph">${letter}</span>`;
  return `<span class="cav ${size}" title="${esc(name)} · ${NAMES[platform] || ''}">${img}<span class="pi pb ${PI_CLASS[platform]}">${ICONS[platform] || ''}</span></span>`;
}

// Profile pictures from Instagram/Facebook links expire: fall back to the first letter.
document.addEventListener(
  'error',
  (e) => {
    const img = e.target;
    if (img.tagName !== 'IMG' || !img.closest('.cav')) return;
    const ph = document.createElement('span');
    ph.className = 'ph';
    ph.textContent = img.dataset.letter || '?';
    img.replaceWith(ph);
  },
  true,
);

const channelLabel = (c) => (c.platform === 'instagram' ? `@${c.username || c.name}` : c.name);

async function loadStatus() {
  const s = await apiFetch('/api/status').then((r) => r.json());
  status = s;
  applyRole(s.me || { role: 'owner' });
  $('#verifyBar').hidden = s.me?.emailVerified !== false;
  allChannels = s.channels || [];
  applyWs();
  if (s.storageWarning) showBanner(s.storageWarning, true);
  const who = s.user?.name || s.user?.email || '';
  $('#meName').textContent = who;
  $('#meAvatar').textContent = (who.trim()[0] || '?').toUpperCase();
  renderChannelPicker();
  renderChannelMini();
  renderChannelList();
  renderSideChannels();
  if (!$('[data-view="channel"].view').hidden) renderChannelView();
  if (rules.length) renderRules(); // rule names come from the channel list
  if (!channels.length && !location.hash) location.hash = '#channels';
}

function renderChannelMini() {
  $('#channelMini').innerHTML = channels.length
    ? channels.map((c) => avatar(c)).join('') + `<a class="btn small" href="#channels">＋ Add</a>`
    : `<div class="empty" style="padding:8px">${tr('Channels ഒന്നുമില്ല. <a href="#channels">ചേർക്കൂ →</a>', 'No channels yet. <a href="#channels">Add one →</a>')}</div>`;
}

// ---------- composer: which channels to post to (remembered per device) ----------
const CHANNEL_KEY = 'oneupload.channels';
function savedChannelIds() {
  try {
    const v = JSON.parse(localStorage.getItem(CHANNEL_KEY));
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function renderChannelPicker() {
  const box = $('#channelPicker');
  if (!channels.length) {
    box.innerHTML = `<div class="picker-empty">${tr('ആദ്യം ഒരു channel ചേർക്കൂ', 'Add a channel first')} → <a href="#channels">Channels</a></div>`;
    return updatePickedCount();
  }
  const saved = savedChannelIds();
  box.innerHTML = channels
    .map((c) => {
      const on = saved ? saved.includes(c.id) : c.platform !== 'facebook';
      return `<label class="chpick" title="${esc(channelLabel(c))}">
        <input type="checkbox" name="channels" value="${esc(c.id)}" data-platform="${c.platform}" ${on ? 'checked' : ''} />
        ${avatar(c)}<span class="tick">✓</span><small>${esc(channelLabel(c))}</small>
      </label>`;
    })
    .join('');
  setPhotoUi(photoMode());
  updatePickedCount();
}

function pickedChannels() {
  return $$('input[name=channels]:checked:not(:disabled)').map((i) => chanById(i.value)).filter(Boolean);
}

function updatePickedCount() {
  const n = pickedChannels().length;
  $('#pickedCount').textContent = channels.length ? `· ${n} / ${channels.length} selected` : '';
}

$('#channelPicker').addEventListener('change', () => {
  const ticked = $$('input[name=channels]:checked').map((x) => x.value);
  localStorage.setItem(CHANNEL_KEY, JSON.stringify(ticked));
  updatePickedCount();
});

// ---------- Channels page ----------
function renderChannelList() {
  const order = { youtube: 0, instagram: 1, facebook: 2 };
  const list = [...allChannels].sort((a, b) => order[a.platform] - order[b.platform]);
  $('#channelList').innerHTML = list.length
    ? list
        .map((c) => {
          const reconnect = c.platform === 'youtube' ? '/auth/google' : '/auth/facebook';
          const sub = [NAMES[c.platform], c.platform === 'instagram' && c.info?.pageName ? `Page: ${c.info.pageName}` : '', c.canDelete ? '' : tr('⚠️ delete permission ഇല്ല — Reconnect ചെയ്യൂ', '⚠️ no delete permission — Reconnect')]
            .filter(Boolean)
            .join(' · ');
          const ws = workspaces.find((w) => w.id === c.workspaceId);
          return `<div class="chrow">${avatar(c)}
            <span class="txt"><b>${esc(channelLabel(c))}</b><small>${esc(sub)}${ws ? ` · <span class="ws-tag">${esc(ws.name)}</span>` : ''}</small></span>
            <span class="acts"><a class="btn small" href="${reconnect}">Reconnect</a>
              <button class="btn small ghost" data-remove-channel="${esc(c.id)}">Remove</button></span>
          </div>`;
        })
        .join('')
    : `<div class="empty"><span class="big">🔗</span>${tr('ഇതുവരെ channels ഇല്ല. മുകളിൽ നിന്ന് YouTube / Instagram / Facebook ചേർക്കൂ.', 'No channels yet. Connect YouTube / Instagram / Facebook above.')}</div>`;
}

$('#channelList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-remove-channel]');
  if (!btn) return;
  const c = chanById(btn.dataset.removeChannel);
  const ok = await askConfirm({
    icon: avatar(c),
    title: tr(`${channelLabel(c)} മാറ്റണോ?`, `Remove ${channelLabel(c)}?`),
    text: tr('ഈ channel app-ൽ നിന്ന് മാറും. ഇതിനകം post ചെയ്തവ അവിടെ തന്നെ ഉണ്ടാവും. Schedule ചെയ്തവ ഈ channel-ലേക്ക് പോവില്ല.', 'The channel is removed from the app and its access tokens are deleted. Posts already published stay where they are. Scheduled posts will not go to this channel.'),
    yes: 'Remove',
  });
  if (!ok) return;
  await apiFetch(`/api/channels/${encodeURIComponent(c.id)}/delete`, { method: 'POST' });
  toast('Channel removed');
  loadStatus();
});

// After Facebook login: choose which Instagram accounts / Pages to add.
async function openPicker(id) {
  const res = await apiFetch(`/api/connect/${encodeURIComponent(id)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return showBanner(data.error || 'Could not load accounts', true);
  const row = (kind, value, title, sub, pic, connected) => `
    <label class="pick-row ${connected ? 'disabled' : ''}">
      <input type="checkbox" name="pick-${kind}" value="${esc(value)}" ${connected ? 'checked disabled' : kind === 'instagram' ? 'checked' : ''} />
      ${avatar({ platform: kind, name: title, avatar: pic })}
      <span class="txt"><b>${esc(title)}</b><small>${esc(sub)}${connected ? ' · already added' : ''}</small></span>
    </label>`;
  $('#pickerList').innerHTML =
    data.options
      .map(
        (o) =>
          (o.ig ? row('instagram', o.ig.id, `@${o.ig.username}`, `Instagram · ${o.pageName}`, o.ig.picture, o.ig.connected) : '') +
          row('facebook', o.pageId, o.pageName, 'Facebook Page', o.pagePicture, o.pageConnected),
      )
      .join('') || `<div class="empty">${tr('Accounts ഒന്നും കിട്ടിയില്ല', 'No accounts found')}</div>`;
  $('#picker').hidden = false;
  $('#pickerForm').onsubmit = async (e) => {
    e.preventDefault();
    const pick = (kind) => $$(`input[name=pick-${kind}]:checked:not(:disabled)`).map((i) => i.value);
    const r = await apiFetch(`/api/connect/${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instagram: pick('instagram'), facebook: pick('facebook') }),
    });
    const out = await r.json().catch(() => ({}));
    $('#picker').hidden = true;
    if (!r.ok) return toast(out.error || 'Could not add', true);
    toast(out.added ? `${out.added} channel${out.added > 1 ? 's' : ''} added ✓` : 'Updated ✓');
    loadStatus();
  };
}
$('#pickerCancel').addEventListener('click', () => ($('#picker').hidden = true));



// ---------- file picking ----------
const drop = $('#drop');
const input = $('#video');
const preview = $('#preview');

function showFile(file) {
  if (!file) return;
  drop.classList.add('has-file');
  $('#dropEmpty').hidden = true;
  $('#dropFile').hidden = false;
  $('#fileName').textContent = file.name;
  const tooBig = status.maxVideoBytes && file.size > status.maxVideoBytes;
  $('#fileTags').innerHTML = `<span class="tag ${tooBig ? 'bad' : ''}">${mb(file.size)}${tooBig ? tr(' · 300 MB-യിൽ കൂടുതൽ', ' · over 300 MB') : ''}</span>`;
  preview.src = URL.createObjectURL(file);
  preview.play().catch(() => {});
  resetCover(true);
  preview.onloadedmetadata = () => {
    const vertical = preview.videoHeight > preview.videoWidth;
    const short = preview.duration <= 90;
    document.querySelector(`input[name=type][value=${vertical && short ? 'reel' : 'video'}]`).checked = true;
    const secs = Math.round(preview.duration);
    $('#fileTags').insertAdjacentHTML(
      'beforeend',
      `<span class="tag">${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}</span><span class="tag">${vertical ? 'Vertical' : 'Horizontal'}</span>`,
    );
  };
}

function clearFile() {
  resetCover(false);
  picked = [];
  thumbUrls.forEach((u) => URL.revokeObjectURL(u));
  thumbUrls = [];
  drop.classList.remove('has-file');
  $('#dropEmpty').hidden = false;
  $('#dropFile').hidden = true;
  $('#mediaGrid').hidden = true;
  preview.pause();
  preview.removeAttribute('src');
  input.value = '';
  setPhotoUi(false);
}

// ---------- picked files: one video, or 1–10 photos/videos (carousel) ----------
let picked = [];
let thumbUrls = [];
let addingMore = false;
const isImage = (f) => f.type.startsWith('image/');
const isVideo = (f) => f.type.startsWith('video/');
const photoMode = () => picked.length > 1 || (picked.length === 1 && isImage(picked[0]));

function takeFiles(files) {
  let list = [...files].filter((f) => isImage(f) || isVideo(f));
  if (!list.length) return toast('Choose a video or photos', true);
  if (addingMore) list = [...picked, ...list];
  addingMore = false;
  if (list.length > 10) toast('A carousel can have up to 10 items. The first 10 were kept.', true);
  picked = list.slice(0, 10);
  renderPicked();
}

// Photo posts can't go to YouTube, so its tile is switched off while photos are picked.
const typeRadio = (v) => document.querySelector(`input[name=type][value=${v}]`);
const isStory = () => typeRadio('story').checked;
function setPhotoUi(on) {
  // Story: one photo or video, Instagram only.
  typeRadio('story').disabled = picked.length > 1;
  if (isStory() && picked.length > 1) typeRadio('photo').checked = true;
  const story = isStory();
  typeRadio('photo').disabled = !on;
  ['reel', 'video'].forEach((v) => (typeRadio(v).disabled = on));
  if (on && !story) typeRadio('photo').checked = true;
  else if (!on && typeRadio('photo').checked) typeRadio('reel').checked = true;
  // Channels that can't take this post are switched off.
  $$('input[name=channels]').forEach((i) => {
    const p = i.dataset.platform;
    const off = p === 'youtube' && (story || on);
    i.disabled = off;
    i.closest('.chpick').title = !off
      ? channelLabel(chanById(i.value) || {})
      : story
        ? tr('YouTube-ൽ Story ഇല്ല', 'YouTube does not take stories')
        : tr('YouTube photo posts സ്വീകരിക്കില്ല', 'YouTube does not accept photo posts');
  });
  $('#storyNote').hidden = !story;
  $('#firstCommentGroup').hidden = story;
  updateMusicUi();
  updatePickedCount?.();
}
// Music only for one photo posted as a photo post or a story.
function updateMusicUi() {
  const ok = picked.length === 1 && isImage(picked[0]) && (isStory() || typeRadio('photo').checked);
  $('#musicGroup').hidden = !ok || !musicTracks.length;
  if (!ok) $('#musicSelect').value = '';
}
$$('input[name=type]').forEach((r) => r.addEventListener('change', () => setPhotoUi(photoMode())));

function renderPicked() {
  thumbUrls.forEach((u) => URL.revokeObjectURL(u));
  thumbUrls = [];
  if (!picked.length) return clearFile();
  drop.classList.add('has-file');
  $('#dropEmpty').hidden = true;
  if (!photoMode()) {
    $('#mediaGrid').hidden = true;
    setPhotoUi(false);
    showFile(picked[0]);
    return;
  }
  $('#dropFile').hidden = true;
  preview.pause();
  setPhotoUi(true);
  const total = picked.reduce((n, f) => n + f.size, 0);
  const grid = $('#mediaGrid');
  grid.hidden = false;
  grid.innerHTML =
    picked
      .map((f, i) => {
        const url = URL.createObjectURL(f);
        thumbUrls.push(url);
        const media = isVideo(f) ? `<video src="${url}" muted playsinline></video><span class="vbadge">▶</span>` : `<img src="${url}" alt="" />`;
        return `<div class="thumb">${media}<span class="num">${i + 1}</span>
          <div class="tbtns">
            <button type="button" data-move="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move left">‹</button>
            <button type="button" data-drop="${i}" aria-label="Remove">✕</button>
            <button type="button" data-move="${i}" data-dir="1" ${i === picked.length - 1 ? 'disabled' : ''} aria-label="Move right">›</button>
          </div></div>`;
      })
      .join('') +
    (picked.length < 10 ? '<button type="button" class="thumb add" data-add="1">＋<small>Add</small></button>' : '') +
    `<div class="grid-info">${picked.length === 1 ? 'Photo post' : `Carousel · ${picked.length} items`} · ${mb(total)}${
      total > (status.maxVideoBytes || Infinity) ? ` · <b style="color:var(--err)">${tr('300 MB-യിൽ കൂടുതൽ', 'over 300 MB')}</b>` : ''
    }<br><small class="muted">${tr('Instagram-നായി photos 4:5 – 1.91:1 ratio-യിലേക്ക് crop ചെയ്യും', 'Photos are cropped to a 4:5 – 1.91:1 ratio for Instagram')}</small></div>`;
}

$('#mediaGrid').addEventListener('click', (e) => {
  e.preventDefault(); // don't let the surrounding label open the file picker
  const move = e.target.closest('[data-move]');
  const del = e.target.closest('[data-drop]');
  const add = e.target.closest('[data-add]');
  if (move) {
    const i = Number(move.dataset.move);
    const j = i + Number(move.dataset.dir);
    [picked[i], picked[j]] = [picked[j], picked[i]];
    renderPicked();
  } else if (del) {
    picked.splice(Number(del.dataset.drop), 1);
    renderPicked();
  } else if (add) {
    addingMore = true;
    input.click();
  }
});

$('#change').addEventListener('click', (e) => {
  e.preventDefault();
  input.click();
});
input.addEventListener('change', () => {
  if (input.files.length) takeFiles(input.files);
  else addingMore = false;
  input.value = '';
});
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => {
  if (e.dataTransfer.files.length) takeFiles(e.dataTransfer.files);
});

const caption = document.querySelector('textarea[name=caption]');
caption.addEventListener('input', () => ($('#capCount').textContent = `${caption.value.length} / 2200`));

function resetForm(form) {
  form.reset();
  clearFile();
  renderChannelPicker();
  $('#capCount').textContent = '0 / 2200';
  applyDefaults();
  updateWhen();
}

// ---------- upload animation ----------
const overlay = {
  el: $('#overlay'),
  ring: $('#ringFill'),
  circumference: 2 * Math.PI * 95,
  jobId: null,
  timer: null,

  // list: channels (or post targets) with { id, platform, name/channelName, avatar }.
  open(list) {
    this.jobId = null;
    this.el.hidden = false;
    $('#orbit').classList.remove('done');
    $('#hideOverlay').hidden = true;
    $('#doneOverlay').hidden = true;
    $('#targets').innerHTML = list
      .map(
        (c) => `<div class="target waiting" data-p="${esc(c.id)}">
          <span class="tav">${avatar(c)}<span class="badge">${ICONS.spin}</span></span>
          <small>Waiting</small></div>`,
      )
      .join('');
    this.progress(0, 'Uploading…', tr('Video അയക്കുന്നു', 'Sending the video'));
  },

  progress(pct, title, text) {
    const p = Math.max(0, Math.min(100, pct));
    this.ring.style.strokeDashoffset = String(this.circumference * (1 - p / 100));
    $('#center').innerHTML = `<div class="pct">${Math.round(p)}<small>%</small></div>`;
    if (title) $('#stageTitle').textContent = title;
    if (text) $('#stageText').textContent = text;
  },

  // A scheduled post or draft was saved (nothing is posted yet).
  saved(job) {
    this.ring.style.strokeDashoffset = '0';
    $('#orbit').classList.add('done');
    const scheduled = job.status === 'scheduled';
    $('#center').innerHTML = `<div style="font-size:60px;line-height:1">${scheduled ? '📅' : '📝'}</div>`;
    $('#stageTitle').textContent = scheduled ? 'Scheduled!' : 'Draft saved';
    $('#stageText').textContent = scheduled
      ? tr(`${fmtWhen(job.scheduledAt)}-ന് ഓട്ടോമാറ്റിക്കായി post ആവും`, `Will be posted automatically on ${fmtWhen(job.scheduledAt)}`)
      : tr('Queue → Drafts-ൽ നിന്ന് എപ്പോൾ വേണമെങ്കിലും post ചെയ്യാം', 'Post it any time from Queue → Drafts');
    $$('#targets .target').forEach((t) => {
      t.className = 'target done';
      t.querySelector('.badge').innerHTML = ICONS.check;
      t.querySelector('small').textContent = scheduled ? 'Scheduled' : 'Draft';
    });
    $('#hideOverlay').hidden = true;
    $('#doneOverlay').hidden = false;
    if (scheduled) confetti();
  },

  launch(jobId) {
    this.jobId = jobId;
    this.ring.style.strokeDashoffset = '0';
    $('#center').innerHTML = ICONS.rocket;
    $('#stageTitle').textContent = 'Posting…';
    $('#stageText').textContent = tr('Channels-ലേക്ക് അയക്കുന്നു', 'Publishing to your channels');
    $('#hideOverlay').hidden = false;
    this.poll();
  },

  async poll() {
    clearTimeout(this.timer);
    if (!this.jobId || this.el.hidden) return;
    let job;
    try {
      job = await apiFetch(`/api/jobs/${this.jobId}`).then((r) => r.json());
    } catch {
      this.timer = setTimeout(() => this.poll(), 3000);
      return;
    }
    const entries = Object.entries(job.platforms || {});
    for (const [p, s] of entries) {
      const t = $(`.target[data-p="${p}"]`);
      if (!t) continue;
      const state = s.state === 'pending' ? 'waiting' : s.state;
      if (!t.classList.contains(state)) {
        t.className = `target ${state}`;
        t.querySelector('.badge').innerHTML = state === 'done' ? ICONS.check : state === 'error' ? ICONS.cross : ICONS.spin;
      }
      const label =
        state === 'done' ? 'Posted ✓' : state === 'error' ? 'Failed' : s.progress ? `${s.progress}%` : s.message || 'Working';
      t.querySelector('small').textContent = label;
      t.title = s.message || '';
    }
    const finished = entries.length && entries.every(([, s]) => s.state === 'done' || s.state === 'error');
    if (!finished) {
      const running = entries.find(([, s]) => s.state === 'running');
      if (running) $('#stageText').textContent = `${running[1].channelName || NAMES[running[1].platform]}: ${running[1].message || 'Working'}`;
      this.timer = setTimeout(() => this.poll(), 2000);
      return;
    }
    const failed = entries.filter(([, s]) => s.state === 'error');
    $('#orbit').classList.add('done');
    $('#hideOverlay').hidden = true;
    $('#doneOverlay').hidden = false;
    if (!failed.length) {
      $('#center').innerHTML = `<div style="font-size:64px;line-height:1">🎉</div>`;
      $('#stageTitle').textContent = tr('എല്ലായിടത്തും പോസ്റ്റ് ആയി!', 'Posted everywhere!');
      $('#stageText').textContent = tr('എല്ലാ channels-ലും post ആയി', 'Your post is live on every selected channel');
      confetti();
    } else {
      $('#center').innerHTML = `<div style="font-size:56px;line-height:1">⚠️</div>`;
      $('#stageTitle').textContent = `${failed.map(([, s]) => s.channelName || NAMES[s.platform]).join(', ')} failed`;
      $('#stageText').textContent = failed[0][1].message || 'Something went wrong';
    }
    loadJobs();
  },

  close() {
    clearTimeout(this.timer);
    this.el.hidden = true;
    loadJobs();
  },
};
$('#hideOverlay').addEventListener('click', () => overlay.close());
$('#doneOverlay').addEventListener('click', () => overlay.close());

function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = document.createElement('div');
  box.className = 'confetti';
  const colors = ['#8b6cff', '#ff4f9a', '#ffb547', '#34d399', '#60a5fa', '#ffffff'];
  for (let i = 0; i < 90; i++) {
    const c = document.createElement('i');
    c.style.left = `${Math.random() * 100}%`;
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = `${1.8 + Math.random() * 1.8}s`;
    c.style.animationDelay = `${Math.random() * 0.5}s`;
    c.style.transform = `rotate(${Math.random() * 360}deg)`;
    box.appendChild(c);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 4500);
}

// ---------- sending ----------
// Local server: send the video straight to it.
function sendDirect(data, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', api('/api/upload'));
    xhr.upload.onprogress = (ev) => ev.lengthComputable && onProgress((ev.loaded / ev.total) * 100);
    xhr.onload = () => {
      let res = {};
      try { res = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status === 401) location.href = '/login.html';
      if (xhr.status !== 200) reject(new Error(res.error || `Upload failed (${xhr.status})`));
      else resolve(res);
    };
    xhr.onerror = () => reject(new Error('Network error'));
    xhr.send(data);
  });
}

// Vercel: upload the video to storage (R2 or Vercel Blob) first (Vercel itself only accepts 4.5 MB per request),
// then tell the server where it is.
async function uploadToBlob(file, onProgress, folder = 'uploads') {
  if (status.uploadBackend === 'r2') return uploadToR2(file, onProgress, folder);
  const { upload } = await import('https://esm.sh/@vercel/blob@2.9.0/client');
  const safeName = file.name.replace(/[^\w.\-]+/g, '_') || 'file';
  const options = {
    handleUploadUrl: api('/api/blob-upload'),
    multipart: file.size > 20 * 1024 * 1024,
    contentType: file.type || 'video/mp4',
    onUploadProgress: ({ percentage }) => onProgress(percentage),
  };
  try {
    return await upload(`${folder}/${safeName}`, file, { ...options, access: 'private' });
  } catch (err) {
    if (!/access|private|public/i.test(String(err?.message))) throw err;
    return upload(`${folder}/${safeName}`, file, { ...options, access: 'public' });
  }
}

// Cloudflare R2: the server signs a one-file upload link, the browser PUTs the file to it.
async function uploadToR2(file, onProgress, folder) {
  const type = file.type || 'video/mp4';
  const res = await apiFetch('/api/r2-upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder, name: file.name, type, size: file.size }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `Upload failed (${res.status})`);
  await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', j.putUrl);
    xhr.setRequestHeader('Content-Type', type);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress((e.loaded / e.total) * 100);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload to storage failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error('Upload to storage failed (network or CORS)'));
    xhr.send(file);
  });
  return { url: j.url };
}

async function postUpload(body) {
  const res = await apiFetch('/api/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Upload failed (${res.status})`);
  return json;
}

// Instagram only takes JPEG photos with a width:height ratio between 4:5 and 1.91:1,
// so photos are converted (and centre-cropped if needed) in the browser first.
async function toInstagramJpeg(file, crop = true, logo = null) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(tr(`"${file.name}" തുറക്കാൻ പറ്റിയില്ല (HEIC ആണെങ്കിൽ JPEG ആക്കി വീണ്ടും ശ്രമിക്കൂ)`, `Could not open "${file.name}" (if it is HEIC, convert it to JPEG and try again)`));
  }
  let sx = 0;
  let sy = 0;
  let sw = bitmap.width;
  let sh = bitmap.height;
  const ratio = sw / sh;
  if (!crop) {
    /* stories keep their own shape (usually 9:16) */
  } else if (ratio < 0.8) {
    sh = Math.round(sw / 0.8);
    sy = Math.round((bitmap.height - sh) / 2);
  } else if (ratio > 1.91) {
    sw = Math.round(sh * 1.91);
    sx = Math.round((bitmap.width - sw) / 2);
  }
  const scale = Math.min(1, 1440 / sw);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  canvas.getContext('2d').drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  if (logo) drawLogo(canvas.getContext('2d'), canvas.width, canvas.height, logo.img, logo.wm);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
}

// Photo / carousel post: send each file, then tell the server the list.
async function sendMedia(files, data, onProgress, crop = true) {
  const prepared = [];
  const logo = $('#wmCheck').hidden || !document.querySelector('input[name=watermark]').checked ? null : await wsLogo(composerWs());
  for (const f of files) prepared.push(isImage(f) ? await toInstagramJpeg(f, crop, logo) : f);
  const total = prepared.reduce((n, f) => n + f.size, 0) || 1;
  if (!status.blobUploads) {
    data.delete('video');
    prepared.forEach((f) => data.append('media', f));
    return sendDirect(data, onProgress);
  }
  let done = 0;
  const media = [];
  for (const f of prepared) {
    const blob = await uploadToBlob(f, (pct) => onProgress(((done + (f.size * pct) / 100) / total) * 100));
    done += f.size;
    media.push({ url: blob.url, kind: isVideo(f) ? 'video' : 'image', fileName: f.name });
  }
  const body = Object.fromEntries([...data.entries()].filter(([k]) => k !== 'media' && k !== 'video'));
  body.media = media;
  return postUpload(body);
}

async function sendViaBlob(file, data, onProgress) {
  const blob = await uploadToBlob(file, onProgress);
  const body = Object.fromEntries([...data.entries()].filter(([k]) => k !== 'video'));
  if (coverChosen) {
    const cf = await coverFile().catch(() => null);
    if (cf) body.coverUrl = (await uploadToBlob(cf, () => {})).url;
  }
  body.blobUrl = blob.url;
  body.fileName = file.name;
  return postUpload(body);
}

$('#form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const chosen = pickedChannels();
  if (!chosen.length) return toast(channels.length ? tr('ഒരു channel എങ്കിലും തിരഞ്ഞെടുക്കൂ', 'Select at least one channel') : tr('ആദ്യം Channels-ൽ ഒരു channel ചേർക്കൂ', 'Add a channel on the Channels page first'), true);
  const platforms = chosen.map((c) => c.platform);
  if (!picked.length) {
    drop.classList.add('over');
    setTimeout(() => drop.classList.remove('over'), 600);
    return;
  }
  const story = isStory();
  if (story && picked.length !== 1) return toast(tr('Story-ക്ക് ഒരു photo അല്ലെങ്കിൽ video മാത്രം', 'A story takes exactly one photo or video'), true);
  const photos = photoMode();
  const file = picked[0];
  const totalSize = picked.reduce((n, f) => n + f.size, 0);
  if (status.maxVideoBytes && totalSize > status.maxVideoBytes) {
    return toast(tr(`300 MB-യിൽ കൂടുതലാണ് (${mb(totalSize)}). ചെറുതാക്കി വീണ്ടും ശ്രമിക്കൂ.`, `Over 300 MB (${mb(totalSize)}). Use a smaller file and try again.`), true);
  }
  if (photos && platforms.includes('facebook') && picked.length > 1 && picked.some(isVideo)) {
    return toast(tr('Facebook multi-photo post-ൽ video പറ്റില്ല. FB Page untick ചെയ്യൂ.', 'Facebook multi-photo posts cannot include a video. Untick the Facebook Page.'), true);
  }

  const mode = currentMode();
  let scheduledAt = null;
  if (mode === 'schedule') {
    const when = new Date($('#scheduleAt').value);
    if (Number.isNaN(when.getTime())) return toast(tr('Schedule ചെയ്യാനുള്ള തീയതിയും സമയവും തിരഞ്ഞെടുക്കൂ', 'Pick a date and time to schedule'), true);
    if (when.getTime() < Date.now()) return toast(tr('ആ സമയം കഴിഞ്ഞുപോയി. ഭാവിയിലെ ഒരു സമയം തിരഞ്ഞെടുക്കൂ', 'That time has passed. Pick a time in the future'), true);
    scheduledAt = when.toISOString();
  }

  const data = new FormData(form);
  data.delete('channels');
  data.set('channels', chosen.map((c) => c.id).join(','));
  data.set('mode', mode);
  if (scheduledAt) data.set('scheduledAt', scheduledAt);
  if (story) data.set('type', 'story');
  else if (photos) data.set('type', picked.length > 1 ? 'carousel' : 'photo');
  else data.set('video', file);

  const submit = $('#submit');
  submit.disabled = true;
  overlay.open(chosen);
  const onProgress = (pct) =>
    overlay.progress(pct, 'Uploading…', `${mb((totalSize * pct) / 100)} / ${mb(totalSize)}`);
  try {
    const result = story
      ? await sendMedia(picked, data, onProgress, false)
      : photos
      ? await sendMedia(picked, data, onProgress)
      : status.blobUploads
        ? await sendViaBlob(file, data, onProgress)
        : await sendDirect(data, onProgress);
    resetForm(form);
    if (mode === 'now') overlay.launch(result.jobId);
    else overlay.saved(result);
    loadJobs();
  } catch (err) {
    overlay.close();
    showBanner(`Upload failed: ${err.message}`, true);
  } finally {
    submit.disabled = false;
  }
});

// ---------- when to post: now / schedule / draft ----------
const currentMode = () => document.querySelector('input[name=mode]:checked')?.value || 'now';
const pad = (n) => String(n).padStart(2, '0');
const toLocalInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

function quickTimes() {
  const now = new Date();
  const at = (days, h, m = 0) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(h, m, 0, 0);
    return d;
  };
  const options = [];
  const inHour = new Date(now.getTime() + 60 * 60 * 1000);
  inHour.setMinutes(Math.ceil(inHour.getMinutes() / 15) * 15, 0, 0);
  options.push(['+1 hour', inHour]);
  if (at(0, 18) > now) options.push(['Today 6 PM', at(0, 18)]);
  if (at(0, 20) > now) options.push(['Today 8 PM', at(0, 20)]);
  options.push(['Tomorrow 9 AM', at(1, 9)], ['Tomorrow 6 PM', at(1, 18)]);
  return options;
}

function updateWhen() {
  const mode = currentMode();
  $('#whenTime').hidden = mode !== 'schedule';
  $('#queueHint').hidden = mode !== 'queue';
  if (mode === 'queue') showNextSlot();
  $('#submit').textContent = { now: '🚀 Upload everywhere', schedule: '📅 Schedule post', queue: '⏱ Add to queue', draft: '📝 Save draft' }[mode];
  if (mode === 'schedule') {
    const input = $('#scheduleAt');
    input.min = toLocalInput(new Date());
    if (!input.value || new Date(input.value) < new Date()) {
      // The usual posting time from Settings: today if still ahead, else tomorrow.
      const [h, m] = String(window.__postTime || '').split(':').map(Number);
      let at = quickTimes()[0][1];
      if (Number.isFinite(h)) {
        at = new Date();
        at.setHours(h, m || 0, 0, 0);
        if (at < new Date()) at.setDate(at.getDate() + 1);
      }
      input.value = toLocalInput(at);
    }
    $('#quickTimes').innerHTML = quickTimes()
      .map(([label, d]) => `<button type="button" data-at="${toLocalInput(d)}">${label}</button>`)
      .join('');
  }
}
$$('input[name=mode]').forEach((r) => r.addEventListener('change', updateWhen));
$('#channelPicker').addEventListener('change', () => {
  if (currentMode() === 'queue') showNextSlot();
  updateWmCheck();
  renderLocations();
  loadPlaylists();
});
$('#quickTimes').addEventListener('click', (e) => {
  const b = e.target.closest('[data-at]');
  if (b) $('#scheduleAt').value = b.dataset.at;
});
updateWhen();

// ---------- history ----------
function timeAgo(iso) {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

const UI_ICONS = {
  trash:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6"/></svg>',
  open: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  remove: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  retry:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.2L3 16M3 21v-5h5"/></svg>',
};

let allJobs = [];
let currentTab = 'all';
let shown = 15;

const isActive = (s) => s.state === 'pending' || s.state === 'running';
const jobActive = (j) => Object.values(j.platforms || {}).some(isActive);
const titleOf = (j) => (j.caption || '').split('\n')[0].trim() || j.fileName || 'Video';

// ---------- toast ----------
function toast(text, isError = false) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.toggle('error', isError);
  t.hidden = false;
  t.style.animation = 'none';
  void t.offsetWidth;
  t.style.animation = '';
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), isError ? 6000 : 3000);
}

// ---------- confirm dialog ----------
function askConfirm({ icon, title, text, yes = 'Delete' }) {
  return new Promise((resolve) => {
    $('#confirmIcon').innerHTML = icon;
    $('#confirmTitle').textContent = title;
    $('#confirmText').textContent = text;
    $('#confirmYes').textContent = yes;
    $('#confirm').hidden = false;
    const done = (answer) => {
      $('#confirm').hidden = true;
      $('#confirmYes').onclick = $('#confirmNo').onclick = $('#confirm').onclick = null;
      resolve(answer);
    };
    $('#confirmYes').onclick = () => done(true);
    $('#confirmNo').onclick = () => done(false);
    $('#confirm').onclick = (e) => e.target.id === 'confirm' && done(false);
  });
}

// ---------- rendering ----------
function rowLinks(j, p, s) {
  const open =
    s.url && !s.deleted
      ? `<a class="icon-btn" href="${esc(s.url)}" target="_blank" rel="noopener" title="Open">${UI_ICONS.open}</a>`
      : '';
  const del =
    s.state === 'done' && !s.deleted
      ? `<button class="icon-btn del" data-del="${esc(j.id)}" data-platform="${esc(p)}" title="Delete from ${esc(s.channelName || NAMES[s.platform || p])}">${UI_ICONS.trash}</button>`
      : '';
  const retry =
    s.state === 'error' && j.canRetry
      ? `<button class="btn small retry" data-retry="${esc(j.id)}" data-platform="${esc(p)}">${UI_ICONS.retry} Retry</button>`
      : '';
  return `<span class="links">${retry}${open}${del}</span>`;
}

function renderAll(jobs) {
  return jobs
    .map((j) => {
      const removeBtn = jobActive(j)
        ? ''
        : `<button class="icon-btn" data-remove="${esc(j.id)}" title="${tr('List-ൽ നിന്ന് മാറ്റുക', 'Remove from list')}">${UI_ICONS.remove}</button>`;
      const recycleBtn = canRecycle(j) ? `<button class="icon-btn" data-recycle="${esc(j.id)}" title="${tr('പിന്നീട് വീണ്ടും post ചെയ്യുക', 'Post again later')}">♻</button>` : '';
      return `<div class="job" data-job="${esc(j.id)}">
        <div class="job-head">
          <b>${esc(titleOf(j))} <span class="muted">· ${typeLabel(j)}</span></b>
          <span class="menu"><time title="${esc(new Date(j.createdAt).toLocaleString())}">${timeAgo(j.createdAt)}</time>${recycleBtn}${removeBtn}</span>
        </div>
        ${Object.entries(j.platforms || {})
          .map(([p, s]) => {
            const active = isActive(s);
            const mark = active ? '<span class="spin"></span> ' : s.deleted ? '' : s.state === 'done' ? '✓ ' : '✕ ';
            const msg = s.deleted ? '<span class="tag deleted">Deleted</span>' : esc(s.message);
            return `<div class="prow ${s.deleted ? 'deleted' : ''}">
              ${targetAvatar(p, s)}
              <span class="msg ${s.state}"><b class="chn">${esc(s.channelName || NAMES[s.platform || p] || '')}</b> ${mark}${msg}</span>
              ${rowLinks(j, p, s)}
              ${active ? `<span class="bar ${s.progress ? '' : 'indef'}"><i style="width:${s.progress || 0}%"></i></span>` : ''}
            </div>`;
          })
          .join('')}
      </div>`;
    })
    .join('');
}

function renderPlatform(posts, p) {
  return posts
    .map(({ j, s, key }) => {
      const sub = s.deleted
        ? '<span class="tag deleted">Deleted</span>'
        : `${timeAgo(j.createdAt)} · ${typeLabel(j)} · ${esc(s.channelName || '')}`;
      return `<div class="post ${s.deleted ? 'deleted' : ''}">
        ${targetAvatar(key, s)}
        <span class="txt"><b>${esc(titleOf(j))}</b><small>${sub}</small></span>
        ${rowLinks(j, key, s)}
      </div>`;
    })
    .join('');
}

// A post target's platform (old single-user posts used the platform name as the key).
const platformOf = (key, t) => t?.platform || key;
const targetAvatar = (key, t) => avatar({ ...t, id: key, platform: platformOf(key, t), avatar: t.avatar || chanById(key)?.avatar }, 'sm');
// All targets of the posts on one platform, as rows.
const targetsOn = (jobs, platform) =>
  jobs.flatMap((j) => Object.entries(j.platforms || {}).filter(([k, t]) => platformOf(k, t) === platform).map(([key, s]) => ({ j, s, key })));

function render() {
  renderPlanner();
  renderSideChannels();
  if (!$('[data-view="channel"].view').hidden) renderChannelView();
  // The Posted page only shows uploads that went out (or are going out now).
  const postedJobs = allJobs.filter((j) => j.status === 'posted' || j.status === 'posting');
  // Tab counts: posts that are live on each platform.
  const live = (p) => targetsOn(postedJobs, p).filter(({ s }) => s.state === 'done' && !s.deleted).length;
  $$('[data-count]').forEach((el) => {
    el.textContent = el.dataset.count === 'all' ? postedJobs.length : live(el.dataset.count);
  });
  const hasFb = targetsOn(postedJobs, 'facebook').length > 0;
  $('.tab[data-tab="facebook"]').hidden = !hasFb;
  if (!hasFb && currentTab === 'facebook') currentTab = 'all';
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === currentTab));

  let html = '';
  let total = 0;
  if (currentTab === 'all') {
    total = postedJobs.length;
    html = renderAll(postedJobs.slice(0, shown));
  } else {
    const posts = targetsOn(postedJobs, currentTab).filter(({ s }) => s.state === 'done');
    total = posts.length;
    html = renderPlatform(posts.slice(0, shown), currentTab);
  }
  $('#jobs').innerHTML =
    html ||
    `<div class="empty"><span class="big">🎬</span>${
      currentTab === 'all' ? tr('ഇതുവരെ ഒന്നുമില്ല. ആദ്യത്തെ video അപ്‌ലോഡ് ചെയ്യൂ!', 'Nothing yet. Upload your first post!') : tr(`${NAMES[currentTab]}-ൽ ഇതുവരെ ഒന്നുമില്ല`, `Nothing on ${NAMES[currentTab]} yet`)
    }</div>`;
  $('#more').hidden = total <= shown;
  $('#more').textContent = `Show more (${total - shown})`;
}

async function loadJobs() {
  try {
    rawJobs = await apiFetch('/api/jobs').then((r) => r.json());
    allJobs = filterJobs(rawJobs);
  } catch {
    return;
  }
  render();
  showFailures();
  if (typeof renderOnboarding === 'function') renderOnboarding();
  // Only keep checking while something is uploading (saves storage operations).
  clearTimeout(loadJobs.timer);
  if (allJobs.some(jobActive)) loadJobs.timer = setTimeout(loadJobs, 5000);
}

$('#tabs').addEventListener('click', (e) => {
  const t = e.target.closest('.tab');
  if (!t) return;
  currentTab = t.dataset.tab;
  shown = 15;
  render();
});
$('#more').addEventListener('click', () => {
  shown += 15;
  render();
});
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && loadJobs());

// ---------- delete a post / take an upload off the list ----------
async function deletePost(btn) {
  const id = btn.dataset.del;
  const p = btn.dataset.platform; // the target key (channel id)
  const job = allJobs.find((j) => j.id === id);
  const t = job?.platforms?.[p] || {};
  const where = t.channelName || NAMES[platformOf(p, t)];
  const extra = platformOf(p, t) === 'instagram' ? tr(' Facebook profile-ലേക്ക് auto-share ആയ copy Facebook-ൽ നിന്ന് വേറെ delete ചെയ്യണം.', ' A copy auto-shared to a Facebook profile has to be deleted on Facebook separately.') : '';
  const ok = await askConfirm({
    icon: targetAvatar(p, t),
    title: tr(`${where}-ൽ നിന്ന് delete ചെയ്യണോ?`, `Delete from ${where}?`),
    text: tr(`"${titleOf(job)}" ${where}-ൽ നിന്ന് ഒഴിവാക്കും. ഇത് തിരിച്ചെടുക്കാൻ പറ്റില്ല.${extra}`, `"${titleOf(job)}" will be deleted from ${where}. This cannot be undone.${extra}`),
  });
  if (!ok) return;
  btn.disabled = true;
  btn.innerHTML = '<span class="spin"></span>';
  try {
    const res = await apiFetch(`/api/jobs/${encodeURIComponent(id)}/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: p }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Delete failed');
    const i = allJobs.findIndex((j) => j.id === id);
    if (i >= 0) allJobs[i] = json;
    render();
    toast(tr(`${where}-ൽ നിന്ന് delete ചെയ്തു ✓`, `Deleted from ${where} ✓`));
  } catch (err) {
    btn.disabled = false;
    btn.innerHTML = UI_ICONS.trash;
    toast(err.message, true);
  }
}

async function takeOffList(btn) {
  const id = btn.dataset.remove;
  const job = allJobs.find((j) => j.id === id);
  const ok = await askConfirm({
    icon: UI_ICONS.remove,
    title: tr('List-ൽ നിന്ന് മാറ്റണോ?', 'Remove from the list?'),
    text: tr(`"${titleOf(job)}" ഈ list-ൽ നിന്ന് മാത്രം മാറും. YouTube/Instagram-ലെ post അവിടെ തന്നെ ഉണ്ടാവും.`, `"${titleOf(job)}" is only removed from this list. The published post stays on the platform.`),
    yes: 'Remove',
  });
  if (!ok) return;
  const card = btn.closest('.job');
  card?.classList.add('removing');
  try {
    const res = await apiFetch(`/api/jobs/${encodeURIComponent(id)}/remove`, { method: 'POST' });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not remove');
    allJobs = allJobs.filter((j) => j.id !== id);
    setTimeout(render, 250);
  } catch (err) {
    card?.classList.remove('removing');
    toast(err.message, true);
  }
}

async function retryPost(btn) {
  const id = btn.dataset.retry;
  const p = btn.dataset.platform;
  btn.disabled = true;
  btn.innerHTML = '<span class="spin"></span> Retrying';
  try {
    const res = await apiFetch(`/api/jobs/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: p }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Retry failed');
    toast(`${allJobs.find((j) => j.id === id)?.platforms?.[p]?.channelName || 'Channel'}${tr(' വീണ്ടും ശ്രമിക്കുന്നു…', ': retrying…')}`);
    loadJobs();
  } catch (err) {
    btn.disabled = false;
    btn.innerHTML = `${UI_ICONS.retry} Retry`;
    toast(err.message, true);
  }
}

$('#jobs').addEventListener('click', (e) => {
  const retryBtn = e.target.closest('[data-retry]');
  if (retryBtn) return retryPost(retryBtn);
  const delBtn = e.target.closest('[data-del]');
  if (delBtn) return deletePost(delBtn);
  const listBtn = e.target.closest('[data-remove]');
  if (listBtn) return takeOffList(listBtn);
  const rc = e.target.closest('[data-recycle]');
  if (rc) return openRecycle(rc.dataset.recycle);
});

// =====================================================================
//  Planner: Queue, Drafts, Calendar, Ideas, Analytics
// =====================================================================

function fmtWhen(iso) {
  return new Date(iso).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
const fmtTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function dayLabel(d) {
  const today = new Date();
  const tomorrow = new Date();
  tomorrow.setDate(today.getDate() + 1);
  if (dayKey(d) === dayKey(today)) return 'Today';
  if (dayKey(d) === dayKey(tomorrow)) return 'Tomorrow';
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
}
const platIcons = (j) =>
  Object.entries(j.platforms || {})
    .map(([k, t]) => targetAvatar(k, t))
    .join('');
// A post's targets as channel-like objects (for the upload animation).
const targetList = (j) => Object.entries(j.platforms || {}).map(([k, t]) => ({ ...t, id: k, platform: platformOf(k, t), name: t.channelName }));
function outcome(j) {
  if (j.status !== 'posted') return j.status;
  const states = Object.values(j.platforms || {});
  return states.some((s) => s.state === 'error') ? 'failed' : 'posted';
}
const ST_LABEL = { scheduled: 'Scheduled', draft: 'Draft', posting: 'Posting…', posted: 'Posted', failed: 'Failed' };
const EDIT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>';

// Small preview of the photo/video a post will publish (stored media, via the server).
// A small JPEG made on the server, never the full video (that used up the storage transfer limit).
function mediaInner(j) {
  const src = api(`/api/jobs/${encodeURIComponent(j.id)}/thumb?v=${encodeURIComponent(j.preview.v || '')}`);
  const icon = j.preview.kind === 'image' ? '🖼️' : '🎬';
  return `<img src="${src}" alt="" loading="lazy" decoding="async" onerror="this.replaceWith(Object.assign(document.createElement('i'),{className:'thumb-ph',textContent:'${icon}'}))" />${
    j.preview.kind === 'image' ? '' : '<span class="vb">▶</span>'
  }`;
}
function mediaThumb(j) {
  if (!j.preview) return `<span class="qthumb empty">${j.type === 'photo' || j.type === 'carousel' ? '🖼️' : '🎬'}</span>`;
  return `<span class="qthumb ${j.type === 'story' ? 'tall' : ''}">${mediaInner(j)}${j.preview.count > 1 ? `<span class="qn">${j.preview.count}</span>` : ''}</span>`;
}

function plannedItem(j, { showDay = false } = {}) {
  const isDraft = j.status === 'draft';
  const overdue = j.status === 'scheduled' && new Date(j.scheduledAt) < new Date();
  const time = isDraft
    ? '<b>📝</b><small>Draft</small>'
    : `<b>${fmtTime(j.scheduledAt)}</b><small>${showDay ? dayLabel(new Date(j.scheduledAt)) : overdue ? 'due now' : ''}</small>`;
  return `<div class="qitem ${overdue ? 'overdue' : ''}">
    <div class="time">${time}</div>
    ${mediaThumb(j)}
    <div class="body">
      <b>${esc(titleOf(j))}</b>
      <div class="plats">${platIcons(j)}<span class="st ${j.status}">${ST_LABEL[j.status]}</span><small class="muted">${typeLabel(j)}</small>${j.settings?.music ? `<small class="music-tag" title="${esc(musicTracks.find((t) => t.id === j.settings.music)?.name || 'Music')}">🎵 Music</small>` : ''}</div>
    </div>
    <div class="acts">
      <button class="btn small" data-act="now" data-id="${esc(j.id)}">⚡ Post now</button>
      <button class="icon-btn" data-act="edit" data-id="${esc(j.id)}" title="Edit">${EDIT_ICON}</button>
      <button class="icon-btn del" data-act="delete" data-id="${esc(j.id)}" title="Delete">${UI_ICONS.trash}</button>
    </div>
  </div>`;
}

function renderPlanner() {
  const scheduled = allJobs
    .filter((j) => j.status === 'scheduled')
    .sort((a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt));
  const drafts = allJobs.filter((j) => j.status === 'draft');

  $('#queueCount').hidden = !scheduled.length;
  $('#queueCount').textContent = scheduled.length;

  // "Coming up" on the Create page
  $('#upNext').innerHTML = scheduled.length
    ? scheduled.slice(0, 3).map((j) => plannedItem(j, { showDay: true })).join('')
    : `<div class="empty"><span class="big">📅</span>${tr('Schedule ചെയ്ത posts ഇല്ല. "When → Schedule" തിരഞ്ഞെടുത്ത് സമയം വെക്കൂ.', 'No scheduled posts. Choose "When → Schedule" to set a time.')}</div>`;

  // Queue, grouped by day
  const groups = new Map();
  for (const j of scheduled) {
    const d = new Date(j.scheduledAt);
    const key = dayKey(d);
    if (!groups.has(key)) groups.set(key, { label: dayLabel(d), items: [] });
    groups.get(key).items.push(j);
  }
  $('#queueList').innerHTML = groups.size
    ? [...groups.values()]
        .map((g) => `<div class="qday"><h4>${esc(g.label)}</h4><div class="items">${g.items.map((j) => plannedItem(j)).join('')}</div></div>`)
        .join('')
    : `<div class="empty"><span class="big">🗓️</span>${tr('Queue കാലിയാണ്. Create-ൽ "Schedule" തിരഞ്ഞെടുത്ത് post-ന് സമയം വെക്കൂ.', 'The queue is empty. In Create, choose "Schedule" to give a post a time.')}</div>`;

  $('#draftList').innerHTML = drafts.length
    ? drafts.map((j) => plannedItem(j)).join('')
    : `<div class="empty"><span class="big">📝</span>${tr('Drafts ഇല്ല', 'No drafts')}</div>`;

  if (!$('[data-view="calendar"].view').hidden) renderCalendar();
}

// ---------- actions on drafts / scheduled posts ----------
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const job = allJobs.find((j) => j.id === btn.dataset.id);
  if (!job) return;
  const act = btn.dataset.act;

  if (act === 'edit') return openEditor(job);

  if (act === 'now') {
    const ok = await askConfirm({
      icon: '<div style="font-size:34px">⚡</div>',
      title: tr('ഇപ്പോൾ തന്നെ post ചെയ്യണോ?', 'Post it now?'),
      text: tr(`"${titleOf(job)}" ഇപ്പോൾ ${targetList(job).map((t) => t.name || NAMES[t.platform]).join(', ')}-ൽ post ആവും.`, `"${titleOf(job)}" will be published now to ${targetList(job).map((t) => t.name || NAMES[t.platform]).join(', ')}.`),
      yes: 'Post now',
    });
    if (!ok) return;
    try {
      const res = await apiFetch(`/api/jobs/${encodeURIComponent(job.id)}/publish`, { method: 'POST' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Could not post');
      overlay.open(targetList(job));
      overlay.launch(json.jobId);
      loadJobs();
    } catch (err) {
      toast(err.message, true);
    }
    return;
  }

  if (act === 'delete') {
    const ok = await askConfirm({
      icon: UI_ICONS.trash,
      title: job.status === 'draft' ? tr('Draft delete ചെയ്യണോ?', 'Delete this draft?') : tr('Scheduled post delete ചെയ്യണോ?', 'Delete this scheduled post?'),
      text: tr(`"${titleOf(job)}"-ഉം അതിന്റെ video-യും ഒഴിവാക്കും. ഇതുവരെ ഒന്നും post ചെയ്തിട്ടില്ല.`, `"${titleOf(job)}" and its media will be deleted. Nothing has been posted yet.`),
    });
    if (!ok) return;
    const res = await apiFetch(`/api/jobs/${encodeURIComponent(job.id)}/remove`, { method: 'POST' });
    if (!res.ok) return toast((await res.json().catch(() => ({}))).error || 'Could not delete', true);
    allJobs = allJobs.filter((j) => j.id !== job.id);
    render();
    toast('Deleted ✓');
  }
});

// ---------- editor ----------
let editing = null;
function openEditor(job) {
  editing = job;
  const musicOk = (job.type === 'photo' || job.type === 'story') && job.preview?.kind === 'image' && (job.preview?.count || 1) === 1 && musicTracks.length;
  $('#editMusicGroup').hidden = !musicOk;
  $('#editMusic').value = job.settings?.music || '';
  $('#editMusicVideo').hidden = true;
  $('#editMusicVideo').removeAttribute('src');
  $('#editTitle').textContent = job.status === 'draft' ? 'Edit draft' : 'Edit scheduled post';
  const photo = job.type === 'photo' || job.type === 'carousel';
  $('#editPlatforms').innerHTML = channels.length
    ? channels
        .map(
          (c) => `<label class="chpick" title="${esc(channelLabel(c))}">
            <input type="checkbox" value="${esc(c.id)}" ${job.platforms?.[c.id] ? 'checked' : ''} ${((job.type === 'story' || photo) && c.platform === 'youtube') ? 'disabled' : ''} />
            ${avatar(c)}<span class="tick">✓</span><small>${esc(channelLabel(c))}</small></label>`,
        )
        .join('')
    : `<div class="picker-empty">${tr('Channels ഇല്ല', 'No channels')}</div>`;
  $('#editCaption').value = job.caption || '';
  $('#editYtTitle').value = job.settings?.ytTitle || '';
  $('#editFirstComment').value = job.settings?.firstComment || '';
  const mode = job.status === 'scheduled' ? 'schedule' : 'draft';
  document.querySelector(`input[name=editMode][value=${mode}]`).checked = true;
  const at = job.scheduledAt ? new Date(job.scheduledAt) : quickTimes()[0][1];
  $('#editAt').value = toLocalInput(at);
  $('#editAt').hidden = mode !== 'schedule';
  $('#editor').hidden = false;
}
$$('input[name=editMode]').forEach((r) =>
  r.addEventListener('change', () => ($('#editAt').hidden = r.value !== 'schedule' || !r.checked)),
);
$('#editCancel').addEventListener('click', () => ($('#editor').hidden = true));
$('#editor').addEventListener('click', (e) => e.target.id === 'editor' && ($('#editor').hidden = true));
$('#editForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!editing) return;
  const picked = $$('#editPlatforms input:checked:not(:disabled)').map((i) => i.value);
  if (!picked.length) return toast(tr('ഒരു channel എങ്കിലും തിരഞ്ഞെടുക്കൂ', 'Select at least one channel'), true);
  const mode = document.querySelector('input[name=editMode]:checked').value;
  const body = {
    channels: picked.join(','),
    caption: $('#editCaption').value,
    ytTitle: $('#editYtTitle').value,
    firstComment: $('#editFirstComment').value,
    mode,
  };
  if (!$('#editMusicGroup').hidden) body.music = $('#editMusic').value;
  if (mode === 'schedule') {
    const when = new Date($('#editAt').value);
    if (Number.isNaN(when.getTime()) || when < new Date()) return toast(tr('ഭാവിയിലെ ഒരു സമയം തിരഞ്ഞെടുക്കൂ', 'Pick a time in the future'), true);
    body.scheduledAt = when.toISOString();
  }
  const res = await apiFetch(`/api/jobs/${encodeURIComponent(editing.id)}/edit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return toast(json.error || 'Could not save', true);
  const i = allJobs.findIndex((j) => j.id === json.id);
  if (i >= 0) allJobs[i] = json;
  $('#editor').hidden = true;
  render();
  toast(mode === 'schedule' ? `Scheduled · ${fmtWhen(json.scheduledAt)}` : 'Draft saved ✓');
});

// ---------- calendar ----------
let calMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let calSelected = dayKey(new Date());
let calFilter = null; // channel id, or null for all channels

function calendarEvents() {
  const map = new Map();
  for (const j of allJobs) {
    if (j.status === 'draft') continue;
    if (calFilter && !j.platforms?.[calFilter]) continue;
    const iso = j.status === 'scheduled' ? j.scheduledAt : j.postedAt || j.createdAt;
    if (!iso) continue;
    const key = dayKey(new Date(iso));
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ j, iso, kind: outcome(j) });
  }
  for (const list of map.values()) list.sort((a, b) => new Date(a.iso) - new Date(b.iso));
  return map;
}

function renderCalendar() {
  const events = calendarEvents();
  $('#calTitle').textContent = calMonth.toLocaleDateString([], { month: 'long', year: 'numeric' });
  const start = new Date(calMonth);
  start.setDate(1 - start.getDay()); // back to Sunday
  const todayKey = dayKey(new Date());
  let html = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div class="dow">${d}</div>`).join('');
  for (let i = 0; i < 42; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const key = dayKey(d);
    const list = events.get(key) || [];
    const cls = [
      'cell',
      d.getMonth() !== calMonth.getMonth() ? 'other' : '',
      key === todayKey ? 'today' : '',
      key === calSelected ? 'sel' : '',
    ].join(' ');
    const fests = festivalsOn(d);
    html += `<button class="${cls}" data-day="${key}">
      <span class="n">${d.getDate()}</span>
      ${fests.map((f) => `<span class="fest-chip" title="${esc(f.en)}${f.approx ? ' (date may vary)' : ''}">🎉 ${esc(f.en)}</span>`).join('')}
      ${list
        .slice(0, 3)
        .map((ev) => `<span class="ev"><i class="dotc ${ev.kind}"></i><span>${esc(fmtTime(ev.iso))} ${esc(titleOf(ev.j))}</span></span>`)
        .join('')}
      ${list.length > 3 ? `<span class="more">+${list.length - 3} more</span>` : ''}
    </button>`;
  }
  $('#calGrid').innerHTML = html;

  const sel = events.get(calSelected) || [];
  const [y, m, dd] = calSelected.split('-').map(Number);
  const dayFests = festivalsOn(new Date(y, m - 1, dd));
  $('#calDay').innerHTML = `<h4>${esc(dayLabel(new Date(y, m - 1, dd)))}</h4>${dayFests
    .map((f) => `<div class="fest-row"><span>🎉 <b>${esc(f.en)}</b> · ${esc(f.ml)}${f.approx ? ` <small class="muted">(${tr('തീയതി മാറാം', 'date may vary')})</small>` : ''}</span><button class="btn small" data-fest="${esc(f.key)}">🎨 Create post</button></div>`)
    .join('')}${
    sel.length
      ? sel
          .map(({ j, kind }) =>
            j.status === 'scheduled'
              ? plannedItem(j)
              : `<div class="post"><span class="plats">${platIcons(j)}</span>
                  <span class="txt"><b>${esc(titleOf(j))}</b><small>${fmtTime(j.postedAt || j.createdAt)} · <span class="st ${kind}">${ST_LABEL[kind]}</span></small></span>
                  <span class="links">${Object.entries(j.platforms)
                    .filter(([, s]) => s.url && !s.deleted)
                    .map(([p, s]) => `<a class="icon-btn" href="${esc(s.url)}" target="_blank" rel="noopener" title="Open on ${esc(s.channelName || NAMES[platformOf(p, s)])}">${UI_ICONS.open}</a>`)
                    .join('')}</span></div>`,
          )
          .join('')
      : `<div class="empty" style="padding:12px">${tr('ഈ ദിവസം posts ഇല്ല', 'No posts on this day')}</div>`
  }`;
}
$('#calDay').addEventListener('click', (e) => {
  const b = e.target.closest('[data-fest]');
  if (b) festivalPost(b.dataset.fest);
});
$('#calGrid').addEventListener('click', (e) => {
  const cell = e.target.closest('[data-day]');
  if (!cell) return;
  calSelected = cell.dataset.day;
  renderCalendar();
});
$('#calPrev').addEventListener('click', () => {
  calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1);
  renderCalendar();
});
$('#calNext').addEventListener('click', () => {
  calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1);
  renderCalendar();
});
$('#calToday').addEventListener('click', () => {
  calMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  calSelected = dayKey(new Date());
  renderCalendar();
});

// ---------- ideas ----------
let ideas = [];
// ---------- link in bio pages ----------
let bioPages = [];
let bioEditing = null;
async function loadBio() {
  try {
    bioPages = await apiFetch('/api/bio').then((r) => r.json());
  } catch {
    return;
  }
  renderBioList();
}
function renderBioList() {
  $('#bioList').innerHTML = bioPages.length
    ? bioPages
        .map(
          (p) => `<div class="bio-item">
            <div><b>${esc(p.title)}</b><br><a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.url.replace(/^https?:\/\//, ''))}</a>
              <small class="muted"> · ${p.views} ${tr('views', 'views')}</small></div>
            <div class="bio-actions">
              <button class="btn small" data-bio-copy="${esc(p.id)}">${tr('Link copy', 'Copy link')}</button>
              <button class="btn small" data-bio-edit="${esc(p.id)}">${tr('Edit', 'Edit')}</button>
              <button class="icon-btn del" data-bio-del="${esc(p.id)}" title="Delete">${UI_ICONS.trash}</button>
            </div>
          </div>`,
        )
        .join('')
    : `<div class="empty"><span class="big">🔗</span>${tr('ഇതുവരെ pages ഇല്ല. "New page" അമർത്തൂ.', 'No pages yet. Press "New page".')}</div>`;
}
function bioLinkRow(l = {}) {
  const row = document.createElement('div');
  row.className = 'bio-link';
  row.innerHTML = `<input class="text" data-k="label" maxlength="60" placeholder="${esc(tr('ഉദാ: Bridal packages', 'e.g. Bridal packages'))}" value="${esc(l.label || '')}" />
    <input class="text" data-k="url" placeholder="https://…" value="${esc(l.url || '')}" />
    <button type="button" class="icon-btn del" title="Remove">${UI_ICONS.trash}</button>`;
  row.querySelector('button').addEventListener('click', () => row.remove());
  $('#bioLinks').append(row);
}
function openBioEditor(page) {
  bioEditing = page || null;
  const f = $('#bioForm');
  f.reset();
  $('#bioBase').textContent = `${location.host}/b/`;
  $('#bioEditTitle').textContent = page ? tr('Page edit', 'Edit page') : tr('പുതിയ page', 'New page');
  const ig = channels.filter((c) => c.platform === 'instagram');
  f.channelId.innerHTML = `<option value="">${tr('ഒന്നുമില്ല', 'None')}</option>` + ig.map((c) => `<option value="${esc(c.id)}">${esc(channelLabel(c))}</option>`).join('');
  const d = page || {};
  f.slug.value = d.slug || '';
  f.title.value = d.title || '';
  f.bio.value = d.bio || '';
  f.channelId.value = d.channelId || (page ? '' : ig[0]?.id || '');
  f.showPosts.checked = d.showPosts !== false;
  f.whatsapp.value = d.whatsapp || '';
  f.whatsappText.value = d.whatsappText || '';
  f.phone.value = d.phone || '';
  f.accent.value = d.accent || '#c9a46b';
  $('#bioLinks').innerHTML = '';
  (d.links?.length ? d.links : [{}]).forEach(bioLinkRow);
  $('#bioEditor').hidden = false;
  $('#bioEditor').scrollIntoView({ behavior: 'smooth' });
}
$('#bioNew').addEventListener('click', () => openBioEditor(null));
$('#bioAddLink').addEventListener('click', () => bioLinkRow());
$('#bioCancel').addEventListener('click', () => ($('#bioEditor').hidden = true));
$('#bioForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = {
    id: bioEditing?.id,
    slug: f.slug.value.trim().toLowerCase(),
    title: f.title.value,
    bio: f.bio.value,
    channelId: f.channelId.value,
    showPosts: f.showPosts.checked,
    whatsapp: f.whatsapp.value,
    whatsappText: f.whatsappText.value,
    phone: f.phone.value,
    accent: f.accent.value,
    links: $$('#bioLinks .bio-link').map((r) => ({ label: r.querySelector('[data-k=label]').value, url: r.querySelector('[data-k=url]').value })),
  };
  const res = await apiFetch('/api/bio', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return toast(json.error || 'Could not save', true);
  $('#bioEditor').hidden = true;
  toast(tr('Save ചെയ്തു', 'Saved'));
  loadBio();
});
$('#bioList').addEventListener('click', async (e) => {
  const copy = e.target.closest('[data-bio-copy]');
  const edit = e.target.closest('[data-bio-edit]');
  const del = e.target.closest('[data-bio-del]');
  if (copy) {
    const p = bioPages.find((x) => x.id === copy.dataset.bioCopy);
    await navigator.clipboard.writeText(p.url).catch(() => {});
    toast(tr('Link copy ചെയ്തു', 'Link copied'));
  } else if (edit) {
    openBioEditor(bioPages.find((x) => x.id === edit.dataset.bioEdit));
  } else if (del) {
    if (!confirm(tr('ഈ page delete ചെയ്യട്ടേ? Link ഇനി work ചെയ്യില്ല.', 'Delete this page? Its link will stop working.'))) return;
    await apiFetch(`/api/bio/${encodeURIComponent(del.dataset.bioDel)}/delete`, { method: 'POST' });
    loadBio();
  }
});

// ---------- failed posts bar ----------
function showFailures() {
  const since = Date.now() - 3 * 864e5;
  const failed = allJobs.filter(
    (j) => j.status === 'posted' && new Date(j.postedAt || j.createdAt).getTime() > since &&
      Object.values(j.platforms || {}).some((t) => t.state === 'error' && !t.retryAt),
  );
  const key = failed.map((j) => j.id).sort().join(',');
  const bar = $('#failBar');
  if (!failed.length || localStorage.getItem('failSeen') === key) return (bar.hidden = true);
  $('#failText').textContent = tr(`⚠ ${failed.length} post${failed.length > 1 ? 's' : ''} fail ആയി (കഴിഞ്ഞ 3 ദിവസം).`, `⚠ ${failed.length} post${failed.length > 1 ? 's' : ''} failed in the last 3 days.`);
  bar.hidden = false;
  bar.dataset.key = key;
}
$('#failClose').addEventListener('click', () => {
  localStorage.setItem('failSeen', $('#failBar').dataset.key || '');
  $('#failBar').hidden = true;
});
$('#failOpen').addEventListener('click', () => $('#failClose').click());

// ---------- channel health ----------
async function loadHealth(refresh = false) {
  try {
    channelHealth = await apiFetch(`/api/channels/health${refresh ? '?refresh=1' : ''}`).then((r) => r.json());
  } catch {
    return;
  }
  renderSideChannels();
  const bad = channels.filter((c) => channelHealth[c.id]?.ok === false);
  if (bad.length) showBanner(tr(`⚠ ${bad.map(channelLabel).join(', ')}: login പോയി. Channels page-ൽ നിന്ന് വീണ്ടും connect ചെയ്യൂ, അല്ലെങ്കിൽ scheduled posts fail ആകും.`, `⚠ ${bad.map(channelLabel).join(', ')}: the login stopped working. Connect again from Channels, or scheduled posts will fail.`), true);
}
setTimeout(() => loadHealth(), 1500);

// ---------- queue times ----------
let slots = [];
async function loadSlots() {
  try {
    slots = (await apiFetch('/api/settings/queue').then((r) => r.json())).times || [];
  } catch {
    return;
  }
  renderSlots();
}
function renderSlots() {
  $('#slotList').innerHTML = slots.length
    ? slots.map((t) => `<span class="slot">${esc(t)} <button type="button" data-slot-del="${esc(t)}" title="Remove">✕</button></span>`).join('')
    : `<span class="muted">${tr('സമയങ്ങൾ ഒന്നുമില്ല', 'No times yet')}</span>`;
}
$('#slotAdd').addEventListener('click', () => {
  const t = $('#slotNew').value;
  if (t && !slots.includes(t)) slots = [...slots, t].sort();
  renderSlots();
});
$('#slotList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-slot-del]');
  if (b) (slots = slots.filter((t) => t !== b.dataset.slotDel)), renderSlots();
});
$('#slotForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await apiFetch('/api/settings/queue', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ times: slots, tzOffset: new Date().getTimezoneOffset() }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return toast(json.error || 'Could not save', true);
  slots = json.times || [];
  renderSlots();
  toast(tr('Queue സമയങ്ങൾ save ചെയ്തു', 'Queue times saved'));
});
async function showNextSlot() {
  const ids = pickedChannels().map((c) => c.id).join(',');
  const hint = $('#queueHint');
  hint.textContent = '…';
  const r = await apiFetch(`/api/queue/next?channels=${encodeURIComponent(ids)}`).then((x) => x.json()).catch(() => ({}));
  if (currentMode() !== 'queue') return;
  hint.innerHTML = r.at
    ? `${tr('അടുത്ത slot', 'Next free slot')}: <b>${esc(new Date(r.at).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }))}</b>`
    : `${esc(r.error || '')} <a href="#queue">${tr('Queue സമയങ്ങൾ വെക്കൂ →', 'Set queue times →')}</a>`;
}

// ---------- automations (repurpose rules) ----------
let rules = [];
let ruleEditing = null;
async function loadRules() {
  try {
    rules = await apiFetch('/api/rules').then((r) => r.json());
  } catch {
    return;
  }
  renderRules();
}
const chName = (id) => {
  const c = chanById(id);
  return c ? channelLabel(c) : tr('(നീക്കം ചെയ്തു)', '(removed)');
};
function renderRules() {
  const day = (n) => [tr('അതേ ദിവസം', 'same day'), tr('അടുത്ത ദിവസം', 'next day')][n] || tr(`${n} ദിവസം കഴിഞ്ഞ്`, `after ${n} days`);
  $('#ruleList').innerHTML = rules.length
    ? rules
        .map(
          (r) => `<div class="bio-item">
            <div><b>${esc(chName(r.sourceId))}</b> → ${r.targets.map((t) => esc(chName(t))).join(', ')}
              <br><small class="muted">${esc(day(r.delayDays))} · ${esc(r.time)} · ${r.copied} ${tr('copy ചെയ്തു', 'copied')}${r.paused ? ` · ${tr('നിർത്തി വെച്ചു', 'paused')}` : ''}</small></div>
            <div class="bio-actions">
              <button class="btn small" data-rule-edit="${esc(r.id)}">Edit</button>
              <button class="icon-btn del" data-rule-del="${esc(r.id)}" title="Delete">${UI_ICONS.trash}</button>
            </div>
          </div>`,
        )
        .join('')
    : `<div class="empty"><span class="big">🔁</span>${tr('Rules ഇല്ല. "New rule" അമർത്തൂ.', 'No rules yet. Press "New rule".')}</div>`;
}
function openRuleEditor(rule) {
  ruleEditing = rule || null;
  const f = $('#ruleForm');
  f.reset();
  $('#ruleEditTitle').textContent = rule ? tr('Rule edit', 'Edit rule') : tr('പുതിയ rule', 'New rule');
  const ig = channels.filter((c) => c.platform === 'instagram');
  f.sourceId.innerHTML = ig.map((c) => `<option value="${esc(c.id)}">${esc(channelLabel(c))}</option>`).join('');
  const others = channels.filter((c) => c.platform !== 'instagram');
  $('#ruleTargets').innerHTML = others
    .map((c) => `<label class="chpick" title="${esc(channelLabel(c))}"><input type="checkbox" value="${esc(c.id)}" ${rule?.targets?.includes(c.id) ? 'checked' : ''} />${avatar(c)}<span class="tick">✓</span><small>${esc(channelLabel(c))}</small></label>`)
    .join('') || `<span class="muted">${tr('YouTube / Facebook channel ഇല്ല', 'No YouTube / Facebook channels')}</span>`;
  if (rule) {
    f.sourceId.value = rule.sourceId;
    f.delayDays.value = String(rule.delayDays);
    f.time.value = rule.time;
    f.privacy.value = rule.privacy;
    f.paused.checked = rule.paused;
  }
  $('#ruleEditor').hidden = false;
  $('#ruleEditor').scrollIntoView({ behavior: 'smooth' });
}
$('#ruleNew').addEventListener('click', () => openRuleEditor(null));
$('#ruleCancel').addEventListener('click', () => ($('#ruleEditor').hidden = true));
$('#ruleForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = {
    id: ruleEditing?.id,
    sourceId: f.sourceId.value,
    targets: $$('#ruleTargets input:checked').map((i) => i.value),
    delayDays: Number(f.delayDays.value),
    time: f.time.value,
    tzOffset: new Date().getTimezoneOffset(),
    privacy: f.privacy.value,
    paused: f.paused.checked,
  };
  const res = await apiFetch('/api/rules', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return toast(json.error || 'Could not save', true);
  $('#ruleEditor').hidden = true;
  toast(tr('Rule save ചെയ്തു', 'Rule saved'));
  loadRules();
});
$('#ruleList').addEventListener('click', async (e) => {
  const edit = e.target.closest('[data-rule-edit]');
  const del = e.target.closest('[data-rule-del]');
  if (edit) openRuleEditor(rules.find((r) => r.id === edit.dataset.ruleEdit));
  else if (del) {
    if (!confirm(tr('ഈ rule delete ചെയ്യട്ടേ? ഇതുവരെ schedule ചെയ്ത posts അതുപോലെ തുടരും.', 'Delete this rule? Posts it already scheduled stay in the queue.'))) return;
    await apiFetch(`/api/rules/${encodeURIComponent(del.dataset.ruleDel)}/delete`, { method: 'POST' });
    loadRules();
  }
});

// =====================================================================
//  Clients (workspaces) + brand kit
// =====================================================================
let rawJobs = [];
function applyWs() {
  if (currentWs && !workspaces.some((w) => w.id === currentWs) && workspaces.length) currentWs = '';
  channels = currentWs ? allChannels.filter((c) => c.workspaceId === currentWs) : allChannels;
}
function filterJobs(list) {
  if (!currentWs) return list;
  const ids = new Set(allChannels.filter((c) => c.workspaceId === currentWs).map((c) => c.id));
  return list.filter((j) => Object.keys(j.platforms || {}).some((k) => ids.has(k)));
}
function renderWsSwitch() {
  const sel = $('#wsSwitch');
  if (!sel) return;
  sel.parentElement.hidden = !workspaces.length;
  sel.innerHTML = `<option value="">${tr('എല്ലാ clients', 'All clients')}</option>` + workspaces.map((w) => `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join('');
  sel.value = currentWs;
}
$('#wsSwitch')?.addEventListener('change', (e) => {
  currentWs = e.target.value;
  localStorage.setItem('oneupload.ws', currentWs);
  refreshForWs();
});
function refreshForWs() {
  applyWs();
  allJobs = filterJobs(rawJobs);
  renderChannelPicker();
  renderChannelMini();
  renderSideChannels();
  render();
  showView(location.hash.slice(1));
  updateWmCheck();
}
async function loadWorkspaces() {
  try {
    workspaces = await apiFetch('/api/workspaces').then((r) => r.json());
    fillBulkMusicClients();
  } catch {
    return;
  }
  if (currentWs && !workspaces.some((w) => w.id === currentWs)) currentWs = '';
  renderWsSwitch();
  renderWsList();
  renderChannelList();
  if (allChannels.length) refreshForWs();
}
setTimeout(loadWorkspaces, 300);

function renderWsList() {
  $('#wsList').innerHTML = workspaces.length
    ? workspaces
        .map((w) => {
          const chs = w.channelIds.map((id) => chanById(id)).filter(Boolean);
          return `<div class="bio-item">
            <div class="ws-item"><span class="ws-dot" style="background:${esc(w.brand.accent || '#c9a46b')}"></span>
              <div><b>${esc(w.name)}</b><br><small class="muted">${chs.length ? chs.map((c) => esc(channelLabel(c))).join(', ') : tr('Channels ഇല്ല', 'No channels')}${w.brand.hasLogo ? ' · logo ✓' : ''}</small></div></div>
            <div class="bio-actions"><button class="btn small" data-ws-edit="${esc(w.id)}">Edit</button></div>
          </div>`;
        })
        .join('')
    : `<div class="empty"><span class="big">🗂</span>${tr('Clients ഇല്ല. "New client" അമർത്തി Cleanxshop, Elan Glam പോലെ ഉണ്ടാക്കൂ.', 'No clients yet. Press "New client" to add one (e.g. Cleanxshop, Elan Glam).')}</div>`;
}

let wsEditing = null;
let wsLogoUrl; // undefined = unchanged, null = remove, string = new blob url
function openWsEditor(w) {
  wsEditing = w || null;
  wsLogoUrl = undefined;
  const f = $('#wsForm');
  f.reset();
  const b = w?.brand || {};
  $('#wsEditTitle').textContent = w ? w.name : tr('പുതിയ client', 'New client');
  f.name.value = w?.name || '';
  f.bg.value = b.bg || '#141110';
  f.accent.value = b.accent || '#c9a46b';
  f.text.value = b.text || '#f6efe5';
  ['about', 'phone', 'website', 'location', 'tone', 'hashtags'].forEach((k) => (f[k].value = b[k] || ''));
  f.wmOn.checked = Boolean(b.watermark?.on);
  f.reportEmails.value = b.reportEmails || '';
  f.autoReport.checked = Boolean(b.autoReport);
  $('#repActions').hidden = !w;
  $('#repLast').textContent = b.lastReport ? `Last report sent: ${b.lastReport}${b.lastReportAt ? ` (${new Date(b.lastReportAt).toLocaleDateString()})` : ''}` : '';
  if (w) apiFetch(`/api/workspaces/${encodeURIComponent(w.id)}/report/link`).then((r) => r.json()).then((j) => ($('#repPreview').href = j.link)).catch(() => {});
  f.wmPosition.value = b.watermark?.position || 'br';
  f.wmSize.value = b.watermark?.size || 0.18;
  $('#wsChannels').innerHTML = allChannels
    .map((c) => {
      const other = c.workspaceId && c.workspaceId !== w?.id ? workspaces.find((x) => x.id === c.workspaceId) : null;
      return `<label class="chpick" title="${esc(channelLabel(c))}${other ? ` (${esc(other.name)})` : ''}"><input type="checkbox" value="${esc(c.id)}" ${c.workspaceId && c.workspaceId === w?.id ? 'checked' : ''} />${avatar(c)}<span class="tick">✓</span><small>${esc(channelLabel(c))}</small></label>`;
    })
    .join('');
  const prev = $('#wsLogoPrev');
  prev.hidden = !b.hasLogo;
  if (b.hasLogo) prev.src = api(`/api/workspaces/${encodeURIComponent(w.id)}/logo?t=${Date.now()}`);
  $('#wsLogoRemove').hidden = !b.hasLogo;
  $('#wsDelete').hidden = !w;
  $('#wsEditor').hidden = false;
  $('#wsEditor').scrollIntoView({ behavior: 'smooth' });
}
$('#wsNew').addEventListener('click', () => openWsEditor(null));
$('#wsCancel').addEventListener('click', () => ($('#wsEditor').hidden = true));
$('#wsList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ws-edit]');
  if (b) openWsEditor(workspaces.find((w) => w.id === b.dataset.wsEdit));
});
$('#wsLogoFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const blob = await uploadToBlob(new File([file], `logo-${Date.now()}${file.name.match(/\.\w+$/)?.[0] || '.png'}`, { type: file.type }), () => {}, 'brand');
    wsLogoUrl = blob.url;
    const prev = $('#wsLogoPrev');
    prev.src = URL.createObjectURL(file);
    prev.hidden = false;
    $('#wsLogoRemove').hidden = false;
  } catch (err) {
    toast(err.message, true);
  }
});
$('#wsLogoRemove').addEventListener('click', () => {
  wsLogoUrl = null;
  $('#wsLogoPrev').hidden = true;
  $('#wsLogoRemove').hidden = true;
});
$('#wsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const brand = {
    bg: f.bg.value,
    accent: f.accent.value,
    text: f.text.value,
    about: f.about.value,
    phone: f.phone.value,
    website: f.website.value,
    location: f.location.value,
    tone: f.tone.value,
    hashtags: f.hashtags.value,
    watermark: { on: f.wmOn.checked, position: f.wmPosition.value, size: Number(f.wmSize.value) },
    reportEmails: f.reportEmails.value,
    autoReport: f.autoReport.checked,
  };
  if (wsLogoUrl !== undefined) brand.logoUrl = wsLogoUrl;
  const res = await apiFetch('/api/workspaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: wsEditing?.id, name: f.name.value, brand, channelIds: $$('#wsChannels input:checked').map((i) => i.value) }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return toast(json.error || 'Could not save', true);
  logoCache.delete(json.id);
  $('#wsEditor').hidden = true;
  toast(tr('Client save ചെയ്തു', 'Client saved'));
  await loadStatus();
  loadWorkspaces();
});
$('#wsDelete').addEventListener('click', async () => {
  if (!wsEditing) return;
  if (!confirm(tr(`${wsEditing.name} delete ചെയ്യട്ടേ? Channels-ഉം posts-ഉം അതുപോലെ ഉണ്ടാകും, client group മാത്രം പോകും.`, `Delete ${wsEditing.name}? Channels and posts stay; only the client group and its brand kit are removed.`))) return;
  await apiFetch(`/api/workspaces/${encodeURIComponent(wsEditing.id)}/delete`, { method: 'POST' });
  $('#wsEditor').hidden = true;
  if (currentWs === wsEditing.id) currentWs = '';
  await loadStatus();
  loadWorkspaces();
});

// The client of the composer: the selected client, else the client of the first ticked channel.
function composerWs() {
  if (currentWs) return workspaces.find((w) => w.id === currentWs) || null;
  for (const c of pickedChannels()) {
    const w = workspaces.find((x) => x.id === c.workspaceId);
    if (w) return w;
  }
  return null;
}
let wmFor = null;
function updateWmCheck() {
  const w = composerWs();
  const box = $('#wmCheck');
  box.hidden = !w?.brand.hasLogo;
  if (w && wmFor !== w.id) document.querySelector('input[name=watermark]').checked = Boolean(w.brand.watermark?.on);
  wmFor = w?.id || null;
}

// Logo image (cached) for drawing on canvases.
const logoCache = new Map();
async function wsLogo(w) {
  if (!w?.brand.hasLogo) return null;
  if (!logoCache.has(w.id)) {
    logoCache.set(
      w.id,
      new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve({ img, wm: w.brand.watermark || {} });
        img.onerror = () => resolve(null);
        img.src = api(`/api/workspaces/${encodeURIComponent(w.id)}/logo`);
      }),
    );
  }
  return logoCache.get(w.id);
}
function drawLogo(ctx, W, H, img, wm = {}) {
  const w = W * Math.min(0.5, Math.max(0.05, Number(wm.size) || 0.18));
  const h = (w * img.height) / img.width;
  const m = W * 0.04;
  const pos = wm.position || 'br';
  const x = pos.endsWith('l') ? m : W - w - m;
  const y = pos.startsWith('t') ? m : H - h - m;
  ctx.globalAlpha = Math.min(1, Math.max(0.1, Number(wm.opacity) || 0.9));
  ctx.drawImage(img, x, y, w, h);
  ctx.globalAlpha = 1;
}

// =====================================================================
//  AI caption
// =====================================================================
async function previewDataUrl(file) {
  const max = 1024;
  let source;
  if (isImage(file)) source = await createImageBitmap(file);
  else {
    // A frame from 1 second into the video.
    source = await new Promise((resolve, reject) => {
      const v = document.createElement('video');
      v.muted = true;
      v.preload = 'auto';
      v.src = URL.createObjectURL(file);
      v.onloadeddata = () => (v.currentTime = Math.min(1, (v.duration || 2) / 2));
      v.onseeked = () => resolve(v);
      v.onerror = () => reject(new Error('Could not read the video'));
    });
  }
  const sw = source.videoWidth || source.width;
  const sh = source.videoHeight || source.height;
  const s = Math.min(1, max / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.round(sw * s);
  c.height = Math.round(sh * s);
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  if (source.src) URL.revokeObjectURL(source.src);
  return c.toDataURL('image/jpeg', 0.85);
}
$('#aiCaption').addEventListener('click', async () => {
  const btn = $('#aiCaption');
  const w = composerWs();
  btn.disabled = true;
  btn.textContent = tr('✨ എഴുതുന്നു…', '✨ Writing…');
  try {
    const image = picked[0] ? await previewDataUrl(picked[0]).catch(() => null) : null;
    const kind = isStory() ? 'story' : picked[0] && isVideo(picked[0]) && !photoMode() ? 'reel' : 'post';
    const res = await apiFetch('/api/ai/caption', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image, workspaceId: w?.id, notes: caption.value, language: $('#aiLang').value, kind }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'AI caption failed');
    const fc = document.querySelector('textarea[name=firstComment]');
    if (fc && !fc.value.trim()) {
      caption.value = json.caption;
      fc.value = json.firstComment;
    } else caption.value = `${json.caption}\n\n${json.hashtags.join(' ')}`;
    caption.dispatchEvent(new Event('input'));
    toast(tr('Caption റെഡി. വേണമെങ്കിൽ മാറ്റം വരുത്തൂ', 'Caption ready. Edit it if you like'));
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '✨ AI caption';
  }
});

// =====================================================================
//  Design a post / story from the brand kit (drawn in the browser)
// =====================================================================
// Templates: each draws one 1080-wide canvas (1350 tall = post, 1920 = story) from the inputs.
const TEMPLATES = [
  { id: 'poster', ml: 'Poster', en: 'Poster', font: 'rounded' },
  { id: 'bottomline', ml: 'Bottom headline', en: 'Bottom headline', font: 'rounded' },
  { id: 'sticker', ml: 'Festive sticker', en: 'Festive sticker', font: 'rounded' },
  { id: 'boldwave', ml: 'Bold + wave', en: 'Bold + wave', font: 'condensed' },
  { id: 'bigtype', ml: 'Big type', en: 'Big type', font: 'rounded' },
  { id: 'hero', ml: 'Photo + text', en: 'Photo + text' },
  { id: 'full', ml: 'Full photo', en: 'Full photo' },
  { id: 'frame', ml: 'Frame', en: 'Frame' },
  { id: 'arch', ml: 'Arch', en: 'Arch' },
  { id: 'circle', ml: 'Circle', en: 'Circle' },
  { id: 'polaroid', ml: 'Polaroid', en: 'Polaroid' },
  { id: 'split', ml: 'Split', en: 'Split' },
  { id: 'band', ml: 'Colour band', en: 'Colour band' },
  { id: 'duo', ml: '2 photos', en: '2 photos' },
  { id: 'offer', ml: 'Offer badge', en: 'Offer badge' },
  { id: 'quote', ml: 'Quote / review', en: 'Quote / review' },
  { id: 'tip', ml: 'Tip card', en: 'Tip card' },
  { id: 'text', ml: 'Text only', en: 'Text only' },
];
let dTemplate = 'hero';
let dPhotoBitmap = null;
let dPhoto2Bitmap = null;
const SERIF = 'Georgia, "Noto Serif Malayalam", "Times New Roman", serif';
const SANS = '"Segoe UI", Roboto, "Manjari", "Noto Sans Malayalam", Arial, sans-serif';
// Headline fonts (each covers English + Malayalam). Loaded from Google Fonts in index.html.
const FONTS = {
  classic: { head: SERIF, w: 400, italic: true, load: ['Noto Serif Malayalam'] },
  rounded: { head: '"Baloo Chettan 2", sans-serif', w: 800, size: 1.12, load: ['Baloo Chettan 2'] },
  condensed: { head: '"Anek Malayalam", sans-serif', w: 800, stretch: 'condensed', size: 1.3, upper: true, line: 0.98, load: ['Anek Malayalam'] },
  modern: { head: '"Poppins", "Manjari", sans-serif', w: 800, size: 0.95, load: ['Poppins', 'Manjari'] },
  hand: { head: '"Chilanka", cursive', w: 400, size: 1.05, load: ['Chilanka'] },
};
const hasMalayalam = (s) => /[\u0D00-\u0D7F]/.test(s);
const fontReady = new Map();
function loadFont(key) {
  const f = FONTS[key];
  if (!fontReady.has(key)) {
    fontReady.set(
      key,
      Promise.all((f.load || []).map((fam) => document.fonts.load(`${f.w} 64px "${fam}"`, 'Aa മലയാളം').catch(() => null))),
    );
  }
  return fontReady.get(key);
}

function hexLum(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const withAlpha = (hex, a) => {
  const n = parseInt(String(hex).slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};
// Colours for the chosen style.
function palette(b, style) {
  const bg = b.bg || '#141110';
  const accent = b.accent || '#c9a46b';
  const text = b.text || '#f6efe5';
  if (style === 'light') {
    const dark = hexLum(accent) > 0.45 ? '#1c1a18' : accent;
    return { bg: '#f7f3ee', ink: '#1c1a18', accent: hexLum(accent) > 0.45 ? '#8a6a3a' : accent, soft: '#ffffff', onAccent: '#ffffff', dark };
  }
  if (style === 'bold') {
    const ink = hexLum(accent) > 0.4 ? '#161311' : '#ffffff';
    return { bg: accent, ink, accent: ink === '#ffffff' ? (hexLum(bg) > 0.4 ? bg : '#ffffff') : bg, soft: withAlpha(ink, 0.12), onAccent: accent };
  }
  return { bg, ink: text, accent, soft: withAlpha(text, 0.08), onAccent: hexLum(accent) > 0.4 ? '#161311' : '#ffffff' };
}

function wrapLines(ctx, text, maxW) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(t).width <= maxW || !cur) cur = t;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}
function coverDraw(ctx, img, x, y, w, h, focusY = 0.3) {
  const s = Math.max(w / img.width, h / img.height);
  const sw = w / s;
  const sh = h / s;
  ctx.drawImage(img, (img.width - sw) / 2, Math.max(0, Math.min(img.height - sh, (img.height - sh) * focusY)), sw, sh, x, y, w, h);
}
function spacedText(ctx, text, x, y, spacing, align = 'center') {
  const chars = [...text];
  const total = chars.reduce((n, c) => n + ctx.measureText(c).width, 0) + spacing * (chars.length - 1);
  let cx = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x;
  const keep = ctx.textAlign;
  ctx.textAlign = 'left';
  for (const c of chars) {
    ctx.fillText(c, cx, y);
    cx += ctx.measureText(c).width + spacing;
  }
  ctx.textAlign = keep;
  return total;
}
function photoIn(ctx, img, x, y, w, h, clip) {
  ctx.save();
  ctx.beginPath();
  clip(ctx);
  ctx.clip();
  if (img) coverDraw(ctx, img, x, y, w, h);
  else {
    ctx.fillStyle = 'rgba(128,128,128,0.25)';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(128,128,128,0.8)';
    ctx.font = `600 40px ${SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Photo', x + w / 2, y + h / 2 - 20);
  }
  ctx.restore();
}
function shadow(ctx, on) {
  ctx.shadowColor = on ? 'rgba(0,0,0,0.35)' : 'transparent';
  ctx.shadowBlur = on ? 40 : 0;
  ctx.shadowOffsetY = on ? 16 : 0;
}

// Text block: kicker, headline, italic accent line, detail. Returns the y after it.
function textBlock(ctx, d, x, y, opts) {
  const { align = 'center', maxW = 940, scale = 1, colors } = opts;
  const story = d.story;
  ctx.textAlign = align;
  ctx.textBaseline = 'top';
  if (d.kicker) {
    ctx.fillStyle = colors.accent;
    ctx.font = `700 ${Math.round((story ? 27 : 24) * scale)}px ${SANS}`;
    spacedText(ctx, d.kicker.toUpperCase(), x, y, 6 * scale, align);
    y += (story ? 62 : 52) * scale;
  }
  const F = d.font || FONTS.classic;
  const hs = Math.round((story ? 84 : 70) * scale * (F.size || 1));
  const lh = hs * (F.line || 1.15);
  ctx.fontStretch = F.stretch || 'normal';
  const headText = (t) => (F.upper ? String(t || '').toUpperCase() : t);
  const line = (txt, fill) => {
    if (d.outline) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = hs * 0.16;
      ctx.strokeStyle = d.outline;
      ctx.strokeText(txt, x, y);
    }
    ctx.fillStyle = fill;
    ctx.fillText(txt, x, y);
  };
  ctx.font = `${F.w} ${hs}px ${F.head}`;
  for (const ln of wrapLines(ctx, headText(d.head), maxW)) {
    line(ln, opts.headColor || colors.ink);
    y += lh;
  }
  ctx.font = `${F.italic ? 'italic ' : ''}${F.w} ${hs}px ${F.head}`;
  for (const ln of wrapLines(ctx, headText(d.accentLine), maxW)) {
    line(ln, opts.hiColor || (F.italic ? colors.accent : d.hi || colors.accent));
    y += lh;
  }
  ctx.fontStretch = 'normal';
  if (d.sub) {
    y += 16 * scale;
    ctx.font = `${Math.round((story ? 34 : 30) * scale)}px ${SANS}`;
    ctx.fillStyle = withAlpha(colors.ink.startsWith('#') ? colors.ink : '#ffffff', 0.68);
    for (const ln of wrapLines(ctx, d.sub, maxW)) {
      ctx.fillText(ln, x, y);
      y += (story ? 46 : 40) * scale;
    }
  }
  return y;
}

// Average brightness of a logo's visible pixels (0 = black, 1 = white), cached per image.
const logoLums = new WeakMap();
function logoLum(img) {
  if (logoLums.has(img)) return logoLums.get(img);
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = Math.max(1, Math.round((64 * img.height) / img.width));
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0, c.width, c.height);
  let sum = 0;
  let n = 0;
  try {
    const px = x.getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] < 128) continue;
      sum += (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255;
      n++;
    }
  } catch {
    /* unreadable image: treat as mid-grey */
  }
  const v = n ? sum / n : 0.5;
  logoLums.set(img, v);
  return v;
}

// Logo (or the client name) at the top.
function drawTop(ctx, d, colors, { x = 540, y, align = 'center', size = 1 } = {}) {
  const top = y ?? (d.story ? 70 : 46);
  if (d.logo) {
    const lw = (d.story ? 230 : 190) * size;
    const lh = Math.min((lw * d.logo.img.height) / d.logo.img.width, 120 * size);
    const lx = align === 'center' ? x - lw / 2 : align === 'right' ? x - lw : x;
    // A light logo on a light background (or dark on dark) gets a contrasting pill behind it.
    const bgLum = hexLum(colors.bg);
    if (Math.abs(logoLum(d.logo.img) - bgLum) < 0.3) {
      ctx.fillStyle = bgLum > 0.5 ? 'rgba(28,26,24,0.92)' : 'rgba(255,255,255,0.92)';
      ctx.beginPath();
      ctx.roundRect(lx - 28, top - 16, lw + 56, lh + 32, (lh + 32) / 2);
      ctx.fill();
    }
    ctx.drawImage(d.logo.img, lx, top, lw, lh);
  } else if (d.wsName) {
    ctx.fillStyle = colors.ink;
    ctx.font = `600 ${Math.round((d.story ? 40 : 34) * size)}px ${SANS}`;
    spacedText(ctx, d.wsName.toUpperCase(), x, top + 10, 8, align);
  }
}

// Button + contact line at the bottom (between x0 and x1).
function drawFooter(ctx, d, colors, { x0 = 0, x1 = 1080, line = true } = {}) {
  const H = d.H;
  const cx = (x0 + x1) / 2;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  if (d.story) {
    if (d.cta) {
      ctx.font = `700 40px ${SANS}`;
      const tw = ctx.measureText(d.cta).width + 120;
      ctx.fillStyle = colors.accent;
      ctx.beginPath();
      ctx.roundRect(cx - tw / 2, H - 300, tw, 100, 50);
      ctx.fill();
      ctx.fillStyle = colors.onAccent || colors.bg;
      ctx.textBaseline = 'middle';
      ctx.fillText(d.cta, cx, H - 250);
      ctx.textBaseline = 'top';
    }
    if (d.contact) {
      ctx.font = `30px ${SANS}`;
      ctx.fillStyle = withAlpha(colors.ink, 0.65);
      ctx.fillText(d.contact, cx, H - 160);
    }
  } else {
    if (line) {
      ctx.strokeStyle = withAlpha(colors.ink, 0.15);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x0 + 120, H - 120);
      ctx.lineTo(x1 - 120, H - 120);
      ctx.stroke();
    }
    if (d.cta) {
      ctx.font = `700 30px ${SANS}`;
      ctx.fillStyle = colors.accent;
      ctx.fillText(d.cta, cx, H - 96);
    }
    if (d.contact) {
      ctx.font = `25px ${SANS}`;
      ctx.fillStyle = withAlpha(colors.ink, 0.65);
      ctx.fillText(d.contact, cx, H - 54);
    }
  }
}

// Contact bar along the bottom: phone left, location right.
function drawBar(ctx, d, c, { dark = true } = {}) {
  const h = d.story ? 130 : 96;
  const y = d.H - h;
  if (dark) {
    const fade = d.story ? 320 : 220;
    const g = ctx.createLinearGradient(0, y - fade, 0, d.H);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.45, 'rgba(0,0,0,0.6)');
    g.addColorStop(1, 'rgba(0,0,0,0.8)');
    ctx.fillStyle = g;
    ctx.fillRect(0, y - fade, 1080, h + fade);
  }
  ctx.strokeStyle = dark ? 'rgba(255,255,255,0.25)' : withAlpha(c.ink, 0.2);
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(50, y);
  ctx.lineTo(1030, y);
  ctx.stroke();
  const ink = dark ? '#ffffff' : c.ink;
  ctx.fillStyle = ink;
  ctx.textBaseline = 'middle';
  ctx.font = `500 ${d.story ? 32 : 27}px "Poppins", ${SANS}`;
  const phone = d.b.phone || '';
  const loc = d.b.location || d.b.website || '';
  if (phone) {
    ctx.textAlign = 'left';
    ctx.fillText(`✆ ${phone}`, 60, y + h / 2, loc ? 520 : 960);
  }
  if (loc) {
    ctx.textAlign = 'right';
    ctx.fillText(loc, 1020, y + h / 2, phone ? 420 : 960);
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  return y;
}
// Small CTA pill above the bar (posters).
function drawPill(ctx, d, c, y, x = 540) {
  if (!d.cta) return;
  ctx.font = `700 ${d.story ? 36 : 30}px "Poppins", ${SANS}`;
  const tw = ctx.measureText(d.cta).width + 80;
  const h = d.story ? 84 : 70;
  ctx.fillStyle = d.hi || c.accent;
  ctx.beginPath();
  ctx.roundRect(x - tw / 2, y, tw, h, h / 2);
  ctx.fill();
  ctx.fillStyle = hexLum(d.hi || c.accent) > 0.4 ? '#161311' : '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.fillText(d.cta, x, y + h / 2);
  ctx.textBaseline = 'top';
}

const DRAW = {
  // Big headline at the top over a full photo (like a shop poster).
  poster(ctx, d, c) {
    photoIn(ctx, d.photo, 0, 0, 1080, d.H, (p) => p.rect(0, 0, 1080, d.H));
    const g = ctx.createLinearGradient(0, 0, 0, d.H * 0.55);
    g.addColorStop(0, 'rgba(5,10,30,0.85)');
    g.addColorStop(1, 'rgba(5,10,30,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 1080, d.H * 0.55);
    drawTop(ctx, d, { ...c, bg: '#0a0f24', ink: '#ffffff' }, { size: 0.95 });
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 18;
    textBlock(ctx, { ...d, kicker: '', sub: '' }, 540, d.story ? 260 : 170, { colors: { ...c, ink: '#ffffff', accent: d.hi }, headColor: '#ffffff', hiColor: d.hi, scale: d.story ? 1.15 : 1.05 });
    ctx.shadowColor = 'transparent';
    const barY = drawBar(ctx, d, c);
    if (d.sub) {
      ctx.font = `600 ${d.story ? 34 : 28}px "Poppins", ${SANS}`;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(d.sub, 540, barY - (d.story ? 200 : 64), 980);
    }
    if (d.story) drawPill(ctx, d, c, barY - 130);
  },
  // Full photo, headline at the bottom left.
  bottomline(ctx, d, c) {
    photoIn(ctx, d.photo, 0, 0, 1080, d.H, (p) => p.rect(0, 0, 1080, d.H));
    const g = ctx.createLinearGradient(0, d.H * 0.45, 0, d.H);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.85)');
    ctx.fillStyle = g;
    ctx.fillRect(0, d.H * 0.45, 1080, d.H * 0.55);
    drawTop(ctx, d, { ...c, bg: '#ffffff', ink: '#1c1a18' }, { size: 0.95 });
    const barY = d.H - (d.story ? 130 : 96);
    const top = barY - (d.story ? 560 : 400);
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 14;
    let y = textBlock(ctx, { ...d, kicker: '', sub: '', outline: null }, 60, top, { align: 'left', maxW: 900, colors: { ...c, ink: '#ffffff' }, headColor: d.hi, hiColor: d.hi, scale: d.story ? 1.05 : 0.95 });
    ctx.shadowColor = 'transparent';
    if (d.sub) {
      ctx.textAlign = 'left';
      ctx.font = `700 ${d.story ? 34 : 30}px "Poppins", ${SANS}`;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(d.sub, 60, y + 10, 960);
      ctx.textAlign = 'center';
    }
    // The bar sits on the dark end of the photo, so its text is light.
    drawBar(ctx, d, { ...c, ink: '#ffffff' }, { dark: false });
  },
  // Bright background, outlined sticker-style headline, photo card, quote line.
  sticker(ctx, d, c) {
    const base = d.hi || c.accent;
    const g = ctx.createRadialGradient(540, d.H * 0.55, 100, 540, d.H * 0.55, d.H * 0.75);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.25, withAlpha(base, 0.55));
    g.addColorStop(1, base);
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, 1080, d.H);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 1080, d.H);
    const deep = hexLum(c.bg) < 0.2 ? c.bg : '#1b2340';
    drawTop(ctx, d, { ...c, bg: base, ink: deep }, { size: 0.95 });
    ctx.shadowColor = withAlpha(deep, 0.9);
    ctx.shadowOffsetX = 8;
    ctx.shadowOffsetY = 10;
    const y = textBlock(ctx, { ...d, kicker: '', sub: '', outline: deep }, 540, d.story ? 250 : 165, { colors: { ...c, ink: '#ffffff' }, headColor: '#ffffff', hiColor: '#ffffff', scale: d.story ? 1.05 : 0.95, maxW: 960 });
    ctx.shadowColor = 'transparent';
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    const barY = d.H - (d.story ? 130 : 96);
    const ph = barY - y - (d.story ? 200 : 140);
    const pw = Math.min(840, ph * 0.9);
    if (ph > 200) {
      shadow(ctx, true);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.roundRect(540 - pw / 2 - 12, y + 30 - 12, pw + 24, ph + 24, 36);
      ctx.fill();
      shadow(ctx, false);
      photoIn(ctx, d.photo, 540 - pw / 2, y + 30, pw, ph, (p) => p.roundRect(540 - pw / 2, y + 30, pw, ph, 28));
    }
    if (d.sub) {
      ctx.font = `italic 700 ${d.story ? 36 : 30}px "Poppins", ${SANS}`;
      ctx.fillStyle = deep;
      ctx.fillText(`“${d.sub}”`, 540, barY - (d.story ? 90 : 64), 980);
    }
    drawBar(ctx, d, { ...c, ink: deep }, { dark: false });
  },
  // Light page, wave band on top, huge condensed headline, photo bottom right.
  boldwave(ctx, d, c) {
    const light = hexLum(c.bg) > 0.5 ? c.bg : '#ffffff';
    const ink = hexLum(c.bg) < 0.2 ? c.bg : hexLum(c.accent) < 0.2 ? c.accent : '#0f1b4c';
    const wave = d.hi || c.accent;
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, 1080, d.H);
    ctx.fillStyle = wave;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(1080, 0);
    ctx.lineTo(1080, 40);
    ctx.bezierCurveTo(760, 120, 360, -30, 0, 70);
    ctx.closePath();
    ctx.fill();
    drawTop(ctx, d, { ...c, bg: light, ink }, { x: 70, y: d.story ? 130 : 100, align: 'left', size: 1.1 });
    let y = textBlock(ctx, { ...d, kicker: '', sub: '' }, 70, d.story ? 330 : 250, { align: 'left', maxW: 880, colors: { ...c, ink }, headColor: ink, hiColor: ink, scale: d.story ? 1.15 : 1.05 });
    if (d.sub) {
      ctx.textAlign = 'left';
      ctx.font = `500 ${d.story ? 36 : 31}px "Poppins", ${SANS}`;
      ctx.fillStyle = withAlpha(ink, 0.85);
      for (const ln of wrapLines(ctx, d.sub, 760)) {
        ctx.fillText(ln, 70, y + 6);
        y += d.story ? 48 : 42;
      }
      ctx.textAlign = 'center';
    }
    const pTop = y + (d.story ? 60 : 40);
    const pw = d.story ? 760 : 620;
    const ph = d.H - pTop - 40;
    if (ph > 160) photoIn(ctx, d.photo, 1080 - pw - 50, pTop, pw, ph, (p) => p.roundRect(1080 - pw - 50, pTop, pw, ph, 28));
    ctx.textAlign = 'left';
    ctx.fillStyle = ink;
    ctx.font = `800 ${d.story ? 34 : 28}px "Poppins", ${SANS}`;
    ctx.fillText(d.cta || 'Contact Now', 70, d.H - (d.story ? 170 : 120), 1080 - pw - 140);
    ctx.font = `500 ${d.story ? 30 : 25}px "Poppins", ${SANS}`;
    const contact = d.b.phone || d.b.website || '';
    for (const [n, ln] of wrapLines(ctx, contact ? `✆ ${contact}` : '', 1080 - pw - 140).slice(0, 3).entries()) ctx.fillText(ln, 70, d.H - (d.story ? 120 : 80) + n * 32);
    ctx.textAlign = 'center';
  },
  // Text only, very big, on the brand / accent colour.
  bigtype(ctx, d, c) {
    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, 1080, d.H);
    ctx.fillStyle = withAlpha(d.hi || c.accent, 0.12);
    ctx.beginPath();
    ctx.arc(980, 160, 260, 0, Math.PI * 2);
    ctx.arc(80, d.H - 260, 220, 0, Math.PI * 2);
    ctx.fill();
    drawTop(ctx, d, c, { size: 0.95 });
    const y = textBlock(ctx, d, 540, d.story ? 560 : 300, { colors: c, headColor: c.ink, hiColor: d.hi, scale: d.story ? 1.4 : 1.3, maxW: 960 });
    const barY = drawBar(ctx, d, c, { dark: false });
    drawPill(ctx, d, c, Math.min(y + 40, barY - 120));
  },
  hero(ctx, d, c) {
    const ph = d.story ? 1320 : 900;
    photoIn(ctx, d.photo, 0, 0, 1080, ph, (x) => x.rect(0, 0, 1080, ph));
    let g = ctx.createLinearGradient(0, ph - 380, 0, ph);
    g.addColorStop(0, withAlpha(c.bg, 0));
    g.addColorStop(1, c.bg);
    ctx.fillStyle = g;
    ctx.fillRect(0, ph - 380, 1080, 380);
    g = ctx.createLinearGradient(0, 0, 0, 230);
    g.addColorStop(0, withAlpha(c.bg, 0.8));
    g.addColorStop(1, withAlpha(c.bg, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 1080, 230);
    drawTop(ctx, d, c);
    textBlock(ctx, d, 540, ph - (d.story ? 150 : 130), { colors: c });
    drawFooter(ctx, d, c);
  },
  full(ctx, d, c) {
    photoIn(ctx, d.photo, 0, 0, 1080, d.H, (x) => x.rect(0, 0, 1080, d.H));
    const g = ctx.createLinearGradient(0, d.H * 0.35, 0, d.H);
    g.addColorStop(0, withAlpha(c.bg, 0));
    g.addColorStop(0.55, withAlpha(c.bg, 0.75));
    g.addColorStop(1, withAlpha(c.bg, 0.96));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 1080, d.H);
    const t = ctx.createLinearGradient(0, 0, 0, 220);
    t.addColorStop(0, withAlpha(c.bg, 0.6));
    t.addColorStop(1, withAlpha(c.bg, 0));
    ctx.fillStyle = t;
    ctx.fillRect(0, 0, 1080, 220);
    drawTop(ctx, d, c, { x: 80, align: 'left' });
    textBlock(ctx, d, 80, d.H - (d.story ? 820 : 560), { align: 'left', maxW: 900, colors: c });
    drawFooter(ctx, d, c, { line: false });
  },
  frame(ctx, d, c) {
    const top = d.story ? 300 : 210;
    const fh = d.story ? 840 : 620;
    const fw = d.story ? 820 : 760;
    const x = (1080 - fw) / 2;
    photoIn(ctx, d.photo, x, top, fw, fh, (p) => p.roundRect(x, top, fw, fh, 36));
    ctx.strokeStyle = c.accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(x - 14, top - 14, fw + 28, fh + 28, 44);
    ctx.stroke();
    drawTop(ctx, d, c);
    textBlock(ctx, d, 540, top + fh + (d.story ? 70 : 50), { colors: c, scale: 0.92 });
    drawFooter(ctx, d, c);
  },
  arch(ctx, d, c) {
    const w = d.story ? 760 : 620;
    const h = d.story ? 900 : 640;
    const x = (1080 - w) / 2;
    const y = d.story ? 260 : 170;
    const arch = (p, o = 0) => {
      p.moveTo(x - o, y + h + o);
      p.lineTo(x - o, y + w / 2);
      p.arc(540, y + w / 2, w / 2 + o, Math.PI, 0);
      p.lineTo(x + w + o, y + h + o);
      p.closePath();
    };
    photoIn(ctx, d.photo, x, y, w, h, (p) => arch(p));
    ctx.strokeStyle = c.accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    arch(ctx, 16);
    ctx.stroke();
    drawTop(ctx, d, c, { size: 0.85 });
    textBlock(ctx, d, 540, y + h + (d.story ? 70 : 46), { colors: c, scale: 0.9 });
    drawFooter(ctx, d, c);
  },
  circle(ctx, d, c) {
    const r = d.story ? 330 : 260;
    const cy = (d.story ? 300 : 190) + r;
    photoIn(ctx, d.photo, 540 - r, cy - r, r * 2, r * 2, (p) => p.arc(540, cy, r, 0, Math.PI * 2));
    ctx.strokeStyle = c.accent;
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(540, cy, r + 18, 0, Math.PI * 2);
    ctx.stroke();
    drawTop(ctx, d, c, { size: 0.85 });
    textBlock(ctx, d, 540, cy + r + (d.story ? 90 : 60), { colors: c, scale: 0.92 });
    drawFooter(ctx, d, c);
  },
  polaroid(ctx, d, c) {
    const w = d.story ? 760 : 640;
    const ph = w * 1.0;
    const h = ph + 150;
    const top = d.story ? 270 : 150;
    ctx.save();
    ctx.translate(540, top + h / 2);
    ctx.rotate(-0.045);
    shadow(ctx, true);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-w / 2 - 30, -h / 2, w + 60, h);
    shadow(ctx, false);
    photoIn(ctx, d.photo, -w / 2, -h / 2 + 30, w, ph, (p) => p.rect(-w / 2, -h / 2 + 30, w, ph));
    if (d.kicker) {
      ctx.fillStyle = '#2a2622';
      ctx.font = `italic 44px ${SERIF}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(d.kicker, 0, h / 2 - 60);
    }
    ctx.restore();
    drawTop(ctx, d, c, { y: d.story ? 80 : 40, size: 0.75 });
    textBlock(ctx, { ...d, kicker: '' }, 540, top + h + (d.story ? 90 : 50), { colors: c, scale: 0.9 });
    drawFooter(ctx, d, c);
  },
  split(ctx, d, c) {
    if (d.story) {
      const ph = 1000;
      photoIn(ctx, d.photo, 0, 0, 1080, ph, (p) => p.rect(0, 0, 1080, ph));
      ctx.fillStyle = c.accent;
      ctx.fillRect(0, ph, 1080, 10);
      drawTop(ctx, d, c, { y: ph + 60, size: 0.8 });
      textBlock(ctx, d, 540, ph + 220, { colors: c });
      drawFooter(ctx, d, c);
      return;
    }
    photoIn(ctx, d.photo, 0, 0, 540, d.H, (p) => p.rect(0, 0, 540, d.H));
    ctx.fillStyle = c.accent;
    ctx.fillRect(540, 0, 8, d.H);
    drawTop(ctx, d, c, { x: 610, y: 70, align: 'left', size: 0.8 });
    textBlock(ctx, d, 610, 330, { align: 'left', maxW: 410, scale: 0.82, colors: c });
    drawFooter(ctx, d, c, { x0: 548, x1: 1080, line: false });
  },
  band(ctx, d, c) {
    const bandH = d.story ? 760 : 520;
    ctx.fillStyle = c.accent;
    ctx.fillRect(0, 0, 1080, bandH);
    const onBand = { ...c, ink: c.onAccent, accent: c.onAccent };
    drawTop(ctx, d, onBand);
    textBlock(ctx, { ...d, sub: '' }, 540, d.story ? 260 : 170, { colors: onBand, scale: d.story ? 1 : 0.92 });
    const pw = d.story ? 880 : 860;
    const ph = d.story ? 700 : 520;
    const py = bandH - (d.story ? 120 : 100);
    shadow(ctx, true);
    ctx.fillStyle = c.bg;
    ctx.beginPath();
    ctx.roundRect((1080 - pw) / 2, py, pw, ph, 32);
    ctx.fill();
    shadow(ctx, false);
    photoIn(ctx, d.photo, (1080 - pw) / 2, py, pw, ph, (p) => p.roundRect((1080 - pw) / 2, py, pw, ph, 32));
    if (d.sub) {
      ctx.font = `${d.story ? 34 : 30}px ${SANS}`;
      ctx.fillStyle = withAlpha(c.ink, 0.7);
      ctx.textAlign = 'center';
      ctx.fillText(d.sub, 540, py + ph + (d.story ? 50 : 24), 960);
    }
    drawFooter(ctx, d, c, { line: false });
  },
  duo(ctx, d, c) {
    const top = d.story ? 300 : 190;
    const h = d.story ? 860 : 620;
    const w = 450;
    photoIn(ctx, d.photo, 70, top, w, h, (p) => p.roundRect(70, top, w, h, 28));
    photoIn(ctx, d.photo2 || null, 560, top, w, h, (p) => p.roundRect(560, top, w, h, 28));
    drawTop(ctx, d, c, { size: 0.85 });
    textBlock(ctx, d, 540, top + h + (d.story ? 70 : 44), { colors: c, scale: 0.88 });
    drawFooter(ctx, d, c);
  },
  offer(ctx, d, c) {
    const top = d.story ? 280 : 170;
    const h = d.story ? 820 : 560;
    photoIn(ctx, d.photo, 90, top, 900, h, (p) => p.roundRect(90, top, 900, h, 32));
    const r = d.story ? 170 : 140;
    const cx = 900;
    const cy = top + h - 30;
    ctx.fillStyle = c.accent;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = c.bg;
    ctx.lineWidth = 8;
    ctx.stroke();
    const badge = d.badge || '% OFF';
    ctx.fillStyle = c.onAccent;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const parts = badge.split(/\s+/);
    const big = parts.length > 1 ? parts.slice(0, -1).join(' ') : badge;
    const small = parts.length > 1 ? parts.at(-1) : '';
    let fs = d.story ? 110 : 92;
    ctx.font = `800 ${fs}px ${SANS}`;
    while (ctx.measureText(big).width > r * 1.6 && fs > 30) ctx.font = `800 ${(fs -= 6)}px ${SANS}`;
    ctx.fillText(big, cx, cy - (small ? 22 : 0));
    if (small) {
      ctx.font = `700 ${d.story ? 40 : 34}px ${SANS}`;
      ctx.fillText(small.toUpperCase(), cx, cy + (d.story ? 62 : 52));
    }
    drawTop(ctx, d, c, { size: 0.85 });
    textBlock(ctx, d, 90, top + h + (d.story ? 90 : 60), { align: 'left', maxW: 640, colors: c, scale: 0.88 });
    drawFooter(ctx, d, c);
  },
  quote(ctx, d, c) {
    drawTop(ctx, d, c, { size: 0.85 });
    ctx.fillStyle = c.accent;
    ctx.font = `${d.story ? 360 : 300}px ${SERIF}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('“', 540, d.story ? 260 : 150);
    let y = d.story ? 640 : 430;
    const hs = d.story ? 70 : 58;
    ctx.font = `italic ${hs}px ${SERIF}`;
    ctx.fillStyle = c.ink;
    for (const ln of wrapLines(ctx, [d.head, d.accentLine].filter(Boolean).join(' '), 900)) {
      ctx.fillText(ln, 540, y);
      y += hs * 1.25;
    }
    y += 30;
    if (d.photo) {
      const r = d.story ? 70 : 56;
      photoIn(ctx, d.photo, 540 - r, y, r * 2, r * 2, (p) => p.arc(540, y + r, r, 0, Math.PI * 2));
      y += r * 2 + 24;
    }
    if (d.sub) {
      ctx.font = `600 ${d.story ? 36 : 32}px ${SANS}`;
      ctx.fillStyle = c.accent;
      ctx.fillText(`— ${d.sub}`, 540, y);
    }
    if (d.kicker) {
      ctx.font = `700 24px ${SANS}`;
      ctx.fillStyle = withAlpha(c.ink, 0.6);
      spacedText(ctx, d.kicker.toUpperCase(), 540, d.story ? 220 : 130, 6);
    }
    drawFooter(ctx, d, c);
  },
  tip(ctx, d, c) {
    drawTop(ctx, d, c, { size: 0.85 });
    let y = d.story ? 330 : 210;
    const label = (d.kicker || 'TIP').toUpperCase();
    ctx.font = `700 ${d.story ? 32 : 28}px ${SANS}`;
    const lw = ctx.measureText(label).width + 70;
    ctx.fillStyle = c.accent;
    ctx.beginPath();
    ctx.roundRect(540 - lw / 2, y, lw, 64, 32);
    ctx.fill();
    ctx.fillStyle = c.onAccent;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 540, y + 33);
    y = textBlock(ctx, { ...d, kicker: '' }, 540, y + 120, { colors: c, scale: d.story ? 1.05 : 1 });
    if (d.photo) {
      const w = d.story ? 520 : 380;
      const h = d.story ? 520 : Math.min(380, d.H - 200 - (y + 30));
      if (h > 120) photoIn(ctx, d.photo, 540 - w / 2, y + 30, w, h, (p) => p.roundRect(540 - w / 2, y + 30, w, h, 28));
    }
    drawFooter(ctx, d, c);
  },
  text(ctx, d, c) {
    drawTop(ctx, d, c);
    ctx.strokeStyle = withAlpha(c.accent, 0.5);
    ctx.lineWidth = 3;
    ctx.strokeRect(50, 50, 980, d.H - 100);
    textBlock(ctx, d, 540, d.story ? 620 : 380, { colors: c, scale: 1.1 });
    drawFooter(ctx, d, c);
  },
};

function designInputs() {
  const w = workspaces.find((x) => x.id === $('#dClient').value);
  const b = w?.brand || {};
  return {
    w,
    b,
    kicker: $('#dKicker').value.trim(),
    head: $('#dHead').value,
    accentLine: $('#dAccent').value,
    sub: $('#dSub').value.trim(),
    cta: $('#dCta').value.trim(),
    badge: $('#dBadge').value.trim(),
    contact: [b.phone, b.website].filter(Boolean).join('  ·  '),
    style: $('#dStyle').value,
    fontKey: $('#dFont').value,
    hi: $('#dHi').value,
  };
}

async function drawDesign(canvas, template = dTemplate, inputs = null) {
  const W = canvas.width;
  const H = canvas.height;
  const i = inputs || designInputs();
  const ctx = canvas.getContext('2d');
  const c = palette(i.b, i.style);
  const tpl = TEMPLATES.find((t) => t.id === template) || {};
  let fontKey = i.fontKey !== 'auto' ? i.fontKey : tpl.font || (hasMalayalam(`${i.head} ${i.accentLine}`) ? 'rounded' : 'classic');
  await loadFont(fontKey);
  const d = { ...i, H, story: H > 1500, photo: dPhotoBitmap, photo2: dPhoto2Bitmap, logo: await wsLogo(i.w), wsName: i.w?.name || '', font: FONTS[fontKey] };
  ctx.save();
  ctx.setTransform(W / 1080, 0, 0, W / 1080, 0, 0);
  ctx.fillStyle = c.bg;
  ctx.fillRect(0, 0, 1080, H * (1080 / W));
  d.H = H * (1080 / W);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  (DRAW[template] || DRAW.hero)(ctx, d, c);
  ctx.restore();
}

// Template picker: one small preview per template (post size).
function renderTemplateGrid() {
  const grid = $('#dTemplates');
  if (!grid.children.length) {
    grid.innerHTML = TEMPLATES.map(
      (t) => `<button type="button" class="tpl" data-tpl="${t.id}"><canvas width="216" height="270"></canvas><span>${esc(tr(t.ml, t.en))}</span></button>`,
    ).join('');
  }
  grid.querySelectorAll('.tpl').forEach((b) => b.classList.toggle('on', b.dataset.tpl === dTemplate));
}
let thumbTimer = null;
function drawThumbs() {
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(async () => {
    const big = document.createElement('canvas');
    big.width = 1080;
    big.height = 1350;
    const inputs = designInputs();
    for (const b of $$('#dTemplates .tpl')) {
      await drawDesign(big, b.dataset.tpl, inputs);
      const c = b.querySelector('canvas');
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(big, 0, 0, c.width, c.height);
    }
  }, 250);
}
let drawTimer = null;
function drawDesigns() {
  clearTimeout(drawTimer);
  drawTimer = setTimeout(() => {
    drawDesign($('#dPost'));
    drawDesign($('#dStory'));
  }, 60);
  drawThumbs();
}

function openDesigner() {
  const sel = $('#dClient');
  sel.innerHTML = `<option value="">${tr('Client ഇല്ല (default style)', 'No client (default style)')}</option>` + workspaces.map((w) => `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join('');
  sel.value = composerWs()?.id || '';
  const imgs = picked.filter(isImage);
  dPhotoBitmap = null;
  dPhoto2Bitmap = null;
  $('#dPhotoNote').textContent = imgs[0] ? tr(`Composer-ലെ photo: ${imgs[0].name}`, `Composer photo: ${imgs[0].name}`) : '';
  Promise.all([imgs[0] ? createImageBitmap(imgs[0]) : null, imgs[1] ? createImageBitmap(imgs[1]) : null]).then(([a, b]) => {
    dPhotoBitmap = a;
    dPhoto2Bitmap = b;
    if (!a && !['quote', 'tip', 'text', 'bigtype'].includes(dTemplate)) dTemplate = 'text';
    renderTemplateGrid();
    drawDesigns();
  });
  renderTemplateGrid();
  $('#designer').hidden = false;
}
$('#designOpen').addEventListener('click', openDesigner);
$('#dCancel').addEventListener('click', () => ($('#designer').hidden = true));
$('#dTemplates').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tpl]');
  if (!b) return;
  dTemplate = b.dataset.tpl;
  renderTemplateGrid();
  drawDesign($('#dPost'));
  drawDesign($('#dStory'));
});
$('#dPhoto').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  dPhotoBitmap = await createImageBitmap(f);
  $('#dPhotoNote').textContent = f.name;
  if (dTemplate === 'text') dTemplate = 'hero';
  renderTemplateGrid();
  drawDesigns();
});
$('#dPhoto2').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  dPhoto2Bitmap = await createImageBitmap(f);
  drawDesigns();
});
$('#dClient').addEventListener('change', () => {
  const w = workspaces.find((x) => x.id === $('#dClient').value);
  if (w?.brand.accent) $('#dHi').value = w.brand.accent;
});
['dClient', 'dStyle', 'dFont', 'dHi', 'dKicker', 'dHead', 'dAccent', 'dSub', 'dCta', 'dBadge'].forEach((id) => $('#' + id).addEventListener('input', () => drawDesigns()));

async function useDesign(asStory) {
  await drawDesign($('#dPost'));
  await drawDesign($('#dStory'));
  const canvas = asStory ? $('#dStory') : $('#dPost');
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
  const file = new File([blob], `design-${asStory ? 'story' : 'post'}-${Date.now()}.jpg`, { type: 'image/jpeg' });
  addingMore = false;
  picked = [file];
  renderPicked();
  if (asStory) {
    typeRadio('story').checked = true;
    setPhotoUi(true);
  }
  $('#designer').hidden = true;
  if (!caption.value.trim()) {
    caption.value = [$('#dHead').value, $('#dAccent').value].filter(Boolean).join(' ') + ($('#dSub').value ? `\n\n${$('#dSub').value}` : '');
    caption.dispatchEvent(new Event('input'));
  }
  toast(tr('Design ചേർത്തു', 'Design added'));
}
$('#dUsePost').addEventListener('click', () => useDesign(false));
$('#dUseStory').addEventListener('click', () => useDesign(true));

// =====================================================================
//  Evergreen: post a sent post again later
// =====================================================================
const canRecycle = (j) =>
  j.status === 'posted' && j.type !== 'story' && Object.values(j.platforms || {}).some((t) => t.platform === 'instagram' && t.state === 'done' && t.postId && !t.deleted);
let recycling = null;
function openRecycle(id) {
  recycling = id;
  $('#recycler').hidden = false;
}
$('#rcCancel').addEventListener('click', () => ($('#recycler').hidden = true));
$('#recycleForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await apiFetch(`/api/jobs/${encodeURIComponent(recycling)}/recycle`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ everyDays: Number($('#rcEvery').value), times: Number($('#rcTimes').value) }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return toast(json.error || 'Could not schedule', true);
  $('#recycler').hidden = true;
  const first = json.created?.[0]?.scheduledAt;
  toast(tr(`${json.created.length} തവണ schedule ചെയ്തു. ആദ്യം: ${new Date(first).toLocaleDateString()}`, `Scheduled ${json.created.length} time(s). First: ${new Date(first).toLocaleDateString()}`));
  loadJobs();
});

// =====================================================================
//  Cover frame (Reels / Shorts)
// =====================================================================
let coverChosen = false;
function resetCover(show) {
  coverChosen = false;
  $('#coverRow').hidden = !show;
  $('#coverAt').value = 0;
  $('#coverOffset').value = '';
  const c = $('#coverPrev');
  c.getContext('2d').clearRect(0, 0, c.width, c.height);
}
function drawCoverPrev() {
  const c = $('#coverPrev');
  const vw = preview.videoWidth || 9;
  const vh = preview.videoHeight || 16;
  c.height = Math.round((c.width * vh) / vw);
  c.getContext('2d').drawImage(preview, 0, 0, c.width, c.height);
}
$('#coverAt').addEventListener('input', () => {
  if (!preview.duration) return;
  preview.pause();
  const t = (Number($('#coverAt').value) / 1000) * preview.duration;
  preview.currentTime = t;
  coverChosen = true;
  $('#coverOffset').value = String(Math.round(t * 1000));
  $('#coverTime').textContent = `${tr('Cover', 'Cover')}: ${t.toFixed(1)}s`;
});
preview.addEventListener('seeked', () => coverChosen && drawCoverPrev());
// The chosen frame as a JPEG (full video resolution).
async function coverFile() {
  const c = document.createElement('canvas');
  c.width = preview.videoWidth;
  c.height = preview.videoHeight;
  c.getContext('2d').drawImage(preview, 0, 0);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  return new File([blob], `cover-${Date.now()}.jpg`, { type: 'image/jpeg' });
}

// =====================================================================
//  Location tags
// =====================================================================
let locations = null;
async function loadLocations() {
  try {
    locations = await apiFetch('/api/locations').then((r) => r.json());
  } catch {
    locations = [];
  }
  renderLocations();
}
function renderLocations() {
  if (!locations) return;
  const sel = $('#locSelect');
  const keep = sel.value;
  const w = composerWs();
  const list = [...locations].sort((a, b) => (b.workspaceId === w?.id) - (a.workspaceId === w?.id));
  sel.innerHTML = `<option value="">${tr('Location ഇല്ല', 'No location')}</option>` + list.map((l) => `<option value="${esc(l.id)}">${esc(l.name)}${l.address ? ` · ${esc(l.address)}` : ''}</option>`).join('');
  sel.value = list.some((l) => l.id === keep) ? keep : '';
  $('#locNote').textContent = locations.length
    ? ''
    : tr('Location ഉള്ള Facebook Page ഇല്ല. Page settings-ൽ address ചേർത്താൽ ഇവിടെ വരും.', 'None of your Facebook Pages has an address. Add one in the Page settings to use it here.');
}
setTimeout(loadLocations, 1200);

// =====================================================================
//  YouTube playlists (for the first ticked YouTube channel)
// =====================================================================
const playlistCache = new Map();
async function loadPlaylists() {
  const yt = pickedChannels().find((c) => c.platform === 'youtube');
  const sel = $('#plSelect');
  $('#plChannel').value = yt?.id || '';
  $('#plFor').textContent = yt ? `(${channelLabel(yt)})` : '';
  if (!yt) {
    sel.innerHTML = `<option value="">—</option>`;
    return;
  }
  if (!playlistCache.has(yt.id)) playlistCache.set(yt.id, apiFetch(`/api/channels/${encodeURIComponent(yt.id)}/playlists`).then((r) => (r.ok ? r.json() : [])).catch(() => []));
  const list = await playlistCache.get(yt.id);
  const keep = sel.value;
  sel.innerHTML = `<option value="">${tr('Playlist ഇല്ല', 'No playlist')}</option>` + list.map((p) => `<option value="${esc(p.id)}">${esc(p.title)}</option>`).join('');
  sel.value = list.some((p) => p.id === keep) ? keep : '';
}
document.querySelector('details.more')?.addEventListener('toggle', (e) => e.target.open && loadPlaylists());

// =====================================================================
//  Email alerts
// =====================================================================
async function loadAlerts() {
  const s = await apiFetch('/api/settings/notify').then((r) => r.json()).catch(() => null);
  if (!s) return;
  const f = $('#alertForm');
  f.on.checked = Boolean(s.on);
  f.email.value = s.email || '';
  f.failed.checked = s.failed !== false;
  f.login.checked = s.login !== false;
  $('#alertOff').hidden = Boolean(s.configured);
}
$('#alertForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const res = await apiFetch('/api/settings/notify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ on: f.on.checked, email: f.email.value, failed: f.failed.checked, login: f.login.checked }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return toast(json.error || 'Could not save', true);
  toast(tr('Alerts save ചെയ്തു', 'Alerts saved'));
});
$('#alertTest').addEventListener('click', async () => {
  const res = await apiFetch('/api/settings/notify/test', { method: 'POST' });
  const json = await res.json().catch(() => ({}));
  toast(res.ok ? tr('Test email അയച്ചു. Inbox നോക്കൂ', 'Test email sent. Check your inbox') : json.error || 'Could not send', !res.ok);
});

// =====================================================================
//  Festivals & special days
// =====================================================================
// [MM-DD, English, Malayalam greeting, English greeting]
const FIXED_DAYS = [
  ['01-01', 'New Year', 'പുതുവത്സരാശംസകൾ', 'Happy New Year'],
  ['01-26', 'Republic Day', 'റിപ്പബ്ലിക് ദിനാശംസകൾ', 'Happy Republic Day'],
  ['02-14', "Valentine's Day", 'പ്രണയദിനാശംസകൾ', "Happy Valentine's Day"],
  ['03-08', "Women's Day", 'വനിതാദിനാശംസകൾ', "Happy Women's Day"],
  ['05-01', 'May Day', 'മെയ്ദിനാശംസകൾ', 'Happy May Day'],
  ['06-05', 'Environment Day', 'പരിസ്ഥിതി ദിനാശംസകൾ', 'World Environment Day'],
  ['06-21', 'Yoga Day', 'യോഗ ദിനാശംസകൾ', 'International Yoga Day'],
  ['07-01', "Doctors' Day", 'ഡോക്ടേഴ്സ് ദിനാശംസകൾ', "Happy Doctors' Day"],
  ['08-15', 'Independence Day', 'സ്വാതന്ത്ര്യദിനാശംസകൾ', 'Happy Independence Day'],
  ['09-05', "Teachers' Day", 'അധ്യാപക ദിനാശംസകൾ', "Happy Teachers' Day"],
  ['09-15', "Engineers' Day", 'എഞ്ചിനീയേഴ്സ് ദിനാശംസകൾ', "Happy Engineers' Day"],
  ['10-02', 'Gandhi Jayanti', 'ഗാന്ധി ജയന്തി', 'Gandhi Jayanti'],
  ['11-01', 'Kerala Piravi', 'കേരളപ്പിറവി ആശംസകൾ', 'Happy Kerala Piravi'],
  ['11-14', "Children's Day", 'ശിശുദിനാശംസകൾ', "Happy Children's Day"],
  ['12-25', 'Christmas', 'ക്രിസ്മസ് ആശംസകൾ', 'Merry Christmas'],
  ['12-31', "New Year's Eve", 'പുതുവർഷത്തിലേക്ക്', 'See you in the new year'],
];
// Moon-based dates (approximate: check a day before posting).
const LUNAR_DAYS = {
  2026: [['08-26', 'Onam', 'ഓണാശംസകൾ', 'Happy Onam'], ['11-08', 'Diwali', 'ദീപാവലി ആശംസകൾ', 'Happy Diwali']],
  2027: [
    ['01-14', 'Makaravilakku · Pongal', 'മകരവിളക്ക് ആശംസകൾ', 'Happy Pongal'],
    ['02-08', 'Ramadan begins', 'റമദാൻ കരീം', 'Ramadan Kareem'],
    ['03-10', 'Eid al-Fitr', 'ഈദ് മുബാറക്', 'Eid Mubarak'],
    ['04-14', 'Vishu', 'വിഷു ആശംസകൾ', 'Happy Vishu'],
    ['05-17', 'Bakrid', 'ബക്രീദ് ആശംസകൾ', 'Eid al-Adha Mubarak'],
    ['09-12', 'Onam', 'ഓണാശംസകൾ', 'Happy Onam'],
    ['10-29', 'Diwali', 'ദീപാവലി ആശംസകൾ', 'Happy Diwali'],
  ],
  2028: [
    ['01-15', 'Makaravilakku · Pongal', 'മകരവിളക്ക് ആശംസകൾ', 'Happy Pongal'],
    ['02-27', 'Eid al-Fitr', 'ഈദ് മുബാറക്', 'Eid Mubarak'],
    ['04-14', 'Vishu', 'വിഷു ആശംസകൾ', 'Happy Vishu'],
  ],
};
function easterSunday(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  return new Date(y, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1);
}
const nthSunday = (y, month, n) => {
  const d = new Date(y, month, 1);
  d.setDate(1 + ((7 - d.getDay()) % 7) + (n - 1) * 7);
  return d;
};
let myDays = [];
const festCache = new Map();
function festivalsOfYear(y) {
  if (festCache.has(y)) return festCache.get(y);
  const md = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const easter = easterSunday(y);
  const shift = (n) => new Date(easter.getFullYear(), easter.getMonth(), easter.getDate() + n);
  const list = [
    ...FIXED_DAYS.map(([d, en, ml, greet]) => ({ md: d, en, ml, greet })),
    { md: md(shift(-7)), en: 'Palm Sunday', ml: 'ഓശാന ഞായർ', greet: 'Blessed Palm Sunday' },
    { md: md(shift(-2)), en: 'Good Friday', ml: 'ദുഃഖവെള്ളി', greet: 'Good Friday' },
    { md: md(easter), en: 'Easter', ml: 'ഈസ്റ്റർ ആശംസകൾ', greet: 'Happy Easter' },
    { md: md(nthSunday(y, 4, 2)), en: "Mother's Day", ml: 'മാതൃദിനാശംസകൾ', greet: "Happy Mother's Day" },
    { md: md(nthSunday(y, 5, 3)), en: "Father's Day", ml: 'പിതൃദിനാശംസകൾ', greet: "Happy Father's Day" },
    ...(LUNAR_DAYS[y] || []).map(([d, en, ml, greet]) => ({ md: d, en, ml, greet, approx: true })),
  ].map((f) => ({ ...f, key: `${y}-${f.md}-${f.en}` }));
  festCache.set(y, list);
  return list;
}
function festivalsOn(date) {
  const md = `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const y = date.getFullYear();
  return [
    ...festivalsOfYear(y).filter((f) => f.md === md),
    ...myDays.filter((e) => e.md === md).map((e) => ({ md, en: e.name, ml: e.ml || e.name, greet: e.name, mine: true, key: `${y}-${md}-${e.name}` })),
  ];
}
function upcomingFestivals(days = 60) {
  const out = [];
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  for (let i = 0; i <= days; i++) {
    const d = new Date(t.getFullYear(), t.getMonth(), t.getDate() + i);
    for (const f of festivalsOn(d)) out.push({ ...f, date: d });
  }
  return out;
}
async function loadMyDays() {
  myDays = await apiFetch('/api/settings/events').then((r) => (r.ok ? r.json() : [])).catch(() => []);
}
function renderFestivals() {
  const list = upcomingFestivals(60);
  $('#festList').innerHTML = list.length
    ? list
        .map((f) => {
          const days = Math.round((f.date - new Date().setHours(0, 0, 0, 0)) / 864e5);
          return `<div class="fest-item">
            <div class="fest-date"><b>${f.date.getDate()}</b><small>${f.date.toLocaleDateString([], { month: 'short' })}</small></div>
            <div class="fest-name"><b>${esc(f.en)}</b>${f.mine ? ' ⭐' : ''}<small>${esc(f.ml)} · ${days === 0 ? tr('ഇന്ന്', 'today') : tr(`${days} ദിവസം കൂടി`, `in ${days} days`)}${f.approx ? ` · ${tr('തീയതി മാറാം', 'date may vary')}` : ''}</small></div>
            <button class="btn small" data-fest="${esc(f.key)}">🎨 Create post</button>
            ${f.mine ? `<button class="icon-btn del" data-myday="${esc(f.md)}|${esc(f.en)}" title="Remove">${UI_ICONS.trash}</button>` : ''}
          </div>`;
        })
        .join('')
    : `<div class="empty">${tr('അടുത്ത 60 ദിവസം ഒന്നുമില്ല', 'Nothing in the next 60 days')}</div>`;
}
$('#festList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-fest]');
  if (b) return festivalPost(b.dataset.fest);
  const del = e.target.closest('[data-myday]');
  if (del) {
    const [md, name] = del.dataset.myday.split('|');
    myDays = myDays.filter((x) => !(x.md === md && x.name === name));
    await apiFetch('/api/settings/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: myDays }) });
    renderFestivals();
  }
});
$('#evAdd').addEventListener('click', async () => {
  const name = prompt(tr('ദിവസത്തിന്റെ പേര് (ഉദാ: Shop anniversary)', 'Name of the day (e.g. Shop anniversary)'));
  if (!name) return;
  const date = prompt(tr('തീയതി (DD-MM, എല്ലാ വർഷവും), ഉദാ: 04-09', 'Date (DD-MM, every year), e.g. 04-09'));
  const m = String(date || '').match(/^(\d{1,2})[-/.](\d{1,2})$/);
  if (!m) return toast(tr('തീയതി DD-MM ആയി എഴുതൂ', 'Write the date as DD-MM'), true);
  const md = `${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const res = await apiFetch('/api/settings/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: [...myDays, { md, name }] }) });
  const json = await res.json().catch(() => []);
  if (!res.ok) return toast(json.error || 'Could not save', true);
  myDays = json;
  renderFestivals();
  toast(tr('ചേർത്തു', 'Added'));
});
loadMyDays().then(() => {
  if (!$('[data-view="queue"].view').hidden) renderFestivals();
});

// One click: composer scheduled for that day at 9 AM + a ready festive design.
function festivalPost(key) {
  const [y, mm, dd] = key.split('-');
  const date = new Date(Number(y), Number(mm) - 1, Number(dd.slice(0, 2)), 9, 0);
  const f = festivalsOn(date).find((x) => x.key === key) || festivalsOn(date)[0];
  if (!f) return;
  location.hash = '#create';
  setTimeout(() => {
    const radio = document.querySelector('input[name=mode][value=schedule]');
    if (date > new Date()) {
      radio.checked = true;
      updateWhen();
      $('#scheduleAt').value = toLocalInput(date);
    }
    const w = composerWs();
    if (!caption.value.trim()) {
      caption.value = `${f.ml} ✨\n\n${f.greet}${w ? ` from all of us at ${w.name}` : ''}!`;
      caption.dispatchEvent(new Event('input'));
    }
    openDesigner();
    const set = (id, v) => {
      const el = $('#' + id);
      el.value = v;
    };
    set('dKicker', f.en);
    set('dHead', f.greet);
    set('dAccent', f.ml);
    set('dSub', w ? `${tr('സ്നേഹത്തോടെ', 'With love from')} ${w.name}` : '');
    set('dCta', '');
    set('dBadge', '');
    if (!picked.some(isImage)) dTemplate = 'bigtype';
    renderTemplateGrid();
    drawDesigns();
  }, 150);
}

// =====================================================================
//  Team (roles) — what this person may do
// =====================================================================
let myRole = 'owner';
function applyRole(me) {
  myRole = me.role || 'owner';
  document.body.classList.toggle('role-editor', myRole === 'editor');
  document.body.classList.toggle('role-member', myRole !== 'owner');
  const bar = $('#teamBar');
  bar.hidden = myRole === 'owner';
  if (myRole !== 'owner') {
    $('#teamText').textContent =
      myRole === 'editor'
        ? tr(`👥 ${me.team}-ന്റെ account-ൽ Editor ആയി. നിങ്ങൾക്ക് drafts ഉണ്ടാക്കാം; owner publish ചെയ്യും.`, `👥 Working in ${me.team}'s account as Editor. You make drafts; the owner publishes them.`)
        : tr(`👥 ${me.team}-ന്റെ account-ൽ Admin ആയി.`, `👥 Working in ${me.team}'s account as Admin.`);
  }
  if (myRole === 'editor') {
    const d = document.querySelector('input[name=mode][value=draft]');
    if (d && !d.checked) {
      d.checked = true;
      updateWhen?.();
    }
  }
}
$('#teamLeave').addEventListener('click', async () => {
  if (!confirm(tr('ഈ team വിടട്ടേ? നിങ്ങളുടെ സ്വന്തം account-ലേക്ക് മടങ്ങും.', 'Leave this team? You go back to your own account.'))) return;
  await apiFetch('/api/team/leave', { method: 'POST' });
  location.reload();
});
if (pendingJoin) {
  apiFetch('/api/team/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: pendingJoin }) })
    .then((r) => r.json().then((j) => [r.ok, j]))
    .then(([ok, j]) => {
      if (!ok) return showBanner(j.error || 'Invite failed', true);
      toast(tr(`${j.team}-ന്റെ team-ൽ ചേർന്നു`, `You joined ${j.team}'s team`));
      setTimeout(() => location.reload(), 900);
    });
}
async function loadTeam() {
  const card = $('#teamCard');
  if (myRole !== 'owner') {
    card.hidden = true;
    return;
  }
  const t = await apiFetch('/api/team').then((r) => r.json()).catch(() => null);
  if (!t) return;
  card.hidden = false;
  $('#teamList').innerHTML =
    [
      ...t.members.map(
        (m) => `<div class="bio-item"><div><b>${esc(m.name || m.email)}</b><br><small class="muted">${esc(m.email)}</small></div>
          <div class="bio-actions"><select class="text mini" data-member-role="${esc(m.userId)}"><option value="editor" ${m.role === 'editor' ? 'selected' : ''}>Editor</option><option value="admin" ${m.role === 'admin' ? 'selected' : ''}>Admin</option></select>
          <button class="icon-btn del" data-member-remove="${esc(m.userId)}" title="Remove">${UI_ICONS.trash}</button></div></div>`,
      ),
      ...t.invites.map(
        (i) => `<div class="bio-item"><div><b>${tr('Invite', 'Invite')} · ${esc(i.role)}</b><br><small class="muted">${tr('7 ദിവസം valid · ഒരാൾക്ക് മാത്രം', 'valid 7 days · one person')}</small></div>
          <div class="bio-actions"><button class="btn small" data-copy="${esc(i.link)}">Copy link</button><button class="icon-btn del" data-inv-del="${esc(i.token)}" title="Delete">${UI_ICONS.trash}</button></div></div>`,
      ),
    ].join('') || `<div class="empty">${tr('Team-ൽ ഇതുവരെ ആരുമില്ല', 'No one in the team yet')}</div>`;
}
$('#invMake').addEventListener('click', async () => {
  const res = await apiFetch('/api/team/invite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: $('#invRole').value }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) return toast(j.error || 'Failed', true);
  await navigator.clipboard.writeText(j.link).catch(() => {});
  toast(tr('Invite link copy ചെയ്തു. WhatsApp-ൽ അയക്കൂ', 'Invite link copied. Send it on WhatsApp'));
  loadTeam();
});
$('#teamList').addEventListener('click', async (e) => {
  const copy = e.target.closest('[data-copy]');
  const rm = e.target.closest('[data-member-remove]');
  const del = e.target.closest('[data-inv-del]');
  if (copy) {
    await navigator.clipboard.writeText(copy.dataset.copy).catch(() => {});
    toast(tr('Link copy ചെയ്തു', 'Link copied'));
  } else if (rm) {
    if (!confirm(tr('ഇയാളെ team-ൽ നിന്ന് മാറ്റട്ടേ?', 'Remove this person from the team?'))) return;
    await apiFetch(`/api/team/${encodeURIComponent(rm.dataset.memberRemove)}/remove`, { method: 'POST' });
    loadTeam();
  } else if (del) {
    await apiFetch(`/api/team/invite/${encodeURIComponent(del.dataset.invDel)}/delete`, { method: 'POST' });
    loadTeam();
  }
});
$('#teamList').addEventListener('change', async (e) => {
  const s = e.target.closest('[data-member-role]');
  if (!s) return;
  await apiFetch(`/api/team/${encodeURIComponent(s.dataset.memberRole)}/role`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: s.value }) });
  toast(tr('Role മാറ്റി', 'Role changed'));
});

// =====================================================================
//  Plan & billing (Razorpay)
// =====================================================================
let billing = null;
let planArg = null; // plan chosen at sign-up (#plan/starter)
const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
async function loadPlan(arg) {
  if (arg) planArg = arg;
  billing = await apiFetch('/api/billing').then((r) => r.json()).catch(() => null);
  if (!billing) return;
  const b = billing;
  const planName = (id) => b.plans.find((p) => p.id === id)?.name || id;
  const fmtD = (iso) => (iso ? new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const daysLeft = Math.max(0, Math.ceil((new Date(b.trialEnds) - Date.now()) / 864e5));

  // Header line.
  let now;
  if (b.plan) now = `${planName(b.plan)} · ${inr(b.monthly)}/${tr('മാസം', 'month')}`;
  else if (b.status === 'trial') now = tr(`Free trial · ${daysLeft} ദിവസം ബാക്കി`, `Free trial · ${daysLeft} days left`);
  else now = b.free ? tr('Owner account · limit ഇല്ല', 'Owner account · no limits') : tr('Plan ഇല്ല', 'No plan');
  $('#planNow').textContent = now;

  const notes = [];
  if (b.channels != null) notes.push(tr(`${b.used} / ${b.channels} channels ഉപയോഗിക്കുന്നു.`, `${b.used} of ${b.channels} channels used.`));
  if (b.storageBytes != null) notes.push(`Storage: ${mb(b.storageUsed || 0)} of ${mb(b.storageBytes)} used.`);
  if (b.pendingPlan) notes.push(tr(`${fmtD(b.currentEnd)} മുതൽ ${planName(b.pendingPlan)} plan-ലേക്ക് മാറും (channels ഇപ്പോൾ തന്നെ കിട്ടും).`, `Switching to ${planName(b.pendingPlan)} on ${fmtD(b.currentEnd)} (its channels are yours already).`));
  if (b.cancelAtEnd) notes.push(tr(`${fmtD(b.currentEnd)}-ന് plan അവസാനിക്കും.`, `The plan ends on ${fmtD(b.currentEnd)}.`));
  else if (b.plan && b.currentEnd) notes.push(tr(`അടുത്ത bill: ${fmtD(b.currentEnd)} · ${inr(b.monthly)}.`, `Next bill: ${fmtD(b.currentEnd)} · ${inr(b.monthly)}.`));
  if (b.free) notes.push(tr('നിങ്ങളുടെ account-ന് limit ഇല്ല (owner, അല്ലെങ്കിൽ limits ഓഫ്).', 'Your account has no limits (owner, or limits are off).'));
  if (!b.configured) notes.push(tr('Payments ഇതുവരെ set up ആയിട്ടില്ല.', 'Payments are not set up yet.'));
  $('#planNote').textContent = notes.join(' ');

  const canPay = b.configured && !b.free;
  const trialCard = `<div class="plan ${!b.plan && b.status === 'trial' ? 'on' : ''}">
      <b>${tr('Free trial', 'Free trial')}</b>
      <div class="price">₹0<small>/${b.trialDays} ${tr('ദിവസം', 'days')}</small></div>
      <small>${b.trialChannels} channels · ${tr('എല്ലാ features-ഉം · card വേണ്ട', 'all features · no card needed')}</small>
      ${!b.plan && b.status === 'trial' ? `<span class="tag">${tr(`${daysLeft} ദിവസം ബാക്കി`, `${daysLeft} days left`)}</span>` : b.plan ? '' : `<span class="tag">${tr('കഴിഞ്ഞു', 'Used')}</span>`}
    </div>`;
  $('#planList').innerHTML =
    trialCard +
    b.plans
      .map((p) => {
        const current = b.plan === p.id;
        const pending = b.pendingPlan === p.id;
        const label = current ? '' : b.plan ? tr('ഇതിലേക്ക് മാറുക', 'Switch to this') : tr('ഇത് എടുക്കൂ', 'Choose');
        const hl = planArg === p.id && !b.plan ? 'pulse' : '';
        return `<div class="plan ${current ? 'on' : ''} ${hl}">
          <b>${esc(p.name)}</b>
          <div class="price">${inr(p.price)}<small>/${tr('മാസം', 'month')}</small></div>
          <small>${p.channels} channels ${tr('ഉൾപ്പെടെ', 'included')} · ${p.storageGb} GB storage · +${inr(b.extraPrice)}/${tr('അധിക channel', 'extra channel')}</small>
          ${current ? `<span class="tag">${tr('ഇപ്പോഴത്തെ plan', 'Current plan')}</span>` : pending ? `<span class="tag">${tr('മാറുന്നു', 'Switching')} · ${fmtD(b.currentEnd)}</span>` : `<button class="btn small ${hl ? 'btn-primary' : ''}" data-plan="${p.id}" ${!canPay || !p.ready ? 'disabled' : ''}>${label}</button>`}
        </div>`;
      })
      .join('');

  // Extra channels (only with a paid plan).
  const extra = $('#planExtra');
  extra.hidden = !b.plan;
  if (b.plan) {
    const p = b.plans.find((x) => x.id === b.plan);
    $('#extraText').innerHTML = `${tr('Plan-ൽ ഉൾപ്പെട്ടത്', 'Included in the plan')}: <b>${b.included}</b> · ${tr('അധിക channels', 'Extra channels')}: <b>${b.extraChannels}</b> × ${inr(b.extraPrice)}
      <br>${tr('മാസ bill', 'Monthly bill')}: ${inr((b.pendingPlan ? b.plans.find((x) => x.id === b.pendingPlan) : p).price)} + ${inr(b.extraChannels * b.extraPrice)} = <b>${inr(b.monthly)}</b>`;
    $('#extraRemove').disabled = !b.extraChannels;
    $('#extraAdd').disabled = !canPay;
  }

  $('#planActions').innerHTML = b.subscriptionId && b.plan && !b.cancelAtEnd ? `<button class="btn ghost" id="planCancel">${tr('Subscription നിർത്തുക (ഈ billing period അവസാനം)', 'Cancel at the end of this billing period')}</button>` : '';
  $('#planPays').innerHTML = b.payments?.length
    ? `<h4>${tr('Payments', 'Payments')}</h4>` +
      b.payments
        .map((x) => `<div class="pay-row"><span>${fmtD(x.at)}</span><span>${x.kind === 'extra' ? `${x.qty} extra channel (this month)` : x.kind === 'renewal' ? 'Monthly bill' : `${planName(x.plan)} plan`}</span><b>${x.amount != null ? inr(x.amount) : ''}</b>${x.paymentId ? `<a class="btn small" href="${api(`/api/billing/receipt/${encodeURIComponent(x.paymentId)}`)}" target="_blank" rel="noopener">Receipt</a>` : '<span></span>'}</div>`)
        .join('')
    : '';
  if (planArg && !b.plan) $('#planList .pulse')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  loadBillingProfile();
}
function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load Razorpay'));
    document.head.append(s);
  });
}
async function payWithRazorpay(options, verifyPath, okText) {
  await loadRazorpay();
  return new Promise((resolve) => {
    const rzp = new window.Razorpay({
      name: 'One Upload',
      theme: { color: '#8b5cf6' },
      ...options,
      handler: async (resp) => {
        const v = await apiFetch(verifyPath, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(resp) });
        const vj = await v.json().catch(() => ({}));
        if (!v.ok) toast(vj.error || 'Payment could not be verified', true);
        else toast(okText);
        planArg = null;
        loadPlan();
        resolve(v.ok);
      },
      modal: { ondismiss: () => resolve(false) },
    });
    rzp.open();
  });
}
$('#planList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-plan]');
  if (!b) return;
  const plan = billing.plans.find((p) => p.id === b.dataset.plan);
  if (billing.plan && !confirm(tr(`${plan.name} plan-ലേക്ക് മാറട്ടേ? പുതിയ വില (${inr(plan.price)}) അടുത്ത bill മുതൽ.`, `Switch to ${plan.name}? The new price (${inr(plan.price)}) starts from the next bill.`))) return;
  b.disabled = true;
  try {
    const res = await apiFetch('/api/billing/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan: plan.id }) });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || 'Could not start');
    if (j.switched) {
      toast(tr('Plan മാറ്റം schedule ചെയ്തു', 'Plan switch scheduled'));
      return loadPlan();
    }
    await payWithRazorpay({ key: j.keyId, subscription_id: j.subscriptionId, description: `${plan.name} plan`, prefill: { name: j.name, email: j.email } }, '/api/billing/verify', tr('Plan ഓണായി. നന്ദി!', 'Your plan is active. Thank you!'));
  } catch (err) {
    toast(err.message, true);
  } finally {
    b.disabled = false;
  }
});
$('#extraAdd').addEventListener('click', async () => {
  const btn = $('#extraAdd');
  if (!confirm(tr(`ഒരു അധിക channel: ഇപ്പോൾ ${inr(billing.extraPrice)} (ഈ മാസത്തേക്ക്), അടുത്ത bill മുതൽ മാസം ${inr(billing.extraPrice)} കൂടുതൽ. തുടരട്ടേ?`, `One extra channel: ${inr(billing.extraPrice)} now (for this month), then ${inr(billing.extraPrice)} more on each monthly bill. Continue?`))) return;
  btn.disabled = true;
  try {
    const res = await apiFetch('/api/billing/extra', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ qty: 1 }) });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || 'Could not start');
    await payWithRazorpay({ key: j.keyId, order_id: j.orderId, amount: j.amount, currency: 'INR', description: tr('അധിക channel', 'Extra channel'), prefill: { name: j.name, email: j.email } }, '/api/billing/extra/verify', tr('അധിക channel ചേർത്തു', 'Extra channel added'));
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$('#extraRemove').addEventListener('click', async () => {
  if (!confirm(tr('ഒരു അധിക channel അടുത്ത bill മുതൽ മാറ്റട്ടേ? (ഈ മാസത്തെ തുക തിരികെ കിട്ടില്ല)', 'Remove one extra channel from the next bill? (This month is not refunded.)'))) return;
  const r = await apiFetch('/api/billing/extra/remove', { method: 'POST' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return toast(j.error || 'Failed', true);
  toast(tr('അടുത്ത bill മുതൽ മാറും', 'Removed from the next bill'));
  loadPlan();
});
$('#planActions').addEventListener('click', async (e) => {
  if (!e.target.closest('#planCancel')) return;
  if (!confirm(tr('Subscription നിർത്തട്ടേ? ഈ billing period അവസാനിക്കുന്നത് വരെ plan തുടരും.', 'Cancel the subscription? The plan stays until the end of this billing period.'))) return;
  const r = await apiFetch('/api/billing/cancel', { method: 'POST' });
  const j = await r.json().catch(() => ({}));
  toast(r.ok ? tr('നിർത്തി', 'Cancelled') : j.error || 'Failed', !r.ok);
  loadPlan();
});

// =====================================================================
//  Monthly client report (opens a printable page)
// =====================================================================
function renderReportForm() {
  $('#repClient').innerHTML = `<option value="">${tr('എല്ലാ channels', 'All channels')}</option>` + workspaces.map((w) => `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join('');
  $('#repClient').value = currentWs || '';
  const now = new Date();
  $('#repMonth').innerHTML = Array.from({ length: 12 }, (_, i) => new Date(now.getFullYear(), now.getMonth() - i, 1))
    .map((d) => `<option value="${d.getFullYear()}-${d.getMonth()}">${d.toLocaleDateString([], { month: 'long', year: 'numeric' })}</option>`)
    .join('');
}
$('#repMake').addEventListener('click', async () => {
  const w = workspaces.find((x) => x.id === $('#repClient').value);
  const [y, m] = $('#repMonth').value.split('-').map(Number);
  const from = new Date(y, m, 1);
  const to = new Date(y, m + 1, 1);
  const ids = new Set(w ? allChannels.filter((c) => c.workspaceId === w.id).map((c) => c.id) : allChannels.map((c) => c.id));
  const stats = (await loadStats()) || { rows: [] };
  const posts = rawJobs.filter((j) => {
    const t = new Date(j.postedAt || j.createdAt);
    return j.status === 'posted' && t >= from && t < to && Object.entries(j.platforms || {}).some(([k, s]) => ids.has(k) && s.state === 'done' && !s.deleted);
  });
  const per = {};
  const rows = posts.map((j) => {
    const lines = (stats.rows.find((r) => r.id === j.id)?.lines || []).filter((l) => ids.has(l.channelId));
    const done = Object.entries(j.platforms).filter(([k, t]) => ids.has(k) && t.state === 'done' && !t.deleted);
    for (const [k, t] of done) {
      const p = (per[t.platform] ||= { posts: 0, likes: 0, comments: 0, views: 0 });
      p.posts++;
      const l = lines.find((x) => x.channelId === k);
      if (l) {
        p.likes += l.likes || 0;
        p.comments += l.comments || 0;
        p.views += l.views || 0;
      }
    }
    const score = lines.reduce((n, l) => n + (l.likes || 0) * 3 + (l.comments || 0) * 5 + (l.views || 0) / 50, 0);
    return { j, lines, done, score, thumb: lines.find((l) => l.thumb)?.thumb };
  });
  const top = [...rows].sort((a, b) => b.score - a.score).slice(0, 6);
  const accent = w?.brand.accent || '#8b5cf6';
  const month = from.toLocaleDateString([], { month: 'long', year: 'numeric' });
  const fmt = (n) => Number(n || 0).toLocaleString('en-IN');
  const logo = w?.brand.hasLogo ? `<img class="logo" src="${location.origin}/api/workspaces/${encodeURIComponent(w.id)}/logo" alt="">` : '';
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(w?.name || 'All channels')} · ${esc(month)}</title>
  <style>
  body{font-family:system-ui,"Segoe UI",Roboto,sans-serif;color:#1c1a18;margin:0;padding:36px;max-width:900px;margin:auto}
  header{display:flex;align-items:center;gap:18px;border-bottom:4px solid ${accent};padding-bottom:16px}
  header .logo{height:56px;max-width:180px;object-fit:contain;background:${w?.brand.bg || '#fff'};padding:6px;border-radius:8px}
  h1{margin:0;font-size:26px}h2{font-size:18px;margin:28px 0 10px}small,.muted{color:#777}
  .tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
  .tile{border:1px solid #e6e1da;border-radius:12px;padding:14px}.tile b{font-size:24px;display:block}
  table{width:100%;border-collapse:collapse;font-size:14px}td,th{padding:8px;border-bottom:1px solid #eee;text-align:left;vertical-align:top}
  .top{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}.top div{border:1px solid #e6e1da;border-radius:12px;overflow:hidden;font-size:13px}
  .top img{width:100%;aspect-ratio:1;object-fit:cover;display:block;background:#eee}.top p{margin:8px}
  .print{position:fixed;right:20px;top:20px;background:${accent};color:#fff;border:0;border-radius:10px;padding:10px 16px;font-weight:600;cursor:pointer}
  @media print{.print{display:none}body{padding:0}}
  </style></head><body>
  <button class="print" onclick="print()">Save as PDF</button>
  <header>${logo}<div><h1>${esc(w?.name || 'All channels')}</h1><small>Social media report · ${esc(month)}</small></div></header>
  <h2>Summary</h2>
  <div class="tiles">
    <div class="tile"><b>${posts.length}</b>posts published</div>
    ${Object.entries(per)
      .map(([p, s]) => `<div class="tile"><b>${s.posts}</b>${esc(NAMES[p] || p)} posts<br><small>${fmt(s.likes)} likes · ${fmt(s.comments)} comments${s.views ? ` · ${fmt(s.views)} views` : ''}</small></div>`)
      .join('')}
  </div>
  ${top.length ? `<h2>Top posts</h2><div class="top">${top.map((r) => `<div>${r.thumb ? `<img src="${esc(r.thumb)}" alt="">` : ''}<p><b>${esc(titleOf(r.j).slice(0, 70))}</b><br><small>${r.lines.map((l) => `${esc(NAMES[l.platform] || l.platform)}: ${fmt(l.likes)} ♥ · ${fmt(l.comments)} 💬${l.views ? ` · ${fmt(l.views)} views` : ''}`).join('<br>')}</small></p></div>`).join('')}</div>` : ''}
  <h2>All posts</h2>
  <table><tr><th>Date</th><th>Post</th><th>Channels</th></tr>
  ${rows
    .sort((a, b) => new Date(a.j.postedAt || a.j.createdAt) - new Date(b.j.postedAt || b.j.createdAt))
    .map((r) => `<tr><td>${new Date(r.j.postedAt || r.j.createdAt).toLocaleDateString()}</td><td>${esc(titleOf(r.j).slice(0, 90))}</td><td>${r.done.map(([, t]) => esc(t.channelName || t.platform)).join(', ')}</td></tr>`)
    .join('') || '<tr><td colspan="3" class="muted">No posts this month</td></tr>'}
  </table>
  <p class="muted" style="margin-top:26px;font-size:12px">Likes, comments and views as of ${new Date().toLocaleDateString()}. Reach and impressions will be added once Meta approves the insights permission.</p>
  </body></html>`;
  const win = window.open('', '_blank');
  if (!win) return toast(tr('Popup തടഞ്ഞു. ഈ site-ന് popups അനുവദിക്കൂ', 'The popup was blocked. Allow popups for this site'), true);
  win.document.write(html);
  win.document.close();
});

// =====================================================================
//  Phone app (PWA) + push notifications
// =====================================================================
let installPrompt = null;
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  $('#appInstall').hidden = false;
});
$('#appInstall').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice.catch(() => null);
  installPrompt = null;
  $('#appInstall').hidden = true;
});
const b64ToBytes = (b64) => {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
async function renderPushState() {
  const st = $('#pushState');
  if (!('PushManager' in window) || !('serviceWorker' in navigator)) {
    st.textContent = tr('ഈ browser-ൽ notifications ഇല്ല (iPhone-ൽ ആദ്യം Home Screen-ൽ ചേർക്കൂ).', 'Notifications are not available in this browser (on iPhone, add to Home Screen first).');
    $('#pushOn').hidden = true;
    return;
  }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  $('#pushOn').hidden = Boolean(sub);
  $('#pushTest').hidden = !sub;
  st.textContent = sub ? tr('ഈ device-ൽ notifications ഓണാണ് ✓', 'Notifications are on for this device ✓') : Notification.permission === 'denied' ? tr('Notifications browser settings-ൽ block ആണ്.', 'Notifications are blocked in the browser settings.') : '';
}
$('#pushOn').addEventListener('click', async () => {
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return renderPushState();
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(status.pushKey) });
    const res = await apiFetch('/api/push/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() }) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not save');
    toast(tr('Notifications ഓണായി', 'Notifications are on'));
  } catch (err) {
    toast(err.message, true);
  }
  renderPushState();
});
$('#pushTest').addEventListener('click', async () => {
  const r = await apiFetch('/api/push/test', { method: 'POST' });
  const j = await r.json().catch(() => ({}));
  toast(r.ok ? tr('Test notification അയച്ചു', 'Test notification sent') : j.error || 'Failed', !r.ok);
});

// =====================================================================
//  Settings page (tabs)
// =====================================================================
function openSettings(tab) {
  const t = ['account', 'notify', 'team', 'publishing', 'connections'].includes(tab) ? tab : document.querySelector('[data-stab-btn].on')?.dataset.stabBtn || 'account';
  $$('[data-stab-btn]').forEach((b) => b.classList.toggle('on', b.dataset.stabBtn === t));
  $$('[data-view="settings"] [data-stab]').forEach((c) => (c.dataset.hide = c.dataset.stab === t ? '' : '1'));
  if (t === 'account') loadAccount();
  if (t === 'notify') {
    loadAlerts();
    renderPushState();
  }
  if (t === 'team') loadTeam();
  if (t === 'publishing') {
    loadSlots();
    loadDefaults().then(loadDefaultsForm);
    loadCronInfo();
  }
  if (t === 'connections') {
    loadConnector();
    loadStorage();
  }
}
$('#stabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-stab-btn]');
  if (b) location.hash = `#settings/${b.dataset.stabBtn}`;
});

async function loadAccount() {
  const a = await apiFetch('/api/account').then((r) => r.json()).catch(() => null);
  if (!a) return;
  const f = $('#accForm');
  f.name.value = a.name;
  f.email.value = a.email;
  $('#accRole').textContent = a.isOwner ? 'Owner' : a.role === 'owner' ? '' : a.role;
}
$('#accForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await apiFetch('/api/account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: e.target.name.value }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) return toast(j.error || 'Could not save', true);
  toast(tr('Save ചെയ്തു', 'Saved'));
  loadStatus().catch(() => {});
});
$('#pwForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const res = await apiFetch('/api/account/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ current: f.current.value, next: f.next.value }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) return toast(j.error || 'Could not change', true);
  f.reset();
  toast(tr('Password മാറ്റി', 'Password changed'));
});

$('#delForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!confirm(tr('ഉറപ്പാണോ? ഇത് തിരിച്ചെടുക്കാൻ പറ്റില്ല.', 'Are you sure? This cannot be undone.'))) return;
  const res = await apiFetch('/api/account/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: e.target.password.value }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) return toast(j.error || 'Could not delete', true);
  location.href = '/';
});

// Composer defaults (applied to every new post).
let defaults = { ytPrivacy: 'public', ytCategory: '22', aiLang: 'mix', postTime: '19:00' };
async function loadDefaults() {
  defaults = await apiFetch('/api/settings/defaults').then((r) => (r.ok ? r.json() : defaults)).catch(() => defaults);
  applyDefaults();
}
function applyDefaults() {
  window.__postTime = defaults.postTime;
  const f = $('#form');
  if (f.privacy) f.privacy.value = defaults.ytPrivacy;
  if (f.ytCategory) f.ytCategory.value = defaults.ytCategory;
  $('#aiLang').value = defaults.aiLang;
}
function loadDefaultsForm() {
  const f = $('#defForm');
  f.ytPrivacy.value = defaults.ytPrivacy;
  f.ytCategory.value = defaults.ytCategory;
  f.aiLang.value = defaults.aiLang;
  f.postTime.value = defaults.postTime;
}
$('#defForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const res = await apiFetch('/api/settings/defaults', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ytPrivacy: f.ytPrivacy.value, ytCategory: f.ytCategory.value, aiLang: f.aiLang.value, postTime: f.postTime.value }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) return toast(j.error || 'Could not save', true);
  defaults = j;
  applyDefaults();
  toast(tr('Defaults save ചെയ്തു', 'Defaults saved'));
});
setTimeout(loadDefaults, 600);

// Storage (owner only).
async function loadStorage() {
  const card = $('#storageCard');
  const s = await apiFetch('/api/storage').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  card.hidden = !s;
  if (!s) return;
  const m = s.mine || { bytes: 0, limit: null };
  $('#storMineBar').style.width = `${m.limit ? Math.min(100, (m.bytes / m.limit) * 100).toFixed(1) : 0}%`;
  $('#storMineText').textContent = m.limit ? `${mb(m.bytes)} of ${mb(m.limit)} used by posts waiting to go out` : `${mb(m.bytes)} used · no limit on your account`;
  $('#storOwner').hidden = $('#storCleanRow').hidden = !s.owner;
  if (!s.owner) return;
  const pct = s.limit ? Math.min(100, (s.bytes / s.limit) * 100) : 0;
  $('#storBar').style.width = `${pct.toFixed(1)}%`;
  $('#storText').textContent = `${mb(s.bytes)} / ${mb(s.limit)} · ${s.files} ${tr('files', 'files')}`;
  $('#storName').textContent = s.store === 'r2' ? 'Cloudflare R2' : 'Vercel Blob';
}
$('#storClean').addEventListener('click', async () => {
  const r = await apiFetch('/api/storage/cleanup', { method: 'POST' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return toast(j.error || 'Failed', true);
  toast(tr(`വൃത്തിയാക്കി: ${j.orphans + j.expired} files`, `Cleaned up ${j.orphans + j.expired} files`));
  loadStorage();
});

// =====================================================================
//  Email verification banner
// =====================================================================
$('#verifyResend').addEventListener('click', async () => {
  const r = await apiFetch('/api/account/verify-resend', { method: 'POST' });
  const j = await r.json().catch(() => ({}));
  if (j.already) $('#verifyBar').hidden = true;
  toast(r.ok ? 'Confirmation email sent. Check your inbox (and spam).' : j.error || 'Could not send', !r.ok);
});
if (params.get('verified')) showBanner('Email confirmed ✓ Thank you!');

// =====================================================================
//  Billing details (for receipts)
// =====================================================================
async function loadBillingProfile() {
  const p = await apiFetch('/api/billing/profile').then((r) => r.json()).catch(() => ({}));
  const f = $('#billForm');
  f.name.value = p.name || '';
  f.address.value = p.address || '';
  f.gstin.value = p.gstin || '';
}
$('#billForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const r = await apiFetch('/api/billing/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: f.name.value, address: f.address.value, gstin: f.gstin.value }) });
  const j = await r.json().catch(() => ({}));
  toast(r.ok ? 'Billing details saved' : j.error || 'Could not save', !r.ok);
});

// =====================================================================
//  Client report: send now
// =====================================================================
$('#repSendNow').addEventListener('click', async () => {
  if (!wsEditing) return;
  const btn = $('#repSendNow');
  btn.disabled = true;
  try {
    const r = await apiFetch(`/api/workspaces/${encodeURIComponent(wsEditing.id)}/report/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Could not send');
    toast(`Report sent to ${j.to.join(', ')} (${j.posts} posts)`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

// =====================================================================
//  Onboarding checklist (new accounts)
// =====================================================================
const ONBOARD_KEY = 'oneupload.onboardHidden';
function renderOnboarding() {
  const card = $('#onboard');
  if (!card || localStorage.getItem(ONBOARD_KEY) || myRole === 'editor') return card && (card.hidden = true);
  const steps = [
    { done: allChannels.length > 0, title: 'Connect a channel', text: 'Instagram, Facebook Page or YouTube.', href: '#channels', cta: 'Connect' },
    { done: workspaces.length > 0, title: 'Add a client', text: 'Group channels and save the brand kit (logo, colours, contact).', href: '#channels', cta: 'Add client' },
    { done: rawJobs.some((j) => j.status === 'scheduled' || j.status === 'posted'), title: 'Schedule your first post', text: 'Upload a video or photo, or design one from a template.', href: '#create', cta: 'Create post' },
    { done: Boolean(defaults && window.__postTime && slots?.length), title: 'Set your queue times', text: 'Your usual posting times for “Add to queue”.', href: '#settings/publishing', cta: 'Set times' },
    { done: Boolean(status?.me && notifyOn), title: 'Turn on alerts', text: 'Get an email or phone notification if a post fails.', href: '#settings/notify', cta: 'Turn on' },
  ];
  const n = steps.filter((s) => s.done).length;
  if (n === steps.length) return (card.hidden = true);
  card.hidden = false;
  $('#onboardCount').textContent = `${n} of ${steps.length} done`;
  $('#onboardBar').style.width = `${(n / steps.length) * 100}%`;
  $('#onboardSteps').innerHTML = steps
    .map((s) => `<li class="${s.done ? 'done' : ''}"><span class="tickmark">${s.done ? '✓' : ''}</span><div><b>${s.title}</b><small>${s.text}</small></div>${s.done ? '' : `<a class="btn small" href="${s.href}">${s.cta}</a>`}</li>`)
    .join('');
}
let notifyOn = false;
async function loadOnboardingExtras() {
  const [n, q] = await Promise.all([
    apiFetch('/api/settings/notify').then((r) => r.json()).catch(() => ({})),
    apiFetch('/api/settings/queue').then((r) => r.json()).catch(() => ({})),
  ]);
  notifyOn = Boolean(n.on);
  if (Array.isArray(q.times)) slots = q.times;
  renderOnboarding();
}
$('#onboardHide').addEventListener('click', () => {
  localStorage.setItem(ONBOARD_KEY, '1');
  $('#onboard').hidden = true;
});
setTimeout(loadOnboardingExtras, 1500);
window.addEventListener('hashchange', () => location.hash.startsWith('#create') && renderOnboarding());

async function loadIdeas() {
  try {
    ideas = await apiFetch('/api/ideas').then((r) => r.json());
  } catch {
    return;
  }
  renderIdeas();
}
function renderIdeas() {
  $('#ideaList').innerHTML = ideas.length
    ? ideas
        .map(
          (i) => `<div class="idea">
            <p>${esc(i.text)}</p>
            <div class="foot2"><small>${timeAgo(i.createdAt)}</small>
              <button class="btn small" data-use-idea="${esc(i.id)}">✨ Use</button>
              <button class="icon-btn del" data-del-idea="${esc(i.id)}" title="Delete">${UI_ICONS.trash}</button>
            </div>
          </div>`,
        )
        .join('')
    : `<div class="empty"><span class="big">💡</span>${tr('ആശയങ്ങൾ ഒന്നുമില്ല. മനസ്സിൽ വരുന്നത് ഇവിടെ എഴുതി വെക്കൂ.', 'No ideas yet. Jot down whatever comes to mind.')}</div>`;
}
$('#ideaForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('#ideaText').value.trim();
  if (!text) return;
  const res = await apiFetch('/api/ideas', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return toast(json.error || 'Could not save', true);
  ideas.unshift(json);
  $('#ideaText').value = '';
  renderIdeas();
  toast('Idea saved 💡');
});
$('#ideaList').addEventListener('click', async (e) => {
  const use = e.target.closest('[data-use-idea]');
  const del = e.target.closest('[data-del-idea]');
  if (use) {
    const idea = ideas.find((i) => i.id === use.dataset.useIdea);
    caption.value = idea?.text || '';
    caption.dispatchEvent(new Event('input'));
    location.hash = '#create';
    toast(tr('Caption-ൽ ചേർത്തു. ഇനി video തിരഞ്ഞെടുക്കൂ', 'Added to the caption. Now choose a video'));
  } else if (del) {
    const ok = await askConfirm({ icon: '💡', title: tr('Idea delete ചെയ്യണോ?', 'Delete this idea?'), text: tr('ഈ ആശയം list-ൽ നിന്ന് മാറ്റും.', 'The idea is removed from the list.') });
    if (!ok) return;
    await apiFetch(`/api/ideas/${encodeURIComponent(del.dataset.delIdea)}/delete`, { method: 'POST' });
    ideas = ideas.filter((i) => i.id !== del.dataset.delIdea);
    renderIdeas();
  }
});

// ---------- analytics ----------
const num = (n) => (n == null ? '–' : Intl.NumberFormat([], { notation: n >= 10000 ? 'compact' : 'standard' }).format(n));
async function loadAnalytics(refresh = false) {
  $('#statTiles').innerHTML = '<div class="skeleton"></div>';
  let data;
  try {
    data = await apiFetch(`/api/analytics${refresh ? '?refresh=1' : ''}`).then((r) => r.json());
  } catch {
    return;
  }
  if (!data.error) statsData = data;
  if (data.error) {
    $('#statTiles').innerHTML = `<div class="empty">${esc(data.error)}</div>`;
    return;
  }
  const tile = (p, t) => `<div class="tile">
    <div class="th"><span class="pi ${PI_CLASS[p]}">${ICONS[p]}</span>${NAMES[p]}<small class="muted" style="margin-left:auto">${t.posts} posts</small></div>
    <div class="nums"><div><b>${num(p === 'instagram' && !data.instagramViews ? null : t.views)}</b><small>views</small></div><div><b>${num(t.likes)}</b><small>likes</small></div><div><b>${num(t.comments)}</b><small>comments</small></div></div>
  </div>`;
  const reachTile = (a) => `<div class="tile">
    <div class="th">${avatar({ platform: 'instagram', name: a.name, avatar: chanById(a.channelId)?.avatar }, 'sm')}${esc(a.name)}<small class="muted" style="margin-left:auto">${tr('കഴിഞ്ഞ 28 ദിവസം', 'last 28 days')}</small></div>
    <div class="nums"><div><b>${num(a.reach28)}</b><small>${tr('reach (account)', 'account reach')}</small></div></div>
  </div>`;
  $('#statTiles').innerHTML =
    tile('youtube', data.totals.youtube) + tile('instagram', data.totals.instagram) + (data.accounts || []).map(reachTile).join('');
  const notes = [`Updated ${timeAgo(data.updatedAt)}`];
  if (!data.instagramViews) notes.push(tr('Instagram views കാണാൻ Instagram "Reconnect" ചെയ്യൂ', 'Reconnect Instagram to see Instagram views'));
  notes.push(...data.errors);
  $('#statsNote').textContent = notes.join(' · ');

  const maxViews = Math.max(1, ...data.rows.flatMap((r) => r.lines.map((l) => l.views || 0)));
  const line = (s) => `<div class="sline">${avatar({ platform: s.platform, name: s.channelName, avatar: chanById(s.channelId)?.avatar }, 'sm')}
          <span class="muted">${esc(s.channelName || '')}</span>
          ${s.error ? `<span>${esc(s.error === 'deleted' ? 'Deleted' : s.error)}</span>` : `
          <span><b>${num(s.views)}</b> views</span><span><b>${num(s.likes)}</b> ♥</span><span><b>${num(s.comments)}</b> 💬</span>
          <span class="bar-h"><i style="width:${Math.round(((s.views || 0) / maxViews) * 100)}%"></i></span>`}
          ${s.url ? `<a class="icon-btn" href="${esc(s.url)}" target="_blank" rel="noopener" title="Open">${UI_ICONS.open}</a>` : ''}
        </div>`;
  $('#statRows').innerHTML = data.rows.length
    ? data.rows
        .map((r) => `<div class="srow"><div class="h"><b>${esc(r.title)}</b><small>${timeAgo(r.createdAt)}</small></div>${r.lines.map(line).join('')}</div>`)
        .join('')
    : `<div class="empty"><span class="big">📊</span>${tr('Post ചെയ്തതിന് ശേഷം ഇവിടെ views, likes കാണാം', 'Views and likes appear here after you post')}</div>`;
}
$('#statsRefresh').addEventListener('click', () => loadAnalytics(true));

// ---------- timer (cron-job.org) setup ----------
let cronLoaded = false;
async function loadCronInfo() {
  if (cronLoaded) return;
  cronLoaded = true;
  const info = await apiFetch('/api/cron-info').then((r) => r.json()).catch(() => ({}));
  $('#cronUrl').value = info.url || '';
}
$('#copyCron').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('#cronUrl').value).catch(() => $('#cronUrl').select());
  toast(tr('Link copy ചെയ്തു ✓', 'Link copied ✓'));
});

// ---------- Claude connector ----------
function showConnector(hasKey, url = '') {
  $('#connectorRow').hidden = !url;
  $('#connectorUrl').value = url;
  $('#revokeConnector').hidden = !hasKey;
  $('#makeConnector').textContent = hasKey ? tr('പുതിയ link ഉണ്ടാക്കൂ', 'Create a new link') : tr('Connector link ഉണ്ടാക്കൂ', 'Create connector link');
  $('#connectorNote').textContent = url
    ? tr('ഈ link ഇപ്പോൾ മാത്രമേ കാണിക്കൂ. Copy ചെയ്ത് Claude-ൽ ചേർക്കൂ.', 'This link is shown only now. Copy it and add it in Claude.')
    : hasKey
      ? tr('Connector on ആണ് ✓ (link വീണ്ടും കാണിക്കില്ല; വേണമെങ്കിൽ പുതിയത് ഉണ്ടാക്കൂ)', 'Connector is on ✓ (the link is not shown again; create a new one if you need it)')
      : '';
}
async function loadConnector() {
  const info = await apiFetch('/api/connector').then((r) => r.json()).catch(() => ({}));
  if (!$('#connectorUrl').value) showConnector(Boolean(info.hasKey));
}
$('#makeConnector').addEventListener('click', async () => {
  if (!$('#revokeConnector').hidden) {
    const ok = await askConfirm({
      icon: '🔑',
      title: tr('പുതിയ link ഉണ്ടാക്കണോ?', 'Create a new link?'),
      text: tr('പഴയ link ഉടനെ പ്രവർത്തിക്കാതാവും. Claude-ൽ പുതിയ link ചേർക്കണം.', 'The old link stops working right away. You will need to add the new link in Claude.'),
      yes: tr('ഉണ്ടാക്കൂ', 'Create'),
    });
    if (!ok) return;
  }
  const r = await apiFetch('/api/connector', { method: 'POST' }).then((x) => x.json());
  if (r.url) showConnector(true, r.url);
});
$('#revokeConnector').addEventListener('click', async () => {
  const ok = await askConfirm({
    icon: '🔌',
    title: tr('Connector off ചെയ്യണോ?', 'Turn the connector off?'),
    text: tr('Claude-ന് ഇനി One Upload ഉപയോഗിക്കാൻ പറ്റില്ല.', 'Claude will no longer be able to use One Upload.'),
    yes: tr('Off ചെയ്യൂ', 'Turn off'),
  });
  if (!ok) return;
  await apiFetch('/api/connector/revoke', { method: 'POST' });
  showConnector(false);
});
$('#copyConnector').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('#connectorUrl').value).catch(() => $('#connectorUrl').select());
  toast(tr('Link copy ചെയ്തു ✓', 'Link copied ✓'));
});

// =====================================================================
//  Sidebar channel list + one channel's Queue / Drafts / Sent
// =====================================================================
let currentCh = null; // channel id shown on the channel page
let chTab = 'queue';
let statsData = null; // last /api/analytics answer (views, likes, thumbnails)
let statsLoading = null;

const targetOf = (j, id) => j.platforms?.[id];
const chScheduled = (id) => allJobs.filter((j) => j.status === 'scheduled' && targetOf(j, id));

// Sidebar channels, grouped in one folder per client (open / closed is remembered per device).
const FOLDER_KEY = 'oneupload.closedFolders';
const closedFolders = new Set(JSON.parse(localStorage.getItem(FOLDER_KEY) || '[]'));
function sideChannelRow(c) {
  const n = chScheduled(c.id).length;
  const sub = c.platform === 'facebook' ? 'Facebook Page' : c.platform === 'youtube' ? 'YouTube' : c.info?.pageName ? `Instagram · ${c.info.pageName}` : 'Instagram';
  const bad = channelHealth[c.id]?.ok === false;
  const title = bad ? `Needs reconnecting: ${channelHealth[c.id].error}` : `${channelLabel(c)} · ${n} scheduled`;
  return `<a class="side-ch ${c.id === currentCh && location.hash.startsWith('#ch/') ? 'active' : ''} ${bad ? 'bad' : ''}" href="${bad ? '#channels' : `#ch/${encodeURIComponent(c.id)}`}" title="${esc(title)}">
    ${avatar(c, 'md')}<span class="nm"><b>${esc(c.username || c.name)}</b><small>${bad ? '⚠ Reconnect' : esc(sub)}</small></span><span class="n">${n || ''}</span></a>`;
}
function renderSideChannels() {
  const box = $('#sideChannels');
  if (!box) return;
  const list = allChannels.length ? allChannels : channels;
  if (!list.length) {
    box.innerHTML = `<div class="side-empty">No channels yet. <a href="#channels">Connect one →</a></div>`;
    return;
  }
  const groups = workspaces
    .map((w) => ({ id: w.id, name: w.name, color: w.brand?.accent, items: list.filter((c) => c.workspaceId === w.id) }))
    .filter((g) => g.items.length);
  const loose = list.filter((c) => !workspaces.some((w) => w.id === c.workspaceId));
  if (!groups.length) {
    box.innerHTML = list.map(sideChannelRow).join('');
    return;
  }
  if (loose.length) groups.push({ id: '_other', name: 'Other channels', color: null, items: loose });
  box.innerHTML = groups
    .map((g) => {
      const closed = closedFolders.has(g.id) && !g.items.some((c) => c.id === currentCh && location.hash.startsWith('#ch/'));
      const total = g.items.reduce((n, c) => n + chScheduled(c.id).length, 0);
      const warn = g.items.some((c) => channelHealth[c.id]?.ok === false);
      return `<div class="side-folder ${closed ? 'closed' : ''}">
        <button type="button" class="folder-head" data-folder="${esc(g.id)}" aria-expanded="${!closed}">
          <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>
          <svg class="fic" viewBox="0 0 24 24" fill="${g.color ? esc(g.color) : 'none'}" fill-opacity="${g.color ? '0.25' : '0'}" stroke="${g.color ? esc(g.color) : 'currentColor'}" stroke-width="2" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
          <span class="fname">${esc(g.name)}${warn ? ' <span class="fwarn" title="A channel needs reconnecting">⚠</span>' : ''}</span>
          <span class="fcount">${g.items.length}</span>
          ${total ? `<span class="n">${total}</span>` : ''}
        </button>
        <div class="folder-body">${g.items.map(sideChannelRow).join('')}</div>
      </div>`;
    })
    .join('');
}
$('#sideChannels').addEventListener('click', (e) => {
  const h = e.target.closest('[data-folder]');
  if (!h) return;
  const id = h.dataset.folder;
  if (closedFolders.has(id)) closedFolders.delete(id);
  else closedFolders.add(id);
  localStorage.setItem(FOLDER_KEY, JSON.stringify([...closedFolders]));
  renderSideChannels();
});

async function loadStats(refresh = false) {
  if (statsData && !refresh) return statsData;
  statsLoading ||= apiFetch(`/api/analytics${refresh ? '?refresh=1' : ''}`)
    .then((r) => r.json())
    .then((d) => (statsData = d.error ? statsData : d))
    .catch(() => statsData)
    .finally(() => (statsLoading = null));
  return statsLoading;
}
const statLine = (postId, chId) => statsData?.rows?.find((r) => r.id === postId)?.lines?.find((l) => l.channelId === chId) || null;

function ytThumb(url) {
  const m = String(url || '').match(/(?:shorts\/|v=|youtu\.be\/)([\w-]{6,})/);
  return m ? `https://i.ytimg.com/vi/${m[1]}/mqdefault.jpg` : null;
}

function postCard(j, c, mode) {
  const t = targetOf(j, c.id) || {};
  const line = mode === 'sent' ? statLine(j.id, c.id) : null;
  const thumb = line?.thumb || (c.platform === 'youtube' ? ytThumb(t.url) : null);
  const stored = !thumb && j.preview ? mediaInner(j) : '';
  const others = Object.entries(j.platforms || {}).filter(([k]) => k !== c.id);
  const photo = j.type === 'photo' || j.type === 'carousel';
  const overdue = j.status === 'scheduled' && new Date(j.scheduledAt) < new Date();

  let stats = '';
  if (mode === 'sent' && t.state === 'done' && !t.deleted && c.platform !== 'facebook') {
    if (line && !line.error) {
      const cell = (label, v) => `<div><small>${label}</small><b>${num(v)}</b></div>`;
      stats = `<div class="stats">${line.views != null ? cell('Views', line.views) : ''}${cell('Likes', line.likes)}${cell('Comments', line.comments)}</div>`;
    } else if (!statsData) {
      stats = `<div class="stats"><div><small>${tr('Stats എടുക്കുന്നു…', 'Loading stats…')}</small></div></div>`;
    }
  }

  let info = '';
  let acts = '';
  if (mode === 'sent') {
    if (t.deleted) info = `<span class="tag deleted">Deleted</span>`;
    else if (isActive(t)) info = `<span class="spin"></span> ${esc(t.message || tr('Post ചെയ്യുന്നു…', 'Posting…'))}`;
    else if (t.state === 'error') info = `✕ ${esc(t.message || 'Failed')}`;
    else info = `${tr('Post ചെയ്തത്', 'Posted')} ${timeAgo(j.postedAt || j.createdAt)}`;
    if (t.state === 'error' && j.canRetry) acts += `<button class="btn small retry" data-retry="${esc(j.id)}" data-platform="${esc(c.id)}">${UI_ICONS.retry} Retry</button>`;
    if (t.url && !t.deleted) acts += `<a class="btn" href="${esc(t.url)}" target="_blank" rel="noopener">${UI_ICONS.open.replace('<svg', '<svg width="15" height="15"')} ${tr('Post കാണൂ', 'Go to post')}</a>`;
    if (t.state === 'done' && !t.deleted) acts += `<button class="icon-btn del" data-del="${esc(j.id)}" data-platform="${esc(c.id)}" title="${tr('Delete ചെയ്യൂ', 'Delete')}">${UI_ICONS.trash}</button>`;
  } else {
    info = j.status === 'draft' ? tr('Draft · സമയം വെച്ചിട്ടില്ല', 'Draft · no time set') : overdue ? tr('സമയം കഴിഞ്ഞു, ഉടനെ post ആവും', 'Due now, going out shortly') : `${tr('Schedule ചെയ്തത്', 'Scheduled for')} ${fmtWhen(j.scheduledAt)}`;
    acts = `<button class="btn small" data-act="now" data-id="${esc(j.id)}">⚡ ${tr('ഇപ്പോൾ post', 'Post now')}</button>
      <button class="icon-btn" data-act="edit" data-id="${esc(j.id)}" title="Edit">${EDIT_ICON}</button>
      <button class="icon-btn del" data-act="delete" data-id="${esc(j.id)}" title="Delete">${UI_ICONS.trash}</button>`;
  }

  return `<div class="pcard ${overdue ? 'overdue' : ''}">
    <div class="pbody">
      <div style="min-width:0">
        <div class="who">${avatar(c, 'md')}<b>${esc(c.username || c.name)}</b><span class="chip">${typeLabel(j)}</span></div>
        <p class="cap">${esc(j.caption || j.fileName || '')}</p>
        ${others.length ? `<div class="others">${tr('ഇവിടെയും:', 'Also on:')} ${others.map(([k, o]) => targetAvatar(k, o)).join('')}</div>` : ''}
      </div>
      <div class="thumb ${j.type === 'story' ? 'tall' : ''}">${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : stored || (photo ? '🖼️' : '🎬')}</div>
    </div>
    ${stats}
    <div class="pfoot"><span class="info ${t.state === 'error' && mode === 'sent' ? 'err' : ''}">${info}</span>${acts}</div>
  </div>`;
}

function renderChannelView() {
  const c = chanById(currentCh);
  if (!c) {
    $('#chId').innerHTML = '';
    $('#chList').innerHTML = `<div class="empty"><span class="big">🔗</span>${tr('ഈ channel ഇപ്പോൾ ഇല്ല.', 'This channel is not connected any more.')} <a href="#channels">Channels →</a></div>`;
    return;
  }
  const mine = allJobs.filter((j) => targetOf(j, c.id));
  const queue = mine.filter((j) => j.status === 'scheduled').sort((a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt));
  const drafts = mine.filter((j) => j.status === 'draft');
  const sent = mine
    .filter((j) => j.status === 'posted' || j.status === 'posting')
    .sort((a, b) => new Date(b.postedAt || b.createdAt) - new Date(a.postedAt || a.createdAt));
  const weekAgo = Date.now() - 7 * 864e5;
  const thisWeek = sent.filter((j) => targetOf(j, c.id).state === 'done' && new Date(j.postedAt || j.createdAt) > weekAgo).length;

  const sub = [NAMES[c.platform], c.platform === 'instagram' && c.info?.pageName ? c.info.pageName : ''].filter(Boolean).join(' · ');
  $('#chId').innerHTML = `${avatar(c, 'lg')}<div style="min-width:0"><h2>${esc(c.username || c.name)}</h2>
    <small>${tr(`ഈ ആഴ്ച ${thisWeek} posts`, `${thisWeek} ${thisWeek === 1 ? 'post' : 'posts'} sent this week`)} · ${esc(sub)}</small></div>`;
  $('#chNew').href = `#new/${encodeURIComponent(c.id)}`;
  $$('[data-chcount]').forEach((el) => (el.textContent = { queue: queue.length, draft: drafts.length, sent: sent.length }[el.dataset.chcount]));
  $$('.ch-tab').forEach((b) => b.classList.toggle('on', b.dataset.chtab === chTab));
  $('#chTz').textContent = `🌐 ${Intl.DateTimeFormat().resolvedOptions().timeZone || ''}`;

  const list = { queue, draft: drafts, sent }[chTab];
  if (!list.length) {
    const msg = {
      queue: tr('Queue കാലിയാണ്. “New post”-ൽ Schedule തിരഞ്ഞെടുത്ത് സമയം വെക്കൂ.', 'The queue is empty. Use “New post” and pick Schedule to add one.'),
      draft: tr('Drafts ഇല്ല', 'No drafts'),
      sent: tr('ഈ channel-ൽ One Upload വഴി ഇതുവരെ ഒന്നും post ചെയ്തിട്ടില്ല', 'Nothing has been posted to this channel from One Upload yet'),
    }[chTab];
    $('#chList').innerHTML = `<div class="empty"><span class="big">${{ queue: '🗓️', draft: '📝', sent: '📭' }[chTab]}</span>${msg}</div>`;
    return;
  }
  if (chTab === 'draft') {
    $('#chList').innerHTML = `<div class="feed-day"><div class="items">${list.map((j) => postCard(j, c, 'draft')).join('')}</div></div>`;
    return;
  }
  const groups = new Map();
  for (const j of list) {
    const d = new Date(chTab === 'queue' ? j.scheduledAt : j.postedAt || j.createdAt);
    const key = dayKey(d);
    if (!groups.has(key)) groups.set(key, { d, items: [] });
    groups.get(key).items.push({ j, d });
  }
  const head = (d) => {
    const l = dayLabel(d);
    const date = d.toLocaleDateString([], { month: 'long', day: 'numeric' });
    return ['Today', 'Tomorrow'].includes(l) ? `${l}, <span>${esc(date)}</span>` : esc(l);
  };
  $('#chList').innerHTML = [...groups.values()]
    .map(
      (g) => `<div class="feed-day"><h4>${head(g.d)}</h4><div class="items">${g.items
        .map(({ j, d }) => `<div class="feed-row"><div class="when"><b>${fmtTime(d.toISOString())}</b><small>${chTab === 'queue' ? tr('Schedule', 'Scheduled') : tr('Post ചെയ്തു', 'Sent')}</small></div>${postCard(j, c, chTab)}</div>`)
        .join('')}</div></div>`,
    )
    .join('');
  if (chTab === 'sent' && !statsData) loadStats().then(() => !$('[data-view="channel"].view').hidden && renderChannelView());
}

$('#chTabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-chtab]');
  if (!b) return;
  chTab = b.dataset.chtab;
  renderChannelView();
});
$('.chview .seg-mini').addEventListener('click', (e) => {
  const b = e.target.closest('[data-layout]');
  if (b?.dataset.layout !== 'calendar') return;
  calFilter = currentCh;
  location.hash = '#calendar';
});
$('#chList').addEventListener('click', (e) => {
  const retryBtn = e.target.closest('[data-retry]');
  if (retryBtn) return retryPost(retryBtn);
  const delBtn = e.target.closest('[data-del]');
  if (delBtn) return deletePost(delBtn);
});

// Calendar: optional filter to one channel.
function renderCalFilter() {
  const sel = $('#calFilter');
  sel.innerHTML = `<option value="">${tr('എല്ലാ channels', 'All channels')}</option>` + channels.map((c) => `<option value="${esc(c.id)}">${esc(channelLabel(c))}</option>`).join('');
  sel.value = calFilter && chanById(calFilter) ? calFilter : '';
}
$('#calFilter').addEventListener('change', (e) => {
  calFilter = e.target.value || null;
  renderCalendar();
});

// Mobile: the sidebar slides in.
const setSide = (open) => {
  document.body.classList.toggle('side-open', open);
  $('#sideScrim').hidden = !open;
};
$('#sideOpen').addEventListener('click', () => setSide(true));
$('#sideClose').addEventListener('click', () => setSide(false));
$('#sideScrim').addEventListener('click', () => setSide(false));

// "New post" from a channel page: tick only that channel in the composer.
function preselectChannel(id) {
  // Saved first: if channels are still loading, the picker reads it when it renders.
  localStorage.setItem(CHANNEL_KEY, JSON.stringify([id]));
  $$('input[name=channels]').forEach((i) => (i.checked = i.value === id));
  updatePickedCount();
}

// ---------- navigation ----------
const VIEW_NAMES = ['create', 'queue', 'calendar', 'posted', 'ideas', 'analytics', 'channels', 'channel', 'bio', 'auto', 'plan', 'settings'];
function showView(hash) {
  let name = hash;
  let arg = null;
  const slash = hash.indexOf('/');
  if (slash > 0) {
    name = hash.slice(0, slash);
    arg = decodeURIComponent(hash.slice(slash + 1));
  }
  if (name === 'ch') name = 'channel';
  if (name === 'new') {
    name = 'create';
    if (arg) preselectChannel(arg);
  }
  if (!VIEW_NAMES.includes(name) || (name === 'channel' && !arg)) name = 'create';
  if (name === 'channel') {
    if (arg !== currentCh) chTab = 'queue';
    currentCh = arg;
  }
  setSide(false);
  $$('.view').forEach((v) => (v.hidden = v.dataset.view !== name));
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === name));
  renderSideChannels();
  if (['queue', 'calendar', 'posted', 'channel'].includes(name)) loadJobs();
  if (name === 'channels') loadStatus().catch(() => {});
  if (name === 'channel') renderChannelView();
  if (name === 'calendar') {
    renderCalFilter();
    renderCalendar();
  } else if (name !== 'channel') calFilter = null;
  if (name === 'ideas') loadIdeas();
  if (name === 'bio') loadBio();
  if (name === 'auto') loadRules();
  if (name === 'plan') loadPlan(arg);
  if (name === 'queue') renderFestivals();
  if (name === 'analytics') renderReportForm();
  if (name === 'settings') openSettings(arg);
  if (name === 'queue') loadSlots();
  if (name === 'analytics') loadAnalytics();

  window.scrollTo({ top: 0, behavior: 'smooth' });
}
window.addEventListener('hashchange', () => showView(location.hash.slice(1)));
showView(location.hash.slice(1));

loadStatus()
  .then(() => pendingPick && openPicker(pendingPick))
  .catch(() => {});
loadJobs();


function typeLabel(j) {
  return { reel: 'Reel', video: 'Video', photo: 'Photo', carousel: 'Carousel', story: 'Story' }[j.type] || 'Video';
}


// =====================================================================
//  Music (built-in, copyright-free tracks made for One Upload)
// =====================================================================


async function loadMusic() {
  const j = await fetch('/music/tracks.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  musicTracks = j?.tracks || [];
  const opts = musicTracks.map((t) => `<option value="${esc(t.id)}">${esc(t.name)} · ${esc(t.mood)}</option>`).join('');
  for (const id of ['#musicSelect', '#editMusic', '#bulkMusic']) $(id).insertAdjacentHTML('beforeend', opts);
  if (musicTracks.length) $('#bulkMusic').value = musicTracks[0].id;
  $('#musicBulk').hidden = !musicTracks.length;
  fillBulkMusicClients();
  updateMusicUi();
}

// ▶ Listen buttons: data-play points at the select whose track to play.
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-play]');
  if (!b) return;
  const id = $(b.dataset.play).value;
  const playing = musicAudio && !musicAudio.paused && musicAudio.dataset.id === id && musicAudio.dataset.btn === b.dataset.play;
  musicAudio?.pause();
  $$('[data-play]').forEach((x) => (x.textContent = '▶ Listen'));
  if (playing) return;
  const t = musicTracks.find((x) => x.id === id);
  if (!t) return toast('Choose a track first', true);
  musicAudio = new Audio(t.file);
  musicAudio.dataset.id = id;
  musicAudio.dataset.btn = b.dataset.play;
  musicAudio.onended = () => (b.textContent = '▶ Listen');
  musicAudio.play().then(() => (b.textContent = '⏸ Stop')).catch(() => toast('Could not play the track', true));
});

function fillBulkMusicClients() {
  const sel = $('#bulkMusicWs');
  const cur = sel.value;
  sel.innerHTML = `<option value="">All clients</option>${workspaces.map((w) => `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join('')}<option value="none">Other channels</option>`;
  sel.value = [...sel.options].some((o) => o.value === cur) ? cur : '';
}
$('#bulkMusicWs').addEventListener('focus', fillBulkMusicClients);
$('#bulkMusicGo').addEventListener('click', async () => {
  const music = $('#bulkMusic').value;
  const ws = $('#bulkMusicWs').value;
  const name = musicTracks.find((t) => t.id === music)?.name;
  const who = ws ? $('#bulkMusicWs').selectedOptions[0].textContent : 'all clients';
  const ok = await askConfirm({
    icon: '🎵',
    title: music ? `Add "${name}"?` : 'Remove music?',
    text: music
      ? `Every scheduled single photo and photo story for ${who} gets this track. They go out as 15-second videos (photos as Reels, stories as video stories).`
      : `Scheduled posts for ${who} go back to plain photos.`,
    yes: music ? 'Add music' : 'Remove music',
  });
  if (!ok) return;
  const r = await apiFetch('/api/posts/music', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ music, workspaceId: ws || undefined }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return toast(j.error || 'Failed', true);
  $('#bulkMusicNote').textContent = music ? `🎵 "${name}" is on ${j.updated} posts.` : `Music removed from ${j.updated} posts.`;
  toast(music ? `Music added to ${j.updated} posts` : `Music removed from ${j.updated} posts`);
  loadJobs();
});
loadMusic();

$('#editMusicPreview').addEventListener('click', async () => {
  if (!editing) return;
  const music = $('#editMusic').value;
  if (!music) return toast('Choose a track first', true);
  const b = $('#editMusicPreview');
  b.disabled = true;
  b.textContent = '⏳ Making video…';
  try {
    const r = await apiFetch(`/api/jobs/${encodeURIComponent(editing.id)}/music-preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ music }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Could not make the preview');
    musicAudio?.pause();
    const v = $('#editMusicVideo');
    v.src = j.url;
    v.hidden = false;
    v.play().catch(() => {});
  } catch (err) {
    toast(err.message, true);
  } finally {
    b.disabled = false;
    b.textContent = '🎬 Preview video';
  }
});
