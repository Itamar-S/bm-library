import {
  WIDTH,
  LENGTH,
  layout,
  areas,
  doors,
  windows,
  wallRuns,
  outline,
  piers,
  carrels,
  carrelWidth,
  chairs,
  study,
  vents,
  divider,
  islands,
  DEPTH,
  RADIUS,
  PANEL,
  entrance,
  reception,
  copier,
} from "./model/room";

const rotate = (x: number, z: number, yaw: number) => `translate(${x} ${z}) rotate(${(-yaw * 180) / Math.PI})`;
const rect = (x: number, z: number, w: number, d: number, yaw = 0) =>
  `<rect transform="${rotate(x, z, yaw)}" x="${-w / 2}" y="${-d / 2}" width="${w}" height="${d}" rx=".035"/>`;
const label = (x: number, z: number, text: string) => `<text x="${x}" y="${z}" dy=".33em">${text}</text>`;

function sector(x: number, z: number, r: number, d: number, a: number, half: number) {
  const point = (radius: number, angle: number) => `${x + radius * Math.cos(angle)} ${z + radius * Math.sin(angle)}`;
  const outer = r + d / 2,
    inner = r - d / 2;
  return `<path d="M${point(outer, a - half)} A${outer} ${outer} 0 0 1 ${point(outer, a + half)} L${point(inner, a + half)} A${inner} ${inner} 0 0 0 ${point(inner, a - half)}Z"/>`;
}

// Static geometry only. No catalogue or submission text is inserted into this SVG.
export function floorPlan(shelvesFor: (id: string) => number) {
  const plan = [
    `<svg xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet" viewBox="${-WIDTH / 2 - 0.65} ${-LENGTH / 2 - 0.65} ${WIDTH + 1.3} ${LENGTH + 1.3}" aria-label="תכנית הספרייה" text-anchor="middle" font-weight="600">`,
  ];
  plan.push(`<polygon class="floor" fill="#fffdf8" points="${outline.join(" ")}"/><g fill="#48545a">`);
  for (const { x, z, width, yaw } of wallRuns) plan.push(rect(x, z, width, 0.12, yaw));
  for (const { x, z } of piers) plan.push(rect(x, z, 0.54, 0.54));
  for (const { z, w } of vents) plan.push(rect(divider, z, DEPTH, w));
  plan.push('</g><g stroke="#3985a4" stroke-width=".055" fill="#e3f5fa">');
  for (const { x, z, width, yaw } of windows) plan.push(rect(x, z, width, 0.18, yaw));
  plan.push('</g><g fill="none" stroke="#899598" stroke-width=".05">');
  for (const { x, z, yaw, width, hinge } of doors) {
    const leaf = x === entrance.x ? 0.94 : width;
    plan.push(
      `<g transform="${rotate(x, z, yaw)}"><path transform="translate(${(hinge * width) / 2} 0) scale(${-hinge} 1)" d="M0 0V${leaf} A${leaf} ${leaf} 0 0 0 ${leaf} 0"/></g>`,
    );
  }
  plan.push('</g><g fill="#ebebe5" stroke="#a2aaa9" stroke-width=".046">');
  for (const { x, z, yaw } of chairs) {
    plan.push(rect(x, z, 0.45, 0.44, yaw), rect(x + 0.2 * Math.sin(yaw), z + 0.2 * Math.cos(yaw), 0.41, 0.05, yaw));
  }
  for (const { x, z, w, d, oval } of study)
    plan.push(
      `<rect x="${x - w / 2}" y="${z - d / 2}" width="${w}" height="${d}" rx="${oval ? d / 2 : 0.06}" fill="${oval ? "#ebebe5" : "#9eb1c5"}"/>`,
    );
  for (const { x, z, pc } of carrels) {
    plan.push(rect(x, z, carrelWidth, 0.8));
    if (pc) plan.push(rect(x, z + 0.1, 0.55, 0.12));
  }
  for (const { x, z } of islands) {
    plan.push(`<circle cx="${x}" cy="${z}" r=".88"/>`);
    for (const s of [-1, 1]) plan.push(sector(x, z, RADIUS, 2 * DEPTH, (s * Math.PI) / 2, PANEL));
  }
  plan.push(
    rect(copier.x, copier.z, 0.63, 0.65),
    sector(reception.x, reception.z + 1.45, 1.865, 0.19, -Math.PI / 2, 0.85),
    sector(reception.x, reception.z, 0.85, 0.78, Math.PI / 2, Math.PI / 2 - 0.12),
  );
  plan.push('</g><g fill="#45545c" font-size=".58">');
  for (const { name, x, z } of areas) plan.push(label(x, z, name));
  plan.push(
    label(entrance.x - 2.4, entrance.z, "כניסה"),
    `<path fill="#ac6b10" d="M${entrance.x + 0.4} ${entrance.z - 0.09}h-1v-.18l-.4 .27 .4 .27v-.18h1Z"/>`,
  );
  plan.push('</g><g fill="#cfcac0" stroke="#fffdf8" stroke-width=".046">');
  const rows = new Map<string, { x: number; z: number }>();
  const numbers: string[] = [];
  for (const {
    id,
    center: { x, z },
    arc,
    angle,
    width,
    depth,
  } of layout(shelvesFor)) {
    const shape = arc
      ? sector(arc.c.x, arc.c.z, arc.r, depth, arc.phi, width / (2 * arc.r))
      : rect(x, z, width, depth, angle);
    plan.push(`<g id="${id}" aria-label="${id.toUpperCase()}"><title>${id.toUpperCase()}</title>${shape}</g>`);
    const upright = Math.atan2(Math.sin(2 * angle), Math.cos(2 * angle)) / 2;
    numbers.push(`<g transform="${rotate(x, z, upright)}">${label(0, 0, id.toUpperCase())}</g>`);
    if (id.slice(1) === "1") rows.set(id[0]!, { x, z });
  }
  plan.push('</g><g fill="#58636a" font-size=".55" direction="ltr" pointer-events="none">');
  for (const [letter, { x, z }] of rows) {
    if ("defg".includes(letter)) {
      const c = islands["de".includes(letter) ? 0 : 1]!;
      plan.push(label(c.x, c.z + ("df".includes(letter) ? 1 : -1) * RADIUS, letter.toUpperCase()));
    } else if (letter === "a") plan.push(label(x + 0.55, z, "A"));
    else if (letter === "b") plan.push(label(x + 0.59, z + 0.14, "B"));
    else if (letter === "c") plan.push(label(x, z - 0.62, "C"));
    else if (letter === "z") plan.push(label(x - 0.7, z - 0.55, "Z"));
    else if (letter === "t") plan.push(label(x + 0.98, z + 0.48, "T"));
    else plan.push(label(x - 0.99, z + DEPTH / 2, letter.toUpperCase()));
  }
  plan.push(
    `</g><g class="bay-ids" direction="ltr" fill="#273238" font-size=".21" pointer-events="none">${numbers.join("")}</g></svg>`,
  );
  return plan.join("");
}
