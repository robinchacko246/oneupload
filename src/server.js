// One Upload — multi-user social media scheduler (YouTube, Instagram, Facebook Pages).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import multer from 'multer';
import { del as blobDel, get as blobGet, list as blobList, put as blobPut, issueSignedToken, presignUrl } from '@vercel/blob';
import { handleUpload } from '@vercel/blob/client';
import { waitUntil } from '@vercel/functions';
import { config } from './config.js';
import * as db from './db.js';
import { hashPassword, hmac, safeEqual, verifyPassword } from './secure.js';
import { blobAccess, useBlob, withBlobAccess } from './store.js';
import { isR2Url, r2Del, r2Get, r2GetUrl, r2Key, r2List, r2On, r2Put, r2PutUrl } from './media.js';
import { getAnalytics } from './analytics.js';
import { mcpHandler } from './mcp.js';
import { aiConfigured, writeCaption } from './ai.js';
import { canWatermarkVideo, makeThumb, photoToMusicVideo, watermarkVideo } from './watermark.js';
import { MUSIC_TRACKS } from './musicTracks.js';
import { notifyConfigured, sendEmail, sendHtmlEmail } from './notify.js';
import { sendPush, vapidKeys } from './push.js';
import { EXTRA_PRICE, PLANS, TRIAL, addAddon, billingConfigured, billingEnforced, cancelSubscription, checkoutSignatureOk, createOrder, createSubscription, deleteAddon, orderSignatureOk, planById, planByRazorpayId, switchPlan, webhookSignatureOk } from './billing.js';
import { migrateLegacyData } from './migrate.js';
import {
  deleteYouTubeVideo,
  uploadToYouTube,
  youtubeAuthUrl,
  youtubeCanDelete,
  youtubeConfigured,
  youtubeExchangeCode,
  youtubeIdFromUrl,
  youtubeCheck,
  youtubePlaylists,
} from './youtube.js';
import {
  deleteFacebookPost,
  deleteInstagramMedia,
  facebookIdFromUrl,
  instagramCanDelete,
  metaAuthUrl,
  metaConfigured,
  metaExchangeCode,
  pageFromChannel,
  addFirstComment,
  metaCheck,
  pageLocation,
  publishFacebookPhotos,
  publishInstagramMedia,
  publishInstagramStory,
  publishFacebookStory,
  instagramRecentMedia,
  instagramMediaUrl,
  uploadToFacebook,
  uploadToInstagram,
} from './meta.js';

// Built-in music (original tracks made by tools/make_music.py, free to use without credit).
const MUSIC = MUSIC_TRACKS;
const musicTrack = (id) => MUSIC.find((t) => t.id === id) || null;
// The mp3 from public/music; on Vercel that folder is served by the CDN, so it is downloaded once if missing.
async function musicPath(t) {
  const local = path.join(config.paths.public, 'music', `${t.id}.mp3`);
  if (fs.existsSync(local)) return local;
  const cached = path.join(config.paths.uploads, `music-${t.id}.mp3`);
  if (!fs.existsSync(cached)) await downloadTo(`${config.baseUrl}${t.file}`, cached);
  return cached;
}
// Music goes on single photos and stories that are one photo (they are posted as a short video).
const canHaveMusic = (type) => type === 'photo' || type === 'story';

const MAX_VIDEO_BYTES = 300 * 1024 * 1024; // 300 MB (Instagram's limit for Reels)
const PLATFORMS = ['youtube', 'instagram', 'facebook'];

const app = express();
app.disable('x-powered-by');

// ---------- signed public links to local files (Instagram downloads by URL when running on https) ----------
function signMedia(file, exp) {
  return crypto.createHmac('sha256', config.mediaSecret).update(`${file}:${exp}`).digest('hex');
}

function publicMediaUrl(file) {
  const exp = Date.now() + 6 * 60 * 60 * 1000;
  return `${config.baseUrl}/media/${encodeURIComponent(file)}?exp=${exp}&sig=${signMedia(file, exp)}`;
}

app.get('/media/:file', (req, res) => {
  const file = path.basename(req.params.file);
  const exp = Number(req.query.exp);
  if (!(exp > Date.now()) || !safeEqual(String(req.query.sig || ''), signMedia(file, exp))) return res.status(403).send('Forbidden');
  const full = path.join(config.paths.uploads, file);
  if (!fs.existsSync(full)) return res.status(404).send('Not found');
  res.sendFile(full);
});

// =====================================================================
//  Accounts: sign up, log in, sessions
// =====================================================================

const SESSION_COOKIE = 'ou_session';
const SESSION_DAYS = 30;

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

// Messages follow the language the user picked in the app (cookie set by public/i18n.js).
const tr = (req, ml, en) => (readCookie(req, 'ou_lang') === 'ml' ? ml : en);

const isHttps = (req) => req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0] === 'https';

function startSession(req, res, userId) {
  const exp = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  res.cookie(SESSION_COOKIE, `${userId}.${exp}.${hmac('session', `${userId}.${exp}`)}`, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps(req),
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

function sessionUserId(req) {
  const [userId, exp, sig] = readCookie(req, SESSION_COOKIE).split('.');
  if (!userId || !exp || !sig || Number(exp) < Date.now()) return null;
  return safeEqual(sig, hmac('session', `${userId}.${exp}`)) ? userId : null;
}

// Scripts may use HTTP Basic auth with the invite code; that acts as the owner account.
async function basicAuthOwner(req) {
  const [scheme, encoded] = String(req.headers.authorization || '').split(' ');
  if (scheme !== 'Basic' || !encoded || !config.appPassword) return null;
  const pass = Buffer.from(encoded, 'base64').toString().split(':').slice(1).join(':');
  if (!safeEqual(pass, config.appPassword)) return null;
  const [owner] = await db.q('SELECT id FROM users WHERE is_owner ORDER BY created_at LIMIT 1');
  return owner?.id || null;
}

app.use(express.json({ limit: '1mb', verify: (req, res, buf) => req.originalUrl.startsWith('/api/billing/webhook') && (req.rawBody = buf) }));

const asyncRoute = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) res.status(err.status || 500).json({ error: err.message });
  });

const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || ''));
// Sign-up is open to anyone. Set REQUIRE_INVITE=1 to require the invite code (APP_PASSWORD) again.
const inviteRequired = () => process.env.REQUIRE_INVITE === '1' && Boolean(config.appPassword);
const slow = () => new Promise((r) => setTimeout(r, 600)); // slows down password guessing

app.get(
  '/api/auth-info',
  asyncRoute(async (req, res) => {
    const users = await db.countUsers();
    res.json({ firstUser: users === 0, inviteRequired: inviteRequired() });
  }),
);

app.post(
  '/api/register',
  asyncRoute(async (req, res) => {
    const { name = '', email = '', password = '', invite = '' } = req.body || {};
    if (inviteRequired() && !safeEqual(invite, config.appPassword)) {
      await slow();
      return res.status(403).json({ error: tr(req, 'Invite code തെറ്റാണ്', 'Wrong invite code') });
    }
    if (!validEmail(email)) return res.status(400).json({ error: tr(req, 'ശരിയായ email കൊടുക്കൂ', 'Enter a valid email') });
    if (String(password).length < 8) return res.status(400).json({ error: tr(req, 'Password കുറഞ്ഞത് 8 അക്ഷരം വേണം', 'Password must be at least 8 characters') });
    if (await db.findUserByEmail(email)) return res.status(400).json({ error: tr(req, 'ഈ email-ൽ already account ഉണ്ട്. Login ചെയ്യൂ.', 'An account with this email already exists. Log in instead.') });
    const first = (await db.countUsers()) === 0;
    const user = await db.createUser({ email, name: String(name).trim().slice(0, 80), passwordHash: hashPassword(password), isOwner: first });
    // Everyone starts on the free trial; a paid plan chosen at sign-up is paid on the Plan page next.
    await db.saveSettings(user.id, { billing: { trialStarted: new Date().toISOString(), trialEnds: new Date(Date.now() + TRIAL.days * 864e5).toISOString(), chosenAtSignup: ['starter', 'pro', 'agency'].includes(req.body?.plan) ? req.body.plan : 'trial' } }).catch(() => {});
    // The first account takes over the channels and posts from the single-user version.
    if (first) await migrateLegacyData(user.id).catch((err) => console.error('[migrate]', err));
    sendVerifyEmail(user).catch((err) => console.error('[verify mail]', err.message));
    startSession(req, res, user.id);
    res.json({ ok: true });
  }),
);

app.post(
  '/api/login',
  asyncRoute(async (req, res) => {
    const { email = '', password = '' } = req.body || {};
    const user = validEmail(email) ? await db.findUserByEmail(email) : null;
    if (!user || !verifyPassword(password, user.passwordHash)) {
      await slow();
      return res.status(401).json({ error: tr(req, 'Email അല്ലെങ്കിൽ password തെറ്റാണ്', 'Wrong email or password') });
    }
    startSession(req, res, user.id);
    res.json({ ok: true });
  }),
);

app.post('/api/logout', (req, res) => {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.json({ ok: true });
});

// ---------- Claude connector (MCP) ----------
// The connector URL is /mcp/<key>; the key is shown once and only its sha256 is stored.
const keyHash = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');

async function mcpUser(req) {
  const bearer = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)/i)?.[1];
  const key = req.params.key || bearer;
  if (!key || !key.startsWith('ou_')) return null;
  return (await db.findUserByApiKeyHash(keyHash(key)))?.id || null;
}

const mcpApi = {
  listChannels: (userId) => db.listChannels(userId),
  listPosts: async (userId) => (await db.listPosts(userId, 200)).map(publicPost),
  getPost: async (userId, id) => {
    const p = liveJobs.get(id) || (await db.getPost(userId, id));
    return p && p.userId === userId ? publicPost(p) : null;
  },
  editPost: (userId, id, change) => editPost(userId, id, change),
  removePost: (userId, id) => removePost(userId, id),
  analytics: (userId, refresh) => getAnalytics(userId, refresh),
  createPostFromUrls,
};
app.all(['/mcp', '/mcp/:key'], mcpHandler(mcpApi, mcpUser));

const OPEN_PATHS = new Set([
  '/login',
  '/login.html',
  '/login.js', '/i18n.js',
  '/style.css',
  '/favicon.svg',
  '/privacy.html',
  '/terms.html',
  '/data-deletion.html',
  '/app-icon.png',
  '/api/cron',
  '/api/tick',
  '/api/auth-info',
  '/home.html',
  '/reset.html',
  '/api/password/forgot',
  '/api/password/reset',
  '/api/verify-email',
  '/manifest.webmanifest',
  '/sw.js',
  '/icon-192.png',
  '/icon-512.png',
  '/api/billing/webhook',
]);

// Everything below needs a logged-in user (req.userId).
app.use((req, res, next) => {
  if (OPEN_PATHS.has(req.path) || req.path.startsWith('/b/') || req.path.startsWith('/r/')) return next();
  // Visitors who are not logged in get the public home page at "/".
  if (req.path === '/' && !sessionUserId(req) && !req.headers.authorization) return res.sendFile(path.join(config.paths.public, 'home.html'));
  (async () => {
    req.userId = sessionUserId(req) || (await basicAuthOwner(req));
    if (req.userId) {
      // Team members work in the owner's account.
      req.actorId = req.userId;
      req.role = 'owner';
      const team = await teamFor(req.userId);
      if (team) {
        req.userId = team.ownerId;
        req.role = team.role;
      }
      const block = roleBlock(req);
      if (block) return req.path.startsWith('/api/') ? res.status(403).json({ error: block }) : res.redirect(`/?error=${encodeURIComponent(block)}`);
      return next();
    }
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Login required' });
    res.redirect(`/login.html?next=${encodeURIComponent(req.originalUrl)}`);
  })().catch((err) => {
    console.error(err);
    res.status(500).json({ error: err.message });
  });
});

