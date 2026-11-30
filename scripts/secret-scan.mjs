/**
 * Tracked-file secret and environment-file scanner for Sound Voyage CI.
 * Never prints matched secret values; reports only file path, line number, and rule name.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const trackedRaw = execFileSync('git', ['ls-files'], { encoding: 'utf8' });
const trackedFiles = trackedRaw
  .split(/\r?\n/)
  .map((f) => f.trim())
  .filter(Boolean);

const envFiles = trackedFiles.filter((f) => {
  const base = f.split('/').pop() || '';
  return (base === '.env' || base.startsWith('.env.')) && base !== '.env.example';
});

if (envFiles.length > 0) {
  console.error('ERROR: Tracked .env file(s) detected:', envFiles.join(', '));
  process.exit(1);
}

const RULES = [
  {
    name: 'Google/Gemini API Key',
    regex: new RegExp('AIza' + 'Sy[0-9A-Za-z_-]{20,}'),
  },
  {
    name: 'Supabase Secret Key',
    regex: new RegExp('sb_' + 'secret_[0-9A-Za-z_-]{16,}'),
  },
  {
    name: 'JWT / Supabase Key Literal',
    regex: new RegExp('eyJ' + 'hbGciOi[0-9A-Za-z_-]{16,}\\.[0-9A-Za-z_-]{10,}'),
  },
  {
    name: 'Private Key Header',
    regex: new RegExp('-----BEGIN ' + '(?:EC |RSA |OPENSSH )?PRIVATE KEY-----'),
  },
  {
    name: 'Hardcoded Server Credential Assignment',
    regex:
      /\b(?:SUPABASE_SERVICE_ROLE_KEY|AZURE_SPEECH_KEY|VAPID_PRIVATE_KEY|GEMINI_API_KEY)\s*=\s*(?:"(?![."<$\s]*")[^"\r\n]{8,}"|'(?![.'<$\s]*')[^'\r\n]{8,}'|(?![.$\s<{"'])[^\s\r\n#]{8,})/,
  },
];

const EXCLUDED_EXACT = new Set(['.env.example', 'scripts/secret-scan.mjs']);
const FINDINGS = [];

for (const file of trackedFiles) {
  if (EXCLUDED_EXACT.has(file) || file.startsWith('tests/')) continue;
  if (/\.(png|jpg|jpeg|webp|woff2|ttf|ico|pdf|zip)$/i.test(file)) continue;

  let content;
  try {
    content = fs.readFileSync(file, 'utf8');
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

console.log(`Secret scan passed (${trackedFiles.length} tracked files checked, 0 leaked secrets, 0 tracked .env files).`);
