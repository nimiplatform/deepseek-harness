import { useState, useSyncExternalStore } from 'react';
import { getNimiShell, openDesktopIntent } from '@nimiplatform/app-shell/runtime';
import { appId } from './auth/app-identity.js';
import type {} from '../nimi-app-shell.js';

const labels = {
  en: {
    title: 'Models & access',
    refresh: 'Refresh access',
    connected: 'Connected to Nimi',
    connecting: 'Connecting to Nimi…',
    home: 'Open App settings in Home',
    mainLabel: 'Coding & Chat Model',
    mainDesc: 'Primary model for desktop conversations and file edits.',
    transcribeLabel: 'Speech Transcription Model',
    transcribeDesc: 'Transcribe voice input into text.',
    speechLabel: 'Speech Synthesis Model',
    speechDesc: 'Read assistant replies aloud.',
  },
  zh: {
    title: '模型与访问',
    refresh: '刷新访问状态',
    connected: '已连接到 Nimi',
    connecting: '正在连接 Nimi…',
    home: '在 Home 中打开应用设置',
    mainLabel: '代码与对话模型',
    mainDesc: '桌面会话与文件编辑使用的主模型。',
    transcribeLabel: '语音转写模型',
    transcribeDesc: '将语音输入转写为文本。',
    speechLabel: '语音合成模型',
    speechDesc: '朗读助手回复内容。',
  },
};

function subscribeShell(listener: () => void): () => void {
  document.addEventListener('nimi:ready', listener);
  document.addEventListener('nimi:state-change', listener);
  document.addEventListener('nimi:scope-change', listener);
  return () => {
    document.removeEventListener('nimi:ready', listener);
    document.removeEventListener('nimi:state-change', listener);
    document.removeEventListener('nimi:scope-change', listener);
  };
}

function isConnected(): boolean {
  return getNimiShell()?.snapshot.runtime.status === 'connected';
}

export function ModelSettings({ language }: { language: 'en' | 'zh' }) {
  const connected = useSyncExternalStore(subscribeShell, isConnected, () => false);
  const text = labels[language];
  const [error, setError] = useState('');

  async function openHome(section?: 'ai-models') {
    setError('');
    try {
      const result = await openDesktopIntent({
        intent: { kind: 'open-apps', appId, ...(section ? { section } : {}) },
      });
      if (result.status !== 'accepted') throw new Error(result.reasonCode);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return (
    <section className="nimi-settings">
      <header className="nimi-heading">
        <h1>{text.title}</h1>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button type="button" className="nimi-btn" onClick={() => void getNimiShell()?.session?.recheck()}>
            {text.refresh}
          </button>
          <nimi-status-pill variant="pill" align="end" />
        </div>
      </header>
      <div className="nimi-access">
        <span role="status">{connected ? text.connected : text.connecting}</span>
        <button type="button" className="nimi-btn" onClick={() => void openHome()}>
          {text.home}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="nimi-slots">
        <div className="nimi-slot-card">
          <div className="nimi-slot-meta">
            <strong>{text.mainLabel}</strong>
            <span>{text.mainDesc}</span>
          </div>
          <nimi-model-pill slot-id="main" />
        </div>
        <div className="nimi-slot-card">
          <div className="nimi-slot-meta">
            <strong>{text.transcribeLabel}</strong>
            <span>{text.transcribeDesc}</span>
          </div>
          <nimi-model-pill slot-id="transcribe" />
        </div>
        <div className="nimi-slot-card">
          <div className="nimi-slot-meta">
            <strong>{text.speechLabel}</strong>
            <span>{text.speechDesc}</span>
          </div>
          <nimi-model-pill slot-id="speech" />
        </div>
      </div>
    </section>
  );
}
