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
        let mut text = s.text.clone();
        for f in &fields {
            text = text.replace(&format!("[[{f}]]"), &format!("{{{{{FORM_VAR}.{f}}}}}"));
        }
        text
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
}
