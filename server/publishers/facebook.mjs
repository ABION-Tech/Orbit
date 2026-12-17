// Facebook Page adapter (Graph API). Publishes TEXT posts to one Page with a Page access token.
// Adapter contract (every platform adapter follows it):
//   id, label
//   compose(data)                       -> { message }  or throws PublishError('unsupported')   (what would be sent, checked before anything is claimed)
//   verify({accountId, secret})         -> { id, name }  proves the credential works against the platform
//   publish({accountId, secret}, msg)   -> { postId }    only a platform answer that contains an id counts
//   exists({accountId, secret}, postId) -> boolean       asks the platform whether a post id is real
// Every failure is a PublishError with kind:
//   'rejected'  the platform answered and refused: the post is certainly NOT live
//   'auth'      like rejected, and the credential is bad or expired
//   'unknown'   no usable answer (timeout, network, 5xx, answer without an id): the post MAY be live, so it is never retried automatically
//   'unsupported' this adapter cannot send that post
export class PublishError extends Error {
  constructor(kind, message, extra = {}) { super(message); this.kind = kind; Object.assign(this, extra); }
}
const GRAPH = 'https://graph.facebook.com', VERSION = 'v21.0', TIMEOUT_MS = 20000;
const TEXT_FORMATS = ['Text post'];                    // image, video, carousel and story posts need media, which this adapter does not send
const clean = (s, secret) => String(s ?? '').split(secret || '\u0000').join('[hidden]').replace(/\s+/g, ' ').trim().slice(0, 200);

export function createFacebook({ fetchImpl = globalThis.fetch, base = GRAPH, version = VERSION, timeoutMs = TIMEOUT_MS } = {}) {
  async function call(path, { accountSecret, method = 'GET', form }) {
    let res;
    try {
      res = await fetchImpl(`${base}/${version}/${path}`, {
        method, signal: AbortSignal.timeout(timeoutMs),
        headers: { authorization: 'Bearer ' + accountSecret, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
        body: form ? new URLSearchParams(form).toString() : undefined,
      });
    } catch { throw new PublishError('unknown', 'Facebook did not answer in time'); }
    let json = null; try { json = await res.json(); } catch {}
    return { status: res.status, json };
  }
  const refusal = (r, secret) => {
    const e = r.json && r.json.error || {}, msg = clean(e.message, secret) || 'Facebook refused the request';
    if (r.status >= 500) return new PublishError('unknown', 'Facebook had an error (' + r.status + ')', { status: r.status });
    const auth = r.status === 401 || e.code === 190 || e.type === 'OAuthException' && /token|session|expired/i.test(String(e.message));
    return new PublishError(auth ? 'auth' : 'rejected', msg, { status: r.status });
  };
  return {
    id: 'facebook', label: 'Facebook Page',
    compose(data) {
      const d = data || {};
      if (d.fmt && !TEXT_FORMATS.includes(d.fmt)) throw new PublishError('unsupported', `ORBIT can publish text posts to Facebook only. This post's format is "${d.fmt}", which needs an image or video.`);
      const message = [d.caption, d.cta, d.tags].map(x => String(x ?? '').trim()).filter(Boolean).join('\n\n');
      if (!message) throw new PublishError('unsupported', 'The post has no text to publish');
      if (message.length > 60000) throw new PublishError('unsupported', 'The post is too long for Facebook');
      return { message };
    },
    async verify({ accountId, secret }) {
      const r = await call(encodeURIComponent(accountId) + '?fields=id,name', { accountSecret: secret });
      if (r.status !== 200) throw r.status >= 500 || !r.json ? new PublishError('unknown', 'Facebook could not be reached to check this Page') : refusal(r, secret);
      if (!r.json || String(r.json.id) !== String(accountId)) throw new PublishError('rejected', 'Facebook answered for a different Page than the one you entered');
      return { id: String(r.json.id), name: clean(r.json.name, secret) };
    },
    async publish({ accountId, secret }, msg) {
      const r = await call(encodeURIComponent(accountId) + '/feed', { accountSecret: secret, method: 'POST', form: { message: msg.message } });
      if (r.status === 200 && r.json && typeof r.json.id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(r.json.id)) return { postId: r.json.id };
      if (r.status === 200) throw new PublishError('unknown', 'Facebook accepted the request but gave no post id');     // it may be live: do not guess
      throw refusal(r, secret);
    },
    async exists({ accountId, secret }, postId) {
      if (postId.includes('_') && postId.split('_')[0] !== String(accountId)) return false;     // a post of another Page is not ours
      const r = await call(encodeURIComponent(postId) + '?fields=id', { accountSecret: secret });
      if (r.status === 200 && r.json && String(r.json.id) === postId) return true;
      if (r.status === 400 && r.json && r.json.error && [100, 803].includes(r.json.error.code)) return false;     // "object does not exist"
      throw r.status >= 500 || !r.json ? new PublishError('unknown', 'Facebook could not be reached to check that post') : refusal(r, secret);
    },
  };
}
