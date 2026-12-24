import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'path';
import {defineConfig} from 'vite';

const frontendRoot = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(frontendRoot, '..');
const packagedVersion = (() => {
  try {
    return readFileSync(path.join(projectRoot, 'build-version.txt'), 'utf8').trim();
  } catch {
    return '';
  }
})();
const supportRoot = path.resolve(process.env.SMPMT_SUPPORT_ROOT || path.join(projectRoot, 'Support'));
const frontendDist = path.resolve(process.env.SMPMT_FRONTEND_DIST || path.join(supportRoot, 'Runtime', 'frontend-dist'));
const gitValue = (args: string[]) => {
  try {
    return execFileSync('git', args, {
      cwd: projectRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
};
const appVersion = gitValue(['describe', '--tags', '--abbrev=0']) || packagedVersion || 'A-dev';
const appBuild = `${gitValue(['rev-parse', '--short', 'HEAD']) || 'unknown'}${gitValue(['status', '--porcelain', '--untracked-files=no']) ? '-dirty' : ''}`;
const buildVersion = process.env.SMPMT_VERSION || appVersion;
const buildId = process.env.SMPMT_BUILD || appBuild;

export default defineConfig(() => {
  return {
    define: {
      __APP_VERSION__: JSON.stringify(buildVersion),
      __APP_BUILD__: JSON.stringify(buildId),
    },
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.join(frontendRoot, 'src'),
      },
    },
    build: {
      outDir: frontendDist,
      emptyOutDir: true,
      target: 'es2022',
      cssMinify: true,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/react') || id.includes('node_modules/react-dom')) {
              return 'vendor-react';
            }
            if (id.includes('node_modules/lucide-react')) {
              return 'vendor-icons';
            }
          },
        },
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      proxy: {
        '/api': {
          target: process.env.DJANGO_API_ORIGIN || 'http://127.0.0.1:1028',
          changeOrigin: true,
        },
      },
    },
  };
});

