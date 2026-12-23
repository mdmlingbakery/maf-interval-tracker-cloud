// Offline test for "row written, alert failed" (22 Dec 2026). Runs the real tracker.js / run-rungs.sh as child
// processes with every network call faked, so the live sheet and the Telegram group are never touched.
// Run: node test-alert-resend.js
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const STATE = process.env.FAKE_STATE;

if (STATE && require.main !== module) { // ---- preloaded into the child: fake fetch + fixed clock ----
  const RealDate = Date, FIXED = RealDate.parse('2026-12-22T12:01:00Z'); // 20:01 SGT
  global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [FIXED])); } static now() { return FIXED; } };
  const load = () => JSON.parse(fs.readFileSync(STATE, 'utf8')), save = (s) => fs.writeFileSync(STATE, JSON.stringify(s));
  const res = (j, status = 200) => ({ status, text: async () => JSON.stringify(j) });
  const down = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); };
  global.fetch = async (url, opts = {}) => {
    const s = load(), u = new URL(url), p = decodeURIComponent(u.pathname);
    if (u.host === 'graph.facebook.com') { s.pulls++; save(s); return res({ data: p.endsWith('insights') ? [{ campaign_name: 'CNY27 t-Purchase', spend: '200' }] : [] }); }
    if (u.host === 'mdmlingbakery.com') return res({ totals: { total_sales: 900, orders_count: 9 } });
    if (u.host === 'api.telegram.org') {
      if (p.endsWith('sendPhoto')) return res({ ok: true });
      s.tries++; const fail = s.tgDown > 0; if (fail) s.tgDown--; else s.sent.push(JSON.parse(opts.body).text);
      save(s); return fail ? down() : res({ ok: true });
    }
    if (u.host !== 'sheets.googleapis.com') return res({}, 404);
    if (p.endsWith('developerMetadata:search')) return res({ matchedDeveloperMetadata: s.stamp ? [{ developerMetadata: { metadataId: 5, metadataValue: s.stamp, location: { sheetId: 198369866 } } }] : [] });
    if (p.endsWith('values:batchUpdate')) {
      for (const d of JSON.parse(opts.body).data) { const m = /!I(\d+):K/.exec(d.range); if (m) { s.rows[m[1]] = d.values[0]; s.fills++; } }
      save(s); return res({});
    }
    if (p.endsWith(':clear')) { s.clears++; save(s); return res({}); }
    if (p.endsWith(':batchUpdate')) { const q = JSON.parse(opts.body).requests[0]; s.stamp = (q.updateDeveloperMetadata || q.createDeveloperMetadata).developerMetadata.metadataValue; save(s); return res({}); }
    const range = p.split('!').pop(), I = (r) => (s.rows[r] || [])[0];
    if (p.includes('27 discount')) return res({ values: [['round', 'end'], ['R3', '22 Dec']] });
    if (range === 'A1:A80') return res({ values: [['time'], ['1745'], ['2000'], [], ['total amount budgeted']] });
    if (range === 'A2:A4') return res({ values: [['1745'], ['2000']] });
    if (range === 'I2:I4') return res({ values: [2, 3, 4].map((r) => (I(r) == null ? [] : [I(r)])) });
    if (/^I\d$/.test(range)) return res({ values: I(range[1]) == null ? [] : [[I(range[1])]] });
    if (range === 'A1:M4') return res({ values: [[], ...[2, 3].map((r) => ['', '', '', '', '', '', '', '', ...(s.rows[r] || [])])] });
    return res({ values: [] });
  };
} else {
  let bad = 0;
  const check = (label, ok, extra) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); if (!ok) { bad++; console.log(extra); } };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alert-resend-')), file = path.join(dir, 's.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const start = (o) => fs.writeFileSync(file, JSON.stringify({ rows: { 2: [100, 500, 5] }, stamp: '{"d":"2026-12-22","slot":"1745"}', tgDown: 0, tries: 0, pulls: 0, fills: 0, clears: 0, sent: [], ...o }));
  const env = { PATH: process.env.PATH, HOME: dir, NODE_OPTIONS: `--require ${JSON.stringify(__filename)}`, FAKE_STATE: file, SEASON: 'CNY27', BRAND: 'MLB',
    GOOGLE_ACCESS_TOKEN: 'x', TELEGRAM_BOT_TOKEN: 'SECRETTOKEN', TELEGRAM_CHAT_ID: '1', RETRY_DELAYS_MS: '1,1' };
  const run = (...a) => { const r = spawnSync(process.execPath, [path.join(__dirname, 'tracker.js'), '--skip-if-filled', '--target=2000', ...(a.length ? a : ['--apply'])], { env, encoding: 'utf8' }); return { rc: r.status, out: r.stdout + r.stderr }; };
  const alertOf = () => JSON.parse(read().stamp).alert;
  let r, s;

  start(); r = run(); s = read();
  check('normal run: fills once, sends once, exit 0', r.rc === 0 && s.fills === 1 && s.sent.length === 1 && alertOf() === undefined, r.out);
  const normal = s.sent[0];
  r = run(); s = read();
  check('normal backup: silent, no second message', r.rc === 0 && s.fills === 1 && s.sent.length === 1, r.out);

  start({ tgDown: 3 }); r = run(); s = read();
  check('send fails: row written, exit 75, marked failed', r.rc === 75 && s.fills === 1 && s.sent.length === 0 && alertOf() === 'failed', r.out);
  check('log names the host and never the token', r.out.includes('api.telegram.org') && !r.out.includes('SECRETTOKEN'), r.out);
  const pulls = s.pulls;
  r = run('--dry'); s = read();
  check('dry run never sends the owed alert', r.rc === 0 && s.sent.length === 0 && alertOf() === 'failed', r.out);
  r = run(); s = read();
  check('backup sends the owed alert without refilling', r.rc === 0 && s.sent.length === 1 && s.fills === 1 && s.clears === 0 && s.pulls === pulls && alertOf() === 'sent', r.out);
  check('owed alert has the same text as a normal one', s.sent[0] === normal, s.sent[0]);
  r = run(); s = read();
  check('second backup stays silent', r.rc === 0 && s.sent.length === 1, r.out);

  start({ tgDown: 6 }); run(); r = run(); s = read();
  check('resend fails too: exit 75, still owed', r.rc === 75 && s.sent.length === 0 && alertOf() === 'failed', r.out);
  start({ rows: { 2: [100, 500, 5], 3: [200, 900, 9] }, stamp: '{"d":"2026-12-22","slot":"2000","alert":"resending"}' }); r = run(); s = read();
  check('another run is already resending: silent', r.rc === 0 && s.sent.length === 0, r.out);
  start({ rows: { 3: [200, 900, 9] }, stamp: '{"d":"2026-12-21","slot":"2000","alert":"failed"}' }); r = run(); s = read();
  check("yesterday's failed alert: normal fresh fill", r.rc === 0 && s.fills === 1 && s.sent.length === 1, r.out);

  // The real relay script, with sleep/date stubbed.
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'date'), '#!/bin/sh\necho 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const relay = () => { const x = spawnSync('bash', [path.join(__dirname, '.github/run-rungs.sh')], { cwd: __dirname, encoding: 'utf8', env: { ...env, PATH: `${bin}:${path.dirname(process.execPath)}:${env.PATH}`, SLOTS: '2000', START_AT: '17:40', APPLY: 'true', MLB_META_ACCESS_TOKEN: 'x', MLB_WC_CONSUMER_KEY: 'x', MLB_WC_CONSUMER_SECRET: 'x', LLV_META_ACCESS_TOKEN: 'x', LLV_WC_CONSUMER_KEY: 'x', LLV_WC_CONSUMER_SECRET: 'x' } }); return x.stdout + x.stderr; };
  start({ tgDown: 3 }); let out = relay(); s = read();
  check('relay: recovers by itself, one message for MLB', out.includes('CNY27 MLB 2000 exit=0') && s.sent.filter((t) => t.includes('MLB')).length === 1, out);
  start({ tgDown: 6 }); out = relay();
  check('relay: still red when the retry fails as well', out.includes('CNY27 MLB 2000 exit=75') && out.includes('roll-up exit 1'), out);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(bad ? `${bad} FAILED` : 'ALL PASS'); process.exit(bad ? 1 : 0);
}
