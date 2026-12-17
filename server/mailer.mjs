// Sends the invite email through Resend (https://resend.com). No dependency: one HTTPS call.
// Needs RESEND_API_KEY, MAIL_FROM (an address on a domain verified in Resend, e.g. "ORBIT <invites@yourdomain.com>")
// and APP_URL (the public address of this app, used to build the link; the request's Host header is never trusted).
// Without all three, mail is "not configured" and the invite link is shown on screen instead.
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const ROLE_NAMES = { admin: 'an administrator', editor: 'a team member', viewer: 'a viewer' };

export function inviteMessage({ workspace, inviter, role, url }) {
  const who = inviter ? `${inviter} has` : 'You have been', line = `${who} invited you to join ${workspace} on ORBIT as ${ROLE_NAMES[role] || role}.`.replace('You have been invited you', 'You have been invited');
  const text = `${line}\n\nOpen this link and sign in with this email address to join:\n${url}\n\nThe link works once and expires in 7 days. If you were not expecting this, ignore this email.`;
  const html = `<p>${esc(line)}</p><p><a href="${esc(url)}">Join ${esc(workspace)} on ORBIT</a></p><p style="color:#666">Sign in with this email address. The link works once and expires in 7 days. If you were not expecting this, ignore this email.</p>`;
  return { subject: `You are invited to ${workspace} on ORBIT`, text, html };
}

export function createMailer({ apiKey = process.env.RESEND_API_KEY, from = process.env.MAIL_FROM, appUrl = process.env.APP_URL, fetchImpl = globalThis.fetch } = {}) {
  const base = String(appUrl || '').replace(/\/+$/, '');
  const ok = !!(apiKey && from && /^https?:\/\//.test(base));
  return {
    configured: ok, appUrl: base,
    async send({ to, subject, text, html }) {
      if (!ok) throw Object.assign(new Error('Mail is not configured'), { code: 'MAIL_OFF' });
      const r = await fetchImpl('https://api.resend.com/emails', { method: 'POST', signal: AbortSignal.timeout(8000), headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' }, body: JSON.stringify({ from, to: [to], subject, text, html }) });
      if (!r.ok) throw Object.assign(new Error('Mail provider refused the message (' + r.status + ')'), { code: 'MAIL_FAIL' });   // never include the key or the reply body
      return true;
    },
  };
}
