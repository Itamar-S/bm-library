-- Stage 2: the library's sections, sub-sections and the parts inside them.
--
-- The whole tree is one small JSON document; every change adds a version, so undo is the version
-- before. Books are not linked to it: a book's number says where it belongs.
--   [{"n": 5, "name": "...", "subs": [{"from": 560, "to": 560, "name": "...", "parts": [{"start": "560.30", "name": "..."}]}]}]

create table app.section_trees (
  id bigint generated always as identity primary key,
  audit_id bigint references app.audit (id),
  tree jsonb not null,
  at timestamptz not null default now()
);
alter table app.section_trees enable row level security;

-- Sections 1-9 in order; sub-sections inside their section's hundred, in order and apart; parts
-- inside their sub-section, in order.
create function app.sections_ok(p_tree jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare s jsonb; b jsonb; p jsonb; v_n int := 0; v_last int; v_from int; v_to int; v_start text;
begin
  if p_tree is null or jsonb_typeof(p_tree) <> 'array' or jsonb_array_length(p_tree) not between 1 and 9
     or octet_length(p_tree::text) > 300000 then return false; end if;
  for s in select * from jsonb_array_elements(p_tree) loop
    if (s ->> 'n')::int not between v_n + 1 and 9 or length(trim(s ->> 'name')) not between 1 and 200
       or jsonb_typeof(s -> 'subs') <> 'array' then return false; end if;
    v_n := (s ->> 'n')::int;
    v_last := v_n * 100 - 1;
    for b in select * from jsonb_array_elements(s -> 'subs') loop
      v_from := (b ->> 'from')::int; v_to := (b ->> 'to')::int;
      if v_from <= v_last or v_to < v_from or v_to > v_n * 100 + 99
         or length(trim(b ->> 'name')) not between 1 and 200 or jsonb_typeof(b -> 'parts') <> 'array' then return false; end if;
      if v_from is null or v_to is null or b ->> 'name' is null or b -> 'parts' is null then return false; end if;
      v_last := v_to;
      v_start := '';
      for p in select * from jsonb_array_elements(b -> 'parts') loop
        if p ->> 'start' is null or p ->> 'name' is null or p ->> 'start' !~ '^\d{3}\.\d{2,3}$'
           or left(p ->> 'start', 3)::int not between v_from and v_to
           or (p ->> 'start') collate "C" <= v_start collate "C"
           or length(trim(p ->> 'name')) not between 1 and 200 then return false; end if;
        v_start := p ->> 'start';
      end loop;
    end loop;
    if s ->> 'n' is null or s ->> 'name' is null or s -> 'subs' is null then return false; end if;
  end loop;
  return true;
exception when data_exception then return false;
end $$;

-- The newest tree. With p_known, the tree is left out when nothing changed.
create function public.sections(p_known bigint default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version', id, 'tree', case when id is distinct from p_known then tree end)
  from app.section_trees order by id desc limit 1;
$$;

-- p_base: the version the change was made on, so two librarians cannot overwrite each other.
create function public.save_sections(p_token text, p_base bigint, p_tree jsonb, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_id bigint;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if not app.sections_ok(p_tree) then return '{"error":"bad_request"}'; end if;
  perform pg_advisory_xact_lock(7202);
  if p_base is distinct from (select max(id) from app.section_trees) then return '{"error":"stale"}'; end if;
  insert into app.section_trees (audit_id, tree)
  values (app.begin_action(s, 'save_sections', jsonb_build_object('note', left(p_note, 200))), p_tree)
  returning id into v_id;
  return jsonb_build_object('version', v_id);
end $$;

-- ------------------------------------------------------------------ undo, now for sections too

create or replace function public.undo_action(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare s app.sessions := app.session_of(p_token); a app.audit;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  select * into a from app.audit where id = p_id for update;
  if a.id is null or a.action not in ('save_shelves', 'import_books', 'save_sections') then return '{"error":"not_found"}'; end if;
  if a.undone_at is not null then return '{"error":"already_undone"}'; end if;

  if a.action = 'save_shelves' then
    if exists (select 1 from app.audit b where b.id > a.id and b.action = 'save_shelves' and b.undone_at is null
               and b.detail ->> 'column' = a.detail ->> 'column') then
      return '{"error":"newer_change"}';
    end if;
    -- Removes exactly the rows this save added, so the rows before them count again
    delete from public.shelf_submissions
    where id in (select (r ->> 'id')::uuid from jsonb_array_elements(a.detail -> 'rows') r);
    perform app.log(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action, 'column', a.detail ->> 'column'));
  elsif a.action = 'save_sections' then
    perform pg_advisory_xact_lock(7202);
    if exists (select 1 from app.audit b where b.id > a.id and b.action = 'save_sections' and b.undone_at is null) then
      return '{"error":"newer_change"}';
    end if;
    -- The version from just before this change becomes the newest one
    insert into app.section_trees (audit_id, tree)
    select app.begin_action(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action, 'note', a.detail ->> 'note')), t.tree
    from app.section_trees t
    where t.id < (select id from app.section_trees where audit_id = a.id)
    order by t.id desc limit 1;
  else
    perform pg_advisory_xact_lock(7201);
    if exists (select 1 from app.book_history mine
               join app.book_history later on later.book_id = mine.book_id and later.audit_id > mine.audit_id
               join app.audit b on b.id = later.audit_id
               where mine.audit_id = a.id and b.undone_at is null and b.action <> 'undo') then
      return '{"error":"newer_change"}';
    end if;
    perform app.begin_action(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action, 'file', a.detail ->> 'file'));
    update public.books set deleted_at = now()
    where id in (select book_id from app.book_history where audit_id = a.id and old is null);
    update public.books b set
      code = o.code, title = o.title, honorific = o.honorific, first_name = o.first_name, family = o.family,
      nickname = o.nickname, contributors = o.contributors, publisher = o.publisher, city = o.city, year = o.year,
      vols = o.vols, copies = o.copies, rare = o.rare, section = o.section, subsection = o.subsection,
      in_book = o.in_book, in_book_code = o.in_book_code, bet = o.bet, notes = o.notes, parent_id = o.parent_id,
      alias = o.alias, deleted_at = o.deleted_at
    from app.book_history h cross join lateral jsonb_populate_record(null::public.books, h.old) o
    where h.audit_id = a.id and h.old is not null and b.id = h.book_id;
  end if;
  update app.audit set undone_at = now() where id = a.id;
  return '{"ok":true}';
end $$;

revoke all on function app.sections_ok(jsonb) from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['sections(bigint)', 'save_sections(text,bigint,jsonb,text)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;

-- The library's list, as received in December 2026 (the same as src/lib/sections-default.json)
insert into app.section_trees (tree) values ('[{"n":1,"name":"מקרא","subs":[{"from":100,"to":100,"name":"מהדורות תנ\"ך","parts":[]},{"from":102,"to":102,"name":"מהדורות תנ\"ך חלקיות","parts":[]},{"from":104,"to":104,"name":"מסורה","parts":[]},{"from":106,"to":106,"name":"טעמי המקרא","parts":[]},{"from":108,"to":108,"name":"תרגומים","parts":[]},{"from":110,"to":110,"name":"\"מקראות גדולות\"","parts":[]},{"from":115,"to":115,"name":"\"חוק לישראל\"","parts":[]},{"from":120,"to":120,"name":"פירושי ראשונים לתורה","parts":[]},{"from":125,"to":125,"name":"ליקוטי ראשונים לתורה","parts":[]},{"from":130,"to":130,"name":"פירושי אחרונים לתורה","parts":[]},{"from":138,"to":138,"name":"פירושים לפירושי הראשונים לתורה","parts":[]},{"from":140,"to":140,"name":"ספרי עזר ללימוד תורה","parts":[]},{"from":145,"to":145,"name":"ליקוטי אחרונים לתורה","parts":[]},{"from":146,"to":146,"name":"ליקוטי אחרונים לתורה","parts":[]},{"from":147,"to":147,"name":"ליקוטי אחרונים לתורה","parts":[]},{"from":155,"to":155,"name":"פרפראות לתורה","parts":[]},{"from":160,"to":160,"name":"פירושי ראשונים לנ\"ך","parts":[]},{"from":164,"to":164,"name":"ליקוטי ראשונים לנ\"ך","parts":[]},{"from":165,"to":165,"name":"פירושי אחרונים לנ\"ך","parts":[]},{"from":170,"to":170,"name":"פירושי ההפטרות","parts":[]},{"from":174,"to":174,"name":"ספרי עזר ללימוד נ\"ך","parts":[]},{"from":175,"to":175,"name":"ליקוטי אחרונים לנ\"ך","parts":[]},{"from":180,"to":180,"name":"ספרים כלליים על תנ\"ך","parts":[]},{"from":195,"to":195,"name":"ספרות בתר-תנכית","parts":[]}]},{"n":2,"name":"משנה תלמוד ומדרש","subs":[{"from":200,"to":200,"name":"משנה - מהדורות","parts":[]},{"from":202,"to":202,"name":"משנה עם פירושים","parts":[]},{"from":204,"to":204,"name":"פירושי ראשונים למשנה","parts":[]},{"from":206,"to":206,"name":"פירושי אחרונים למשנה","parts":[{"start":"206.00","name":"פירושי אחרונים למשנה"},{"start":"206.50","name":"פירושים למשנה - מפרשים חדשים (קהתי, אלבק וכד'')"}]},{"from":208,"to":208,"name":"פירושי ראשונים למסכת אבות","parts":[{"start":"208.00","name":"פירושי ראשונים למסכת אבות"},{"start":"208.30","name":"פירושי אחרונים למסכת אבות"}]},{"from":209,"to":209,"name":"ליקוטי אחרונים למסכת אבות","parts":[]},{"from":215,"to":215,"name":"תוספתא ומפרשיה","parts":[]},{"from":218,"to":218,"name":"אבות דרבי נתן","parts":[]},{"from":220,"to":220,"name":"תלמוד ירושלמי","parts":[]},{"from":222,"to":222,"name":"פירושי ראשונים לירושלמי","parts":[]},{"from":224,"to":224,"name":"פירושי אחרונים לירושלמי","parts":[]},{"from":230,"to":230,"name":"תלמוד בבלי","parts":[{"start":"230.00","name":"תלמוד בבלי"},{"start":"230.10","name":"דקדוקי סופרים ומסכתות ע\"פ כתבי יד"},{"start":"230.30","name":"תלמוד בבלי עם פירושים"}]},{"from":235,"to":235,"name":"אגדות הש\"ס (בבלי וירושלמי)","parts":[]},{"from":240,"to":240,"name":"מסכתות קטנות וברייתות","parts":[]},{"from":245,"to":245,"name":"ספרים כלליים על ספרות התלמוד","parts":[]},{"from":249,"to":249,"name":"ספרים כלליים על האגדה","parts":[]},{"from":250,"to":250,"name":"מדרשי הלכה","parts":[]},{"from":255,"to":255,"name":"פירושים למדרשי הלכה","parts":[]},{"from":258,"to":258,"name":"אסופות מדרשי הלכה לתורה","parts":[]},{"from":259,"to":259,"name":"ספרים על דרכי מדרש ההלכה","parts":[]},{"from":260,"to":260,"name":"מדרשי אגדה לתורה (או לתנ\"ך)","parts":[]},{"from":265,"to":265,"name":"מדרשי אגדה לפרקי תורה (תנ\"ך)","parts":[]},{"from":268,"to":268,"name":"פירושים למדרשי אגדה לתורה","parts":[]},{"from":270,"to":270,"name":"אסופות מדרשי אגדה לתורה","parts":[]},{"from":274,"to":274,"name":"פירושים לאסופות מדרשים לתורה","parts":[]},{"from":275,"to":275,"name":"מדרשי אגדה לנ\"ך","parts":[]},{"from":276,"to":276,"name":"פירושים למדרשי אגדה לנ\"ך","parts":[]},{"from":278,"to":278,"name":"אסופות מדרשי אגדה לנ\"ך","parts":[]},{"from":280,"to":280,"name":"מדרשים כלליים (לא על סדר תנ\"ך)","parts":[]}]},{"n":3,"name":"ראשונים - תלמוד והלכה","subs":[{"from":300,"to":300,"name":"מנין המצוות","parts":[]},{"from":302,"to":302,"name":"ספרי כללים","parts":[]},{"from":305,"to":305,"name":"גאונים - חיבורים ושו\"ת","parts":[]},{"from":309,"to":309,"name":"חיבורי ראשונים - קדמוני ספרד והמזרח","parts":[]},{"from":310,"to":310,"name":"חיבורי ראשונים - ספרד ומזרח","parts":[]},{"from":320,"to":320,"name":"חיבורי ראשונים - פרובנס","parts":[]},{"from":330,"to":330,"name":"חיבורי ראשונים - אשכנז וצרפת","parts":[]},{"from":335,"to":335,"name":"חיבורי ראשונים - איטליה","parts":[]},{"from":340,"to":340,"name":"שו\"ת ראשוני ספרד וארצות המזרח","parts":[]},{"from":342,"to":342,"name":"שו\"ת ראשוני ספרד וארצות המזרח","parts":[]},{"from":345,"to":345,"name":"שו\"ת ראשוני אשכנז","parts":[]},{"from":346,"to":346,"name":"שו\"ת ראשוני פרובנס","parts":[]},{"from":348,"to":348,"name":"שו\"ת ראשוני איטליה","parts":[]},{"from":350,"to":350,"name":"ראשונים (כולל גאונים) על הש\"ס - ספרד+פרובנס","parts":[]},{"from":351,"to":351,"name":"ראשונים (כולל גאונים) על הש\"ס - בעלי התוספות, אשכנז ופרובנס","parts":[]},{"from":352,"to":352,"name":"ראשונים (כולל גאונים) על הש\"ס","parts":[]},{"from":355,"to":355,"name":"ליקוטים מפירושי ראשונים על הש\"ס","parts":[{"start":"355.00","name":"ליקוטים מפירושי ראשונים על הש\"ס"},{"start":"355.50","name":"ליקוטים של ראשון מתוך חיבוריו"}]},{"from":360,"to":360,"name":"ראשונים על מסכת ברכות וסדר מועד","parts":[]},{"from":370,"to":370,"name":"ראשונים על סדר נשים","parts":[]},{"from":380,"to":380,"name":"ראשונים על סדר נזיקין","parts":[]},{"from":390,"to":390,"name":"ראשונים על סדר קדשים ומסכת נידה","parts":[]},{"from":395,"to":395,"name":"ראשונים על אגדות הש\"ס","parts":[]}]},{"n":4,"name":"אחרונים - חיבורים למדניים","subs":[{"from":400,"to":400,"name":"חיבורים על מנין המצוות","parts":[]},{"from":410,"to":410,"name":"כללי תלמוד והלכה","parts":[]},{"from":420,"to":420,"name":"חיבורים על הרמב\"ם","parts":[]},{"from":421,"to":421,"name":"חיבורים על הרמב\"ם","parts":[]},{"from":430,"to":430,"name":"חיבורים על עניני סדר זרעים","parts":[]},{"from":440,"to":440,"name":"חיבורים על עניני ברכות ומועד","parts":[]},{"from":441,"to":441,"name":"חיבורים על עניני ברכות ומועד","parts":[]},{"from":450,"to":450,"name":"חיבורים על עניני סדר נשים","parts":[]},{"from":460,"to":460,"name":"חיבורים על עניני סדר נזיקין","parts":[]},{"from":465,"to":465,"name":"חיבורים על עניני מדינה והנהגה ציבורית","parts":[]},{"from":470,"to":470,"name":"חיבורים על עניני קדשים וטהרות","parts":[]},{"from":480,"to":480,"name":"חיבורים על ענינים שונים בש\"ס","parts":[]},{"from":481,"to":481,"name":"חיבורים על ענינים שונים בש\"ס","parts":[]},{"from":482,"to":482,"name":"חיבורים על ענינים שונים בש\"ס","parts":[]},{"from":483,"to":483,"name":"חיבורים על ענינים שונים בש\"ס","parts":[]},{"from":488,"to":488,"name":"הדרנים לש\"ס","parts":[]}]},{"n":5,"name":"אחרונים - חיבורים הלכתיים","subs":[{"from":500,"to":500,"name":"שו\"ת אחרונים עד שנת ת\"ק","parts":[]},{"from":505,"to":505,"name":"שו\"ת אחרונים שנות תק\"א - ת\"ש (קלאסיים)","parts":[{"start":"505.00","name":"שו\"ת אחרונים שנות תק\"א - ת\"ש (קלאסיים)"},{"start":"505.80","name":"שו\"ת אחרונים שנות תק\"א - ת\"ש (חסידות)"}]},{"from":506,"to":506,"name":"שו\"ת אחרונים שנות תק\"א - ת\"ש (חסידות)","parts":[{"start":"506.00","name":"שו\"ת אחרונים שנות תק\"א - ת\"ש (חסידות)"},{"start":"506.80","name":"שו\"ת אחרונים שנות תק\"א - ת\"ש (אשכנז)"}]},{"from":507,"to":507,"name":"שו\"ת אחרונים שנות תק\"א - ת\"ש (ליטא)","parts":[]},{"from":508,"to":508,"name":"שו\"ת אחרונים שנות תק\"א - ת\"ש (ארצות המזרח)","parts":[]},{"from":509,"to":509,"name":"שו\"ת אחרונים שנות תק\"א - ת\"ש (הדור שלפני השואה)","parts":[]},{"from":510,"to":510,"name":"שו\"ת אחרונים משנת ת\"ש","parts":[]},{"from":511,"to":511,"name":"שו\"ת אחרונים משנת ת\"ש","parts":[]},{"from":512,"to":512,"name":"שו\"ת אחרונים משנת ת\"ש","parts":[]},{"from":520,"to":520,"name":"שולחן ערוך ונושאי כליו","parts":[]},{"from":521,"to":521,"name":"שולחן ערוך ונושאי כליו - או\"ח","parts":[]},{"from":522,"to":522,"name":"שולחן ערוך ונושאי כליו - יו\"ד","parts":[]},{"from":524,"to":524,"name":"שו\"ע ונושאי כליו - אה\"ע וחו\"מ","parts":[]},{"from":525,"to":525,"name":"פוסקים על טור וב\"י","parts":[]},{"from":530,"to":530,"name":"ספרי הלכה כלליים","parts":[]},{"from":535,"to":535,"name":"הלכות צבא","parts":[]},{"from":540,"to":540,"name":"ספרי הלכה - או\"ח כללי","parts":[]},{"from":542,"to":542,"name":"ספרי הלכה - תפילה, ציצית, ברכות","parts":[]},{"from":544,"to":544,"name":"ספרי הלכה - קריאת התורה וביהכ\"נ","parts":[]},{"from":545,"to":545,"name":"ספרי הלכה - שבת","parts":[]},{"from":546,"to":546,"name":"ספרי הלכה - עירובין","parts":[]},{"from":547,"to":547,"name":"ספרי הלכה - מועדים","parts":[]},{"from":549,"to":549,"name":"ספרי הלכה - או\"ח שונות","parts":[]},{"from":550,"to":550,"name":"ספרי הלכה - יו\"ד כללי","parts":[]},{"from":552,"to":552,"name":"ספרי הלכה - שחיטה טריפות וניקור","parts":[]},{"from":554,"to":554,"name":"ספרי הלכה - איסור והיתר","parts":[]},{"from":556,"to":556,"name":"ספרי הלכה - נידה ומקוואות","parts":[]},{"from":558,"to":558,"name":"ספרי הלכה - סת\"ם ותלמוד תורה","parts":[]},{"from":560,"to":560,"name":"ספרי הלכה - מילה","parts":[{"start":"560.00","name":"ספרי הלכה - מילה"},{"start":"560.30","name":"ספרי הלכה - גירות"},{"start":"560.50","name":"ספרי הלכה - אבילות"}]},{"from":562,"to":562,"name":"ספרי הלכה - יו\"ד שונות","parts":[]},{"from":563,"to":563,"name":"ספרי הלכה - אה\"ע","parts":[]},{"from":565,"to":565,"name":"ספרי הלכה - חו\"מ","parts":[]},{"from":570,"to":570,"name":"ספרי הלכה - מצוות התלויות בארץ","parts":[]},{"from":580,"to":580,"name":"ספרי הלכה - קדשים וטהרות","parts":[]},{"from":590,"to":590,"name":"לימוד הלכה","parts":[]}]},{"n":6,"name":"אחרונים - על הש\"ס","subs":[{"from":600,"to":600,"name":"פירושים סדירים על מסכתות רבות","parts":[]},{"from":610,"to":610,"name":"פירושים חלקיים על מסכתות רבות","parts":[]},{"from":611,"to":611,"name":"פירושים חלקיים על מסכתות רבות","parts":[]},{"from":612,"to":612,"name":"פירושים חלקיים על מסכתות רבות (ליקוטים)","parts":[]},{"from":615,"to":615,"name":"ליקוטים מפירושי אחרונים","parts":[]},{"from":620,"to":620,"name":"פירושים לברכות וסדר מועד","parts":[]},{"from":621,"to":621,"name":"פירושים לברכות וסדר מועד","parts":[]},{"from":640,"to":640,"name":"פירושים לסדר נשים","parts":[]},{"from":660,"to":660,"name":"פירושים לסדר נזיקין","parts":[]},{"from":680,"to":680,"name":"פירושים לסדר קדשים ונידה","parts":[]},{"from":690,"to":690,"name":"פירושים לאגדות הש\"ס","parts":[]},{"from":695,"to":695,"name":"עזרים להוראה וללימוד גפ\"ת","parts":[]}]},{"n":7,"name":"מחשבת האמונה","subs":[{"from":700,"to":700,"name":"אמונה ומוסר - ראשונים","parts":[]},{"from":701,"to":701,"name":"אמונה ומוסר - ראשונים","parts":[]},{"from":702,"to":702,"name":"אמונה ומוסר - ראשונים","parts":[]},{"from":710,"to":710,"name":"אמונה ומוסר - אחרונים","parts":[]},{"from":711,"to":711,"name":"אמונה ומוסר - אחרונים","parts":[]},{"from":712,"to":712,"name":"אמונה ומוסר - אחרונים","parts":[]},{"from":713,"to":713,"name":"מוסר - אחרונים","parts":[]},{"from":715,"to":715,"name":"על מחשבת ראשונים ואחרונים","parts":[]},{"from":716,"to":716,"name":"על מחשבת ראשונים ואחרונים","parts":[]},{"from":720,"to":720,"name":"דרוש","parts":[]},{"from":721,"to":721,"name":"דרוש","parts":[]},{"from":722,"to":722,"name":"דרוש","parts":[]},{"from":723,"to":723,"name":"דרוש","parts":[]},{"from":730,"to":730,"name":"חסידות","parts":[]},{"from":731,"to":731,"name":"חסידות","parts":[]},{"from":732,"to":732,"name":"חסידות","parts":[]},{"from":733,"to":733,"name":"חסידות","parts":[{"start":"733.00","name":"חסידות"},{"start":"733.50","name":"חסידות (ליקוטים)"}]},{"from":735,"to":735,"name":"על מחשבת החסידות","parts":[]},{"from":740,"to":740,"name":"תנועת המוסר","parts":[]},{"from":741,"to":741,"name":"תנועת המוסר","parts":[]},{"from":750,"to":750,"name":"כתבי הראי\"ה קוק","parts":[]},{"from":752,"to":752,"name":"כתבי תלמידי הראי\"ה קוק","parts":[]},{"from":755,"to":755,"name":"על מחשבת הראי\"ה ותלמידיו","parts":[]},{"from":760,"to":760,"name":"הוגי דעות בני הדורות האחרונים","parts":[]},{"from":761,"to":761,"name":"הוגי דעות בני הדורות האחרונים","parts":[]},{"from":762,"to":762,"name":"הוגי דעות בני הדורות האחרונים","parts":[]},{"from":764,"to":764,"name":"ספרי מוסר בדורות האחרונים","parts":[]},{"from":768,"to":768,"name":"ספרי הדרכה","parts":[]},{"from":770,"to":770,"name":"תפילה - סידורים","parts":[]},{"from":771,"to":771,"name":"תפילה - מחזורים ותפילות מועדים","parts":[]},{"from":772,"to":772,"name":"תפילה - על התפילה","parts":[]},{"from":775,"to":775,"name":"הגדה של פסח","parts":[]},{"from":780,"to":780,"name":"מחשבת המועדים (עד הרב קוק)","parts":[]},{"from":781,"to":781,"name":"מחשבת המועדים","parts":[]},{"from":790,"to":790,"name":"קבלה","parts":[]}]},{"n":8,"name":"נושאים מיוחדים וקבצים","subs":[{"from":800,"to":800,"name":"תולדות ישראל","parts":[]},{"from":801,"to":801,"name":"תולדות ישראל","parts":[]},{"from":802,"to":802,"name":"תולדות ישראל - קהילות המזרח","parts":[]},{"from":803,"to":803,"name":"תולדות ישראל - אירופה וארה\"ב","parts":[]},{"from":805,"to":805,"name":"שואה וגבורה","parts":[]},{"from":807,"to":807,"name":"הציונות הדתית","parts":[]},{"from":808,"to":808,"name":"הציונות הדתית","parts":[]},{"from":810,"to":810,"name":"תולדות קבוצות חכמים (לא אנציקלופדיות)","parts":[]},{"from":812,"to":812,"name":"מונוגרפיות על חכמי ישראל","parts":[{"start":"812.00","name":"מונוגרפיות על חכמי ישראל"},{"start":"812.20","name":"מונוגרפיות מרס\"ג ואילך"},{"start":"812.60","name":"מונוגרפיות מר'' יוסף קארו ואילך"}]},{"from":813,"to":813,"name":"מונוגרפיות על חכמי ישראל - אחרונים","parts":[]},{"from":814,"to":814,"name":"מונוגרפיות על גדולי החסידות","parts":[]},{"from":815,"to":815,"name":"מונוגרפיות על גדולי הדורות האחרונים (המאה העשרים)","parts":[]},{"from":818,"to":818,"name":"אוטוביוגרפיות וזכרונות","parts":[]},{"from":820,"to":820,"name":"ארץ ישראל","parts":[]},{"from":825,"to":825,"name":"ירושלים והמקדש","parts":[]},{"from":830,"to":830,"name":"לשון הקודש","parts":[]},{"from":835,"to":835,"name":"פיוט ושירה (קדומים - יניי והקליר)","parts":[{"start":"835.00","name":"פיוט ושירה (קדומים - יניי והקליר)"},{"start":"835.30","name":"פיוט ושירה (רס\"ג ואילך)"}]},{"from":836,"to":836,"name":"פיוט ושירה (אחרונים)","parts":[]},{"from":840,"to":840,"name":"תכונה והלוח העברי","parts":[]},{"from":845,"to":845,"name":"מדעים","parts":[]},{"from":850,"to":850,"name":"מחקר תלמודי","parts":[]},{"from":852,"to":852,"name":"מחקר תלמודי - על סדר הש\"ס","parts":[]},{"from":858,"to":858,"name":"תורת המדינה והמשטר","parts":[]},{"from":860,"to":860,"name":"משפט עברי","parts":[]},{"from":865,"to":865,"name":"ישיבות וחינוך","parts":[]},{"from":870,"to":870,"name":"כתבים ביהדות של מחבר אחד","parts":[]},{"from":871,"to":871,"name":"כתבים ביהדות של מחבר אחד","parts":[]},{"from":880,"to":880,"name":"ספרי יובל וזיכרון","parts":[]},{"from":881,"to":881,"name":"ספרי יובל וזיכרון","parts":[]},{"from":882,"to":882,"name":"ספרי יובל וזיכרון","parts":[]},{"from":885,"to":885,"name":"קבצים (חד-פעמיים)","parts":[]},{"from":886,"to":886,"name":"קבצים (חד-פעמיים)","parts":[]},{"from":890,"to":890,"name":"כתבי עת","parts":[]},{"from":891,"to":891,"name":"כתבי עת","parts":[]},{"from":892,"to":892,"name":"כתבי עת","parts":[]},{"from":894,"to":894,"name":"בטאוני הישיבות","parts":[]}]},{"n":9,"name":"ספרי עזר","subs":[{"from":900,"to":900,"name":"אנציקלופדיות תורניות","parts":[]},{"from":910,"to":910,"name":"\"אוצרות\"","parts":[]},{"from":920,"to":920,"name":"ספרי עזר תורניים שונים","parts":[]},{"from":930,"to":930,"name":"אנציקלופדיות לחכמי ישראל","parts":[]},{"from":940,"to":940,"name":"קונקורדנציות","parts":[]},{"from":950,"to":950,"name":"מילונים","parts":[]},{"from":960,"to":960,"name":"ביבליוגרפיה","parts":[]}]}]');
