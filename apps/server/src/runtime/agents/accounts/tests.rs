use super::*;

#[tokio::test]
async fn limits_follow_sign_in_across_roots_without_exposing_account_data() -> Result<()> {
    use crate::storage::{Operation::UsageLimits, Store, sqlite::Sqlite};
    let mut data = Data::default();
    let store = Store::new(Sqlite::open(Path::new(":memory:"))?);
    let history = || store.run(UsageLimits { start: 0 });
    let marker = format!("{}{}", crate::runtime::agent_tools::secrets::PREFIX, uuid());
    data.update_account(
        &store,
        "agent".into(),
        "one".into(),
        json!({"limitOwner":"first","meters":[{"percent":34,"label":marker}]}),
        None,
    )
    .await?;
    data.update_account(
        &store,
        "agent".into(),
        "two".into(),
        json!({"meters":[]}),
        None,
    )
    .await?;
    let saved = history().await?;
    assert_eq!(saved[0]["meters"][0]["percent"], 34);
    assert_eq!(saved[0]["meters"][0]["label"], "[credential hidden]");
    assert!(!saved.to_string().contains("first"));
    data.update_account(
        &store,
        "agent".into(),
        "two".into(),
        json!({"state":"unknown","limitOwner":null}),
        None,
    )
    .await?;
    assert_eq!(history().await?, saved);
    data.update_account(
        &store,
        "agent".into(),
        "three".into(),
        json!({"limitOwner":"second","meters":[{"percent":0}]}),
        None,
    )
    .await?;
    let after = history().await?;
    assert_eq!(after.as_array().unwrap().len(), 1);
    assert_eq!(after[0]["meters"][0]["percent"], 0);
    data.update_account(
        &store,
        "agent".into(),
        "one".into(),
        json!({"limitOwner":"signed-out","meters":[{"percent":77}]}),
        None,
    )
    .await?;
    assert_eq!(history().await?, json!([]));
    Ok(())
}

#[test]
fn account_previews_match_exact_installations_and_keep_native_contexts_separate() {
    for id in [
        "registry-kimi",
        "registry-kiro-copy",
        "registry-pi",
        "registry-unknown",
    ] {
        assert_eq!(folder_variable(id), None);
    }
    assert!(!compatible("registry-kiro", "2.9.0"));
    assert!(!compatible("registry-kiro", ""));
    assert!(compatible("registry-kiro", "3.14.0"));
    assert!(!native_contexts("registry-kiro~00000001"));
    assert!(native_contexts("registry-codex-acp~00000001"));
}

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("tuki-accounts-{}", uuid()));
        fs::create_dir(&dir).unwrap();
        let root = dunce::canonicalize(dir).unwrap();
        fs::create_dir(root.join("profile")).unwrap();
        Self(root)
    }

    fn dir(&self, name: &str) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn profile(&self) -> PathBuf {
        self.0.join("profile")
    }

    fn choose(&self, path: &Path, taken: &[(PathBuf, String)]) -> Result<PathBuf> {
        existing(path.to_str().unwrap(), &self.profile(), taken)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn link(source: &Path, target: &Path) {
    #[cfg(windows)]
    junction::create(source, target).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(source, target).unwrap();
}

#[test]
fn a_chosen_folder_is_separate_from_other_accounts_home_and_the_profile() {
    let f = Fixture::new();
    let work = f.dir("work");
    assert_eq!(f.choose(&work, &[]).unwrap(), work);
    let taken = [(work.clone(), "Claude Code · Work".to_owned())];
    let error = f.choose(&work, &taken).unwrap_err().to_string();
    assert!(error.contains("Claude Code · Work"), "{error}");
    assert!(f.choose(&f.dir("work/nested"), &taken).is_err());
    let nested = [(f.dir("work/nested"), "Nested".to_owned())];
    assert!(f.choose(&work, &nested).is_err());
    let alias = f.0.join("alias");
    link(&work, &alias);
    assert!(f.choose(&alias, &taken).is_err());

    let file = f.0.join("file");
    fs::write(&file, "").unwrap();
    let [.., home] = discovery::homes();
    let home = dunce::canonicalize(home).unwrap();
    for refused in [
        file,
        f.0.join("missing"),
        PathBuf::from("work"),
        work.ancestors().last().unwrap().to_owned(),
        home.parent().unwrap().to_owned(),
        home,
        f.0.clone(),
        f.profile(),
        f.dir("profile/managed"),
        f.dir("profile/agent-accounts"),
        f.dir("profile/agent-accounts/kept/nested"),
    ] {
        assert!(f.choose(&refused, &[]).is_err(), "{}", refused.display());
    }
    // A folder kept from a removed account can be connected again.
    let kept = f.dir("profile/agent-accounts/kept");
    assert_eq!(f.choose(&kept, &[]).unwrap(), kept);
}

#[test]
fn deletion_stays_inside_the_account_folder() {
    let f = Fixture::new();
    let folder = create(&f.profile(), "1a2b3c4d").unwrap();
    assert!(create(&f.profile(), "1a2b3c4d").is_err());
    let neighbor = create(&f.profile(), "5e6f7a8b").unwrap();
    let outside = f.dir("outside");
    fs::write(outside.join("notes.md"), "Keep").unwrap();
    link(&outside, &folder.join("linked"));
    let swapped = f.profile().join(FOLDERS).join("swapped");
    link(&outside, &swapped);
    for refused in [&outside, &swapped, &f.profile().join(FOLDERS)] {
        assert!(delete(&f.profile(), refused).is_err());
    }
    delete(&f.profile(), &folder).unwrap();
    assert!(!folder.exists() && neighbor.is_dir());
    assert_eq!(
        fs::read_to_string(outside.join("notes.md")).unwrap(),
        "Keep"
    );
}

#[test]
fn a_linked_accounts_folder_is_refused() {
    let f = Fixture::new();
    link(&f.dir("outside"), &f.profile().join(FOLDERS));
    assert!(create(&f.profile(), "1a2b3c4d").is_err());
    assert_eq!(fs::read_dir(f.0.join("outside")).unwrap().count(), 0);
}

#[test]
fn a_shared_plan_name_is_not_a_shared_sign_in() {
    assert_eq!(sign_in(Some("authenticated / Example Max")), None);
    assert_eq!(sign_in(Some("unauthenticated")), None);
    assert_eq!(
        sign_in(Some("authenticated / Example Max - sam@example.com")),
        Some("Example Max - sam@example.com")
    );
    assert_eq!(checked_name("  Work ").unwrap(), "Work");
    for name in ["", " ", "a\nb", &"a".repeat(41)] {
        assert!(checked_name(name).is_err());
    }
}
