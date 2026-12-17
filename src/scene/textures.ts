import { CanvasTexture, ClampToEdgeWrapping, ImageLoader, RepeatWrapping, SRGBColorSpace, type Texture } from "three";

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A canvas to paint a texture on. It is kept in main memory: the browser may drop everything on the graphics
 * card while the tab is in the background, and the texture is uploaded from here once more.
 */
export function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d", { willReadFrequently: true })!] as const;
}

function finish(c: HTMLCanvasElement, anisotropy: number, srgb = true): Texture {
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.anisotropy = anisotropy;
  if (srgb) t.colorSpace = SRGBColorSpace;
  return t;
}

type Painter = readonly [w: number, h: number, paint: (ctx: CanvasRenderingContext2D, w: number, h: number) => void];

function sky(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, "#cfe3fb");
  g.addColorStop(0.75, "#b5d2ee");
  g.addColorStop(1, "#7fa78d");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

/**
 * Drawn stand-ins for the photographs. A content filter between the reader and the site can answer an image
 * request with a blank white picture, and then these stay on the walls.
 */
const painted: Record<string, Painter> = {
  maple: [
    256,
    512,
    (ctx, w, h) => {
      const rand = rng(7);
      ctx.fillStyle = "#c39d73";
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 260; i++) {
        ctx.fillStyle = rand() < 0.5 ? "#8a5f3614" : "#ecd0a818";
        ctx.fillRect(rand() * w, rand() * h - 60, 1 + rand() * 5, 60 + rand() * 260);
      }
    },
  ],
  plaque: [
    256,
    384,
    (ctx, w, h) => {
      ctx.fillStyle = "#b9c1c6";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#87989d";
      ctx.fillRect(20, 10, w - 40, h - 30);
      ctx.fillStyle = "#1f2c38";
      ctx.textAlign = "center";
      ctx.font = "bold 14px sans-serif";
      ctx.fillText("ספרייה זו נבנתה לזכרו של", w / 2, 38);
      ctx.font = "bold 23px sans-serif";
      ctx.fillText('סג"ם יובל הימן הי"ד', w / 2, 68);
      // The smaller inscription is out of reading range, so it stays as lines.
      [130, 0, 100, 120, 170, 160, 90, 140, 0, 110, 180, 150, 130, 150, 80, 170, 180, 90].forEach((line, i) =>
        ctx.fillRect((w - line) / 2, 88 + i * 14.5, line, 4),
      );
      for (const x of [30, w - 30]) for (const y of [20, h - 30]) ctx.fillRect(x - 4, y - 4, 8, 8);
    },
  ],
  stairs: [
    80,
    384,
    (ctx, w, h) => {
      ctx.fillStyle = "#b6c3d4";
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 14; i++) {
        const y = 118 + i * 13,
          x = Math.max(0, 62 - i * 6);
        ctx.fillStyle = "#c8c3b6";
        ctx.fillRect(x, y, w - x, 7);
        ctx.fillStyle = "#7c7a72";
        ctx.fillRect(x, y + 7, w - x, 6);
      }
      ctx.fillStyle = "#a89f90";
      ctx.fillRect(0, 300, w, h - 300);
      ctx.strokeStyle = "#39404a";
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(-4, 185);
      ctx.lineTo(w, 20);
      ctx.stroke();
    },
  ],
  landing: [
    160,
    384,
    (ctx, w, h) => {
      sky(ctx, w, 300);
      ctx.fillStyle = "#aebfce";
      ctx.fillRect(0, 300, w, h - 300);
      ctx.fillStyle = "#d9d7cb";
      ctx.fillRect(0, 0, w, 56);
      for (const x of [0, 42, 54, w - 12]) ctx.fillRect(x, 40, 10, 262);
      for (const y of [186, 292]) ctx.fillRect(0, y, w, 12);
      ctx.fillStyle = "#2f3439";
      ctx.fillRect(0, 200, w, 6);
      ctx.fillStyle = "#12937f";
      ctx.fillRect(46, 10, 44, 26);
      ctx.fillStyle = "#cfcdc4";
      ctx.fillRect(68, 64, 50, 82);
    },
  ],
  window: [
    384,
    144,
    (ctx, w, h) => {
      const rand = rng(5);
      sky(ctx, w, h);
      for (let i = 0; i < 160; i++) {
        ctx.fillStyle = rand() < 0.5 ? "#4d8a5cbb" : "#7fb38abb";
        ctx.fillRect(230 + rand() * 154, 70 + rand() * 74, 9, 6);
      }
      ctx.fillStyle = "#e7f0fb";
      for (let x = 10; x < w; x += 24) ctx.fillRect(x, 0, 7, h);
      ctx.fillRect(0, 8, w, 6);
      ctx.fillStyle = "#8d8378";
      ctx.fillRect(189, 0, 7, h);
    },
  ],
  led: [
    128,
    128,
    (ctx, w, h) => {
      const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 60);
      g.addColorStop(0, "#fffdf2");
      g.addColorStop(0.32, "#fffdf2");
      g.addColorStop(0.4, "#fffdf233");
      g.addColorStop(1, "#fffdf200");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    },
  ],
};

/** True for a picture of one flat colour: a stand-in from a filter, with nothing in it worth showing. */
function blank(image: HTMLImageElement) {
  const [, ctx] = canvas(16, 16);
  ctx.drawImage(image, 0, 0, 16, 16);
  const { data } = ctx.getImageData(0, 0, 16, 16);
  return data.every((value, i) => Math.abs(value - data[i % 4]!) < 3);
}

