const packages = {
  windows: { label: "Windows", variant: "x64", suffix: "-x64.exe" },
  mac: { label: "macOS", variant: "Apple silicon", suffix: "-mac-arm64.dmg" },
  linux: {
    label: "Linux",
    variant: "x64 AppImage",
    suffix: "-linux-x86_64.AppImage",
  },
  deb: { label: "Linux", variant: "amd64 .deb", suffix: "-linux-amd64.deb" },
};
type Platform = keyof typeof packages;

function detect(): Platform | undefined {
  const hints = (
    navigator as Navigator & {
      userAgentData?: { platform: string; mobile: boolean };
    }
  ).userAgentData;
  const os = hints?.platform || navigator.userAgent;
  if (hints?.mobile || /Android|iPhone|iPad|iPod|CrOS|Mobile/i.test(navigator.userAgent)) return;
  if (/Windows/i.test(os)) return "windows";
  if (/Mac/i.test(os) && navigator.maxTouchPoints < 2) return "mac";
  if (/Linux/i.test(os) && !/arm|aarch64|i686/i.test(navigator.userAgent)) return "linux";
}

type Release = {
  draft: boolean;
  prerelease: boolean;
  immutable: boolean;
  tag_name: string;
  assets: { name: string; state: string }[];
};

const releases = "https://github.com/celium-io/tuki/releases";
async function resolveInstaller(platform: Platform) {
  const response = await fetch("https://api.github.com/repos/celium-io/tuki/releases?per_page=10", {
    credentials: "omit",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error("Could not read releases");
  const list: Release[] = await response.json();
  const release = list.find(
    (r) =>
      !r.draft &&
      r.prerelease &&
      r.immutable &&
      /^v\d+\.\d+\.\d+-nightly\.\d{8}\.\d+(?:\.\d+)?$/.test(r.tag_name),
  );
  if (!release) throw Error("No nightly release");
  const prefix = platform === "windows" ? "Tuki-Setup-" : "Tuki-";
  const name = prefix + release.tag_name.slice(1) + packages[platform].suffix;
  const uploaded = (file: string) =>
    release.assets.some((a) => a.name === file && a.state === "uploaded");
  if (!uploaded(name) || !uploaded("SHA256SUMS")) throw Error("Incomplete release");
  return releases + "/download/" + release.tag_name + "/" + name;
}

const primary = document.querySelector<HTMLAnchorElement>(".primary")!;
const picker = document.querySelector("details")!;
const message = document.querySelector<HTMLElement>("[role=status]")!;
const summary = picker.querySelector("summary")!;
let pending = false;

async function download(platform: Platform) {
  if (pending) return;
  pending = true;
  if (picker.open) summary.focus();
  picker.open = false;
  message.textContent = "Finding the latest nightly…";
  try {
    location.assign(await resolveInstaller(platform));
    message.textContent = "";
  } catch {
    const link = document.createElement("a");
    link.href = releases;
    link.textContent = "Choose a download on GitHub";
    message.replaceChildren("Couldn’t confirm the installer. ", link);
  } finally {
    pending = false;
  }
}

const detected = detect();
if (detected) {
  primary.querySelector("span")!.textContent = "Download for " + packages[detected].label;
  document.querySelector("#variant")!.textContent = " · " + packages[detected].variant;
  summary.textContent = "Other platforms";
  primary.onclick = (event) => {
    event.preventDefault();
    void download(detected);
  };
}
for (const option of picker.querySelectorAll<HTMLButtonElement>("button[data-platform]")) {
  option.hidden = false;
  option.onclick = () => void download(option.dataset.platform as Platform);
}
document.addEventListener("click", (event) => {
  if (!picker.contains(event.target as Node)) picker.open = false;
});
picker.onkeydown = (event) => {
  if (event.key === "Escape") {
    picker.open = false;
    summary.focus();
  }
};
