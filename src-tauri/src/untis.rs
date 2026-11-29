//! Untis substitution plan → readable overview per teacher.
//!
//! Copying the substitution table in Untis gives tab-separated text with a
//! header line:
//!
//! ```text
//! Vtr-Nr.  Stunde  (Lehrkraft)  Vertreter  Fach  (Fach)  Klasse(n)  Raum  (Raum)  Art
//! 21796    1       VM           BIS        MA    KU      05B        F107  F107    Vertretung
//! ```
//!
//! Columns in brackets are the original plan; "---" means empty. The
//! overview lists, per teacher, the lessons they take over (substitutions,
//! swaps) and the ones they are freed from by a swap; cancelled lessons are
//! collected at the end. Consecutive lessons with the same content are
//! merged ("1.–2. Std."). Unknown kinds (e.g. "Betreuung") are kept by name.

use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq)]
struct Row {
    period: u32,
    /// Teacher of the original plan (may carry a "*", kept as it is).
    teacher: String,
    substitute: String,
    subject: String,
    subject_before: String,
    classes: String,
    room: String,
    room_before: String,
    kind: String,
}

fn cell(fields: &[&str], index: Option<usize>) -> String {
    let value = index.and_then(|i| fields.get(i)).map_or("", |v| v.trim());
    if value.chars().all(|c| c == '-') {
        String::new()
    } else {
        value.to_string()
    }
}

/// Rows of the table, or None if the header isn't Untis'.
fn parse(text: &str) -> Option<Vec<Row>> {
    let mut lines = text.lines().filter(|l| !l.trim().is_empty());
    let header: Vec<&str> = lines.next()?.split('\t').map(str::trim).collect();
    let column = |name: &str| header.iter().position(|h| h.eq_ignore_ascii_case(name));
    let column_starting = |prefix: &str| header.iter().position(|h| h.starts_with(prefix));
    // Required to recognise the table.
    column("Vtr-Nr.")?;
    let period = column("Stunde")?;
    let substitute = column("Vertreter")?;
    let teacher = column_starting("(Lehr");
    let subject = column("Fach");
    let subject_before = column("(Fach)");
    let classes = column_starting("Klasse");
    let room = column("Raum");
    let room_before = column("(Raum)");
    let kind = column("Art");

    let rows = lines
        .filter_map(|line| {
            let fields: Vec<&str> = line.split('\t').collect();
            Some(Row {
                period: cell(&fields, Some(period)).parse().ok()?,
                teacher: cell(&fields, teacher),
                substitute: cell(&fields, Some(substitute)),
                subject: cell(&fields, subject),
                subject_before: cell(&fields, subject_before),
                classes: cell(&fields, classes),
                room: cell(&fields, room),
                room_before: cell(&fields, room_before),
                kind: cell(&fields, kind),
            })
        })
        .collect();
    Some(rows)
}

/// One line of the overview, before merging consecutive periods.
struct Line {
    period: u32,
    text: String,
}

fn is_cancelled(r: &Row) -> bool {
    r.kind.eq_ignore_ascii_case("Entfall") || r.substitute.is_empty()
}

fn is_swap(r: &Row) -> bool {
    r.kind.eq_ignore_ascii_case("Tausch")
}

/// "MA statt KU", or just the subject.
fn subject_text(r: &Row) -> String {
    match (r.subject.as_str(), r.subject_before.as_str()) {
        ("", before) => before.to_string(),
        (now, before) if before.is_empty() || before == now => now.to_string(),
        (now, before) => format!("{now} statt {before}"),
    }
}

/// "Raum K1 statt C211", "Raum F107" or "".
fn room_text(r: &Row) -> String {
    match (r.room.as_str(), r.room_before.as_str()) {
        ("", _) => String::new(),
        (now, before) if before.is_empty() || before == now => format!("Raum {now}"),
        (now, before) => format!("Raum {now} statt {before}"),
    }
}

/// The lesson a substitute takes over.
fn taken_over(r: &Row) -> String {
    let who = if is_swap(r) {
        format!("Tausch mit {}", r.teacher)
    } else if r.kind.is_empty() || r.kind.eq_ignore_ascii_case("Vertretung") {
        format!("für {}", r.teacher)
    } else {
        format!("{}, für {}", r.kind, r.teacher)
    };
    let mut text = format!("{}  {} ({who})", r.classes, subject_text(r));
    let room = room_text(r);
    if !room.is_empty() {
        text.push_str("  ");
        text.push_str(&room);
    }
    text
}

/// "1. Std." or "3.–4. Std."
fn periods(first: u32, last: u32) -> String {
    if first == last {
        format!("{first}. Std.")
    } else {
        format!("{first}.–{last}. Std.")
    }
}

