// The diagram supplies catalogue order and the entrance. The joinery has its own dimensions.
import { COLUMN_ID } from "../lib/shelves";

export interface Plan {
  columns: string[];
  entrance: number;
}

export function parsePlan(svgText: string): Plan {
  const svg = new DOMParser().parseFromString(svgText, "image/svg+xml").documentElement;
  const height = Number(svg.getAttribute("viewBox")?.split(/[\s,]+/)[3] ?? 2221);
  const door = svg.querySelector("#entrance");
  const entrance = door ? (Number(door.getAttribute("y")) + Number(door.getAttribute("height")) / 2) / height : 0.955;
  const columns = Array.from(svg.querySelectorAll("[id]"), (node) => node.id.toLowerCase()).filter((id) =>
    COLUMN_ID.test(id),
  );
  return { columns, entrance };
}
