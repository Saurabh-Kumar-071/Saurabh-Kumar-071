import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const dataPath = path.join(rootDir, 'data', 'profile-stats.json');
const assetsDir = path.join(rootDir, 'assets');

const THEMES = {
  dark: {
    canvas: '#0D1117',
    raised: '#11161D',
    surface: '#161B22',
    grid: '#21262D',
    border: '#30363D',
    borderStrong: '#484F58',
    textPrimary: '#E6EDF3',
    textSecondary: '#B1BAC4',
    textMuted: '#8B949E',
    accent: '#58A6FF',
    accentFill: 'rgba(88, 166, 255, 0.14)',
    ok: '#3FB950',
    langPalette: ['#58A6FF', '#8B949E', '#6E7681', '#484F58', '#3B434B', '#30363D'],
  },
  light: {
    canvas: '#FFFFFF',
    raised: '#F6F8FA',
    surface: '#EFF1F3',
    grid: '#E6EBF1',
    border: '#D0D7DE',
    borderStrong: '#8C959F',
    textPrimary: '#1F2328',
    textSecondary: '#424A53',
    textMuted: '#57606A',
    accent: '#0969DA',
    accentFill: 'rgba(9, 105, 218, 0.10)',
    ok: '#1A7F37',
    langPalette: ['#0969DA', '#57606A', '#6E7781', '#8C959F', '#AFB8C1', '#D0D7DE'],
  },
};

const SANS = "'Geist', 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const MONO = "'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatShortDate(iso) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const [, m, d] = iso.split('-').map(Number);
  return `${months[m - 1]} ${d}`;
}

async function fetchLiveData(baseData) {
  const username = baseData.username;
  const headers = { 'User-Agent': `${username}-readme-updater` };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const next = structuredClone(baseData);
  const nowIso = new Date().toISOString().slice(0, 10);

  // 1. Owned non-fork repos & followers via public GitHub REST API
  const [userRes, reposRes] = await Promise.all([
    fetch(`https://api.github.com/users/${username}`, { headers }),
    fetch(`https://api.github.com/users/${username}/repos?per_page=100&type=owner`, { headers }),
  ]);

  if (userRes.ok) {
    const user = await userRes.json();
    next.stats.followers = user.followers ?? next.stats.followers;
    next.stats.publicRepos = user.public_repos ?? next.stats.publicRepos;
  }

  if (reposRes.ok) {
    const repos = await reposRes.json();
    const counts = new Map();
    for (const repo of repos) {
      if (repo.fork || !repo.language) continue;
      counts.set(repo.language, (counts.get(repo.language) || 0) + 1);
    }
    const items = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }));
    const totalOwnedWithLang = items.reduce((sum, x) => sum + x.count, 0);
    if (totalOwnedWithLang > 0) {
      next.repoLanguages = {
        basis: `Primary language across ${totalOwnedWithLang} owned non-fork repositories`,
        totalOwnedWithLang,
        items,
      };
    }
  }

  // 2. Daily contributions (GraphQL when token available)
  if (process.env.GITHUB_TOKEN) {
    const query = `
      query($login: String!) {
        user(login: $login) {
          contributionsCollection {
            contributionCalendar {
              totalContributions
              weeks {
                contributionDays {
                  date
                  contributionCount
                }
              }
            }
          }
        }
      }
    `;
    const gqlRes = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { login: username } }),
    });

    if (gqlRes.ok) {
      const json = await gqlRes.json();
      const cal = json?.data?.user?.contributionsCollection?.contributionCalendar;
      if (cal) {
        const allDays = cal.weeks.flatMap(w => w.contributionDays).sort((a, b) => a.date.localeCompare(b.date));
        next.stats.totalContributions = cal.totalContributions;
        const last30 = allDays.slice(-30).map(d => ({ date: d.date, count: d.contributionCount }));
        if (last30.length > 0) {
          next.daily = last30;
          next.rangeLabel = `${formatShortDate(last30[0].date)} – ${formatShortDate(last30[last30.length - 1].date)}`;
        }
        // Compute longest & current streaks from the full year calendar
        let longest = 0;
        let longestStart = '';
        let longestEnd = '';
        let run = 0;
        let runStart = '';
        for (const d of allDays) {
          if (d.contributionCount > 0) {
            if (run === 0) runStart = d.date;
            run++;
            if (run > longest) {
              longest = run;
              longestStart = runStart;
              longestEnd = d.date;
            }
          } else {
            run = 0;
          }
        }
        next.stats.longestStreak = longest;
        if (longestStart && longestEnd) {
          next.stats.longestRange = `${formatShortDate(longestStart)} – ${formatShortDate(longestEnd)}`;
        }
        // Current streak (ignore trailing 0 if today has no commits yet)
        const trimmed = [...allDays];
        if (trimmed.length > 0 && trimmed[trimmed.length - 1].contributionCount === 0) {
          trimmed.pop();
        }
        let cur = 0;
        let curEnd = '';
        let curStart = '';
        for (let i = trimmed.length - 1; i >= 0; i--) {
          if (trimmed[i].contributionCount > 0) {
            if (cur === 0) curEnd = trimmed[i].date;
            curStart = trimmed[i].date;
            cur++;
          } else {
            break;
          }
        }
        next.stats.currentStreak = cur;
        next.stats.currentRange = cur > 0 ? `${formatShortDate(curStart)} – ${formatShortDate(curEnd)}` : 'No active streak';
      }
    }
  }

  next.updatedAt = nowIso;
  return next;
}