/** Keep the shader and sampler stable while each local WebP replaces its swatch or drawing. */
export function roomTextures(aniso: number, redraw: () => void) {
  const loader = new ImageLoader();
  return (name: string, fallback: string, srgb = true) => {
    const [w, h, paint] = painted[name] ?? [1, 1];
    const [c, ctx] = canvas(w, h);
    ctx.fillStyle = fallback;
    if (paint) paint(ctx, w, h);
    else ctx.fillRect(0, 0, 1, 1);
    const map = finish(c, aniso, srgb);
    loader.load(`${import.meta.env.BASE_URL}textures/${name}.webp`, (image) => {
      if (blank(image)) return;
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

const SHEET = 640;
const at = (x: number, y: number, w: number, h: number) =>
  [x / SHEET, 1 - (y + h) / SHEET, w / SHEET, h / SHEET] as const;
/** Where each picture lies on the sheet, in texture coordinates: left, bottom, width, height. */
export const signs = {
  board: at(4, 4, 512, 278),
  exit: at(4, 290, 256, 100),
  screen: at(268, 290, 224, 126),
  yard: at(528, 4, 108, 236),
};

/** The notice board, the exit signs, the copier screen and the dark yard behind the second exit. */
export function signsTexture(anisotropy: number): Texture {
  const [c, ctx] = canvas(SHEET, SHEET);
  const rand = rng(11);
  const box = (color: string, x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  const lines = (color: string, x: number, y: number, w: number, count: number, step: number) => {
    for (let i = 0; i < count; i++) {
      const length = w * (0.55 + rand() * 0.45);
      box(color, x + w - length, y + i * step, length, 2);
    }
  };
  // Cork, with five pinned notices. Printing is only lines: made-up words would mislead readers.
  box("#a5794b", 0, 0, 520, 286);
  for (let i = 0; i < 5000; i++)
    box(rand() < 0.5 ? "#7d552c55" : "#cfa06e55", rand() * 518, rand() * 284, 1 + rand() * 3, 1 + rand() * 2);
  for (const [x, y, w, h, kind] of [
    [36, 66, 88, 176, 0],
    [158, 46, 96, 190, 1],
    [300, 18, 122, 112, 2],
    [328, 138, 52, 56, 3],
    [306, 204, 126, 62, 4],
  ] as const) {
    box("#0004", x + 4, y + 5, w, h);
    box("#dcd9d0", x, y, w, h);
    box("#3c4048", x + w * 0.25, y + 14, w * 0.5, 5);
    if (kind === 0) lines("#70747a", x + 9, y + 32, w - 18, 17, 8);
    else if (kind === 1) {
      ctx.fillStyle = "#42474c";
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + 72, 28, 38, 0, 0, Math.PI * 2);
      ctx.fill();
      box("#a9aaa6", x + 36, y + 56, 22, 26);
      box("#7e837f", x + 14, y + 130, w - 28, 46);
      box("#565d5c", x + 14, y + 154, w - 28, 22);
    } else lines("#70747a", x + 9, y + 28, w - 18, Math.floor((h - 32) / 9), 9);
    ctx.fillStyle = "#a6362f";
    ctx.beginPath();
    ctx.arc(x + w / 2, y + 6, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
  box("#009643", 0, 286, 264, 108);
  ctx.fillStyle = "#f2ffff";
  ctx.font = "bold 74px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("יציאה", 132, 365);
  // Copier panel: a header, a grid of functions and a start key.
  box("#20344f", 264, 286, 232, 134);
  box("#dfe6ee", 268, 312, 224, 104);
  box("#8fb4dc", 276, 297, 70, 8);
  for (let i = 0; i < 8; i++) {
    const x = 276 + (i % 4) * 42,
      y = 320 + Math.floor(i / 4) * 46;
    box(["#4d86c4", "#5fa59a", "#d59a4a", "#7c8ba0"][i % 4]!, x, y, 36, 26);
    box("#f5f8fb", x + 11, y + 6, 14, 14);
    box("#5b6878", x + 5, y + 31, 26, 3);
  }
  box("#38a169", 450, 320, 34, 72);
  // Night glass: a stone pier at the left, a low stone wall and paving at the foot.
  box("#343a40", 524, 0, 116, 244);
  box("#5d6266", 524, 0, 34, 244);
  for (let y = 20; y < 180; y += 28) box("#4b5054", 524, y, 34, 2);
  box("#1c2024", 596, 34, 28, 46);
  box("#6a6a66", 558, 162, 82, 26);
  for (let i = 0; i < 40; i++) box("#4a4b48", 558 + rand() * 74, 166 + rand() * 18, 8, 3);
  box("#4c423c", 524, 188, 116, 56);
  for (let y = 196; y < 244; y += 10) box("#362f2b", 524, y, 116, 2);
  return finish(c, anisotropy);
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

/** The whole back of a stacking chair: rounded corners, and rows of round holes above a solid band. */
export function chairBackTexture(anisotropy: number): Texture {
  const [c, ctx] = canvas(256, 176);
  ctx.fillStyle = "#fff";
  ctx.roundRect(0, 0, 256, 176, [32, 32, 14, 14]);
  ctx.fill();
  ctx.globalCompositeOperation = "destination-out";
  ctx.beginPath();
  for (let row = 0; row < 5; row++)
    for (let i = 0; i < 8; i++) {
      const x = 30 + i * 28 + (row % 2 ? -6 : 6),
        y = 26 + row * 22;
      ctx.moveTo(x + 4.2, y);
      ctx.arc(x, y, 4.2, 0, Math.PI * 2);
    }
  ctx.fill();
  const back = finish(c, anisotropy);
  back.wrapS = back.wrapT = ClampToEdgeWrapping;
  return back;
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
