import {
  BoxGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Object3D,
  type Scene,
} from "three";
import { BINDINGS, rng, spineTexture } from "../textures";
import { shelfBottom, carrels, BOARD, DEPTH, type Column } from "./room";

export async function buildBooks(scene: Scene, columns: Column[], aniso: number, pause: () => Promise<void>) {
  const rand = rng(42);
  const matrices: Matrix4[] = [];
  const bindings: number[] = [];
  const openBacks: Matrix4[] = [];
  const book = new Object3D();
  for (const col of columns) {
    const { center, arc, angle, gap, width } = col;
    const open = /^[h-s]/.test(col.id);
    // Space volumes by the shortest radius, so even their inside corners clear.
    const radius = arc ? arc.r - DEPTH / 2 : 1;
    const span = (width - 2 * BOARD - 0.012) * (arc ? radius / arc.r : 1);
    for (let k = 0; k < col.shelves; k++) {
      // Several lower decks in the steel aisles are empty.
      if (col.steel && k < 2 && rand() < 0.19) continue;
      if ((col.id === "r5" || col.id === "r6") && k < 4) continue;
      const base = shelfBottom(col, col.shelves - k);
      let x = -span / 2 + 0.01 * rand();
      const end = x + span * (rand() < 0.065 ? 0.42 : 0.83 + rand() * 0.155);
      while (end - x > 0.024) {
        const count = rand() < 0.46 ? 3 + Math.floor(rand() * 7) : 1;
        const t = Math.min(end - x, 0.024 + rand() * 0.036);
        const h = Math.min(gap - BOARD - 0.018, 0.19 + rand() * 0.14);
        const depth = 0.16 + rand() * 0.09;
        const z = col.depth / 2 - depth / 2 - 0.021 - rand() * 0.038;
        const binding = Math.floor(rand() * BINDINGS);
        for (let j = 0; j < count && x + t <= end + 1e-9; j++) {
          // Reserve the full tilted footprint so adjacent volumes never overlap.
          const lean = !arc && count === 1 && rand() < 0.2 ? Math.min(0.14, (end - x - t) / h) : 0;
          const extra = h * Math.sin(lean);
          const offset = x + (t + extra) / 2;
          if (arc) {
            const a = arc.phi + offset / radius;
            const r = arc.r + arc.face * z;
            book.position.set(arc.c.x + r * Math.cos(a), base + h / 2, arc.c.z + r * Math.sin(a));
            book.rotation.y = angle - offset / radius;
          } else {
            book.position
              .set(offset, base + h / 2, z)
              .applyAxisAngle(book.up, angle)
              .add(center);
            book.rotation.y = angle;
          }
          book.rotation.z = -lean;
          book.position.y += (t * Math.sin(lean) + h * (Math.cos(lean) - 1)) / 2;
          book.scale.set(t, h, depth);
          book.updateMatrix();
          matrices.push(book.matrix.clone());
          bindings.push(binding);
          if (open) openBacks.push(matrices.at(-1)!);
          x += t + extra + 0.0015;
        }
      }
    }
    await pause();
  }
  // Reference books on the shelf above each desk share the atlas, but have no catalogue IDs.
  for (const { x, z, yaw, w, d, books } of carrels) {
    const count = books + Math.floor(rand() * (books ? 10 : 4)),
      back = d / 2 - 0.19;
    for (let i = 0; i < count; i++) {
      const height = 0.21 + rand() * 0.1;
      const u = 0.06 - w / 2 + i * 0.045;
      book.position.set(
        x + u * Math.cos(yaw) - back * Math.sin(yaw),
        1.26 + height / 2,
        z - u * Math.sin(yaw) - back * Math.cos(yaw),
      );
      book.rotation.set(0, yaw, 0);
      book.scale.set(0.044, height, 0.22);
      book.updateMatrix();
      matrices.push(book.matrix.clone());
      bindings.push(Math.floor(rand() * BINDINGS));
    }
  }
  // Books per 5 m floor cell, so cells off screen are skipped
  const box = new BoxGeometry(1, 1, 1); // faces: +x, -x, +y, -y, +z, -z
  const faces = (keep: number[]) => {
    const g = box.clone();
    const idx = g.index!.array;
    g.setIndex(keep.flatMap((f) => Array.from(idx.slice(f * 6, f * 6 + 6))));
    g.clearGroups();
    return g;
  };
  // Page edges are visible from the opposite aisle through the open steel frames.
  const pages = new InstancedMesh(faces([5]), new MeshStandardMaterial({ color: "#d4c7ab" }), openBacks.length);
  openBacks.forEach((matrix, i) => pages.setMatrixAt(i, matrix));
  scene.add(pages);
  const geo = faces([0, 1, 2, 4]);
  box.dispose();
  const mat = new MeshStandardMaterial({ map: spineTexture(aniso), roughness: 0.78, metalness: 0.02 });
  // Bias grazing book faces by half a pixel so they cannot bleed through aisle walls.
  mat.polygonOffset = true;
  mat.polygonOffsetFactor = 0.5;
  // Keep titles on the spine, paper on top and plain leather on the sides.
  const uv = geo.getAttribute("uv");
  for (let i = 0; i < uv.count; i++) {
    const face = Math.floor(i / 4);
    const v = face === 4 ? 68 + uv.getY(i) * 440 : face === 2 ? 4 + uv.getY(i) * 24 : 46;
    uv.setXY(i, (0.04 + uv.getX(i) * 0.92) / BINDINGS, v / 512);
  }
  // Offset the atlas per instance without splitting the batch by binding.
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader =
      "attribute float bindingOffset;\n" +
      shader.vertexShader.replace("#include <uv_vertex>", "#include <uv_vertex>\n vMapUv.x += bindingOffset;");
  };
  const CELL = 5;
  const cells = new Map<string, number[]>();
  matrices.forEach((mx, i) => {
    const key = `${Math.floor(mx.elements[12]! / CELL)},${Math.floor(mx.elements[14]! / CELL)}`;
    const ids = cells.get(key);
    if (ids) ids.push(i);
    else cells.set(key, [i]);
  });
  for (const ids of cells.values()) {
    const cell = geo.clone();
    cell.setAttribute(
      "bindingOffset",
      new InstancedBufferAttribute(
        Float32Array.from(ids, (id) => bindings[id]! / BINDINGS),
        1,
      ),
    );
    const mesh = new InstancedMesh(cell, mat, ids.length);
    ids.forEach((id, k) => {
      mesh.setMatrixAt(k, matrices[id]!);
    });
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    scene.add(mesh);
    await pause();
  }
}
