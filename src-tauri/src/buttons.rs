// Adapter for the pinned DSH AX tree. Snapshot IDs stay inside the native session.
use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::LazyLock;

#[derive(Clone, Debug, Serialize)]
pub struct Button {
    #[serde(skip)]
    pub id: u32,
    pub name: String,
    // Window-relative thousandths, same basis as the recorder.
    pub rect: [f64; 4],
}

pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.trim() == name
        && name.encode_utf16().count() <= 100
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{2028}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
}

pub fn parse(view: &Value) -> Vec<Button> {
    static ROW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r#"^\s*- (?:\[(\d+)\] )?(?:AXButton|AXMenuButton|AXPopUpButton|AXMenuItem|AXLink|AXRadioButton|AXCheckBox) ((?:[A-Za-z0-9_=]+ )*)("(?:[^"\\]|\\.)*")(.*)$"#,
        )
        .unwrap()
    });
    let frame = &view["frame"];
    let Some(tree) = view["tree"].as_str() else {
        return vec![];
    };
    let [Some(x), Some(y), Some(w), Some(h)] =
        ["x", "y", "width", "height"].map(|k| frame[k].as_f64())
    else {
        return vec![];
    };
    if w <= 0.
        || h <= 0.
        || !tree.starts_with("AX scope=window ")
        || tree.lines().any(|s| s.contains("unavailable branch"))
    {
        return vec![];
    }
    let mut names = HashMap::<String, usize>::new();
    let mut buttons = Vec::new();
    for line in tree.lines().skip(1) {
        if line.starts_with("- ") && !line.contains("] AXWindow ") {
            break;
        }
        let Some(row) = ROW.captures(line) else {
            continue;
        };
        let Ok(name) = serde_json::from_str::<String>(&row[3]) else {
            continue;
        };
        if !valid_name(&name) {
            continue;
        }
        *names.entry(name.clone()).or_default() += 1;
        let Some(id) = row.get(1).and_then(|m| m.as_str().parse::<u32>().ok()) else {
            continue;
        };
        if row[2].contains("disabled") {
            continue;
        }
        let Some((attrs, bounds)) = row[4].rsplit_once(" bounds=") else {
            continue;
        };
        if !attrs.contains("\"AXPress\"") && !attrs.contains("\"AXShowMenu\"") {
            continue;
        }
        let Ok([left, top, width, height]) = serde_json::from_str::<[f64; 4]>(bounds) else {
            continue;
        };
        if width <= 0.
            || height <= 0.
            || left < x
            || top < y
            || left + width > x + w
            || top + height > y + h
        {
            continue;
        }
        buttons.push(Button {
            id,
            name,
            rect: [
                (left - x) * 1000. / w,
                (top - y) * 1000. / h,
                width * 1000. / w,
                height * 1000. / h,
            ],
        });
    }
    buttons.retain(|b| names.get(&b.name) == Some(&1));
    buttons
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn named_button_is_unique_and_window_scoped() {
        let row = r#"  - [17] AXButton selected=false "确定" actions=["AXPress"] bounds=[-50.0,40,100,30]"#;
        let menu_item =
            r#"  - [23] AXMenuItem "高性能平台" actions=["AXPress"] bounds=[-40.0,80,120,24]"#;
        let read = |body: &str| {
            parse(&json!({"frame":{"x":-100,"y":10,"width":500,"height":300},
            "tree":format!("AX scope=window offsets=UTF-16 bounds=global-points\n{body}")}))
        };
        let b = read(row);
        assert_eq!(b[0].rect, [100., 100., 200., 100.]);
        assert_eq!(b[0].id, 17);
        assert!(json!(b[0]).get("id").is_none());
        assert_eq!(read(&format!("{row}\ntruncated")).len(), 1);
        assert_eq!(read(menu_item)[0].name, "高性能平台");
        assert!(read(&format!("{row}\n{row}")).is_empty());
        assert!(read(&format!("{row}\n  - AXButton disabled \"确定\"")).is_empty());
        for altered in [
            row.replace("AXPress", "AXCancel"),
            row.replace("selected=false", "disabled"),
            row.replace("-50.0", "-110.0"),
            row.replace("[17]", "[invalid]"),
            format!("{row}\nunavailable branch"),
        ] {
            assert!(read(&altered).is_empty());
        }
    }
}
