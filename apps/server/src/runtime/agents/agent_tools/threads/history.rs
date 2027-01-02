use super::{Data, Thread, Value, json};

fn messages(
    t: &Thread,
) -> impl DoubleEndedIterator<Item = (&crate::runtime::conversations::Entry, &str, &str)> {
    t.entries.iter().filter_map(|e| {
        let (role, text) = e.visible_message()?;
        Some((e, role, text))
    })
}

pub(super) fn summary(t: &Thread) -> Value {
    let mut summary = json!({"threadId": t.meta.id, "parentId": t.meta.fields["parentId"],
        "title": t.meta.fields["title"], "provider": t.meta.provider, "status": t.chat.status,
        "updated": t.meta.fields["updated"],
        "revision": t.organization_revision, "pinned":t.meta.fields["pinned"] == true,
        "archived": t.meta.fields["archived"] == true,"unread":t.meta.fields["unread"] == true});
    summary["labelIds"] = json!(t.label_ids().collect::<Vec<_>>());
    if let Some(position) = t.handoff_position() {
        summary["handoffPosition"] = json!(position);
    }
    summary
}

pub(super) fn list(
    d: &Data,
    root: &str,
    query: Option<&str>,
    limit: Option<usize>,
    labels: &[String],
    any: bool,
) -> Value {
    let query = query.map(str::to_lowercase);
    let mut threads: Vec<_> = d
        .threads
        .values()
        .filter(|t| t.searchable_in(root))
        .filter(|t| {
            let has = |id: &String| t.label_ids().any(|s| s == id);
            labels.is_empty()
                || if any {
                    labels.iter().any(has)
                } else {
                    labels.iter().all(has)
                }
        })
        .collect();
    threads.sort_unstable_by_key(|t| {
        (
            std::cmp::Reverse(t.meta.fields["updated"].as_u64()),
            &t.meta.id,
        )
    });
    let matches = threads.into_iter().filter(|t| {
        query.as_ref().is_none_or(|q| {
            t.meta.fields["title"]
                .as_str()
                .is_some_and(|s| s.to_lowercase().contains(q))
                || messages(t)
                    .rev()
                    .any(|(_, _, text)| text.to_lowercase().contains(q))
        })
    });
    json!({"threads":matches.take(limit.unwrap_or(20)).map(summary).collect::<Vec<_>>()})
}

pub(super) fn read(
    t: &Thread,
    owner: &str,
    limit: Option<usize>,
    before: Option<i64>,
) -> (Value, Vec<String>) {
    let mut results = vec![];
    let mut data = summary(t);
    let mut remaining = 32_000;
    let mut page = vec![];
    for (entry, role, text) in messages(t)
        .rev()
        .filter(|(entry, _, _)| before.is_none_or(|n| entry.position < n))
        .take(limit.unwrap_or(20))
    {
        let end = text.floor_char_boundary(remaining);
        if end == text.len()
            && let Some(id) = entry.completed_result(owner)
        {
            results.push(id.to_owned());
        }
        page.push(
            json!({"position":entry.position,"role":role,"text":&text[..end],"truncated":end<text.len()}),
        );
        remaining -= end;
        if end < text.len() || remaining == 0 {
            break;
        }
    }
    page.reverse();
    data["messages"] = Value::Array(page);
    (data, results)
}
