import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getNimiShell, waitForNimiShell, type NimiShellElement } from '@nimiplatform/app-shell';
import iconUrl from '../icon.png';
import { RemoteCompanionApp, type RemoteLocale } from '../src/remote/RemoteCompanionApp.js';
import type {} from '../src/nimi-app-shell.js';
import '../src/remote/remote-styles.css';

const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
if (favicon) favicon.href = iconUrl;

const REVOCATION_REASON_CODES = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
]);

interface ShellAuthState {
  readonly connected: boolean;
  readonly authenticated: boolean;
  readonly scopeKey: string | null;
}

function detectInitialLocale(): RemoteLocale {
  const saved = window.localStorage.getItem('nimi-dsh-remote-locale');
  if (saved === 'en' || saved === 'zh') return saved;
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

function detectInitialTheme(): 'light' | 'dark' {
  const saved = window.localStorage.getItem('nimi-dsh-remote-theme');
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function clearRemoteInputReceipts(): void {
  try {
    const keysToRemove: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key?.startsWith('nimi-dsh-remote-input-')) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
}

function readShellAuthState(shell: NimiShellElement | null): ShellAuthState {
  const snapshot = shell?.snapshot;
  if (!snapshot) {
    return { connected: false, authenticated: false, scopeKey: null };
  }
  const reasonCode = snapshot.issue?.reasonCode ?? '';
  const revoked = snapshot.pendingRevocation || REVOCATION_REASON_CODES.has(reasonCode);
  const connected = snapshot.runtime.status === 'connected' && !revoked;
  const scopeKey = snapshot.webView?.viewKey
    ?? (snapshot.runtime.status === 'connected' ? snapshot.runtime.scope.viewKey : null)
    ?? (snapshot.identity.status === 'signed-in' ? snapshot.identity.viewKey : null);
  const authenticated = !revoked
    && snapshot.identity.status === 'signed-in'
    && (connected || snapshot.webView !== null);
  return { connected, authenticated, scopeKey };
}

function WebCompanionShell() {
  const [language, setLanguage] = useState<RemoteLocale>(detectInitialLocale);
  const [theme, setTheme] = useState<'light' | 'dark'>(detectInitialTheme);
  const [models, setModels] = useState(false);
  const [shellState, setShellState] = useState<ShellAuthState>(() => readShellAuthState(getNimiShell()));
  const [viewKey, setViewKey] = useState(0);
  const wasAuthenticatedRef = useRef(shellState.authenticated);
  const lastScopeKeyRef = useRef(shellState.scopeKey);

  useEffect(() => {
    window.localStorage.setItem('nimi-dsh-remote-locale', language);
    document.documentElement.lang = language;
    document.title = language === 'zh' ? 'Nimi DSH — 远程控制台' : 'Nimi DSH — Remote Companion';
  }, [language]);

  useEffect(() => {
    window.localStorage.setItem('nimi-dsh-remote-theme', theme);
    document.documentElement.dataset.remoteTheme = theme;
  }, [theme]);

  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    const sync = () => {
      if (disposed) return;
      const next = readShellAuthState(getNimiShell());
      const lostAuth = wasAuthenticatedRef.current && !next.authenticated;
      const scopeChanged = lastScopeKeyRef.current !== null && next.scopeKey !== lastScopeKeyRef.current;
      wasAuthenticatedRef.current = next.authenticated;
      lastScopeKeyRef.current = next.scopeKey;
      if (lostAuth || scopeChanged) {
        clearRemoteInputReceipts();
        setViewKey(prev => prev + 1);
        setModels(false);
      }
      setShellState(next);
    };
    const handleRevoked = () => {
      if (disposed) return;
      wasAuthenticatedRef.current = false;
      lastScopeKeyRef.current = null;
      clearRemoteInputReceipts();
      setViewKey(prev => prev + 1);
      setModels(false);
      setShellState({ connected: false, authenticated: false, scopeKey: null });
    };
    document.addEventListener('nimi:ready', sync);
    document.addEventListener('nimi:state-change', sync);
    document.addEventListener('nimi:scope-change', sync);
    document.addEventListener('nimi:disconnected', sync);
    document.addEventListener('nimi:revoked', handleRevoked);
    void waitForNimiShell({ signal: controller.signal }).then(sync, () => {});
    return () => {
      disposed = true;
      controller.abort();
      document.removeEventListener('nimi:ready', sync);
      document.removeEventListener('nimi:state-change', sync);
      document.removeEventListener('nimi:scope-change', sync);
      document.removeEventListener('nimi:disconnected', sync);
      document.removeEventListener('nimi:revoked', handleRevoked);
    };
  }, []);

  const zh = language === 'zh';

  return (
    <div className="rc-shell" data-remote-theme={theme}>
      <header className="rc-header">
        <div className="rc-brand">
          <img src={iconUrl} width={28} height={28} alt="" /><span>Nimi DSH</span>
        </div>
        <div className="rc-header-actions">
          <button
            type="button"
            className="rc-btn"
            onClick={() => { setLanguage(prev => (prev === 'en' ? 'zh' : 'en')); }}
          >
            {language === 'en' ? '中文' : 'EN'}
          </button>
          <button
            type="button"
            className="rc-btn"
            onClick={() => { setTheme(prev => (prev === 'light' ? 'dark' : 'light')); }}
          >
            {theme === 'light' ? (zh ? '深色' : 'Dark') : (zh ? '浅色' : 'Light')}
          </button>
          <nimi-status-pill variant="pill" align="end" />
        </div>
      </header>
      {shellState.authenticated && (
        <>
          <nav className="rc-tabs" aria-label={zh ? '工作区' : 'Workspace'}>
            <button type="button" className="rc-btn" aria-pressed={!models} onClick={() => setModels(false)}>
              {zh ? '桌面会话' : 'Desktop sessions'}
            </button>
            <button type="button" className="rc-btn" aria-pressed={models} onClick={() => setModels(true)}>
              {zh ? '模型设置' : 'Model settings'}
            </button>
          </nav>
          <div className="rc-business" hidden={models}>
            <RemoteCompanionApp
              key={`${viewKey}:${shellState.scopeKey ?? ''}`}
              connected={shellState.connected}
              language={language}
            />
          </div>
          {models && (
            <section className="rc-models" key={`models:${viewKey}:${shellState.scopeKey ?? ''}`}>
              <p>{zh ? '此账号下的桌面端也使用这些配置。新会话使用默认槽位模型。' : 'These configurations are shared with your desktop for this account. New sessions use the configured slot models.'}</p>
              <div style={{ display: 'grid', gap: 12, maxWidth: 560, marginTop: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                  <strong>{zh ? '代码与对话模型' : 'Coding & Chat Model'}</strong>
                  <nimi-model-pill slot-id="main" />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                  <strong>{zh ? '语音转写模型' : 'Speech Transcription Model'}</strong>
                  <nimi-model-pill slot-id="transcribe" />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                  <strong>{zh ? '语音合成模型' : 'Speech Synthesis Model'}</strong>
                  <nimi-model-pill slot-id="speech" />
                </div>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

const rootEl = document.getElementById('root')!;
const reactRoot = createRoot(rootEl);
reactRoot.render(
  <React.StrictMode>
    <WebCompanionShell />
  </React.StrictMode>,
);

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    reactRoot.unmount();
  });
}
