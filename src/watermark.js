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

// A small JPEG preview (about 20–40 KB) of a photo or video, read from a file path or URL.
// ffmpeg reads only the start of a video over HTTP, so making a preview costs little transfer.
export function makeThumb(input, { video = true, width = 360 } = {}) {
  if (!canWatermarkVideo()) return Promise.reject(new Error('ffmpeg is not available on this server'));
  const args = ['-v', 'error', ...(video ? ['-ss', '0.5'] : []), '-i', input, '-frames:v', '1', '-vf', `scale='min(${width},iw)':-2`, '-q:v', '6', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'];
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), 25000);
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => (err = (err + d).slice(-1000)));
    p.on('error', reject);
    p.on('close', (code) => {
      clearTimeout(timer);
      const buf = Buffer.concat(out);
      code === 0 && buf.length ? resolve(buf) : reject(new Error(`Preview failed: ${err.trim().split('\n').pop() || code}`));
    });
  });
}

// A photo (feed post or story) as a 9:16 video with music: the photo sits on a blurred copy of
// itself with a slow zoom, and the track fades in and out. Instagram/Facebook do not let apps use
// their own music library, so the music has to be inside the video.
function runFfmpeg(args, what, timeoutMs = 150000) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    p.on('error', reject);
    p.on('close', (code) => {
      clearTimeout(timer);
      code === 0 ? resolve() : reject(new Error(`${what} failed: ${err.trim().split('\n').pop() || code}`));
    });
  });
}

export async function photoToMusicVideo(image, music, output, { seconds = 15 } = {}) {
  if (!canWatermarkVideo()) throw new Error('ffmpeg is not available on this server');
  const s = Math.min(60, Math.max(5, Number(seconds) || 15));
  const fps = 24;
  const frames = s * fps;
  // 1) One still frame: photo centred on a blurred, darkened copy of itself.
  const still = `${output}.still.jpg`;
  await runFfmpeg(
    ['-y', '-v', 'error', '-i', image, '-filter_complex', '[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=40:3,eq=brightness=-0.06[bg];[0:v]scale=1080:1920:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2', '-frames:v', '1', '-q:v', '2', still],
    'Preparing the photo',
  );
  // 2) Slow zoom over that frame + the music.
  try {
    await runFfmpeg(
      ['-y', '-v', 'error', '-loop', '1', '-framerate', String(fps), '-t', String(s), '-i', still, '-i', music, '-filter_complex',
        `[0:v]scale=1188:2112,zoompan=z='1+0.05*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1080x1920:fps=${fps},format=yuv420p[v];[1:a]atrim=0:${s},asetpts=N/SR/TB,afade=t=in:d=0.4,afade=t=out:st=${s - 1.8}:d=1.8[a]`,
        '-map', '[v]', '-map', '[a]', '-t', String(s), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', output],
      'Adding music',
    );
  } finally {
    fs.rmSync(still, { force: true });
  }
  return output;
}
