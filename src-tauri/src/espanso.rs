//! Reading and writing espanso match files (YAML), so snippets can be
//! exchanged with espanso (<https://espanso.org/docs/>).
//!
//! An espanso match file looks like this:
//!
//! ```yaml
//! matches:
//!   - trigger: "@@nachfrage"
//!     label: Nachfrage
//!     replace: "Hallo {{form1.Name}}, heute ist {{datum}}."
//!     vars:
//!       - name: datum
//!         type: date
//!         params: { format: "%d.%m.%Y" }
//!       - name: form1
//!         type: form
//!         params: { layout: "Name: [[Name]]" }
//! ```
//!
//! In Pasta a snippet has one text: `{{name}}` for variables (date …) and
//! `[[Feld]]` for input fields. Form variables are converted: `{{form1.Name}}`
//! in `replace` becomes `[[Name]]`, and back when writing.
//!
//! Pasta never runs programs: snippets with `shell` or `script` variables
//! are shown but marked as unsupported.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

/// Name of the form variable Pasta writes for input fields.
const FORM_VAR: &str = "form1";
/// Match keys Pasta edits; everything else is kept as it is.
const KNOWN_KEYS: [&str; 6] = ["trigger", "label", "replace", "vars", "form", "form_fields"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    /// Only valid until the next load; not stored.
    pub id: String,
    /// espanso `label`.
    #[serde(default)]
    pub title: String,
    /// espanso `trigger`, e.g. "@@gruss"; empty = none.
    #[serde(default)]
    pub trigger: String,
    /// Text with `{{variablen}}` and `[[Feldern]]`.
    pub text: String,
    /// espanso variables except the form, unchanged.
    #[serde(default)]
    pub vars: Vec<Value>,
    /// Field options of the form (espanso `form_fields`), unchanged.
    #[serde(default)]
    pub form_fields: Option<Value>,
    /// Other keys of the match (word, propagate_case …), unchanged.
    #[serde(default)]
    pub extra: Map<String, Value>,
    /// Id of the folder (= file) the snippet belongs to.
    #[serde(default)]
    pub folder: String,
    /// Why Pasta can't use this snippet; empty = fine.
    #[serde(default)]
    pub unsupported: String,
    /// Further triggers of the match (espanso `triggers` after the first);
    /// they work too. Only read: the list stays in `extra` for writing.
    #[serde(default)]
    pub aliases: Vec<String>,
}

/// A match file: the matches plus other top-level keys (global_vars,
/// imports …), which are kept when Pasta writes the file again.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct MatchFile {
    #[serde(default)]
    pub matches: Vec<Value>,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

pub fn parse(yaml: &str, folder: &str) -> Result<(Vec<Snippet>, Map<String, Value>), String> {
    // An empty file is a valid, empty match file.
    let file: MatchFile = if yaml.trim().is_empty() {
        MatchFile::default()
    } else {
        serde_yaml::from_str(yaml).map_err(|e| format!("Die Datei ist fehlerhaft: {e}"))?
    };
    let snippets = file
        .matches
        .into_iter()
        .enumerate()
        .map(|(i, m)| from_match(m, &format!("{folder}#{i}"), folder))
        .collect();
    Ok((snippets, file.rest))
}

pub fn write(snippets: &[Snippet], rest: &Map<String, Value>) -> Result<String, String> {
    let file = MatchFile {
        matches: snippets.iter().map(to_match).collect(),
        rest: rest.clone(),
    };
    let yaml = serde_yaml::to_string(&file).map_err(|e| e.to_string())?;
    Ok(format!(
        "# Pasta-Textbausteine im espanso-Format (https://espanso.org/docs/)\n{yaml}"
    ))
}

