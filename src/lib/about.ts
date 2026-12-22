// "About", until the librarian writes one; and what an inquiry can be about.

export const DEFAULT_ABOUT = `באתר הזה מחפשים ספרים בקטלוג הספרייה, ורואים על המפה באיזה מדף הם עומדים.

איך שואלים ספר?
נכנסים עם השם ב"התחברות", פותחים את הדף של הספר ולוחצים "השאלה".

איך מחזירים?
מחזירים את הספר לספרייה, ולוחצים "החזרה" בדף של הספר או ב"הספרים שלי".

מצאתם תקלה, חסר לכם ספר או שיש לכם רעיון? כתבו לספרן.`;

export const TOPICS = {
  fault: "תקלה באתר",
  book: "ספר חסר או לא במקום",
  idea: "הצעה",
  other: "משהו אחר",
} as const;
export type Topic = keyof typeof TOPICS;