function buildHeroSvg(data, mode) {
  const t = THEMES[mode];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="192" viewBox="0 0 760 192" fill="none" role="img" aria-labelledby="hero-title hero-desc">
  <title id="hero-title">${esc(data.name)} — ${esc(data.role)}</title>
  <desc id="hero-desc">${esc(data.affiliation)}. ${esc(data.tagline)}</desc>

  <rect x="0.5" y="0.5" width="759" height="191" rx="12" fill="${t.raised}" stroke="${t.border}"/>

  <!-- Status eyebrow -->
  <circle cx="32" cy="36" r="4.5" fill="${t.ok}"/>
  <text x="45" y="40.5" fill="${t.textMuted}" font-family="${MONO}" font-size="14" font-weight="400">${esc(data.username)} · ${esc(data.affiliation)}</text>

  <!-- Name & role -->
  <text x="28" y="92" fill="${t.textPrimary}" font-family="${SANS}" font-size="40" font-weight="600" letter-spacing="-0.9">${esc(data.name)}</text>
  <text x="28" y="124" fill="${t.textSecondary}" font-family="${SANS}" font-size="19" font-weight="500">${esc(data.role)}</text>
  <text x="28" y="156" fill="${t.textMuted}" font-family="${SANS}" font-size="14.5" font-weight="400">${esc(data.tagline)}</text>

  <!-- Architectural systems schematic motif -->
  <g transform="translate(572, 26)">
    <rect x="0.5" y="0.5" width="161" height="139" rx="8" fill="${t.canvas}" stroke="${t.border}"/>
    <path d="M0 35H162M0 70H162M0 105H162" stroke="${t.grid}" stroke-width="1"/>
    <path d="M40.5 0V140M81 0V140M121.5 0V140" stroke="${t.grid}" stroke-width="1"/>

    <rect x="16" y="18" width="54" height="30" rx="5" fill="${t.surface}" stroke="${t.borderStrong}"/>
    <rect x="26" y="28" width="22" height="3" rx="1.5" fill="${t.textMuted}"/>
    <rect x="26" y="36" width="34" height="2.5" rx="1.25" fill="${t.borderStrong}"/>

    <rect x="92" y="18" width="54" height="30" rx="5" fill="${t.surface}" stroke="${t.borderStrong}"/>
    <rect x="102" y="28" width="26" height="3" rx="1.5" fill="${t.textMuted}"/>
    <rect x="102" y="36" width="34" height="2.5" rx="1.25" fill="${t.borderStrong}"/>

    <path d="M43 48V66H81V78" stroke="${t.accent}" stroke-width="1.75" stroke-linejoin="round"/>
    <path d="M119 48V66H81" stroke="${t.borderStrong}" stroke-width="1.5" stroke-linejoin="round"/>

    <rect x="26" y="78" width="110" height="44" rx="6" fill="${t.surface}" stroke="${t.accent}" stroke-opacity="0.75"/>
    <circle cx="42" cy="94" r="3.5" fill="${t.accent}"/>
    <rect x="53" y="92.5" width="52" height="3" rx="1.5" fill="${t.textPrimary}"/>
    <rect x="40" y="104" width="82" height="2.5" rx="1.25" fill="${t.borderStrong}"/>
    <rect x="40" y="111" width="54" height="2.5" rx="1.25" fill="${t.border}"/>
  </g>
</svg>
`;
}

function buildActivitySvg(data, mode) {
  const t = THEMES[mode];
  const daily = data.daily;
  const maxRaw = Math.max(...daily.map(d => d.count), 6);
  const yMax = Math.ceil(maxRaw / 6) * 6;
  const totalWindow = daily.reduce((s, d) => s + d.count, 0);

  const chartLeft = 52;
  const chartRight = 732;
  const chartTop = 64;
  const chartBottom = 180;
  const chartW = chartRight - chartLeft;
  const chartH = chartBottom - chartTop;

  const stepX = daily.length > 1 ? chartW / (daily.length - 1) : chartW;
  const pts = daily.map((d, i) => ({
    x: chartLeft + i * stepX,
    y: chartBottom - (d.count / yMax) * chartH,
    date: d.date,
    count: d.count,
    idx: i,
  }));

  const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const areaD = `${lineD} L${chartRight.toFixed(1)} ${chartBottom.toFixed(1)} L${chartLeft.toFixed(1)} ${chartBottom.toFixed(1)} Z`;

  // Pick peak point & key labeled points (avoid label crowding)
  const peak = pts.reduce((best, p) => (p.count > best.count ? p : best), pts[0]);
  const secondaryPeaks = pts
    .filter(p => p.idx !== peak.idx && p.count >= 5)
    .sort((a, b) => b.count - a.count)
    .slice(0, 2);

  // Horizontal grid lines (4 levels: 0, 1/3, 2/3, max)
  const yTicks = [0, Math.round(yMax / 3), Math.round((yMax * 2) / 3), yMax];
  const gridLines = yTicks
    .map(v => {
      const y = chartBottom - (v / yMax) * chartH;
      const stroke = v === 0 ? t.border : t.grid;
      return `  <line x1="${chartLeft}" y1="${y.toFixed(1)}" x2="${chartRight}" y2="${y.toFixed(1)}" stroke="${stroke}" stroke-width="1"/>
  <text x="${chartLeft - 12}" y="${(y + 5).toFixed(1)}" text-anchor="end" fill="${t.textMuted}" font-family="${MONO}" font-size="14">${v}</text>`;
    })
    .join('\n');

  // X-axis labels: start, peak, mid/secondary, end (deduped by spacing)
  const xLabelIndices = [0, peak.idx, ...secondaryPeaks.map(p => p.idx), pts.length - 1]
    .filter((v, i, a) => a.indexOf(v) === i)
    .sort((a, b) => a - b);
  const chosenLabels = [];
  for (const idx of xLabelIndices) {
    const px = pts[idx].x;
    if (chosenLabels.every(prev => Math.abs(pts[prev].x - px) >= 72)) {
      chosenLabels.push(idx);
    } else if (idx === peak.idx) {
      // Ensure peak label always wins
      const clash = chosenLabels.findIndex(prev => Math.abs(pts[prev].x - px) < 72);
      if (clash !== -1) chosenLabels[clash] = idx;
    }
  }
  const xLabelsSvg = chosenLabels
    .map(idx => {
      const p = pts[idx];
      const anchor = idx === 0 ? 'start' : idx === pts.length - 1 ? 'end' : 'middle';
      const fill = idx === peak.idx ? t.textPrimary : t.textMuted;
      const weight = idx === peak.idx ? 500 : 400;
      return `  <text x="${p.x.toFixed(1)}" y="206" text-anchor="${anchor}" fill="${fill}" font-family="${MONO}" font-size="14" font-weight="${weight}">${esc(formatShortDate(p.date))}</text>`;
    })
    .join('\n');

  const dotMarks = secondaryPeaks
    .map(p => `  <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="${t.accent}"/>`)
    .join('\n');

  // Segmented language bar across owned non-fork repos
  const langs = data.repoLanguages.items;
  const totalLangs = data.repoLanguages.totalOwnedWithLang || 1;
  const barX = 28;
  const barY = 258;
  const barW = 704;
  const barH = 12;
  let cursor = barX;
  const gap = 2;
  const segments = langs
    .map((item, i) => {
      const rawW = (item.count / totalLangs) * (barW - gap * (langs.length - 1));
      const w = i === langs.length - 1 ? barX + barW - cursor : Math.max(4, rawW);
      const x = cursor;
      cursor += w + gap;
      const fill = t.langPalette[Math.min(i, t.langPalette.length - 1)];
      return `  <rect x="${x.toFixed(1)}" y="${barY}" width="${w.toFixed(1)}" height="${barH}" rx="2" fill="${fill}"/>`;
    })
    .join('\n');

  let lx = 28;
  const legendItems = langs
    .map((item, i) => {
      const pct = Math.round((item.count / totalLangs) * 100);
      const fill = t.langPalette[Math.min(i, t.langPalette.length - 1)];
      const label = `${item.name} ${pct}%`;
      const itemW = Math.max(84, label.length * 8.4 + 24);
      const out = `  <g transform="translate(${lx}, 290)">
    <circle cx="4.5" cy="-4.5" r="4.5" fill="${fill}"/>
    <text x="15" y="0" fill="${t.textSecondary}" font-family="${MONO}" font-size="13">${esc(label)}</text>
  </g>`;
      lx += itemW;
      return out;
    })
    .join('\n');

  const peakLabel = `${peak.count} commits (${formatShortDate(peak.date)})`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="314" viewBox="0 0 760 314" fill="none" role="img" aria-labelledby="act-title act-desc">
  <title id="act-title">Daily GitHub contributions and owned repository languages</title>
  <desc id="act-desc">${totalWindow} contributions across ${esc(data.rangeLabel)}, peaking at ${esc(peakLabel)}. ${esc(data.repoLanguages.basis)}: ${esc(langs.map(l => `${l.name} ${Math.round((l.count / totalLangs) * 100)}%`).join(', '))}.</desc>

  <rect x="0.5" y="0.5" width="759" height="313" rx="12" fill="${t.raised}" stroke="${t.border}"/>

  <!-- Header -->
  <text x="28" y="36" fill="${t.textPrimary}" font-family="${SANS}" font-size="16" font-weight="500">Daily contributions · ${esc(data.rangeLabel)}</text>
  <text x="732" y="36" text-anchor="end" fill="${t.textMuted}" font-family="${MONO}" font-size="13.5">Peak: ${esc(peakLabel)} · ${totalWindow} in 30d</text>

  <!-- Line chart -->
${gridLines}
  <path d="${areaD}" fill="${t.accentFill}"/>
  <path d="${lineD}" stroke="${t.accent}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
${dotMarks}
  <circle cx="${peak.x.toFixed(1)}" cy="${peak.y.toFixed(1)}" r="5" fill="${t.canvas}" stroke="${t.accent}" stroke-width="2.5"/>
${xLabelsSvg}

  <!-- Divider -->
  <line x1="1" y1="226" x2="759" y2="226" stroke="${t.border}" stroke-width="1"/>

  <!-- Owned repo language share -->
  <text x="28" y="248" fill="${t.textSecondary}" font-family="${SANS}" font-size="13.5" font-weight="500">${esc(data.repoLanguages.basis)}</text>
${segments}
${legendItems}
</svg>
`;
}

async function main() {
  const isLive = process.argv.includes('--live');
  let data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));

  if (isLive) {
    data = await fetchLiveData(data);
    fs.writeFileSync(dataPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  }

  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(assetsDir, 'hero-dark.svg'), buildHeroSvg(data, 'dark'), 'utf8');
  fs.writeFileSync(path.join(assetsDir, 'hero-light.svg'), buildHeroSvg(data, 'light'), 'utf8');
  fs.writeFileSync(path.join(assetsDir, 'activity-dark.svg'), buildActivitySvg(data, 'dark'), 'utf8');
  fs.writeFileSync(path.join(assetsDir, 'activity-light.svg'), buildActivitySvg(data, 'light'), 'utf8');

  console.log(`Generated 4 SVG assets in ${assetsDir} (${isLive ? 'live' : 'snapshot'}: ${data.updatedAt})`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