// Team membership lookups are cached briefly (one per request otherwise).
const teamCache = new Map();
async function teamFor(userId) {
  const hit = teamCache.get(userId);
  if (hit && Date.now() - hit.at < 60_000) return hit.team;
  const team = await db.teamOf(userId).catch(() => null);
  teamCache.set(userId, { at: Date.now(), team });
  return team;
}
// Editors make drafts only; admins can do everything except team and billing.
const EDITOR_ALLOWED = [/^\/api\/(upload|blob-upload|ai\/caption|ideas|logout|team\/leave|account|account\/password|account\/delete|push\/(subscribe|unsubscribe|test))$/, /^\/api\/ideas\/[^/]+\/delete$/, /^\/api\/jobs\/[^/]+\/edit$/];
function roleBlock(req) {
  if (req.role === 'owner') return null;
  const isTeamOrBilling = /^\/api\/(team|billing)(\/|$)/.test(req.path) && !/^\/api\/team\/(leave|me)$/.test(req.path);
  if (isTeamOrBilling && req.method !== 'GET') return 'Only the account owner can change the team or the plan';
  if (req.role === 'admin') return null;
  if (/^\/auth\//.test(req.path)) return 'Only the owner or an admin can connect channels';
  if (req.method === 'GET') return null;
  if (EDITOR_ALLOWED.some((r) => r.test(req.path))) {
    if (req.body && typeof req.body === 'object' && 'mode' in req.body) req.body.mode = 'draft';
    if (/^\/api\/upload$/.test(req.path) && req.body && typeof req.body === 'object') req.body.mode = 'draft';
    return null;
  }
  return 'Editors can make drafts; the owner or an admin publishes them';
}

app.get('/login', (req, res) => res.redirect('/login.html'));
app.use(express.static(config.paths.public));

// =====================================================================
//  Channels
// =====================================================================

// OAuth "state" carries the user id and is signed, so any server instance can check it.
function newState(userId) {
  const payload = `${userId}.${Date.now() + 10 * 60 * 1000}.${crypto.randomBytes(6).toString('hex')}`;
  return `${payload}.${hmac('state', payload)}`;
}

function checkState(state, userId) {
  const i = String(state).lastIndexOf('.');
  if (i < 0) return false;
  const payload = state.slice(0, i);
  const [uid, exp] = payload.split('.');
  return uid === userId && Number(exp) > Date.now() && safeEqual(state.slice(i + 1), hmac('state', payload));
}

async function canConnect(req) {
  const u = await db.getUser(req.actorId || req.userId).catch(() => null);
  return Boolean(u?.isOwner || u?.emailVerified);
}
const backToChannels = (res, params) => res.redirect(`/?${new URLSearchParams(params)}#channels`);

app.get('/auth/google', async (req, res) => {
  if (!(await canConnect(req))) return backToChannels(res, { error: 'Confirm your email first: open the link we sent you (or resend it from the banner).' });
  if (!youtubeConfigured()) return backToChannels(res, { error: 'Google keys are missing on the server' });
  res.redirect(youtubeAuthUrl(newState(req.userId)));
});

app.get('/auth/google/callback', async (req, res) => {
  try {
    if (req.query.error) throw new Error(String(req.query.error));
    if (!checkState(String(req.query.state || ''), req.userId)) throw new Error('Login link expired, try again');
    const { tokens, channel } = await youtubeExchangeCode(String(req.query.code));
    const known = (await db.listChannels(req.userId)).some((c) => c.platform === 'youtube' && c.externalId === String(channel.id));
    if (!known) await needRoom(req.userId, 1);
    await db.upsertChannel(req.userId, {
      platform: 'youtube',
      externalId: channel.id,
      name: channel.title,
      username: channel.handle,
      avatar: channel.avatar,
      secret: { tokens },
      info: {},
    });
    backToChannels(res, { connected: channel.title });
  } catch (err) {
    backToChannels(res, { error: `YouTube: ${err.message}` });
  }
});

app.get('/auth/facebook', async (req, res) => {
  if (!(await canConnect(req))) return backToChannels(res, { error: 'Confirm your email first: open the link we sent you (or resend it from the banner).' });
  if (!metaConfigured()) return backToChannels(res, { error: 'Meta keys are missing on the server' });
  res.redirect(metaAuthUrl(newState(req.userId)));
});

app.get('/auth/facebook/callback', async (req, res) => {
  try {
    if (req.query.error) throw new Error(String(req.query.error_description || req.query.error));
    if (!checkState(String(req.query.state || ''), req.userId)) throw new Error('Login link expired, try again');
    const { pages, permissions } = await metaExchangeCode(String(req.query.code));
    // Channels from these Pages that are already connected get fresh tokens straight away.
    const existing = await db.listChannels(req.userId);
    for (const page of pages) {
      for (const ch of existing) {
        const sameIg = ch.platform === 'instagram' && page.ig && ch.externalId === page.ig.id;
        const sameFb = ch.platform === 'facebook' && ch.externalId === page.id;
        if (sameIg || sameFb) await saveMetaChannel(req.userId, ch.platform, page, permissions);
      }
    }
    const pendingId = await db.createPending(req.userId, { pages, permissions });
    backToChannels(res, { pick: pendingId });
  } catch (err) {
    backToChannels(res, { error: `Facebook: ${err.message}` });
  }
});

function saveMetaChannel(userId, platform, page, permissions) {
  if (platform === 'instagram') {
    return db.upsertChannel(userId, {
      platform: 'instagram',
      externalId: page.ig.id,
      name: page.ig.username,
      username: page.ig.username,
      avatar: page.ig.picture,
      secret: { pageToken: page.accessToken, pageId: page.id },
      info: { pageId: page.id, pageName: page.name, permissions },
    });
  }
  return db.upsertChannel(userId, {
    platform: 'facebook',
    externalId: page.id,
    name: page.name,
    avatar: page.picture,
    secret: { pageToken: page.accessToken, pageId: page.id },
    info: { pageId: page.id, pageName: page.name, permissions },
  });
}

// After a Facebook login: which Instagram accounts / Pages can be added.
app.get(
  '/api/connect/:pendingId',
  asyncRoute(async (req, res) => {
    const data = await db.getPending(req.userId, req.params.pendingId);
    if (!data) return res.status(404).json({ error: 'This connection link expired. Connect again.' });
    const existing = await db.listChannels(req.userId);
    const has = (platform, id) => existing.some((c) => c.platform === platform && c.externalId === id);
    res.json({
      options: data.pages.map((p) => ({
        pageId: p.id,
        pageName: p.name,
        pagePicture: p.picture,
        pageConnected: has('facebook', p.id),
        ig: p.ig ? { id: p.ig.id, username: p.ig.username, picture: p.ig.picture, connected: has('instagram', p.ig.id) } : null,
      })),
    });
  }),
);

app.post(
  '/api/connect/:pendingId',
  asyncRoute(async (req, res) => {
    const data = await db.getPending(req.userId, req.params.pendingId);
    if (!data) return res.status(404).json({ error: 'This connection link expired. Connect again.' });
    const igIds = new Set((req.body?.instagram || []).map(String));
    const pageIds = new Set((req.body?.facebook || []).map(String));
    const have = await db.listChannels(req.userId);
    const isNew = (platform, id) => !have.some((c) => c.platform === platform && c.externalId === String(id));
    const fresh = data.pages.filter((p) => p.ig && igIds.has(p.ig.id) && isNew('instagram', p.ig.id)).length + data.pages.filter((p) => pageIds.has(p.id) && isNew('facebook', p.id)).length;
    if (fresh) await needRoom(req.userId, fresh);
    let added = 0;
    for (const page of data.pages) {
      if (page.ig && igIds.has(page.ig.id)) {
        await saveMetaChannel(req.userId, 'instagram', page, data.permissions);
        added++;
      }
      if (pageIds.has(page.id)) {
        await saveMetaChannel(req.userId, 'facebook', page, data.permissions);
        added++;
      }
    }
    await db.deletePending(req.userId, req.params.pendingId);
    res.json({ added });
  }),
);

function channelForUi(c) {
  const full = db.withSecret(c);
  return {
    ...db.publicChannel(c),
    canDelete: c.platform === 'youtube' ? youtubeCanDelete(full) : c.platform === 'instagram' ? instagramCanDelete(c) : true,
  };
}

app.get(
  '/api/channels',
  asyncRoute(async (req, res) => res.json((await db.listChannels(req.userId)).map(channelForUi))),
);

app.post(
  '/api/channels/:id/delete',
  asyncRoute(async (req, res) => {
    await db.deleteChannel(req.userId, req.params.id);
    res.json({ ok: true });
  }),
);

// =====================================================================
//  Status
// =====================================================================

app.get(
  '/api/status',
  asyncRoute(async (req, res) => {
    // Backup for the timer: opening the app also posts anything that is due.
    waitUntil(runDuePosts().catch((err) => console.error('[schedule]', err)));
    const [user, channels, actor] = await Promise.all([db.getUser(req.userId), db.listChannels(req.userId), req.actorId !== req.userId ? db.getUser(req.actorId) : null]);
    res.json({
      user: user && { id: user.id, email: user.email, name: user.name, isOwner: user.isOwner },
      me: actor ? { name: actor.name, email: actor.email, role: req.role, team: user?.name || user?.email, emailVerified: actor.emailVerified } : { role: 'owner', emailVerified: Boolean(user?.emailVerified || user?.isOwner) },
      pushKey: vapidKeys().publicKey,
      channels: channels.map(channelForUi),
      blobUploads: useBlob || r2On,
      uploadBackend: r2On ? 'r2' : 'blob',
      maxVideoBytes: MAX_VIDEO_BYTES,
      youtubeConfigured: youtubeConfigured(),
      metaConfigured: metaConfigured(),
      aiCaptions: aiConfigured(),
      videoWatermark: canWatermarkVideo(),
      emailAlerts: notifyConfigured(),
      storageWarning: config.onVercel && !useBlob && !r2On ? 'No file storage is connected, so uploads will not work.' : null,
    });
  }),
);

// =====================================================================
//  Uploading & posting
// =====================================================================

// 1a) With Cloudflare R2 the browser PUTs each file straight to R2 with a signed link.
const UPLOAD_TYPES = /^(video\/[\w.+-]+|image\/(jpeg|png|webp))$/;
app.post(
  '/api/r2-upload',
  asyncRoute(async (req, res) => {
    if (!r2On) return res.status(400).json({ error: 'R2 uploads are not enabled' });
    const b = req.body || {};
    const folder = b.folder === 'brand' ? 'brand' : 'uploads';
    const type = String(b.type || '');
    const size = Number(b.size);
    if (!UPLOAD_TYPES.test(type)) throw httpError(400, 'Please choose a video or photo');
    if (!(size > 0) || size > MAX_VIDEO_BYTES) throw httpError(400, 'The file is too big (300 MB at most)');
    const name = String(b.name || 'file').replace(/[^\w.\-]+/g, '_').slice(-80) || 'file';
    await needStorage(req.userId, size);
    const key = `${folder}/${Date.now()}-${crypto.randomBytes(8).toString('hex')}-${name}`;
    await db.addUpload(req.userId, key, size);
    res.json({ url: `r2:${key}`, putUrl: await r2PutUrl(key, type, size) });
  }),
);

// 1) On Vercel the browser uploads files straight to Vercel Blob (Vercel only accepts 4.5 MB per request).
app.post(
  '/api/blob-upload',
  asyncRoute(async (req, res) => {
    if (!useBlob) return res.status(400).json({ error: 'Blob uploads are not enabled' });
    const result = await handleUpload({
      body: req.body,
      request: req,
      onBeforeGenerateToken: async (pathname) => {
        if (!pathname.startsWith('uploads/') && !pathname.startsWith('brand/')) throw new Error('Bad upload path');
        return {
          allowedContentTypes: ['video/*', 'image/jpeg', 'image/png', 'image/webp'],
          maximumSizeInBytes: MAX_VIDEO_BYTES,
          addRandomSuffix: true,
        };
      },
    });
    res.json(result);
  }),
);

// 2) Locally files are posted straight to this server.
const upload = multer({
  storage: multer.diskStorage({
    destination: config.paths.uploads,
    filename: (req, file, cb) => {
      const ext = (path.extname(file.originalname) || '.mp4').toLowerCase().replace(/[^.a-z0-9]/g, '');
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: MAX_VIDEO_BYTES },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('video/') || file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Please choose a video or photo'));
  },
});

const PHOTO_TYPES = new Set(['photo', 'carousel']);
// Types whose media is a list of items (photos / carousel / story) instead of one video.
const MULTI_TYPES = new Set(['photo', 'carousel', 'story']);
const isPhotoPost = (post) => MULTI_TYPES.has(post.type);

function readFields(b) {
  const caption = String(b.caption || '');
  return {
    channelIds: (Array.isArray(b.channels) ? b.channels : String(b.channels || '').split(','))
      .map((s) => String(s).trim())
      .filter(Boolean),
    type: ['video', 'photo', 'carousel', 'story'].includes(b.type) ? b.type : 'reel',
    caption,
    ytTitle: String(b.ytTitle || '').trim(),
    // Empty = use the caption (worked out when posting, so caption edits carry over).
    ytDescription: String(b.ytDescription || '').trim(),
    tags: (Array.isArray(b.tags) ? b.tags : String(b.tags || '').split(','))
      .map((t) => String(t).trim().replace(/^#/, ''))
      .filter(Boolean),
    privacy: ['public', 'unlisted', 'private'].includes(b.privacy) ? b.privacy : 'public',
    // Posted as a comment right after an Instagram / Facebook post goes out.
    firstComment: String(b.firstComment || '').trim().slice(0, 2200),
    // Put the client's logo on videos (photos get it in the browser before upload).
    watermark: b.watermark === true || b.watermark === '1' || b.watermark === 'on',
    // Location tag: the id of a Facebook Page that has an address (Instagram + Facebook photo posts).
    locationId: /^\d{5,25}$/.test(String(b.locationId || '')) ? String(b.locationId) : '',
    // YouTube extras.
    ytCategory: /^\d{1,3}$/.test(String(b.ytCategory || '')) ? String(b.ytCategory) : '22',
    madeForKids: b.madeForKids === true || b.madeForKids === '1' || b.madeForKids === 'on',
    playlist: b.playlistId && b.playlistChannel ? { channelId: String(b.playlistChannel), playlistId: String(b.playlistId) } : null,
    // Cover frame for Reels (milliseconds into the video).
    coverOffset: Math.max(0, Math.round(Number(b.coverOffset) || 0)),
    // Built-in music track id (photos and stories become a 15-second video with it).
    music: musicTrack(String(b.music || '')) ? String(b.music) : '',
    // "now" = post right away, "schedule" = post at scheduledAt, "draft" = keep for later.
    mode: ['schedule', 'draft', 'queue'].includes(b.mode) ? b.mode : 'now',
    scheduledAt: b.scheduledAt ? new Date(b.scheduledAt) : null,
  };
}

const STATE_LABEL = { scheduled: 'Scheduled', draft: 'Draft' };
const stateFor = (mode) => (mode === 'schedule' ? 'scheduled' : 'draft');

function checkScheduleTime(fields) {
  if (fields.mode !== 'schedule') return null;
  if (!fields.scheduledAt || Number.isNaN(fields.scheduledAt.getTime())) return 'Choose a date and time';
  if (fields.scheduledAt.getTime() < Date.now() - 60_000) return 'That time is in the past';
  return null;
}

// The chosen channels -> post targets ({ channelId: {platform, channelName, ...} }).
async function buildTargets(userId, fields, state) {
  const channels = await db.listChannels(userId);
  const chosen = fields.channelIds.map((id) => channels.find((c) => c.id === id)).filter(Boolean);
  if (!chosen.length) throw httpError(400, 'Select at least one channel');
  const message = state === 'pending' ? 'Waiting' : STATE_LABEL[state];
  return Object.fromEntries(
    chosen.map((c) => [c.id, { platform: c.platform, channelName: c.name, avatar: c.avatar, state, message }]),
  );
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

// Photo / carousel posts: YouTube can't take them, and need 1–10 items.
function checkMedia(type, targets, kinds) {
  const platforms = Object.values(targets).map((t) => t.platform);
  if (type === 'story') {
    if (kinds.length !== 1) return 'A story needs exactly one photo or video';
    if (platforms.includes('youtube')) return 'YouTube does not take stories. Untick the YouTube channels.';
    return null;
  }
  if (!PHOTO_TYPES.has(type)) return null;
  if (!kinds.length) return 'Add at least one photo';
  if (kinds.length > 10) return 'A carousel can have at most 10 items';
  if (platforms.includes('youtube')) return 'YouTube does not accept photo posts. Untick the YouTube channels.';
  if (platforms.includes('facebook') && kinds.includes('video') && kinds.length > 1) {
    return 'Facebook multi-photo posts cannot include videos. Untick the Facebook Pages.';
  }
  return null;
}

function inputFromPost(post) {
  const i = post.input || {};
  return {
    caption: post.caption || '',
    ytTitle: i.ytTitle || (post.caption || '').split('\n')[0].slice(0, 100) || post.fileName,
    ytDescription: i.ytDescription || '',
    tags: i.tags || [],
    privacy: i.privacy || 'public',
    firstComment: i.firstComment || '',
    watermark: Boolean(i.watermark),
    locationId: i.locationId || '',
    ytCategory: i.ytCategory || '22',
    madeForKids: Boolean(i.madeForKids),
    playlist: i.playlist || null,
    coverOffset: i.coverOffset || 0,
    music: i.music || '',
  };
}

// Creates a post. "now" posts start publishing in the background; the others wait as draft / scheduled.
async function createPost(userId, fields, source, fileName, mediaKinds = []) {
  if (fields.mode === 'queue') {
    fields.scheduledAt = await nextQueueSlot(userId, fields.channelIds);
    fields.mode = 'schedule';
  }
  const later = fields.mode !== 'now';
  const state = later ? stateFor(fields.mode) : 'pending';
  const targets = await buildTargets(userId, fields, state);
  const problem = checkScheduleTime(fields) || checkMedia(fields.type, targets, mediaKinds);
  if (problem) throw httpError(400, problem);
  const post = await db.createPost({
    userId,
    status: later ? state : 'posting',
    scheduledAt: fields.mode === 'schedule' ? fields.scheduledAt.toISOString() : null,
    type: fields.type,
    caption: fields.caption,
    fileName,
    input: { ytTitle: fields.ytTitle, ytDescription: fields.ytDescription, tags: fields.tags, privacy: fields.privacy, firstComment: fields.firstComment, watermark: fields.watermark, locationId: fields.locationId, ytCategory: fields.ytCategory, madeForKids: fields.madeForKids, playlist: fields.playlist, coverOffset: fields.coverOffset, music: fields.music },
    targets,
    mediaSource: later ? source : null, // the video waits in storage until it is posted
  });
  if (!later) {
    liveJobs.set(post.id, post);
    // waitUntil keeps the work going on Vercel after the reply has been sent.
    waitUntil(runPost(post, inputFromPost(post), source));
  }
  return post;
}

async function startPost(req, res, fields, source, fileName, mediaKinds = []) {
  const post = await createPost(req.userId, fields, source, fileName, mediaKinds);
  res.json(post.status === 'posting' ? { jobId: post.id } : publicPost(post));
}

const isBlobUrl = (u) => {
  if (isR2Url(u)) return /^r2:(uploads|brand)\/[\w.\-]+$/.test(u);
  try {
    return new URL(String(u)).hostname.endsWith('.blob.vercel-storage.com');
  } catch {
    return false;
  }
};

const sendError = (res, err) => res.status(err.status || 500).json({ error: err.message });

app.post('/api/upload', (req, res) => {
  // Vercel: the files are already in Blob storage; we get their URLs as JSON.
  if (req.is('application/json')) {
    const b = req.body || {};
    const fields = readFields(b);
    if (!useBlob && !r2On) return res.status(400).json({ error: 'Uploads are not enabled' });
    if (Array.isArray(b.media)) {
      const items = b.media.slice(0, 10).map((m) => ({
        kind: 'blob',
        url: String(m.url),
        media: m.kind === 'video' ? 'video' : 'image',
        name: String(m.fileName || ''),
      }));
      if (items.some((i) => !isBlobUrl(i.url))) return res.status(400).json({ error: 'Bad file URL' });
      const name = items.length > 1 ? `${items.length} items` : items[0]?.name || 'photo.jpg';
      return startPost(req, res, fields, { kind: 'multi', items }, name, items.map((i) => i.media)).catch((e) => sendError(res, e));
    }
    if (!isBlobUrl(b.blobUrl)) return res.status(400).json({ error: 'Bad video URL' });
    const cover = isBlobUrl(b.coverUrl) ? String(b.coverUrl) : undefined;
    return startPost(req, res, fields, { kind: 'blob', url: String(b.blobUrl), cover }, String(b.fileName || 'video.mp4')).catch((e) =>
      sendError(res, e),
    );
  }

  // Local server: "video" = one video, "media" = photos / carousel.
  upload.fields([
    { name: 'video', maxCount: 1 },
    { name: 'media', maxCount: 10 },
  ])(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File is bigger than 300 MB' : err.message });
    const all = [...(req.files?.video || []), ...(req.files?.media || [])];
    const cleanup = () => all.forEach((f) => fs.rmSync(f.path, { force: true }));
    const fields = readFields(req.body);
    const fail = (e) => {
      cleanup();
      sendError(res, e);
    };
    if (MULTI_TYPES.has(fields.type)) {
      const files = req.files?.media || [];
      const items = files.map((f) => ({ kind: 'file', path: f.path, name: f.filename, media: f.mimetype.startsWith('video/') ? 'video' : 'image' }));
      const name = files.length > 1 ? `${files.length} items` : files[0]?.originalname || 'photo.jpg';
      return startPost(req, res, fields, { kind: 'multi', items }, name, items.map((i) => i.media)).catch(fail);
    }
    const file = req.files?.video?.[0];
    if (!file) return fail(httpError(400, 'No video received'));
    startPost(req, res, fields, { kind: 'file', path: file.path, name: file.filename }, file.originalname).catch(fail);
  });
});

// ---------- running a post ----------

async function signedBlobUrl(url) {
  if (isR2Url(url)) return r2GetUrl(url);
  if (blobAccess === 'public') return url;
  const pathname = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  const validUntil = Date.now() + 2 * 60 * 60 * 1000;
  const token = await issueSignedToken({ pathname, operations: ['get'], validUntil });
  const { presignedUrl } = await presignUrl(token, { operation: 'get', pathname, access: 'private', validUntil });
  return presignedUrl;
}

// A link Instagram / Facebook can download a file from.
async function publicUrlFor(item) {
  if (item.kind === 'blob') return signedBlobUrl(item.url);
  if (config.baseUrl.startsWith('https://')) return publicMediaUrl(item.name);
  throw new Error('Photo posts need the app to be online (Vercel), so Instagram can fetch the photos');
}

// Deletes R2 files and their rows in the per-account storage count.
async function deleteR2(urls) {
  const list = [].concat(urls).filter(isR2Url);
  if (!list.length) return;
  await r2Del(list);
  await db.forgetUploads(list.map(r2Key)).catch((err) => console.error('[storage] forget', err.message));
}

// Stored file (R2 or Vercel Blob) as { stream, contentType }, or null.
async function mediaGet(url) {
  if (isR2Url(url)) return r2Get(url);
  const r = await withBlobAccess((access) => blobGet(url, { access, useCache: false }));
  return r?.stream ? { stream: r.stream, contentType: r.blob?.contentType } : null;
}
async function mediaDel(url) {
  if (!url) return;
  if (isR2Url(url)) return deleteR2([url]);
  return blobDel(url);
}

async function downloadBlob(url, dest) {
  const result = await mediaGet(url);
  if (!result?.stream) throw new Error('Uploaded video not found in storage');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await pipeline(Readable.fromWeb(result.stream), fs.createWriteStream(dest));
}

// source { kind: 'ig', channelId, mediaId }: a video on the user's own Instagram account.
// If that channel was disconnected and connected again it has a new id, so the user's other
// Instagram channels are tried: only the account that owns the post can read it.
async function igSourceMedia(userId, source, fields) {
  const ch = await db.getChannel(userId, source.channelId);
  const others = ch ? [] : (await db.listChannels(userId)).filter((c) => c.platform === 'instagram');
  for (const c of ch ? [ch] : others) {
    try {
      return await instagramMediaUrl(pageFromChannel(db.withSecret(c)), source.mediaId, fields);
    } catch (e) {
      if (ch) throw e;
    }
  }
  throw new Error('The Instagram account this video comes from is no longer connected. Connect it again.');
}

async function downloadTo(url, dest) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Could not download the video (HTTP ${res.status})`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest));
}

async function deleteSourceVideo(source) {
  if (!source) return;
  if (source.kind === 'multi') return void (await Promise.all(source.items.map((i) => deleteSourceVideo(i))));
  if (source.kind === 'blob') await mediaDel(source.url).catch(() => {});
  if (source.cover) await mediaDel(source.cover).catch(() => {});
  if (source.kind === 'file' && source.path) fs.rmSync(source.path, { force: true });
}

// Posts running on this server instance, with live progress.
const liveJobs = new Map();

// `only` limits the run to some targets (used by Retry).
async function runPost(post, input, source, only = null) {
  let isShort = post.type === 'reel';
  const keys = only || Object.keys(post.targets);
  const channels = Object.fromEntries(
    await Promise.all(keys.map(async (k) => [k, db.withSecret(await db.getChannelById(k))])),
  );

  // Progress lives in memory; only important changes (started / posted / failed) are saved.
  const update = (key, patch, save = false) => {
    post.targets[key] = { ...post.targets[key], ...patch, updatedAt: new Date().toISOString() };
    if (save) db.patchTarget(post.id, key, post.targets[key]).catch((err) => console.error('Could not save target', err));
  };

  let tempFile = null;
  const extraTemp = [];
  let wmBlob = null;
  let musicBlob = null;
  let musicNote = '';
  try {
    let filePath = source.path;
    let videoUrl = null;
    let items = null;
    if (source.kind === 'multi') {
      keys.forEach((k) => update(k, { message: 'Preparing photos' }));
      items = await Promise.all(source.items.map(async (i) => ({ kind: i.media, url: await publicUrlFor(i) })));
    } else if (source.kind === 'igpost') {
      // A recycled post: its photos / video are taken from the earlier Instagram post.
      keys.forEach((k) => update(k, { message: 'Getting the media from Instagram' }));
      const m = await igSourceMedia(post.userId, source, 'media_type,media_url,children{media_type,media_url}');
      if (m.media_type === 'VIDEO') {
        if (!m.media_url) throw new Error('Instagram did not give a download link for this video');
        tempFile = path.join(config.paths.uploads, `${post.id}.mp4`);
        await downloadTo(m.media_url, tempFile);
        filePath = tempFile;
        videoUrl = m.media_url;
      } else {
        items = (m.children?.data?.length ? m.children.data : [m]).map((c) => ({ kind: c.media_type === 'VIDEO' ? 'video' : 'image', url: c.media_url }));
        if (items.some((i) => !i.url)) throw new Error('Instagram did not give a download link for this post');
      }
    } else if (source.kind === 'ig') {
      keys.forEach((k) => update(k, { message: 'Getting the video from Instagram' }));
      const m = await igSourceMedia(post.userId, source);
      tempFile = path.join(config.paths.uploads, `${post.id}.mp4`);
      await downloadTo(m.media_url, tempFile);
      filePath = tempFile;
      videoUrl = m.media_url;
    } else if (source.kind === 'blob') {
      keys.forEach((k) => update(k, { message: 'Preparing video' }));
      tempFile = path.join(config.paths.uploads, `${post.id}${path.extname(post.fileName) || '.mp4'}`);
      await downloadBlob(source.url, tempFile);
      filePath = tempFile;
      if (keys.some((k) => post.targets[k].platform === 'instagram')) {
        videoUrl = await signedBlobUrl(source.url).catch((err) => {
          console.error('[instagram] could not make a signed link', err.message);
          return null;
        });
      }
    } else if (config.baseUrl.startsWith('https://')) {
      videoUrl = publicMediaUrl(source.name);
    }

    // Music: a single photo / photo story is posted as a 15-second 9:16 video with the track.
    const track = musicTrack(input.music);
    if (track && canHaveMusic(post.type) && items?.length === 1 && items[0].kind === 'image' && source.kind === 'multi') {
      try {
        keys.forEach((k) => update(k, { message: 'Adding music' }));
        const src = source.items[0];
        const img = path.join(config.paths.uploads, `${post.id}-music.jpg`);
        if (src.kind === 'blob') await downloadBlob(src.url, img);
        else fs.copyFileSync(src.path, img);
        const out = path.join(config.paths.uploads, `${post.id}-music.mp4`);
        extraTemp.push(img, out);
        await photoToMusicVideo(img, await musicPath(track), out, { seconds: 15 });
        musicBlob = r2On
          ? await r2Put(`uploads/music-${post.id}-${crypto.randomBytes(4).toString('hex')}.mp4`, fs.createReadStream(out), 'video/mp4')
          : (await withBlobAccess((access) => blobPut(`uploads/music-${post.id}.mp4`, fs.createReadStream(out), { access, contentType: 'video/mp4', addRandomSuffix: true, multipart: true }))).url;
        const url = await signedBlobUrl(musicBlob);
        musicNote = ` · 🎵 ${track.name}`;
        if (post.type === 'story') {
          items = [{ kind: 'video', url }];
        } else {
          // Feed photo -> Reel (Instagram) / short video (Facebook).
          items = null;
          filePath = out;
          videoUrl = url;
          isShort = true;
        }
      } catch (err) {
        console.error('[music]', err.message);
        musicNote = ` · music not added: ${err.message}`;
        keys.forEach((k) => update(k, { message: 'Music could not be added; posting the photo without it' }));
      }
    }

    // Cover image chosen in the composer.
    let coverPath = null;
    let coverUrl = null;
    if (source.cover && !items) {
      coverPath = path.join(config.paths.uploads, `${post.id}-cover.jpg`);
      await downloadBlob(source.cover, coverPath).then(
        () => extraTemp.push(coverPath),
        () => (coverPath = null),
      );
      coverUrl = await signedBlobUrl(source.cover).catch(() => null);
    }

    // Client logo on the video.
    if (input.watermark && filePath && !items) {
      const wm = await watermarkVideoFor(post, filePath, (msg) => keys.forEach((k) => update(k, { message: msg }))).catch((err) => {
        console.error('[watermark]', err.message);
        keys.forEach((k) => update(k, { message: 'Logo could not be added; posting without it' }));
        return null;
      });
      if (wm) {
        extraTemp.push(wm.file, wm.logo);
        filePath = wm.file;
        if (keys.some((k) => post.targets[k].platform === 'instagram')) {
          const b = r2On
            ? { url: await r2Put(`uploads/wm-${post.id}-${crypto.randomBytes(4).toString('hex')}.mp4`, fs.createReadStream(wm.file), 'video/mp4') }
            : await withBlobAccess((access) =>
                blobPut(`uploads/wm-${post.id}.mp4`, fs.createReadStream(wm.file), { access, contentType: 'video/mp4', addRandomSuffix: true, multipart: true }),
              );
          wmBlob = b.url;
          videoUrl = await signedBlobUrl(b.url);
        }
      }
    }

    const run = (key) => {
      const ch = channels[key];
      if (!ch) throw new Error('This channel was removed. Connect it again.');
      const status = (msg) => update(key, { message: msg });
      if (ch.platform === 'youtube') {
        if (items) throw new Error('YouTube does not accept photo posts');
        return uploadToYouTube(
          ch,
          {
            filePath,
            title: input.ytTitle,
            description: input.ytDescription || input.caption,
            tags: input.tags,
            privacy: input.privacy,
            isShort,
            categoryId: input.ytCategory,
            madeForKids: input.madeForKids,
            playlistId: input.playlist?.channelId === key ? input.playlist.playlistId : null,
            thumbnailPath: coverPath,
          },
          (pct) => update(key, { message: `Uploading ${pct}%`, progress: pct }),
        );
      }
      const page = pageFromChannel(ch);
      if (post.type === 'story') {
        if (!items?.length) throw new Error('No story media');
        if (ch.platform === 'facebook') return publishFacebookStory(page, items[0], status);
        if (ch.platform !== 'instagram') throw new Error('Stories go to Instagram and Facebook only');
        return publishInstagramStory(page, items[0], status);
      }
      if (ch.platform === 'instagram') {
        if (items) return publishInstagramMedia(page, { items, caption: input.caption, locationId: input.locationId }, status);
        return uploadToInstagram(page, { filePath, caption: input.caption, publicVideoUrl: videoUrl, locationId: input.locationId, coverUrl, thumbOffset: input.coverOffset }, status);
      }
      if (items) return publishFacebookPhotos(page, { items, caption: input.caption, place: input.locationId }, status);
      return uploadToFacebook(page, { filePath, title: input.ytTitle, description: input.caption, isShort }, status);
    };

    await Promise.allSettled(
      keys.map(async (key) => {
        update(key, { state: 'running', message: 'Starting' }, true);
        try {
          const result = await run(key);
          let message = (result.note || 'Posted') + musicNote;
          if (post.targets[key].platform === 'youtube' && result.privacy && result.privacy !== input.privacy) {
            message = `Uploaded, but YouTube set it to "${result.privacy}" (unverified Google project). Change it in YouTube Studio.`;
          }
          const platform = post.targets[key].platform;
          if (input.firstComment && post.type !== 'story' && ['instagram', 'facebook'].includes(platform)) {
            update(key, { message: 'Adding the first comment' });
            await addFirstComment(pageFromChannel(channels[key]), platform, result.id, input.firstComment).then(
              () => (message += ' · first comment added'),
              (err) => (message += ` · first comment not added: ${err.message}`),
            );
          }
          update(key, { state: 'done', message, url: result.url, postId: result.id, progress: 100 }, true);
        } catch (err) {
          console.error(`[${post.targets[key].platform}]`, err);
          update(key, { state: 'error', message: err.message }, true);
        }
      }),
    );
  } catch (err) {
    console.error('[post]', err);
    keys.forEach((k) => post.targets[k].state !== 'done' && update(k, { state: 'error', message: err.message }, true));
  } finally {
    // If something failed, keep the files for a while so that channel can be retried.
    // Errors that look temporary get up to 2 automatic retries (10 and 20 minutes later).
    for (const k of keys) {
      const t = post.targets[k];
      // YouTube's daily quota (shared by all One Upload accounts) is used up: try again after it resets.
      if (t.state === 'error' && t.platform === 'youtube' && isYouTubeQuota(t.message) && (t.quotaRetries || 0) < 3) {
        const at = nextYouTubeReset();
        post.targets[k] = {
          ...t,
          quotaRetries: (t.quotaRetries || 0) + 1,
          retryAt: at.toISOString(),
          message: `YouTube's daily upload limit is used up · trying again automatically at ${at.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST`,
        };
        await db.patchTarget(post.id, k, post.targets[k]).catch(() => {});
        continue;
      }
      if (t.state !== 'error' || !looksTemporary(t.message) || (t.autoRetries || 0) >= 2) continue;
      const n = (t.autoRetries || 0) + 1;
      post.targets[k] = { ...t, autoRetries: n, retryAt: new Date(Date.now() + n * 10 * 60 * 1000).toISOString(), message: `${t.message} · trying again automatically in ${n * 10} minutes` };
      await db.patchTarget(post.id, k, post.targets[k]).catch(() => {});
    }
    const failed = Object.values(post.targets).some((t) => t.state === 'error');
    const finalFails = keys.filter((k) => post.targets[k].state === 'error' && !post.targets[k].retryAt);
    if (finalFails.length) waitUntil(alertFailure(post, finalFails).catch((err) => console.error('[alert]', err.message)));
    const latest = (await db.getPost(post.userId, post.id).catch(() => null)) || post;
    latest.targets = { ...latest.targets, ...post.targets };
    latest.status = 'posted';
    latest.postedAt = new Date().toISOString();
    latest.mediaSource = null;
    latest.claimedAt = null;
    latest.retrySource = failed ? { ...source, keptAt: new Date().toISOString() } : null;
    await db.savePost(latest).catch((err) => console.error('Could not save post', err));
    post.status = 'posted';
    liveJobs.delete(post.id);
    if (tempFile) fs.rmSync(tempFile, { force: true });
    extraTemp.forEach((f) => f && fs.rmSync(f, { force: true }));
    if (wmBlob) await mediaDel(wmBlob).catch(() => {});
    if (musicBlob) await mediaDel(musicBlob).catch(() => {});
    if (!failed) await deleteSourceVideo(source);
  }
}

