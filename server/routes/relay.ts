// Routes extracted from server/index.ts — verbatim move, no functional change.
import { state } from '../state.js';
import type { RouteDeps } from '../index.js';

export function registerRelayRoutes(d: RouteDeps): void {
const { app, relayConfig, requirePin } = d;

app.get('/api/relay', (_req, res) => {
  res.json(state.relayHost?.status() ?? {
    enabled: relayConfig.enabled, status: 'idle', code: null, joinUrl: null,
    expiresAt: null, url: relayConfig.url, hostName: relayConfig.hostName, players: 0,
  });
});
app.post('/api/relay/test', requirePin, async (_req, res) => {
  res.json(await (state.relayHost?.test() ?? Promise.resolve({ ok: false, detail: 'relay disabled' })));
});

}
