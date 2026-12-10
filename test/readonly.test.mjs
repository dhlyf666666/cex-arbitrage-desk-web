import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(ROOT, 'desk.js'), 'utf8');

// 1. Must contain Observation Desk login screen & 10 read-only views
assert.ok(html.includes('id="auth-login-screen"'), 'Missing Observation Desk login gate');
assert.ok(html.includes('id="view-desk-overview"'), 'Missing desk-overview view');
assert.ok(html.includes('id="view-desk-fleet"'), 'Missing desk-fleet view');
assert.ok(js.includes('/api/desk/auth/login'), 'Must authenticate against standalone arb-desk-api');

// 2. Must contain complete bilingual 6-strategy production deployment specs
for (const stratKey of [
    'spatial_taker_taker',
    'spatial_maker_taker',
    'derivatives_funding_lifecycle',
    'auto_graph_triangular',
    'vip_volume_rebalance_assist',
    'dislocation_wick_sniper'
]) {
    assert.ok(js.includes(stratKey), `Missing strategy guide definition for ${stratKey}`);
}
assert.ok(js.includes('STRATEGY_DEPLOY_SPECS') && js.includes('STRATEGY_DEPLOY_SPECS_EN'), 'Missing bilingual production deployment specs');
assert.ok(js.includes('guide-specs-panel'), 'Missing strategy deployment specs panel renderer');

// 3. Must contain ZERO admin views, ZERO admin modals, ZERO mutation handlers, ZERO fake role dropdowns
const forbidden = [
    'view-adm-',
    'modal-rule',
    'modal-account',
    'modal-instance',
    'modal-user',
    'rbac-role-select',
    'X-Simulated-Role',
    'portal-switcher',
    'switchPortal',
    'injectScenario',
    'closePosition',
    'sweepDust',
    'ackAllAlerts',
    'togglePause',
    'tripCircuitBreaker',
    '/api/admin'
];
for (const item of forbidden) {
    assert.ok(!html.includes(item), `Forbidden admin/mutation artifact '${item}' found in desk-web index.html`);
    assert.ok(!js.includes(item), `Forbidden admin/mutation artifact '${item}' found in desk.js`);
}

console.log('[PASS] cex-arbitrage-desk-web strict read-only, 6-strategy deployment guides & physical isolation assertions passed.');
