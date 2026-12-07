import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = process.cwd();
const srcDir = path.join(rootDir, 'src');

function tryResolveBase(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.mjs`,
    `${basePath}.json`,
    path.join(basePath, 'index.ts'),
  ];
  if (basePath.endsWith('.js')) {
    const stem = basePath.slice(0, -3);
    candidates.push(`${stem}.ts`, `${stem}.tsx`);
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      const resolvedUrl = pathToFileURL(candidate).href;
      if (candidate.endsWith('.json')) {
        return { url: resolvedUrl, shortCircuit: true, format: 'json' };
      }
      return { url: resolvedUrl, shortCircuit: true };
    }
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('@/')) {
    const resolved = tryResolveBase(path.join(srcDir, specifier.slice(2)));
    if (resolved) return resolved;
  }

  if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
    const parentDir = path.dirname(fileURLToPath(context.parentURL));
    if (parentDir.startsWith(rootDir) && !parentDir.includes('node_modules')) {
      const resolved = tryResolveBase(path.resolve(parentDir, specifier));
      if (resolved) return resolved;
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
