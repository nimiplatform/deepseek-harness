import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getNimiShell, waitForNimiShell, type NimiShellElement } from '@nimiplatform/app-shell';
import { syncModelLabels } from '../src/shell/model-labels.js';
import iconUrl from '../icon.png';
import { RemoteCompanionApp, type RemoteLocale } from '../src/remote/RemoteCompanionApp.js';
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
  const [shellState, setShellState] = useState<ShellAuthState>(() => readShellAuthState(getNimiShell()));
  const [viewKey, setViewKey] = useState(0);
  const wasAuthenticatedRef = useRef(shellState.authenticated);
  const lastScopeKeyRef = useRef(shellState.scopeKey);

  useEffect(() => {
    window.localStorage.setItem('nimi-dsh-remote-locale', language);
    document.documentElement.lang = language;
    const shell = getNimiShell();
    if (shell) syncModelLabels(shell, language);
    document.title = language === 'zh' ? 'Nimi DSH — 远程控制台' : 'Nimi DSH — Remote Companion';
  }, [language]);

  useEffect(() => {
    window.localStorage.setItem('nimi-dsh-remote-theme', theme);
    document.documentElement.dataset.remoteTheme = theme;
    document.documentElement.dataset.nimiScheme = theme;
  }, [theme]);

  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    const retireSessionView = () => {
      wasAuthenticatedRef.current = false;
      lastScopeKeyRef.current = null;
      clearRemoteInputReceipts();
      setViewKey(prev => prev + 1);
      setShellState({ connected: false, authenticated: false, scopeKey: null });
    };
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
      }
      setShellState(next);
    };
    const handleScopeChange = (event: Event) => {
      if (disposed) return;
      const detail = (event as CustomEvent<{
        readonly scope?: unknown;
        readonly retained?: boolean;
        readonly reason?: string;
      }>).detail;
      if (
        detail
        && (
          detail.reason === 'signed-out'
          || detail.reason === 'revoked'
          || detail.reason === 'session-changed'
          || (detail.reason === 'manual-disconnect' && !detail.retained)
        )
      ) {
        retireSessionView();
        if (detail.reason === 'session-changed') {
          sync();
        }
        return;
      }
      sync();
    };
    const handleDisconnected = (event: Event) => {
      if (disposed) return;
      const detail = (event as CustomEvent<{ readonly retained?: boolean }>).detail;
      if (detail && detail.retained === false) {
        retireSessionView();
        return;
      }
      sync();
    };
    const handleRevoked = () => {
      if (disposed) return;
      retireSessionView();
    };
    document.addEventListener('nimi:ready', sync);
    document.addEventListener('nimi:state-change', sync);
    document.addEventListener('nimi:scope-change', handleScopeChange);
    document.addEventListener('nimi:disconnected', handleDisconnected);
    document.addEventListener('nimi:revoked', handleRevoked);
    void waitForNimiShell({ signal: controller.signal }).then((shell) => {
      if (disposed) return;
      syncModelLabels(shell, document.documentElement.lang === 'zh' ? 'zh' : 'en');
      sync();
    }, () => {});
    return () => {
      disposed = true;
      controller.abort();
      document.removeEventListener('nimi:ready', sync);
      document.removeEventListener('nimi:state-change', sync);
      document.removeEventListener('nimi:scope-change', handleScopeChange);
      document.removeEventListener('nimi:disconnected', handleDisconnected);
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
        </div>
      </header>
      {shellState.authenticated && (
        <div className="rc-business">
          <RemoteCompanionApp
            key={viewKey}
            connected={shellState.connected}
            language={language}
          />
        </div>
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
