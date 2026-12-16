// Small flags drawn as SVG. Emoji flags are not used because Windows shows them as two letters.
// A flag stands for a language, not for a country or its people: where a language is spoken in many countries, one
// widely used example is shown (the language name is always written next to it).
(() => {
  const star = (cx, cy, r, rot = -90) => {
    const pts = [];
    for (let i = 0; i < 10; i++) {
      const a = ((rot + i * 36) * Math.PI) / 180, rr = i % 2 ? r * 0.382 : r;
      pts.push(`${(cx + rr * Math.cos(a)).toFixed(2)},${(cy + rr * Math.sin(a)).toFixed(2)}`);
    }
    return `<polygon points="${pts.join(' ')}"/>`;
  };
  const bands = (colors, vertical = false, weights = null) => {
    const w = weights ?? colors.map(() => 1), sum = w.reduce((a, b) => a + b, 0);
    let pos = 0;
    return colors.map((c, i) => {
      const size = (w[i] / sum) * (vertical ? 30 : 20), at = pos; pos += size;
      return vertical ? `<rect x="${at}" y="0" width="${size}" height="20" fill="${c}"/>` : `<rect x="0" y="${at}" width="30" height="${size}" fill="${c}"/>`;
    }).join('');
  };
  const FLAGS = {
    // English: United Kingdom
    en: `<svg viewBox="0 0 60 40" preserveAspectRatio="xMidYMid slice"><rect width="60" height="40" fill="#012169"/><path d="M0,0 L60,40 M60,0 L0,40" stroke="#fff" stroke-width="8"/><path d="M0,0 L60,40 M60,0 L0,40" stroke="#C8102E" stroke-width="3"/><path d="M30,0 V40 M0,20 H60" stroke="#fff" stroke-width="13"/><path d="M30,0 V40 M0,20 H60" stroke="#C8102E" stroke-width="8"/></svg>`,
    // Chinese: People's Republic of China
    zh: `<svg viewBox="0 0 30 20"><rect width="30" height="20" fill="#DE2910"/><g fill="#FFDE00">${star(5, 5, 3)}${star(10, 2, 1, -70)}${star(12, 4, 1, -50)}${star(12, 7, 1, -20)}${star(10, 9, 1, 0)}</g></svg>`,
    // Hindi: India
    hi: `<svg viewBox="0 0 30 20">${bands(['#FF9933', '#FFFFFF', '#138808'])}<circle cx="15" cy="10" r="2.6" fill="none" stroke="#000080" stroke-width=".5"/><circle cx="15" cy="10" r=".5" fill="#000080"/></svg>`,
    // Spanish: Spain
    es: `<svg viewBox="0 0 30 20">${bands(['#AA151B', '#F1BF00', '#AA151B'], false, [1, 2, 1])}</svg>`,
    // Arabic: the pan-Arab colours (spoken in more than twenty countries; no single country's flag)
    ar: `<svg viewBox="0 0 30 20">${bands(['#000000', '#FFFFFF', '#007A3D'])}<path d="M0,0 L13,10 L0,20 Z" fill="#CE1126"/></svg>`,
    // French: France
    fr: `<svg viewBox="0 0 30 20">${bands(['#0055A4', '#FFFFFF', '#EF4135'], true)}</svg>`,
    // Bengali: Bangladesh
    bn: `<svg viewBox="0 0 30 20"><rect width="30" height="20" fill="#006A4E"/><circle cx="13.5" cy="10" r="5.2" fill="#F42A41"/></svg>`,
    // Portuguese: Brazil
    pt: `<svg viewBox="0 0 30 20"><rect width="30" height="20" fill="#009C3B"/><path d="M15,2 L28,10 L15,18 L2,10 Z" fill="#FFDF00"/><circle cx="15" cy="10" r="4.2" fill="#002776"/></svg>`,
    // Russian: Russia
    ru: `<svg viewBox="0 0 30 20">${bands(['#FFFFFF', '#0039A6', '#D52B1E'])}</svg>`,
    // Urdu: Pakistan
    ur: `<svg viewBox="0 0 30 20"><rect width="30" height="20" fill="#01411C"/><rect width="7.5" height="20" fill="#FFFFFF"/><g fill="#FFFFFF"><circle cx="18" cy="10" r="5"/></g><circle cx="19.6" cy="9" r="4.2" fill="#01411C"/><g fill="#FFFFFF">${star(21.6, 7.6, 1.9, -50)}</g></svg>`,
    // German: Germany
    de: `<svg viewBox="0 0 30 20">${bands(['#000000', '#DD0000', '#FFCE00'])}</svg>`,
  };
  globalThis.FLAGS = FLAGS;
})();
