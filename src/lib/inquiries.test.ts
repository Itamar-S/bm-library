import { describe, expect, test } from "vitest";
import { describeDevice, inquiryRow, sentBy, stateText, type MyInquiry } from "./inquiries";

const q: MyInquiry = {
  id: 5,
  topic: "book",
  site: false,
  body: 'איפה הספר "אבג"? <b>',
  info: "",
  sent_at: "2026-12-22T10:00:00Z",
  state: "waiting",
  note: null,
  news: false,
  answers: [],
};
const answer = { id: 1, body: "במדף", site: false, at: "2026-12-22T11:00:00Z", edited_at: null, read_at: null };

describe("a person's own inquiry", () => {
  test("what became of it", () => {
    expect(stateText(q)).toBe("ממתינה");
    expect(stateText({ state: "removed", site: false })).toBe("נמחקה על ידי הספרן");
    expect(stateText({ state: "removed", site: true })).toBe("נמחקה על ידי מפעיל האתר");
  });

  test("a waiting one can be cancelled, any other one deleted", () => {
    expect(inquiryRow(q)).toContain("ביטול הפנייה");
    expect(inquiryRow(q)).toContain("&lt;b&gt;");
    const answered = inquiryRow({
      ...q,
      state: "answered",
      answers: [answer, { ...answer, id: 2, edited_at: answer.at }],
    });
    expect(answered).toContain(">מחיקה<");
    expect(answered).not.toContain("data-waits");
    expect(answered.match(/איפה הספר/g)).toHaveLength(1); // asked once, answered twice
    expect(answered.match(/במדף/g)).toHaveLength(2);
    expect(answered).toContain("נערכה");
  });

  test("a deleted one says why, when there is a reason", () => {
    expect(inquiryRow({ ...q, state: "removed", note: "כפולה" })).toContain("כפולה");
    expect(inquiryRow({ ...q, state: "removed" })).not.toContain("הסיבה");
  });
});

test("whom a message is from", () => {
  expect(sentBy(false)).toBe("מאת הספרן");
  expect(sentBy(true, " נועם ")).toBe("מאת נועם, מפעיל האתר");
  expect(sentBy(true, " ")).toBe("מאת מפעיל האתר");
});

test("the device, in words", () => {
  const windows =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
  expect(describeDevice(windows, 1920, 945, "?book=2")).toBe("מחשב, Windows, Chrome 159, מסך 1920×945, עמוד ?book=2");
  expect(describeDevice(`${windows} Edg/159.0`, 1, 1, "", true)).toBe(
    "מחשב הספרייה, Windows, Edge 159, מסך 1×1, עמוד ראשי",
  );
  const iphone =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1";
  expect(describeDevice(iphone, 390, 700, "")).toBe("טלפון, iOS, Safari 19, מסך 390×700, עמוד ראשי");
});
