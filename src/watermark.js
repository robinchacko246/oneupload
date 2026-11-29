// Puts the client's logo on a video with ffmpeg (photos get their logo in the browser).
import { spawn } from 'node:child_process';
import fs from 'node:fs';

let ffmpegPath = null;
try {
  ffmpegPath = (await import('ffmpeg-static')).default;
} catch {
  ffmpegPath = null;
}

export const canWatermarkVideo = () => Boolean(ffmpegPath && fs.existsSync(ffmpegPath));

// position: tl | tr | bl | br; size: logo width as a share of the video width; opacity 0–1.
export function watermarkVideo(input, logo, output, { position = 'br', size = 0.18, opacity = 0.9 } = {}) {
  if (!canWatermarkVideo()) return Promise.reject(new Error('ffmpeg is not available on this server'));
  const s = Math.min(0.5, Math.max(0.05, Number(size) || 0.18));
  const a = Math.min(1, Math.max(0.1, Number(opacity) || 0.9));
  const m = 'main_w*0.04';
  const [x, y] = {
    tl: [m, m],
    tr: [`main_w-overlay_w-${m}`, m],
    bl: [m, `main_h-overlay_h-${m}`],
    br: [`main_w-overlay_w-${m}`, `main_h-overlay_h-${m}`],
  }[position] || [`main_w-overlay_w-${m}`, `main_h-overlay_h-${m}`];
  const filter = `[1:v][0:v]scale2ref=w=main_w*${s}:h=ow*ih/iw[wm][base];[wm]format=rgba,colorchannelmixer=aa=${a}[wm2];[base][wm2]overlay=${x}:${y}:format=auto[out]`;
  const args = ['-y', '-i', input, '-i', logo, '-filter_complex', filter, '-map', '[out]', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', output];
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(output) : reject(new Error(`Adding the logo failed: ${err.split('\n').filter(Boolean).slice(-2).join(' ')}`))));
  });
}
