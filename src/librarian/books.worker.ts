// Reading and parsing the full catalog can block the desk for several frames.
import { bookText, type LibraryBook } from "../lib/books";
import { rpc } from "../lib/rest";

onmessage = async ({ data }) => {
  try {
    const { rows = [], ...result } = await rpc<{ rows?: LibraryBook[] }>("librarian_books", data);
    // Keep deserialization on the main thread small too.
    for (let i = 0; i < rows.length; i += 500) {
      const batch = rows.slice(i, i + 500);
      postMessage({ batch, index: batch.map(bookText) });
    }
    postMessage(result);
  } catch {
    postMessage(null);
  }
};