/// Merges consecutive periods with the same text.
fn merged(mut lines: Vec<Line>) -> Vec<String> {
    lines.sort_by_key(|l| l.period);
    let mut out: Vec<(u32, u32, String)> = Vec::new();
    for line in lines {
        match out.last_mut() {
            Some((_, last, text)) if *text == line.text && *last + 1 == line.period => {
                *last = line.period
            }
            _ => out.push((line.period, line.period, line.text)),
        }
    }
    out.into_iter()
        .map(|(first, last, text)| format!("  {}  {text}", periods(first, last)))
        .collect()
}

/// The readable overview for `day` (e.g. "29.11.2026"), or None if `text`
/// isn't an Untis table (with at least one row).
pub fn overview(text: &str, day: &str) -> Option<String> {
    let rows = parse(text).filter(|rows| !rows.is_empty())?;
    let mut teachers: BTreeMap<String, Vec<Line>> = BTreeMap::new();
    let mut cancelled = Vec::new();
    for r in &rows {
        if is_cancelled(r) {
            let teacher = if r.teacher.is_empty() {
                String::new()
            } else {
                format!(" ({})", r.teacher)
            };
            cancelled.push(Line {
                period: r.period,
                text: format!("{}  {}{teacher} entfällt", r.classes, subject_text(r)),
            });
            continue;
        }
        teachers
            .entry(r.substitute.clone())
            .or_default()
            .push(Line {
                period: r.period,
                text: taken_over(r),
            });
        // A swap also frees the original teacher.
        if is_swap(r) && !r.teacher.is_empty() {
            teachers
                .entry(r.teacher.trim_start_matches('*').to_string())
                .or_default()
                .push(Line {
                    period: r.period,
                    text: format!(
                        "frei – {} übernimmt deine {} (Tausch)",
                        r.substitute, r.classes
                    ),
                });
        }
    }

    let mut out = vec![if day.trim().is_empty() {
        "Vertretungen".to_string()
    } else {
        format!("Vertretungen am {}", day.trim())
    }];
    for (teacher, lines) in teachers {
        out.push(String::new());
        out.push(teacher);
        out.extend(merged(lines));
    }
    if !cancelled.is_empty() {
        out.push(String::new());
        out.push("Entfall".into());
        out.extend(merged(cancelled));
    }
    Some(out.join("\n"))
}

#[tauri::command]
pub fn untis_overview(text: String, day: String) -> Option<String> {
    overview(&text, &day)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Copied from Untis (29.11.2026).
    const PLAN: &str =
        "Vtr-Nr.\tStunde\t(Lehrkraft)\tVertreter\tFach\t(Fach)\tKlasse(n)\tRaum\t(Raum)\tArt
26536\t5\tZEU\tVR\tIF\tEN\t11C\tC211\tA011\tTausch
26539\t6\tZEU\tVR\tIF\tEN\t11C\tC211\tA011\tTausch
26538\t3\tVR\tZEU\tEN\tIF\t11C\tK1\tC211\tTausch
26541\t4\tVR\tZEU\tEN\tIF\t11C\tK1\tC211\tTausch
21796\t1\tVM\tBIS\tMA\tKU\t05B\tF107\tF107\tVertretung
21797\t2\tVM\tBIS\tMA\tKU\t05B\tF107\tF107\tVertretung
21798\t6\t*VM\t---\t---\tSL\t05B\t---\tF107\tEntfall
28002\t1\tSLE\t---\t---\tDE\t08A1\t---\tB113\tEntfall
";

    #[test]
    fn recognises_untis() {
        assert!(overview(PLAN, "").is_some());
        assert!(overview("Hallo\tWelt\n1\t2", "").is_none());
        assert!(overview("", "").is_none());
        // Header only: nothing to show.
        assert!(overview(PLAN.lines().next().unwrap(), "").is_none());
    }

    #[test]
    fn overview_per_teacher() {
        let expected = "Vertretungen am 29.11.2026

BIS
  1.–2. Std.  05B  MA statt KU (für VM)  Raum F107

VR
  3.–4. Std.  frei – ZEU übernimmt deine 11C (Tausch)
  5.–6. Std.  11C  IF statt EN (Tausch mit ZEU)  Raum C211 statt A011

ZEU
  3.–4. Std.  11C  EN statt IF (Tausch mit VR)  Raum K1 statt C211
  5.–6. Std.  frei – VR übernimmt deine 11C (Tausch)

Entfall
  1. Std.  08A1  DE (SLE) entfällt
  6. Std.  05B  SL (*VM) entfällt";
        assert_eq!(overview(PLAN, "29.11.2026").unwrap(), expected);
    }

    #[test]
    fn other_kinds_are_named() {
        let plan =
            "Vtr-Nr.\tStunde\t(Lehrkraft)\tVertreter\tFach\t(Fach)\tKlasse(n)\tRaum\t(Raum)\tArt
28003\t2\tSLE\tRA\t---\tDE\t08A1\tB113\tB113\tBetreuung
";
        assert_eq!(
            overview(plan, "").unwrap(),
            "Vertretungen\n\nRA\n  2. Std.  08A1  DE (Betreuung, für SLE)  Raum B113"
        );
    }
}
