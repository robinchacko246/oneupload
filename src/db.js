// Postgres (Neon) storage for users, their connected channels, posts and ideas.
import { neon } from '@neondatabase/serverless';
import { decrypt, encrypt, newId } from './secure.js';

const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
export const hasDb = Boolean(url);
const sql = hasDb ? neon(url) : null;

export async function q(text, params = []) {
  if (!sql) throw new Error('Database is not set up (DATABASE_URL missing)');
  await ensureSchema();
  return sql.query(text, params);
}

let ready = null;
export function ensureSchema() {
  if (!sql) return Promise.resolve();
  ready ||= (async () => {
    const statements = [
      `CREATE TABLE IF NOT EXISTS users (
        id text PRIMARY KEY,
        email text UNIQUE NOT NULL,
        name text NOT NULL DEFAULT '',
        password_hash text NOT NULL,
        is_owner boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE TABLE IF NOT EXISTS channels (
        id text PRIMARY KEY,
        user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        platform text NOT NULL,
        external_id text NOT NULL,
        name text NOT NULL DEFAULT '',
        username text,
        avatar text,
        secret text,
        info jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (user_id, platform, external_id)
      )`,
      `CREATE TABLE IF NOT EXISTS posts (
        id text PRIMARY KEY,
        user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        status text NOT NULL,
        scheduled_at timestamptz,
        posted_at timestamptz,
        claimed_at timestamptz,
        type text NOT NULL DEFAULT 'reel',
        caption text NOT NULL DEFAULT '',
        file_name text NOT NULL DEFAULT '',
        input jsonb NOT NULL DEFAULT '{}'::jsonb,
        targets jsonb NOT NULL DEFAULT '{}'::jsonb,
        media_source jsonb,
        retry_source jsonb
      )`,
      `CREATE INDEX IF NOT EXISTS posts_user_created ON posts (user_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS posts_due ON posts (status, scheduled_at)`,
      `CREATE TABLE IF NOT EXISTS ideas (
        id text PRIMARY KEY,
        user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        text text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE TABLE IF NOT EXISTS pending_connections (
        id text PRIMARY KEY,
        user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        data text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      // Link in bio pages, public at /b/<slug>.
      `CREATE TABLE IF NOT EXISTS bio_pages (
        id text PRIMARY KEY,
        user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        slug text UNIQUE NOT NULL,
        data jsonb NOT NULL DEFAULT '{}'::jsonb,
        views integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      // Auto repurpose rules (e.g. new Instagram Reels -> YouTube Shorts).
      `CREATE TABLE IF NOT EXISTS repurpose_rules (
        id text PRIMARY KEY,
        user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        data jsonb NOT NULL DEFAULT '{}'::jsonb,
        done jsonb NOT NULL DEFAULT '[]'::jsonb,
        last_run timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      // Client workspaces: a name + brand kit; channels belong to at most one.
      `CREATE TABLE IF NOT EXISTS workspaces (
        id text PRIMARY KEY,
        user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name text NOT NULL,
        brand jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      'ALTER TABLE channels ADD COLUMN IF NOT EXISTS workspace_id text',
      // Removed channels: remembers the old id so connecting the same account again keeps
      // its scheduled posts, client folder, automations and link-in-bio working.
      `CREATE TABLE IF NOT EXISTS removed_channels (
        user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        platform text NOT NULL,
        external_id text NOT NULL,
        id text NOT NULL,
        workspace_id text,
        removed_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, platform, external_id)
      )`,
      // Small JPEG previews of a post's first photo/video, so the app never loads full videos for thumbnails.
      `CREATE TABLE IF NOT EXISTS post_thumbs (
        post_id text PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
        src text NOT NULL,
        jpeg text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      // Files each account put in R2 (for the per-plan storage limit). Rows go when the file is deleted.
      `CREATE TABLE IF NOT EXISTS r2_uploads (
        key text PRIMARY KEY,
        user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        size bigint NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      'CREATE INDEX IF NOT EXISTS r2_uploads_user ON r2_uploads (user_id)',
      // Team: other users who work in an owner's account (role editor = drafts only, admin = everything but team/billing).
      `CREATE TABLE IF NOT EXISTS team_members (
        user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role text NOT NULL DEFAULT 'editor',
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE TABLE IF NOT EXISTS team_invites (
        token text PRIMARY KEY,
        owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role text NOT NULL DEFAULT 'editor',
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      // Web push subscriptions (installed app on phones / browsers).
      `CREATE TABLE IF NOT EXISTS push_subs (
        endpoint text PRIMARY KEY,
        user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        keys jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      // Email verification: existing accounts count as verified (the default fills them), new ones start empty.
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz DEFAULT now()`,
      `ALTER TABLE users ALTER COLUMN email_verified_at DROP DEFAULT`,
      // One-time links (password reset, email verification); only a hash of the token is stored.
      `CREATE TABLE IF NOT EXISTS auth_tokens (
        token_hash text PRIMARY KEY,
        user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind text NOT NULL,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      // Per-user settings (queue times).
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}'::jsonb`,
      // Claude connector (MCP): sha256 of the user's connector key.
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS api_key_hash text',
      'CREATE UNIQUE INDEX IF NOT EXISTS users_api_key ON users (api_key_hash)',
    ];
    for (const s of statements) await sql.query(s);
  })().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
}

const iso = (d) => (d ? new Date(d).toISOString() : null);

// ---------------- users ----------------

const userRow = (r) => r && { id: r.id, email: r.email, name: r.name, isOwner: r.is_owner, createdAt: iso(r.created_at), passwordHash: r.password_hash, hasApiKey: Boolean(r.api_key_hash), emailVerified: Boolean(r.email_verified_at) };

export async function countUsers() {
  const [r] = await q('SELECT count(*)::int AS n FROM users');
  return r.n;
}

export async function createUser({ email, name, passwordHash, isOwner }) {
  const [r] = await q(
    'INSERT INTO users (id, email, name, password_hash, is_owner) VALUES ($1, lower($2), $3, $4, $5) RETURNING *',
    [newId(), email, name, passwordHash, Boolean(isOwner)],
  );
  return userRow(r);
}

export async function findUserByEmail(email) {
  const [r] = await q('SELECT * FROM users WHERE email = lower($1)', [email]);
  return userRow(r);
}

export async function findUserByApiKeyHash(hash) {
  const [r] = await q('SELECT * FROM users WHERE api_key_hash = $1', [hash]);
  return userRow(r);
}

export async function setApiKeyHash(userId, hash) {
  await q('UPDATE users SET api_key_hash = $2 WHERE id = $1', [userId, hash]);
}

export async function getUser(id) {
  const [r] = await q('SELECT * FROM users WHERE id = $1', [id]);
  return userRow(r);
}

// ---------------- channels ----------------

const channelRow = (r) =>
  r && {
    id: r.id,
    userId: r.user_id,
    platform: r.platform,
    externalId: r.external_id,
    name: r.name,
    username: r.username,
    avatar: r.avatar,
    info: r.info || {},
    workspaceId: r.workspace_id || null,
    createdAt: iso(r.created_at),
    _secret: r.secret,
  };

// Tokens are stored encrypted; `withSecret` decrypts them for use on the server only.
export function withSecret(channel) {
  if (!channel) return null;
  let secret = null;
  try {
    secret = decrypt(channel._secret);
  } catch {
    secret = null;
  }
  return { ...channel, secret };
}

export function publicChannel(c) {
  const { _secret, secret, userId, ...rest } = c;
  return rest;
}

export async function listChannels(userId) {
  const rows = await q('SELECT * FROM channels WHERE user_id = $1 ORDER BY platform, created_at', [userId]);
  return rows.map(channelRow);
}

export async function getChannel(userId, id) {
  const [r] = await q('SELECT * FROM channels WHERE user_id = $1 AND id = $2', [userId, id]);
  return channelRow(r);
}

export async function getChannelById(id) {
  const [r] = await q('SELECT * FROM channels WHERE id = $1', [id]);
  return channelRow(r);
}

// Adds a channel, or refreshes it (new tokens/name) if the same account is connected again.
// A channel that was removed earlier gets its old id (and client folder) back.
export async function upsertChannel(userId, { platform, externalId, name, username, avatar, secret, info }) {
  const ext = String(externalId);
  const [old] = await q('SELECT id, workspace_id FROM removed_channels WHERE user_id = $1 AND platform = $2 AND external_id = $3', [userId, platform, ext]);
  let id = newId();
  let workspaceId = null;
  if (old) {
    const [taken] = await q('SELECT 1 FROM channels WHERE id = $1', [old.id]);
    if (!taken) {
      id = old.id;
      if (old.workspace_id) {
        const [ws] = await q('SELECT 1 FROM workspaces WHERE id = $1 AND user_id = $2', [old.workspace_id, userId]);
        if (ws) workspaceId = old.workspace_id;
      }
    }
  }
  const [r] = await q(
    `INSERT INTO channels (id, user_id, platform, external_id, name, username, avatar, secret, info, workspace_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (user_id, platform, external_id)
     DO UPDATE SET name = EXCLUDED.name, username = EXCLUDED.username, avatar = EXCLUDED.avatar,
                   secret = EXCLUDED.secret, info = EXCLUDED.info
     RETURNING *`,
    [id, userId, platform, ext, name || '', username || null, avatar || null, encrypt(secret), JSON.stringify(info || {}), workspaceId],
  );
  if (old) await q('DELETE FROM removed_channels WHERE user_id = $1 AND platform = $2 AND external_id = $3', [userId, platform, ext]);
  return channelRow(r);
}

export async function updateChannelSecret(id, secret) {
  await q('UPDATE channels SET secret = $2 WHERE id = $1', [id, encrypt(secret)]);
}

export async function addUpload(userId, key, size) {
  await q(
    `INSERT INTO r2_uploads (key, user_id, size) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET size = EXCLUDED.size`,
    [key, userId, Math.max(0, Math.round(Number(size) || 0))],
  );
}

export async function forgetUploads(keys) {
  if (keys.length) await q('DELETE FROM r2_uploads WHERE key = ANY($1)', [keys]);
}

export async function storageUsed(userId) {
  const [r] = await q('SELECT COALESCE(SUM(size), 0)::bigint AS n FROM r2_uploads WHERE user_id = $1', [userId]);
  return Number(r.n);
}

// Rows older than a day whose file is not in R2 (upload links that were never used, files removed elsewhere).
export async function forgetMissingUploads(existingKeys) {
  const rows = await q(`DELETE FROM r2_uploads WHERE created_at < now() - interval '1 day' AND NOT (key = ANY($1)) RETURNING key`, [existingKeys]);
  return rows.length;
}

export async function getThumb(postId, src) {
  const [r] = await q('SELECT jpeg FROM post_thumbs WHERE post_id = $1 AND src = $2', [postId, src]);
  return r ? Buffer.from(r.jpeg, 'base64') : null;
}

export async function saveThumb(postId, src, buf) {
  await q(
    `INSERT INTO post_thumbs (post_id, src, jpeg) VALUES ($1, $2, $3)
     ON CONFLICT (post_id) DO UPDATE SET src = EXCLUDED.src, jpeg = EXCLUDED.jpeg, created_at = now()`,
    [postId, src, buf.toString('base64')],
  );
}

export async function deleteChannel(userId, id) {
  await q(
    `INSERT INTO removed_channels (user_id, platform, external_id, id, workspace_id)
     SELECT user_id, platform, external_id, id, workspace_id FROM channels WHERE user_id = $1 AND id = $2
     ON CONFLICT (user_id, platform, external_id)
     DO UPDATE SET id = EXCLUDED.id, workspace_id = EXCLUDED.workspace_id, removed_at = now()`,
    [userId, id],
  );
  await q('DELETE FROM channels WHERE user_id = $1 AND id = $2', [userId, id]);
}

// ---------------- posts ----------------

const postRow = (r) =>
  r && {
    id: r.id,
    userId: r.user_id,
    createdAt: iso(r.created_at),
    status: r.status,
    scheduledAt: iso(r.scheduled_at),
    postedAt: iso(r.posted_at),
    claimedAt: iso(r.claimed_at),
    type: r.type,
    caption: r.caption,
    fileName: r.file_name,
    input: r.input || {},
    targets: r.targets || {},
    mediaSource: r.media_source,
    retrySource: r.retry_source,
  };

export async function createPost(p) {
  const [r] = await q(
    `INSERT INTO posts (id, user_id, status, scheduled_at, type, caption, file_name, input, targets, media_source)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
    [
      p.id || newId(),
      p.userId,
      p.status,
      p.scheduledAt || null,
      p.type,
      p.caption || '',
      p.fileName || '',
      JSON.stringify(p.input || {}),
      JSON.stringify(p.targets || {}),
      p.mediaSource ? JSON.stringify(p.mediaSource) : null,
    ],
  );
  return postRow(r);
}

export async function getPost(userId, id) {
  const [r] = await q('SELECT * FROM posts WHERE user_id = $1 AND id = $2', [userId, id]);
  return postRow(r);
}

export async function listPosts(userId, limit = 300) {
  const rows = await q('SELECT * FROM posts WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2', [userId, limit]);
  return rows.map(postRow);
}

// Writes the changeable fields of a post object back.
export async function savePost(p) {
  const [r] = await q(
    `UPDATE posts SET status = $2, scheduled_at = $3, posted_at = $4, claimed_at = $5, type = $6, caption = $7,
       input = $8, targets = $9, media_source = $10, retry_source = $11
     WHERE id = $1 RETURNING *`,
    [
      p.id,
      p.status,
      p.scheduledAt || null,
      p.postedAt || null,
      p.claimedAt || null,
      p.type,
      p.caption || '',
      JSON.stringify(p.input || {}),
      JSON.stringify(p.targets || {}),
      p.mediaSource ? JSON.stringify(p.mediaSource) : null,
      p.retrySource ? JSON.stringify(p.retrySource) : null,
    ],
  );
  return postRow(r);
}

// Updates one target's status inside a post without touching the others.
export async function patchTarget(postId, key, patch) {
  await q(`UPDATE posts SET targets = jsonb_set(targets, $2, COALESCE(targets -> $3, '{}'::jsonb) || $4::jsonb) WHERE id = $1`, [
    postId,
    `{${key}}`,
    key,
    JSON.stringify(patch),
  ]);
}

export async function deletePost(userId, id) {
  await q('DELETE FROM posts WHERE user_id = $1 AND id = $2', [userId, id]);
}

// Atomically takes due scheduled posts (any user) so they are posted only once.
export async function claimDuePosts() {
  const rows = await q(
    `UPDATE posts SET status = 'posting', claimed_at = now()
     WHERE id IN (SELECT id FROM posts WHERE status = 'scheduled' AND scheduled_at <= now() ORDER BY scheduled_at LIMIT 10)
     RETURNING *`,
  );
  return rows.map(postRow);
}

// Atomically takes one draft/scheduled post for "Post now".
export async function claimPost(userId, id) {
  const [r] = await q(
    `UPDATE posts SET status = 'posting', claimed_at = now()
     WHERE user_id = $1 AND id = $2 AND status IN ('draft', 'scheduled') RETURNING *`,
    [userId, id],
  );
  return postRow(r);
}

// Failed posts whose media has been kept for Retry longer than `hours`.
export async function expiredRetryPosts(hours = 24, limit = 50) {
  const rows = await q(
    `SELECT * FROM posts WHERE retry_source IS NOT NULL
       AND COALESCE((retry_source->>'keptAt')::timestamptz, posted_at, created_at) < now() - make_interval(hours => $1)
     LIMIT $2`,
    [hours, limit],
  );
  return rows.map(postRow);
}

// Every media source still in use (waiting posts and failed posts kept for Retry), all users.
export async function sourcesInUse() {
  const rows = await q('SELECT media_source, retry_source FROM posts WHERE media_source IS NOT NULL OR retry_source IS NOT NULL');
  return rows.flatMap((r) => [r.media_source, r.retry_source]).filter(Boolean);
}

// ---------------- ideas ----------------

export async function listIdeas(userId) {
  const rows = await q('SELECT * FROM ideas WHERE user_id = $1 ORDER BY created_at DESC LIMIT 500', [userId]);
  return rows.map((r) => ({ id: r.id, text: r.text, createdAt: iso(r.created_at) }));
}

export async function createIdea(userId, text) {
  const [r] = await q('INSERT INTO ideas (id, user_id, text) VALUES ($1, $2, $3) RETURNING *', [newId(), userId, text]);
  return { id: r.id, text: r.text, createdAt: iso(r.created_at) };
}

export async function deleteIdea(userId, id) {
  await q('DELETE FROM ideas WHERE user_id = $1 AND id = $2', [userId, id]);
}

// ---------------- pending connections (Facebook login -> choose accounts) ----------------

export async function createPending(userId, data) {
  await q(`DELETE FROM pending_connections WHERE created_at < now() - interval '1 hour'`);
  const id = newId();
  await q('INSERT INTO pending_connections (id, user_id, data) VALUES ($1, $2, $3)', [id, userId, encrypt(data)]);
  return id;
}

export async function getPending(userId, id) {
  const [r] = await q(`SELECT * FROM pending_connections WHERE user_id = $1 AND id = $2 AND created_at > now() - interval '1 hour'`, [userId, id]);
  return r ? decrypt(r.data) : null;
}

export async function deletePending(userId, id) {
  await q('DELETE FROM pending_connections WHERE user_id = $1 AND id = $2', [userId, id]);
}

// ---------------- link in bio pages ----------------

const bioRow = (r) => r && { id: r.id, userId: r.user_id, slug: r.slug, data: r.data || {}, views: r.views, createdAt: iso(r.created_at) };

export async function listBioPages(userId) {
  return (await q('SELECT * FROM bio_pages WHERE user_id = $1 ORDER BY created_at', [userId])).map(bioRow);
}

export async function getBioPageBySlug(slug) {
  const [r] = await q('SELECT * FROM bio_pages WHERE slug = lower($1)', [slug]);
  return bioRow(r);
}

// Creates (no id) or updates the user's page. Throws code 23505 if the slug is taken.
export async function saveBioPage(userId, id, slug, data) {
  const [r] = id
    ? await q('UPDATE bio_pages SET slug = lower($3), data = $4 WHERE user_id = $1 AND id = $2 RETURNING *', [userId, id, slug, JSON.stringify(data)])
    : await q('INSERT INTO bio_pages (id, user_id, slug, data) VALUES ($1, $2, lower($3), $4) RETURNING *', [newId(), userId, slug, JSON.stringify(data)]);
  return bioRow(r);
}

export async function deleteBioPage(userId, id) {
  await q('DELETE FROM bio_pages WHERE user_id = $1 AND id = $2', [userId, id]);
}

export async function countBioView(id) {
  await q('UPDATE bio_pages SET views = views + 1 WHERE id = $1', [id]);
}

// ---------------- automatic retries ----------------

// Posted posts with a failed channel whose automatic retry time has come (claimed so it runs once).
export async function claimAutoRetries(limit = 5) {
  const rows = await q(
    `UPDATE posts SET claimed_at = now()
     WHERE id IN (
       SELECT id FROM posts WHERE status = 'posted' AND retry_source IS NOT NULL
         AND (claimed_at IS NULL OR claimed_at < now() - interval '15 minutes')
         AND EXISTS (SELECT 1 FROM jsonb_each(targets) t
                     WHERE t.value->>'state' = 'error' AND (t.value->>'retryAt')::timestamptz <= now())
       LIMIT $1)
     RETURNING *`,
    [limit],
  );
  return rows.map(postRow);
}

// ---------------- user settings ----------------

export async function getSettings(userId) {
  const [r] = await q('SELECT settings FROM users WHERE id = $1', [userId]);
  return r?.settings || {};
}

export async function saveSettings(userId, patch) {
  const [r] = await q('UPDATE users SET settings = settings || $2::jsonb WHERE id = $1 RETURNING settings', [userId, JSON.stringify(patch)]);
  return r?.settings || {};
}

// ---------------- repurpose rules ----------------

const ruleRow = (r) => r && { id: r.id, userId: r.user_id, data: r.data || {}, done: r.done || [], lastRun: iso(r.last_run), createdAt: iso(r.created_at) };

export async function listRules(userId) {
  return (await q('SELECT * FROM repurpose_rules WHERE user_id = $1 ORDER BY created_at', [userId])).map(ruleRow);
}

export async function allActiveRules(limit = 100) {
  return (await q(`SELECT * FROM repurpose_rules WHERE COALESCE((data->>'paused')::boolean, false) = false ORDER BY last_run NULLS FIRST LIMIT $1`, [limit])).map(ruleRow);
}

export async function saveRule(userId, id, data) {
  const [r] = id
    ? await q('UPDATE repurpose_rules SET data = $3 WHERE user_id = $1 AND id = $2 RETURNING *', [userId, id, JSON.stringify(data)])
    : await q('INSERT INTO repurpose_rules (id, user_id, data) VALUES ($1, $2, $3) RETURNING *', [newId(), userId, JSON.stringify(data)]);
  return ruleRow(r);
}

export async function markRuleRun(id, done) {
  await q('UPDATE repurpose_rules SET last_run = now(), done = $2 WHERE id = $1', [id, JSON.stringify(done.slice(-500))]);
}

export async function deleteRule(userId, id) {
  await q('DELETE FROM repurpose_rules WHERE user_id = $1 AND id = $2', [userId, id]);
}

// ---------------- client workspaces ----------------

const wsRow = (r) => r && { id: r.id, userId: r.user_id, name: r.name, brand: r.brand || {}, createdAt: iso(r.created_at) };

export async function listWorkspaces(userId) {
  return (await q('SELECT * FROM workspaces WHERE user_id = $1 ORDER BY created_at', [userId])).map(wsRow);
}

export async function getWorkspace(userId, id) {
  const [r] = await q('SELECT * FROM workspaces WHERE user_id = $1 AND id = $2', [userId, id]);
  return wsRow(r);
}

export async function saveWorkspace(userId, id, name, brand) {
  const [r] = id
    ? await q('UPDATE workspaces SET name = $3, brand = $4 WHERE user_id = $1 AND id = $2 RETURNING *', [userId, id, name, JSON.stringify(brand)])
    : await q('INSERT INTO workspaces (id, user_id, name, brand) VALUES ($1, $2, $3, $4) RETURNING *', [newId(), userId, name, JSON.stringify(brand)]);
  return wsRow(r);
}

export async function deleteWorkspace(userId, id) {
  await q('UPDATE channels SET workspace_id = NULL WHERE user_id = $1 AND workspace_id = $2', [userId, id]);
  await q('DELETE FROM workspaces WHERE user_id = $1 AND id = $2', [userId, id]);
}

export async function setChannelWorkspace(userId, channelId, workspaceId) {
  await q('UPDATE channels SET workspace_id = $3 WHERE user_id = $1 AND id = $2', [userId, channelId, workspaceId || null]);
}

// Users who turned email alerts on.
export async function usersWithAlerts() {
  const rows = await q(`SELECT id, email, settings FROM users WHERE (settings->'notify'->>'on')::boolean IS TRUE`);
  return rows.map((r) => ({ id: r.id, email: r.email, settings: r.settings || {} }));
}

// ---------------- team ----------------

export async function teamOf(userId) {
  const [r] = await q('SELECT owner_id, role FROM team_members WHERE user_id = $1', [userId]);
  return r ? { ownerId: r.owner_id, role: r.role } : null;
}

export async function listTeam(ownerId) {
  const members = await q(
    `SELECT t.user_id, t.role, t.created_at, u.email, u.name FROM team_members t JOIN users u ON u.id = t.user_id WHERE t.owner_id = $1 ORDER BY t.created_at`,
    [ownerId],
  );
  const invites = await q(`SELECT token, role, created_at FROM team_invites WHERE owner_id = $1 AND created_at > now() - interval '7 days' ORDER BY created_at DESC`, [ownerId]);
  return {
    members: members.map((m) => ({ userId: m.user_id, role: m.role, email: m.email, name: m.name, since: iso(m.created_at) })),
    invites: invites.map((i) => ({ token: i.token, role: i.role, createdAt: iso(i.created_at) })),
  };
}

export async function createInvite(ownerId, role) {
  const token = newId() + newId();
  await q('INSERT INTO team_invites (token, owner_id, role) VALUES ($1, $2, $3)', [token, ownerId, role]);
  return token;
}

export async function deleteInvite(ownerId, token) {
  await q('DELETE FROM team_invites WHERE owner_id = $1 AND token = $2', [ownerId, token]);
}

// Uses an invite: the user joins the owner's team. Returns the owner id, or null.
export async function acceptInvite(userId, token) {
  const [inv] = await q(`SELECT * FROM team_invites WHERE token = $1 AND created_at > now() - interval '7 days'`, [token]);
  if (!inv || inv.owner_id === userId) return null;
  await q(
    `INSERT INTO team_members (user_id, owner_id, role) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET owner_id = EXCLUDED.owner_id, role = EXCLUDED.role`,
    [userId, inv.owner_id, inv.role],
  );
  await q('DELETE FROM team_invites WHERE token = $1', [token]);
  return inv.owner_id;
}

export async function setMemberRole(ownerId, userId, role) {
  await q('UPDATE team_members SET role = $3 WHERE owner_id = $1 AND user_id = $2', [ownerId, userId, role]);
}

export async function removeMember(ownerId, userId) {
  await q('DELETE FROM team_members WHERE owner_id = $1 AND user_id = $2', [ownerId, userId]);
}

export async function leaveTeam(userId) {
  await q('DELETE FROM team_members WHERE user_id = $1', [userId]);
}

// ---------------- push subscriptions ----------------

export async function savePushSub(userId, endpoint, keys) {
  await q(
    `INSERT INTO push_subs (endpoint, user_id, keys) VALUES ($1, $2, $3)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, keys = EXCLUDED.keys`,
    [endpoint, userId, JSON.stringify(keys)],
  );
}

export async function listPushSubs(userId) {
  return (await q('SELECT endpoint, keys FROM push_subs WHERE user_id = $1', [userId])).map((r) => ({ endpoint: r.endpoint, keys: r.keys }));
}

export async function deletePushSub(endpoint) {
  await q('DELETE FROM push_subs WHERE endpoint = $1', [endpoint]);
}

export async function usersWithPush() {
  return (await q('SELECT DISTINCT p.user_id AS id, u.email, u.settings FROM push_subs p JOIN users u ON u.id = p.user_id')).map((r) => ({ id: r.id, email: r.email, settings: r.settings || {} }));
}

// ---------------- account ----------------

export async function setUserName(id, name) {
  await q('UPDATE users SET name = $2 WHERE id = $1', [id, name]);
}

export async function setPasswordHash(id, hash) {
  await q('UPDATE users SET password_hash = $2 WHERE id = $1', [id, hash]);
}

// Deletes a user; every table that belongs to them goes with it (ON DELETE CASCADE).
export async function deleteUser(id) {
  await q('DELETE FROM users WHERE id = $1', [id]);
}

// ---------------- one-time links ----------------
import crypto from 'node:crypto';
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

export async function createToken(userId, kind, hours) {
  const token = crypto.randomBytes(24).toString('base64url');
  await q(`DELETE FROM auth_tokens WHERE (user_id = $1 AND kind = $2) OR expires_at < now()`, [userId, kind]);
  await q(`INSERT INTO auth_tokens (token_hash, user_id, kind, expires_at) VALUES ($1, $2, $3, now() + make_interval(hours => $4))`, [sha(token), userId, kind, hours]);
  return token;
}

// Returns the user id and removes the token (one use only), or null.
export async function useToken(token, kind) {
  const [r] = await q(`DELETE FROM auth_tokens WHERE token_hash = $1 AND kind = $2 AND expires_at > now() RETURNING user_id`, [sha(token), kind]);
  return r?.user_id || null;
}

export async function setEmailVerified(id) {
  await q('UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1', [id]);
}

// Clients whose monthly report is emailed automatically (all users).
export async function reportWorkspaces() {
  const rows = await q(`SELECT * FROM workspaces WHERE (brand->>'autoReport')::boolean IS TRUE`);
  return rows.map((r) => ({ id: r.id, userId: r.user_id, name: r.name, brand: r.brand || {} }));
}

export async function setWorkspaceBrandField(id, patch) {
  await q(`UPDATE workspaces SET brand = brand || $2::jsonb WHERE id = $1`, [id, JSON.stringify(patch)]);
}
