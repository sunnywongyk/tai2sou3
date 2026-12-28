import { defineConfig, type Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function tai2sou3SwPrecachePlugin(): Plugin {
  return {
    name: 'tai2sou3-sw-precache',
    apply: 'build',
    closeBundle() {
      const distDir = path.resolve(process.cwd(), 'dist');
      const swPath = path.join(distDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const precache: string[] = [
        './',
        './index.html',
        './manifest.webmanifest',
        './privacy.html',
        './support.html',
        './rules/hk_catalog_v1.json',
        './icons/icon-180.png',
        './icons/icon-192.png',
        './icons/icon-512.png',
        './icons/icon-maskable-512.png',
        './icons/icon-192.svg',
      ];
      const assetsDir = path.join(distDir, 'assets');
      if (fs.existsSync(assetsDir)) {
        for (const f of fs.readdirSync(assetsDir)) {
          if (/\.(js|css|woff2?)$/i.test(f)) {
            precache.push(`./assets/${f}`);
          }
        }
      }
      const hasher = crypto.createHash('sha256').update(precache.join('|'));
      for (const rel of ['./manifest.webmanifest', './icons/icon-192.png', './rules/hk_catalog_v1.json']) {
        const fp = path.join(distDir, rel.replace(/^\.\//, ''));
        if (fs.existsSync(fp)) hasher.update(fs.readFileSync(fp));
      }
      const hash = hasher.digest('hex').slice(0, 10);
      const version = `lookup-tai2sou3-v5.7.0-${hash}`;

      const raw = fs.readFileSync(swPath, 'utf8');
      const updated = raw
        .replace('__TAI2SOU3_BUILD_VERSION__', version)
        .replace('__TAI2SOU3_PRECACHE_LIST__', JSON.stringify(precache, null, 2));
      fs.writeFileSync(swPath, updated, 'utf8');
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [tai2sou3SwPrecachePlugin()],
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2022',
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
