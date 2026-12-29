import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import { fetchMedia, mediaNeedsFetch, mediaUrl } from '../api';
import type { OutputMedia } from '../types';

interface MediaProps {
  serverId: string;
  media: OutputMedia;
  alt: string;
  className?: string;
  style?: React.CSSProperties;
  video?: React.VideoHTMLAttributes<HTMLVideoElement>;
}

/** 顯示 ComfyUI 的圖片／影片；需要驗證的主機改為進入畫面後才帶 header 下載 */
export function Media({ serverId, media, alt, className, style, video }: MediaProps) {
  const needsFetch = mediaNeedsFetch(serverId);
  const url = mediaUrl(serverId, media);
  const [blobUrl, setBlobUrl] = useState<string>();
  const imgRef = useRef<HTMLImageElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const { filename, subfolder, type } = media;

  useEffect(() => {
    const el = imgRef.current || videoRef.current;
    if (!needsFetch || !el) return;
    let cancelled = false;
    let objectUrl: string | undefined;
    const observer = new IntersectionObserver(async (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      try {
        const blob = await fetchMedia(serverId, { filename, subfolder, type });
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      } catch {
        // 讀取失敗時保留替代文字
      }
    });
    observer.observe(el);
    return () => {
      cancelled = true;
      observer.disconnect();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setBlobUrl(undefined);
    };
  }, [needsFetch, serverId, filename, subfolder, type]);

  const src = needsFetch ? blobUrl : url;
  return media.isVideoTag ? (
    <video ref={videoRef} key={url} className={className} style={style} src={src} playsInline {...video} />
  ) : (
    <img ref={imgRef} key={url} className={className} style={style} src={src} alt={alt} loading="lazy" />
  );
}
