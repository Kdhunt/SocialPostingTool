/**
 * The hub's own built client code, joined into one script. happy-dom cannot
 * parse the minified ES modules the build ships, so esbuild rejoins the same
 * files; nothing in them is changed.
 */
import { build } from 'esbuild';
import path from 'node:path';
import { Script } from 'node:vm';
import { repoRoot, webUrl } from './env';

let compiled: Promise<Script> | undefined;

async function join(): Promise<Script> {
  const html = await (await fetch(`${webUrl}/login`)).text();
  const entry = /<script type="module" src="(\/_nuxt\/[^"]+)"/.exec(html)?.[1];
  if (!entry) throw new Error('The web app served no client script.');
  const result = await build({
    entryPoints: [path.join(repoRoot, '.vercel/output/public', entry)],
    bundle: true,
    write: false,
    format: 'iife',
    define: { 'import.meta.url': JSON.stringify(`${webUrl}${entry}`) },
    logLevel: 'error',
    loader: { '.css': 'empty' },
  });
  return new Script(result.outputFiles[0]?.text ?? '', { filename: 'hub-client.js' });
}

export function clientCode(): Promise<Script> {
  return (compiled ??= join());
}
