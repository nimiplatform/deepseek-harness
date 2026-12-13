export function ModelSettings({ language }: { language: 'en' | 'zh' }) {
  return (
    <main className="nimi-settings">
      <h1>Nimi Center</h1>
      <p>
        {language === 'zh'
          ? '通过窗口侧边的 Nimi 按钮管理账号和模型。关闭此窗口即可返回工作区。'
          : 'Use the Nimi button at the edge of this window to manage your account and models. Close this window to return to the workspace.'}
      </p>
      <p>
        {language === 'zh'
          ? '已有对话会保留原来的模型。要使用新模型，请在工作区的模型设置中选择「采用最新配置版本」。'
          : 'Existing conversations keep their model. Choose “Adopt updated configuration” in the workspace model settings to switch.'}
      </p>
    </main>
  );
}
