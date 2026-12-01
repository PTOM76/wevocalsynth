// 起動（設定の Provider と App。メモリが足りないときの抽出から戻ったとき、ウィンドウの数が上限のときは、その画面）
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/roboto/400.css'
import '@fontsource/roboto/500.css'
import '@fontsource/roboto/700.css'
import { AddonsContext, PevenProvider, setupNativeWindow, preventPageZoom } from 'pevenmui'
import { createPackageStore, packageFolderOf } from 'pevenmui/web'
import App from './App.tsx'
import CleanExtractScreen from './components/CleanExtractScreen'
import { checkCleanBoot, pendingCleanJob } from './project/cleanExtract'
import { clearOffloaded } from './audio/originalStore'
import { loadInstalledPlugins, setPeaksOnBuild, setPluginStore } from 'wevocal-lib'
import { markActivity } from './debug/debugStats'
import { app } from './appConfig'
import { SettingsProvider, loadSettings } from './settings/settings'
import { acquireSlot } from './project/windowSlot'
import WindowLimitScreen from './components/WindowLimitScreen'
import { addonsContext } from './addons/addons'

// ネイティブ版（Tauri）は、WebView2 の既定の右クリックのメニュー（戻る、再読み込み、検証）を出さない。文字の入力欄ではコピーや貼り付けのために残す
// ネイティブ版の窓（タイトルバーの配色、F11 の全画面）
setupNativeWindow()
if ('__TAURI_INTERNALS__' in window) {
  window.addEventListener('contextmenu', (e) => {
    const el = e.target as HTMLElement | null
    if (!el?.closest('input, textarea, [contenteditable="true"]')) e.preventDefault()
  })
  // 再読み込み（F5、Ctrl+R）で作業中の状態が消えないよう止める
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r')) e.preventDefault()
    },
    true,
  )
}

preventPageZoom()
// 導入したプラグインの置き場（Cache Storage と、追加機能と共用する保存先のフォルダー）を決めて、読む（FX の列が使う）
setPluginStore(createPackageStore({ cache: 'wevocal-plugins', folder: packageFolderOf(addonsContext.addons.folder, 'plugin.') }))
void loadInstalledPlugins()
// 波形の表を作ったことを、画面が止まったときの原因探しに残す
setPeaksOnBuild(() => markActivity('peaks build'))

/** 最初に、このウィンドウの枠を取る（保存先のキーが決まる。project/windowSlot.ts）。上限で、超えて開く設定でなければ作業を開かない */
async function boot() {
  const settings = loadSettings()
  const slot = await acquireSlot(settings.maxWindows)
  if (slot === null && !settings.extraWindows) return { job: null, limit: true }
  // メモリが足りないときの抽出が予約されていれば、作業を開く前にそれだけを行う（project/cleanExtract.ts）
  // 前回退避した原音の残り（閉じたときに置いたままのもの）も、ここで消す
  const [job] = await Promise.all([pendingCleanJob(), checkCleanBoot(), clearOffloaded()])
  return { job, limit: false }
}

void boot().then(({ job, limit }) =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <PevenProvider app={app}>
        {limit ? (
          <WindowLimitScreen />
        ) : job ? (
          <CleanExtractScreen job={job} />
        ) : (
          <AddonsContext.Provider value={addonsContext}>
            <SettingsProvider>
              <App />
            </SettingsProvider>
          </AddonsContext.Provider>
        )}
      </PevenProvider>
    </StrictMode>,
  ),
)