fn from_match(m: Value, id: &str, folder: &str) -> Snippet {
    let Value::Object(mut map) = m else {
        return Snippet {
            id: id.into(),
            title: String::new(),
            trigger: String::new(),
            text: String::new(),
            vars: vec![],
            form_fields: None,
            extra: Map::new(),
            folder: folder.into(),
            unsupported: "Eintrag ist kein Baustein.".into(),
            aliases: vec![],
        };
    };

    let str_of = |v: Option<&Value>| v.and_then(Value::as_str).unwrap_or("").to_string();
    let triggers: Vec<String> = match map.get("trigger") {
        Some(t) => vec![str_of(Some(t))],
        None => map
            .get("triggers")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .filter_map(Value::as_str)
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default(),
    };
    let trigger = triggers.first().cloned().unwrap_or_default();
    let aliases = triggers
        .into_iter()
        .skip(1)
        .filter(|t| !t.trim().is_empty())
        .collect();
    let title = str_of(map.get("label"));
    let all_vars: Vec<Value> = map
        .get("vars")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let (form_vars, vars): (Vec<Value>, Vec<Value>) = all_vars
        .into_iter()
        .partition(|v| v.get("type").and_then(Value::as_str) == Some("form"));

    let mut form_fields = map.get("form_fields").cloned();
    let text = if let Some(form) = map.get("form").and_then(Value::as_str) {
        // `form:` shorthand: the layout is the text, fields in [[ ]].
        form.to_string()
    } else {
        let mut text = str_of(map.get("replace"));
        for var in &form_vars {
            let name = str_of(var.get("name"));
            text = replace_form_refs(&text, &name);
            if form_fields.is_none() {
                form_fields = var.get("params").and_then(|p| p.get("fields")).cloned();
            }
        }
        text
    };

    let unsupported = unsupported_reason(&map, &vars);
    for key in KNOWN_KEYS {
        map.remove(key);
    }
    Snippet {
        id: id.into(),
        title,
        trigger,
        text,
        vars,
        form_fields,
        extra: map,
        folder: folder.into(),
        unsupported,
        aliases,
    }
}

fn to_match(s: &Snippet) -> Value {
    let mut map = Map::new();
    let has_triggers = s.extra.contains_key("triggers");
    if !s.trigger.trim().is_empty() && !has_triggers {
        map.insert("trigger".into(), json!(s.trigger.trim()));
    }
    if !s.title.trim().is_empty() {
        map.insert("label".into(), json!(s.title.trim()));
    }

    let fields = input_fields(&s.text);
    let mut vars = s.vars.clone();
    let replace = if fields.is_empty() {
        s.text.clone()
    } else {
        let layout = fields
            .iter()
            .map(|f| format!("{f}: [[{f}]]"))
            .collect::<Vec<_>>()
            .join("\n");
        let mut params = json!({ "layout": layout });
        if let Some(options) = &s.form_fields {
            params["fields"] = options.clone();
        }
        vars.push(json!({ "name": FORM_VAR, "type": "form", "params": params }));
        to_form_refs(&s.text)
    };
    map.insert("replace".into(), json!(replace));
    if !vars.is_empty() {
        map.insert("vars".into(), Value::Array(vars));
    }

    for (key, value) in &s.extra {
        let mut value = value.clone();
        // Several triggers: the edited one replaces the first.
        if key == "triggers"
            && !s.trigger.trim().is_empty()
            && let Some(first) = value.get_mut(0)
        {
            *first = json!(s.trigger.trim());
        }
        map.insert(key.clone(), value);
    }
    Value::Object(map)
}

/// `{{form.Name}}` → `[[Name]]` for the form variable `form`.
/// `[[Name]]` (also written `[[ Name ]]`) → `{{form1.Name}}`; the same
/// fields `input_fields` finds.
fn to_form_refs(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("]]") else { break };
        out.push_str(&rest[..start]);
        let name = after[..end].trim();
        if name.is_empty() {
            out.push_str(&rest[start..start + 2 + end + 2]);
        } else {
            out.push_str(&format!("{{{{{FORM_VAR}.{name}}}}}"));
        }
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    out
}

