import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const rootDir = process.cwd();
const srcDir = path.join(rootDir, 'src');

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('@/')) {
    const rel = specifier.slice(2);
    const candidates = [
      path.join(srcDir, rel),
      path.join(srcDir, `${rel}.ts`),
      path.join(srcDir, `${rel}.tsx`),
      path.join(srcDir, `${rel}.json`),
      path.join(srcDir, rel, 'index.ts'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const resolvedUrl = pathToFileURL(candidate).href;
        if (candidate.endsWith('.json')) {
          return { url: resolvedUrl, shortCircuit: true, format: 'json' };
        }
        return { url: resolvedUrl, shortCircuit: true };
      }
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (result.source && (url.endsWith('.ts') || url.endsWith('.tsx'))) {
    const sourceText =
      typeof result.source === 'string'
        ? result.source
        : Buffer.from(result.source).toString('utf8');

    if (sourceText.includes('import.meta.env')) {
      const patched = sourceText.replaceAll(
        'import.meta.env',
        '(globalThis.__TEST_ENV__ ?? process.env)'
      );
      return { ...result, source: patched };
    }
  }
  return result;
}
