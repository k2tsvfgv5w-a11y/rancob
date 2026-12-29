#!/usr/bin/env node
// Tests for Rancob Web PWA manifest, Service Worker precache, and CSP safety.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');

test('manifest.webmanifest is valid JSON and all icon files exist', () => {
  const raw = readFileSync(join(site, 'manifest.webmanifest'), 'utf8');
  const manifest = JSON.parse(raw);
  assert.equal(manifest.start_url, '/app/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.theme_color, '#1f6b3a');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  for (const icon of manifest.icons) {
    assert.ok(existsSync(join(site, icon.src)), `missing icon: ${icon.src}`);
  }
});

test('sw.js precache entries all exist and cross-origin/non-GET requests are skipped', () => {
  const sw = readFileSync(join(site, 'sw.js'), 'utf8');
  const match = sw.match(/const PRECACHE = \[([\s\S]*?)\];/);
  assert.ok(match, 'PRECACHE array not found in sw.js');
  const paths = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(paths.length >= 15, 'PRECACHE should list core web assets');
  for (const rel of paths) {
    const clean = rel.replace(/^\.\//, '');
    const target = clean.endsWith('/') ? join(site, clean, 'index.html') : join(site, clean);
    assert.ok(existsSync(target), `missing precache entry: ${rel}`);
  }
  assert.match(sw, /cache\.addAll\(PRECACHE\.map\(\(url\) => new Request\(url, \{ cache: 'reload' \}\)\)\)/);
  assert.match(sw, /if \(req\.method !== 'GET'\) return;/);
  assert.match(sw, /if \(url\.origin !== self\.location\.origin\) return;/);
});

test('app/index.html wires manifest & apple-touch-icon while keeping strict CSP', () => {
  const html = readFileSync(join(site, 'app/index.html'), 'utf8');
  assert.match(html, /<link rel="manifest" href="\.\.\/manifest\.webmanifest">/);
  assert.match(html, /<link rel="apple-touch-icon" href="\.\.\/img\/apple-touch-icon\.png">/);
  assert.ok(existsSync(join(site, 'img/apple-touch-icon.png')));
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /connect-src https:\/\/wxfvupvzxiudmmeyjxqw\.supabase\.co(;|$)/);
  assert.match(csp, /form-action 'none'/);
  assert.match(html, /id="pwa-install"[^>]*\bhidden\b/);
});

test('main.js wires beforeinstallprompt and akun.css self-hosts IBM Plex fonts', () => {
  const mainJs = readFileSync(join(site, 'app/js/main.js'), 'utf8');
  assert.match(mainJs, /beforeinstallprompt/);
  assert.match(mainJs, /appinstalled/);

  const akunCss = readFileSync(join(site, 'akun/akun.css'), 'utf8');
  assert.doesNotMatch(akunCss, /https:\/\/fonts\./i);
  const urls = [...akunCss.matchAll(/url\("([^"]+\.woff2)"\)/g)].map((m) => m[1]);
  assert.equal(urls.length, 7);
  for (const rel of urls) {
    assert.ok(existsSync(join(site, 'akun', rel)), `missing font referenced by akun.css: ${rel}`);
  }
});
