import React, { useEffect, useRef, useState } from 'react';
import {
  Copy,
  Download,
  Film,
  Heart,
  Image as ImageIcon,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import { api, attachDialogLightDismissFallback, mediaUrl } from '../api';
import { saveMediaToDevice, shareMediaFile } from '../native/nativeFeatures';
import type { HistoryItem } from '../types';

interface GalleryViewProps {
  activeServerId: string;
  history: HistoryItem[];
  onRefreshHistory: () => void;
  onRemix: (item: HistoryItem) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function GalleryView({ activeServerId, history, onRefreshHistory, onRemix, onNotify }: GalleryViewProps) {
  const [query, setQuery] = useState('');
  const [mediaFilter, setMediaFilter] = useState<'all' | 'image' | 'video'>('all');
  const [onlyFav, setOnlyFav] = useState(false);
  const [selected, setSelected] = useState<HistoryItem | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [savingMedia, setSavingMedia] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    return attachDialogLightDismissFallback(dlg);
  }, []);

  const filtered = history.filter((item) => {
    if (mediaFilter !== 'all' && item.mediaType !== mediaFilter) return false;
    if (onlyFav && !item.favorite) return false;
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      const hitPrompt = (item.prompt || '').toLowerCase().includes(q);
      const hitWf = (item.workflowName || '').toLowerCase().includes(q);
      if (!hitPrompt && !hitWf) return false;
    }
    return true;
  });

  const openLightbox = (item: HistoryItem) => {
    setSelected(item);
    dialogRef.current?.showModal();
  };

  const handleFavorite = async (item: HistoryItem, e?: React.MouseEvent) => {
    e?.stopPropagation();
    try {
      const res = await api.toggleFavorite(item.id, !item.favorite);
      if (selected?.id === item.id) setSelected(res.item);
      onRefreshHistory();
    } catch (err: any) {
      onNotify(err.message || '更新收藏失敗', true);
    }
  };

  const handleDelete = async (item: HistoryItem) => {
    try {
      await api.deleteHistory(item.id);
      if (selected?.id === item.id) {
        dialogRef.current?.close();
        setSelected(null);
      }
      onRefreshHistory();
      onNotify('已從歷史紀錄移除');
    } catch (err: any) {
      onNotify(err.message || '刪除失敗', true);
    }
  };

  const handleSyncPcHistory = async () => {
    if (!activeServerId) return;
    setSyncing(true);
    try {
      const res = await api.syncComfyHistory(activeServerId, 30);
      onRefreshHistory();
      onNotify(res.added > 0 ? `已從家裡 ComfyUI 同步 ${res.added} 筆新作品！` : '目前已是最新紀錄，沒有新增作品');
    } catch (err: any) {
      onNotify(err?.message || '同步家裡紀錄失敗', true);
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveSelected = async () => {
    if (!selectedMedia || !selectedMediaUrl) return;
    setSavingMedia(true);
    try {
      const savedPath = await saveMediaToDevice(selectedMediaUrl, selectedMedia.filename);
      onNotify(`已儲存至手機：${savedPath}`);
    } catch (err: any) {
      onNotify(err?.message || '儲存失敗', true);
    } finally {
      setSavingMedia(false);
    }
  };

  const handleShareSelected = async () => {
    if (!selectedMedia || !selectedMediaUrl) return;
    setSavingMedia(true);
    try {
      await shareMediaFile(selectedMediaUrl, selectedMedia.filename, selected?.prompt);
    } catch (err: any) {
      if (!String(err?.message || '').toLowerCase().includes('cancel')) {
        onNotify(err?.message || '分享失敗', true);
      }
    } finally {
      setSavingMedia(false);
    }
  };

  const selectedMedia = selected?.outputs?.[0] || null;
  const selectedMediaUrl = selected && selectedMedia ? mediaUrl(selected.serverId, selectedMedia) : null;

  return (
    <div>
      <div className="toolbar">
        <div className="search-wrap">
          <Search size={16} />
          <input
            id="gallery-search"
            type="search"
            className="input"
            placeholder="搜尋提示詞或工作流名稱..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="quick-chips" style={{ marginTop: 0 }}>
          {(['all', 'image', 'video'] as const).map((t) => (
            <button
              key={t}
              type="button"
              className={`chip ${mediaFilter === t ? 'active' : ''}`}
              onClick={() => setMediaFilter(t)}
            >
              {t === 'all' ? '全部作品' : t === 'image' ? '圖片' : '影片'}
            </button>
          ))}
          <button
            type="button"
            className={`chip ${onlyFav ? 'active' : ''}`}
            onClick={() => setOnlyFav((v) => !v)}
          >
            <Heart size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} /> 收藏
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={syncing || !activeServerId}
            onClick={handleSyncPcHistory}
          >
            <RefreshCw size={13} /> {syncing ? '同步中...' : '同步家裡 PC 紀錄'}
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="panel" style={{ textAlign: 'center', padding: '56px 20px' }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>尚無符合條件的作品紀錄</div>
          <p className="muted" style={{ margin: 0 }}>
            在「創作工作室」輸入提示詞生成圖片或影片後，所有作品與參數都會自動儲存在這裡，方便日後檢視、下載與一鍵重製。
          </p>
        </div>
      ) : (
        <div className="gallery-grid">
          {filtered.map((item) => {
            const first = item.outputs?.[0];
            const thumbUrl = first ? mediaUrl(item.serverId, first) : null;
            return (
              <article key={item.id} className="gallery-card">
                <div className="gallery-thumb" onClick={() => openLightbox(item)}>
                  {thumbUrl ? (
                    first.isVideoTag ? (
                      <video src={thumbUrl} muted loop playsInline preload="metadata" />
                    ) : (
                      <img src={thumbUrl} alt={item.prompt || item.workflowName} loading="lazy" />
                    )
                  ) : (
                    <div
                      style={{
                        width: '100%',
                        height: '100%',
                        display: 'grid',
                        placeItems: 'center',
                        padding: 14,
                        textAlign: 'center',
                      }}
                    >
                      <span className={`tag ${item.status === 'error' ? 'tag-danger' : 'tag-accent'}`}>
                        {item.status === 'running'
                          ? '渲染中...'
                          : item.status === 'queued'
                            ? '排隊中'
                            : item.status === 'error'
                              ? '執行錯誤'
                              : item.status === 'cancelled'
                                ? '已中斷'
                                : '無輸出'}
                      </span>
                    </div>
                  )}

                  <span className="gallery-badge">
                    {item.mediaType === 'video' ? <Film size={11} /> : <ImageIcon size={11} />}
                    {item.workflowName}
                  </span>

                  <button
                    type="button"
                    className={`gallery-fav ${item.favorite ? 'active' : ''}`}
                    aria-label={item.favorite ? '取消收藏' : '加入收藏'}
                    onClick={(e) => handleFavorite(item, e)}
                  >
                    <Heart size={14} fill={item.favorite ? 'currentColor' : 'none'} />
                  </button>
                </div>

                <div className="gallery-body">
                  <p className="gallery-prompt">{item.prompt || '(無文字提示詞)'}</p>
                  <div className="gallery-meta">
                    <span>{new Date(item.createdAt).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ padding: '3px 8px', fontSize: '0.76rem' }}
                      onClick={() => onRemix(item)}
                    >
                      <RotateCcw size={12} /> 套用參數
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Native Modal Lightbox with Metadata & Remix */}
      <dialog ref={dialogRef} {...({ closedby: 'any' } as any)} aria-labelledby="gallery-dialog-title">
        <div className="dialog-header">
          <h1 id="gallery-dialog-title">{selected?.workflowName || '作品詳情'}</h1>
          <form method="dialog">
            <button type="submit" className="icon-btn" aria-label="關閉詳情視窗">
              <X size={16} />
            </button>
          </form>
        </div>

        {selected && (
          <div className="dialog-body">
            <div className="lightbox-grid">
              <div className="lightbox-stage">
                {selectedMedia && selectedMediaUrl ? (
                  selectedMedia.isVideoTag ? (
                    <video src={selectedMediaUrl} controls autoPlay loop playsInline />
                  ) : (
                    <img src={selectedMediaUrl} alt={selected.prompt || '生成作品'} />
                  )
                ) : (
                  <div className="muted" style={{ padding: 32 }}>
                    {selected.error || '此任務尚未產生輸出檔案'}
                  </div>
                )}
              </div>

              <div className="composer-stack">
                <div className="field">
                  <label>提示詞 (Prompt)</label>
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 8,
                      background: 'var(--bg-surface-2)',
                      fontSize: '0.88rem',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                    }}
                  >
                    {selected.prompt || '(無)'}
                  </div>
                </div>

                <div className="param-grid">
                  <div className="field">
                    <label>運算主機</label>
                    <div className="muted">{selected.serverName}</div>
                  </div>
                  <div className="field">
                    <label>種子碼 (Seed)</label>
                    <div className="mono" style={{ fontSize: '0.84rem' }}>
                      {selected.resolvedSeed ?? '-'}
                    </div>
                  </div>
                  {selected.params?.width && (
                    <div className="field">
                      <label>解析度</label>
                      <div className="mono" style={{ fontSize: '0.84rem' }}>
                        {selected.params.width} × {selected.params.height}
                      </div>
                    </div>
                  )}
                  {selected.params?.steps && (
                    <div className="field">
                      <label>步數 / CFG</label>
                      <div className="mono" style={{ fontSize: '0.84rem' }}>
                        {selected.params.steps} steps · CFG {selected.params.cfg}
                      </div>
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      dialogRef.current?.close();
                      onRemix(selected);
                    }}
                  >
                    <RotateCcw size={14} /> 一鍵套用參數重新生成
                  </button>

                  {selectedMedia && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={savingMedia}
                        onClick={handleSaveSelected}
                      >
                        <Download size={14} /> {savingMedia ? '儲存中...' : '存到手機'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={savingMedia}
                        onClick={handleShareSelected}
                      >
                        <Share2 size={14} /> 分享
                      </button>
                    </>
                  )}

                  <button type="button" className="btn btn-sm" onClick={() => handleFavorite(selected)}>
                    <Heart size={14} fill={selected.favorite ? 'currentColor' : 'none'} />
                    {selected.favorite ? '已收藏' : '收藏'}
                  </button>

                  {selected.prompt && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        navigator.clipboard?.writeText(selected.prompt);
                        onNotify('已複製提示詞');
                      }}
                    >
                      <Copy size={14} /> 複製提示詞
                    </button>
                  )}

                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => handleDelete(selected)}
                  >
                    <Trash2 size={14} /> 刪除紀錄
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