// What the browser sees of a post (no storage links). `platforms` maps channel id -> target.
// The first photo/video of a post that is not out yet (or kept for a retry), for thumbnails.
function firstMedia(p) {
  const src = p.mediaSource || p.retrySource;
  if (!src) return null;
  if (src.kind === 'multi') return src.items?.[0] || null;
  if (src.kind === 'ig' || src.kind === 'igpost') return { ...src, media: 'image' }; // shown with Instagram's cover image
  return { ...src, media: src.media || 'video' };
}
const mediaKey = (m) => (m ? String(m.url || m.path || m.mediaId || m.name || '') : '');
function previewOf(p) {
  const m = firstMedia(p);
  return m
    ? {
        kind: m.media === 'image' ? 'image' : 'video',
        count: p.mediaSource?.items?.length || p.retrySource?.items?.length || 1,
        v: crypto.createHash('sha1').update(mediaKey(m)).digest('hex').slice(0, 10),
      }
    : null;
}

function publicPost(p) {
  const keptMs = p.retrySource?.keptAt ? Date.now() - new Date(p.retrySource.keptAt).getTime() : Infinity;
  const i = p.input || {};
  return {
    id: p.id,
    createdAt: p.createdAt,
    status: p.status,
    scheduledAt: p.scheduledAt,
    postedAt: p.postedAt,
    type: p.type,
    caption: p.caption,
    fileName: p.fileName,
    platforms: p.targets,
    hasVideo: Boolean(p.mediaSource),
    preview: previewOf(p),
    settings: { ytTitle: i.ytTitle || '', ytDescription: i.ytDescription || '', tags: i.tags || [], privacy: i.privacy || 'public', firstComment: i.firstComment || '', music: i.music || '' },
    canRetry: keptMs < 24 * 60 * 60 * 1000,
  };
}

// ---------- Music ----------
app.get('/api/music', (req, res) => res.json({ tracks: MUSIC }));

// Preview: makes the 15-second music video for a waiting photo / story and returns a short-lived link.
app.post(
  '/api/jobs/:id/music-preview',
  asyncRoute(async (req, res) => {
    const post = await db.getPost(req.userId, req.params.id);
    const track = musicTrack(String(req.body?.music || post?.input?.music || ''));
    if (!post || !track) throw httpError(400, 'Choose a music track first');
    const src = post.mediaSource?.kind === 'multi' && post.mediaSource.items?.length === 1 ? post.mediaSource.items[0] : null;
    if (!canHaveMusic(post.type) || src?.media !== 'image') throw httpError(400, 'Music works on a single photo or a photo story');
    const img = path.join(config.paths.uploads, `${post.id}-prev.jpg`);
    const out = path.join(config.paths.uploads, `${post.id}-prev.mp4`);
    try {
      if (src.kind === 'blob') await downloadBlob(src.url, img);
      else fs.copyFileSync(src.path, img);
      await photoToMusicVideo(img, await musicPath(track), out, { seconds: 15 });
      const url = r2On
        ? await r2Put(`uploads/preview-${post.id}-${crypto.randomBytes(4).toString('hex')}.mp4`, fs.createReadStream(out), 'video/mp4')
        : (await withBlobAccess((access) => blobPut(`uploads/preview-${post.id}.mp4`, fs.createReadStream(out), { access, contentType: 'video/mp4', addRandomSuffix: true, multipart: true }))).url;
      res.json({ url: await signedBlobUrl(url), track: track.name });
    } finally {
      fs.rmSync(img, { force: true });
      fs.rmSync(out, { force: true });
    }
  }),
);

// Put one track on (or take music off) many waiting posts at once: single photos and photo stories.
// body: { music: trackId | '', workspaceId?: id | 'none', channelIds?: [ids] }
app.post(
  '/api/posts/music',
  asyncRoute(async (req, res) => {
    const b = req.body || {};
    const music = String(b.music || '');
    if (music && !musicTrack(music)) throw httpError(400, 'Unknown music track');
    let channelIds = null;
    if (b.workspaceId) {
      const chans = await db.listChannels(req.userId);
      channelIds = new Set(chans.filter((c) => (b.workspaceId === 'none' ? !c.workspaceId : c.workspaceId === b.workspaceId)).map((c) => c.id));
    } else if (Array.isArray(b.channelIds)) channelIds = new Set(b.channelIds.map(String));
    const posts = (await db.listPosts(req.userId, 5000)).filter(
      (p) =>
        ['scheduled', 'draft'].includes(p.status) &&
        !p.claimedAt &&
        canHaveMusic(p.type) &&
        p.mediaSource?.kind === 'multi' &&
        p.mediaSource.items?.length === 1 &&
        p.mediaSource.items[0].media === 'image' &&
        (!channelIds || Object.keys(p.targets).some((k) => channelIds.has(k))),
    );
    for (const p of posts) {
      await db.q(`UPDATE posts SET input = jsonb_set(input, '{music}', to_jsonb($2::text)) WHERE id = $1 AND claimed_at IS NULL`, [p.id, music]);
    }
    res.json({ updated: posts.length });
  }),
);

// Small JPEG preview of a post's first photo/video. Made once with ffmpeg (which reads only the
// start of a video), kept in the database and cached by the browser, so lists and calendars
// never download whole videos from storage.
const thumbJobs = new Map();
let thumbRunning = 0;
const thumbWaiters = [];
async function thumbSlot(fn) {
  if (thumbRunning >= 3) await new Promise((r) => thumbWaiters.push(r));
  thumbRunning++;
  try {
    return await fn();
  } finally {
    thumbRunning--;
    thumbWaiters.shift()?.();
  }
}
async function thumbFor(post, m) {
  const key = mediaKey(m);
  const saved = await db.getThumb(post.id, key);
  if (saved) return saved;
  const job = `${post.id}:${key}`;
  if (!thumbJobs.has(job)) {
    thumbJobs.set(
      job,
      thumbSlot(async () => {
        const input = m.kind === 'blob' ? await signedBlobUrl(m.url) : m.path;
        const buf = await makeThumb(input, { video: m.media !== 'image' });
        await db.saveThumb(post.id, key, buf);
        return buf;
      }).finally(() => thumbJobs.delete(job)),
    );
  }
  return thumbJobs.get(job);
}

app.get(
  '/api/jobs/:id/thumb',
  asyncRoute(async (req, res) => {
    const post = await db.getPost(req.userId, req.params.id);
    const m = post && firstMedia(post);
    if (!m) return res.status(404).end();
    if (m.kind === 'ig' || m.kind === 'igpost') {
      const info = await igSourceMedia(req.userId, m, 'thumbnail_url,media_url,media_type').catch(() => null);
      const url = info?.thumbnail_url || (info?.media_type !== 'VIDEO' ? info?.media_url : null);
      res.set('Cache-Control', 'private, max-age=3000');
      return url ? res.redirect(302, url) : res.status(404).end();
    }
    if (m.kind !== 'blob' && !(m.kind === 'file' && m.path && fs.existsSync(m.path))) return res.status(404).end();
    const buf = await thumbFor(post, m).catch((err) => {
      console.error('Thumbnail failed', post.id, err.message);
      return null;
    });
    if (!buf) return res.status(404).end();
    res.set('Cache-Control', 'private, max-age=2592000, immutable');
    res.type('image/jpeg').send(buf);
  }),
);

// Full photo/video (not used for thumbnails: those come from /thumb).
app.get(
  '/api/jobs/:id/media',
  asyncRoute(async (req, res) => {
    const post = await db.getPost(req.userId, req.params.id);
    const m = post && firstMedia(post);
    if (!m) return res.status(404).end();
    res.set('Cache-Control', 'private, max-age=3000');
    if (m.kind === 'blob') return res.redirect(302, await signedBlobUrl(m.url));
    if (m.kind === 'ig' || m.kind === 'igpost') {
      const info = await igSourceMedia(req.userId, m, 'thumbnail_url,media_url,media_type').catch(() => null);
      const url = info?.thumbnail_url || (info?.media_type !== 'VIDEO' ? info?.media_url : null);
      return url ? res.redirect(302, url) : res.status(404).end();
    }
    if (m.kind === 'file' && m.path && fs.existsSync(m.path)) return res.sendFile(path.resolve(m.path));
    res.status(404).end();
  }),
);

app.get(
  '/api/jobs',
  asyncRoute(async (req, res) => {
    const posts = await db.listPosts(req.userId);
    res.json(posts.map((p) => publicPost(liveJobs.get(p.id) || p)));
  }),
);

app.get(
  '/api/jobs/:id',
  asyncRoute(async (req, res) => {
    const live = liveJobs.get(req.params.id);
    const post = live && live.userId === req.userId ? live : await db.getPost(req.userId, req.params.id);
    if (!post) return res.status(404).json({ error: 'Not found' });
    res.json(publicPost(post));
  }),
);

// Try one failed channel again with the same files (kept for 24 hours after a failure).
app.post(
  '/api/jobs/:id/retry',
  asyncRoute(async (req, res) => {
    const key = String(req.body?.target || req.body?.platform || '');
    const post = await db.getPost(req.userId, req.params.id);
    if (!post || post.targets?.[key]?.state !== 'error') return res.status(400).json({ error: 'Nothing to retry' });
    if (liveJobs.has(post.id)) return res.status(400).json({ error: 'Upload is still running' });
    if (!publicPost(post).canRetry) {
      return res.status(400).json({ error: tr(req, 'Video ഇനി ലഭ്യമല്ല. വീണ്ടും upload ചെയ്യൂ (ഈ channel മാത്രം tick ചെയ്ത്).', 'The media is no longer available. Upload it again with only this channel ticked.') });
    }
    post.targets[key] = { ...post.targets[key], state: 'pending', message: 'Retrying' };
    await db.patchTarget(post.id, key, post.targets[key]);
    liveJobs.set(post.id, post);
    res.json(publicPost(post));
    waitUntil(runPost(post, inputFromPost(post), post.retrySource, [key]));
  }),
);

