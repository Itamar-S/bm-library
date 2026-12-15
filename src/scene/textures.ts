import { CanvasTexture, ImageLoader, RepeatWrapping, SRGBColorSpace, type Texture } from "three";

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

/** Keep the shader and sampler stable while each local WebP replaces its one-pixel swatch. */
export function roomTextures(aniso: number, redraw: () => void) {
  const loader = new ImageLoader();
  return (name: string, fallback: string, srgb = true) => {
    const [c, ctx] = canvas(1, 1);
    ctx.fillStyle = fallback;
    ctx.fillRect(0, 0, 1, 1);
    const map = finish(c, aniso, srgb);
    loader.load(`${import.meta.env.BASE_URL}textures/${name}.webp`, (image) => {
      map.dispose(); // WebGL immutable storage must be reallocated at the decoded size.
      map.image = image;
      map.needsUpdate = true;
      redraw();
    });
    return map;
  };
}

/**
 * Each binding occupies one atlas column. The bottom two swatches are cover and page edges.
 * Spines carry gilt bands and an empty title panel, no words: made-up titles would mislead readers.
 */
const bindings = [
  "#271f1f",
  "#551623",
  "#152443",
  "#20191a",
  "#16362d",
  "#dfd5bf",
  "#412923",
  "#191a22",
  "#69282b",
  "#31211b",
  "#24202a",
  "#26354b",
] as const;
export const BINDINGS = bindings.length;

export function spineTexture(anisotropy: number): Texture {
  const [c, ctx] = canvas(80 * BINDINGS, 512);
  const rand = rng(3);
  ctx.textAlign = "center";
  ctx.font = "bold 21px serif";
  bindings.forEach((cover, i) => {
    ctx.fillStyle = cover;
    ctx.fillRect(0, 0, 80, 512);
    const leather = ctx.createLinearGradient(0, 0, 80, 0);
    leather.addColorStop(0, "#000b");
    leather.addColorStop(0.2, "#ffffff20");
    leather.addColorStop(0.65, "#ffffff00");
    leather.addColorStop(1, "#000a");
    ctx.fillStyle = leather;
    ctx.fillRect(0, 0, 80, 448);
    for (let j = 0; j < 1500; j++) {
      ctx.fillStyle = rand() < 0.5 ? "#ffffff10" : "#00000017";
      ctx.fillRect(rand() * 80, rand() * 448, 2, 2);
    }
    const y = 58 + (i % 4) * 24;
    ctx.fillStyle = ctx.strokeStyle = i === 5 ? "#603434" : "#d5ac63";
    for (const line of [16, 22, y, y + 70, 340, 346, 424]) ctx.fillRect(3, line, 74, 2);
    ctx.strokeRect(7, y + 5, 66, 60);
    ctx.fillText("✦", 40, 285, 44);
    const pages = ctx.createLinearGradient(8, 0, 72, 0);
    pages.addColorStop(0, "#726552");
    pages.addColorStop(0.8, "#bcad93");
    pages.addColorStop(1, "#88775f");
    ctx.fillStyle = pages;
    ctx.fillRect(8, 480, 64, 32);
    ctx.translate(80, 0);
  });
  return finish(c, anisotropy);
}

export function exitTexture() {
  const [c, ctx] = canvas(256, 96);
  ctx.fillStyle = "#009643";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#f2ffff";
  ctx.font = "bold 74px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("יציאה", 128, 71);
  return finish(c, 1);
}

/** Repeated slots in a powder-coated upright. */
export function uprightTexture(anisotropy: number): Texture {
  const [c, ctx] = canvas(64, 64);
  ctx.fillStyle = "#cbbc9e";
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = "#fff2d5";
  ctx.fillRect(18, 30, 28, 9);
  ctx.fillStyle = "#473d32";
  ctx.fillRect(18, 28, 28, 8);
  const t = finish(c, anisotropy);
  t.repeat.y = 48;
  return t;
}

export function chairMeshTexture(): Texture {
  const [c, ctx] = canvas(16, 16);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, 16, 16);
  ctx.clearRect(4, 4, 8, 8);
  const mesh = finish(c, 1);
  mesh.repeat.set(40, 48);
  return mesh;
}

/** Scene background: a soft vertical fade instead of a flat void. */
export function backdropTexture(): Texture {
  const [c, ctx] = canvas(2, 256);
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, "#414956");
  g.addColorStop(1, "#1c222c");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 2, 256);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

export { rng };
