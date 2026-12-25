import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
// 版本号（git 标签）和更新日志（标签附注），见 scripts/release-info.mjs
import { releaseInfo } from './scripts/release-info.mjs';

const require = createRequire(import.meta.url);
const flagIconsDir = path.join(path.dirname(require.resolve('flag-icons/package.json')), 'flags', '4x3');

function flagIconsPlugin(): Plugin {
  return {
    name: 'damail-flag-icons',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const urlPath = (req.url ?? '').split('?')[0];
        const m = /^\/flags\/([a-z]{2})\.svg$/.exec(urlPath);
        if (!m || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
        const file = path.join(flagIconsDir, `${m[1]}.svg`);
        if (!existsSync(file)) return next();
        res.setHeader('Content-Type', 'image/svg+xml');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        if (req.method === 'HEAD') return res.end();
        createReadStream(file).pipe(res);
      });
    },
    writeBundle(options) {
      const outDir = path.resolve(options.dir ?? 'dist', 'flags');
      mkdirSync(outDir, { recursive: true });
      for (const name of readdirSync(flagIconsDir)) {
        if (/^[a-z]{2}\.svg$/.test(name)) {
          copyFileSync(path.join(flagIconsDir, name), path.join(outDir, name));
        }
      }
    },
  };
}

const release = releaseInfo();

export default defineConfig({
  plugins: [react(), flagIconsPlugin()],
  define: { __APP_RELEASE__: JSON.stringify(release) },
  build: {
    rolldownOptions: {
      output: {
        // 首屏用到的第三方库合成两个长期缓存的分包；只被按需页面用到的依旧随页面拆分（'$initial' 只匹配首屏静态依赖）
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|react-router|scheduler)[\\/]/, tags: ['$initial'], priority: 2 },
            { name: 'vendor', test: /node_modules[\\/]/, tags: ['$initial'], priority: 1 },
          ],
        },
      },
    },
  },
  server: {
    port: Number(process.env.PORT ?? 5180),
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/mcp': { target: 'http://127.0.0.1:8787', changeOrigin: false },
    },
  },
});
