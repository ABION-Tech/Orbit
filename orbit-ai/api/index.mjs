// Vercel entry point: every request (dashboard and API) is handled by the same server code used locally.
import { createApp } from '../server.mjs';
const handler = createApp().server.listeners('request')[0];
export default (req, res) => handler(req, res);
