// Whether this computer shows the flat plan instead of the 3D map: a library computer, unless the
// librarian allowed the 3D map there. The last answer is kept, so the map does not wait for the network.

import { STORE } from "../config";
import { token, whoIs } from "../lib/access";

const KEY = `${STORE}.flat`;

function last(): boolean | null {
  try {
    const kept = localStorage.getItem(KEY);
    return kept === null ? null : kept === "1";
  } catch {
    return null;
  }
}

/** The answer now, kept for the next visit. Null without an answer. */
async function ask(): Promise<boolean | null> {
  const who = await whoIs("library").catch(() => null);
  if (!who) return null;
  const flat = !!who.flat;
  try {
    localStorage.setItem(KEY, flat ? "1" : "0");
  } catch {
    // asked again on the next visit
  }
  return flat;
}

export async function showsFlatMap(): Promise<boolean> {
  if (!token("library")) return false; // only a computer that was set up as one has something to ask about
  const kept = last();
  if (kept === null) return (await ask()) ?? false;
  void ask().then((now) => {
    if (now !== null && now !== kept && last() === now) location.reload(); // the setting changed since the last visit
  });
  return kept;
}
