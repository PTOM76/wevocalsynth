// プロジェクトの保存と、音声の書き出し
import { finishClip, type FinishOptions } from '../audio/finish'
import type { Clip, Range } from '../audio/types'
import { renderEffects } from '../effects'
import { sliceRanges } from '../audio/multiRange'
import { mixClips } from '../audio/mix'
import { isAudible } from '../audio/tracks'
import { EXPORT_EXT, EXPORT_MIME, exportAudio } from 'wevocal-lib'
import { folderFileTarget, overwriteTarget, pickSaveTarget } from 'pevenmui/web'
import { restoreClip } from '../audio/originalStore'
import { PROJECT_EXT, saveProject } from '../project/projectFile'
import type { ExportSettings } from '../components/ExportDialog'
import type { EditParams } from '../components/EditPanel'
import type { Document } from './useDocument'
import type { useTask } from './useTask'
import { t } from '../i18n/i18n'
import { nativePathOf } from 'pevenmui'

interface Deps {
  /** 開いている文書（名前、トラック、保存先、未保存の印） */
  doc: Document
  params: EditParams
  selections: Range[]
  task: ReturnType<typeof useTask>
  /** 知らせる。path は書き出したファイルの場所（ネイティブ版。通知に「場所を開く」を付ける） */
  notify: (message: string, path?: string) => void
  /** 書き出し終わったらダイアログを閉じる */
  closeExport: () => void
  /** 音声の書き出しは、書き出しダイアログの保存先フォルダーとファイル名へ保存する（フォルダーを扱えるブラウザのとき） */
  exportToFolder: boolean
  /** 書き出しの仕上げ（ノーマライズ、両端のフェード） */
  finish: FinishOptions
}

/** プロジェクトの保存（.wvsp）と、音声ファイルの書き出し */
export function useOutput(d: Deps) {
  const { doc } = d
  const { history, tracks } = doc
  const baseName = doc.fileName.replace(/\.[^.]+$/, '') || 'audio'
  // 書き出しの名前の初期値: ファイル名のままなら、元のファイルと区別できるよう _wevocal を付ける
  const exportName = doc.named ? baseName : `${baseName}_wevocal`

  /**
   * 全トラック（音声・フェーダー・鳴らし方・重ねる表示）と、選んでいるトラックを .wvsp にして保存する。
   * 開いた、または前に保存したファイルがあれば上書きし、なければ（`asNew` も）保存先を先に選ぶ
   */
  const saveProjectFile = async (asNew = false) => {
    if (!history.present) return
    const prev = !asNew && doc.fileRef.current
    const target =
      (prev && (await overwriteTarget(prev, true))) ||
      (await pickSaveTarget(`${baseName}${PROJECT_EXT}`, 'project', { description: t('file.projectType'), mime: 'application/octet-stream', ext: PROJECT_EXT }, window, true))
    if (!target) return
    doc.fileRef.current = target.file ?? null
    await d.task.run(t('task.saving'), async () => {
      // 退避した原音（メモリの節約）は戻してから保存する
      for (const tr of history.tracks) await restoreClip(tr.original)
      const project = doc.project(d.params)
      if (project) await target.write(saveProject(project))
      doc.markSaved()
      d.notify(t('toast.saved'))
    }, 'save')
  }

  /**
   * 書き出す音声を作る。選んでいるトラックか、全トラックのミックス（`mix`）。
   * 選択範囲のみなら、どのトラックも同じ時間を切り出す（複数の範囲はつなげる）。仕上げ（ノーマライズ、フェード）も掛ける
   */
  const renderClip = async (edited: Clip, s: { selectionOnly: boolean; mix: boolean }, onProgress?: (p: number) => void) => {
    // トラックの EQ とフェーダー（音量・パン）は、再生と同じく書き出しにも掛ける
    const render = async (c: Clip, id: string) => {
      const part = s.selectionOnly && d.selections.length ? sliceRanges(c, d.selections) : c
      // トラックのエフェクト（EQ → フェーダー。effects/ の表の順）
      return renderEffects(part, tracks.effectsOf(id))
    }
    // ミックス: 再生と同じく、ミュート・ソロに従って鳴るトラックだけを混ぜる（サンプルレートは選んでいるトラックに合わせる）
    const audible = history.tracks.filter((tr) => isAudible(tr.id, tracks.mix, history.tracks))
    const mixing = s.mix && history.tracks.length > 1 && audible.length > 0
    // 進み具合: トラックを 1 本作るごとに進め、混ぜる、仕上げで 1 を超えないように最後の 1 つぶんを残す
    const total = (mixing ? audible.length : 1) + 1
    let done = 0
    const step = <T,>(v: T) => (onProgress?.(++done / total), v)
    const clip = mixing
      ? await Promise.all(audible.map((tr) => render(tr.clip, tr.id).then(step))).then((parts) => mixClips(parts, edited.sampleRate, Math.max(...parts.map((c) => c.channels.length))))
      : await render(edited, history.activeId).then(step)
    return finishClip(clip, d.finish)
  }

  /**
   * 書き出しダイアログの設定で音声ファイルを作る。選んでいるトラックか、全トラックのミックス。
   * 選択範囲のみなら、どのトラックも同じ時間を切り出す（複数の範囲はつなげる）
   */
  /** `win` は書き出しボタンを押したウィンドウ（保存先の画面はそこから出す） */
  const exportFile = async (s: ExportSettings, win?: Window | null) => {
    const edited = history.present
    if (!edited) return
    // 保存先は書き出しの前に選ぶ（エンコードに時間がかかると、選ぶ画面を出せなくなる）
    const ext = EXPORT_EXT[s.format]
    const fileName = `${s.fileName.trim()}${ext}`
    // フォルダーを扱えるブラウザ（Chrome・Edge）では、編集ソフトの書き出しのように、ダイアログの保存先フォルダーとファイル名へ書き込む。
    // フォルダーが未選択ならここで選び、同じ名前のファイルがあれば上書きしてよいか確かめる。扱えないブラウザはダウンロード
    const folder = d.exportToFolder ? await folderFileTarget('export', fileName, win ?? window) : null
    if (d.exportToFolder && !folder) return
    if (folder?.exists && !(win ?? window).confirm(t('export.overwrite', { name: folder.name }))) return
    const target = folder ?? (await pickSaveTarget(fileName, 'audio', { description: t('file.audioType'), mime: EXPORT_MIME[s.format], ext }, win ?? window))
    if (!target) return
    await d.task.run(t('task.exporting'), async (signal) => {
      // 作る処理を 0〜0.7、符号化を 0.7〜1 として、ゲージに出す
      d.task.setProgress(0)
      const clip = await renderClip(edited, s, (v) => d.task.setProgress(v * 0.7))
      const blob = await exportAudio(clip, { ...s, range: null, sampleRate: s.sampleRate || clip.sampleRate }, (v) => d.task.setProgress(0.7 + v * 0.3))
      // MP3 などの Worker は止められないので、中断されていたら結果を捨てる
      if (signal.aborted) return
      await target.write(blob)
      doc.markSaved()
      d.closeExport()
      d.notify(folder ? t('export.savedTo', { name: folder.name, folder: folder.folder }) : t('toast.exported'), nativePathOf((target as { file?: unknown }).file) ?? undefined)
    }, 'export')
  }

  return { baseName, exportName, saveProjectFile, exportFile, renderClip }
}
