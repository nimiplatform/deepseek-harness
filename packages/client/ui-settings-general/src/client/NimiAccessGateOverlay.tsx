import { useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { NimiDesktopHomeSection, NimiDesktopState } from '../types.ts'
import { NimiBrandMark } from './NimiBrand.tsx'
import css from './NimiAccessGateOverlay.module.css'

export interface NimiAccessGateInjected {
  readonly hooks: {
    readonly nimiState: SnapshotStore<NimiDesktopState>
  }
  openHome(section?: NimiDesktopHomeSection): Promise<void>
  recheck(): Promise<NimiDesktopState>
}

export type NimiAccessGateProps =
  & PropsRuntime<'shell.overlay'>
  & PropsLocale<'settings'>
  & InjectFace<NimiAccessGateInjected>

/** In-window Nimi Access Gate shown when signed out or Runtime is unavailable. */
export function NimiAccessGateOverlay({ useNimiState, openHome, recheck, t }: NimiAccessGateProps) {
  const state = useNimiState(s => s)
  const titleId = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (state.status !== 'signed-out' && state.status !== 'unavailable') return null

  const title = state.status === 'signed-out'
    ? t('nimi.gate.signedOutTitle')
    : t('nimi.gate.unavailableTitle')
  const description = state.status === 'signed-out'
    ? t('nimi.gate.signedOutDescription')
    : t('nimi.gate.unavailableDescription')

  const handleRecheck = async (): Promise<void> => {
    setError(null)
    setBusy(true)
    try {
      await recheck()
    } catch {
      setError(t('nimi.action.recheckError'))
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div className={css.overlay} role="presentation">
      <div className={css.dialog} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className={css.header}>
          <NimiBrandMark size={28} />
          <h2 id={titleId} className={css.title}>{title}</h2>
        </div>
        <p className={css.body}>{description}</p>
        {error && <div className={css.errorBox} role="alert">{error}</div>}
        <div className={css.actions}>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => { void handleRecheck() }}
          >
            {busy ? t('nimi.status.connecting') : t('nimi.action.recheck')}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              setError(null)
              void openHome(state.status === 'signed-out' ? 'account' : 'apps').catch(() => {
                setError(t('nimi.settingsError'))
              })
            }}
          >
            {t('nimi.action.openHome')}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
