import { useEffect, useSyncExternalStore } from 'react';
import { getNimiShell } from '@nimiplatform/app-shell/runtime';

function subscribe(listener: () => void) {
  document.addEventListener('nimi:ready', listener);
  document.addEventListener('nimi:state-change', listener);
  return () => {
    document.removeEventListener('nimi:ready', listener);
    document.removeEventListener('nimi:state-change', listener);
  };
}

function isConnected() {
  return getNimiShell()?.snapshot.runtime.status === 'connected';
}

export function ModelSettings({ language }: { language: 'en' | 'zh' }) {
  const connected = useSyncExternalStore(subscribe, isConnected);
  useEffect(() => {
    if (connected) getNimiShell()?.openModelDrawer('main');
  }, [connected]);

  if (!connected) return null;
  return (
    <main className="nimi-settings">
      <h1>{language === 'zh' ? '对话与语音' : 'Chat and voice'}</h1>
      <p>
        {language === 'zh'
          ? '点窗口边缘的 Nimi 按钮，选择代码生成、语音输入和朗读模型。'
          : 'Use the Nimi button at the edge of this window to choose models for coding, dictation and read-aloud.'}
      </p>
      <p>
        {language === 'zh'
          ? '关闭窗口回到工作区。已有对话会保留原来的选择，直到你采用最新配置。'
          : 'Close this window to return to your workspace. Existing conversations keep their model until you adopt the change.'}
      </p>
    </main>
  );
}
