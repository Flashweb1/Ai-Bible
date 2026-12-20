import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { rmSync, readdirSync, writeFileSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'

// Safety net: copyrighted translations must never end up in a deploy.
const RESTRICTED = ['niv', 'nkjv', 'nlt', 'net', 'amp', 'msg', 'esv', 'nasb'];
const stripRestrictedBibles = () => ({
  name: 'strip-restricted-bibles',
  apply: 'build',
  closeBundle() {
    for (const t of RESTRICTED) rmSync(`./dist/bibles/${t}`, { recursive: true, force: true });
  },
});

// Lists every built file so the service worker can precache the whole app shell
// on install (hashed JS/CSS would otherwise only be cached after a second visit).
const emitAssetManifest = () => ({
  name: 'emit-asset-manifest',
  apply: 'build',
  closeBundle() {
    if (!existsSync('./dist/assets')) return; // build failed earlier
    const walk = (dir) => readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
    const files = walk('./dist/assets').map((p) => '/' + p.replace(/\\/g, '/').replace(/^(\.\/)?dist\//, ''));
    writeFileSync('./dist/asset-manifest.json', JSON.stringify(files));
  },
});

export default defineConfig({
  plugins: [react(), stripRestrictedBibles(), emitAssetManifest()],
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-dom/client', 'firebase/auth', 'firebase/firestore', 'firebase/app'],
  },
  build: {
    outDir: './dist',
    emptyOutDir: true,
    minify: 'terser',
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            // Keep every chunk well under 1 MB: esbuild spills larger inputs to a temp
            // file, which fails on Windows machines with aggressive file scanners.
            if (id.includes('@firebase/firestore') || id.includes('firebase/firestore')) return 'firebase-firestore';
            if (id.includes('@firebase/auth') || id.includes('firebase/auth')) return 'firebase-auth';
            if (id.includes('firebase')) return 'firebase-core';
            if (id.includes('react')) return 'react-vendor';
            return 'vendor';
          }
        }
      }
    }
  },
  server: {
    port: 5173,
    open: true,
    hmr: { overlay: false },
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        secure: false,
      },
    },
  },
})
