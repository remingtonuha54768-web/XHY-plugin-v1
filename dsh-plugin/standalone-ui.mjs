#!/usr/bin/env node
// Optional standalone loopback-only preview server for the XHY Task Console UI.
// Reuses the exact same `http-api.mjs` & `client.js` bundle used inside DeepSeek Harness (`dsh web`).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApiHandler, createSseHub } from './src/http-api.mjs';
import { XhyTaskStore } from './src/task-store.mjs';
import { XhyBatchStore } from './src/batch-store.mjs';
import { REPO_ROOT } from './src/runtime.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.XHY_UI_PORT || 18910);

const HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>协会易（XHY）原生域插件任务控制台</title>
  <style>
    :root { color-scheme: light dark; }
    body { margin: 0; background: #f8fafc; color: #0f172a; }
    @media (prefers-color-scheme: dark) {
      body { background: #0b1120; color: #e2e8f0; --dsh-surface: rgba(255,255,255,0.04); --dsh-border: rgba(255,255,255,0.14); }
    }
  </style>
  <script crossorigin src="https://unpkg.com/react@18/umd/react.production.min.js"></script>
  <script crossorigin src="https://unpkg.com/react-dom@18/umd/react-dom.production.min.js"></script>
</head>
<body>
  <div id="root"></div>
  <script>
    window.__ModuleLoader__ = {
      load(def) {
        if (!window.React || !window.ReactDOM) return;
        const mod = def.factory(name => {
          if (name === 'react') return window.React;
          if (name === 'react-dom') return window.ReactDOM;
          throw new Error('Unknown module: ' + name);
        });
        window.__XHY_CLIENT__ = mod;
      }
    };
  </script>
  <script src="/client.js"></script>
  <script>
    if (!window.React || !window.ReactDOM || !window.__XHY_CLIENT__) {
      document.getElementById('root').innerHTML =
        '<div style="padding:24px;font-family:sans-serif">未能加载 React 运行时（离线环境建议直接在 DeepSeek Harness Web 端加载本插件，或使用 /api/xhy-admin JSON API）。</div>';
    } else {
      let pageFactory = null;
      const fakeCtx = {
        slots: {
          inject(_name, fn) { fn(); },
          register(meta, comp) {
            if (meta.name === 'settings.section' && meta.id === 'xhy-admin') pageFactory = comp;
            return () => {};
          }
        }
      };
      window.__XHY_CLIENT__.apply(fakeCtx);
      const root = window.ReactDOM.createRoot(document.getElementById('root'));
      root.render(pageFactory({}));
    }
  </script>
</body>
</html>`;

export function createStandaloneServer(options = {}) {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const sseHub = createSseHub();
  const taskStore = new XhyTaskStore({
    repoRoot,
    dataDir: options.dataDir,
    onChange: ev => sseHub.broadcast(ev),
  });
  const batchStore = new XhyBatchStore({ taskStore, repoRoot, onChange: ev => sseHub.broadcast(ev) });
  const apiHandler = createApiHandler({ taskStore, batchStore, sseHub, repoRoot });
  const clientSource = fs.readFileSync(path.join(THIS_DIR, 'client.js'), 'utf8');

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/xhy-admin')) {
      void apiHandler(req, res);
      return;
    }
    if (url.pathname === '/client.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(clientSource);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HTML);
  });

  return {
    server,
    sseHub,
    taskStore,
    close() {
      batchStore.close();
      sseHub.close();
      return new Promise(resolve => server.close(() => resolve()));
    },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const app = createStandaloneServer();
  app.server.listen(PORT, '127.0.0.1', () => {
    console.log(`XHY Task Console standalone preview listening on http://127.0.0.1:${PORT}`);
  });
  const shutdown = () => { void app.close().then(() => process.exit(0)); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
