import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  const enableHmr =
    process.env.ENABLE_HMR === 'true' && process.env.DISABLE_HMR !== 'true';

  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['icon.svg', 'apple-touch-icon.png'],
        manifest: {
          id: '/',
          name: 'VelaCore Retail POS & Shop Manager',
          short_name: 'VelaCore',
          description:
            'Single-shop retail POS, inventory, sales, returns, and financial management.',
          theme_color: '#1D4ED8',
          background_color: '#F8FAFC',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          navigateFallbackDenylist: [/^\/api\//],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        },
        devOptions: {
          enabled: false,
          type: 'module',
        },
      }),
      {
        name: 'disable-vite-client-websocket',
        apply: 'serve',
        enforce: 'post',
        transform(code, id) {
          if (enableHmr) return;
          const cleanId = id.split('?')[0].replace(/\\/g, '/');
          if (!cleanId.endsWith('/vite/dist/client/client.mjs')) return;
          const wsTransportBlockRe =
            /const transport = normalizeModuleRunnerTransport\(\(\(\) => \{[\s\S]*?wsTransport\.send\(data\);\s*\}\s*\};\s*\}\)\(\)\);/;
          if (!wsTransportBlockRe.test(code)) return;
          return {
            code: code
              .replace(
                wsTransportBlockRe,
                'const transport = normalizeModuleRunnerTransport({ connect() {}, disconnect() {}, send() {} });'
              )
              .replace(
                'console.debug("[vite] connecting...");',
                'console.debug("[vite] hmr disabled");'
              ),
            map: null,
          };
        },
      },
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) {
              return 'vendor-react';
            }
            if (id.includes('/firebase/') || id.includes('/@firebase/')) {
              return 'vendor-firebase';
            }
            if (id.includes('/lucide-react/')) {
              return 'vendor-icons';
            }
            return undefined;
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: enableHmr
      ? {}
      : {
          hmr: false,
          ws: false,
          watch: null,
        },
  };
});
