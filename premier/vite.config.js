import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// Served from GitHub Pages at /Worldcup/england/ — its own scope, so the
// England service worker never collides with the World Cup app's at /Worldcup/.
const BASE = '/Worldcup/england/';

export default defineConfig({
  base: BASE,
  // Shown at the foot of the Shed, so "am I on the new version?" has an answer
  define: { __BUILT__: JSON.stringify(new Date().toISOString()) },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png'],
      manifest: {
        name: "Dan's Shed · Sweep 26/27",
        short_name: "Dan's Shed",
        description: 'Premier League + Championship sweep — conscription, orders, standings',
        theme_color: '#F4F5F7',
        background_color: '#F4F5F7',
        display: 'standalone',
        orientation: 'portrait',
        scope: BASE,
        start_url: BASE,
        icons: [
          { src: `${BASE}icon-192.png`, sizes: '192x192', type: 'image/png' },
          { src: `${BASE}icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
      workbox: {
        // A new version takes over at once instead of waiting for every tab
        // to close, which on a phone is never.
        skipWaiting: true,
        // goal alerts, and reloading open pages when a new version lands
        importScripts: ['push-sw.js', 'refresh-sw.js'],
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        globPatterns: ['**/*.{js,css,html,svg,png,ico}'],
        globIgnores: ['push-sw.js', 'refresh-sw.js'],
        navigateFallback: `${BASE}index.html`,
        // Draw night is its own page. Without this the navigation fallback can
        // hand back the app shell instead, which is not something to discover
        // with eleven people watching.
        // Matched against pathname + search, so allow for a ?v= cache-buster —
        // anchored at $ alone, draw-night.html?v=2 would fall through to the shell
        navigateFallbackDenylist: [/draw-night\.html(\?|$)/],
        // Live scores are never served from cache. The fixture list is only
        // when the network can't provide it.
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/site\.api\.espn\.com\//,
            handler: 'NetworkOnly',
          },
          {
            urlPattern: /^https:\/\/raw\.githubusercontent\.com\//,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'england-league-feed',
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 24 * 3600 },
            },
          },
        ],
      },
    }),
  ],
});
