import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { NimiThemeProvider, TooltipProvider } from '@nimiplatform/kit/ui';
import { createWebNimiAppSession, type NimiRemoteAppConfig } from '@nimiplatform/kit/auth/app/web';
import { NimiConnectionTrigger, NimiAppAccessGate, NimiAppSessionProvider, type NimiAppWebView } from '@nimiplatform/kit/auth/app';
import { AppModelConfigSurface } from '@nimiplatform/kit/features/model-config/ui';
import iconUrl from '../icon.png';
import { RemoteCompanionApp, type RemoteLocale } from '../src/remote/RemoteCompanionApp.js';
import '../src/remote/remote-styles.css';

declare const __NIMI_APP_WEB_CONFIG__: NimiRemoteAppConfig;

const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
if (favicon) favicon.href = iconUrl;
const session = createWebNimiAppSession(__NIMI_APP_WEB_CONFIG__);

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

function Workspace({ view, language }: { view: NimiAppWebView; language: RemoteLocale }) {
  const [models, setModels] = useState(false);
  const zh = language === 'zh';
  return <>
    <nav className="rc-tabs" aria-label={zh ? '工作区' : 'Workspace'}>
      <button className="rc-btn" aria-pressed={!models} onClick={() => setModels(false)}>{zh ? '桌面会话' : 'Desktop sessions'}</button>
      <button className="rc-btn" aria-pressed={models} onClick={() => setModels(true)}>{zh ? '模型设置' : 'Model settings'}</button>
    </nav>
    <div className="rc-business" hidden={models}>
      <RemoteCompanionApp scope={view.scope} language={language} />
    </div>
    {models && <section className="rc-models">
      <p>{zh ? '此账号下的桌面端也使用这些配置。新会话使用默认配置。' : 'These configurations are shared with your desktop for this account. New sessions use the default.'}</p>
      {view.scope ? <AppModelConfigSurface scope={view.scope} appId="ai.nimi.dsh" capabilityContracts={['text.generate', 'audio.transcribe', 'audio.synthesize']} language={language} />
        : <p role="status">{zh ? '重新连接后可更改模型。' : 'Reconnect to change models.'}</p>}
    </section>}
  </>;
}

function WebCompanionShell() {
  const [language, setLanguage] = useState<RemoteLocale>(detectInitialLocale);
  const [theme, setTheme] = useState<'light' | 'dark'>(detectInitialTheme);

  useEffect(() => {
    window.localStorage.setItem('nimi-dsh-remote-locale', language);
    document.documentElement.lang = language;
    document.title = language === 'zh' ? 'Nimi DSH — 远程控制台' : 'Nimi DSH — Remote Companion';
  }, [language]);

  useEffect(() => {
    window.localStorage.setItem('nimi-dsh-remote-theme', theme);
    document.documentElement.dataset.remoteTheme = theme;
  }, [theme]);

  return (
    <NimiThemeProvider scheme={theme} accentPack="nimi-accent">
      <TooltipProvider>
        <NimiAppSessionProvider session={session}>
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
                  {theme === 'light' ? (language === 'zh' ? '深色' : 'Dark') : (language === 'zh' ? '浅色' : 'Light')}
                </button>
                <NimiConnectionTrigger language={language} />
              </div>
            </header>
            <NimiAppAccessGate title="Nimi DSH" language={language} retainWebView externalAccountControl
              webApp={{ iconUrl, description: language === 'zh' ? '从浏览器接续这台电脑上的任务，查看进度和回答。' : 'Continue a desktop task from your browser and follow its progress and replies.' }}>
              {view => <Workspace key={view.viewKey} view={view} language={language} />}
            </NimiAppAccessGate>
          </div>
        </NimiAppSessionProvider>
      </TooltipProvider>
    </NimiThemeProvider>
  );
}

const rootEl = document.getElementById('root')!;
const reactRoot = createRoot(rootEl);
reactRoot.render(
  <React.StrictMode>
    <WebCompanionShell />
  </React.StrictMode>,
);
void session.start();

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    session.dispose();
    reactRoot.unmount();
  });
}
