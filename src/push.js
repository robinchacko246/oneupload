// Web push notifications for the installed app (PWA). The VAPID key pair is derived from the
// app's MEDIA_SECRET, so no extra settings are needed.
import crypto from 'node:crypto';
import * as webpush from 'web-push';
import { config } from './config.js';
import { hmac } from './secure.js';
import * as db from './db.js';

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

let keys = null;
export function vapidKeys() {
  if (!keys) {
    const priv = Buffer.from(hmac('vapid', 'oneupload-push-key'), 'hex'); // 32 bytes
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(priv);
    keys = { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(priv) };
    webpush.setVapidDetails(config.baseUrl.startsWith('https://') ? config.baseUrl : 'https://oneupload.app', keys.publicKey, keys.privateKey);
  }
  return keys;
}

// payload: { title, body, url }. Dead subscriptions are removed.
export async function sendPush(userId, payload) {
  vapidKeys();
  const subs = await db.listPushSubs(userId);
  let sent = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify(payload), { TTL: 24 * 3600 });
      sent++;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) await db.deletePushSub(s.endpoint);
      else console.error('[push]', err.statusCode, err.body || err.message);
    }
  }
  return sent;
}
