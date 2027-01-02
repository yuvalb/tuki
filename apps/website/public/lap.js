const corners = [
  {
    n: 3,
    xy: [84, 85],
    off: [-9, -19],
    a: [211, 216, 218, 211, 186, 156, 128, 110, 107, 113, 121, 135, 148, 158, 168, 178, 187],
    b: [212, 218, 222, 217, 201, 172, 141, 118, 111, 119, 131, 146, 161, 169, 177, 186, 193],
  },
  {
    n: 7,
    xy: [204, 97],
    off: [-36, 8],
    a: [204, 213, 219, 214, 198, 169, 136, 111, 102, 105, 113, 131, 145, 156, 171, 181, 189],
    b: [205, 214, 222, 225, 218, 193, 156, 132, 120, 127, 143, 159, 170, 182, 193, 201, 207],
  },
  {
    n: 12,
    xy: [143, 140],
    off: [-39, 3],
    a: [187, 195, 203, 206, 201, 184, 152, 129, 120, 126, 140, 152, 167, 183, 195, 210, 216],
    b: [191, 200, 208, 214, 209, 188, 158, 130, 117, 121, 135, 149, 163, 178, 193, 208, 215],
  },
];
const el = (id) => document.getElementById(id),
  X = (i) => 39 + i * 21.5,
  Y = (v) => 175 - (v - 80) * 1.015;
let chosen;
for (let v = 80; v <= 240; v += 40)
  el("grid").innerHTML +=
    '<path stroke="#2a3248" d="M39 ' +
    Y(v) +
    'H383"/><text x="29" y="' +
    (Y(v) + 4) +
    '" text-anchor="end">' +
    v +
    "</text>";
for (let i = 0; i <= 16; i += 4)
  el("grid").innerHTML +=
    '<text x="' + X(i) + '" y="199" text-anchor="middle">' + (i - 8) * 25 + " m</text>";
function trace(vs) {
  let d = "M39 " + Y(vs[0]);
  for (let i = 1; i < vs.length; i++) {
    const a = vs[i - 1],
      b = vs[i];
    const d1 = (b - (vs[i - 2] ?? a)) / 6,
      d2 = ((vs[i + 1] ?? b) - a) / 6;
    d +=
      " C" +
      X(i - 2 / 3) +
      " " +
      Y(a + d1) +
      " " +
      X(i - 1 / 3) +
      " " +
      Y(b - d2) +
      " " +
      X(i) +
      " " +
      Y(b);
  }
  return d;
}
function read(i) {
  for (const k of ["A", "B"]) {
    let v = chosen[k.toLowerCase()][i],
      dot = el("p" + k);
    dot.setAttribute("cx", X(i));
    dot.setAttribute("cy", Y(v));
    el(k === "A" ? "ref" : "new").textContent = k + "  " + v;
  }
  el("cursor").setAttribute("x1", X(i));
  el("cursor").setAttribute("x2", X(i));
  const diff = chosen.b[i] - chosen.a[i];
  document.querySelector("output").textContent =
    (diff > 0 ? "+" : "") + diff + " km/h " + (i === 8 ? "at apex" : "at " + (i - 8) * 25 + " m");
  document.querySelector("output").style.color = diff < 0 ? "var(--a)" : "var(--b)";
}
function select(c) {
  chosen = c;
  el("turn").textContent = "Turn " + c.n;
  el("lineA").setAttribute("d", trace(c.a));
  el("lineB").setAttribute("d", trace(c.b));
  el("area").setAttribute("d", trace(c.b) + " L383 175 H39 Z");
  el("pins").innerHTML = corners
    .map(
      (p) =>
        '<g transform="translate(' +
        p.xy.join(" ") +
        ')" data-turn="' +
        p.n +
        '">' +
        (p === c ? '<circle r="17" fill="#adf651" opacity=".2"/>' : "") +
        '<circle r="' +
        (p === c ? 8 : 5) +
        '" fill="' +
        (p === c ? "#adf651" : "#0e1220") +
        '" stroke="white" stroke-width="2.5"/><text x="' +
        p.off[0] +
        '" y="' +
        p.off[1] +
        '" style="fill:' +
        (p === c ? "#adf651" : "#bbc6de") +
        '">T' +
        p.n +
        "</text></g>",
    )
    .join("");
  document
    .querySelectorAll("button")
    .forEach((b, i) => b.setAttribute("aria-pressed", corners[i] === c));
  read(8);
}
corners.forEach((c) => {
  let b = document.createElement("button");
  b.textContent = "Turn " + c.n;
  b.onclick = () => select(c);
  document.querySelector("nav").append(b);
});
el("pins").onclick = (e) => {
  const g = e.target.closest("[data-turn]");
  if (g) select(corners.find((c) => c.n === +g.dataset.turn));
};
el("graph").onpointermove = (e) => {
  const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(
    el("graph").getScreenCTM().inverse(),
  );
  read(Math.max(0, Math.min(16, Math.round((point.x - 39) / 21.5))));
};
el("graph").onpointerleave = () => read(8);
select(corners[1]);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") parent.postMessage("close-lap", "*");
});
