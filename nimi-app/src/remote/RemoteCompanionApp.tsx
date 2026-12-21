import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  randomUuid,
  RemoteHarnessClient,
  sha256Text,
  type RemoteDecisionReview,
  type RemoteHistoryEntry,
  type RemoteProgressSnapshot,
  type RemoteSessionSummary,
  type RemoteWorkspaceFile,
} from './remote-client.js';

type SavedInputReceipt = {
  readonly requestId: string;
  readonly digest: string;
  readonly accepted?: boolean;
  readonly settled?: boolean;
};

const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SHA256_RE = /^[0-9a-f]{64}$/i;

export type RemoteLocale = 'en' | 'zh';

const COPY: Record<RemoteLocale, Record<string, string>> = {
  en: {
    sessions: 'Sessions',
    newSession: 'New session',
    refresh: 'Refresh',
    files: 'Workspace files',
    upload: 'Upload file',
    download: 'Download',
    upFolder: 'Up one level',
    send: 'Send',
    stop: 'Stop',
    approve: 'Approve',
    deny: 'Deny',
    feedbackPlaceholder: 'Add a note to your decision (optional)',
    promptPlaceholder: 'What should change in this workspace?',
    noSessionSelected: 'Select a session or create a new one to start working remotely.',
    emptyHistory: 'No messages yet. Send a prompt below to wake your desktop session.',
    emptyFiles: 'No files in this folder.',
    approvalRequired: 'Approval required',
    openOnPc: 'This pending action requires confirmation on your desktop.',
    streaming: 'Live response',
    runningTool: 'Running tool',
    uploading: 'Uploading…',
    downloading: 'Downloading…',
    uploadedOk: 'Transferred to the desktop.',
    backToSessions: 'Sessions',
    retrySend: 'Retry last message',
    offlineBanner: 'Desktop connection lost. Keep editing your draft and send it after reconnecting.',
  },
  zh: {
    sessions: '会话列表',
    newSession: '新建会话',
    refresh: '刷新',
    files: '工作区文件',
    upload: '上传文件',
    download: '下载',
    upFolder: '返回上级目录',
    send: '发送',
    stop: '停止',
    approve: '允许执行',
    deny: '拒绝',
    feedbackPlaceholder: '补充审批说明（可选）',
    promptPlaceholder: '想在这个工作区改什么？',
    noSessionSelected: '请选择左侧会话或新建一个会话以开始远程协作。',
    emptyHistory: '暂无消息记录。在下方输入指令即可驱动桌面端会话。',
    emptyFiles: '该目录下暂无文件。',
    approvalRequired: '需要您的审批确认',
    openOnPc: '当前待审批操作需要在桌面端确认。',
    streaming: '实时输出中',
    runningTool: '正在运行工具',
    uploading: '上传中…',
    downloading: '下载中…',
    uploadedOk: '已传输到桌面端。',
    backToSessions: '会话列表',
    retrySend: '重试上一条消息',
    offlineBanner: '桌面连接已中断。你可以继续编辑草稿，重新连接后再发送。',
  },
};

function stageLabel(stage: string, language: RemoteLocale) {
  const labels: Record<string, [string, string]> = {
    idle: ['Ready', '就绪'],
    queued: ['Queued', '排队中'],
    placed: ['Sent', '已发送'],
    generating: ['Writing', '正在生成'],
    waiting: ['Waiting', '等待确认'],
    tools: ['Working', '执行中'],
    done: ['Completed', '已完成'],
    unanswered: ['No reply', '未收到回答'],
  };
  return labels[stage]?.[language === 'zh' ? 1 : 0] ?? stage;
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function loadSavedReceipt(key: string): SavedInputReceipt | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      parsed
      && typeof parsed.requestId === 'string'
      && UUID_RE.test(parsed.requestId)
      && typeof parsed.digest === 'string'
      && SHA256_RE.test(parsed.digest)
    ) {
      return {
        requestId: parsed.requestId,
        digest: parsed.digest,
        accepted: parsed.accepted === true,
        settled: parsed.settled === true,
      };
    }
  } catch {
    // ignore corrupt storage entry
  }
  return null;
}

