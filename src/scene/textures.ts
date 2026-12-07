// Procedural textures drawn on canvases: no image downloads, crisp at any size.

import { CanvasTexture, RepeatWrapping, SRGBColorSpace, type Texture } from "three";

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!] as const;
}

function finish(c: HTMLCanvasElement, anisotropy: number, srgb = true): Texture {
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.anisotropy = anisotropy;
  if (srgb) t.colorSpace = SRGBColorSpace;
  return t;
}

/** Wavy grain lines over a base tone. */
function grain(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  rand: () => number,
  lines: number,
) {
  for (let i = 0; i < lines; i++) {
    const gy = y + rand() * h;
    const amp = 0.6 + rand() * 2.2;
    const freq = 0.004 + rand() * 0.02;
    const phase = rand() * 10;
    ctx.strokeStyle =
      rand() < 0.5 ? `rgba(40,22,10,${0.05 + rand() * 0.12})` : `rgba(255,220,170,${0.03 + rand() * 0.06})`;
    ctx.lineWidth = 0.5 + rand() * 1.4;
    ctx.beginPath();
    for (let gx = x; gx <= x + w; gx += 6) {
      const yy = gy + Math.sin(gx * freq + phase) * amp + Math.sin(gx * freq * 3.1) * amp * 0.3;
      if (gx === x) ctx.moveTo(gx, yy);
      else ctx.lineTo(gx, yy);
    }
    ctx.stroke();
  }
}

/** Light maple veneer, like the library's bookcases: pale, warm, fine straight grain. */
export function woodTexture(anisotropy: number): Texture {
  const S = 1024;
  const [c, ctx] = canvas(S, S);
  const rand = rng(7);
  const g = ctx.createLinearGradient(0, 0, 0, S);
  for (let i = 0; i <= 8; i++)
    g.addColorStop(i / 8, `hsl(${32 + rand() * 5}, ${50 + rand() * 10}%, ${62 + rand() * 5}%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 24; i++) {
    ctx.fillStyle =
      rand() < 0.5 ? `rgba(150,105,55,${0.03 + rand() * 0.05})` : `rgba(255,240,215,${0.04 + rand() * 0.06})`;
    ctx.fillRect(0, rand() * S, S, 4 + rand() * 30);
  }
  grain(ctx, 0, 0, S, S, rand, 220);
  return finish(c, anisotropy);
}

/** Oak-look plank floor: 20 cm x 1.2 m boards in staggered rows, each a slightly different tone. */
export function plankTexture(anisotropy: number): Texture {
  const S = 1024;
  const [c, ctx] = canvas(S, S);
  const rand = rng(13);
  const rows = 12; // tile = 2.4 m, so 20 cm rows
  const rh = S / rows;
  const len = S / 2; // 1.2 m boards
  for (let r = 0; r < rows; r++) {
    const offset = rand() * len;
    for (let x = -offset; x < S; x += len) {
      ctx.fillStyle = `hsl(${27 + rand() * 6}, ${38 + rand() * 12}%, ${56 + rand() * 9}%)`;
      ctx.fillRect(x, r * rh, len, rh);
      grain(ctx, x, r * rh, len, rh, rand, 14);
      ctx.fillStyle = "rgba(70,45,25,.35)";
      ctx.fillRect(x, r * rh, 2, rh); // butt joint
    }
    ctx.fillStyle = "rgba(70,45,25,.3)";
    ctx.fillRect(0, r * rh, S, 2);
  }
  return finish(c, anisotropy);
}

/** Sefer spine (tinted per book): leather grain, gilt bands and a title panel. */
export function spineTexture(anisotropy: number): Texture {
  const [c, ctx] = canvas(64, 256);
  const rand = rng(3);
  ctx.fillStyle = "#e6e6e6";
  ctx.fillRect(0, 0, 64, 256);
  for (let i = 0; i < 1200; i++) {
    ctx.fillStyle = `rgba(${rand() < 0.5 ? "0,0,0" : "255,255,255"},${rand() * 0.07})`;
    ctx.fillRect(rand() * 64, rand() * 256, 1 + rand() * 2, 1);
  }
  ctx.fillStyle = "#ffe9a8";
  for (const y of [16, 22, 232, 238]) ctx.fillRect(0, y, 64, 2.5);
  ctx.fillRect(10, 70, 44, 2); // title panel
  ctx.fillRect(10, 112, 44, 2);
  ctx.fillStyle = "rgba(255,233,168,.75)";
  for (let y = 80; y < 106; y += 7) ctx.fillRect(16 + rand() * 6, y, 26 + rand() * 6, 2.5);
  ctx.fillStyle = "rgba(0,0,0,.22)";
  ctx.fillRect(0, 0, 64, 8);
  ctx.fillRect(0, 248, 64, 8);
  return finish(c, anisotropy);
}

/** Scene background: a soft vertical fade instead of a flat void. */
export function backdropTexture(): Texture {
  const [c, ctx] = canvas(2, 256);
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, "#1c1f27");
  g.addColorStop(1, "#0b0d11");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 2, 256);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

export { rng };
