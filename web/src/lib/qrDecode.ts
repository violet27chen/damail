import jsQR from 'jsqr';

type BarcodeDetectorLike = {
  detect: (source: ImageBitmap | HTMLImageElement) => Promise<Array<{ rawValue?: string }>>;
};
type BarcodeDetectorCtor = new (opts?: { formats?: string[] }) => BarcodeDetectorLike;

type LoadedImage = {
  source: ImageBitmap | HTMLImageElement;
  width: number;
  height: number;
  cleanup: () => void;
};

async function loadImage(file: Blob): Promise<LoadedImage> {
  if (typeof globalThis.createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fallback to HTMLImageElement below
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode image file'));
      el.src = url;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

function scanCanvas(
  source: ImageBitmap | HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
  options: { highContrast?: boolean; crisp?: boolean } = {},
): string | null {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(dw));
  canvas.height = Math.max(1, Math.round(dh));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  // 预先填充白底，避免透明背景的二维码 PNG 渲染成黑底黑码导致无法识别
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (options.crisp) ctx.imageSmoothingEnabled = false;
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  if (options.highContrast) {
    const data = imageData.data;
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
      const boosted = lum < 128 ? Math.max(0, (lum - 32) * 0.7) : Math.min(255, 128 + (lum - 128) * 1.6);
      data[i] = boosted;
      data[i + 1] = boosted;
      data[i + 2] = boosted;
    }
  }

  const result = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: 'attemptBoth',
  });
  return result?.data?.trim() || null;
}

/** 从本地图片文件识别二维码文本（优先原生 BarcodeDetector，失败回退多尺度 jsQR，全程纯前端处理） */
export async function decodeQrFromImage(file: Blob): Promise<string> {
  const loaded = await loadImage(file);
  try {
    const { source, width, height } = loaded;
    if (width <= 0 || height <= 0) throw new Error('QR_NOT_FOUND');

    // Pass 1: 原生 BarcodeDetector（Chromium / 部分新浏览器）
    const Detector = (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
    if (typeof Detector === 'function') {
      try {
        const detector = new Detector({ formats: ['qr_code'] });
        const codes = await detector.detect(source);
        const hit = codes.find((c) => typeof c.rawValue === 'string' && c.rawValue.trim().length > 0);
        if (hit?.rawValue) return hit.rawValue.trim();
      } catch {
        // Native detector unavailable or failed on this platform; fall back to jsQR
      }
    }

    const maxSide = Math.max(width, height);
    const scaleTo = (limit: number) => {
      if (maxSide <= limit) return { dw: width, dh: height };
      const ratio = limit / maxSide;
      return { dw: Math.round(width * ratio), dh: Math.round(height * ratio) };
    };

    // Pass 2: 全图（上限 1800px）
    const p1 = scaleTo(1800);
    let found = scanCanvas(source, 0, 0, width, height, p1.dw, p1.dh);
    if (found) return found;

    // Pass 3: 小图 2 倍最近邻放大
    if (maxSide < 450) {
      found = scanCanvas(source, 0, 0, width, height, width * 2, height * 2, { crisp: true });
      if (found) return found;
    }

    // Pass 4: 缩放到 1000px 再扫一次（有助于减轻噪点/抗锯齿干扰）
    const p2 = scaleTo(1000);
    if (p2.dw !== p1.dw || p2.dh !== p1.dh) {
      found = scanCanvas(source, 0, 0, width, height, p2.dw, p2.dh);
      if (found) return found;
    }

    // Pass 5: 手机竖屏截图居中裁切 80% 正方形区域
    const aspect = width / height;
    let crop: { sx: number; sy: number; sw: number; sh: number; dw: number; dh: number } | null = null;
    if (aspect > 1.25 || aspect < 0.8) {
      const side = Math.min(width, height) * 0.8;
      const sx = (width - side) / 2;
      const sy = (height - side) / 2;
      const target = Math.min(1200, Math.round(side));
      crop = { sx, sy, sw: side, sh: side, dw: target, dh: target };
      found = scanCanvas(source, crop.sx, crop.sy, crop.sw, crop.sh, crop.dw, crop.dh);
      if (found) return found;
    }

    // Pass 6: 高对比度增强重试
    const hcTarget = crop ?? { sx: 0, sy: 0, sw: width, sh: height, dw: p2.dw, dh: p2.dh };
    found = scanCanvas(source, hcTarget.sx, hcTarget.sy, hcTarget.sw, hcTarget.sh, hcTarget.dw, hcTarget.dh, {
      highContrast: true,
    });
    if (found) return found;

    throw new Error('QR_NOT_FOUND');
  } finally {
    loaded.cleanup();
  }
}
