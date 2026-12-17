// Integration status. A channel is "connected" ONLY when an adapter has verified a real credential against the platform.
// This public route has no workspace, so it can never say "connected": it only says whether an adapter exists.
// Whether a workspace's channel is connected is answered per workspace by GET /api/w/:id/channels (signed in).
// Adding a platform = add an adapter (see server/publishers/facebook.mjs for the contract) and register it in server/publishing.mjs.
export const CHANNELS = ['whatsapp', 'instagram', 'gmail', 'email', 'googleads', 'facebook', 'tiktok', 'linkedin', 'x', 'youtube', 'telegram'];

export function integrationStatus(adapters = []) {
  return CHANNELS.map(id => adapters.includes(id)
    ? { id, connected: false, state: 'available', note: 'Publishing adapter available. Connect your account in a signed-in workspace; it shows Connected only after the platform accepts the credential.' }
    : { id, connected: false, state: 'not_available', note: 'No integration for this channel has been built yet.' });
}