function storeSavedReceipt(key: string, receipt: SavedInputReceipt): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(receipt));
  } catch {
    // ignore quota errors
  }
}

export function RemoteCompanionApp({
  connected,
  language,
  client,
}: {
  readonly connected: boolean;
  readonly language: RemoteLocale;
  readonly client?: RemoteHarnessClient;
}) {
  const t = useCallback((key: string) => COPY[language][key] ?? key, [language]);
  const [error, setError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [sessions, setSessions] = useState<readonly RemoteSessionSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sessionListVerified, setSessionListVerified] = useState(false);
  const [creatingSession, setCreatingSession] = useState(false);
  const [entries, setEntries] = useState<readonly RemoteHistoryEntry[]>([]);
  const [progress, setProgress] = useState<RemoteProgressSnapshot | null>(null);
  const [decision, setDecision] = useState<RemoteDecisionReview>({ state: 'none' });
  const [decisionFeedback, setDecisionFeedback] = useState('');
  const [resolvingDecision, setResolvingDecision] = useState(false);

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftKey = selectedId ?? '';
  const promptText = drafts[draftKey] ?? '';
  const setPromptText = (value: string) => setDrafts(previous => ({ ...previous, [draftKey]: value }));
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const [receiptKey, setReceiptKey] = useState<string | null>(null);
  const [savedReceipt, setSavedReceipt] = useState<SavedInputReceipt | null>(null);
  const [failedText, setFailedText] = useState<string | null>(null);
  const savedReceiptRef = useRef<SavedInputReceipt | null>(null);
  const receiptKeyRef = useRef<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const draftsRef = useRef<Record<string, string>>(drafts);
  const lastSessionIdRef = useRef<string | null>(null);
  const sendingRef = useRef(false);
  const stoppingRef = useRef(false);
  const creatingSessionRef = useRef(false);
  const pendingCreateRequestIdRef = useRef<string | null>(null);
  savedReceiptRef.current = savedReceipt;
  receiptKeyRef.current = receiptKey;
  selectedIdRef.current = selectedId;
  draftsRef.current = drafts;

  const [filesOpen, setFilesOpen] = useState(false);
  const [folder, setFolder] = useState('');
  const [files, setFiles] = useState<readonly RemoteWorkspaceFile[]>([]);
  const [transferBusy, setTransferBusy] = useState(false);
  const [mobileShowSidebar, setMobileShowSidebar] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const harness = useMemo(() => client ?? new RemoteHarnessClient(), [client]);

  const refreshSessions = useCallback(async (signal?: AbortSignal) => {
    if (!connected) return;
    try {
      const res = await harness.listSessions(undefined, signal);
      if (signal?.aborted) return;
      setError(null);
      setSessions(res.sessions);
      setSelectedId(prev => (res.sessions.some(item => item.id === prev) ? prev : res.sessions[0]?.id ?? null));
      setSessionListVerified(true);
    } catch (err) {
      if (signal?.aborted) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [connected, harness]);

  const refreshHistory = useCallback(async (sessionId: string, signal?: AbortSignal) => {
    if (!connected) return;
    try {
      const res = await harness.getHistory(sessionId, undefined, 50, signal);
      if (signal?.aborted || selectedIdRef.current !== sessionId) return;
      setEntries(res.entries);
    } catch (err) {
      if (signal?.aborted || selectedIdRef.current !== sessionId) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [connected, harness]);

  const refreshDecision = useCallback(async (sessionId: string, signal?: AbortSignal) => {
    if (!connected) return;
    try {
      const review = await harness.reviewDecision(sessionId, signal);
      if (signal?.aborted || selectedIdRef.current !== sessionId) return;
      setDecision(review);
    } catch {
      // Non-fatal while polling.
    }
  }, [connected, harness]);

  const refreshFiles = useCallback(async (sessionId: string, nextFolder: string, signal?: AbortSignal) => {
    if (!connected) return;
    try {
      const res = await harness.listFiles(sessionId, nextFolder || undefined, undefined, signal);
      if (signal?.aborted || selectedIdRef.current !== sessionId) return;
      setFiles(res.items);
    } catch (err) {
      if (signal?.aborted || selectedIdRef.current !== sessionId) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [connected, harness]);

  useEffect(() => {
    if (!connected) {
      setSessionListVerified(false);
      return;
    }
    const abort = new AbortController();
    void refreshSessions(abort.signal);
    return () => { abort.abort(); };
  }, [connected, refreshSessions]);

  useEffect(() => {
    if (lastSessionIdRef.current === selectedId) return;
    lastSessionIdRef.current = selectedId;
    setEntries([]);
    setProgress(null);
    setDecision({ state: 'none' });
    setFolder('');
    setFiles([]);
    setActiveRequestId(null);
    setSavedReceipt(null);
    setReceiptKey(null);
    setFailedText(null);
    setStopping(false);
    stoppingRef.current = false;
  }, [selectedId]);

  useEffect(() => {
    if (!connected || !sessionListVerified || !selectedId || !filesOpen) return;
    const abort = new AbortController();
    void refreshFiles(selectedId, folder, abort.signal);
    return () => { abort.abort(); };
  }, [connected, sessionListVerified, selectedId, filesOpen, folder, refreshFiles]);

  useEffect(() => {
    if (!connected || !sessionListVerified || !selectedId) return;
    const abort = new AbortController();
    const { signal } = abort;
    setProgress(null);
    setDecision({ state: 'none' });
    setActiveRequestId(null);
    setStopping(false);
    stoppingRef.current = false;
    void refreshHistory(selectedId, signal);
    void refreshDecision(selectedId, signal);

    void (async () => {
      try {
        const key = `nimi-dsh-remote-input-${await sha256Text(selectedId)}`;
        if (signal.aborted) return;
        setReceiptKey(key);
        const stored = loadSavedReceipt(key);
        if (stored) setSavedReceipt(stored);
        if (!signal.aborted && stored && !stored.settled) {
          try {
            const status = await harness.inputStatus(selectedId, stored.requestId, signal);
            if (signal.aborted) return;
            if (status.status === 'queued' || status.status === 'placed') {
              const acceptedReceipt: SavedInputReceipt = { ...stored, accepted: true, settled: false };
              setSavedReceipt(acceptedReceipt);
              storeSavedReceipt(key, acceptedReceipt);
              setActiveRequestId(stored.requestId);
              setFailedText(null);
              const currentDraft = (draftsRef.current[selectedId] ?? '').trim();
              if (currentDraft && await sha256Text(currentDraft) === stored.digest && !signal.aborted) {
                setDrafts(previous => ({ ...previous, [selectedId]: '' }));
              }
            } else if (status.status === 'done' || status.status === 'unanswered') {
              await harness.readAnswer(selectedId, stored.requestId, signal).catch(() => undefined);
              if (signal.aborted) return;
              const settledReceipt: SavedInputReceipt = { ...stored, accepted: true, settled: true };
              setSavedReceipt(settledReceipt);
              storeSavedReceipt(key, settledReceipt);
              setActiveRequestId(null);
              setFailedText(null);
              const currentDraft = (draftsRef.current[selectedId] ?? '').trim();
              if (currentDraft && await sha256Text(currentDraft) === stored.digest && !signal.aborted) {
                setDrafts(previous => ({ ...previous, [selectedId]: '' }));
              }
              void refreshHistory(selectedId, signal);
            } else if (status.status === 'not-found') {
              setActiveRequestId(null);
              if (stored.accepted) {
                const settledReceipt: SavedInputReceipt = { ...stored, settled: true };
                setSavedReceipt(settledReceipt);
                storeSavedReceipt(key, settledReceipt);
              }
            }
          } catch {
            // Non-fatal while reconnecting.
          }
        }
      } catch (err) {
        if (!signal.aborted) setError(err instanceof Error ? err.message : String(err));
      }
    })();

    let lastStage: RemoteProgressSnapshot['stage'] | null = null;
    const off = harness.subscribeProgress(selectedId, (snap) => {
      if (signal.aborted) return;
      setProgress(snap);
      if (snap.hasPendingDecision || snap.stage === 'waiting') {
        void refreshDecision(selectedId, signal);
      } else if (lastStage === 'waiting') {
        setDecision({ state: 'none' });
      }
      const isTerminal = snap.stage === 'done' || snap.stage === 'unanswered' || snap.stage === 'idle';
      const transitionedToTerminal = isTerminal && lastStage !== null && lastStage !== snap.stage;
      const currentReceipt = savedReceiptRef.current;
      const currentKey = receiptKeyRef.current;
      if (transitionedToTerminal || (isTerminal && currentReceipt?.accepted && !currentReceipt.settled)) {
        setActiveRequestId(null);
        setStopping(false);
        stoppingRef.current = false;
        if (currentReceipt && !currentReceipt.settled && currentKey) {
          const settledReceipt: SavedInputReceipt = { ...currentReceipt, accepted: true, settled: true };
          setSavedReceipt(settledReceipt);
          storeSavedReceipt(currentKey, settledReceipt);
        }
        if (transitionedToTerminal) {
          void refreshHistory(selectedId, signal);
          void refreshSessions(signal);
        }
      }
      lastStage = snap.stage;
    }, signal);

    return () => {
      abort.abort();
      off();
    };
  }, [connected, sessionListVerified, harness, selectedId, refreshHistory, refreshDecision, refreshSessions]);

  const handleCreateSession = async () => {
    if (!connected || creatingSessionRef.current) return;
    creatingSessionRef.current = true;
    setCreatingSession(true);
    setError(null);
    const requestId = pendingCreateRequestIdRef.current ?? randomUuid();
    pendingCreateRequestIdRef.current = requestId;
    try {
      const created = await harness.createSession({ requestId });
      pendingCreateRequestIdRef.current = null;
      await refreshSessions();
      setSelectedId(created.id);
      setEntries([]);
      setMobileShowSidebar(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      creatingSessionRef.current = false;
      setCreatingSession(false);
    }
  };

  const handleSubmit = async (isRetry = false) => {
    if (!connected || !sessionListVerified || !selectedId || sendingRef.current) return;
    const targetSessionId = selectedId;
    const text = isRetry && failedText ? failedText : (draftsRef.current[targetSessionId] ?? '').trim();
    if (!text) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    try {
      const key = receiptKeyRef.current ?? `nimi-dsh-remote-input-${await sha256Text(targetSessionId)}`;
      if (!receiptKeyRef.current && selectedIdRef.current === targetSessionId) setReceiptKey(key);
      const digest = await sha256Text(text);
      let receipt = savedReceiptRef.current;
      if (!receipt || receipt.accepted || receipt.settled || receipt.digest !== digest) {
        receipt = { requestId: randomUuid(), digest, accepted: false, settled: false };
        storeSavedReceipt(key, receipt);
        if (selectedIdRef.current === targetSessionId) setSavedReceipt(receipt);
      }
      const res = await harness.submitPrompt(targetSessionId, text, receipt.requestId);
      if (res.requestId !== receipt.requestId) {
        throw new Error('Desktop returned a different input receipt.');
      }
      const acceptedReceipt: SavedInputReceipt = { ...receipt, accepted: true, settled: false };
      storeSavedReceipt(key, acceptedReceipt);
      setDrafts(previous => ({ ...previous, [targetSessionId]: '' }));
      if (selectedIdRef.current === targetSessionId) {
        setSavedReceipt(acceptedReceipt);
        setActiveRequestId(res.requestId);
        setFailedText(null);
        await refreshHistory(targetSessionId);
      }
    } catch (err) {
      if (selectedIdRef.current === targetSessionId) {
        setFailedText(text);
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const handleStop = async () => {
    if (!connected || !selectedId || !activeRequestId || stoppingRef.current) return;
    const targetSessionId = selectedId;
    const targetRequestId = activeRequestId;
    stoppingRef.current = true;
    setStopping(true);
    try {
      const res = await harness.stopInput(targetSessionId, targetRequestId);
      if (selectedIdRef.current !== targetSessionId) return;
      if (res.outcome === 'settled' || res.outcome === 'not-found') {
        setActiveRequestId(null);
        const currentReceipt = savedReceiptRef.current;
        const currentKey = receiptKeyRef.current;
        if (currentReceipt && currentReceipt.requestId === targetRequestId && currentKey) {
          const settledReceipt: SavedInputReceipt = { ...currentReceipt, accepted: true, settled: true };
          setSavedReceipt(settledReceipt);
          storeSavedReceipt(currentKey, settledReceipt);
        }
        void refreshHistory(targetSessionId);
        void refreshSessions();
      }
    } catch (err) {
      if (selectedIdRef.current === targetSessionId) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      stoppingRef.current = false;
      setStopping(false);
    }
  };

  const handleResolveDecision = async (allow: boolean) => {
    if (!connected || !selectedId || decision.state !== 'review' || !decision.taskId || decision.revision === undefined) return;
    setResolvingDecision(true);
    setError(null);
    try {
      await harness.resolveDecision(selectedId, decision.taskId, decision.revision, allow, decisionFeedback);
      setDecision({ state: 'none' });
      setDecisionFeedback('');
      await refreshHistory(selectedId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setResolvingDecision(false);
    }
  };

  const handleUpload = async (file: File) => {
    if (!connected || !selectedId) return;
    setTransferBusy(true);
    setError(null);
    setStatusNotice(null);
    try {
      await harness.uploadFile(selectedId, file);
      setStatusNotice(`${file.name} — ${t('uploadedOk')}`);
      if (filesOpen) await refreshFiles(selectedId, folder);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTransferBusy(false);
    }
  };

  const handleDownload = async (item: RemoteWorkspaceFile) => {
    if (!connected || !selectedId) return;
    setTransferBusy(true);
    setError(null);
    try {
      const { name, blob } = await harness.downloadFile(selectedId, { ref: item.ref, name: item.name });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTransferBusy(false);
    }
  };

  const activeSession = sessions.find(s => s.id === selectedId) ?? null;
  const isRunning = progress !== null && ['queued', 'placed', 'generating', 'tools', 'waiting'].includes(progress.stage);

  return (
    <>
      {!connected && <p className="rc-offline" role="status">{t('offlineBanner')}</p>}
      <div className="rc-workspace" data-mobile-list={mobileShowSidebar || !selectedId} data-files-open={filesOpen ? 'true' : 'false'}>
        <aside className="rc-sidebar" data-hidden-mobile={!mobileShowSidebar && selectedId ? 'true' : 'false'}>
          <div className="rc-sidebar-top">
            <strong style={{ fontSize: 14 }}>{t('sessions')}</strong>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="rc-btn" disabled={!connected} onClick={() => { void refreshSessions(); }}>{t('refresh')}</button>
              <button type="button" className="rc-btn rc-btn-primary" disabled={!connected || creatingSession} onClick={() => { void handleCreateSession(); }}>
                + {t('newSession')}
              </button>
            </div>
          </div>
          <div className="rc-session-list">
            {sessions.map(session => (
              <button
                key={session.id}
                type="button"
                className="rc-session-item"
                data-active={session.id === selectedId ? 'true' : 'false'}
                onClick={() => {
                  setSelectedId(session.id);
                  setMobileShowSidebar(false);
                }}
              >
                <div className="rc-session-title">{session.title}</div>
                <div className="rc-session-meta">
                  {session.workspaceLabel && <span>{session.workspaceLabel}</span>}
                  {session.hasPendingDecision && (
                    <span className="rc-badge" data-tone="waiting">{t('approvalRequired')}</span>
                  )}
                  {!session.hasPendingDecision && session.status && session.status !== 'idle' && (
                    <span className="rc-badge" data-tone={session.status}>{session.status}</span>
                  )}
                </div>
              </button>
            ))}
          </div>
        </aside>

        <main className="rc-main">
          {!selectedId ? (
            <div className="rc-empty">{t('noSessionSelected')}</div>
          ) : (
            <>
              <div className="rc-main-bar">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <button
                    type="button"
                    className="rc-btn rc-mobile-nav"
                    onClick={() => { setMobileShowSidebar(v => !v); }}
                  >
                    {t('backToSessions')}
                  </button>
                  <strong style={{ fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {activeSession?.title ?? selectedId}
                  </strong>
                  {progress && (
                    <span className="rc-badge" data-tone={progress.stage === 'waiting' ? 'waiting' : isRunning ? 'running' : 'ready'}>
                      {progress.activeTool ? `${t('runningTool')}: ${progress.activeTool}` : stageLabel(progress.stage, language)}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="rc-btn"
                    disabled={!connected}
                    onClick={() => {
                      setFilesOpen(prev => !prev);
                    }}
                  >
                    {t('files')}
                  </button>
                </div>
              </div>

              {error && (
                <div role="alert" style={{ padding: '8px 16px', color: 'var(--rc-danger)', fontSize: 13 }}>
                  {error}
                </div>
              )}
              {statusNotice && (
                <div role="status" style={{ padding: '8px 16px', color: 'var(--rc-success)', fontSize: 13 }}>
                  {statusNotice}
                </div>
              )}

              <div className="rc-thread">
                {entries.length === 0 && !progress?.text && (
                  <div className="rc-empty">{t('emptyHistory')}</div>
                )}

                {entries.map(entry => (
                  <div
                    key={entry.id}
                    className={`rc-msg ${
                      entry.role === 'user'
                        ? 'rc-msg-user'
                        : entry.role === 'tool'
                          ? 'rc-msg-tool'
                          : 'rc-msg-assistant'
                    }`}
                  >
                    {entry.role !== 'tool' && (
                      <span className="rc-speaker">
                        {entry.role === 'user' ? (language === 'zh' ? '你' : 'You') : 'Nimi DSH'}
                      </span>
                    )}
                    {entry.role === 'tool' && (
                      <div style={{ fontWeight: 600, marginBottom: 4, color: entry.toolFailure ? 'var(--rc-danger)' : 'var(--rc-text-muted)' }}>
                        {entry.toolName ?? 'tool'}{entry.toolFailure ? ' (failed)' : ''}
                      </div>
                    )}
                    {entry.text}
                  </div>
                ))}

                {progress && isRunning && progress.text && (
                  <div className="rc-msg rc-msg-assistant">
                    <div style={{ fontSize: 11, color: 'var(--rc-accent)', marginBottom: 4, fontWeight: 600 }}>
                      {t('streaming')}
                    </div>
                    {progress.text}
                  </div>
                )}

                {decision.state === 'open-on-pc' && (
                  <div className="rc-approval-card">
                    <strong>{t('approvalRequired')}</strong>
                    <div style={{ fontSize: 13 }}>{t('openOnPc')}</div>
                  </div>
                )}

                {decision.state === 'review' && (
                  <div className="rc-approval-card" role="region" aria-label={t('approvalRequired')}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <strong>{decision.title || `${t('approvalRequired')}: ${decision.tool}`}</strong>
                      <span className="rc-badge" data-tone="waiting">{decision.tool}</span>
                    </div>
                    {decision.summary && <div style={{ fontSize: 13, color: 'var(--rc-text-muted)' }}>{decision.summary}</div>}

                    {decision.diffPreview?.kind === 'command' && decision.diffPreview.command && (
                      <pre className="rc-code-block">$ {decision.diffPreview.command}</pre>
                    )}
                    {decision.diffPreview?.kind === 'write' && (
                      <div>
                        {decision.diffPreview.path && <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>{decision.diffPreview.path}</div>}
                        <pre className="rc-code-block">{decision.diffPreview.content}</pre>
                      </div>
                    )}
                    {decision.diffPreview?.kind === 'edit' && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {decision.diffPreview.path && <div style={{ fontSize: 12, fontWeight: 600 }}>{decision.diffPreview.path}</div>}
                        {(decision.diffPreview.replacements ?? []).map((rep, idx) => (
                          <div key={idx} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <pre className="rc-code-block rc-diff-del">- {rep.oldText}</pre>
                            <pre className="rc-code-block rc-diff-add">+ {rep.newText}</pre>
                          </div>
                        ))}
                      </div>
                    )}
                    {!decision.diffPreview && decision.argumentsJson && (
                      <pre className="rc-code-block">{decision.argumentsJson}</pre>
                    )}

                    <input
                      type="text"
                      className="rc-textarea"
                      style={{ minHeight: 36 }}
                      value={decisionFeedback}
                      placeholder={t('feedbackPlaceholder')}
                      onChange={(event) => { setDecisionFeedback(event.target.value); }}
                    />
                    <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        className="rc-btn rc-btn-danger"
                        disabled={!connected || resolvingDecision}
                        onClick={() => { void handleResolveDecision(false); }}
                      >
                        {t('deny')}
                      </button>
                      <button
                        type="button"
                        className="rc-btn rc-btn-primary"
                        disabled={!connected || resolvingDecision}
                        onClick={() => { void handleResolveDecision(true); }}
                      >
                        {t('approve')}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="rc-composer">
                <textarea
                  className="rc-textarea"
                  value={promptText}
                  placeholder={t('promptPlaceholder')}
                  onChange={(event) => { setPromptText(event.target.value); }}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                      event.preventDefault();
                      void handleSubmit();
                    }
                  }}
                />
                <input
                  ref={uploadInputRef}
                  type="file"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) void handleUpload(file);
                  }}
                />
                <div className="rc-composer-bar">
                  <button
                    type="button"
                    className="rc-btn"
                    disabled={!connected || transferBusy}
                    onClick={() => { uploadInputRef.current?.click(); }}
                  >
                    {transferBusy ? t('uploading') : t('upload')}
                  </button>
                  <div style={{ display: 'flex', gap: 8 }}>
                    {failedText && !sending && (
                      <button type="button" className="rc-btn" disabled={!connected || !sessionListVerified} onClick={() => { void handleSubmit(true); }}>
                        {t('retrySend')}
                      </button>
                    )}
                    {isRunning && activeRequestId && (
                      <button type="button" className="rc-btn rc-btn-danger" disabled={!connected || stopping} onClick={() => { void handleStop(); }}>
                        {t('stop')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="rc-btn rc-btn-primary"
                      disabled={!connected || !sessionListVerified || sending || !promptText.trim()}
                      onClick={() => { void handleSubmit(false); }}
                    >
                      {t('send')}
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
        </main>

        {filesOpen && selectedId && (
          <aside className="rc-files">
            <div className="rc-sidebar-top">
              <strong style={{ fontSize: 13 }}>{t('files')}{folder ? `: /${folder}` : ''}</strong>
              <div style={{ display: 'flex', gap: 6 }}>
                {folder && (
                  <button
                    type="button"
                    className="rc-btn"
                    onClick={() => {
                      const parent = folder.split('/').slice(0, -1).join('/');
                      setFolder(parent);
                    }}
                  >
                    ..
                  </button>
                )}
                <button
                  type="button"
                  className="rc-btn"
                  disabled={!connected || transferBusy}
                  onClick={() => { uploadInputRef.current?.click(); }}
                >
                  {t('upload')}
                </button>
              </div>
            </div>
            <div className="rc-file-list">
              {files.length === 0 && <div className="rc-empty">{t('emptyFiles')}</div>}
              {files.map(item => (
                <div key={item.ref} className="rc-file-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    {item.directory ? (
                      <button
                        type="button"
                        style={{ background: 'none', border: 'none', color: 'var(--rc-accent)', cursor: 'pointer', padding: 0, fontWeight: 500 }}
                        onClick={() => {
                          setFolder(item.ref);
                        }}
                      >
                        📁 {item.name}
                      </button>
                    ) : (
                      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {item.name}
                        {item.size !== undefined && (
                          <span style={{ marginLeft: 6, fontSize: 11, color: 'var(--rc-text-muted)' }}>
                            {formatBytes(item.size)}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  {!item.directory && (
                    <button
                      type="button"
                      className="rc-btn"
                      disabled={!connected || transferBusy}
                      onClick={() => { void handleDownload(item); }}
                    >
                      {t('download')}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </aside>
        )}
      </div>
    </>
  );
}
