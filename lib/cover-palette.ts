// 从商品封面取色，生成商品头部的渐变背景。
// 只取主色和它相近的色相（避免互补色混在一起发灰），并压暗到白字清晰可读。

type Hsl = { h: number; s: number; l: number };

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const hueDistance = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

function rgbToHsl(r: number, g: number, b: number): Hsl {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const l = (max + min) / 2;
  if (!d) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s, l };
}

// 相对亮度（WCAG），用来保证白字对比度
function luminance({ h, s, l }: Hsl) {
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(8) + 0.0722 * channel(4);
}

function readable(color: Hsl): Hsl {
  // 黄色直接压暗会变成土黄绿，往琥珀色偏一点
  const h = color.h > 38 && color.h < 70 ? 30 + (color.h - 38) * 0.2 : color.h;
  const out = { h, s: clamp(color.s, 0.5, 0.85), l: clamp(color.l, 0.18, 0.42) };
  while (1.05 / (luminance(out) + 0.05) < 4.5 && out.l > 0.1) out.l -= 0.01;
  return out;
}

const css = ({ h, s, l }: Hsl) => `hsl(${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`;

export function gradientFromPixels(pixels: Uint8ClampedArray): string {
  const buckets = Array.from({ length: 24 }, () => ({ weight: 0, x: 0, y: 0, s: 0, l: 0 }));
  let opaque = 0, colored = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3]! < 128) continue;
    opaque++;
    const { h, s, l } = rgbToHsl(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!);
    if (s < 0.2 || l < 0.08 || l > 0.92) continue;
    colored++;
    const weight = s * (1 - Math.abs(l - 0.5)) + 0.2;
    const bucket = buckets[Math.floor(h / 15) % 24]!;
    bucket.weight += weight;
    bucket.x += Math.cos((h * Math.PI) / 180) * weight;
    bucket.y += Math.sin((h * Math.PI) / 180) * weight;
    bucket.s += s * weight;
    bucket.l += l * weight;
  }
  // 黑白灰为主的图片：用中性渐变
  if (!opaque || colored / opaque < 0.04) return "linear-gradient(115deg, hsl(220 14% 14%), hsl(220 10% 34%))";

  const ranked = buckets
    .filter((b) => b.weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .map((b) => ({ weight: b.weight, h: ((Math.atan2(b.y, b.x) * 180) / Math.PI + 360) % 360, s: b.s / b.weight, l: b.l / b.weight }));
  const main = ranked[0]!;
  const picked: Hsl[] = [main];
  for (const c of ranked.slice(1)) {
    if (picked.length === 3) break;
    const near = hueDistance(c.h, main.h) <= 80;
    const distinct = picked.every((p) => hueDistance(p.h, c.h) >= 20);
    if (near && distinct && c.weight >= main.weight * 0.08) picked.push(c);
  }
  // 只有一种颜色时，用同色系的深色配出层次
  if (picked.length === 1) picked.push({ h: (main.h + 335) % 360, s: main.s, l: main.l * 0.55 });

  const stops = picked.map(readable).sort((a, b) => luminance(a) - luminance(b));
  return `linear-gradient(115deg, ${stops.map(css).join(", ")})`;
}

// 返回 null 表示读不到像素（例如图片跨域且没有 CORS 头），页面会保留模糊封面作为背景
export async function coverGradient(src: string): Promise<string | null> {
  if (typeof window === "undefined" || !src) return null;
  let objectUrl = "";
  try {
    const url = new URL(src, window.location.href);
    const sameOrigin = url.protocol === "data:" || url.origin === window.location.origin;
    // 跨域图片绕过缓存重新请求，避免拿到不带 CORS 头的旧缓存
    const response = await fetch(url, sameOrigin ? undefined : { mode: "cors", cache: "reload" });
    if (!response.ok) return null;
    objectUrl = URL.createObjectURL(await response.blob());
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 40;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(image, 0, 0, 40, 40);
    return gradientFromPixels(context.getImageData(0, 0, 40, 40).data);
  } catch {
    return null;
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}
