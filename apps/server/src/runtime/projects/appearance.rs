//! Only persist the result of matching. Never copy prompts into preferences.
use super::{Arc, Data, Hub, ProjectFolder, Result, Value, json};
use serde::{Deserialize, Serialize};
use tuki_protocol::{IconColor, PROJECT_ICONS, ProjectAppearanceEdit};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ProjectAppearance {
    suggested_icon: String,
    suggested_color: IconColor,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<IconColor>,
}

pub(in crate::runtime) fn validate(edit: &ProjectAppearanceEdit) -> Result<()> {
    if let Some(Some(icon)) = &edit.icon {
        super::super::phrases::check_icon(icon)?;
    }
    Ok(())
}

fn matching(text: &str) -> Option<(&'static str, IconColor)> {
    let text = text.chars().take(256).collect::<String>().to_lowercase();
    let words: std::collections::HashSet<_> = text.split(|c: char| !c.is_alphanumeric()).collect();
    let mut best = None;
    let mut score = 0;
    for &(icon, color, keywords) in PROJECT_ICONS {
        let hits = keywords
            .split_whitespace()
            .filter(|word| words.contains(*word))
            .map(|word| {
                if tuki_protocol::PROJECT_ICON_MODIFIERS.contains(&word) {
                    1
                } else {
                    2
                }
            })
            .sum::<usize>();
        if hits > score {
            best = Some((icon, color));
            score = hits;
        } else if hits == score {
            best = None;
        }
    }
    best
}

use IconColor::{Blue, Green, Orange, Pink, Purple, Red, Teal, Yellow};
const PALETTE: [IconColor; 8] = [Blue, Teal, Purple, Orange, Green, Pink, Yellow, Red];

fn suggest(prefs: &Value, root: &str, choice: Option<(&str, IconColor)>) -> ProjectAppearance {
    let (mut icon, mut color) = choice.unwrap_or(("folder", Blue));
    // Prefer an equally relevant alternative over changing an older project.
    let mut counts = [0usize; 8];
    let mut leaves = [0usize; 8];
    if let Some(all) = prefs["projectAppearances"].as_object() {
        for (other, value) in all {
            if other == root || prefs["projectIcons"][other].is_string() {
                continue;
            }
            let Some(other_icon) = value["icon"].as_str().or(value["suggestedIcon"].as_str())
            else {
                continue;
            };
            let tally = if other_icon == icon {
                &mut counts
            } else if icon == "sprout" && other_icon == "leaf" {
                &mut leaves
            } else {
                continue;
            };
            let other_color = value.get("color").unwrap_or(&value["suggestedColor"]);
            if let Some(index) = PALETTE.iter().position(|c| json!(c) == *other_color) {
                tally[index] += 1;
            }
        }
    }
    if icon == "sprout" && leaves.iter().sum::<usize>() < counts.iter().sum::<usize>() {
        icon = "leaf";
        color = Teal;
        counts = leaves;
    }
    let index = PALETTE.iter().position(|c| *c == color).unwrap_or_default();
    let selected = (index..index + 8)
        .map(|i| i % 8)
        .min_by_key(|&i| counts[i])
        .unwrap_or(index);
    ProjectAppearance {
        suggested_icon: icon.to_owned(),
        suggested_color: PALETTE[selected],
        icon: None,
        color: None,
    }
}

pub(in crate::runtime) fn assign(
    prefs: &mut Value,
    folder: &ProjectFolder,
    edit: ProjectAppearanceEdit,
) -> Result<bool> {
    let root = &folder.root;
    if !folder.primary || folder.id.is_none() {
        return Ok(false);
    }
    validate(&edit)?;
    let current = &prefs["projectAppearances"][root];
    let mut appearance: ProjectAppearance = if current.is_object() {
        serde_json::from_value(current.clone())?
    } else {
        let name = prefs["projectTitles"][root]
            .as_str()
            .unwrap_or(&folder.name);
        suggest(prefs, root, matching(name))
    };
    if let Some(icon) = edit.icon {
        super::super::preferences::apply_override(prefs, "projectIcons", root, Some(None));
        appearance.icon = icon;
    }
    if let Some(color) = edit.color {
        appearance.color = color;
    }
    let value = json!(appearance);
    if prefs["projectAppearances"][root] == value {
        return Ok(false);
    }
    prefs["projectAppearances"][root] = value;
    Ok(true)
}

impl Data {
    pub(in crate::runtime) fn project_preferences(
        &self,
        folder: &ProjectFolder,
        edit: ProjectAppearanceEdit,
    ) -> Result<Option<Value>> {
        if !folder.primary || folder.id.is_none() {
            return Ok(None);
        }
        let mut prefs = self.preferences.clone();
        Ok(assign(&mut prefs, folder, edit)?.then_some(prefs))
    }
}

impl Hub {
    pub(in crate::runtime) fn refine_project(
        self: &Arc<Self>,
        data: &Data,
        workspace: &str,
        text: &str,
    ) {
        let Some(project) = data.primary_folder(workspace) else {
            return;
        };
        if data.preferences["projectAppearances"][&project.root]["suggestedIcon"] != "folder" {
            return;
        }
        let Some(choice) = matching(text) else { return };
        let id = project.id.clone().expect("primary project");
        let hub = Arc::clone(self);
        tokio::spawn(async move {
            let mut data = hub.data.lock().await;
            let Some(project) = data.project_by_id(&id) else {
                return;
            };
            let root = &project.root;
            let current = &data.preferences["projectAppearances"][root];
            if current["suggestedIcon"] != "folder" {
                return;
            }
            let mut next = data.preferences.clone();
            let suggestion = suggest(&next, root, Some(choice));
            // Only update the automatic layer, even if a viewer made a choice meanwhile.
            next["projectAppearances"][root]["suggestedIcon"] = json!(suggestion.suggested_icon);
            next["projectAppearances"][root]["suggestedColor"] = json!(suggestion.suggested_color);
            if data.save_preferences(&hub.store, next).await.is_ok() {
                hub.notify();
            } else {
                tracing::warn!("Could not save the suggested project icon");
            }
        });
    }
}
