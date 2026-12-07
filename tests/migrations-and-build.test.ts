import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();

test('Database migrations enforce RLS, immutability, search_path, and remove legacy open policies', () => {
  const progressorIdsSql = fs.readFileSync(
    path.join(root, 'supabase/migrations/progressor_ids_schema.sql'),
    'utf8'
  );
  assert.equal(/CREATE POLICY[^\n;]+USING\s*\(\s*true\s*\)/i.test(progressorIdsSql), false);

  const phase1Sql = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261129_phase1_security_hardening.sql'),
    'utf8'
  );
  for (const tbl of ['practitioners', 'parents', 'progressors', 'game_sessions', 'progressor_ids']) {
    assert.ok(phase1Sql.includes(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY`), `RLS enabled on ${tbl}`);
  }
  assert.ok(phase1Sql.includes('trg_protect_progressors_columns'));
  assert.ok(phase1Sql.includes('claim_progressor_id'));
  assert.ok(phase1Sql.includes('link_child_to_parent'));
  assert.ok(phase1Sql.includes('lookup_parent_id_by_email'));

  const phase2Sql = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261129_phase2_api_rate_limiting.sql'),
    'utf8'
  );
  assert.ok(phase2Sql.includes('ALTER TABLE public.api_rate_limits ENABLE ROW LEVEL SECURITY'));
  assert.ok(phase2Sql.includes('consume_api_rate_limit'));

  const phase3Sql = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261129_phase3_audit_and_monitoring.sql'),
    'utf8'
  );
  assert.ok(phase3Sql.includes('ALTER TABLE public.security_audit_logs ENABLE ROW LEVEL SECURITY'));
  assert.ok(phase3Sql.includes('trg_prevent_audit_log_mutation'));
  assert.ok(phase3Sql.includes('log_security_event'));
  assert.ok(phase3Sql.includes('SET search_path = public'));
});

test('vercel.json configures CSP, HSTS, frame protection, and API no-referrer headers', () => {
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  const globalHeaders = vercelCfg.headers[0].headers as Array<{ key: string; value: string }>;
  const map = Object.fromEntries(globalHeaders.map((h) => [h.key, h.value]));

  assert.equal(map['X-Frame-Options'], 'DENY');
  assert.equal(map['X-Content-Type-Options'], 'nosniff');
  assert.ok(map['Strict-Transport-Security'].includes('max-age=63072000'));
  assert.ok(map['Content-Security-Policy'].includes("script-src 'self'"));
  assert.ok(map['Content-Security-Policy'].includes("frame-ancestors 'none'"));
  assert.ok(map['Content-Security-Policy'].includes("object-src 'none'"));

  const reportOnlyCsp = map['Content-Security-Policy-Report-Only'];
  assert.ok(reportOnlyCsp, 'Candidate Report-Only CSP should be configured');
  assert.ok(reportOnlyCsp.includes("default-src 'none'"));
  assert.ok(reportOnlyCsp.includes("script-src 'self'"));
  assert.ok(!reportOnlyCsp.includes("'unsafe-inline'"));
  assert.ok(!reportOnlyCsp.includes("'unsafe-eval'"));
  assert.ok(!reportOnlyCsp.includes('report-uri'));
});

test('index.html has no inline scripts and dist build contains no sourcemaps or leaked secrets', () => {
  const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(indexHtml), false);

  const distDir = path.join(root, 'dist');
  if (fs.existsSync(distDir)) {
    const distHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(distHtml), false);

    const assetsDir = path.join(distDir, 'assets');
    const files = fs.readdirSync(assetsDir);
    assert.equal(files.some((f) => f.endsWith('.map')), false);

    for (const file of files.filter((f) => f.endsWith('.js'))) {
      const content = fs.readFileSync(path.join(assetsDir, file), 'utf8');
      assert.equal(
        /GEMINI_API_KEY|AZURE_SPEECH_KEY|UPSTASH_REDIS_REST_TOKEN|VAPID_PRIVATE_KEY|SERVICE_ROLE|AIzaSy/.test(content),
        false,
        `No secret key names or prefixes leaked in ${file}`
      );
    }
  }
});
