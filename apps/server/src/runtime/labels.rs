//! The catalog belongs to the profile. Thread metadata stores only stable IDs.
use super::{Data, Result, Store, Thread, Value, json, uuid};
use std::collections::HashSet;
use tuki_protocol::{LabelChange, ThreadLabel};

const STALE: &str = "Labels changed. Reopen the label picker.";
fn valid_text(s: &str, limit: usize) -> bool {
    s.trim() == s && s.encode_utf16().count() <= limit && !s.contains(char::is_control)
}

pub(super) fn validate(labels: &[ThreadLabel]) -> Result<()> {
    if labels.len() > 256 {
        return Err("A profile can have up to 256 labels.".into());
    }
    let mut names = HashSet::new();
    let mut ids = HashSet::new();
    for l in labels {
        uuid::Uuid::parse_str(&l.id)?;
        uuid::Uuid::parse_str(&l.revision)?;
        if !ids.insert(&l.id)
            || l.name.is_empty()
            || !valid_text(&l.name, 48)
            || l.name.contains('"')
            || !valid_text(&l.description, 240)
            || l.color.len() != 7
            || !l.color.starts_with('#')
            || !l.color[1..].bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err("Use a name of 1–48 characters without double quotes, a hex color and a description up to 240 characters.".into());
        }
        if !names.insert(l.name.to_lowercase()) {
            return Err("A label with this name already exists.".into());
        }
    }
    Ok(())
}

impl Thread {
    pub(in crate::runtime) fn label_ids(&self) -> impl Iterator<Item = &str> {
        self.meta.fields["labelIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
    }
}

fn find(labels: &[ThreadLabel], id: &str, revision: &str) -> Result<usize> {
    labels
        .iter()
        .position(|l| l.id == id && l.revision == revision)
        .ok_or_else(|| STALE.into())
}

pub(in crate::runtime) fn check_ids(labels: &[ThreadLabel], ids: &[String]) -> Result<()> {
    if ids.len() > labels.len()
        || ids
            .iter()
            .enumerate()
            .any(|(i, id)| ids[..i].contains(id) || !labels.iter().any(|l| &l.id == id))
    {
        return Err(STALE.into());
    }
    Ok(())
}

impl Data {
    pub(in crate::runtime) fn labels(&self) -> Result<Vec<ThreadLabel>> {
        match self.preferences.get("threadLabels") {
            None => Ok(vec![]),
            Some(value) => Ok(serde_json::from_value(value.clone())?),
        }
    }

    pub(in crate::runtime) async fn change_labels(
        &mut self,
        store: &Store,
        change: LabelChange,
    ) -> Result<Option<ThreadLabel>> {
        use LabelChange::*;
        let mut labels = self.labels()?;
        let mut changes = vec![];
        let mut created = None;
        let catalog = !matches!(change, Assign { .. });
        match change {
            Create {
                name,
                color,
                description,
                thread_ids,
            } => {
                let label = ThreadLabel {
                    id: uuid(),
                    revision: uuid(),
                    name: name.trim().into(),
                    color,
                    description: description.trim().into(),
                };
                labels.push(label.clone());
                if !thread_ids.is_empty() {
                    changes = self.assignments(thread_ids, std::slice::from_ref(&label.id), &[])?;
                }
                created = Some(label);
            }
            Edit {
                id,
                revision,
                name,
                color,
                description,
            } => {
                let i = find(&labels, &id, &revision)?;
                labels[i] = ThreadLabel {
                    id,
                    revision: uuid(),
                    name: name.trim().into(),
                    color,
                    description: description.trim().into(),
                };
            }
            Merge {
                ref id,
                ref revision,
                ..
            }
            | Delete {
                ref id,
                ref revision,
            } => {
                let i = find(&labels, id, revision)?;
                labels.remove(i);
                let target = if let Merge {
                    ref into,
                    ref into_revision,
                    ..
                } = change
                {
                    find(&labels, into, into_revision)?;
                    Some(into.as_str())
                } else {
                    None
                };
                for t in self
                    .threads
                    .values()
                    .chain(self.removed_threads())
                    .filter(|t| t.label_ids().any(|s| s == id))
                {
                    let mut ids: Vec<_> = t.label_ids().filter(|s| *s != id).collect();
                    if let Some(to) = target
                        && !ids.contains(&to)
                    {
                        ids.push(to)
                    }
                    changes.push((t.id(), json!({"labelIds":ids})));
                }
            }
            Assign {
                thread_ids,
                add,
                remove,
            } => {
                check_ids(&labels, &add)?;
                check_ids(&labels, &remove)?;
                if add.iter().any(|id| remove.contains(id)) || add.is_empty() && remove.is_empty() {
                    return Err("Choose distinct labels to add or remove.".into());
                }
                changes = self.assignments(thread_ids, &add, &remove)?;
            }
        }
        let preferences = if catalog {
            validate(&labels)?;
            let mut prefs = self.preferences.clone();
            prefs["threadLabels"] = json!(labels);
            Some(prefs)
        } else {
            None
        };
        self.commit_thread_fields(store, changes, preferences)
            .await?;
        Ok(created)
    }

    fn assignments(
        &self,
        thread_ids: Vec<String>,
        add: &[String],
        remove: &[String],
    ) -> Result<Vec<(String, Value)>> {
        if !(1..=500).contains(&thread_ids.len()) {
            return Err("Choose 1–500 threads.".into());
        }
        let mut changes = vec![];
        for id in thread_ids.into_iter().collect::<HashSet<_>>() {
            let t = self
                .threads
                .get(&id)
                .filter(|t| t.composer.is_none() && t.meta.fields["archived"] != true)
                .ok_or("Choose a saved, active thread.")?;
            self.check(&t.meta.workspace)?;
            let mut ids: Vec<_> = t
                .label_ids()
                .filter(|s| !remove.iter().any(|v| v == s))
                .collect();
            for label in add {
                if !ids.contains(&label.as_str()) {
                    ids.push(label)
                }
            }
            if ids.iter().copied().ne(t.label_ids()) {
                changes.push((id, json!({"labelIds":ids})));
            }
        }
        Ok(changes)
    }
}
