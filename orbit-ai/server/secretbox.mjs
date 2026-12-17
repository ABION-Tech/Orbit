// Seals platform credentials before they are stored. AES-256-GCM with a key that exists only in the server's
// environment (CHANNEL_SECRET_KEY: 32 random bytes, base64 or 64 hex characters). Each value is bound to its
// workspace and platform, so a sealed value copied to another row cannot be opened there.
// Generate a key:  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
import crypto from 'node:crypto';

export function parseKey(raw) {
  const s = String(raw || '').trim(); if (!s) return null;
  const k = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, 'hex') : Buffer.from(s, 'base64');
  return k.length === 32 ? k : null;
}

export function createBox(raw = process.env.CHANNEL_SECRET_KEY) {
  const key = parseKey(raw);
  const need = () => { if (!key) throw Object.assign(new Error('Channel storage is not set up on this server (CHANNEL_SECRET_KEY)'), { status: 503 }); };
  return {
    configured: !!key,
    seal(plain, aad) {
      need(); const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv); c.setAAD(Buffer.from(String(aad)));
      const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
      return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
    },
    open(sealed, aad) {
      need(); const [v, iv, tag, ct] = String(sealed).split('.');
      if (v !== 'v1' || !iv || !tag || !ct) throw Object.assign(new Error('Stored credential is unreadable'), { status: 500 });
      try {
        const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url')); d.setAAD(Buffer.from(String(aad))); d.setAuthTag(Buffer.from(tag, 'base64url'));
        return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
      } catch { throw Object.assign(new Error('Stored credential cannot be opened. Reconnect the channel.'), { status: 409 }); }   // wrong key, or tampered, or moved row
    },
  };
}
