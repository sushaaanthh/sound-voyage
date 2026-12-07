/**
 * Tracked & staged secret and environment-file scanner for Sound Voyage.
 * Usage:
 *   node scripts/secret-scan.mjs           # scan all tracked files (CI default)
 *   node scripts/secret-scan.mjs --staged  # scan staged git changes (pre-commit hook)
 * Never prints matched secret values; reports only file path, line number, and rule name.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const isStagedMode = process.argv.includes('--staged');

const targetRaw = execFileSync(
  'git',
  isStagedMode ? ['diff', '--cached', '--name-only', '--diff-filter=ACM'] : ['ls-files'],
  { encoding: 'utf8' }
);

const targetFiles = targetRaw
  .split(/\r?\n/)
  .map((f) => f.trim())
  .filter(Boolean);

const envFiles = targetFiles.filter((f) => {
  const base = f.split('/').pop() || '';
  return (
    (base === '.env' || base.startsWith('.env.')) &&
    base !== '.env.example' &&
    base !== '.env.local.example' &&
    base !== '.env.template'
  );
});

if (envFiles.length > 0) {
  console.error(`ERROR: ${isStagedMode ? 'Staged' : 'Tracked'} .env file(s) detected:`, envFiles.join(', '));
  process.exit(1);
}

const RULES = [
  {
    name: 'Google/Gemini API Key',
    regex: new RegExp('AIza' + 'Sy[0-9A-Za-z_-]{20,}'),
  },
  {
    name: 'OpenAI API Key',
    regex: /\bsk-(?:proj|svcacct|live|test)-[0-9A-Za-z_-]{20,}|\bsk-[0-9A-Za-z]{32,}\b/,
  },
  {
    name: 'Supabase Secret Key',
    regex: new RegExp('(?:sb_' + 'secret_|sbp_)[0-9A-Za-z_-]{16,}'),
  },
  {
    name: 'AWS Access Key ID',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  },
  {
    name: 'GitHub Token Literal',
    regex: /\b(?:gh[pousr]_[0-9A-Za-z]{20,}|github_pat_[0-9A-Za-z_]{20,})\b/,
  },
  {
    name: 'Slack Token Literal',
    regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/,
  },
  {
    name: 'Stripe Secret Key',
    regex: /\b[sr]k_live_[0-9A-Za-z]{16,}\b/,
  },
  {
    name: 'Database Connection String with Password',
    regex: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/[^\s:/"'`]+:[^\s@/"'`]+@[^\s"'`]+/i,
  },
  {
    name: 'JWT / Supabase Key Literal',
    regex: new RegExp('eyJ' + 'hbGciOi[0-9A-Za-z_-]{16,}\\.[0-9A-Za-z_-]{10,}'),
  },
  {
    name: 'Private Key Header',
    regex: new RegExp('-----BEGIN ' + '(?:EC |RSA |DSA |OPENSSH |PGP )?PRIVATE KEY-----'),
  },
  {
    name: 'Hardcoded Server Credential Assignment',
    regex:
      /\b(?:SUPABASE_SERVICE_ROLE_KEY|AZURE_SPEECH_KEY|VAPID_PRIVATE_KEY|GEMINI_API_KEY|UPSTASH_REDIS_REST_TOKEN|DB_PASSWORD|PRIVATE_KEY|API_SECRET)\s*[:=]\s*(?:"(?![."<$\s*]*")(?!your[_-]|example|placeholder|changeme|test-|mock-)[A-Za-z0-9+/=_-]{12,}"|'(?![.'<$\s*]*')(?!your[_-]|example|placeholder|changeme|test-|mock-)[A-Za-z0-9+/=_-]{12,}'|(?![.$\s<{"'])(?!your[_-]|example|placeholder|changeme|test-|mock-)[A-Za-z0-9+/=_-]{16,})/i,
  },
];

const EXCLUDED_EXACT = new Set(['.env.example', 'scripts/secret-scan.mjs']);
const BINARY_EXT_RE = /\.(png|jpg|jpeg|webp|woff2|woff|ttf|otf|ico|pdf|zip|mp3|wav|ogg)$/i;
const FINDINGS = [];

function readTargetFile(file) {
  if (isStagedMode) {
    return execFileSync('git', ['show', `:${file}`], { encoding: 'utf8' });
  }
  return fs.readFileSync(file, 'utf8');
}

for (const file of targetFiles) {
  if (EXCLUDED_EXACT.has(file) || file.startsWith('tests/')) continue;
  if (BINARY_EXT_RE.test(file)) continue;

  let content;
  try {
    content = readTargetFile(file);
  } catch {
    continue;
  }

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const rule of RULES) {
      if (rule.regex.test(line)) {
        FINDINGS.push(`${file}:${i + 1} [${rule.name}]`);
      }
    }
  }
}

if (FINDINGS.length > 0) {
  console.error('ERROR: Potential hardcoded secret(s) detected:');
  for (const finding of FINDINGS) {
    console.error(`  - ${finding}`);
  }
  process.exit(1);
}

console.log(
  `Secret scan passed (${targetFiles.length} ${isStagedMode ? 'staged' : 'tracked'} files checked, 0 leaked secrets, 0 ${isStagedMode ? 'staged' : 'tracked'} .env files).`
);