// ---------- deleting posts from the platforms ----------

app.post(
  '/api/jobs/:id/delete',
  asyncRoute(async (req, res) => {
    const key = String(req.body?.target || req.body?.platform || '');
    const post = await db.getPost(req.userId, req.params.id);
    const t = post?.targets?.[key];
    if (!t) return res.status(404).json({ error: 'Not found' });
    if (t.state !== 'done' || t.deleted) return res.status(400).json({ error: 'Nothing to delete' });
    const ch = db.withSecret(await db.getChannel(req.userId, key));
    if (!ch) return res.status(400).json({ error: 'This channel is no longer connected' });
    try {
      if (t.platform === 'youtube') await deleteYouTubeVideo(ch, t.postId || youtubeIdFromUrl(t.url));
      else if (t.platform === 'instagram') {
        if (!t.postId) throw new Error(tr(req, 'ഈ പഴയ Instagram post app-ൽ നിന്ന് delete ചെയ്യാൻ പറ്റില്ല. Instagram-ൽ "Open" ചെയ്ത് delete ചെയ്യൂ.', 'This older Instagram post cannot be deleted from the app. Use "Open" and delete it on Instagram.'));
        await deleteInstagramMedia(pageFromChannel(ch), t.postId);
      } else await deleteFacebookPost(pageFromChannel(ch), t.postId || facebookIdFromUrl(t.url));
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    await db.patchTarget(post.id, key, { deleted: true, deletedAt: new Date().toISOString(), message: 'Deleted' });
    res.json(publicPost(await db.getPost(req.userId, post.id)));
  }),
);

// Remove from the app's list only (posts stay online). Drafts/scheduled posts lose their files.
app.post(
  '/api/jobs/:id/remove',
  asyncRoute(async (req, res) => {
    res.json({ ok: await removePost(req.userId, req.params.id) });
  }),
);

// ---------- posts from media links (Claude connector) ----------

// Share links -> direct download links.
function directMediaUrl(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw httpError(400, `Not a valid link: ${raw}`);
  }
  if (!['http:', 'https:'].includes(u.protocol)) throw httpError(400, 'Only http(s) links are supported');
  const driveId =
    (u.hostname === 'drive.google.com' && (u.pathname.match(/\/file\/d\/([^/]+)/)?.[1] || u.searchParams.get('id'))) || null;
  if (driveId) return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveId)}&export=download&confirm=t`;
  if (/(^|\.)dropbox\.com$/.test(u.hostname)) {
    u.searchParams.delete('dl');
    u.searchParams.set('raw', '1');
  }
  return u.toString();
}

const EXT_TYPES = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

// Downloads one link into our storage (Blob on Vercel, the uploads folder locally).
async function importMedia(link, userId = null) {
  const url = directMediaUrl(link);
  const res = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'OneUpload/1.0' } });
  if (!res.ok || !res.body) throw httpError(400, `Could not download ${link} (HTTP ${res.status})`);
  const nameFromHeader = res.headers.get('content-disposition')?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i)?.[1];
  const fileName = decodeURIComponent(nameFromHeader || path.basename(new URL(url).pathname) || 'media');
  let type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!/^(video|image)\//.test(type)) type = EXT_TYPES[path.extname(fileName).toLowerCase()] || type;
  if (!/^(video|image)\//.test(type)) {
    throw httpError(400, `${link} is not a video or photo (${type || 'unknown type'}). Use a direct link, or a Google Drive link shared with "Anyone with the link".`);
  }
  const size = Number(res.headers.get('content-length') || 0);
  if (size > MAX_VIDEO_BYTES) throw httpError(400, `${fileName} is bigger than 300 MB`);

  // Count bytes as they stream, and stop at the limit.
  let seen = 0;
  const limited = res.body.pipeThrough(
    new TransformStream({
      transform(chunk, ctl) {
        seen += chunk.byteLength;
        if (seen > MAX_VIDEO_BYTES) ctl.error(httpError(400, `${fileName} is bigger than 300 MB`));
        else ctl.enqueue(chunk);
      },
    }),
  );
  const ext = path.extname(fileName).toLowerCase() || (type.startsWith('video/') ? '.mp4' : '.jpg');
  const media = type.startsWith('video/') ? 'video' : 'image';
  const stored = `${crypto.randomBytes(8).toString('hex')}${ext}`;
  if (r2On) {
    if (userId) await needStorage(userId, size);
    const url = await r2Put(`uploads/link-${stored}`, limited, type);
    if (userId) await db.addUpload(userId, `uploads/link-${stored}`, seen).catch(() => {});
    return { kind: 'blob', url, media, name: fileName };
  }
  if (useBlob) {
    const blob = await withBlobAccess((access) =>
      blobPut(`uploads/link-${stored}`, limited, { access, contentType: type, addRandomSuffix: true, multipart: true }),
    );
    return { kind: 'blob', url: blob.url, media, name: fileName };
  }
  const dest = path.join(config.paths.uploads, stored);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await pipeline(Readable.fromWeb(limited), fs.createWriteStream(dest));
  return { kind: 'file', path: dest, name: stored, media, fileName };
}

async function createPostFromUrls(userId, o) {
  const links = (o.mediaUrls || []).slice(0, 10);
  if (!links.length) throw httpError(400, 'Give at least one media link');
  // Check the channels before downloading anything.
  const own = new Set((await db.listChannels(userId)).map((c) => c.id));
  const unknown = (o.channelIds || []).filter((id) => !own.has(id));
  if (!o.channelIds?.length || unknown.length) {
    throw httpError(400, unknown.length ? `Unknown channel id(s): ${unknown.join(', ')}. Use list_channels.` : 'Select at least one channel');
  }
  const items = [];
  try {
    for (const link of links) items.push(await importMedia(link, userId));
    const videos = items.filter((i) => i.media === 'video');
    let type = o.type;
    if (!type) type = items.length > 1 ? 'carousel' : videos.length ? 'reel' : 'photo';
    if (type === 'story' && items.length !== 1) throw httpError(400, 'A story needs exactly one photo or video link');
    if (!MULTI_TYPES.has(type) && (items.length !== 1 || !videos.length)) {
      throw httpError(400, 'A Reel / video post needs exactly one video link');
    }
    if (type === 'photo' && items.length > 1) type = 'carousel';
    const fields = readFields({
      channels: o.channelIds,
      type,
      caption: o.caption,
      ytTitle: o.ytTitle,
      privacy: o.privacy,
      firstComment: o.firstComment,
      mode: o.mode,
      scheduledAt: o.scheduledAt,
    });
    const displayName = items.length > 1 ? `${items.length} items` : items[0].fileName || items[0].name;
    const source = MULTI_TYPES.has(type) ? { kind: 'multi', items } : items[0];
    return publicPost(await createPost(userId, fields, source, displayName, items.map((i) => i.media)));
  } catch (err) {
    // Nothing was created: remove what was already downloaded.
    await Promise.all(items.map((i) => deleteSourceVideo(i)));
    throw err;
  }
}

// ---------- connector key (Settings) ----------

app.get(
  '/api/connector',
  asyncRoute(async (req, res) => {
    const user = await db.getUser(req.userId);
    res.json({ hasKey: Boolean(user?.hasApiKey) });
  }),
);

// Makes a new connector link (the old one stops working). The key is shown only now.
app.post(
  '/api/connector',
  asyncRoute(async (req, res) => {
    const key = `ou_${crypto.randomBytes(24).toString('base64url')}`;
    await db.setApiKeyHash(req.userId, keyHash(key));
    res.json({ url: `${config.baseUrl}/mcp/${key}` });
  }),
);

app.post(
  '/api/connector/revoke',
  asyncRoute(async (req, res) => {
    await db.setApiKeyHash(req.userId, null);
    res.json({ ok: true });
  }),
);

// Removes a post from the list and deletes its stored media (published posts stay on the platforms).
async function removePost(userId, id) {
  if (liveJobs.has(id)) throw httpError(400, 'Upload is still running');
  const post = await db.getPost(userId, id);
  if (!post) return false;
  await deleteSourceVideo(post.retrySource);
  await deleteSourceVideo(post.mediaSource);
  await db.deletePost(userId, post.id);
  return true;
}

// ---------- drafts & scheduled posts ----------

app.post(
  '/api/jobs/:id/edit',
  asyncRoute(async (req, res) => {
    res.json(await editPost(req.userId, req.params.id, req.body || {}));
  }),
);

// Changes a draft / scheduled post; b holds only the fields to change.
async function editPost(userId, id, b) {
    const post = await db.getPost(userId, id);
    if (!post || !['draft', 'scheduled'].includes(post.status)) {
      throw httpError(400, 'Only drafts and scheduled posts can be edited');
    }
    const fields = readFields({
      channels: b.channels ?? Object.keys(post.targets).join(','),
      type: post.type,
      caption: b.caption ?? post.caption,
      ytTitle: b.ytTitle ?? post.input?.ytTitle,
      ytDescription: b.ytDescription ?? post.input?.ytDescription,
      tags: b.tags ?? post.input?.tags,
      privacy: b.privacy ?? post.input?.privacy,
      firstComment: b.firstComment ?? post.input?.firstComment,
      watermark: b.watermark ?? post.input?.watermark,
      locationId: b.locationId ?? post.input?.locationId,
      ytCategory: b.ytCategory ?? post.input?.ytCategory,
      madeForKids: b.madeForKids ?? post.input?.madeForKids,
      playlistId: b.playlistId ?? post.input?.playlist?.playlistId,
      playlistChannel: b.playlistChannel ?? post.input?.playlist?.channelId,
      coverOffset: b.coverOffset ?? post.input?.coverOffset,
      music: b.music ?? post.input?.music,
      mode: b.mode ?? (post.status === 'scheduled' ? 'schedule' : 'draft'),
      scheduledAt: b.scheduledAt ?? post.scheduledAt,
    });
    if (fields.mode === 'now') fields.mode = 'draft';
    const state = stateFor(fields.mode);
    post.targets = await buildTargets(userId, fields, state);
    const kinds = (post.mediaSource?.items || []).map((i) => i.media);
    const problem = checkScheduleTime(fields) || (isPhotoPost(post) ? checkMedia(post.type, post.targets, kinds) : null);
    if (problem) throw httpError(400, problem);
    post.caption = fields.caption;
    post.status = state;
    post.scheduledAt = fields.mode === 'schedule' ? fields.scheduledAt.toISOString() : null;
    post.input = { ytTitle: fields.ytTitle, ytDescription: fields.ytDescription, tags: fields.tags, privacy: fields.privacy, firstComment: fields.firstComment, watermark: fields.watermark, locationId: fields.locationId, ytCategory: fields.ytCategory, madeForKids: fields.madeForKids, playlist: fields.playlist, coverOffset: fields.coverOffset, music: fields.music };
    post.claimedAt = null;
    return publicPost(await db.savePost(post));
}

async function runClaimed(post) {
  for (const k of Object.keys(post.targets)) post.targets[k] = { ...post.targets[k], state: 'pending', message: 'Waiting' };
  await db.savePost(post);
  liveJobs.set(post.id, post);
  return runPost(post, inputFromPost(post), post.mediaSource);
}

app.post(
  '/api/jobs/:id/publish',
  asyncRoute(async (req, res) => {
    const post = await db.claimPost(req.userId, req.params.id);
    if (!post) return res.status(400).json({ error: 'Nothing to post (already posting?)' });
    if (!post.mediaSource) return res.status(400).json({ error: 'This post has no video' });
    res.json({ jobId: post.id });
    waitUntil(runClaimed(post));
  }),
);

// Scheduled posts whose time has come (all users). Called by the timer and when the app is opened.
async function runDuePosts() {
  const due = await db.claimDuePosts();
  for (const post of due) waitUntil(runClaimed(post).catch((err) => console.error('[schedule]', err)));
  const retries = await db.claimAutoRetries().catch((err) => (console.error('[retry]', err), []));
  for (const post of retries) {
    const now = Date.now();
    const keys = Object.keys(post.targets).filter((k) => post.targets[k].state === 'error' && new Date(post.targets[k].retryAt).getTime() <= now);
    for (const k of keys) post.targets[k] = { ...post.targets[k], state: 'pending', retryAt: null, message: 'Retrying automatically' };
    await db.savePost(post);
    liveJobs.set(post.id, post);
    waitUntil(runPost(post, inputFromPost(post), post.retrySource, keys).catch((err) => console.error('[retry]', err)));
  }
  return due.length + retries.length;
}

// YouTube Data API quota (10,000 units a day per Google project; an upload costs about 1,600).
const isYouTubeQuota = (msg) => /exceeded your .{0,80}quota|quotaExceeded|dailyLimitExceeded|quota.{0,20}exceeded/i.test(String(msg || ''));
// The quota resets at midnight Pacific time; 10 minutes after that.
function nextYouTubeReset(from = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  let t = new Date(Math.ceil(from.getTime() / 300000) * 300000);
  for (let i = 0; i < 300; i++) {
    const [h, m] = fmt.format(t).split(':').map(Number);
    if (h === 0 && m < 5) break;
    t = new Date(t.getTime() + 300000);
  }
  return new Date(t.getTime() + 10 * 60 * 1000);
}

const looksTemporary = (msg) =>
  /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket|timed? ?out|temporar|try again|unexpected error|unknown error|internal (server )?error|backendError|HTTP 5\d\d|\(5\d\d\)|rate limit|too many|not ready|not available yet|is being processed/i.test(String(msg || '')) &&
  !/automatically/.test(String(msg || ''));

// ---------- queue times ----------
// settings.queue = { times: ["10:00", "19:00"], tzOffset: -330 } (tzOffset as JavaScript's getTimezoneOffset()).
function parseTimes(list) {
  return [...new Set((Array.isArray(list) ? list : String(list || '').split(/[,\s]+/)).map((t) => String(t).trim()).filter((t) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(t)).map((t) => t.padStart(5, '0')))].sort().slice(0, 12);
}

// Local date (days from today) + "HH:MM" -> Date, for a timezone offset in minutes.
function atLocal(base, dayShift, hhmm, tzOffset) {
  const local = new Date(base - tzOffset * 60000 + dayShift * 864e5);
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), h, m) + tzOffset * 60000);
}

async function nextQueueSlot(userId, channelIds) {
  const q = (await db.getSettings(userId)).queue || {};
  const times = parseTimes(q.times);
  if (!times.length) throw httpError(400, 'Set your queue times first (Publish page → Queue times)');
  const tz = Number(q.tzOffset) || 0;
  const taken = (await db.listPosts(userId, 1000))
    .filter((p) => p.status === 'scheduled' && Object.keys(p.targets).some((k) => channelIds.includes(k)))
    .map((p) => Math.round(new Date(p.scheduledAt).getTime() / 60000));
  const now = Date.now() + 2 * 60000;
  for (let day = 0; day < 120; day++) {
    for (const t of times) {
      const at = atLocal(Date.now(), day, t, tz);
      if (at.getTime() > now && !taken.includes(Math.round(at.getTime() / 60000))) return at;
    }
  }
  throw httpError(400, 'The queue is full for the next 120 days');
}

app.get(
  '/api/settings/queue',
  asyncRoute(async (req, res) => res.json((await db.getSettings(req.userId)).queue || { times: [], tzOffset: 0 })),
);

app.post(
  '/api/settings/queue',
  asyncRoute(async (req, res) => {
    const queue = { times: parseTimes(req.body?.times), tzOffset: Math.max(-840, Math.min(840, Number(req.body?.tzOffset) || 0)) };
    res.json((await db.saveSettings(req.userId, { queue })).queue);
  }),
);

app.get(
  '/api/queue/next',
  asyncRoute(async (req, res) => {
    const ids = String(req.query.channels || '').split(',').filter(Boolean);
    try {
      res.json({ at: (await nextQueueSlot(req.userId, ids)).toISOString() });
    } catch (err) {
      res.json({ at: null, error: err.message });
    }
  }),
);

// ---------- channel health (is each login still working?) ----------
const healthCache = new Map(); // userId -> { at, result }
app.get(
  '/api/channels/health',
  asyncRoute(async (req, res) => {
    const hit = healthCache.get(req.userId);
    if (hit && req.query.refresh !== '1' && Date.now() - hit.at < 30 * 60 * 1000) return res.json(hit.result);
    const channels = await db.listChannels(req.userId);
    const result = {};
    await Promise.all(
      channels.map(async (c) => {
        const ch = db.withSecret(c);
        try {
          if (c.platform === 'youtube') await youtubeCheck(ch);
          else await metaCheck(pageFromChannel(ch));
          result[c.id] = { ok: true };
        } catch (err) {
          const msg = String(err.message || err);
          // Network hiccups are not a login problem.
          result[c.id] = looksTemporary(msg) ? { ok: true } : { ok: false, error: msg.slice(0, 200) };
        }
      }),
    );
    healthCache.set(req.userId, { at: Date.now(), result });
    res.json(result);
  }),
);

// ---------- auto repurpose rules ----------
// data = { name, sourceId (Instagram channel), targets: [channel ids], time: "18:00", tzOffset, delayDays, privacy, paused, since }
async function readRule(userId, b, old) {
  const channels = await db.listChannels(userId);
  const source = channels.find((c) => c.id === String(b.sourceId || '') && c.platform === 'instagram');
  if (!source) throw httpError(400, 'Pick the Instagram account to copy from');
  const targets = (Array.isArray(b.targets) ? b.targets : []).map(String).filter((id) => channels.some((c) => c.id === id && c.platform !== 'instagram'));
  if (!targets.length) throw httpError(400, 'Pick at least one YouTube or Facebook channel to copy to');
  const [time] = parseTimes([b.time || '18:00']);
  if (!time) throw httpError(400, 'Pick a time');
  return {
    sourceId: source.id,
    targets,
    time,
    tzOffset: Math.max(-840, Math.min(840, Number(b.tzOffset) || 0)),
    delayDays: Math.max(0, Math.min(14, Number(b.delayDays ?? 1) || 0)),
    privacy: ['public', 'unlisted', 'private'].includes(b.privacy) ? b.privacy : 'public',
    paused: Boolean(b.paused),
    since: old?.since || new Date().toISOString(), // only Reels posted after the rule was made
  };
}

app.get(
  '/api/rules',
  asyncRoute(async (req, res) => res.json((await db.listRules(req.userId)).map((r) => ({ id: r.id, ...r.data, copied: r.done.length, lastRun: r.lastRun })))),
);

app.post(
  '/api/rules',
  asyncRoute(async (req, res) => {
    const b = req.body || {};
    const old = b.id ? (await db.listRules(req.userId)).find((r) => r.id === String(b.id)) : null;
    if (b.id && !old) throw httpError(404, 'Rule not found');
    const rule = await db.saveRule(req.userId, old?.id || null, await readRule(req.userId, b, old?.data));
    res.json({ id: rule.id, ...rule.data, copied: rule.done.length, lastRun: rule.lastRun });
  }),
);

app.post(
  '/api/rules/:id/delete',
  asyncRoute(async (req, res) => {
    await db.deleteRule(req.userId, req.params.id);
    res.json({ ok: true });
  }),
);

const ytTitleFrom = (caption) => {
  const first = String(caption || '').split('\n').map((s) => s.trim()).find((s) => s && !/^[.#]/.test(s)) || 'New video';
  const clean = first.replace(/\s+/g, ' ').replace(/[\s.]+$/, '');
  return (clean.length > 90 ? clean.slice(0, 89) + '…' : clean) + ' #shorts';
};

async function runRules() {
  let created = 0;
  for (const rule of await db.allActiveRules()) {
    const d = rule.data;
    const done = [...rule.done];
    try {
      const ch = await db.getChannel(rule.userId, d.sourceId);
      if (!ch) continue;
      const media = await instagramRecentMedia(pageFromChannel(db.withSecret(ch)), { days: 7 });
      const fresh = media
        .filter((m) => m.media_type === 'VIDEO' && new Date(m.timestamp) >= new Date(d.since) && !done.includes(m.id))
        .reverse(); // oldest first
      for (const m of fresh) {
        let at = atLocal(new Date(m.timestamp).getTime(), d.delayDays, d.time, d.tzOffset);
        if (at.getTime() < Date.now() + 5 * 60000) at = new Date(Date.now() + 5 * 60000);
        const fields = readFields({
          channels: d.targets.join(','),
          type: 'reel',
          caption: m.caption || '',
          ytTitle: ytTitleFrom(m.caption),
          privacy: d.privacy,
          mode: 'schedule',
          scheduledAt: at.toISOString(),
        });
        await createPost(rule.userId, fields, { kind: 'ig', channelId: d.sourceId, mediaId: m.id }, `instagram-${m.id}.mp4`);
        done.push(m.id);
        created++;
      }
    } catch (err) {
      console.error('[rules]', rule.id, err.message);
    }
    await db.markRuleRun(rule.id, done);
  }
  return created;
}

let lastRules = 0;
function maybeRunRules() {
  if (Date.now() - lastRules < 30 * 60 * 1000) return;
  lastRules = Date.now();
  waitUntil(runRules().then((n) => n && console.log('[rules] scheduled', n)).catch((err) => console.error('[rules]', err)));
}

const cronKey = () => hmac('cron', 'oneupload-cron').slice(0, 32);

app.all(
  '/api/cron',
  asyncRoute(async (req, res) => {
    if (!safeEqual(String(req.query.key || ''), cronKey())) return res.status(403).json({ error: 'Bad key' });
    res.json({ ok: true, started: await runDuePosts() });
  }),
);

// ---------- copy your own Instagram posts to other channels ----------

async function ownInstagramPage(userId, id) {
  const ch = db.withSecret(await db.getChannel(userId, id));
  if (!ch || ch.platform !== 'instagram') throw httpError(404, 'Instagram channel not found');
  return pageFromChannel(ch);
}

app.get(
  '/api/channels/:id/ig-media',
  asyncRoute(async (req, res) => {
    const page = await ownInstagramPage(req.userId, req.params.id);
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 60));
    res.json(await instagramRecentMedia(page, { days, withUrl: req.query.url === '1' }));
  }),
);

// Body: { mediaId, channels: "id,id", mode, scheduledAt, ytTitle, privacy, caption? }
// Only the Instagram post id is stored; the video is fetched from Instagram when it is published,
// so scheduled copies take no storage.
app.post(
  '/api/channels/:id/ig-copy',
  asyncRoute(async (req, res) => {
    const b = req.body || {};
    const page = await ownInstagramPage(req.userId, req.params.id);
    const m = await instagramMediaUrl(page, String(b.mediaId || ''));
    if (m.media_type !== 'VIDEO') throw httpError(400, 'Only video posts (Reels) can be copied for now');
    const fields = readFields({
      channels: String(b.channels || ''),
      type: b.type || 'reel',
      caption: b.caption ?? m.caption ?? '',
      ytTitle: b.ytTitle,
      privacy: b.privacy,
      mode: b.mode || 'draft',
      scheduledAt: b.scheduledAt,
    });
    const source = { kind: 'ig', channelId: req.params.id, mediaId: String(b.mediaId) };
    const post = await createPost(req.userId, fields, source, `instagram-${b.mediaId}.mp4`);
    res.json(publicPost(post));
  }),
);

// Switches a waiting post's media to an Instagram post (and deletes its stored copy).
app.post(
  '/api/jobs/:id/use-instagram',
  asyncRoute(async (req, res) => {
    const b = req.body || {};
    const post = await db.getPost(req.userId, req.params.id);
    if (!post || !['scheduled', 'draft'].includes(post.status)) throw httpError(400, 'Only scheduled posts and drafts can be changed');
    const page = await ownInstagramPage(req.userId, String(b.channelId || ''));
    const m = await instagramMediaUrl(page, String(b.mediaId || ''));
    if (m.media_type !== 'VIDEO') throw httpError(400, 'That Instagram post is not a video');
    const old = post.mediaSource;
    post.mediaSource = { kind: 'ig', channelId: String(b.channelId), mediaId: String(b.mediaId) };
    const saved = await db.savePost(post);
    await deleteSourceVideo(old);
    res.json(publicPost(saved));
  }),
);

// Keyless timer for the GitHub Actions schedule (.github/workflows/timer.yml). It only publishes
// posts whose time has already come, which any app visit does too, and runs at most once a minute.
let lastTick = 0;
app.all(
  '/api/tick',
  asyncRoute(async (req, res) => {
    if (Date.now() - lastTick < 60_000) return res.json({ ok: true, skipped: true });
    lastTick = Date.now();
    maybeCleanupStorage();
    waitUntil(moveOldMediaToR2());
    maybeRunRules();
    maybeLoginAlerts();
    maybeMonthlyReports();
    res.json({ ok: true, started: await runDuePosts() });
  }),
);

// ---------- link in bio pages (public at /b/<slug>) ----------

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;
const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function safeLink(u) {
  const v = String(u || '').trim();
  if (/^(tel:|mailto:)/i.test(v)) return v.slice(0, 300);
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(v) ? v : `https://${v}`);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString().slice(0, 500) : null;
  } catch {
    return null;
  }
}