fn replace_form_refs(text: &str, form: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            out.push_str(&rest[start..]);
            return out;
        };
        let inner = after[..end].trim();
        match inner.strip_prefix(form).and_then(|r| r.strip_prefix('.')) {
            Some(field) => out.push_str(&format!("[[{field}]]")),
            None => out.push_str(&rest[start..start + 2 + end + 2]),
        }
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    out
}

/// Names in `[[ ]]`, each once, in order.
pub fn input_fields(text: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("]]") else { break };
        let name = after[..end].trim().to_string();
        if !name.is_empty() && !fields.contains(&name) {
            fields.push(name);
        }
        rest = &after[end + 2..];
    }
    fields
}

fn unsupported_reason(map: &Map<String, Value>, vars: &[Value]) -> String {
    for var in vars {
        match var.get("type").and_then(Value::as_str).unwrap_or("") {
            "shell" | "script" => {
                return "Führt ein Programm aus – das macht Pasta aus Sicherheitsgründen nicht."
                    .into();
            }
            "date" | "echo" | "random" | "choice" | "clipboard" | "global" => {}
            other => return format!("Variablentyp „{other}“ kennt Pasta (noch) nicht."),
        }
    }
    if map.contains_key("regex") {
        return "Reguläre Ausdrücke als Auslöser kennt Pasta (noch) nicht.".into();
    }
    if map.contains_key("image_path") {
        return "Bilder als Baustein kennt Pasta (noch) nicht.".into();
    }
    if map.contains_key("html") || map.contains_key("markdown") {
        return "Formatierte Bausteine (HTML/Markdown) kennt Pasta (noch) nicht.".into();
    }
    if !map.contains_key("replace") && !map.contains_key("form") {
        return "Der Eintrag hat keinen Text.".into();
    }
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn form_roundtrip() {
        let yaml = r#"
matches:
  - trigger: "@@nachfrage"
    label: Nachfrage
    word: true
    replace: "Hallo {{form1.Name}}, heute ist {{datum}}. {{form1.Name}}!"
    vars:
      - name: datum
        type: date
        params:
          format: "%d.%m.%Y"
      - name: form1
        type: form
        params:
          layout: "Name: [[Name]]"
"#;
        let (snippets, _) = parse(yaml, "Mails").unwrap();
        let s = &snippets[0];
        assert_eq!(s.text, "Hallo [[Name]], heute ist {{datum}}. [[Name]]!");
        assert_eq!(s.title, "Nachfrage");
        assert_eq!(s.trigger, "@@nachfrage");
        assert_eq!(s.vars.len(), 1);
        assert!(s.unsupported.is_empty());
        assert_eq!(s.extra.get("word"), Some(&json!(true)));

        let written = write(&snippets, &Map::new()).unwrap();
        let (again, _) = parse(&written, "Mails").unwrap();
        assert_eq!(again[0].text, s.text);
        assert_eq!(again[0].extra, s.extra);
        assert!(written.contains("{{form1.Name}}"));
    }

    #[test]
    fn shorthand_form_and_shell() {
        let yaml = r#"
matches:
  - trigger: ":greet"
    form: "Hey [[name]]"
  - trigger: ":ip"
    replace: "{{out}}"
    vars:
      - name: out
        type: shell
        params: { cmd: "curl ifconfig.me" }
"#;
        let (snippets, _) = parse(yaml, "x").unwrap();
        assert_eq!(snippets[0].text, "Hey [[name]]");
        assert!(snippets[0].unsupported.is_empty());
        assert!(!snippets[1].unsupported.is_empty());
    }

    #[test]
    fn field_options_survive() {
        // Shorthand form with form_fields (espanso docs style).
        let yaml = r#"
matches:
  - trigger: "@@anrede"
    form: "[[Anrede]] [[Name]],\n[[Extras]]"
    form_fields:
      Anrede:
        type: choice
        values: [Hallo, Guten Tag]
        default: Guten Tag
      Extras:
        type: list
        values: |
          Pommes
          Salat
"#;
        let (snippets, _) = parse(yaml, "x").unwrap();
        let s = &snippets[0];
        assert_eq!(s.text, "[[Anrede]] [[Name]],\n[[Extras]]");
        let fields = s.form_fields.as_ref().unwrap();
        assert_eq!(fields["Anrede"]["type"], json!("choice"));

        // Written in the verbose form: options go to params.fields …
        let written = write(&snippets, &Map::new()).unwrap();
        let file: MatchFile = serde_yaml::from_str(&written).unwrap();
        let form = &file.matches[0]["vars"][0];
        assert_eq!(form["type"], json!("form"));
        assert_eq!(
            form["params"]["fields"]["Anrede"]["default"],
            json!("Guten Tag")
        );
        assert_eq!(
            file.matches[0]["replace"],
            json!("{{form1.Anrede}} {{form1.Name}},\n{{form1.Extras}}")
        );

        // … and come back unchanged.
        let (again, _) = parse(&written, "x").unwrap();
        assert_eq!(again[0].form_fields, s.form_fields);
        assert_eq!(again[0].text, s.text);
    }

    #[test]
    fn several_triggers() {
        // From espanso-mega-pack/greek-letters-improved/package.yml.
        let yaml = r#"
matches:
  - triggers: [":Alpha:", ":A:"]
    replace: "Α"

  - triggers: [":phi:", ":p:"]
    replace: "𝜙"
"#;
        let (snippets, _) = parse(yaml, "x").unwrap();
        assert_eq!(snippets.len(), 2);
        assert_eq!(snippets[0].trigger, ":Alpha:");
        assert_eq!(snippets[0].aliases, vec![":A:".to_string()]);
        assert_eq!(snippets[1].text, "𝜙");
        assert!(snippets[0].unsupported.is_empty());

        // Writing keeps the list (not a second `trigger` key).
        let written = write(&snippets, &Map::new()).unwrap();
        assert!(!written.contains("trigger:"));
        let (again, _) = parse(&written, "x").unwrap();
        assert_eq!(again[0].trigger, ":Alpha:");
        assert_eq!(again[0].aliases, vec![":A:".to_string()]);
    }

    #[test]
    fn editing_an_import_preserves_aliases_and_unhandled_yaml_keys() {
        let yaml = r#"
global_vars:
  - name: org
    type: echo
    params: { echo: Schule }
matches:
  - triggers: [":old", ":alias"]
    form: "Hallo [[Name]]"
    form_fields:
      Name: { default: Team }
    propagate_case: true
    word: true
    custom:
      label: "bleibt erhalten"
"#;
        let (mut snippets, top_level) = parse(yaml, "Mails").unwrap();
        let fields = snippets[0].form_fields.clone();
        let original_extra = snippets[0].extra.clone();
        snippets[0].trigger = ":new".into();
        snippets[0].text = "Guten Tag [[Name]]".into();
        let written = write(&snippets, &top_level).unwrap();
        let (reloaded, preserved_top_level) = parse(&written, "Mails").unwrap();
        assert_eq!(preserved_top_level, top_level);
        assert_eq!(reloaded[0].text, "Guten Tag [[Name]]");
        assert_eq!(reloaded[0].form_fields, fields);
        assert_eq!(reloaded[0].trigger, ":new");
        assert_eq!(reloaded[0].aliases, [":alias"]);
        let mut expected = original_extra;
        expected.insert("triggers".into(), json!([":new", ":alias"]));
        assert_eq!(reloaded[0].extra, expected);
    }

    #[test]
    fn a_copy_without_shortcuts_stays_without_shortcuts_after_reloading() {
        let yaml =
            "matches:\n- triggers: [';hallo', ';hi']\n  form: 'Hallo [[Name]]'\n  word: true\n";
        let (original, _) = parse(yaml, "Mails").unwrap();
        let mut copy = original[0].clone();
        copy.trigger.clear();
        copy.aliases.clear();
        copy.extra.remove("triggers");

        let written = write(&[copy], &Map::new()).unwrap();
        let (loaded, _) = parse(&written, "Eigene").unwrap();
        assert!(loaded[0].trigger.is_empty());
        assert!(loaded[0].aliases.is_empty());
        assert!(!loaded[0].extra.contains_key("triggers"));
        assert_eq!(loaded[0].text, original[0].text);
        assert_eq!(loaded[0].extra["word"], json!(true));
    }
    fn one(yaml: &str) -> Snippet {
        parse(yaml, "x").unwrap().0.remove(0)
    }

    fn reason(yaml: &str) -> String {
        one(yaml).unsupported
    }

    #[test]
    fn empty_and_comment_only_files_have_no_snippets() {
        for yaml in ["", "   \n", "# nur ein Kommentar\n", "matches: []\n"] {
            let (snippets, rest) = parse(yaml, "x").unwrap();
            assert!(snippets.is_empty(), "{yaml:?}");
            assert!(rest.is_empty(), "{yaml:?}");
        }
    }

    #[test]
    fn broken_yaml_is_reported_in_german() {
        let error = parse("matches:\n  - trigger: [unclosed\n", "x").unwrap_err();
        assert!(error.starts_with("Die Datei ist fehlerhaft"), "{error}");
        assert!(parse("matches: keine Liste\n", "x").is_err());
    }

    #[test]
    fn ids_and_folders_come_from_the_file() {
        let (snippets, _) = parse(
            "matches:\n- trigger: a\n  replace: A\n- trigger: b\n  replace: B\n",
            "Mails.yml",
        )
        .unwrap();
        assert_eq!(snippets[0].id, "Mails.yml#0");
        assert_eq!(snippets[1].id, "Mails.yml#1");
        assert!(snippets.iter().all(|s| s.folder == "Mails.yml"));
    }

    #[test]
    fn a_list_entry_that_is_no_mapping_is_marked() {
        let (snippets, _) =
            parse("matches:\n- nur Text\n- trigger: a\n  replace: A\n", "x").unwrap();
        assert_eq!(snippets[0].unsupported, "Eintrag ist kein Baustein.");
        assert!(snippets[1].unsupported.is_empty());
    }

    #[test]
    fn written_files_start_with_a_comment_and_parse_again() {
        let written = write(&[], &Map::new()).unwrap();
        assert!(written.starts_with("# Pasta-Textbausteine"));
        assert!(parse(&written, "x").unwrap().0.is_empty());
    }

    #[test]
    fn supported_variable_types_are_usable() {
        for kind in ["date", "echo", "random", "choice", "clipboard", "global"] {
            let yaml = format!(
                "matches:\n- trigger: a\n  replace: '{{{{v}}}}'\n  vars:\n  - name: v\n    type: {kind}\n"
            );
            assert_eq!(reason(&yaml), "", "{kind}");
        }
    }

    #[test]
    fn programs_are_never_run() {
        for kind in ["shell", "script"] {
            let yaml = format!(
                "matches:\n- trigger: a\n  replace: '{{{{v}}}}'\n  vars:\n  - name: v\n    type: {kind}\n"
            );
            assert!(reason(&yaml).contains("Sicherheitsgründen"), "{kind}");
        }
    }

    #[test]
    fn unknown_variable_types_and_untyped_variables_are_named() {
        let yaml = "matches:\n- trigger: a\n  replace: x\n  vars:\n  - name: v\n    type: match\n";
        assert_eq!(
            reason(yaml),
            "Variablentyp „match“ kennt Pasta (noch) nicht."
        );
        let yaml = "matches:\n- trigger: a\n  replace: x\n  vars:\n  - name: v\n";
        assert_eq!(reason(yaml), "Variablentyp „“ kennt Pasta (noch) nicht.");
    }

    #[test]
    fn unsupported_match_kinds_are_explained() {
        assert!(reason("matches:\n- regex: 'a(\\d+)'\n  replace: x\n").contains("Reguläre"));
        assert!(reason("matches:\n- trigger: a\n  image_path: /x.png\n").contains("Bilder"));
        assert!(reason("matches:\n- trigger: a\n  html: '<b>x</b>'\n").contains("HTML"));
        assert!(reason("matches:\n- trigger: a\n  markdown: '**x**'\n").contains("Markdown"));
        assert_eq!(
            reason("matches:\n- trigger: a\n"),
            "Der Eintrag hat keinen Text."
        );
    }

    #[test]
    fn a_shell_variable_is_reported_before_other_problems() {
        let yaml =
            "matches:\n- regex: x\n  replace: '{{v}}'\n  vars:\n  - name: v\n    type: shell\n";
        assert!(reason(yaml).contains("Sicherheitsgründen"));
    }

    #[test]
    fn unsupported_keys_survive_saving() {
        let yaml = "matches:\n- regex: 'a(\\d+)'\n  replace: x\n";
        let (snippets, _) = parse(yaml, "x").unwrap();
        let written = write(&snippets, &Map::new()).unwrap();
        let again = one(&written);
        assert_eq!(again.extra["regex"], json!("a(\\d+)"));
        assert!(!again.unsupported.is_empty());
    }

    #[test]
    fn word_options_and_propagate_case_survive_a_roundtrip() {
        let yaml = "matches:\n- trigger: alh\n  replace: although\n  propagate_case: true\n  left_word: true\n- trigger: b\n  replace: B\n  right_word: true\n  word: false\n";
        let (snippets, _) = parse(yaml, "x").unwrap();
        let written = write(&snippets, &Map::new()).unwrap();
        let (again, _) = parse(&written, "x").unwrap();
        assert_eq!(again[0].extra["propagate_case"], json!(true));
        assert_eq!(again[0].extra["left_word"], json!(true));
        assert_eq!(again[1].extra["right_word"], json!(true));
        assert_eq!(again[1].extra["word"], json!(false));
    }

    #[test]
    fn label_and_trigger_are_trimmed_and_left_out_when_empty() {
        let s = Snippet {
            id: "x".into(),
            title: "  ".into(),
            trigger: " @@a ".into(),
            text: "A".into(),
            vars: vec![],
            form_fields: None,
            extra: Map::new(),
            folder: "x".into(),
            unsupported: String::new(),
            aliases: vec![],
        };
        let file: MatchFile = serde_yaml::from_str(&write(&[s], &Map::new()).unwrap()).unwrap();
        assert_eq!(file.matches[0]["trigger"], json!("@@a"));
        assert!(file.matches[0].get("label").is_none());
        assert!(file.matches[0].get("vars").is_none());
    }

    #[test]
    fn text_with_special_characters_survives_a_roundtrip() {
        let text =
            "Zeile 1: \"Zitat\" – ä ö ü ß 🍝\n  eingerückt # kein Kommentar\n{{datum}} $|$ Ende\t";
        let s = Snippet {
            id: "x".into(),
            title: "Sonderzeichen: ja".into(),
            trigger: "@@ß".into(),
            text: text.into(),
            vars: vec![json!({"name": "datum", "type": "date", "params": {"format": "%d.%m.%Y"}})],
            form_fields: None,
            extra: Map::new(),
            folder: "x".into(),
            unsupported: String::new(),
            aliases: vec![],
        };
        let again = one(&write(&[s], &Map::new()).unwrap());
        assert_eq!(again.text, text);
        assert_eq!(again.title, "Sonderzeichen: ja");
        assert_eq!(again.trigger, "@@ß");
        assert_eq!(again.vars.len(), 1);
    }

    #[test]
    fn a_form_variable_with_another_name_is_read() {
        let yaml = "matches:\n- trigger: a\n  replace: 'Hi {{f.Name}} {{f.Name}} {{other}} {{form1.X}}'\n  vars:\n  - name: f\n    type: form\n    params:\n      layout: '[[Name]]'\n      fields:\n        Name: { default: Team }\n";
        let s = one(yaml);
        assert_eq!(s.text, "Hi [[Name]] [[Name]] {{other}} {{form1.X}}");
        assert_eq!(s.form_fields.unwrap()["Name"]["default"], json!("Team"));
        // The form variable itself is not a normal variable.
        assert!(s.vars.is_empty());
    }

    #[test]
    fn top_level_form_fields_win_over_those_in_params() {
        let yaml = "matches:\n- trigger: a\n  replace: '{{form1.N}}'\n  form_fields:\n    N: { default: oben }\n  vars:\n  - name: form1\n    type: form\n    params:\n      layout: '[[N]]'\n      fields:\n        N: { default: params }\n";
        assert_eq!(
            one(yaml).form_fields.unwrap()["N"]["default"],
            json!("oben")
        );
    }

    #[test]
    fn replace_form_refs_only_touches_the_given_form() {
        assert_eq!(replace_form_refs("{{form1.Name}}", "form1"), "[[Name]]");
        assert_eq!(replace_form_refs("{{ form1.Name }}", "form1"), "[[Name]]");
        assert_eq!(
            replace_form_refs("{{form10.Name}}", "form1"),
            "{{form10.Name}}"
        );
        assert_eq!(replace_form_refs("{{form1}}", "form1"), "{{form1}}");
        assert_eq!(
            replace_form_refs("{{datum}} und {{form1.A}}", "form1"),
            "{{datum}} und [[A]]"
        );
        assert_eq!(
            replace_form_refs("offen {{form1.A", "form1"),
            "offen {{form1.A"
        );
        assert_eq!(replace_form_refs("ä{{form1.Ö}}ü", "form1"), "ä[[Ö]]ü");
        assert_eq!(replace_form_refs("", "form1"), "");
    }

    #[test]
    fn input_fields_are_listed_once_in_order() {
        assert_eq!(input_fields("[[B]] [[A]] [[B]]"), ["B", "A"]);
        assert_eq!(input_fields("[[ Name ]]"), ["Name"]);
        assert_eq!(input_fields("[[]] [[  ]] nichts"), Vec::<String>::new());
        assert_eq!(input_fields("[[offen"), Vec::<String>::new());
        assert_eq!(input_fields("[[Straße]] [[Ort]]"), ["Straße", "Ort"]);
        assert_eq!(input_fields("[[a]][[b]]"), ["a", "b"]);
    }

    #[test]
    fn a_field_with_spaces_is_written_as_a_form_reference() {
        let s = Snippet {
            id: "x".into(),
            title: String::new(),
            trigger: "a".into(),
            text: "Hallo [[ Name ]]".into(),
            vars: vec![],
            form_fields: None,
            extra: Map::new(),
            folder: "x".into(),
            unsupported: String::new(),
            aliases: vec![],
        };
        let file: MatchFile = serde_yaml::from_str(&write(&[s], &Map::new()).unwrap()).unwrap();
        assert_eq!(file.matches[0]["replace"], json!("Hallo {{form1.Name}}"));
    }

    #[test]
    fn blank_aliases_are_dropped() {
        let s = one("matches:\n- triggers: [':a', '', '  ', ':b']\n  replace: x\n");
        assert_eq!(s.trigger, ":a");
        assert_eq!(s.aliases, [":b"]);
    }

    #[test]
    fn a_single_trigger_wins_over_a_triggers_list() {
        let s = one("matches:\n- trigger: ':main'\n  triggers: [':x', ':y']\n  replace: x\n");
        assert_eq!(s.trigger, ":main");
        assert!(s.aliases.is_empty());
    }
}
