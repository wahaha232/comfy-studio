import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';

let notifPermissionRequested = false;

export async function ensureNotificationPermission(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const current = await LocalNotifications.checkPermissions();
    if (current.display === 'granted') return true;
    if (!notifPermissionRequested) {
      notifPermissionRequested = true;
      const req = await LocalNotifications.requestPermissions();
      return req.display === 'granted';
    }
    return false;
  } catch {
    return false;
  }
}

export async function sendJobNotification(title: string, body: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    const granted = await ensureNotificationPermission();
    if (!granted) return;
    await LocalNotifications.schedule({
      notifications: [
        {
          id: Math.floor(Date.now() % 2_000_000_000),
          title,
          body: body.slice(0, 140),
          schedule: { at: new Date(Date.now() + 100) },
        },
      ],
    });
  } catch {
    // ignore notification errors
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = String(reader.result || '');
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function sanitizeFilename(name: string): string {
  const base = name.split('/').pop() || `comfystudio_${Date.now()}.png`;
  return base.replace(/[^a-zA-Z0-9._-]/g, '_');
}

/**
 * Save generated image/video to the phone's storage (Documents/ComfyStudio or Pictures/ComfyStudio).
 */
export async function saveMediaToDevice(url: string, filename: string): Promise<string> {
  const safeName = sanitizeFilename(filename);

  if (!Capacitor.isNativePlatform()) {
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return safeName;
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`下載檔案失敗 (HTTP ${res.status})`);
  const blob = await res.blob();
  const base64 = await blobToBase64(blob);

  const relPath = `ComfyStudio/${safeName}`;
  await Filesystem.writeFile({
    path: relPath,
    data: base64,
    directory: Directory.Documents,
    recursive: true,
  });

  return `Documents/${relPath}`;
}

/**
 * Share generated image/video using Android native Share Sheet (LINE, IG, Photos, etc.).
 */
export async function shareMediaFile(url: string, filename: string, text?: string): Promise<void> {
  const safeName = sanitizeFilename(filename);

  if (!Capacitor.isNativePlatform()) {
    if (navigator.share) {
      await navigator.share({ title: 'ComfyStudio 作品', text: text || '', url });
      return;
    }
    throw new Error('目前瀏覽器不支援系統分享');
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`讀取檔案失敗 (HTTP ${res.status})`);
  const blob = await res.blob();
  const base64 = await blobToBase64(blob);

  const cached = await Filesystem.writeFile({
    path: `share_${Date.now()}_${safeName}`,
    data: base64,
    directory: Directory.Cache,
  });

  await Share.share({
    title: 'ComfyStudio 作品',
    text: text ? text.slice(0, 200) : '使用 ComfyStudio 生成',
    files: [cached.uri],
    dialogTitle: '分享作品',
  });
}

/**
 * Open Android camera to take a photo directly for img2img / img2vid.
 */
export async function capturePhotoAsFile(): Promise<File | null> {
  if (!Capacitor.isNativePlatform()) {
    return null;
  }

  const photo = await Camera.getPhoto({
    source: CameraSource.Camera,
    resultType: CameraResultType.Base64,
    quality: 92,
    correctOrientation: true,
  });

  if (!photo.base64String) return null;
  const format = photo.format || 'jpeg';
  const binary = atob(photo.base64String);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const mime = `image/${format === 'jpg' ? 'jpeg' : format}`;
  return new File([bytes], `camera_${Date.now()}.${format}`, { type: mime });
}