async function readBioData(userId, b) {
  const channelId = String(b.channelId || '');
  if (channelId) {
    const ch = await db.getChannel(userId, channelId);
    if (!ch || ch.platform !== 'instagram') throw httpError(400, 'Pick one of your Instagram channels');
  }
  const links = (Array.isArray(b.links) ? b.links : [])
    .slice(0, 12)
    .map((l) => ({ label: String(l?.label || '').trim().slice(0, 60), url: safeLink(l?.url) }))
    .filter((l) => l.label && l.url);
  return {
    title: String(b.title || '').trim().slice(0, 80),
    bio: String(b.bio || '').trim().slice(0, 300),
    accent: /^#[0-9a-f]{6}$/i.test(b.accent) ? b.accent : '#c9a46b',
    channelId,
    showPosts: b.showPosts !== false,
    whatsapp: String(b.whatsapp || '').replace(/[^\d]/g, '').slice(0, 15),
    whatsappText: String(b.whatsappText || '').trim().slice(0, 200),
    phone: String(b.phone || '').replace(/[^\d+]/g, '').slice(0, 16),
    links,
  };
}

const bioOut = (p) => ({ id: p.id, slug: p.slug, views: p.views, url: `${config.baseUrl}/b/${p.slug}`, ...p.data });

app.get(
  '/api/bio',
  asyncRoute(async (req, res) => res.json((await db.listBioPages(req.userId)).map(bioOut))),
);

app.post(
  '/api/bio',
  asyncRoute(async (req, res) => {
    const b = req.body || {};
    const slug = String(b.slug || '').trim().toLowerCase();
    if (!SLUG_RE.test(slug)) throw httpError(400, 'Page address: 2–40 letters, numbers, - or _');
    const data = await readBioData(req.userId, b);
    if (!data.title) throw httpError(400, 'Add a name for the page');
    let page;
    try {
      page = await db.saveBioPage(req.userId, b.id ? String(b.id) : null, slug, data);
    } catch (err) {
      if (err.code === '23505' || /duplicate key/i.test(err.message)) throw httpError(400, 'That page address is taken. Try another.');
      throw err;
    }
    if (!page) throw httpError(404, 'Page not found');
    bioCache.delete(page.id);
    res.json(bioOut(page));
  }),
);

app.post(
  '/api/bio/:id/delete',
  asyncRoute(async (req, res) => {
    await db.deleteBioPage(req.userId, req.params.id);
    res.json({ ok: true });
  }),
);

// Latest Instagram posts for a page (cached for a while; the links Instagram gives expire).
const bioCache = new Map();
async function bioPosts(page) {
  const d = page.data;
  const hit = bioCache.get(page.id);
  if (hit && Date.now() - hit.at < 15 * 60 * 1000) return hit;
  const ch = d.channelId ? await db.getChannel(page.userId, d.channelId) : null;
  let posts = [];
  if (ch && d.showPosts) {
    posts = await instagramRecentMedia(pageFromChannel(db.withSecret(ch)), { days: 365, withUrl: true })
      .then((m) =>
        m
          .map((x) => ({ link: x.permalink, img: x.media_type === 'VIDEO' ? x.thumbnail_url : x.media_url, video: x.media_type === 'VIDEO' }))
          .filter((x) => x.img && x.link)
          .slice(0, 9),
      )
      .catch((err) => {
        console.error('[bio] posts', err.message);
        return [];
      });
  }
  const out = { at: Date.now(), posts, avatar: ch?.avatar || null };
  bioCache.set(page.id, out);
  return out;
}

function renderBioPage(page, extra) {
  const d = page.data;
  const accent = /^#[0-9a-f]{6}$/i.test(d.accent) ? d.accent : '#c9a46b';
  const initial = escHtml((d.title || '?').trim().slice(0, 1).toUpperCase());
  const avatar = extra.avatar
    ? `<img class="av" src="${escHtml(extra.avatar)}" alt="" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><div class="av ini" hidden>${initial}</div>`
    : `<div class="av ini">${initial}</div>`;
  const buttons = [];
  if (d.whatsapp) {
    const text = d.whatsappText ? `?text=${encodeURIComponent(d.whatsappText)}` : '';
    buttons.push(`<a class="btn main" href="https://wa.me/${escHtml(d.whatsapp)}${text}" target="_blank" rel="noopener">WhatsApp</a>`);
  }
  if (d.phone) buttons.push(`<a class="btn" href="tel:${escHtml(d.phone)}">Call ${escHtml(d.phone)}</a>`);
  for (const l of d.links || []) buttons.push(`<a class="btn" href="${escHtml(l.url)}" target="_blank" rel="noopener">${escHtml(l.label)}</a>`);
  const grid = extra.posts.length
    ? `<div class="grid">${extra.posts
        .map((p) => `<a href="${escHtml(p.link)}" target="_blank" rel="noopener"><img src="${escHtml(p.img)}" alt="" loading="lazy">${p.video ? '<span>&#9654;&#xFE0E;</span>' : ''}</a>`)
        .join('')}</div>`
    : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(d.title)}</title>
