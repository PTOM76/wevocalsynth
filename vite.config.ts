import { rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import pkg from './package.json' with { type: 'json' }
import { APP_INFO } from './src/appInfo.ts'
import { ISOLATION_SCRIPT, pevenAddonsRoute, pevenApp, pevenIsolation, pevenManifest } from './pevenmui/src/vite.ts'

// https://vite.dev/config/
/** ネイティブ版（Tauri）のビルドか */
const NATIVE = !!process.env.TAURI_ENV_PLATFORM

export default defineConfig({
  // GitHub Pages ではリポジトリ名のサブパスで配信されるため、CI から BASE_PATH で指定する
  base: process.env.BASE_PATH ?? '/',
  // UI 部品のライブラリ（サブモジュール）はソースのまま読み込む
  resolve: {
    // サブモジュール（converter など）の node_modules の React を読むと 2 つ混ざって動かないので、Synth のものにそろえる
    dedupe: ['react', 'react-dom', '@emotion/react', '@emotion/styled', '@mui/material'],
    alias: [
      { find: /^pevenmui$/, replacement: fileURLToPath(new URL('./pevenmui/src/index.ts', import.meta.url)) },
      { find: /^pevenmui\/pwa$/, replacement: fileURLToPath(new URL('./pevenmui/src/pwa/index.ts', import.meta.url)) },
      { find: /^pevenmui\/web$/, replacement: fileURLToPath(new URL('./pevenmui/src/web/index.ts', import.meta.url)) },
      { find: /^pevenmui\/debug$/, replacement: fileURLToPath(new URL('./pevenmui/src/debug/index.ts', import.meta.url)) },
      // 音声ファイルの読み込み・書き出し（wevocal-lib の TypeScript 側）
      { find: /^wevocal-lib\/react$/, replacement: fileURLToPath(new URL('./wevocal-lib/web/src/react/index.ts', import.meta.url)) },
      { find: /^wevocal-lib$/, replacement: fileURLToPath(new URL('./wevocal-lib/web/src/index.ts', import.meta.url)) },
    ],
  },
  build: {
    rolldownOptions: {
      output: {
        // 版ごとにほとんど変わらないライブラリを別のファイルにし、更新のときにアプリの部分だけ取り直せばよいようにする
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 2 },
            { name: 'mui', test: /node_modules[\\/](@mui|@emotion|@popperjs|stylis)/, priority: 1 },
          ],
        },
      },
    },
  },
  plugins: [
    react(),
    // 版（__APP_VERSION__、__APP_COMMIT__、version.json）と、index.html の名前、言語、配信先の URL（SITE_URL で指定）。
    // version.json はオフライン用のキャッシュには入れない（globPatterns に json を含めない）ので、いつもサーバーの最新を読める
    pevenApp(APP_INFO, { version: pkg.version }),
    // ボーカル抽出と文字化を wasm のマルチスレッドで動かすため、cross-origin isolation にする（memo/wasm-threads.md）
    pevenIsolation(),
    // ネイティブ版（Tauri）は、アプリ本体を事前に保存せず、追加機能を保存先から返すためだけに Service Worker を使う
    VitePWA({
      // 新しい版は利用者が「更新」を押したときに切り替える（作業中に勝手に再読み込みしない。UpdatePrompt 参照）
      registerType: 'prompt',
      includeAssets: ['favicon.ico', 'icon.svg', 'apple-touch-icon.png'],
      manifest: {
        ...pevenManifest(APP_INFO),
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#ffffff',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
        // インストールした PWA を、プロジェクトファイル（.wvsp）を開くアプリとして OS に登録する（File Handling API。Chrome、Edge のデスクトップ版）。
        // 音声ファイル（.mp3 など）は登録しない。ブラウザの確認画面の「次のファイル形式の設定を保存」が登録した形式すべてに効き、
        // 普段の音声ファイルまでこのアプリで開くようになってしまうため。ダブルクリックで起動したファイルは launchQueue で受け取る（src/hooks/useEditor.ts）
        file_handlers: [
          {
            action: './',
            accept: { 'application/x-wevocalsynth-project': ['.wvsp'] },
          },
        ],
        // 複数のファイルを開いたときも、窓は1つで受け取る
        launch_handler: { client_mode: 'focus-existing' },
      },
      workbox: {
        // workbox ランタイムを sw.js に埋め込み、ハッシュ付きファイルを出さない
        inlineWorkboxRuntime: true,
        // ページの応答に COOP/COEP を足す（pevenIsolation）
        importScripts: [ISOLATION_SCRIPT],
        // 更新で切り替わったときに、名前の違う古い版のキャッシュを消す
        cleanupOutdatedCaches: true,
        // wasm もオフラインで使えるようにキャッシュ対象に含める。フォントは woff2 だけ（woff は woff2 に対応しないブラウザ用で、読まれない）
        globPatterns: NATIVE ? [] : ['**/*.{js,css,html,svg,png,woff2,wasm}'],
        navigateFallback: NATIVE ? null : 'index.html',
        // ネイティブ版は、初めて起動したときから追加機能を返せるよう、すぐに有効にしてページを受け持つ（事前に保存するものが無いので、更新の確認も要らない）
        skipWaiting: NATIVE,
        clientsClaim: NATIVE,
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
        // 追加機能はアプリ本体のプリキャッシュに入れず、導入した人だけ別のキャッシュに保存する（docs/EXTRACTOR.md）
        globIgnores: ['addons/**'],
        // 追加機能のページ（addons/ 以下）を開いたときにアプリ本体の index.html を返さない
        navigateFallbackDenylist: [/\/addons\//],
        // 追加機能のファイルを保存先から返す（保存先の名前は app.id から決まる。pevenmui/src/addons/store.ts）
        runtimeCaching: [pevenAddonsRoute(APP_INFO.id, 'wevocal-addons')],
      },
    }),
    // ネイティブ版は、追加機能をアプリに入れない（使うときに公開しているサイトから取る。インストーラーが大きくなるため）
    {
      name: 'native-without-addons',
      apply: 'build',
      closeBundle() {
        if (NATIVE) rmSync(fileURLToPath(new URL('./dist/addons', import.meta.url)), { recursive: true, force: true })
      },
    },
  ],
})
