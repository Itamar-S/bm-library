// "About", until the librarian writes one; and what an inquiry can be about.

export const DEFAULT_ABOUT = `## חיפוש ספר
מחפשים לפי שם, מחבר או מספר קטלוגי, ורואים על המפה באיזה מדף הספר עומד.

## השאלה והחזרה
1. נכנסים עם השם ב[התחברות](התחברות).
2. בדף של הספר לוחצים **השאלה**.
3. כשמחזירים את הספר לספרייה, לוחצים **החזרה** בדף של הספר או ב[הספרים שלי](הספרים שלי).

מצאתם תקלה, חסר לכם ספר או שיש לכם רעיון? [כתבו לספרן](פנייה).`;

export const TOPICS = {
  fault: "תקלה באתר",
  book: "ספר חסר או לא במקום",
  idea: "הצעה",
  other: "משהו אחר",
} as const;
export type Topic = keyof typeof TOPICS;
