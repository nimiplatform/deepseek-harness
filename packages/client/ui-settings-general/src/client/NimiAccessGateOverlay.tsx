import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, useModalLayer } from '@deepseek-ai/dsh-client-ui-primitives/client'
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

  const checking = state.status === 'connecting'
  const [initialConnection, setInitialConnection] = useState(checking)
  useLayoutEffect(() => {
    if (!checking) setInitialConnection(false)
  }, [checking])
  const blocked = state.status !== 'ready' && !(checking && initialConnection)
  const panel = useRef<HTMLDivElement>(null)
  useModalLayer(panel, blocked, () => {})
  useLayoutEffect(() => {
    const overlay = panel.current?.parentElement
    if (!blocked || !overlay) return
    const body = overlay.ownerDocument.body
    const isolated = new Set<Element>()
    const isolate = (): void => {
      for (const child of Array.from(body.children)) {
        if (child === overlay || child.hasAttribute('inert')) continue
        child.setAttribute('inert', '')
        isolated.add(child)
      }
    }
    isolate()
    const observer = new MutationObserver(isolate)
    observer.observe(body, { childList: true })
    return () => {
      observer.disconnect()
      for (const child of isolated) child.removeAttribute('inert')
    }
  }, [blocked])
  if (!blocked) return null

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
      <div ref={panel} tabIndex={-1} className={css.dialog} role="dialog" aria-modal="true" aria-busy={checking} aria-labelledby={titleId}>
        <div className={css.header}>
          <NimiBrandMark size={28} />
          <h2 id={titleId} className={css.title}>{checking ? t('nimi.status.connecting') : title}</h2>
        </div>
        {!checking && <p className={css.body}>{description}</p>}
        {!checking && error && <div className={css.errorBox} role="alert">{error}</div>}
        <div className={css.actions}>
          <Button
            variant="outline"
            disabled={busy || checking}
            onClick={() => { void handleRecheck() }}
          >
            {busy && !checking ? t('nimi.status.connecting') : t('nimi.action.recheck')}
          </Button>
          <Button
            variant="primary"
            disabled={checking}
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