<meta name="description" content="${escHtml(d.bio)}">
<meta property="og:title" content="${escHtml(d.title)}"><meta property="og:description" content="${escHtml(d.bio)}">
<style>
*{box-sizing:border-box}body{margin:0;background:#121010;color:#f4eee6;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:520px;margin:0 auto;padding:44px 20px 40px;text-align:center}
.av{width:96px;height:96px;border-radius:50%;object-fit:cover;border:3px solid ${accent};display:block;margin:0 auto}
.ini{display:grid;place-items:center;font-size:40px;font-weight:700;background:#1f1b19}.ini[hidden]{display:none}
h1{font-family:Georgia,serif;font-weight:400;font-size:28px;margin:16px 0 6px}
p.bio{color:#b9aea3;white-space:pre-line;line-height:1.5;margin:0 0 24px}
.btn{display:block;padding:15px 18px;margin:12px 0;border-radius:14px;border:1px solid #3a322d;background:#1c1816;color:#f4eee6;text-decoration:none;font-weight:600}
.btn:hover{border-color:${accent}}.btn.main{background:${accent};border-color:${accent};color:#141110}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;margin-top:28px}
.grid a{position:relative;aspect-ratio:1;overflow:hidden;border-radius:6px;background:#1f1b19}
.grid img{width:100%;height:100%;object-fit:cover;display:block}
.grid span{position:absolute;top:6px;right:8px;font-size:13px;color:#fff;text-shadow:0 1px 3px #000}
footer{margin-top:34px;font-size:12px;color:#6f655d}footer a{color:inherit}
</style></head><body><main>
${avatar}
<h1>${escHtml(d.title)}</h1>
${d.bio ? `<p class="bio">${escHtml(d.bio)}</p>` : ''}
${buttons.join('\n')}
${grid}
<footer>Made with <a href="${escHtml(config.baseUrl)}">One Upload</a></footer>
</main></body></html>`;
}

app.get(
  '/b/:slug',
  asyncRoute(async (req, res) => {
    const page = await db.getBioPageBySlug(String(req.params.slug || ''));
    if (!page) return res.status(404).type('html').send('<!doctype html><p style="font-family:sans-serif;padding:40px">Page not found</p>');
    const extra = await bioPosts(page);
    db.countBioView(page.id).catch(() => {});
    res.set('Cache-Control', 'no-store');
    res.type('html').send(renderBioPage(page, extra));
  }),
);

// ---------- client workspaces + brand kit ----------
function readBrand(b, old = {}) {
  const str = (v, n) => String(v ?? '').trim().slice(0, n);
  const color = (v, d) => (/^#[0-9a-f]{6}$/i.test(v) ? v : d);
  const logoUrl = b.logoUrl === null ? null : b.logoUrl && isBlobUrl(b.logoUrl) ? String(b.logoUrl) : old.logoUrl || null;
  const wm = b.watermark || {};
  return {
    about: str(b.about, 400),
    phone: str(b.phone, 40),
    website: str(b.website, 120),
    location: str(b.location, 120),
    tone: str(b.tone, 400),
    hashtags: str(b.hashtags, 300),
    bg: color(b.bg, '#141110'),
    accent: color(b.accent, '#c9a46b'),
    text: color(b.text, '#f6efe5'),
    logoUrl,
    reportEmails: String(b.reportEmails ?? old.reportEmails ?? '').split(/[,\s]+/).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).slice(0, 5).join(', '),
    autoReport: Boolean(b.autoReport ?? old.autoReport),
    lastReport: old.lastReport || null,
    watermark: {
      on: Boolean(wm.on),
      position: ['tl', 'tr', 'bl', 'br'].includes(wm.position) ? wm.position : 'br',
      size: Math.min(0.5, Math.max(0.05, Number(wm.size) || 0.18)),
      opacity: Math.min(1, Math.max(0.1, Number(wm.opacity) || 0.9)),
    },
  };
}
const wsOut = (w, channels) => ({ id: w.id, name: w.name, brand: { ...w.brand, logoUrl: undefined, hasLogo: Boolean(w.brand.logoUrl) }, channelIds: channels.filter((c) => c.workspaceId === w.id).map((c) => c.id) });

app.get(
  '/api/workspaces',
  asyncRoute(async (req, res) => {
    const [list, channels] = await Promise.all([db.listWorkspaces(req.userId), db.listChannels(req.userId)]);
    res.json(list.map((w) => wsOut(w, channels)));
  }),
);

app.post(
  '/api/workspaces',
  asyncRoute(async (req, res) => {
    const b = req.body || {};
    const name = String(b.name || '').trim().slice(0, 60);
    if (!name) throw httpError(400, 'Give the client a name');
    const old = b.id ? await db.getWorkspace(req.userId, String(b.id)) : null;
    if (b.id && !old) throw httpError(404, 'Client not found');
    const brand = readBrand(b.brand || {}, old?.brand);
    if (old?.brand.logoUrl && old.brand.logoUrl !== brand.logoUrl) await mediaDel(old.brand.logoUrl).catch(() => {});
    const w = await db.saveWorkspace(req.userId, old?.id || null, name, brand);
    if (Array.isArray(b.channelIds)) {
      const channels = await db.listChannels(req.userId);
      for (const c of channels) {
        const want = b.channelIds.includes(c.id);
        if (want && c.workspaceId !== w.id) await db.setChannelWorkspace(req.userId, c.id, w.id);
        if (!want && c.workspaceId === w.id) await db.setChannelWorkspace(req.userId, c.id, null);
      }
    }
    res.json(wsOut(w, await db.listChannels(req.userId)));
  }),
);

app.post(
  '/api/workspaces/:id/delete',
  asyncRoute(async (req, res) => {
    const w = await db.getWorkspace(req.userId, req.params.id);
    if (w?.brand.logoUrl) await mediaDel(w.brand.logoUrl).catch(() => {});
    await db.deleteWorkspace(req.userId, req.params.id);
    res.json({ ok: true });
  }),
);

// The logo, served from this app (same origin, so the browser can draw it on photos).
app.get(
  '/api/workspaces/:id/logo',
  asyncRoute(async (req, res) => {
    const w = await db.getWorkspace(req.userId, req.params.id);
    if (!w?.brand.logoUrl) return res.status(404).end();
    const result = await mediaGet(w.brand.logoUrl).catch(() => null);
    if (!result?.stream) return res.status(404).end();
    res.set('Content-Type', result.contentType || 'image/png');
    res.set('Cache-Control', 'private, max-age=300');
    Readable.fromWeb(result.stream).pipe(res);
  }),
);

// The workspace whose logo goes on this post's video (the first channel's client that has a logo).
async function watermarkVideoFor(post, filePath, onStatus) {
  if (!canWatermarkVideo()) throw new Error('ffmpeg is not available');
  const channels = await db.listChannels(post.userId);
  const wsIds = Object.keys(post.targets).map((k) => channels.find((c) => c.id === k)?.workspaceId).filter(Boolean);
  let ws = null;
  for (const id of wsIds) {
    const w = await db.getWorkspace(post.userId, id);
    if (w?.brand.logoUrl) {
      ws = w;
      break;
    }
  }
  if (!ws) throw new Error('No client logo for these channels');
  onStatus('Adding the logo');
  const logo = path.join(config.paths.uploads, `${post.id}-logo.png`);
  await downloadBlob(ws.brand.logoUrl, logo);
  const file = path.join(config.paths.uploads, `${post.id}-wm.mp4`);
  await watermarkVideo(filePath, logo, file, ws.brand.watermark || {});
  return { file, logo };
}

// ---------- AI caption ----------
app.post(
  '/api/ai/caption',
  asyncRoute(async (req, res) => {
    const b = req.body || {};
    let image = null;
    const m = String(b.image || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (m) {
      if (m[2].length > 5_000_000) throw httpError(400, 'Image is too big; send a smaller preview');
      image = { mediaType: m[1], data: m[2] };
    }
    const w = b.workspaceId ? await db.getWorkspace(req.userId, String(b.workspaceId)) : null;
    const brand = w ? { ...w.brand, name: w.name } : {};
    res.json(
      await writeCaption({
        image,
        brand,
        notes: String(b.notes || '').slice(0, 1000),
        language: ['mix', 'en', 'ml'].includes(b.language) ? b.language : 'mix',
        kind: ['post', 'reel', 'story'].includes(b.kind) ? b.kind : 'post',
      }),
    );
  }),
);

// ---------- evergreen: post a sent post again later ----------
app.post(
  '/api/jobs/:id/recycle',
  asyncRoute(async (req, res) => {
    const b = req.body || {};
    const post = await db.getPost(req.userId, req.params.id);
    if (!post || post.status !== 'posted') throw httpError(400, 'Only sent posts can be posted again');
    if (post.type === 'story') throw httpError(400, 'Stories cannot be recycled');
    const igKey = Object.keys(post.targets).find((k) => post.targets[k].platform === 'instagram' && post.targets[k].state === 'done' && post.targets[k].postId && !post.targets[k].deleted);
    if (!igKey) throw httpError(400, 'Only posts that went out on Instagram can be recycled (the media is taken from there)');
    const everyDays = Math.min(365, Math.max(7, Number(b.everyDays) || 60));
    const times = Math.min(6, Math.max(1, Number(b.times) || 1));
    const ch = await db.getChannel(req.userId, igKey);
    if (!ch) throw httpError(400, 'That Instagram account is no longer connected');
    const m = await instagramMediaUrl(pageFromChannel(db.withSecret(ch)), post.targets[igKey].postId, 'media_type,children{media_type}');
    const kinds = m.media_type === 'VIDEO' ? [] : (m.children?.data?.length ? m.children.data : [m]).map((c) => (c.media_type === 'VIDEO' ? 'video' : 'image'));
    const channelIds = Object.keys(post.targets).filter((k) => post.targets[k].state === 'done' && !post.targets[k].deleted);
    const base = Date.now();
    const created = [];
    for (let n = 1; n <= times; n++) {
      const at = new Date(base + n * everyDays * 864e5);
      const fields = readFields({
        channels: channelIds.join(','),
        type: post.type,
        caption: post.caption,
        ytTitle: post.input?.ytTitle,
        ytDescription: post.input?.ytDescription,
        tags: post.input?.tags,
        privacy: post.input?.privacy,
        firstComment: post.input?.firstComment,
        mode: 'schedule',
        scheduledAt: at.toISOString(),
      });
      const copy = await createPost(req.userId, fields, { kind: 'igpost', channelId: igKey, mediaId: post.targets[igKey].postId }, post.fileName, kinds);
      created.push(publicPost(copy));
    }
    res.json({ created });
  }),
);

// ---------- location tags ----------
// Connected Facebook Pages that have an address can be used as a post's location.
const locCache = new Map();
app.get(
  '/api/locations',
  asyncRoute(async (req, res) => {
    const hit = locCache.get(req.userId);
    if (hit && Date.now() - hit.at < 30 * 60 * 1000 && req.query.refresh !== '1') return res.json(hit.list);
    const channels = (await db.listChannels(req.userId)).filter((c) => c.platform !== 'youtube');
    const seen = new Set();
    const list = [];
    for (const c of channels) {
      const page = pageFromChannel(db.withSecret(c));
      if (!page.id || seen.has(page.id)) continue;
      seen.add(page.id);
      const loc = await pageLocation(page).catch(() => null);
      if (loc) list.push({ ...loc, workspaceId: c.workspaceId || null });
    }
    locCache.set(req.userId, { at: Date.now(), list });
    res.json(list);
  }),
);

// ---------- YouTube playlists ----------
app.get(
  '/api/channels/:id/playlists',
  asyncRoute(async (req, res) => {
    const ch = await db.getChannel(req.userId, req.params.id);
    if (!ch || ch.platform !== 'youtube') throw httpError(404, 'YouTube channel not found');
    res.json(await youtubePlaylists(db.withSecret(ch)));
  }),
);

// ---------- email alerts ----------
async function alertFailure(post, keys) {
  const s = await db.getSettings(post.userId);
  const n = s.notify || {};
  const lines = keys.map((k) => `✕ ${post.targets[k].channelName || post.targets[k].platform}: ${post.targets[k].message || 'failed'}`);
  const title = (post.caption || post.fileName || 'A post').split('\n')[0].slice(0, 60);
  await sendPush(post.userId, { title: `⚠ Post failed: ${title}`, body: lines.join('\n').slice(0, 300), url: '/#posted' }).catch(() => {});
  if (!n.on || n.failed === false || !n.email || !notifyConfigured()) return;
  await sendEmail(n.email, `⚠ Post failed: ${title}`, [`This post could not be published:`, `“${title}”`, ...lines, 'You can retry it from the Sent page.'], `${config.baseUrl}/#posted`);
}

// Login checks for everyone with alerts on (from the timer, every 3 hours). Only new problems are emailed.
async function checkChannel(c) {
  const ch = db.withSecret(c);
  try {
    if (c.platform === 'youtube') await youtubeCheck(ch);
    else await metaCheck(pageFromChannel(ch));
    return { ok: true };
  } catch (err) {
    const msg = String(err.message || err);
    return looksTemporary(msg) ? { ok: true } : { ok: false, error: msg.slice(0, 200) };
  }
}
async function loginAlerts() {
  let sent = 0;
  const users = new Map();
  for (const u of [...(await db.usersWithAlerts()), ...(await db.usersWithPush())]) users.set(u.id, u);
  for (const u of users.values()) {
    const n = u.settings.notify || {};
    const wantEmail = n.on && n.login !== false && n.email && notifyConfigured();
    const channels = await db.listChannels(u.id);
    const bad = [];
    for (const c of channels) {
      const r = await checkChannel(c);
      if (!r.ok) bad.push({ id: c.id, name: c.username ? `@${c.username}` : c.name, platform: c.platform, error: r.error });
    }
    const before = new Set(u.settings.alertState?.bad || []);
    const fresh = bad.filter((b) => !before.has(b.id));
    if (fresh.length) {
      await sendPush(u.id, { title: `⚠ Reconnect needed: ${fresh.map((b) => b.name).join(', ')}`, body: 'The login stopped working. Scheduled posts to these channels will fail until you connect them again.', url: '/#channels' }).catch(() => {});
    }
    if (fresh.length && wantEmail) {
      await sendEmail(
        n.email,
        `⚠ Reconnect needed: ${fresh.map((b) => b.name).join(', ')}`,
        ['The login stopped working for:', ...fresh.map((b) => `• ${b.name} (${b.platform}): ${b.error}`), 'Scheduled posts to these channels will fail until you connect them again on the Channels page.'],
        `${config.baseUrl}/#channels`,
      ).then(() => sent++);
    }
    await db.saveSettings(u.id, { alertState: { bad: bad.map((b) => b.id), at: new Date().toISOString() } });
  }
  return sent;
}
let lastLoginCheck = 0;
function maybeLoginAlerts() {
  if (Date.now() - lastLoginCheck < 3 * 60 * 60 * 1000) return;
  lastLoginCheck = Date.now();
  waitUntil(loginAlerts().catch((err) => console.error('[alerts]', err.message)));
}

app.get(
  '/api/settings/notify',
  asyncRoute(async (req, res) => {
    const [s, u] = await Promise.all([db.getSettings(req.userId), db.getUser(req.userId)]);
    res.json({ on: false, failed: true, login: true, email: u?.email || '', ...(s.notify || {}), configured: notifyConfigured() });
  }),
);

app.post(
  '/api/settings/notify',
  asyncRoute(async (req, res) => {
    const b = req.body || {};
    const email = String(b.email || '').trim().slice(0, 200);
    if (b.on && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Enter a valid email address');
    const notify = { on: Boolean(b.on), failed: b.failed !== false, login: b.login !== false, email };
    res.json({ ...(await db.saveSettings(req.userId, { notify })).notify, configured: notifyConfigured() });
  }),
);

app.post(
  '/api/settings/notify/test',
  asyncRoute(async (req, res) => {
    const n = (await db.getSettings(req.userId)).notify || {};
    if (!n.email) throw httpError(400, 'Save an email address first');
    await sendEmail(n.email, '✅ One Upload alerts are working', ['This is a test alert from One Upload.', 'You will get an email when a post fails or a channel login stops working.'], config.baseUrl);
    res.json({ ok: true });
  }),
);

// ---------- account (the logged-in person, also when working in a team) ----------
app.get(
  '/api/account',
  asyncRoute(async (req, res) => {
    const u = await db.getUser(req.actorId);
    res.json({ name: u?.name || '', email: u?.email || '', isOwner: Boolean(u?.isOwner), role: req.role });
  }),
);
app.post(
  '/api/account',
  asyncRoute(async (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 80);
    if (!name) throw httpError(400, 'Enter your name');
    await db.setUserName(req.actorId, name);
    res.json({ ok: true, name });
  }),
);
app.post(
  '/api/account/password',
  asyncRoute(async (req, res) => {
    const { current = '', next = '' } = req.body || {};
    const u = await db.getUser(req.actorId);
    if (!u || !verifyPassword(String(current), u.passwordHash)) {
      await slow();
      throw httpError(400, tr(req, 'ഇപ്പോഴത്തെ password തെറ്റാണ്', 'The current password is wrong'));
    }
    if (String(next).length < 8) throw httpError(400, tr(req, 'പുതിയ password കുറഞ്ഞത് 8 അക്ഷരം വേണം', 'The new password must be at least 8 characters'));
    await db.setPasswordHash(req.actorId, hashPassword(String(next)));
    res.json({ ok: true });
  }),
);

// Delete my account: the person's own account (a team member only leaves; an account owner
// loses all channels, posts, files, clients and settings). The main owner account is protected.
app.post(
  '/api/account/delete',
  asyncRoute(async (req, res) => {
    const u = await db.getUser(req.actorId);
    if (!u || !verifyPassword(String(req.body?.password || ''), u.passwordHash)) {
      await slow();
      throw httpError(400, tr(req, 'Password തെറ്റാണ്', 'The password is wrong'));
    }
    if (u.isOwner) throw httpError(400, 'The main owner account cannot be deleted from the app');
    if (req.actorId === req.userId) {
      const s = await db.getSettings(u.id);
      if (s.billing?.subscriptionId && s.billing.status === 'active') await cancelSubscription(s.billing.subscriptionId).catch((err) => console.error('[delete] cancel', err.message));
      for (const p of await db.listPosts(u.id, 5000)) {
        await deleteSourceVideo(p.mediaSource).catch(() => {});
        await deleteSourceVideo(p.retrySource).catch(() => {});
      }
      for (const w of await db.listWorkspaces(u.id)) if (w.brand.logoUrl) await mediaDel(w.brand.logoUrl).catch(() => {});
    }
    await db.deleteUser(u.id);
    teamCache.delete(u.id);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  }),
);

// ---------- composer defaults ----------
app.get(
  '/api/settings/defaults',
  asyncRoute(async (req, res) => res.json({ ytPrivacy: 'public', ytCategory: '22', aiLang: 'mix', postTime: '19:00', ...((await db.getSettings(req.userId)).defaults || {}) })),
);
app.post(
  '/api/settings/defaults',
  asyncRoute(async (req, res) => {
    const b = req.body || {};
    const defaults = {
      ytPrivacy: ['public', 'unlisted', 'private'].includes(b.ytPrivacy) ? b.ytPrivacy : 'public',
      ytCategory: /^\d{1,3}$/.test(String(b.ytCategory || '')) ? String(b.ytCategory) : '22',
      aiLang: ['mix', 'en', 'ml'].includes(b.aiLang) ? b.aiLang : 'mix',
      postTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.postTime || '')) ? b.postTime : '19:00',
    };
    res.json((await db.saveSettings(req.userId, { defaults })).defaults);
  }),
);

// ---------- the user's own special days (shown with the festivals) ----------
app.get(
  '/api/settings/events',
  asyncRoute(async (req, res) => res.json((await db.getSettings(req.userId)).events || [])),
);
app.post(
  '/api/settings/events',
  asyncRoute(async (req, res) => {
    const events = (Array.isArray(req.body?.events) ? req.body.events : [])
      .slice(0, 100)
      .map((e) => ({ md: String(e.md || ''), name: String(e.name || '').trim().slice(0, 60), ml: String(e.ml || '').trim().slice(0, 80) }))
      .filter((e) => /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(e.md) && e.name);
    res.json((await db.saveSettings(req.userId, { events })).events);
  }),
);

// ---------- team ----------
app.get(
  '/api/team',
  asyncRoute(async (req, res) => {
    if (req.role !== 'owner') return res.json({ me: { role: req.role }, members: [], invites: [] });
    const t = await db.listTeam(req.userId);
    res.json({ me: { role: 'owner' }, ...t, invites: t.invites.map((i) => ({ ...i, link: `${config.baseUrl}/?join=${i.token}` })) });
  }),
);

app.post(
  '/api/team/invite',
  asyncRoute(async (req, res) => {
    const role = req.body?.role === 'admin' ? 'admin' : 'editor';
    const token = await db.createInvite(req.userId, role);
    res.json({ token, role, link: `${config.baseUrl}/?join=${token}` });
  }),
);

app.post(
  '/api/team/invite/:token/delete',
  asyncRoute(async (req, res) => {
    await db.deleteInvite(req.userId, req.params.token);
    res.json({ ok: true });
  }),
);

app.post(
  '/api/team/:memberId/role',
  asyncRoute(async (req, res) => {
    await db.setMemberRole(req.userId, req.params.memberId, req.body?.role === 'admin' ? 'admin' : 'editor');
    teamCache.delete(req.params.memberId);
    res.json({ ok: true });
  }),
);

app.post(
  '/api/team/:memberId/remove',
  asyncRoute(async (req, res) => {
    await db.removeMember(req.userId, req.params.memberId);
    teamCache.delete(req.params.memberId);
    res.json({ ok: true });
  }),
);

// The logged-in person (not the owner they work for) accepts an invite.
app.post(
  '/api/team/join',
  asyncRoute(async (req, res) => {
    const owner = await db.acceptInvite(req.actorId, String(req.body?.token || ''));
    if (!owner) throw httpError(400, 'This invite link is not valid any more. Ask for a new one.');
    teamCache.delete(req.actorId);
    const o = await db.getUser(owner);
    res.json({ ok: true, team: o?.name || o?.email });
  }),
);

app.post(
  '/api/team/leave',
  asyncRoute(async (req, res) => {
    await db.leaveTeam(req.actorId);
    teamCache.delete(req.actorId);
    res.json({ ok: true });
  }),
);

// ---------- billing (Razorpay) ----------
// settings.billing = { plan, status, subscriptionId, currentEnd, trialEnds, extraChannels,
//                      nextAddon: { id, qty }, pendingPlan, payments: [...] }
async function planOf(userId) {
  const [user, s] = await Promise.all([db.getUser(userId), db.getSettings(userId)]);
  const b = s.billing || {};
  const now = Date.now();
  const active = b.status === 'active' && (!b.currentEnd || new Date(b.currentEnd).getTime() > now - 3 * 864e5);
  const plan = active ? planById(b.plan) : null;
  const pending = active && b.pendingPlan ? planById(b.pendingPlan) : null;
  const trialEnds = new Date(b.trialEnds || new Date(user?.createdAt || now).getTime() + TRIAL.days * 864e5);
  const inTrial = !plan && trialEnds.getTime() > now;
  const extra = plan ? b.extraChannels || 0 : 0;
  const free = Boolean(user?.isOwner) || !billingEnforced();
  // An upgrade gives its channels straight away; the new price starts on the next billing date.
  const included = plan ? Math.max(plan.channels, pending?.channels || 0) : inTrial ? TRIAL.channels : 0;
  const storageGb = plan ? Math.max(plan.storageGb, pending?.storageGb || 0) : inTrial ? TRIAL.storageGb : 0;
  return {
    free,
    plan: plan?.id || null,
    pendingPlan: pending?.id || null,
    status: plan ? 'active' : user?.isOwner ? 'free' : inTrial ? 'trial' : b.status && b.status !== 'active' ? b.status : free ? 'free' : 'none',
    trialEnds: trialEnds.toISOString(),
    included,
    extraChannels: extra,
    channels: free ? Infinity : included + extra,
    storageBytes: free ? Infinity : storageGb * 1024 ** 3,
    monthly: plan ? (pending || plan).price + extra * EXTRA_PRICE : 0,
    subscriptionId: b.subscriptionId || null,
    currentEnd: b.currentEnd || null,
    cancelAtEnd: Boolean(b.cancelAtEnd),
    payments: (b.payments || []).slice(-10).reverse(),
    _b: b,
  };
}
// Storage for files of waiting posts, per plan (posted media is deleted, so this frees up by itself).
const gb = (n) => `${(n / 1024 ** 3).toFixed(n < 1024 ** 3 ? 2 : 1)} GB`;
async function needStorage(userId, bytes) {
  const p = await planOf(userId);
  if (p.free) return;
  const used = await db.storageUsed(userId);
  if (used + bytes > p.storageBytes) {
    throw httpError(
      400,
      p.storageBytes
        ? `Storage is full: ${gb(used)} of ${gb(p.storageBytes)} is used by posts waiting to go out. Media is deleted after posting, so this frees up as posts go out. Delete some scheduled posts or move to a bigger plan.`
        : 'Your trial has ended. Choose a plan on the Plan page to upload.',
    );
  }
}

async function needRoom(userId, n) {
  const p = await planOf(userId);
  if (p.free) return;
  const used = (await db.listChannels(userId)).length;
  if (used + n > p.channels) {
    if (p.plan) throw httpError(400, `Your ${planById(p.plan).name} plan has ${p.channels} channels (${used} connected). Add an extra channel for ₹${EXTRA_PRICE}/month on the Plan page.`);
    if (p.status === 'trial') throw httpError(400, `The free trial allows ${p.channels} channels. Choose a plan on the Plan page to add more.`);
    throw httpError(400, 'Your trial has ended. Choose a plan on the Plan page to connect channels.');
  }
}
const addPayment = (b, p) => [...(b.payments || []), { at: new Date().toISOString(), ...p }].slice(-30);

// Keeps the addon on the next invoice equal to the number of extra channels.
async function syncNextAddon(userId) {
  const b = (await db.getSettings(userId)).billing || {};
  if (!b.subscriptionId) return;
  const want = b.status === 'active' ? b.extraChannels || 0 : 0;
  if ((b.nextAddon?.qty || 0) === want) return;
  if (b.nextAddon?.id) await deleteAddon(b.nextAddon.id).catch((err) => console.error('[billing] delete addon', err.message));
  let nextAddon = null;
  if (want > 0) {
    const a = await addAddon(b.subscriptionId, `Extra channels (₹${EXTRA_PRICE} each)`, EXTRA_PRICE, want);
    nextAddon = { id: a.id, qty: want };
  }
  await db.saveSettings(userId, { billing: { ...b, nextAddon } });
}

const billingOut = async (userId) => {
  const { _b, ...p } = await planOf(userId);
  return {
    ...p,
    channels: Number.isFinite(p.channels) ? p.channels : null,
    storageBytes: Number.isFinite(p.storageBytes) ? p.storageBytes : null,
    storageUsed: await db.storageUsed(userId).catch(() => 0),
    used: (await db.listChannels(userId)).length,
    trialDays: TRIAL.days,
    trialChannels: TRIAL.channels,
    extraPrice: EXTRA_PRICE,
    plans: PLANS.map(({ env, ...x }) => ({ ...x, ready: Boolean(process.env[env]) })),
    configured: billingConfigured(),
    enforced: billingEnforced(),
    keyId: process.env.RAZORPAY_KEY_ID || null,
  };
};

app.get(
  '/api/billing',
  asyncRoute(async (req, res) => res.json(await billingOut(req.userId))),
);

// Start the 14-day free trial (once).
app.post(
  '/api/billing/trial',
  asyncRoute(async (req, res) => {
    const b = (await db.getSettings(req.userId)).billing || {};
    if (b.trialStarted) throw httpError(400, 'The free trial was already used');
    if (b.status === 'active') throw httpError(400, 'You already have a plan');
    await db.saveSettings(req.userId, { billing: { ...b, trialStarted: new Date().toISOString(), trialEnds: new Date(Date.now() + TRIAL.days * 864e5).toISOString() } });
    res.json(await billingOut(req.userId));
  }),
);

// Choose a plan: a new subscription (Razorpay checkout), or a switch from the next billing date.
app.post(
  '/api/billing/subscribe',
  asyncRoute(async (req, res) => {
    if (!billingConfigured()) throw httpError(400, 'Payments are not set up yet');
    const plan = planById(String(req.body?.plan || ''));
    if (!plan) throw httpError(400, 'Choose a plan');
    const p = await planOf(req.userId);
    if (p.plan && p.subscriptionId && !p.cancelAtEnd) {
      if (p.plan === plan.id) throw httpError(400, 'This is already your plan');
      await switchPlan(p.subscriptionId, process.env[plan.env]);
      await db.saveSettings(req.userId, { billing: { ...p._b, pendingPlan: plan.id } });
      return res.json({ switched: true, ...(await billingOut(req.userId)) });
    }
    const user = await db.getUser(req.userId);
    const sub = await createSubscription(plan, req.userId);
    await db.saveSettings(req.userId, { billingPending: { plan: plan.id, subscriptionId: sub.id, at: new Date().toISOString() } });
    res.json({ subscriptionId: sub.id, keyId: process.env.RAZORPAY_KEY_ID, plan: plan.id, name: user?.name || '', email: user?.email || '' });
  }),
);

// Subscription checkout finished in the browser: check Razorpay's signature, then switch the plan on.
app.post(
  '/api/billing/verify',
  asyncRoute(async (req, res) => {
    const b = req.body || {};
    const pending = (await db.getSettings(req.userId)).billingPending;
    if (!pending || pending.subscriptionId !== b.razorpay_subscription_id) throw httpError(400, 'Unknown subscription');
    if (!checkoutSignatureOk({ paymentId: b.razorpay_payment_id, subscriptionId: b.razorpay_subscription_id, signature: b.razorpay_signature })) throw httpError(400, 'Payment could not be verified');
    const old = (await db.getSettings(req.userId)).billing || {};
    const plan = planById(pending.plan);
    await db.saveSettings(req.userId, {
      billing: {
        ...old,
        plan: pending.plan,
        status: 'active',
        subscriptionId: pending.subscriptionId,
        pendingPlan: null,
        cancelAtEnd: false,
        extraChannels: 0,
        nextAddon: null,
        since: new Date().toISOString(),
        currentEnd: new Date(Date.now() + 31 * 864e5).toISOString(),
        payments: addPayment(old, { kind: 'plan', plan: pending.plan, amount: plan?.price, paymentId: b.razorpay_payment_id }),
      },
      billingPending: null,
    });
    res.json(await billingOut(req.userId));
  }),
);

// Extra channel: pay ₹120 now for this month; from the next bill it is added to the monthly charge.
app.post(
  '/api/billing/extra',
  asyncRoute(async (req, res) => {
    if (!billingConfigured()) throw httpError(400, 'Payments are not set up yet');
    const p = await planOf(req.userId);
    if (!p.plan) throw httpError(400, 'Choose a plan first; extra channels are added on top of a plan');
    const qty = Math.min(20, Math.max(1, Number(req.body?.qty) || 1));
    const order = await createOrder(qty * EXTRA_PRICE, { userId: req.userId, kind: 'extra', qty: String(qty) });
    await db.saveSettings(req.userId, { extraPending: { orderId: order.id, qty, at: new Date().toISOString() } });
    const user = await db.getUser(req.userId);
    res.json({ orderId: order.id, amount: order.amount, keyId: process.env.RAZORPAY_KEY_ID, qty, name: user?.name || '', email: user?.email || '' });
  }),
);

app.post(
  '/api/billing/extra/verify',
  asyncRoute(async (req, res) => {
    const b = req.body || {};
    const s = await db.getSettings(req.userId);
    const pending = s.extraPending;
    if (!pending || pending.orderId !== b.razorpay_order_id) throw httpError(400, 'Unknown payment');
    if (!orderSignatureOk({ orderId: b.razorpay_order_id, paymentId: b.razorpay_payment_id, signature: b.razorpay_signature })) throw httpError(400, 'Payment could not be verified');
    const old = s.billing || {};
    await db.saveSettings(req.userId, {
      billing: { ...old, extraChannels: (old.extraChannels || 0) + pending.qty, payments: addPayment(old, { kind: 'extra', qty: pending.qty, amount: pending.qty * EXTRA_PRICE, paymentId: b.razorpay_payment_id }) },
      extraPending: null,
    });
    await syncNextAddon(req.userId).catch((err) => console.error('[billing] addon', err.message));
    res.json(await billingOut(req.userId));
  }),
);

// One extra channel less from the next bill (no refund for this month).
app.post(
  '/api/billing/extra/remove',
  asyncRoute(async (req, res) => {
    const p = await planOf(req.userId);
    if (!p.extraChannels) throw httpError(400, 'No extra channels to remove');
    const used = (await db.listChannels(req.userId)).length;
    if (used > p.included + p.extraChannels - 1) throw httpError(400, `Remove a channel first: ${used} channels are connected and the plan would allow ${p.included + p.extraChannels - 1}.`);
    await db.saveSettings(req.userId, { billing: { ...p._b, extraChannels: p.extraChannels - 1 } });
    await syncNextAddon(req.userId).catch((err) => console.error('[billing] addon', err.message));
    res.json(await billingOut(req.userId));
  }),
);

app.post(
  '/api/billing/cancel',
  asyncRoute(async (req, res) => {
    const b = (await db.getSettings(req.userId)).billing || {};
    if (!b.subscriptionId) throw httpError(400, 'No subscription to cancel');
    await cancelSubscription(b.subscriptionId);
    await db.saveSettings(req.userId, { billing: { ...b, cancelAtEnd: true } });
    res.json({ ok: true });
  }),
);

// Razorpay webhook. On each renewal (subscription.charged) the plan may have switched, and the
// extra channels are put on the following invoice again.
app.post('/api/billing/webhook', async (req, res) => {
  try {
    if (!webhookSignatureOk(req.rawBody, req.headers['x-razorpay-signature'])) return res.status(400).json({ error: 'Bad signature' });
    const ev = req.body || {};
    const sub = ev.payload?.subscription?.entity;
    const pay = ev.payload?.payment?.entity;
    const userId = sub?.notes?.userId;
    if (sub && userId && (await db.getUser(userId))) {
      const old = (await db.getSettings(userId)).billing || {};
      if (old.subscriptionId && old.subscriptionId !== sub.id) return res.json({ ok: true, ignored: 'old subscription' });
      const status = { 'subscription.activated': 'active', 'subscription.charged': 'active', 'subscription.resumed': 'active', 'subscription.pending': 'active', 'subscription.halted': 'halted', 'subscription.cancelled': 'cancelled', 'subscription.completed': 'cancelled', 'subscription.paused': 'paused' }[ev.event];
      if (status) {
        const planNow = planByRazorpayId(sub.plan_id)?.id || old.plan;
        const next = {
          ...old,
          plan: planNow,
          status,
          subscriptionId: sub.id,
          pendingPlan: old.pendingPlan === planNow ? null : old.pendingPlan,
          currentEnd: sub.current_end ? new Date(sub.current_end * 1000).toISOString() : old.currentEnd,
        };
        if (ev.event === 'subscription.charged') {
          next.nextAddon = null; // used up by this invoice
          if (pay?.id && !(old.payments || []).some((x) => x.paymentId === pay.id)) next.payments = addPayment(old, { kind: 'renewal', plan: planNow, amount: pay.amount ? pay.amount / 100 : null, paymentId: pay.id });
        }
        await db.saveSettings(userId, { billing: next });
        if (ev.event === 'subscription.charged') await syncNextAddon(userId).catch((err) => console.error('[billing] addon', err.message));
      }
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[billing webhook]', err);
    res.status(500).json({ error: 'failed' });
  }
});

// ---------- push notifications (installed app) ----------
app.post(
  '/api/push/subscribe',
  asyncRoute(async (req, res) => {
    const s = req.body?.subscription || {};
    if (!/^https:\/\//.test(String(s.endpoint || '')) || !s.keys?.p256dh || !s.keys?.auth) throw httpError(400, 'Bad subscription');
    await db.savePushSub(req.userId, String(s.endpoint), { p256dh: String(s.keys.p256dh), auth: String(s.keys.auth) });
    res.json({ ok: true });
  }),
);
app.post(
  '/api/push/unsubscribe',
  asyncRoute(async (req, res) => {
    if (req.body?.endpoint) await db.deletePushSub(String(req.body.endpoint));
    res.json({ ok: true });
  }),
);
app.post(
  '/api/push/test',
  asyncRoute(async (req, res) => {
    const sent = await sendPush(req.userId, { title: '✅ One Upload notifications work', body: 'You will get a notification when a post fails or a login stops working.', url: '/' });
    if (!sent) throw httpError(400, 'No device is subscribed yet');
    res.json({ sent });
  }),
);

// ---------- forgot password / email verification ----------
const mailLimit = new Map(); // email or user -> last send time (one email per minute)
const tooSoon = (key) => {
  const last = mailLimit.get(key) || 0;
  if (Date.now() - last < 60_000) return true;
  mailLimit.set(key, Date.now());
  return false;
};

async function sendVerifyEmail(user) {
  const token = await db.createToken(user.id, 'verify', 72);
  const link = `${config.baseUrl}/api/verify-email?token=${encodeURIComponent(token)}`;
  await sendEmail(user.email, 'Confirm your email for One Upload', [`Hi ${user.name || 'there'},`, 'Please confirm your email address to finish setting up your One Upload account.', 'The link works for 3 days.'], link);
}

app.post(
  '/api/password/forgot',
  asyncRoute(async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    await slow();
    const user = validEmail(email) ? await db.findUserByEmail(email) : null;
    // Same answer whether or not the account exists.
    if (user && !tooSoon(`reset:${email}`)) {
      const token = await db.createToken(user.id, 'reset', 1);
      const link = `${config.baseUrl}/reset.html?token=${encodeURIComponent(token)}`;
      await sendEmail(user.email, 'Reset your One Upload password', ['Someone (hopefully you) asked to reset the password of your One Upload account.', 'Use the button below within 1 hour. If you did not ask for this, ignore this email.'], link).catch((err) =>
        console.error('[reset mail]', err.message),
      );
    }
    res.json({ ok: true });
  }),
);

app.post(
  '/api/password/reset',
  asyncRoute(async (req, res) => {
    const { token = '', password = '' } = req.body || {};
    if (String(password).length < 8) throw httpError(400, 'The new password must be at least 8 characters');
    const userId = await db.useToken(String(token), 'reset');
    if (!userId) {
      await slow();
      throw httpError(400, 'This reset link has expired or was already used. Ask for a new one.');
    }
    await db.setPasswordHash(userId, hashPassword(String(password)));
    await db.setEmailVerified(userId); // they proved they own the address
    startSession(req, res, userId);
    res.json({ ok: true });
  }),
);

app.get('/api/verify-email', async (req, res) => {
  try {
    const userId = await db.useToken(String(req.query.token || ''), 'verify');
    if (!userId) return res.redirect('/?error=' + encodeURIComponent('This confirmation link has expired or was already used. Send a new one from the banner in the app.'));
    await db.setEmailVerified(userId);
    res.redirect('/?verified=1');
  } catch (err) {
    console.error('[verify]', err);
    res.redirect('/?error=' + encodeURIComponent('Could not confirm the email. Try again.'));
  }
});

app.post(
  '/api/account/verify-resend',
  asyncRoute(async (req, res) => {
    const u = await db.getUser(req.actorId);
    if (!u) throw httpError(404, 'Not found');
    if (u.emailVerified) return res.json({ ok: true, already: true });
    if (tooSoon(`verify:${u.id}`)) throw httpError(429, 'An email was just sent. Wait a minute and try again.');
    await sendVerifyEmail(u);
    res.json({ ok: true });
  }),
);

// ---------- payment receipts / GST invoices ----------
// SELLER_GSTIN (env) turns receipts into tax invoices with 18% GST included in the price.
// SELLER_EMAIL (env) is the contact address printed on receipts.
const SELLER = { name: 'Exploring Media Labs', address: 'Kothamangalam, Ernakulam, Kerala, India', email: process.env.SELLER_EMAIL || '' };

app.get(
  '/api/billing/profile',
  asyncRoute(async (req, res) => res.json((await db.getSettings(req.userId)).billingProfile || {})),
);
app.post(
  '/api/billing/profile',
  asyncRoute(async (req, res) => {
    const b = req.body || {};
    const gstin = String(b.gstin || '').trim().toUpperCase();
    if (gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) throw httpError(400, 'That GSTIN does not look right (15 characters, e.g. 32ABCDE1234F1Z5)');
    const billingProfile = { name: String(b.name || '').trim().slice(0, 120), address: String(b.address || '').trim().slice(0, 300), gstin };
    res.json((await db.saveSettings(req.userId, { billingProfile })).billingProfile);
  }),
);

app.get(
  '/api/billing/receipt/:paymentId',
  asyncRoute(async (req, res) => {
    const [s, user] = await Promise.all([db.getSettings(req.userId), db.getUser(req.userId)]);
    const pays = s.billing?.payments || [];
    const pay = pays.find((p) => p.paymentId === req.params.paymentId);
    if (!pay) return res.status(404).send('Receipt not found');
    const prof = s.billingProfile || {};
    const sellerGstin = process.env.SELLER_GSTIN || '';
    const total = Number(pay.amount || 0);
    const taxable = sellerGstin ? Math.round((total / 1.18) * 100) / 100 : total;
    const tax = Math.round((total - taxable) * 100) / 100;
    const intra = !prof.gstin || prof.gstin.startsWith('32'); // Kerala = 32
    const no = `OU-${new Date(pay.at).toISOString().slice(0, 10).replace(/-/g, '')}-${String(pay.paymentId).slice(-6).toUpperCase()}`;
    const what = pay.kind === 'extra' ? `Extra channel${pay.qty > 1 ? 's' : ''} × ${pay.qty || 1} (current month)` : `One Upload ${planById(pay.plan)?.name || ''} plan · monthly subscription`;
    const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const title = sellerGstin ? 'Tax Invoice' : 'Payment Receipt';
    res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><title>${title} ${no}</title>
<link href="https://fonts.googleapis.com/css2?family=Outfit:wght@600;700&family=Inter:wght@400;600&display=swap" rel="stylesheet">
<style>body{font-family:Inter,system-ui,sans-serif;color:#0b1220;max-width:760px;margin:30px auto;padding:0 24px}h1{font-family:Outfit,sans-serif;margin:0;font-size:28px}
.top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:4px solid #f97316;padding-bottom:16px;margin-bottom:22px}.brand{font:700 22px Outfit,sans-serif}.brand b{color:#f97316}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-bottom:24px;font-size:14px}.grid h4{margin:0 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#5b6577}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:10px 8px;border-bottom:1px solid #e6e8ef}td.r,th.r{text-align:right}.tot td{font-weight:700;font-size:16px;border-bottom:0}
.muted{color:#5b6577;font-size:12.5px}.paid{display:inline-block;background:#dcfce7;color:#166534;font-weight:600;padding:4px 10px;border-radius:999px;font-size:13px}
.print{position:fixed;right:20px;top:20px;background:#f97316;color:#fff;border:0;border-radius:10px;padding:10px 16px;font-weight:600;cursor:pointer}@media print{.print{display:none}}</style></head><body>
<button class="print" onclick="print()">Save as PDF</button>
<div class="top"><div><div class="brand">One <b>Upload</b></div><div class="muted">${escHtml(SELLER.name)} · ${escHtml(SELLER.address)}${sellerGstin ? ` · GSTIN ${escHtml(sellerGstin)}` : ''}<br>${escHtml(SELLER.email)}</div></div>
<div style="text-align:right"><h1>${title}</h1><div class="muted">No. ${no}<br>Date ${new Date(pay.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</div><div style="margin-top:8px"><span class="paid">Paid</span></div></div></div>
<div class="grid"><div><h4>Billed to</h4><b>${escHtml(prof.name || user?.name || '')}</b><br>${escHtml(prof.address || '')}${prof.address ? '<br>' : ''}${escHtml(user?.email || '')}${prof.gstin ? `<br>GSTIN ${escHtml(prof.gstin)}` : ''}</div>
<div><h4>Payment</h4>Razorpay · ${escHtml(pay.paymentId || '')}${s.billing?.subscriptionId ? `<br>Subscription ${escHtml(s.billing.subscriptionId)}` : ''}</div></div>
<table><tr><th>Description</th><th class="r">Amount</th></tr>
<tr><td>${escHtml(what)}${sellerGstin ? '<br><span class="muted">SAC 998314 · IT design and development services</span>' : ''}</td><td class="r">${inr(taxable)}</td></tr>
${sellerGstin ? (intra ? `<tr><td>CGST 9%</td><td class="r">${inr(tax / 2)}</td></tr><tr><td>SGST 9%</td><td class="r">${inr(tax / 2)}</td></tr>` : `<tr><td>IGST 18%</td><td class="r">${inr(tax)}</td></tr>`) : ''}
<tr class="tot"><td>Total paid</td><td class="r">${inr(total)}</td></tr></table>
<p class="muted" style="margin-top:28px">${sellerGstin ? 'Prices include GST.' : 'This is a payment receipt, not a tax invoice.'} Thank you for using One Upload.</p>
</body></html>`);
  }),
);

// ---------- monthly client report ----------
// Public, signed link: /r/<workspaceId>/<yyyy-mm>/<signature>
const reportSig = (wsId, month) => hmac('report', `${wsId}:${month}`).slice(0, 24);
const reportLink = (wsId, month) => `${config.baseUrl}/r/${wsId}/${month}/${reportSig(wsId, month)}`;
const monthLabel = (month) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const prevMonthKey = (d = new Date()) => {
  const ist = new Date(d.getTime() + 330 * 60000);
  const m = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - 1, 1));
  return m.toISOString().slice(0, 7);
};

async function buildReport(userId, ws, month) {
  const from = new Date(`${month}-01T00:00:00+05:30`);
  const to = new Date(from);
  to.setMonth(to.getMonth() + 1);
  const channels = await db.listChannels(userId);
  const ids = new Set(channels.filter((c) => c.workspaceId === ws.id).map((c) => c.id));
  const stats = await getAnalytics(userId).catch(() => ({ rows: [] }));
  const posts = (await db.listPosts(userId, 1000)).filter((p) => {
    const t = new Date(p.postedAt || p.createdAt);
    return p.status === 'posted' && t >= from && t < to && Object.entries(p.targets).some(([k, x]) => ids.has(k) && x.state === 'done' && !x.deleted);
  });
  const per = {};
  const rows = posts.map((p) => {
    const lines = (stats.rows.find((r) => r.id === p.id)?.lines || []).filter((l) => ids.has(l.channelId));
    const done = Object.entries(p.targets).filter(([k, t]) => ids.has(k) && t.state === 'done' && !t.deleted);
    for (const [k, t] of done) {
      const s = (per[t.platform] ||= { posts: 0, likes: 0, comments: 0, views: 0 });
      s.posts++;
      const l = lines.find((x) => x.channelId === k);
      if (l) {
        s.likes += Number(l.likes) || 0;
        s.comments += Number(l.comments) || 0;
        s.views += Number(l.views) || 0;
      }
    }
    const score = lines.reduce((n, l) => n + (Number(l.likes) || 0) * 3 + (Number(l.comments) || 0) * 5 + (Number(l.views) || 0) / 50, 0);
    return { title: (p.caption || p.fileName || '').split('\n')[0].slice(0, 90), at: p.postedAt || p.createdAt, type: p.type, lines, done: done.map(([, t]) => t.channelName || t.platform), score, thumb: lines.find((l) => l.thumb)?.thumb, url: done[0]?.[1]?.url };
  });
  return { ws, month, posts: rows.length, per, top: [...rows].sort((a, b) => b.score - a.score).slice(0, 6), rows: rows.sort((a, b) => new Date(a.at) - new Date(b.at)) };
}

const PNAME = { instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube' };
function reportHtml(r, { email = false } = {}) {
  const accent = /^#[0-9a-f]{6}$/i.test(r.ws.brand?.accent || '') ? r.ws.brand.accent : '#f97316';
  const fmt = (n) => Number(n || 0).toLocaleString('en-IN');
  const tiles = [`<td style="padding:14px;border:1px solid #e6e8ef;border-radius:12px"><b style="font-size:26px">${r.posts}</b><br>posts published</td>`]
    .concat(Object.entries(r.per).map(([p, s]) => `<td style="padding:14px;border:1px solid #e6e8ef;border-radius:12px"><b style="font-size:26px">${s.posts}</b><br>${PNAME[p] || p} posts<br><span style="color:#5b6577;font-size:12px">${fmt(s.likes)} likes · ${fmt(s.comments)} comments${s.views ? ` · ${fmt(s.views)} views` : ''}</span></td>`))
    .join('<td style="width:10px"></td>');
  const top = r.top
    .map((t) => `<tr><td style="padding:8px 0;border-bottom:1px solid #eee;width:64px">${t.thumb ? `<img src="${escHtml(t.thumb)}" width="56" height="56" style="border-radius:8px;object-fit:cover;display:block">` : ''}</td>
      <td style="padding:8px;border-bottom:1px solid #eee"><b>${escHtml(t.title || 'Post')}</b><br><span style="color:#5b6577;font-size:12px">${t.lines.map((l) => `${PNAME[l.platform] || l.platform}: ${fmt(l.likes)} ♥ · ${fmt(l.comments)} 💬${l.views ? ` · ${fmt(l.views)} views` : ''}`).join(' &nbsp; ')}</span></td></tr>`)
    .join('');
  const all = r.rows.map((x) => `<tr><td style="padding:7px 6px;border-bottom:1px solid #eee;white-space:nowrap">${new Date(x.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</td><td style="padding:7px 6px;border-bottom:1px solid #eee">${escHtml(x.title)}</td><td style="padding:7px 6px;border-bottom:1px solid #eee;color:#5b6577">${escHtml(x.done.join(', '))}</td></tr>`).join('');
  const logo = r.ws.brand?.logoUrl ? `<img src="${config.baseUrl}/r/${r.ws.id}/${r.month}/${reportSig(r.ws.id, r.month)}/logo" alt="" style="height:52px;max-width:180px;object-fit:contain;background:${escHtml(r.ws.brand.bg || '#fff')};padding:6px;border-radius:8px">` : '';
  return `<div style="font-family:Inter,system-ui,Segoe UI,Arial,sans-serif;color:#0b1220;max-width:760px;margin:0 auto;padding:${email ? '8px' : '30px 24px'}">
  <table width="100%" style="border-bottom:4px solid ${accent};padding-bottom:12px;margin-bottom:18px"><tr><td>${logo}</td><td style="text-align:right"><div style="font-size:24px;font-weight:700">${escHtml(r.ws.name)}</div><div style="color:#5b6577">Social media report · ${monthLabel(r.month)}</div></td></tr></table>
  <h3 style="margin:18px 0 10px">Summary</h3><table style="border-collapse:separate"><tr>${tiles}</tr></table>
  ${top ? `<h3 style="margin:24px 0 8px">Top posts</h3><table width="100%" style="border-collapse:collapse">${top}</table>` : ''}
  <h3 style="margin:24px 0 8px">All posts</h3><table width="100%" style="border-collapse:collapse;font-size:14px">${all || '<tr><td style="color:#5b6577">No posts this month.</td></tr>'}</table>
  ${email ? `<p style="margin:26px 0 0"><a href="${reportLink(r.ws.id, r.month)}" style="background:${accent};color:#fff;padding:11px 18px;border-radius:10px;text-decoration:none;font-weight:600">View / save as PDF</a></p>` : ''}
  <p style="color:#8a94a6;font-size:12px;margin-top:26px">Likes, comments and views as of ${new Date().toLocaleDateString('en-IN')}. Prepared with One Upload.</p></div>`;
}

async function sendClientReport(userId, ws, month) {
  const to = String(ws.brand?.reportEmails || '').split(/[,\s]+/).filter((e) => validEmail(e)).slice(0, 5);
  if (!to.length) throw httpError(400, 'Add the client’s email in the client settings first');
  const r = await buildReport(userId, ws, month);
  await sendHtmlEmail(to, `${ws.name} · social media report for ${monthLabel(month)}`, reportHtml(r, { email: true }), `${ws.name} – ${monthLabel(month)}: ${r.posts} posts published. Full report: ${reportLink(ws.id, month)}`);
  await db.setWorkspaceBrandField(ws.id, { lastReport: month, lastReportAt: new Date().toISOString() });
  return { to, posts: r.posts };
}

// Printable report page (no login: the link is signed).
app.get('/r/:wsId/:month/:sig', async (req, res) => {
  try {
    const { wsId, month, sig } = req.params;
    if (!/^\d{4}-\d{2}$/.test(month) || !safeEqual(sig, reportSig(wsId, month))) return res.status(404).send('Report not found');
    const [w] = await db.q('SELECT * FROM workspaces WHERE id = $1', [wsId]);
    if (!w) return res.status(404).send('Report not found');
    const ws = { id: w.id, name: w.name, brand: w.brand || {} };
    const r = await buildReport(w.user_id, ws, month);
    res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(ws.name)} · ${monthLabel(month)}</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&display=swap" rel="stylesheet">
<style>body{margin:0;background:#fff}.print{position:fixed;right:20px;top:20px;background:#f97316;color:#fff;border:0;border-radius:10px;padding:10px 16px;font-weight:600;cursor:pointer;font-family:Inter,sans-serif}@media print{.print{display:none}}</style></head>
<body><button class="print" onclick="print()">Save as PDF</button>${reportHtml(r)}</body></html>`);
  } catch (err) {
    console.error('[report page]', err);
    res.status(500).send('Could not build the report');
  }
});
app.get('/r/:wsId/:month/:sig/logo', async (req, res) => {
  const { wsId, month, sig } = req.params;
  if (!safeEqual(sig, reportSig(wsId, month))) return res.status(404).end();
  const [w] = await db.q('SELECT brand FROM workspaces WHERE id = $1', [wsId]).catch(() => []);
  if (!w?.brand?.logoUrl) return res.status(404).end();
  const result = await mediaGet(w.brand.logoUrl).catch(() => null);
  if (!result?.stream) return res.status(404).end();
  res.set('Content-Type', result.contentType || 'image/png');
  res.set('Cache-Control', 'public, max-age=86400');
  Readable.fromWeb(result.stream).pipe(res);
});

// Send now (from the client settings): last month by default.
app.post(
  '/api/workspaces/:id/report/send',
  asyncRoute(async (req, res) => {
    const w = await db.getWorkspace(req.userId, req.params.id);
    if (!w) throw httpError(404, 'Client not found');
    const month = /^\d{4}-\d{2}$/.test(String(req.body?.month || '')) ? req.body.month : prevMonthKey();
    res.json({ ...(await sendClientReport(req.userId, w, month)), link: reportLink(w.id, month) });
  }),
);
app.get(
  '/api/workspaces/:id/report/link',
  asyncRoute(async (req, res) => {
    const w = await db.getWorkspace(req.userId, req.params.id);
    if (!w) throw httpError(404, 'Client not found');
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? req.query.month : prevMonthKey();
    res.json({ link: reportLink(w.id, month), month });
  }),
);

// On the 1st of each month (from 9 AM India time), last month's reports go out to clients that asked for them.
let lastReportRun = 0;
function maybeMonthlyReports() {
  if (Date.now() - lastReportRun < 60 * 60 * 1000) return;
  const ist = new Date(Date.now() + 330 * 60000);
  if (ist.getUTCDate() > 3 || ist.getUTCHours() < 9) return;
  lastReportRun = Date.now();
  const month = prevMonthKey();
  waitUntil(
    (async () => {
      for (const w of await db.reportWorkspaces()) {
        if (w.brand.lastReport === month) continue;
        await sendClientReport(w.userId, w, month).then(
          (r) => console.log('[reports] sent', w.name, r.to.length),
          (err) => console.error('[reports]', w.name, err.message),
        );
      }
    })().catch((err) => console.error('[reports]', err)),
  );
}

// ---------- storage cleanup (Cloudflare R2 and the older Vercel Blob store) ----------
// Posted media is deleted right after posting. This also deletes (1) media of failed posts once
// the 24-hour Retry window is over and (2) uploads that never became a post (left older than a day).
// Each store is checked on its own, so a store that cannot be read is simply skipped.
const blobPathOf = (url) => {
  if (isR2Url(url)) return url;
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  } catch {
    return '';
  }
};
const sourceUrls = (s) => (!s ? [] : s.kind === 'multi' ? (s.items || []).flatMap(sourceUrls) : [...(s.kind === 'blob' ? [s.url] : []), ...(s.cover ? [s.cover] : [])]);

// [{ store, url, id, size, uploadedAt }] for one store; id matches blobPathOf(url).
async function listUploads(store) {
  if (store === 'r2') return (await r2List('uploads/')).map((o) => ({ store, url: o.url, id: o.url, size: o.size, uploadedAt: o.uploadedAt }));
  const out = [];
  let cursor;
  do {
    const page = await blobList({ prefix: 'uploads/', cursor, limit: 1000 });
    out.push(...page.blobs.map((b) => ({ store, url: b.url, id: b.pathname, size: b.size, uploadedAt: b.uploadedAt })));
    cursor = page.hasMore ? page.cursor : null;
  } while (cursor);
  return out;
}
const activeStores = () => [...(r2On ? ['r2'] : []), ...(useBlob ? ['blob'] : [])];

async function cleanupStorage({ dry = false } = {}) {
  if (!activeStores().length) return { expired: 0, orphans: 0 };
  let expired = 0;
  for (const p of dry ? [] : await db.expiredRetryPosts()) {
    await deleteSourceVideo(p.retrySource);
    p.retrySource = null;
    await db.savePost(p);
    expired++;
  }
  const urls = (await db.sourcesInUse()).flatMap(sourceUrls);
  const out = { expired, orphans: 0, orphanMB: 0, kept: 0, totalFiles: 0, totalMB: 0, dry, stores: {} };
  // Previews of posts that are out (and kept for no retry) are never shown again.
  if (!dry) {
    const gone = await db.q(`DELETE FROM post_thumbs t USING posts p WHERE p.id = t.post_id AND p.status = 'posted' AND p.retry_source IS NULL RETURNING t.post_id`).catch(() => []);
    out.thumbsRemoved = gone.length;
  }
  const mb = (n) => Math.round(n / 1048576);
  for (const store of activeStores()) {
    try {
      const mine = urls.filter((u) => (store === 'r2') === isR2Url(u));
      const inUse = new Set(mine.map(blobPathOf).filter(Boolean));
      const files = await listUploads(store);
      const kept = files.filter((f) => inUse.has(f.id)).length;
      // Safety: waiting posts with files in this store but none of them matched = something is off; delete nothing.
      if (!kept && mine.length) throw new Error('No stored file matched a waiting post; cleanup skipped');
      const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
      const orphans = files.filter((f) => !inUse.has(f.id) && new Date(f.uploadedAt).getTime() < dayAgo);
      if (!dry) {
        if (store === 'r2') {
          await deleteR2(orphans.map((f) => f.url));
          out.forgotten = await db.forgetMissingUploads(files.map((f) => r2Key(f.url))).catch(() => 0);
        }
        else for (let i = 0; i < orphans.length; i += 100) await blobDel(orphans.slice(i, i + 100).map((f) => f.url));
      }
      out.orphans += orphans.length;
      out.orphanMB += mb(orphans.reduce((n, f) => n + f.size, 0));
      out.kept += kept;
      out.totalFiles += files.length;
      out.totalMB += mb(files.reduce((n, f) => n + f.size, 0));
      out.stores[store] = 'ok';
    } catch (err) {
      out.stores[store] = err.message;
    }
  }
  return out;
}

// Files of waiting posts (and client logos) still in the old Vercel Blob store are copied to R2
// a few at a time. While that store is suspended this just fails quietly and tries again later.
const isVercelUrl = (u) => typeof u === 'string' && !isR2Url(u) && /\.blob\.vercel-storage\.com\//.test(u);
async function copyToR2(url) {
  const got = await mediaGet(url);
  if (!got?.stream) throw new Error('File not found in Vercel Blob');
  const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'file').replace(/[^\w.\-]+/g, '_');
  const folder = /\/brand\//.test(new URL(url).pathname) ? 'brand' : 'uploads';
  return r2Put(`${folder}/moved-${crypto.randomBytes(6).toString('hex')}-${name}`, got.stream, got.contentType || 'application/octet-stream');
}
async function moveSourceToR2(src, old) {
  if (!src) return src;
  if (src.kind === 'multi') return { ...src, items: await Promise.all((src.items || []).map((i) => moveSourceToR2(i, old))) };
  const out = { ...src };
  if (src.kind === 'blob' && isVercelUrl(src.url)) (old.push(src.url), (out.url = await copyToR2(src.url)));
  if (isVercelUrl(src.cover)) (old.push(src.cover), (out.cover = await copyToR2(src.cover)));
  return out;
}
let lastMove = 0;
let moving = false;
async function moveOldMediaToR2() {
  if (!r2On || !useBlob || moving || Date.now() - lastMove < 10 * 60 * 1000) return;
  moving = true;
  lastMove = Date.now();
  try {
    const rows = await db.q(
      `SELECT id, media_source FROM posts WHERE status IN ('scheduled', 'draft') AND claimed_at IS NULL
         AND media_source::text LIKE '%blob.vercel-storage.com%' ORDER BY scheduled_at NULLS LAST LIMIT 5`,
    );
    for (const r of rows) {
      const old = [];
      const next = await moveSourceToR2(r.media_source, old);
      const done = await db.q(
        `UPDATE posts SET media_source = $2 WHERE id = $1 AND status IN ('scheduled', 'draft') AND claimed_at IS NULL AND media_source = $3 RETURNING id`,
        [r.id, JSON.stringify(next), JSON.stringify(r.media_source)],
      );
      if (done.length) await Promise.all(old.map((u) => blobDel(u).catch(() => {})));
      else await deleteR2(sourceUrls(next).filter(isR2Url)).catch(() => {}); // post changed meanwhile: drop the copies
    }
    const logos = await db.q(`SELECT id, user_id, brand FROM workspaces WHERE brand->>'logoUrl' LIKE '%blob.vercel-storage.com%' LIMIT 5`);
    for (const w of logos) {
      const url = await copyToR2(w.brand.logoUrl);
      await db.q(`UPDATE workspaces SET brand = jsonb_set(brand, '{logoUrl}', to_jsonb($2::text)) WHERE id = $1`, [w.id, url]);
      await blobDel(w.brand.logoUrl).catch(() => {});
    }
    if (rows.length || logos.length) console.log('[storage] moved to R2:', rows.length, 'posts,', logos.length, 'logos');
  } catch (err) {
    console.error('[storage] move to R2 failed (will retry)', err.message);
  } finally {
    moving = false;
  }
}

let lastCleanup = 0;
function maybeCleanupStorage() {
  if (Date.now() - lastCleanup < 60 * 60 * 1000) return;
  lastCleanup = Date.now();
  waitUntil(
    cleanupStorage()
      .then((r) => (r.expired || r.orphans) && console.log('[storage] cleaned', r))
      .catch((err) => console.error('[storage] cleanup failed', err)),
  );
}

// Storage used by post media (owner only: the store is shared by all accounts).
app.get(
  '/api/storage',
  asyncRoute(async (req, res) => {
    const me = await db.getUser(req.userId);
    const p = await planOf(req.userId);
    const mine = { bytes: await db.storageUsed(req.userId).catch(() => 0), limit: Number.isFinite(p.storageBytes) ? p.storageBytes : null };
    if (!me?.isOwner) return res.json({ mine });
    if (!activeStores().length) return res.json({ mine, owner: true, bytes: 0, files: 0, limit: 0 });
    const store = activeStores()[0];
    const files = await listUploads(store);
    res.json({ mine, owner: true, bytes: files.reduce((n, f) => n + f.size, 0), files: files.length, limit: (store === 'r2' ? 10 : 1) * 1024 ** 3, store });
  }),
);

app.post(
  '/api/storage/cleanup',
  asyncRoute(async (req, res) => {
    const me = await db.getUser(req.userId);
    if (!me?.isOwner) return res.status(403).json({ error: 'Owner only' });
    res.json(await cleanupStorage({ dry: req.query.dry === '1' }));
  }),
);

app.get('/api/cron-info',(req, res) => res.json({ url: `${config.baseUrl}/api/cron?key=${cronKey()}` }));

// =====================================================================
//  Ideas & analytics
// =====================================================================

app.get(
  '/api/ideas',
  asyncRoute(async (req, res) => res.json(await db.listIdeas(req.userId))),
);

app.post(
  '/api/ideas',
  asyncRoute(async (req, res) => {
    const text = String(req.body?.text || '').trim().slice(0, 2200);
    if (!text) return res.status(400).json({ error: 'Write something first' });
    res.json(await db.createIdea(req.userId, text));
  }),
);

app.post(
  '/api/ideas/:id/delete',
  asyncRoute(async (req, res) => {
    await db.deleteIdea(req.userId, req.params.id);
    res.json({ ok: true });
  }),
);

app.get(
  '/api/analytics',
  asyncRoute(async (req, res) => {
    res.json(await getAnalytics(req.userId, req.query.refresh === '1'));
  }),
);

// ---------- delete old local files ----------
function cleanupUploads() {
  const maxAge = config.keepFilesHours * 60 * 60 * 1000;
  let files = [];
  try {
    files = fs.readdirSync(config.paths.uploads);
  } catch {
    return;
  }
  for (const f of files) {
    const full = path.join(config.paths.uploads, f);
    try {
      if (Date.now() - fs.statSync(full).mtimeMs > maxAge) fs.rmSync(full, { force: true });
    } catch {
      /* ignore */
    }
  }
}

// On Vercel the app is exported and Vercel runs it; locally we start our own server.
if (!config.onVercel) {
  setInterval(cleanupUploads, 60 * 60 * 1000).unref();
  cleanupUploads();
  app.listen(config.port, () => {
    console.log(`One Upload running at http://localhost:${config.port}`);
    console.log(`Public address: ${config.baseUrl}`);
    console.log(`Storage: ${r2On ? 'Cloudflare R2' : useBlob ? 'Vercel Blob' : 'local files'} · Database: ${db.hasDb ? 'Postgres' : 'MISSING'}`);
  });
}

export default app;
