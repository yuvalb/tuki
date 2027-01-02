import type { Bookmark } from "../../src/platform/bookmarks";

// Fictional sites. Keep the source art local so a capture never requests a real favicon.
const sites = [
  {
    name: "Pitwall",
    color: "#ff9738",
    art: '<path d="M4 19 10 13 15 17 23 8M18 8H23V13M4 24H24" fill="none" stroke="#32182b" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  {
    name: "Tracklist",
    color: "#7452ec",
    art: '<path fill="#cfc2ff" d="m4 17 10 5 10-5v4l-10 5-10-5z"/><path fill="white" d="M3 12 14 4l11 8-11 7z"/><circle cx="14" cy="12" r="2.5" fill="#7452ec"/>',
  },
  {
    name: "Crew Radio",
    color: "#f9efff",
    art: '<path fill="#ed3471" d="M3 6h16v11h-9l-5 4v-4H3z"/><path fill="#00a3b2" d="M10 12h15v10h-2v4l-5-4h-8z"/><path fill="#392069" d="M10 12h9v5h-9z"/>',
  },
  {
    name: "Relaybox",
    color: "#39e8a3",
    art: '<path d="m4 8 10 8L24 8M5 21l5-5m13 5-5-5" fill="none" stroke="#053943" stroke-width="2.5"/><rect x="4" y="7" width="20" height="15" rx="3" stroke="#053943" stroke-width="2.5" fill="none"/>',
  },
];

export async function pinBookmarks() {
  const bookmarks = await Promise.all(
    sites.map(async ({ name, color, art }, index): Promise<Bookmark> => {
      const image = new Image();
      image.src =
        "data:image/svg+xml," +
        encodeURIComponent(
          `<svg xmlns="http://www.w3.org/2000/svg" width="56" height="56" viewBox="0 0 28 28"><rect width="28" height="28" rx="6" fill="${color}"/>${art}</svg>`,
        );
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 56;
      canvas.getContext("2d")!.drawImage(image, 0, 0);
      return {
        id: "00000000-0000-4000-8000-00000000000" + index,
        name,
        url: "https://" + name.toLowerCase().replaceAll(" ", "") + ".example.com/",
        icon: canvas.toDataURL(),
        pinned: true,
      };
    }),
  );
  localStorage.setItem("tuki.bookmarks", JSON.stringify(bookmarks));
  window.tuki.bookmarks = {
    layout: async () => {},
    action: async () => {},
    watch: () => () => {},
  };
}
