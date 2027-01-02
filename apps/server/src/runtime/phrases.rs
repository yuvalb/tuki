//! Reusable prompts shared by every viewer. Each phrase keeps its own number
//! key, so removing one never moves another shortcut.
use super::{Data, LabFeature, Result, uuid};
use crate::storage::Store;
use serde_json::json;
use tuki_protocol::{PhraseContent, PinnedPhrase};

// Match the text fields, which count UTF-16 units.
const MAX_TEXT: usize = 4000;
const MAX_ICON: usize = 64;
const CHANGED: &str = "This phrase changed. Close the editor and open it again.";

fn check(content: &PhraseContent) -> Result<()> {
    if !(1..=9).contains(&content.slot) {
        return Err("Choose a shortcut from 1 to 9.".into());
    }
    if content.text.trim().is_empty() || content.text.encode_utf16().count() > MAX_TEXT {
        return Err("Enter a phrase of up to 4,000 characters.".into());
    }
    // Viewers draw names they do not know with a stand-in icon.
    check_icon(&content.icon)
}

pub(super) fn check_icon(icon: &str) -> Result<()> {
    if icon.is_empty()
        || icon.len() > MAX_ICON
        || !icon
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err("Choose an icon from the list.".into());
    }
    Ok(())
}

pub(super) fn validate(phrases: &[PinnedPhrase]) -> Result<()> {
    for (index, phrase) in phrases.iter().enumerate() {
        check(&phrase.content)?;
        if phrases[..index]
            .iter()
            .any(|other| other.id == phrase.id || other.content.slot == phrase.content.slot)
        {
            return Err("Another phrase uses this shortcut. Choose a free one.".into());
        }
    }
    Ok(())
}

fn find(phrases: &[PinnedPhrase], id: &str, revision: &str) -> Result<usize> {
    phrases
        .iter()
        .position(|phrase| phrase.id == id && phrase.revision == revision)
        .ok_or_else(|| CHANGED.into())
}

impl Data {
    fn phrases(&self) -> Result<Vec<PinnedPhrase>> {
        self.require_lab(LabFeature::PinnedPhrases)?;
        // Never replace a list this version cannot read.
        serde_json::from_value(self.preferences["pinnedPhrases"].clone())
            .map_err(|_| "Could not read the saved phrases. Update Tuki and try again.".into())
    }

    async fn save_phrases(&mut self, store: &Store, mut phrases: Vec<PinnedPhrase>) -> Result<()> {
        validate(&phrases)?;
        phrases.sort_by_key(|phrase| phrase.content.slot);
        let mut preferences = self.preferences.clone();
        preferences["pinnedPhrases"] = json!(phrases);
        self.save_preferences(store, preferences).await
    }

    pub(super) async fn pin_phrase(&mut self, store: &Store, content: PhraseContent) -> Result<()> {
        let mut phrases = self.phrases()?;
        phrases.push(PinnedPhrase {
            id: uuid(),
            revision: uuid(),
            content,
        });
        self.save_phrases(store, phrases).await
    }

    pub(super) async fn edit_phrase(
        &mut self,
        store: &Store,
        id: &str,
        revision: &str,
        content: PhraseContent,
    ) -> Result<()> {
        let mut phrases = self.phrases()?;
        let index = find(&phrases, id, revision)?;
        phrases[index].revision = uuid();
        phrases[index].content = content;
        self.save_phrases(store, phrases).await
    }

    pub(super) async fn unpin_phrase(
        &mut self,
        store: &Store,
        id: &str,
        revision: &str,
    ) -> Result<()> {
        let mut phrases = self.phrases()?;
        phrases.remove(find(&phrases, id, revision)?);
        self.save_phrases(store, phrases).await
    }
}
