// biome-ignore-all lint: the art is ported as drawn in the approved design.
// The heart from the approved design, painted once into bitmaps. Nothing here runs per frame.
const rnd = (seed) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const hash = (s) => {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
};
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t),
  rgb = (c, a = 1) => `rgb(${c[0] | 0} ${c[1] | 0} ${c[2] | 0}/${a})`;
// edge, body, lit, fibre, shine
const TONES = {
  live: [
    [58, 4, 12],
    [168, 16, 34],
    [226, 46, 60],
    [255, 112, 112],
    [255, 205, 196],
  ],
  idle: [
    [38, 12, 14],
    [86, 26, 32],
    [112, 40, 46],
    [140, 66, 68],
    [190, 130, 126],
  ],
  wait: [
    [96, 52, 2],
    [206, 142, 26],
    [246, 196, 78],
    [255, 222, 136],
    [255, 246, 214],
  ],
  block: [
    [34, 20, 58],
    [98, 70, 150],
    [140, 110, 200],
    [182, 154, 240],
    [226, 212, 255],
  ],
  done: [
    [88, 58, 52],
    [176, 140, 128],
    [222, 198, 186],
    [240, 222, 212],
    [255, 250, 246],
  ],
};
const LIGHT_TONES = {
  ...TONES,
  live: [
    [120, 8, 24],
    [190, 24, 42],
    [226, 62, 74],
    [250, 130, 128],
    [255, 228, 222],
  ],
  idle: [
    [176, 130, 124],
    [206, 166, 160],
    [222, 188, 182],
    [232, 206, 200],
    [250, 238, 234],
  ],
  done: [
    [120, 92, 84],
    [178, 150, 140],
    [208, 186, 176],
    [232, 216, 208],
    [255, 252, 248],
  ],
};
let palette = TONES;
// A path through points, sampled evenly. `at(t)` gives the radius.
function sample(d, step = 3) {
  const p = (sample.p ||= document.createElementNS("http://www.w3.org/2000/svg", "path"));
  p.setAttribute("d", d);
  const L = p.getTotalLength(),
    n = Math.max(2, Math.ceil(L / step)),
    o = [];
  for (let i = 0; i <= n; i++) {
    const q = p.getPointAtLength((L * i) / n);
    o.push({ x: q.x, y: q.y, t: i / n, s: (L * i) / n });
  }
  o.forEach((q, i) => {
    const a = o[Math.max(0, i - 1)],
      b = o[Math.min(n, i + 1)],
      l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    q.nx = -(b.y - a.y) / l;
    q.ny = (b.x - a.x) / l;
  });
  o.L = L;
  return o;
}
function ribbon(g, pts, rad, mid, half) {
  g.beginPath();
  for (const q of pts) {
    const r = rad(q.t),
      m = mid(q) * r,
      h = half * r;
    g.lineTo(q.x + q.nx * (m - h), q.y + q.ny * (m - h));
  }
  for (let i = pts.length; i--; ) {
    const q = pts[i],
      r = rad(q.t),
      m = mid(q) * r,
      h = half * r;
    g.lineTo(q.x + q.nx * (m + h), q.y + q.ny * (m + h));
  }
  g.closePath();
}
function tube(g, pts, rad, toneAt, seed, o = {}) {
  const R = rnd(seed),
    lit = (q) => (q.nx * -0.55 + q.ny * -0.83) * 0.42,
    col = (k, q) =>
      typeof toneAt === "function" ? mix(toneAt(q.t)[0][k], toneAt(q.t)[1][k], toneAt(q.t)[2]) : toneAt[k];
  const paint = (k, a) => {
    if (typeof toneAt !== "function") return rgb(toneAt[k], a);
    const A = pts[0],
      B = pts.at(-1),
      gr = g.createLinearGradient(A.x, A.y, B.x, B.y);
    for (const t of [0, 0.4, 0.6, 0.8, 1]) gr.addColorStop(t, rgb(col(k, { t }), a));
    return gr;
  };
  if (!o.flat) {
    g.save();
    g.shadowColor = o.shadow ?? "rgb(0 0 0/.55)";
    g.shadowBlur = o.blur ?? 9;
    g.shadowOffsetY = 3 * (g.dpr || 1);
    ribbon(g, pts, rad, () => 0, 1);
    g.fillStyle = paint(0, 1);
    g.fill();
    g.restore();
  }
  g.save();
  ribbon(g, pts, rad, () => 0, 1);
  g.fillStyle = paint(0, 1);
  g.fill();
  g.clip();
  const N = 8;
  for (let i = 1; i <= N; i++) {
    ribbon(g, pts, rad, (q) => (lit(q) * i) / N, 1 - i / (N + 0.6));
    g.fillStyle = paint(i < 5 ? 1 : 2, 0.34);
    g.fill();
  }
  // Fibres wind round the tube; only the near side shows.
  const mean = rad(0.5),
    count = Math.round(Math.min(o.max ?? 90, Math.max(5, mean * (o.dense ?? 2.6))));
  g.lineCap = "round";
  for (let i = 0; i < count; i++) {
    const ph = R() * 6.283,
      tw = (R() - 0.5) * (o.twist ?? 0.035),
      k = R(),
      w = 0.35 + R() * (o.thick ?? 1.1),
      a = 0.16 + R() * 0.4,
      wob = R() * 9;
    g.strokeStyle = k < 0.42 ? paint(0, a * 1.15) : k < 0.8 ? paint(3, a * 0.75) : paint(2, a);
    g.lineWidth = w;
    g.beginPath();
    let pen = false;
    for (const q of pts) {
      const f = ph + tw * q.s + Math.sin(q.s * 0.03 + wob) * 0.25;
      if (Math.cos(f) < 0.12) {
        pen = false;
        continue;
      }
      const r = rad(q.t) * Math.sin(f) * 0.97,
        x = q.x + q.nx * r,
        y = q.y + q.ny * r;
      pen ? g.lineTo(x, y) : g.moveTo(x, y);
      pen = true;
    }
    g.stroke();
  }
  // Wet highlights, broken so they read as gloss and not as an outline.
  for (let i = 0; i < (o.gloss ?? 3); i++) {
    const off = 0.5 + R() * 0.42;
    g.strokeStyle = paint(4, 0.2 + R() * 0.24);
    g.lineWidth = Math.max(0.5, mean * (0.05 + R() * 0.07));
    g.setLineDash([6 + R() * 26, 8 + R() * 44]);
    g.lineDashOffset = R() * 80;
    g.beginPath();
    for (const q of pts) {
      const m = lit(q) * 1.7 * off * rad(q.t);
      g.lineTo(q.x + q.nx * m, q.y + q.ny * m);
    }
    g.stroke();
  }
  g.setLineDash([]);
  g.restore();
}
function bulb(g, x, y, r, T, shadow = true) {
  g.save();
  if (shadow) {
    g.shadowColor = "rgb(0 0 0/.55)";
    g.shadowBlur = 8;
    g.shadowOffsetY = 2;
  }
  const gr = g.createRadialGradient(x - r * 0.35, y - r * 0.42, r * 0.08, x, y, r * 1.04);
  gr.addColorStop(0, rgb(T[2]));
  gr.addColorStop(0.45, rgb(T[1]));
  gr.addColorStop(1, rgb(T[0]));
  g.fillStyle = gr;
  g.beginPath();
  g.arc(x, y, r, 0, 7);
  g.fill();
  g.restore();
  g.fillStyle = rgb(T[4], 0.5);
  g.beginPath();
  g.ellipse(x - r * 0.36, y - r * 0.48, r * 0.26, r * 0.13, -0.6, 0, 7);
  g.fill();
}
function surface(c, w, h) {
  const k = Math.min(devicePixelRatio || 1, 2);
  c.width = Math.ceil(w * k);
  c.height = Math.ceil(h * k);
  c.style.width = w + "px";
  c.style.height = h + "px";
  const g = c.getContext("2d");
  g.setTransform(k, 0, 0, k, 0, 0);
  g.dpr = k;
  return g;
}
// The heart, in a 220 x 240 box. Two layers, because the upper chambers beat just before the lower.
const S = (...a) => sample(a.join(" "), 2.4);
export function paintHeart(k, vent, atria, light) {
  palette = light ? LIGHT_TONES : TONES;
  const T = palette.live,
    dark = palette === TONES ? TONES.live.map((c, i) => (i < 3 ? mix(c, [52, 4, 14], 0.34) : c)) : T,
    vein =
      palette === TONES
        ? [
            [30, 8, 26],
            [92, 22, 50],
            [132, 44, 70],
            [178, 92, 108],
            [226, 176, 180],
          ]
        : [
            [110, 40, 70],
            [168, 72, 98],
            [198, 112, 130],
            [226, 164, 174],
            [255, 230, 230],
          ];
  let g = surface(atria, 220 * k, 240 * k);
  g.scale(k, k);
  tube(g, S("M150 118C158 92 156 66 152 30"), (t) => 12 - 1.5 * t, vein, 11, { dense: 2, gloss: 2 });
  tube(g, S("M170 104C188 96 198 92 212 92"), (t) => 7, vein, 12, { gloss: 1 });
  tube(g, S("M172 120C190 116 200 118 213 122"), (t) => 6, vein, 13, { gloss: 1 });
  tube(g, S("M116 116C122 74 112 30 78 28C48 27 38 48 37 78"), (t) => 18 - 3.5 * t, T, 14, { dense: 3.2, gloss: 4 });
  g.save();
  g.globalCompositeOperation = "destination-out";
  const cut = g.createLinearGradient(0, 58, 0, 80);
  cut.addColorStop(0, "rgb(0 0 0/0)");
  cut.addColorStop(1, "#000");
  g.fillStyle = cut;
  g.fillRect(14, 58, 48, 32);
  g.restore();
  for (const [x, y, dx, s] of [
    [66, 30, -9, 15],
    [84, 26, 1, 16],
    [102, 32, 10, 17],
  ])
    tube(
      g,
      S(`M${x} ${y}C${x + dx * 0.3} ${y - 10} ${x + dx} ${y - 16} ${x + dx * 1.3} ${y - 26}`),
      (t) => 5.5 - t,
      T,
      s,
      { gloss: 1 },
    );
  tube(g, S("M96 122C92 96 100 78 124 72C140 68 156 72 170 66"), (t) => 14 - 3 * t, dark, 18, { dense: 3, gloss: 3 });
  tube(g, S("M160 96C178 112 180 138 164 156"), (t) => 10 + 15 * Math.sin(Math.PI * Math.min(1, t * 1.06)), dark, 19, {
    twist: 0.02,
    dense: 2.6,
    gloss: 3,
  });
  tube(g, S("M62 104C48 116 48 134 60 148"), (t) => 8 + 13 * Math.sin(Math.PI * Math.min(1, t * 1.04)), dark, 20, {
    twist: 0.02,
    dense: 2.6,
    gloss: 3,
  });
  g = surface(vent, 220 * k, 240 * k);
  g.scale(k, k);
  const swell = (a, b, c) => (t) => a * Math.sin(Math.PI * (0.015 + t * 0.985) ** b) ** c;
  tube(g, S("M112 92C128 128 120 168 88 224"), swell(60, 0.56, 0.66), dark, 21, {
    twist: 0.05,
    dense: 2.1,
    max: 120,
    thick: 1.5,
    gloss: 5,
    blur: 14,
  });
  tube(g, S("M142 104C146 134 130 166 100 208"), swell(36, 0.62, 0.72), T, 22, {
    twist: 0.05,
    dense: 2.4,
    thick: 1.4,
    gloss: 4,
    blur: 7,
  });
  // Coronary arteries over the muscle.
  const cor = (d, r, s) =>
    tube(
      g,
      S(d),
      (t) => r * (1 - 0.72 * t) + 0.4,
      palette === TONES
        ? [
            [84, 6, 18],
            [206, 30, 48],
            [244, 76, 84],
            [255, 150, 146],
            [255, 226, 218],
          ]
        : T,
      s,
      { dense: 1.4, gloss: 1, blur: 4 },
    );
  cor("M112 104C104 128 116 150 104 174C98 190 96 202 92 216", 4.4, 31);
  cor("M108 132C92 138 82 152 78 174", 2.8, 32);
  cor("M109 152C124 158 128 172 122 188", 2.5, 33);
  cor("M110 116C88 116 72 126 62 146", 3, 34);
  cor("M104 176C92 180 86 190 84 200", 1.9, 35);
  cor("M74 128C70 142 70 152 66 164", 1.7, 36);
  cor("M116 108C134 112 150 126 154 146", 2.8, 37);
  cor("M142 118C142 134 138 146 140 160", 1.7, 38);
}
